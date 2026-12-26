use std::fs::{self, File};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use kinesis_rx::SignedPrescription;
use rusqlite::{params, Connection, OptionalExtension, Transaction, MAIN_DB};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::crypto::{
    compute_audit_hash_v1, compute_audit_hmac_v2, compute_key_fingerprint, cosine_similarity_32,
    derive_vault_keys, hash_pin, open_biometric_template, pin_needs_rehash,
    seal_biometric_template, validate_ed25519_public_key, verify_audit_hmac_v2, verify_pin,
    verify_prescription, Argon2Config, VaultKeys, BIOMETRIC_MATCH_THRESHOLD,
};
use crate::envelope::{
    acquire_lock, backup_path_for, lock_path_for, open_any, open_backup, seal_backup, seal_v2,
    shred_file, temp_path_for, write_atomic, write_atomic_no_backup, VERSION_V2,
};
use crate::error::VaultError;
use crate::keystore::KeyStore;
use crate::models::{
    AuditEntry, BiometricEnrollment, FineMotorMetricInput, ImportPrescriptionResult, NewProfile,
    NewSessionRecord, PrescriptionRecord, ProfileDataExport, ProfileRecord, PromRecord,
    PromRecordInput, RepMetricInput, SafetyEventInput, SessionDetailExport, SessionRecord,
    TrustedClinician,
};
use crate::schema::{migrate, CREATE_AUDIT_TRIGGERS_SQL, DROP_AUDIT_TRIGGERS_SQL, SCHEMA_VERSION};

const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
const BIOMETRIC_AMBIGUITY_MARGIN: f64 = 0.03;

/// Encrypted local patient vault backed by an in-memory SQLite database serialized
/// atomically into a 64 KiB bucket-padded `KVLT v2` (`XChaCha20-Poly1305`) envelope.
pub struct PatientVault {
    conn: Connection,
    path: PathBuf,
    _lock_file: File,
    dek: Zeroizing<[u8; 32]>,
    keys: VaultKeys,
    envelope_version: u16,
    epoch_seq: u64,
    argon2_cfg: Argon2Config,
}

impl PatientVault {
    /// Opens an existing encrypted vault (`KVLT v1` or `v2`) or initializes a new `KVLT v2` vault.
    /// Acquires an exclusive non-blocking OS lock file to prevent concurrent split-brain writes.
    pub fn open(
        path: impl Into<PathBuf>,
        keystore: &dyn KeyStore,
        key_account: &str,
        argon2_cfg: Argon2Config,
    ) -> Result<Self, VaultError> {
        let path = path.into();
        let lock_file = acquire_lock(&path)?;
        let mut dek = keystore.get_or_create_dek(key_account)?;
        let mut keys = derive_vault_keys(&dek);
        let mut conn = Connection::open_in_memory()?;
        let existed = path.exists();
        let mut opened_version = VERSION_V2;
        let mut opened_epoch = 0u64;

        if existed {
            let sealed = fs::read(&path)?;
            let opened = match open_any(&dek, &keys.envelope_key, &sealed) {
                Ok(ok) => ok,
                Err(VaultError::AuthenticationFailed) => {
                    // Crash recovery for interrupted `rotate_dek()`: if disk already moved to
                    // `staging_account` (`{key_account}.rotating`) before keyring swap finished,
                    // verify and promote the rotating DEK atomically.
                    let staging_account = format!("{key_account}.rotating");
                    if let Ok(Some(rot_dek)) = keystore.get_dek(&staging_account) {
                        let rot_keys = derive_vault_keys(&rot_dek);
                        let ok = open_any(&rot_dek, &rot_keys.envelope_key, &sealed)?;
                        keystore.set_dek(key_account, &rot_dek)?;
                        let _ = keystore.delete_dek(&staging_account);
                        dek = rot_dek;
                        keys = rot_keys;
                        ok
                    } else {
                        return Err(VaultError::AuthenticationFailed);
                    }
                }
                Err(e) => return Err(e),
            };
            opened_version = opened.version;
            opened_epoch = opened.epoch_seq;
            let len = opened.plaintext.len();
            conn.deserialize_read_exact(MAIN_DB, &mut Cursor::new(&*opened.plaintext), len, false)?;
        }

        let migrated = migrate(&mut conn)?;
        let stored_epoch = read_epoch_seq(&conn)?;
        if opened_version == VERSION_V2 && opened_epoch != stored_epoch {
            return Err(VaultError::InvalidEnvelope);
        }

        let mut vault = Self {
            conn,
            path,
            _lock_file: lock_file,
            dek,
            keys,
            envelope_version: opened_version,
            epoch_seq: stored_epoch,
            argon2_cfg,
        };
        if existed {
            vault.verify_audit_chain()?;
        }
        if !existed || migrated || opened_version < VERSION_V2 {
            vault.persist()?;
        }
        Ok(vault)
    }

    /// Explicitly recovers from the rolling encrypted `.bak` envelope after verifying its AEAD tag.
    /// `open()` never silently falls back to `.bak` so rollback attacks cannot bypass tampering errors.
    pub fn recover_from_backup(
        path: impl Into<PathBuf>,
        keystore: &dyn KeyStore,
        key_account: &str,
        argon2_cfg: Argon2Config,
        now_iso: &str,
    ) -> Result<Self, VaultError> {
        let path = path.into();
        let bak_path = backup_path_for(&path);
        if !bak_path.exists() {
            return Err(VaultError::BackupNotFound);
        }
        let lock_file = acquire_lock(&path)?;
        let dek = keystore.get_or_create_dek(key_account)?;
        let keys = derive_vault_keys(&dek);
        let sealed = fs::read(&bak_path)?;
        let opened = open_any(&dek, &keys.envelope_key, &sealed)?;

        let mut conn = Connection::open_in_memory()?;
        let len = opened.plaintext.len();
        conn.deserialize_read_exact(MAIN_DB, &mut Cursor::new(&*opened.plaintext), len, false)?;
        migrate(&mut conn)?;
        let stored_epoch = read_epoch_seq(&conn)?;
        if opened.version == VERSION_V2 && opened.epoch_seq != stored_epoch {
            return Err(VaultError::InvalidEnvelope);
        }

        let next_epoch = stored_epoch.saturating_add(1);
        let tx = conn.transaction()?;
        append_audit(
            &tx,
            &keys.audit_key,
            now_iso,
            "vault_recovered_from_backup",
            None,
            "{}",
        )?;
        write_meta(&tx, "epoch_seq", &next_epoch.to_string())?;
        tx.commit()?;

        let data = conn.serialize(MAIN_DB)?;
        let out_sealed = seal_v2(&keys.envelope_key, next_epoch, &data)?;
        drop(data);
        write_atomic_no_backup(&path, &out_sealed)?;

        Ok(Self {
            conn,
            path,
            _lock_file: lock_file,
            dek,
            keys,
            envelope_version: VERSION_V2,
            epoch_seq: next_epoch,
            argon2_cfg,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn envelope_version(&self) -> u16 {
        self.envelope_version
    }

    pub fn epoch_seq(&self) -> u64 {
        self.epoch_seq
    }

    pub fn schema_version(&self) -> u32 {
        SCHEMA_VERSION as u32
    }

    pub fn has_backup(&self) -> bool {
        backup_path_for(&self.path).exists()
    }

    /// Serializes active in-memory SQLite, increments `epoch_seq`, seals with a fresh nonce
    /// in a 64 KiB padded `KVLT v2` envelope, and atomically replaces disk storage.
    /// On write failure, reloads RAM state from disk so in-memory state never diverges.
    pub fn persist(&mut self) -> Result<(), VaultError> {
        let prev_epoch = self.epoch_seq;
        let next_epoch = prev_epoch.saturating_add(1);
        if let Err(e) = self.conn.execute(
            "INSERT INTO vault_meta (key, value) VALUES ('epoch_seq', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![next_epoch.to_string()],
        ) {
            return Err(VaultError::Sqlite(e));
        }
        let data = match self.conn.serialize(MAIN_DB) {
            Ok(d) => d,
            Err(e) => {
                let _ = self.reload_from_disk();
                self.epoch_seq = prev_epoch;
                return Err(VaultError::Sqlite(e));
            }
        };
        let sealed = match seal_v2(&self.keys.envelope_key, next_epoch, &data) {
            Ok(s) => s,
            Err(e) => {
                drop(data);
                let _ = self.reload_from_disk();
                self.epoch_seq = prev_epoch;
                return Err(e);
            }
        };
        drop(data);
        if let Err(e) = write_atomic(&self.path, &sealed) {
            let _ = self.reload_from_disk();
            self.epoch_seq = prev_epoch;
            return Err(e);
        }
        self.epoch_seq = next_epoch;
        self.envelope_version = VERSION_V2;
        Ok(())
    }

    fn reload_from_disk(&mut self) -> Result<(), VaultError> {
        if !self.path.exists() {
            return Ok(());
        }
        let sealed = fs::read(&self.path)?;
        let opened = open_any(&self.dek, &self.keys.envelope_key, &sealed)?;
        let mut conn = Connection::open_in_memory()?;
        let len = opened.plaintext.len();
        conn.deserialize_read_exact(MAIN_DB, &mut Cursor::new(&*opened.plaintext), len, false)?;
        let _ = migrate(&mut conn)?;
        self.conn = conn;
        Ok(())
    }

    pub fn create_profile(&mut self, req: NewProfile) -> Result<ProfileRecord, VaultError> {
        validate_non_empty(&req.display_name, "display_name", 120)?;
        validate_non_empty(&req.created_at, "created_at", 64)?;
        validate_non_empty(&req.accessibility_preset, "accessibility_preset", 64)?;
        validate_json(&req.consent_flags_json, "consent_flags_json")?;

        let id = Uuid::now_v7().to_string();
        let pin_hash = match req.pin.as_deref() {
            Some(pin) if !pin.is_empty() => {
                validate_pin_format(pin)?;
                Some(hash_pin(pin, self.argon2_cfg)?)
            }
            _ => None,
        };

        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO profiles (id, display_name, pin_hash, accessibility_preset, consent_flags_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                req.display_name.trim(),
                pin_hash,
                req.accessibility_preset,
                req.consent_flags_json,
                req.created_at
            ],
        )?;
        append_audit(
            &tx,
            &self.keys.audit_key,
            &req.created_at,
            "profile_created",
            Some(&id),
            "{}",
        )?;
        tx.commit()?;
        self.persist()?;
        self.get_profile(&id)
    }

    pub fn list_profiles(&self) -> Result<Vec<ProfileRecord>, VaultError> {
        let mut stmt = self.conn.prepare(
            "SELECT p.id, p.display_name, p.pin_hash IS NOT NULL,
                    EXISTS(SELECT 1 FROM biometric_templates b WHERE b.profile_id = p.id),
                    p.accessibility_preset, p.consent_flags_json, p.created_at
             FROM profiles p
             ORDER BY p.created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ProfileRecord {
                id: row.get(0)?,
                display_name: row.get(1)?,
                has_pin: row.get(2)?,
                biometric_enrolled: row.get(3)?,
                accessibility_preset: row.get(4)?,
                consent_flags_json: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(VaultError::from)
    }

    pub fn get_profile(&self, profile_id: &str) -> Result<ProfileRecord, VaultError> {
        self.conn
            .query_row(
                "SELECT p.id, p.display_name, p.pin_hash IS NOT NULL,
                        EXISTS(SELECT 1 FROM biometric_templates b WHERE b.profile_id = p.id),
                        p.accessibility_preset, p.consent_flags_json, p.created_at
                 FROM profiles p
                 WHERE p.id = ?1",
                params![profile_id],
                |row| {
                    Ok(ProfileRecord {
                        id: row.get(0)?,
                        display_name: row.get(1)?,
                        has_pin: row.get(2)?,
                        biometric_enrolled: row.get(3)?,
                        accessibility_preset: row.get(4)?,
                        consent_flags_json: row.get(5)?,
                        created_at: row.get(6)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| VaultError::ProfileNotFound(profile_id.to_string()))
    }

    /// Verifies a profile PIN using the host clock for exponential brute-force backoff.
    pub fn authenticate_pin(
        &mut self,
        profile_id: &str,
        pin: Option<&str>,
    ) -> Result<bool, VaultError> {
        let now_epoch_s = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let now_iso = epoch_s_to_iso(now_epoch_s);
        self.authenticate_pin_with_lockout(profile_id, pin, now_epoch_s, &now_iso)
    }

    /// Verifies a profile PIN with deterministic timestamps for exponential backoff testing.
    /// Never logs the candidate PIN in `audit_log`.
    pub fn authenticate_pin_with_lockout(
        &mut self,
        profile_id: &str,
        pin: Option<&str>,
        now_epoch_s: i64,
        now_iso: &str,
    ) -> Result<bool, VaultError> {
        let row: Option<(Option<String>, i64, i64)> = self
            .conn
            .query_row(
                "SELECT pin_hash, failed_pin_attempts, locked_until_epoch_s
                 FROM profiles WHERE id = ?1",
                params![profile_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((stored_hash, attempts, locked_until)) = row else {
            return Err(VaultError::ProfileNotFound(profile_id.to_string()));
        };

        if locked_until > now_epoch_s {
            let retry_after_s = (locked_until - now_epoch_s).clamp(1, u32::MAX as i64) as u32;
            let tx = self.conn.transaction()?;
            append_audit(
                &tx,
                &self.keys.audit_key,
                now_iso,
                "pin_locked",
                Some(profile_id),
                &serde_json::json!({ "retry_after_s": retry_after_s }).to_string(),
            )?;
            tx.commit()?;
            self.persist()?;
            return Err(VaultError::PinLocked { retry_after_s });
        }

        let Some(hash) = stored_hash else {
            return Ok(true);
        };
        let candidate = pin.ok_or(VaultError::PinRequired)?;
        let ok = verify_pin(candidate, &hash)?;

        if ok {
            let rehashed = if pin_needs_rehash(&hash, self.argon2_cfg) {
                Some(hash_pin(candidate, self.argon2_cfg)?)
            } else {
                None
            };
            let tx = self.conn.transaction()?;
            if let Some(new_hash) = rehashed {
                tx.execute(
                    "UPDATE profiles SET pin_hash = ?1, failed_pin_attempts = 0, locked_until_epoch_s = 0 WHERE id = ?2",
                    params![new_hash, profile_id],
                )?;
            } else {
                tx.execute(
                    "UPDATE profiles SET failed_pin_attempts = 0, locked_until_epoch_s = 0 WHERE id = ?1",
                    params![profile_id],
                )?;
            }
            append_audit(
                &tx,
                &self.keys.audit_key,
                now_iso,
                "pin_verified",
                Some(profile_id),
                "{}",
            )?;
            tx.commit()?;
            self.persist()?;
            Ok(true)
        } else {
            let next_attempts = attempts.saturating_add(1);
            let lockout_s = match next_attempts {
                0..=4 => 0i64,
                5 => 30,
                6 => 60,
                7 => 120,
                8 => 300,
                _ => 900,
            };
            let next_locked_until = if lockout_s > 0 {
                now_epoch_s.saturating_add(lockout_s)
            } else {
                0
            };
            let tx = self.conn.transaction()?;
            tx.execute(
                "UPDATE profiles SET failed_pin_attempts = ?1, locked_until_epoch_s = ?2 WHERE id = ?3",
                params![next_attempts, next_locked_until, profile_id],
            )?;
            append_audit(
                &tx,
                &self.keys.audit_key,
                now_iso,
                "pin_failed",
                Some(profile_id),
                &serde_json::json!({
                    "attempts": next_attempts,
                    "lockout_s": lockout_s,
                })
                .to_string(),
            )?;
            tx.commit()?;
            self.persist()?;
            Ok(false)
        }
    }

    /// Changes or sets a profile PIN (verifying `current_pin` when one is already configured).
    pub fn change_pin(
        &mut self,
        profile_id: &str,
        current_pin: Option<&str>,
        new_pin: Option<&str>,
        now_iso: &str,
    ) -> Result<(), VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        let profile = self.get_profile(profile_id)?;
        if profile.has_pin && !self.authenticate_pin(profile_id, current_pin)? {
            return Err(VaultError::PinMismatch);
        }
        let new_hash = match new_pin {
            Some(p) => {
                validate_pin_format(p)?;
                Some(hash_pin(p, self.argon2_cfg)?)
            }
            None => None,
        };
        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE profiles SET pin_hash = ?1, failed_pin_attempts = 0, locked_until_epoch_s = 0 WHERE id = ?2",
            params![new_hash, profile_id],
        )?;
        append_audit(
            &tx,
            &self.keys.audit_key,
            now_iso,
            "pin_changed",
            Some(profile_id),
            "{}",
        )?;
        tx.commit()?;
        self.persist()
    }

    pub fn delete_profile(&mut self, profile_id: &str, now_iso: &str) -> Result<(), VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        let tx = self.conn.transaction()?;
        tx.execute(
            "DELETE FROM sync_outbox WHERE profile_id = ?1",
            params![profile_id],
        )?;
        let deleted = tx.execute("DELETE FROM profiles WHERE id = ?1", params![profile_id])?;
        if deleted == 0 {
            return Err(VaultError::ProfileNotFound(profile_id.to_string()));
        }
        append_audit(
            &tx,
            &self.keys.audit_key,
            now_iso,
            "profile_deleted",
            Some(profile_id),
            "{}",
        )?;
        tx.commit()?;
        self.conn.execute_batch("VACUUM;")?;
        self.persist()
    }

    /// Enrolls an opt-in 32-dim craniofacial template ONLY when explicit consent is granted,
    /// column-wrapped under the HKDF-derived biometric subkey with `profile_id` AAD.
    pub fn enroll_biometric_template(
        &mut self,
        req: BiometricEnrollment,
    ) -> Result<(), VaultError> {
        if !req.consent_granted {
            return Err(VaultError::BiometricConsentRequired);
        }
        validate_non_empty(&req.consent_timestamp, "consent_timestamp", 64)?;
        validate_non_empty(&req.consent_notice_version, "consent_notice_version", 32)?;
        validate_non_empty(&req.expires_at, "expires_at", 64)?;
        if req.expires_at.as_str() <= req.consent_timestamp.as_str() {
            return Err(VaultError::InvalidInput(
                "biometric expires_at must be after consent_timestamp".into(),
            ));
        }
        validate_biometric_vector(&req.signature)?;

        let _ = self.get_profile(&req.profile_id)?;
        let wrapped =
            seal_biometric_template(&self.keys.biometric_key, &req.profile_id, &req.signature)?;

        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO biometric_templates (profile_id, signature_json, consent_granted, consent_timestamp, consent_notice_version, expires_at)
             VALUES (?1, ?2, 1, ?3, ?4, ?5)
             ON CONFLICT(profile_id) DO UPDATE SET
               signature_json = excluded.signature_json,
               consent_granted = 1,
               consent_timestamp = excluded.consent_timestamp,
               consent_notice_version = excluded.consent_notice_version,
               expires_at = excluded.expires_at",
            params![
                req.profile_id,
                wrapped,
                req.consent_timestamp,
                req.consent_notice_version,
                req.expires_at
            ],
        )?;
        let details = serde_json::json!({
            "notice_version": req.consent_notice_version,
            "expires_at": req.expires_at,
        })
        .to_string();
        append_audit(
            &tx,
            &self.keys.audit_key,
            &req.consent_timestamp,
            "biometric_enrolled",
            Some(&req.profile_id),
            &details,
        )?;
        tx.commit()?;
        self.persist()
    }

    /// Matches a live 32-dim probe signature against non-expired consented templates.
    /// Rejects ambiguous household matches when the runner-up is also above threshold
    /// within [`BIOMETRIC_AMBIGUITY_MARGIN`] (`0.03`).
    pub fn match_biometric_template(
        &self,
        probe: &[f64; 32],
        now_iso: &str,
    ) -> Result<Option<(String, f64)>, VaultError> {
        validate_biometric_vector(probe)?;
        let mut stmt = self.conn.prepare(
            "SELECT profile_id, signature_json, expires_at
             FROM biometric_templates
             WHERE consent_granted = 1",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut best: Option<(String, f64)> = None;
        let mut second_sim: Option<f64> = None;
        for row in rows {
            let (profile_id, sig_wrapped, expires_at) = row?;
            if expires_at.as_str() <= now_iso {
                continue;
            }
            let stored =
                open_biometric_template(&self.keys.biometric_key, &profile_id, &sig_wrapped)?;
            let sim = cosine_similarity_32(probe, &stored);
            if sim < BIOMETRIC_MATCH_THRESHOLD {
                continue;
            }
            if best.as_ref().is_none_or(|b| sim > b.1) {
                if let Some(prev) = best.take() {
                    second_sim = Some(prev.1);
                }
                best = Some((profile_id, sim));
            } else if second_sim.is_none_or(|s| sim > s) {
                second_sim = Some(sim);
            }
        }
        if let (Some((_, best_sim)), Some(runner_up)) = (&best, second_sim) {
            if best_sim - runner_up < BIOMETRIC_AMBIGUITY_MARGIN {
                return Ok(None);
            }
        }
        Ok(best)
    }

    /// Deletes all expired biometric templates and vacuums freed pages.
    pub fn purge_expired_biometrics(&mut self, now_iso: &str) -> Result<u32, VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        let tx = self.conn.transaction()?;
        let removed = tx.execute(
            "DELETE FROM biometric_templates WHERE expires_at <= ?1",
            params![now_iso],
        )?;
        if removed > 0 {
            append_audit(
                &tx,
                &self.keys.audit_key,
                now_iso,
                "biometrics_purged",
                None,
                &serde_json::json!({ "removed": removed }).to_string(),
            )?;
            tx.commit()?;
            self.conn.execute_batch("VACUUM;")?;
            self.persist()?;
        } else {
            tx.commit()?;
        }
        Ok(u32::try_from(removed).unwrap_or(u32::MAX))
    }

    /// Instantly deletes a user's opt-in biometric template and vacuums freed pages.
    pub fn wipe_biometric_template(
        &mut self,
        profile_id: &str,
        now_iso: &str,
    ) -> Result<(), VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        let tx = self.conn.transaction()?;
        tx.execute(
            "DELETE FROM biometric_templates WHERE profile_id = ?1",
            params![profile_id],
        )?;
        append_audit(
            &tx,
            &self.keys.audit_key,
            now_iso,
            "biometric_wiped",
            Some(profile_id),
            "{}",
        )?;
        tx.commit()?;
        self.conn.execute_batch("VACUUM;")?;
        self.persist()
    }

    pub fn record_session(&mut self, req: NewSessionRecord) -> Result<String, VaultError> {
        validate_non_empty(&req.protocol_id, "protocol_id", 128)?;
        validate_non_empty(&req.started_at, "started_at", 64)?;
        validate_non_empty(&req.ended_at, "ended_at", 64)?;
        validate_non_empty(&req.device_tier, "device_tier", 64)?;
        validate_json(&req.pre_screen_json, "pre_screen_json")?;
        validate_finite(req.day_index, "day_index")?;
        validate_finite(req.mean_rom_deg, "mean_rom_deg")?;
        validate_finite(req.peak_rom_deg, "peak_rom_deg")?;
        validate_finite(req.mean_confidence, "mean_confidence")?;
        if !(0.0..=1.0).contains(&req.mean_confidence) {
            return Err(VaultError::InvalidInput(
                "mean_confidence must be in 0.0..=1.0".into(),
            ));
        }
        validate_opt_finite(req.mean_ldlj, "mean_ldlj")?;
        validate_opt_finite(req.mean_lsi_pct, "mean_lsi_pct")?;
        validate_opt_finite(req.mean_dtw_score, "mean_dtw_score")?;
        if req.post_nprs.is_some_and(|v| v > 10) {
            return Err(VaultError::InvalidInput("post_nprs must be 0..=10".into()));
        }
        if req.post_rpe.is_some_and(|v| v > 10) {
            return Err(VaultError::InvalidInput("post_rpe must be 0..=10".into()));
        }
        if req.rep_count > 10_000 {
            return Err(VaultError::InvalidInput("rep_count exceeds 10000".into()));
        }
        for rep in &req.reps {
            validate_finite(rep.peak_rom_deg, "rep.peak_rom_deg")?;
            validate_finite(rep.hold_ms, "rep.hold_ms")?;
            validate_finite(rep.hold_sd_deg, "rep.hold_sd_deg")?;
            validate_opt_finite(rep.ldlj_smoothness, "rep.ldlj_smoothness")?;
            validate_opt_finite(rep.lsi_pct, "rep.lsi_pct")?;
            validate_opt_finite(rep.dtw_score, "rep.dtw_score")?;
            validate_opt_finite(rep.target_rom_used_deg, "rep.target_rom_used_deg")?;
            validate_opt_finite(rep.ldlj_concentric, "rep.ldlj_concentric")?;
            validate_opt_finite(rep.ldlj_eccentric, "rep.ldlj_eccentric")?;
            validate_opt_finite(rep.tempo_score, "rep.tempo_score")?;
        }
        for ev in &req.safety_events {
            validate_finite(ev.ts_ms, "safety_event.ts_ms")?;
            validate_non_empty(&ev.event_type, "safety_event.event_type", 64)?;
            validate_non_empty(&ev.action_taken, "safety_event.action_taken", 128)?;
            if ev.user_nprs.is_some_and(|v| v > 10) {
                return Err(VaultError::InvalidInput(
                    "safety_event.user_nprs must be 0..=10".into(),
                ));
            }
        }
        for metric in &req.fine_motor_metrics {
            validate_non_empty(&metric.metric_type, "metric_type", 64)?;
            validate_json(&metric.payload_json, "metric.payload_json")?;
        }

        let _ = self.get_profile(&req.profile_id)?;
        let session_id = Uuid::now_v7().to_string();
        let tx = self.conn.transaction()?;

        tx.execute(
            "INSERT INTO sessions (
                id, profile_id, protocol_id, started_at, ended_at, day_index,
                mean_rom_deg, peak_rom_deg, rep_count, mean_ldlj, mean_lsi_pct,
                mean_dtw_score, mean_confidence, pre_screen_json, post_nprs, post_rpe, device_tier
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
            params![
                session_id,
                req.profile_id,
                req.protocol_id,
                req.started_at,
                req.ended_at,
                req.day_index,
                req.mean_rom_deg,
                req.peak_rom_deg,
                req.rep_count,
                req.mean_ldlj,
                req.mean_lsi_pct,
                req.mean_dtw_score,
                req.mean_confidence,
                req.pre_screen_json,
                req.post_nprs.map(i32::from),
                req.post_rpe.map(i32::from),
                req.device_tier,
            ],
        )?;

        for rep in &req.reps {
            let comps = serde_json::to_string(&rep.compensations)
                .map_err(|e| VaultError::Serialization(e.to_string()))?;
            tx.execute(
                "INSERT INTO rep_metrics (
                    session_id, rep_index, peak_rom_deg, hold_ms, hold_sd_deg,
                    ldlj_smoothness, lsi_pct, dtw_score, compensations_json,
                    target_rom_used_deg, hold_met, ldlj_concentric, ldlj_eccentric, tempo_score
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
                params![
                    session_id,
                    rep.rep_index,
                    rep.peak_rom_deg,
                    rep.hold_ms,
                    rep.hold_sd_deg,
                    rep.ldlj_smoothness,
                    rep.lsi_pct,
                    rep.dtw_score,
                    comps,
                    rep.target_rom_used_deg,
                    rep.hold_met.map(i32::from),
                    rep.ldlj_concentric,
                    rep.ldlj_eccentric,
                    rep.tempo_score,
                ],
            )?;
        }

        for ev in &req.safety_events {
            tx.execute(
                "INSERT INTO safety_events (session_id, ts_ms, event_type, user_nprs, action_taken)
                 VALUES (?1,?2,?3,?4,?5)",
                params![
                    session_id,
                    ev.ts_ms,
                    ev.event_type,
                    ev.user_nprs.map(i32::from),
                    ev.action_taken
                ],
            )?;
        }

        for metric in &req.fine_motor_metrics {
            tx.execute(
                "INSERT INTO fine_motor_metrics (session_id, metric_type, payload_json)
                 VALUES (?1,?2,?3)",
                params![session_id, metric.metric_type, metric.payload_json],
            )?;
        }

        // Event-sourced numeric-only outbox row prepared for opt-in zero-knowledge E2EE sync.
        let outbox_payload = serde_json::json!({
            "protocol_id": req.protocol_id,
            "day_index": req.day_index,
            "mean_rom_deg": req.mean_rom_deg,
            "peak_rom_deg": req.peak_rom_deg,
            "rep_count": req.rep_count,
            "mean_ldlj": req.mean_ldlj,
            "mean_lsi_pct": req.mean_lsi_pct,
            "post_nprs": req.post_nprs,
        })
        .to_string();
        tx.execute(
            "INSERT INTO sync_outbox (event_id, created_at, profile_id, entity_type, numeric_payload_json)
             VALUES (?1,?2,?3,'session',?4)",
            params![Uuid::now_v7().to_string(), req.ended_at, req.profile_id, outbox_payload],
        )?;

        let details = serde_json::json!({
            "session_id": session_id,
            "protocol_id": req.protocol_id,
            "rep_count": req.rep_count,
        })
        .to_string();
        append_audit(
            &tx,
            &self.keys.audit_key,
            &req.ended_at,
            "session_recorded",
            Some(&req.profile_id),
            &details,
        )?;
        tx.commit()?;
        self.persist()?;
        Ok(session_id)
    }

    pub fn list_sessions(
        &self,
        profile_id: &str,
        protocol_id: Option<&str>,
    ) -> Result<Vec<SessionRecord>, VaultError> {
        let mut results = Vec::new();
        let sql = if protocol_id.is_some() {
            "SELECT id, profile_id, protocol_id, started_at, ended_at, day_index,
                    mean_rom_deg, peak_rom_deg, rep_count, mean_ldlj, mean_lsi_pct,
                    mean_dtw_score, mean_confidence, post_nprs, post_rpe, device_tier
             FROM sessions WHERE profile_id = ?1 AND protocol_id = ?2 ORDER BY day_index ASC, started_at ASC"
        } else {
            "SELECT id, profile_id, protocol_id, started_at, ended_at, day_index,
                    mean_rom_deg, peak_rom_deg, rep_count, mean_ldlj, mean_lsi_pct,
                    mean_dtw_score, mean_confidence, post_nprs, post_rpe, device_tier
             FROM sessions WHERE profile_id = ?1 ORDER BY day_index ASC, started_at ASC"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let map_row = |row: &rusqlite::Row<'_>| {
            Ok(SessionRecord {
                id: row.get(0)?,
                profile_id: row.get(1)?,
                protocol_id: row.get(2)?,
                started_at: row.get(3)?,
                ended_at: row.get(4)?,
                day_index: row.get(5)?,
                mean_rom_deg: row.get(6)?,
                peak_rom_deg: row.get(7)?,
                rep_count: row.get(8)?,
                mean_ldlj: row.get(9)?,
                mean_lsi_pct: row.get(10)?,
                mean_dtw_score: row.get(11)?,
                mean_confidence: row.get(12)?,
                post_nprs: row.get::<_, Option<i32>>(13)?.map(|v| v as u8),
                post_rpe: row.get::<_, Option<i32>>(14)?.map(|v| v as u8),
                device_tier: row.get(15)?,
            })
        };
        let iter = if let Some(pid) = protocol_id {
            stmt.query_map(params![profile_id, pid], map_row)?
        } else {
            stmt.query_map(params![profile_id], map_row)?
        };
        for item in iter {
            results.push(item?);
        }
        Ok(results)
    }

    pub fn get_session_reps(&self, session_id: &str) -> Result<Vec<RepMetricInput>, VaultError> {
        let mut stmt = self.conn.prepare(
            "SELECT rep_index, peak_rom_deg, hold_ms, hold_sd_deg, ldlj_smoothness, lsi_pct,
                    dtw_score, compensations_json, target_rom_used_deg, hold_met,
                    ldlj_concentric, ldlj_eccentric, tempo_score
             FROM rep_metrics WHERE session_id = ?1 ORDER BY rep_index ASC",
        )?;
        let rows = stmt.query_map(params![session_id], |row| {
            let comps_json: String = row.get(7)?;
            let compensations: Vec<String> = serde_json::from_str(&comps_json).unwrap_or_default();
            Ok(RepMetricInput {
                rep_index: row.get(0)?,
                peak_rom_deg: row.get(1)?,
                hold_ms: row.get(2)?,
                hold_sd_deg: row.get(3)?,
                ldlj_smoothness: row.get(4)?,
                lsi_pct: row.get(5)?,
                dtw_score: row.get(6)?,
                compensations,
                target_rom_used_deg: row.get(8)?,
                hold_met: row.get::<_, Option<i32>>(9)?.map(|v| v != 0),
                ldlj_concentric: row.get(10)?,
                ldlj_eccentric: row.get(11)?,
                tempo_score: row.get(12)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(VaultError::from)
    }

    pub fn get_session_safety_events(
        &self,
        session_id: &str,
    ) -> Result<Vec<SafetyEventInput>, VaultError> {
        let mut stmt = self.conn.prepare(
            "SELECT ts_ms, event_type, user_nprs, action_taken
             FROM safety_events WHERE session_id = ?1 ORDER BY ts_ms ASC",
        )?;
        let rows = stmt.query_map(params![session_id], |row| {
            Ok(SafetyEventInput {
                ts_ms: row.get(0)?,
                event_type: row.get(1)?,
                user_nprs: row.get::<_, Option<i32>>(2)?.map(|v| v as u8),
                action_taken: row.get(3)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(VaultError::from)
    }

    pub fn get_session_fine_motor_metrics(
        &self,
        session_id: &str,
    ) -> Result<Vec<FineMotorMetricInput>, VaultError> {
        let mut stmt = self.conn.prepare(
            "SELECT metric_type, payload_json
             FROM fine_motor_metrics WHERE session_id = ?1 ORDER BY id ASC",
        )?;
        let rows = stmt.query_map(params![session_id], |row| {
            Ok(FineMotorMetricInput {
                metric_type: row.get(0)?,
                payload_json: row.get(1)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(VaultError::from)
    }

    pub fn record_prom(&mut self, req: PromRecordInput) -> Result<String, VaultError> {
        validate_non_empty(&req.prom_kind, "prom_kind", 64)?;
        validate_non_empty(&req.recorded_at, "recorded_at", 64)?;
        validate_finite(req.score, "prom.score")?;
        validate_json(&req.payload_json, "prom.payload_json")?;

        let _ = self.get_profile(&req.profile_id)?;
        let id = Uuid::now_v7().to_string();
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO prom_responses (id, profile_id, prom_kind, recorded_at, score, payload_json)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![id, req.profile_id, req.prom_kind, req.recorded_at, req.score, req.payload_json],
        )?;
        append_audit(
            &tx,
            &self.keys.audit_key,
            &req.recorded_at,
            "prom_recorded",
            Some(&req.profile_id),
            &serde_json::json!({ "prom_kind": req.prom_kind, "score": req.score }).to_string(),
        )?;
        tx.commit()?;
        self.persist()?;
        Ok(id)
    }

    pub fn list_proms(&self, profile_id: &str) -> Result<Vec<PromRecord>, VaultError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, profile_id, prom_kind, recorded_at, score, payload_json
             FROM prom_responses WHERE profile_id = ?1 ORDER BY recorded_at ASC",
        )?;
        let rows = stmt.query_map(params![profile_id], |row| {
            Ok(PromRecord {
                id: row.get(0)?,
                profile_id: row.get(1)?,
                prom_kind: row.get(2)?,
                recorded_at: row.get(3)?,
                score: row.get(4)?,
                payload_json: row.get(5)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(VaultError::from)
    }

    /// Pins a clinician's Ed25519 verifying key in the trust store and returns its fingerprint.
    pub fn trust_clinician_key(
        &mut self,
        label: &str,
        pk_b64: &str,
        now_iso: &str,
    ) -> Result<String, VaultError> {
        validate_non_empty(label, "label", 120)?;
        validate_non_empty(now_iso, "now_iso", 64)?;
        let pk_trimmed = pk_b64.trim();
        let fingerprint = compute_key_fingerprint(pk_trimmed)?;

        let tx = self.conn.transaction()?;
        let existing_revoked: Option<Option<String>> = tx
            .query_row(
                "SELECT revoked_at FROM trusted_clinicians WHERE public_key_b64 = ?1",
                params![pk_trimmed],
                |r| r.get(0),
            )
            .optional()?;
        if matches!(existing_revoked, Some(Some(_))) {
            return Err(VaultError::ClinicianKeyRevoked);
        }
        tx.execute(
            "INSERT INTO trusted_clinicians (public_key_b64, label, added_at, revoked_at)
             VALUES (?1, ?2, ?3, NULL)
             ON CONFLICT(public_key_b64) DO UPDATE SET
               label = excluded.label,
               added_at = excluded.added_at",
            params![pk_trimmed, label.trim(), now_iso],
        )?;
        append_audit(
            &tx,
            &self.keys.audit_key,
            now_iso,
            "clinician_trusted",
            None,
            &serde_json::json!({ "label": label.trim(), "fingerprint": fingerprint }).to_string(),
        )?;
        tx.commit()?;
        self.persist()?;
        Ok(fingerprint)
    }

    /// Revokes a clinician Ed25519 key (creates a tombstone row if not previously trusted).
    pub fn revoke_clinician_key(&mut self, pk_b64: &str, now_iso: &str) -> Result<(), VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        let pk_trimmed = pk_b64.trim();
        let _ = validate_ed25519_public_key(pk_trimmed)?;
        let fingerprint = compute_key_fingerprint(pk_trimmed)?;

        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO trusted_clinicians (public_key_b64, label, added_at, revoked_at)
             VALUES (?1, 'revoked', ?2, ?2)
             ON CONFLICT(public_key_b64) DO UPDATE SET revoked_at = excluded.revoked_at",
            params![pk_trimmed, now_iso],
        )?;
        append_audit(
            &tx,
            &self.keys.audit_key,
            now_iso,
            "clinician_revoked",
            None,
            &serde_json::json!({ "fingerprint": fingerprint }).to_string(),
        )?;
        tx.commit()?;
        self.persist()
    }

    pub fn list_trusted_clinicians(&self) -> Result<Vec<TrustedClinician>, VaultError> {
        let mut stmt = self.conn.prepare(
            "SELECT public_key_b64, label, added_at, revoked_at
             FROM trusted_clinicians ORDER BY added_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let pk: String = row.get(0)?;
            Ok((
                pk,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (pk, label, added_at, revoked_at) = row?;
            let fingerprint = compute_key_fingerprint(&pk).unwrap_or_else(|_| "INVALID".into());
            out.push(TrustedClinician {
                public_key_b64: pk,
                label,
                fingerprint,
                added_at,
                revoked_at,
            });
        }
        Ok(out)
    }

    pub fn is_clinician_key_trusted(&self, pk_b64: &str) -> Result<bool, VaultError> {
        let pk_trimmed = pk_b64.trim();
        let row: Option<Option<String>> = self
            .conn
            .query_row(
                "SELECT revoked_at FROM trusted_clinicians WHERE public_key_b64 = ?1",
                params![pk_trimmed],
                |r| r.get(0),
            )
            .optional()?;
        Ok(matches!(row, Some(None)))
    }

    /// Verifies Ed25519 signature, expiry, clinician trust/revocation, and replay deduplication
    /// BEFORE inserting an offline `.kinesis-rx` prescription.
    pub fn import_verified_prescription_ex(
        &mut self,
        profile_id: &str,
        rx: &SignedPrescription,
        imported_at: &str,
        strict_trust: bool,
    ) -> Result<ImportPrescriptionResult, VaultError> {
        validate_non_empty(imported_at, "imported_at", 64)?;
        verify_prescription(rx)?;
        if rx.is_expired(imported_at) {
            return Err(VaultError::PrescriptionExpired);
        }
        let _ = self.get_profile(profile_id)?;

        let pk_trimmed = rx.ed25519_public_key_b64.trim();
        let fingerprint = compute_key_fingerprint(pk_trimmed)?;
        let trust_row: Option<Option<String>> = self
            .conn
            .query_row(
                "SELECT revoked_at FROM trusted_clinicians WHERE public_key_b64 = ?1",
                params![pk_trimmed],
                |r| r.get(0),
            )
            .optional()?;
        let clinician_trusted = match trust_row {
            Some(Some(_)) => return Err(VaultError::ClinicianKeyRevoked),
            Some(None) => true,
            None => false,
        };
        if strict_trust && !clinician_trusted {
            return Err(VaultError::UntrustedClinician);
        }

        let canonical = rx
            .canonical_unsigned_bytes()
            .map_err(|e| VaultError::Serialization(e.to_string()))?;
        let payload_sha256 = hex::encode(Sha256::digest(&canonical));
        let dup: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM prescriptions WHERE profile_id = ?1 AND payload_sha256 = ?2",
                params![profile_id, payload_sha256],
                |r| r.get(0),
            )
            .optional()?;
        if dup.is_some() {
            return Err(VaultError::PrescriptionDuplicate);
        }

        let id = Uuid::now_v7().to_string();
        let payload =
            serde_json::to_string(rx).map_err(|e| VaultError::Serialization(e.to_string()))?;

        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO prescriptions (
                id, profile_id, clinician_label, issued_at_iso, verified_public_key_b64,
                payload_json, imported_at, payload_sha256, expires_at_iso, revoked_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,NULL)",
            params![
                id,
                profile_id,
                rx.clinician_label,
                rx.issued_at_iso,
                pk_trimmed,
                payload,
                imported_at,
                payload_sha256,
                rx.expires_at_iso,
            ],
        )?;
        append_audit(
            &tx,
            &self.keys.audit_key,
            imported_at,
            "prescription_imported",
            Some(profile_id),
            &serde_json::json!({
                "id": id,
                "clinician": rx.clinician_label,
                "fingerprint": fingerprint,
                "trusted": clinician_trusted,
            })
            .to_string(),
        )?;
        tx.commit()?;
        self.persist()?;
        Ok(ImportPrescriptionResult {
            id,
            clinician_trusted,
            key_fingerprint: fingerprint,
        })
    }

    /// Verifies and imports a prescription with `strict_trust = false` (returns prescription ID).
    pub fn import_verified_prescription(
        &mut self,
        profile_id: &str,
        rx: &SignedPrescription,
        imported_at: &str,
    ) -> Result<String, VaultError> {
        self.import_verified_prescription_ex(profile_id, rx, imported_at, false)
            .map(|r| r.id)
    }

    pub fn revoke_prescription(
        &mut self,
        profile_id: &str,
        prescription_id: &str,
        now_iso: &str,
    ) -> Result<(), VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        let tx = self.conn.transaction()?;
        let updated = tx.execute(
            "UPDATE prescriptions SET revoked_at = ?1 WHERE id = ?2 AND profile_id = ?3",
            params![now_iso, prescription_id, profile_id],
        )?;
        if updated == 0 {
            return Err(VaultError::PrescriptionInvalid(format!(
                "prescription not found: {prescription_id}"
            )));
        }
        append_audit(
            &tx,
            &self.keys.audit_key,
            now_iso,
            "prescription_revoked",
            Some(profile_id),
            &serde_json::json!({ "id": prescription_id }).to_string(),
        )?;
        tx.commit()?;
        self.persist()
    }

    pub fn list_prescriptions(
        &self,
        profile_id: &str,
    ) -> Result<Vec<PrescriptionRecord>, VaultError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, profile_id, clinician_label, issued_at_iso, verified_public_key_b64,
                    payload_json, imported_at, expires_at_iso, revoked_at
             FROM prescriptions WHERE profile_id = ?1 ORDER BY imported_at ASC",
        )?;
        let rows = stmt.query_map(params![profile_id], |row| {
            Ok(PrescriptionRecord {
                id: row.get(0)?,
                profile_id: row.get(1)?,
                clinician_label: row.get(2)?,
                issued_at_iso: row.get(3)?,
                verified_public_key_b64: row.get(4)?,
                payload_json: row.get(5)?,
                imported_at: row.get(6)?,
                expires_at_iso: row.get(7)?,
                revoked_at: row.get(8)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(VaultError::from)
    }

    pub fn list_active_prescriptions(
        &self,
        profile_id: &str,
        now_iso: &str,
    ) -> Result<Vec<PrescriptionRecord>, VaultError> {
        Ok(self
            .list_prescriptions(profile_id)?
            .into_iter()
            .filter(|rx| {
                rx.revoked_at.is_none()
                    && rx.expires_at_iso.as_deref().is_none_or(|exp| exp > now_iso)
            })
            .collect())
    }

    /// Recomputes every audit link (`v1` SHA-256 or `v2` keyed HMAC-SHA256) and checks
    /// final count & tip hash against `vault_meta` to catch silent tail truncation.
    pub fn verify_audit_chain(&self) -> Result<u32, VaultError> {
        verify_audit_chain_with_key(&self.conn, &self.keys.audit_key)
    }

    pub fn list_audit_log(&self, limit: u32, offset: u32) -> Result<Vec<AuditEntry>, VaultError> {
        let clamped_limit = limit.clamp(1, 500);
        let mut stmt = self.conn.prepare(
            "SELECT id, ts, action, profile_id, details_json, prev_hash, entry_hash
             FROM audit_log ORDER BY id DESC LIMIT ?1 OFFSET ?2",
        )?;
        let rows = stmt.query_map(params![clamped_limit, offset], |row| {
            Ok(AuditEntry {
                id: row.get(0)?,
                ts: row.get(1)?,
                action: row.get(2)?,
                profile_id: row.get(3)?,
                details_json: row.get(4)?,
                prev_hash: row.get(5)?,
                entry_hash: row.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(VaultError::from)
    }

    /// Rotates the master DEK, re-derives HKDF subkeys, re-wraps all biometric columns,
    /// re-authenticates the audit chain as v2 HMAC-SHA256, persists atomically, and updates keystore.
    pub fn rotate_dek(
        &mut self,
        keystore: &dyn KeyStore,
        key_account: &str,
        now_iso: &str,
    ) -> Result<(), VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        self.verify_audit_chain()?;

        let mut new_dek = Zeroizing::new([0u8; 32]);
        getrandom::getrandom(new_dek.as_mut()).map_err(|e| VaultError::Rng(e.to_string()))?;
        let new_keys = derive_vault_keys(&new_dek);
        let staging_account = format!("{key_account}.rotating");
        keystore.set_dek(&staging_account, &new_dek)?;

        let prev_epoch = self.epoch_seq;
        let next_epoch = prev_epoch.saturating_add(1);

        let rotate_result: Result<Vec<u8>, VaultError> = (|| {
            let tx = self.conn.transaction()?;
            // 1. Re-wrap biometric columns under the new biometric subkey.
            let bio_rows: Vec<(String, String)> = {
                let mut stmt =
                    tx.prepare("SELECT profile_id, signature_json FROM biometric_templates")?;
                let iter = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
                iter.collect::<Result<Vec<_>, _>>()?
            };
            for (pid, wrapped) in bio_rows {
                let vec = open_biometric_template(&self.keys.biometric_key, &pid, &wrapped)?;
                let rewrapped = seal_biometric_template(&new_keys.biometric_key, &pid, &vec)?;
                tx.execute(
                    "UPDATE biometric_templates SET signature_json = ?1 WHERE profile_id = ?2",
                    params![rewrapped, pid],
                )?;
            }

            // 2. Temporarily drop append-only triggers to re-MAC history under the new audit key.
            tx.execute_batch(DROP_AUDIT_TRIGGERS_SQL)?;
            let audit_rows: Vec<(i64, String, String, Option<String>, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, ts, action, profile_id, details_json FROM audit_log ORDER BY id ASC",
                )?;
                let iter = stmt.query_map([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })?;
                iter.collect::<Result<Vec<_>, _>>()?
            };
            let mut prev_hash = GENESIS_HASH.to_string();
            let mut count = 0u64;
            for (id, ts, action, pid, details) in audit_rows {
                let new_hash = compute_audit_hmac_v2(
                    &new_keys.audit_key,
                    id,
                    &prev_hash,
                    &ts,
                    &action,
                    pid.as_deref(),
                    &details,
                );
                tx.execute(
                    "UPDATE audit_log SET prev_hash = ?1, entry_hash = ?2, chain_version = 2 WHERE id = ?3",
                    params![prev_hash, new_hash, id],
                )?;
                prev_hash = new_hash;
                count += 1;
            }
            write_meta(&tx, "audit_count", &count.to_string())?;
            write_meta(&tx, "audit_tip_hash", &prev_hash)?;
            tx.execute_batch(CREATE_AUDIT_TRIGGERS_SQL)?;

            append_audit(
                &tx,
                &new_keys.audit_key,
                now_iso,
                "dek_rotated",
                None,
                &serde_json::json!({ "epoch_seq": next_epoch }).to_string(),
            )?;
            write_meta(&tx, "epoch_seq", &next_epoch.to_string())?;
            tx.commit()?;

            let data = self.conn.serialize(MAIN_DB)?;
            let sealed = seal_v2(&new_keys.envelope_key, next_epoch, &data)?;
            drop(data);
            Ok(sealed)
        })();

        let sealed = match rotate_result {
            Ok(s) => s,
            Err(e) => {
                let _ = self.reload_from_disk();
                let _ = keystore.delete_dek(&staging_account);
                return Err(e);
            }
        };

        if let Err(e) = write_atomic(&self.path, &sealed) {
            let _ = self.reload_from_disk();
            let _ = keystore.delete_dek(&staging_account);
            return Err(e);
        }

        keystore.set_dek(key_account, &new_dek)?;
        let _ = keystore.delete_dek(&staging_account);
        self.dek = new_dek;
        self.keys = new_keys;
        self.epoch_seq = next_epoch;
        self.envelope_version = VERSION_V2;
        Ok(())
    }

    /// Exports a portable passphrase-encrypted `KBAK v1` backup (includes current DEK inside AEAD
    /// so biometric columns and HMAC audit chain can be verified and re-keyed on restore).
    pub fn export_encrypted_backup(&mut self, passphrase: &str) -> Result<Vec<u8>, VaultError> {
        self.verify_audit_chain()?;
        let data = self.conn.serialize(MAIN_DB)?;
        let mut packed = Zeroizing::new(Vec::with_capacity(32 + data.len()));
        packed.extend_from_slice(self.dek.as_ref());
        packed.extend_from_slice(&data);
        drop(data);
        seal_backup(passphrase, self.argon2_cfg, &packed)
    }

    /// Restores a portable `KBAK v1` backup onto `dest_path`, verifies its audit chain,
    /// and immediately rotates to a brand-new device DEK in `keystore`.
    #[allow(clippy::too_many_arguments)]
    pub fn restore_encrypted_backup(
        dest_path: impl Into<PathBuf>,
        backup_bytes: &[u8],
        passphrase: &str,
        keystore: &dyn KeyStore,
        dest_key_account: &str,
        argon2_cfg: Argon2Config,
        now_iso: &str,
    ) -> Result<Self, VaultError> {
        validate_non_empty(now_iso, "now_iso", 64)?;
        let dest_path = dest_path.into();
        let packed = open_backup(passphrase, backup_bytes)?;
        if packed.len() < 32 {
            return Err(VaultError::InvalidEnvelope);
        }
        let mut src_dek = Zeroizing::new([0u8; 32]);
        src_dek.copy_from_slice(&packed[..32]);
        let sqlite_bytes = &packed[32..];
        let src_keys = derive_vault_keys(&src_dek);

        let mut conn = Connection::open_in_memory()?;
        let len = sqlite_bytes.len();
        conn.deserialize_read_exact(MAIN_DB, &mut Cursor::new(sqlite_bytes), len, false)?;
        migrate(&mut conn)?;
        verify_audit_chain_with_key(&conn, &src_keys.audit_key)?;
        let stored_epoch = read_epoch_seq(&conn)?;

        let lock_file = acquire_lock(&dest_path)?;
        let data = conn.serialize(MAIN_DB)?;
        let initial_sealed = seal_v2(&src_keys.envelope_key, stored_epoch, &data)?;
        drop(data);
        write_atomic_no_backup(&dest_path, &initial_sealed)?;

        let mut vault = Self {
            conn,
            path: dest_path,
            _lock_file: lock_file,
            dek: src_dek,
            keys: src_keys,
            envelope_version: VERSION_V2,
            epoch_seq: stored_epoch,
            argon2_cfg,
        };
        vault.rotate_dek(keystore, dest_key_account, now_iso)?;
        Ok(vault)
    }

    /// Builds a portable JSON export for a single profile (omits `pin_hash` and raw templates).
    pub fn export_profile_data(
        &self,
        profile_id: &str,
        now_iso: &str,
    ) -> Result<ProfileDataExport, VaultError> {
        let profile = self.get_profile(profile_id)?;
        let sessions = self.list_sessions(profile_id, None)?;
        let mut session_details = Vec::with_capacity(sessions.len());
        for s in &sessions {
            session_details.push(SessionDetailExport {
                session: s.clone(),
                reps: self.get_session_reps(&s.id)?,
                safety_events: self.get_session_safety_events(&s.id)?,
                fine_motor_metrics: self.get_session_fine_motor_metrics(&s.id)?,
            });
        }
        let proms = self.list_proms(profile_id)?;
        let prescriptions = self.list_prescriptions(profile_id)?;
        Ok(ProfileDataExport {
            exported_at_iso: now_iso.to_string(),
            profile,
            sessions,
            session_details,
            proms,
            prescriptions,
        })
    }

    /// Irreversibly destroys the DEK(s) FIRST (the sole reliable erasure mechanism on
    /// SSD/CoW/journaling filesystems), then shreds the sealed vault, backup, temp, and lock files.
    pub fn cryptographic_shred(
        self,
        keystore: &dyn KeyStore,
        key_account: &str,
    ) -> Result<(), VaultError> {
        let path = self.path;
        let bak_path = backup_path_for(&path);
        let tmp_path = temp_path_for(&path);
        let lock_path = lock_path_for(&path);
        drop(self.conn);
        drop(self.dek);
        drop(self.keys);
        // Delete primary and any staged rotating DEK BEFORE touching disk files so an I/O
        // failure on file unlink can never leave the vault decryptable.
        keystore.delete_dek(key_account)?;
        let _ = keystore.delete_dek(&format!("{key_account}.rotating"));
        // Release OS file lock BEFORE deleting the lock file (required on Windows).
        drop(self._lock_file);
        shred_file(&path)?;
        shred_file(&bak_path)?;
        shred_file(&tmp_path)?;
        if lock_path.exists() {
            let _ = fs::remove_file(&lock_path);
        }
        Ok(())
    }
}

fn read_epoch_seq(conn: &Connection) -> Result<u64, VaultError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM vault_meta WHERE key = 'epoch_seq'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    match raw {
        Some(v) => v.parse::<u64>().map_err(|_| VaultError::InvalidEnvelope),
        None => Ok(0),
    }
}

fn write_meta(tx: &Transaction<'_>, key: &str, value: &str) -> Result<(), VaultError> {
    tx.execute(
        "INSERT INTO vault_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

fn append_audit(
    tx: &Transaction<'_>,
    audit_key: &[u8; 32],
    ts: &str,
    action: &str,
    profile_id: Option<&str>,
    details_json: &str,
) -> Result<(), VaultError> {
    let next_id: i64 = tx.query_row("SELECT COALESCE(MAX(id), 0) + 1 FROM audit_log", [], |r| {
        r.get(0)
    })?;
    let prev_hash: String = tx
        .query_row(
            "SELECT entry_hash FROM audit_log ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or_else(|| GENESIS_HASH.to_string());
    let entry_hash = compute_audit_hmac_v2(
        audit_key,
        next_id,
        &prev_hash,
        ts,
        action,
        profile_id,
        details_json,
    );
    tx.execute(
        "INSERT INTO audit_log (id, ts, action, profile_id, details_json, prev_hash, entry_hash, chain_version)
         VALUES (?1,?2,?3,?4,?5,?6,?7,2)",
        params![next_id, ts, action, profile_id, details_json, prev_hash, entry_hash],
    )?;
    let prev_count: u64 = tx
        .query_row(
            "SELECT value FROM vault_meta WHERE key = 'audit_count'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    write_meta(tx, "audit_count", &(prev_count + 1).to_string())?;
    write_meta(tx, "audit_tip_hash", &entry_hash)?;
    Ok(())
}

fn verify_audit_chain_with_key(conn: &Connection, audit_key: &[u8; 32]) -> Result<u32, VaultError> {
    let mut stmt = conn.prepare(
        "SELECT id, ts, action, profile_id, details_json, prev_hash, entry_hash, chain_version
         FROM audit_log ORDER BY id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, i32>(7)?,
        ))
    })?;

    let mut expected_prev = GENESIS_HASH.to_string();
    let mut count = 0u64;
    let mut saw_v2 = false;
    for row in rows {
        let (id, ts, action, profile_id, details, prev_hash, entry_hash, chain_ver) = row?;
        if prev_hash != expected_prev {
            return Err(VaultError::AuditChainBroken { id });
        }
        if saw_v2 && chain_ver < 2 {
            return Err(VaultError::AuditChainBroken { id });
        }
        let valid = match chain_ver {
            1 => {
                let recomputed = compute_audit_hash_v1(
                    &prev_hash,
                    &ts,
                    &action,
                    profile_id.as_deref(),
                    &details,
                );
                entry_hash == recomputed
            }
            2 => {
                saw_v2 = true;
                verify_audit_hmac_v2(
                    audit_key,
                    id,
                    &prev_hash,
                    &ts,
                    &action,
                    profile_id.as_deref(),
                    &details,
                    &entry_hash,
                )
            }
            _ => false,
        };
        if !valid {
            return Err(VaultError::AuditChainBroken { id });
        }
        expected_prev = entry_hash;
        count = count.saturating_add(1);
    }

    let meta_count_raw: Option<String> = conn
        .query_row(
            "SELECT value FROM vault_meta WHERE key = 'audit_count'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let meta_tip: Option<String> = conn
        .query_row(
            "SELECT value FROM vault_meta WHERE key = 'audit_tip_hash'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    if count > 0 {
        let mc = meta_count_raw
            .as_deref()
            .and_then(|s| s.parse::<u64>().ok())
            .ok_or(VaultError::AuditTruncated)?;
        if mc != count {
            return Err(VaultError::AuditTruncated);
        }
        let mt = meta_tip.ok_or(VaultError::AuditTruncated)?;
        if mt != expected_prev {
            return Err(VaultError::AuditTruncated);
        }
    } else if let Some(raw) = meta_count_raw {
        let mc = raw.parse::<u64>().map_err(|_| VaultError::AuditTruncated)?;
        if mc != 0 {
            return Err(VaultError::AuditTruncated);
        }
    }

    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

fn validate_non_empty(val: &str, field: &str, max_len: usize) -> Result<(), VaultError> {
    let trimmed = val.trim();
    if trimmed.is_empty() || trimmed.chars().count() > max_len {
        return Err(VaultError::InvalidInput(format!(
            "{field} must be 1..={max_len} characters"
        )));
    }
    Ok(())
}

fn validate_finite(val: f64, field: &str) -> Result<(), VaultError> {
    if !val.is_finite() {
        return Err(VaultError::InvalidInput(format!("{field} must be finite")));
    }
    Ok(())
}

fn validate_opt_finite(val: Option<f64>, field: &str) -> Result<(), VaultError> {
    if let Some(v) = val {
        validate_finite(v, field)?;
    }
    Ok(())
}

fn validate_json(val: &str, field: &str) -> Result<(), VaultError> {
    serde_json::from_str::<serde_json::Value>(val)
        .map_err(|_| VaultError::InvalidInput(format!("{field} must be valid JSON")))?;
    Ok(())
}

fn validate_pin_format(pin: &str) -> Result<(), VaultError> {
    if !(4..=64).contains(&pin.chars().count()) {
        return Err(VaultError::InvalidPin);
    }
    Ok(())
}

fn validate_biometric_vector(sig: &[f64; 32]) -> Result<(), VaultError> {
    let mut norm_sq = 0.0;
    for &v in sig {
        if !v.is_finite() {
            return Err(VaultError::InvalidInput(
                "biometric vector contains non-finite value".into(),
            ));
        }
        norm_sq += v * v;
    }
    if norm_sq.sqrt() < 1e-6 {
        return Err(VaultError::InvalidInput(
            "biometric vector norm must be >= 1e-6".into(),
        ));
    }
    Ok(())
}

/// Converts Unix epoch seconds to RFC 3339 UTC (`YYYY-MM-DDTHH:MM:SSZ`) without extra crates
/// using Howard Hinnant's `civil_from_days` algorithm.
fn epoch_s_to_iso(epoch_s: i64) -> String {
    let secs = epoch_s.max(0);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::sign_prescription;
    use crate::envelope::seal as seal_v1;
    use crate::keystore::MemoryKeyStore;
    use kinesis_rx::PrescriptionItem;
    use tempfile::tempdir;

    fn sample_profile(pin: Option<&str>) -> NewProfile {
        NewProfile {
            display_name: "Alex".into(),
            pin: pin.map(str::to_string),
            accessibility_preset: "standard".into(),
            consent_flags_json: r#"{"local_only":true}"#.into(),
            created_at: "2026-12-18T12:00:00Z".into(),
        }
    }

    fn sample_session(profile_id: &str) -> NewSessionRecord {
        NewSessionRecord {
            profile_id: profile_id.to_string(),
            protocol_id: "ortho_shoulder_abduction".into(),
            started_at: "2026-12-18T12:05:00Z".into(),
            ended_at: "2026-12-18T12:12:00Z".into(),
            day_index: 0.0,
            mean_rom_deg: 112.5,
            peak_rom_deg: 118.0,
            rep_count: 2,
            mean_ldlj: Some(-6.4),
            mean_lsi_pct: Some(92.0),
            mean_dtw_score: Some(88.5),
            mean_confidence: 0.94,
            pre_screen_json: "{}".into(),
            post_nprs: Some(2),
            post_rpe: Some(3),
            device_tier: "balanced".into(),
            reps: vec![RepMetricInput {
                rep_index: 1,
                peak_rom_deg: 118.0,
                hold_ms: 1500.0,
                hold_sd_deg: 1.2,
                ldlj_smoothness: Some(-6.4),
                lsi_pct: Some(92.0),
                dtw_score: Some(88.5),
                compensations: vec![],
                target_rom_used_deg: Some(120.0),
                hold_met: Some(true),
                ldlj_concentric: Some(-6.2),
                ldlj_eccentric: Some(-6.6),
                tempo_score: Some(91.0),
            }],
            safety_events: vec![SafetyEventInput {
                ts_ms: 4200.0,
                event_type: "check_in".into(),
                user_nprs: Some(2),
                action_taken: "continued".into(),
            }],
            fine_motor_metrics: vec![FineMotorMetricInput {
                metric_type: "thumb_opposition".into(),
                payload_json: r#"{"accuracy_pct":96.0}"#.into(),
            }],
        }
    }

    fn make_signed_rx(
        sk: &[u8; 32],
        expires_at_iso: Option<&str>,
        ceiling: f64,
    ) -> SignedPrescription {
        let mut rx = SignedPrescription {
            schema_version: 1,
            clinician_label: "Dr. Test, PT".into(),
            issued_at_iso: "2026-12-18T10:00:00Z".into(),
            expires_at_iso: expires_at_iso.map(str::to_string),
            patient_alias: "Alex".into(),
            items: vec![PrescriptionItem {
                protocol_id: "ortho_shoulder_abduction".into(),
                target_rom_deg: 100.0,
                clinician_ceiling_deg: ceiling,
                sets: 3,
                reps_per_set: 10,
                hold_ms: 1500,
                days_per_week: 4,
                notes: "Pain-free arc".into(),
            }],
            ed25519_public_key_b64: String::new(),
            signature_b64: String::new(),
        };
        sign_prescription(&mut rx, sk).unwrap();
        rx
    }

    #[test]
    fn test_encrypted_envelope_hides_sqlite_header_and_rejects_tamper() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("kinesis.kvault");
        let ks = MemoryKeyStore::new();
        let vault =
            PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()).unwrap();
        assert_eq!(vault.envelope_version(), 2);
        assert_eq!(vault.schema_version(), 2);
        drop(vault);

        let disk_bytes = fs::read(&db_path).unwrap();
        assert!(!disk_bytes.starts_with(b"SQLite format 3"));
        assert!(disk_bytes.starts_with(b"KVLT"));
        assert_eq!(u16::from_le_bytes([disk_bytes[4], disk_bytes[5]]), 2);
        assert!(!dir.path().join("kinesis.kvault-wal").exists());
        assert!(!dir.path().join("kinesis.kvault-shm").exists());

        // Wrong DEK fails authentication.
        let wrong_ks = MemoryKeyStore::new();
        let err = PatientVault::open(&db_path, &wrong_ks, "acct", Argon2Config::fast_for_tests());
        assert!(matches!(err, Err(VaultError::AuthenticationFailed)));

        // Flip 1 byte in ciphertext -> AuthenticationFailed (no silent rollback to .bak).
        let mut tampered = disk_bytes;
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        fs::write(&db_path, &tampered).unwrap();
        let err2 = PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests());
        assert!(matches!(err2, Err(VaultError::AuthenticationFailed)));
    }

    #[test]
    fn test_v2_bucket_padding_and_v1_upgrade() {
        let dir = tempdir().unwrap();
        let ks = MemoryKeyStore::new();
        let p1 = dir.path().join("a.kvault");
        let p2 = dir.path().join("b.kvault");

        let mut v1 = PatientVault::open(&p1, &ks, "a", Argon2Config::fast_for_tests()).unwrap();
        let mut v2 = PatientVault::open(&p2, &ks, "b", Argon2Config::fast_for_tests()).unwrap();
        let prof1 = v1.create_profile(sample_profile(None)).unwrap();
        let prof2 = v2.create_profile(sample_profile(None)).unwrap();
        v1.record_session(sample_session(&prof1.id)).unwrap();
        v2.record_session(sample_session(&prof2.id)).unwrap();
        v2.record_session(sample_session(&prof2.id)).unwrap();
        drop(v1);
        drop(v2);

        let len1 = fs::metadata(&p1).unwrap().len();
        let len2 = fs::metadata(&p2).unwrap().len();
        assert_eq!(len1, len2, "64 KiB bucket padding hides minor size deltas");

        // Legacy KVLT v1 envelope transparently upgrades to v2 on open.
        let legacy_path = dir.path().join("legacy.kvault");
        let legacy_dek = ks.get_or_create_dek("legacy").unwrap();
        let conn = Connection::open_in_memory().unwrap();
        let mut c = conn;
        migrate(&mut c).unwrap();
        let raw_db = c.serialize(MAIN_DB).unwrap();
        let v1_bytes = seal_v1(&legacy_dek, &raw_db).unwrap();
        fs::write(&legacy_path, &v1_bytes).unwrap();

        let reopened =
            PatientVault::open(&legacy_path, &ks, "legacy", Argon2Config::fast_for_tests())
                .unwrap();
        assert_eq!(reopened.envelope_version(), 2);
        drop(reopened);
        let upgraded = fs::read(&legacy_path).unwrap();
        assert_eq!(u16::from_le_bytes([upgraded[4], upgraded[5]]), 2);
    }

    #[test]
    fn test_exclusive_lock_and_explicit_backup_recovery() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("locked.kvault");
        let ks = MemoryKeyStore::new();
        let mut v =
            PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()).unwrap();
        let lock_err = PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests());
        assert!(matches!(lock_err, Err(VaultError::VaultLocked)));

        // Write a second commit so a valid rolling `.bak` exists on disk.
        let p = v.create_profile(sample_profile(None)).unwrap();
        v.record_session(sample_session(&p.id)).unwrap();
        assert!(v.has_backup());
        drop(v);

        // Corrupt primary; open() must refuse (no silent rollback).
        let mut bytes = fs::read(&db_path).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 0xFF;
        fs::write(&db_path, &bytes).unwrap();
        assert!(matches!(
            PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()),
            Err(VaultError::AuthenticationFailed)
        ));

        // Explicit recovery succeeds and logs an audit entry.
        let recovered = PatientVault::recover_from_backup(
            &db_path,
            &ks,
            "acct",
            Argon2Config::fast_for_tests(),
            "2026-12-18T13:00:00Z",
        )
        .unwrap();
        assert_eq!(recovered.list_profiles().unwrap().len(), 1);
        assert!(recovered.verify_audit_chain().unwrap() >= 2);
    }

    #[test]
    fn test_round_trip_persistence_pin_and_export() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("kinesis.kvault");
        let ks = MemoryKeyStore::new();

        let profile_id = {
            let mut v =
                PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()).unwrap();
            assert!(matches!(
                v.create_profile(sample_profile(Some("12"))),
                Err(VaultError::InvalidPin)
            ));
            let p = v.create_profile(sample_profile(Some("4829"))).unwrap();
            assert!(p.has_pin);
            assert!(v.authenticate_pin(&p.id, Some("4829")).unwrap());
            assert!(!v.authenticate_pin(&p.id, Some("0000")).unwrap());
            assert!(matches!(
                v.authenticate_pin(&p.id, None),
                Err(VaultError::PinRequired)
            ));
            v.record_session(sample_session(&p.id)).unwrap();
            v.record_prom(PromRecordInput {
                profile_id: p.id.clone(),
                prom_kind: "PSFS".into(),
                recorded_at: "2026-12-18T12:15:00Z".into(),
                score: 6.5,
                payload_json: r#"{"items":[6,7]}"#.into(),
            })
            .unwrap();
            p.id
        };

        let mut v2 =
            PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()).unwrap();
        let sessions = v2.list_sessions(&profile_id, None).unwrap();
        assert_eq!(sessions.len(), 1);
        let reps = v2.get_session_reps(&sessions[0].id).unwrap();
        assert_eq!(reps.len(), 1);
        assert_eq!(reps[0].hold_met, Some(true));
        assert_eq!(reps[0].ldlj_concentric, Some(-6.2));
        assert_eq!(
            v2.get_session_safety_events(&sessions[0].id).unwrap().len(),
            1
        );

        let export = v2
            .export_profile_data(&profile_id, "2026-12-18T12:20:00Z")
            .unwrap();
        let json = serde_json::to_string(&export).unwrap();
        assert!(!json.contains("pin_hash"));
        assert!(!json.contains("4829"));
        assert_eq!(export.sessions.len(), 1);
        assert_eq!(export.session_details.len(), 1);
        assert_eq!(export.session_details[0].fine_motor_metrics.len(), 1);
        assert_eq!(export.proms.len(), 1);
        assert!(v2.verify_audit_chain().unwrap() >= 3);

        // Delete profile also purges sync_outbox rows.
        v2.delete_profile(&profile_id, "2026-12-18T12:25:00Z")
            .unwrap();
        let outbox_cnt: i64 = v2
            .conn
            .query_row("SELECT COUNT(*) FROM sync_outbox", [], |r| r.get(0))
            .unwrap();
        assert_eq!(outbox_cnt, 0);
    }

    #[test]
    fn test_pin_lockout_change_pin_and_transparent_rehash() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("pin.kvault");
        let ks = MemoryKeyStore::new();
        let weak_cfg = Argon2Config {
            m_cost_kib: 128,
            t_cost: 1,
            p_cost: 1,
        };
        let target_cfg = Argon2Config::fast_for_tests();

        let p_id = {
            let mut v = PatientVault::open(&db_path, &ks, "acct", weak_cfg).unwrap();
            let p = v.create_profile(sample_profile(Some("4829"))).unwrap();
            let t0 = 1_700_000_000i64;
            for i in 0..5 {
                let ok = v
                    .authenticate_pin_with_lockout(
                        &p.id,
                        Some("9999"),
                        t0 + i,
                        "2026-12-18T12:00:00Z",
                    )
                    .unwrap();
                assert!(!ok);
            }
            // Locked immediately after 5th failure.
            let locked = v.authenticate_pin_with_lockout(
                &p.id,
                Some("4829"),
                t0 + 10,
                "2026-12-18T12:00:10Z",
            );
            assert!(matches!(locked, Err(VaultError::PinLocked { .. })));
            p.id
        };

        // Reopen with stronger Argon2 params: after 30s, right PIN unlocks AND transparently rehashes.
        let mut v2 = PatientVault::open(&db_path, &ks, "acct", target_cfg).unwrap();
        let before_hash: String = v2
            .conn
            .query_row(
                "SELECT pin_hash FROM profiles WHERE id = ?1",
                params![p_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(pin_needs_rehash(&before_hash, target_cfg));
        assert!(v2
            .authenticate_pin_with_lockout(
                &p_id,
                Some("4829"),
                1_700_000_040,
                "2026-12-18T12:00:40Z",
            )
            .unwrap());
        let after_hash: String = v2
            .conn
            .query_row(
                "SELECT pin_hash FROM profiles WHERE id = ?1",
                params![p_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!pin_needs_rehash(&after_hash, target_cfg));

        // Change PIN requires current PIN.
        assert!(matches!(
            v2.change_pin(&p_id, Some("0000"), Some("7351"), "2026-12-18T12:01:00Z"),
            Err(VaultError::PinMismatch)
        ));
        v2.change_pin(&p_id, Some("4829"), Some("7351"), "2026-12-18T12:01:00Z")
            .unwrap();
        assert!(v2.authenticate_pin(&p_id, Some("7351")).unwrap());
        let audit = v2.list_audit_log(20, 0).unwrap();
        assert!(audit.iter().all(|e| !e.details_json.contains("9999")));
        assert!(audit.iter().all(|e| !e.details_json.contains("7351")));
    }

    #[test]
    fn test_biometric_consent_wrapping_ambiguity_expiry_and_wipe() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("kinesis.kvault");
        let ks = MemoryKeyStore::new();
        let mut v =
            PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()).unwrap();
        let p = v.create_profile(sample_profile(None)).unwrap();
        let p2 = v
            .create_profile(NewProfile {
                display_name: "Jordan".into(),
                ..sample_profile(None)
            })
            .unwrap();

        let mut sig = [0.25_f64; 32];
        sig[0] = 0.9;

        // Zero-norm vector rejected.
        let zero_err = v.enroll_biometric_template(BiometricEnrollment {
            profile_id: p.id.clone(),
            signature: [0.0; 32],
            consent_granted: true,
            consent_timestamp: "2026-12-18T12:01:00Z".into(),
            consent_notice_version: "1.0".into(),
            expires_at: "2027-03-18T12:01:00Z".into(),
        });
        assert!(matches!(zero_err, Err(VaultError::InvalidInput(_))));

        // Without explicit consent -> refused.
        let denied = v.enroll_biometric_template(BiometricEnrollment {
            profile_id: p.id.clone(),
            signature: sig,
            consent_granted: false,
            consent_timestamp: "2026-12-18T12:01:00Z".into(),
            consent_notice_version: "1.0".into(),
            expires_at: "2027-03-18T12:01:00Z".into(),
        });
        assert!(matches!(denied, Err(VaultError::BiometricConsentRequired)));

        // Column-level encryption hides raw floats in biometric_templates.
        v.enroll_biometric_template(BiometricEnrollment {
            profile_id: p.id.clone(),
            signature: sig,
            consent_granted: true,
            consent_timestamp: "2026-12-18T12:01:00Z".into(),
            consent_notice_version: "1.0".into(),
            expires_at: "2027-03-18T12:01:00Z".into(),
        })
        .unwrap();
        let stored_col: String = v
            .conn
            .query_row(
                "SELECT signature_json FROM biometric_templates WHERE profile_id = ?1",
                params![p.id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(stored_col.starts_with("enc:v1:"));
        assert!(!stored_col.contains("0.9"));

        let hit = v
            .match_biometric_template(&sig, "2026-12-20T00:00:00Z")
            .unwrap();
        assert_eq!(hit.as_ref().map(|h| h.0.as_str()), Some(p.id.as_str()));

        // Ambiguous second profile with identical signature rejects auto-match.
        v.enroll_biometric_template(BiometricEnrollment {
            profile_id: p2.id.clone(),
            signature: sig,
            consent_granted: true,
            consent_timestamp: "2026-12-18T12:02:00Z".into(),
            consent_notice_version: "1.0".into(),
            expires_at: "2026-12-25T00:00:00Z".into(),
        })
        .unwrap();
        assert!(v
            .match_biometric_template(&sig, "2026-12-20T00:00:00Z")
            .unwrap()
            .is_none());

        // Purge expired removes p2 only, resolving ambiguity for p1.
        assert_eq!(
            v.purge_expired_biometrics("2026-12-26T00:00:00Z").unwrap(),
            1
        );
        assert_eq!(
            v.match_biometric_template(&sig, "2026-12-26T00:00:00Z")
                .unwrap()
                .map(|h| h.0),
            Some(p.id.clone())
        );

        assert!(v
            .match_biometric_template(&sig, "2027-04-01T00:00:00Z")
            .unwrap()
            .is_none());

        v.wipe_biometric_template(&p.id, "2026-12-27T00:00:00Z")
            .unwrap();
        assert!(!v.get_profile(&p.id).unwrap().biometric_enrolled);
        assert!(v.verify_audit_chain().unwrap() >= 4);
    }

    #[test]
    fn test_prescription_trust_expiry_dedup_and_revocation() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("rx.kvault");
        let ks = MemoryKeyStore::new();
        let mut v =
            PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()).unwrap();
        let p = v.create_profile(sample_profile(None)).unwrap();

        let mut sk = [0u8; 32];
        getrandom::getrandom(&mut sk).unwrap();
        let rx = make_signed_rx(&sk, Some("2027-01-18T10:00:00Z"), 120.0);

        // Strict trust rejects untrusted clinician key.
        assert!(matches!(
            v.import_verified_prescription_ex(&p.id, &rx, "2026-12-18T12:00:00Z", true),
            Err(VaultError::UntrustedClinician)
        ));

        // Pin clinician key & verify fingerprint format.
        let fp = v
            .trust_clinician_key(
                "Dr. Test, PT",
                &rx.ed25519_public_key_b64,
                "2026-12-18T11:00:00Z",
            )
            .unwrap();
        assert_eq!(fp.len(), 19);
        assert!(v
            .is_clinician_key_trusted(&rx.ed25519_public_key_b64)
            .unwrap());

        // Valid import succeeds.
        let res = v
            .import_verified_prescription_ex(&p.id, &rx, "2026-12-18T12:00:00Z", true)
            .unwrap();
        assert!(res.clinician_trusted);
        assert_eq!(res.key_fingerprint, fp);

        // Duplicate replay rejected.
        assert!(matches!(
            v.import_verified_prescription_ex(&p.id, &rx, "2026-12-18T12:01:00Z", true),
            Err(VaultError::PrescriptionDuplicate)
        ));

        // Expired prescription rejected.
        assert!(matches!(
            v.import_verified_prescription_ex(&p.id, &rx, "2027-02-01T00:00:00Z", true),
            Err(VaultError::PrescriptionExpired)
        ));

        // Tampered numeric field rejected.
        let mut tampered = rx.clone();
        tampered.items[0].clinician_ceiling_deg = 175.0;
        assert!(matches!(
            v.import_verified_prescription(&p.id, &tampered, "2026-12-18T12:05:00Z"),
            Err(VaultError::SignatureInvalid)
        ));

        // Revoked prescription excluded from active list.
        v.revoke_prescription(&p.id, &res.id, "2026-12-19T00:00:00Z")
            .unwrap();
        assert!(v
            .list_active_prescriptions(&p.id, "2026-12-19T01:00:00Z")
            .unwrap()
            .is_empty());

        // Revoked clinician key blocks new prescriptions.
        v.revoke_clinician_key(&rx.ed25519_public_key_b64, "2026-12-20T00:00:00Z")
            .unwrap();
        let rx2 = make_signed_rx(&sk, Some("2027-03-01T00:00:00Z"), 130.0);
        assert!(matches!(
            v.import_verified_prescription_ex(&p.id, &rx2, "2026-12-20T01:00:00Z", false),
            Err(VaultError::ClinicianKeyRevoked)
        ));
    }

    #[test]
    fn test_audit_chain_triggers_truncation_and_shred() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("kinesis.kvault");
        let ks = MemoryKeyStore::new();
        let mut v =
            PatientVault::open(&db_path, &ks, "acct", Argon2Config::fast_for_tests()).unwrap();
        let p = v.create_profile(sample_profile(None)).unwrap();
        v.record_session(sample_session(&p.id)).unwrap();
        assert!(v.verify_audit_chain().unwrap() >= 2);
        assert!(v.has_backup());

        // Append-only triggers block direct UPDATE and DELETE.
        assert!(v
            .conn
            .execute("UPDATE audit_log SET action = 'tampered' WHERE id = 1", [])
            .is_err());
        assert!(v
            .conn
            .execute(
                "DELETE FROM audit_log WHERE id = (SELECT MAX(id) FROM audit_log)",
                [],
            )
            .is_err());

        // Dropping triggers and deleting tail row triggers AuditTruncated.
        v.conn.execute_batch(DROP_AUDIT_TRIGGERS_SQL).unwrap();
        v.conn
            .execute(
                "DELETE FROM audit_log WHERE id = (SELECT MAX(id) FROM audit_log)",
                [],
            )
            .unwrap();
        assert!(matches!(
            v.verify_audit_chain(),
            Err(VaultError::AuditTruncated)
        ));

        // Mutating row 1 triggers AuditChainBroken.
        v.conn
            .execute("UPDATE audit_log SET action = 'tampered' WHERE id = 1", [])
            .unwrap();
        assert!(matches!(
            v.verify_audit_chain(),
            Err(VaultError::AuditChainBroken { id: 1 })
        ));

        v.cryptographic_shred(&ks, "acct").unwrap();
        assert!(!db_path.exists());
        assert!(!backup_path_for(&db_path).exists());
        assert!(!temp_path_for(&db_path).exists());
        assert!(!lock_path_for(&db_path).exists());
        assert!(!ks.contains("acct"));
    }

    #[test]
    fn test_rotate_dek_and_encrypted_backup_restore() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("orig.kvault");
        let ks1 = MemoryKeyStore::new();
        let mut v =
            PatientVault::open(&db_path, &ks1, "acct1", Argon2Config::fast_for_tests()).unwrap();
        let old_dek = ks1.get_or_create_dek("acct1").unwrap();
        let p = v.create_profile(sample_profile(Some("1234"))).unwrap();
        let mut sig = [0.25_f64; 32];
        sig[1] = 0.85;
        v.enroll_biometric_template(BiometricEnrollment {
            profile_id: p.id.clone(),
            signature: sig,
            consent_granted: true,
            consent_timestamp: "2026-12-18T12:00:00Z".into(),
            consent_notice_version: "1.0".into(),
            expires_at: "2027-06-01T00:00:00Z".into(),
        })
        .unwrap();
        v.record_session(sample_session(&p.id)).unwrap();

        // Rotate DEK: old DEK can no longer open file, biometric & audit remain intact.
        v.rotate_dek(&ks1, "acct1", "2026-12-18T12:30:00Z").unwrap();
        let new_dek = ks1.get_or_create_dek("acct1").unwrap();
        assert_ne!(*old_dek, *new_dek);
        assert!(v.verify_audit_chain().unwrap() >= 4);
        assert_eq!(
            v.match_biometric_template(&sig, "2026-12-20T00:00:00Z")
                .unwrap()
                .map(|m| m.0),
            Some(p.id.clone())
        );

        let disk = fs::read(&db_path).unwrap();
        let old_keys = derive_vault_keys(&old_dek);
        assert!(matches!(
            open_any(&old_dek, &old_keys.envelope_key, &disk),
            Err(VaultError::AuthenticationFailed)
        ));

        // Portable backup: weak passphrase rejected, wrong passphrase rejected, restore gets fresh DEK.
        assert!(matches!(
            v.export_encrypted_backup("short"),
            Err(VaultError::WeakPassphrase)
        ));
        let backup = v
            .export_encrypted_backup("correct horse battery staple")
            .unwrap();
        drop(v);

        let ks2 = MemoryKeyStore::new();
        let restore_path = dir.path().join("restored.kvault");
        assert!(matches!(
            PatientVault::restore_encrypted_backup(
                &restore_path,
                &backup,
                "wrong passphrase here",
                &ks2,
                "acct2",
                Argon2Config::fast_for_tests(),
                "2026-12-19T00:00:00Z",
            ),
            Err(VaultError::AuthenticationFailed)
        ));

        let restored = PatientVault::restore_encrypted_backup(
            &restore_path,
            &backup,
            "correct horse battery staple",
            &ks2,
            "acct2",
            Argon2Config::fast_for_tests(),
            "2026-12-19T00:00:00Z",
        )
        .unwrap();
        let restored_dek = ks2.get_or_create_dek("acct2").unwrap();
        assert_ne!(*restored_dek, *new_dek);
        assert_eq!(restored.list_sessions(&p.id, None).unwrap().len(), 1);
        assert!(restored.verify_audit_chain().unwrap() >= 5);
        assert_eq!(
            restored
                .match_biometric_template(&sig, "2026-12-20T00:00:00Z")
                .unwrap()
                .map(|m| m.0),
            Some(p.id)
        );
    }
}
