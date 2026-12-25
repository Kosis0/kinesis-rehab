use rusqlite::Connection;

use crate::error::VaultError;

pub const SCHEMA_VERSION: i32 = 2;

pub(crate) const DROP_AUDIT_TRIGGERS_SQL: &str = r#"
DROP TRIGGER IF EXISTS trg_audit_log_no_update;
DROP TRIGGER IF EXISTS trg_audit_log_no_delete;
"#;

pub(crate) const CREATE_AUDIT_TRIGGERS_SQL: &str = r#"
CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
    SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
    SELECT RAISE(ABORT, 'audit_log is append-only');
END;
"#;

const MIGRATION_V2: &str = r#"
CREATE TABLE IF NOT EXISTS vault_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trusted_clinicians (
    public_key_b64 TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    added_at TEXT NOT NULL,
    revoked_at TEXT
);

ALTER TABLE profiles ADD COLUMN failed_pin_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profiles ADD COLUMN locked_until_epoch_s INTEGER NOT NULL DEFAULT 0;

ALTER TABLE rep_metrics ADD COLUMN target_rom_used_deg REAL;
ALTER TABLE rep_metrics ADD COLUMN hold_met INTEGER;
ALTER TABLE rep_metrics ADD COLUMN ldlj_concentric REAL;
ALTER TABLE rep_metrics ADD COLUMN ldlj_eccentric REAL;
ALTER TABLE rep_metrics ADD COLUMN tempo_score REAL;

ALTER TABLE prescriptions ADD COLUMN payload_sha256 TEXT NOT NULL DEFAULT '';
ALTER TABLE prescriptions ADD COLUMN expires_at_iso TEXT;
ALTER TABLE prescriptions ADD COLUMN revoked_at TEXT;

ALTER TABLE audit_log ADD COLUMN chain_version INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_prescriptions_dedup
    ON prescriptions(profile_id, payload_sha256)
    WHERE payload_sha256 != '';

CREATE INDEX IF NOT EXISTS idx_sessions_profile_proto_day
    ON sessions(profile_id, protocol_id, day_index, started_at);
CREATE INDEX IF NOT EXISTS idx_rep_metrics_session ON rep_metrics(session_id);
CREATE INDEX IF NOT EXISTS idx_safety_events_session ON safety_events(session_id);
CREATE INDEX IF NOT EXISTS idx_fine_motor_session ON fine_motor_metrics(session_id);
CREATE INDEX IF NOT EXISTS idx_proms_profile_time ON prom_responses(profile_id, recorded_at);
CREATE INDEX IF NOT EXISTS idx_prescriptions_profile ON prescriptions(profile_id);
CREATE INDEX IF NOT EXISTS idx_sync_outbox_profile ON sync_outbox(profile_id);
"#;

const MIGRATION_V1: &str = r#"
CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    pin_hash TEXT,
    accessibility_preset TEXT NOT NULL DEFAULT 'standard',
    consent_flags_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS biometric_templates (
    profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
    signature_json TEXT NOT NULL,
    consent_granted INTEGER NOT NULL CHECK(consent_granted = 1),
    consent_timestamp TEXT NOT NULL,
    consent_notice_version TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    protocol_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    day_index REAL NOT NULL,
    mean_rom_deg REAL NOT NULL,
    peak_rom_deg REAL NOT NULL,
    rep_count INTEGER NOT NULL,
    mean_ldlj REAL,
    mean_lsi_pct REAL,
    mean_dtw_score REAL,
    mean_confidence REAL NOT NULL,
    pre_screen_json TEXT NOT NULL DEFAULT '{}',
    post_nprs INTEGER,
    post_rpe INTEGER,
    device_tier TEXT NOT NULL DEFAULT 'balanced'
);

CREATE TABLE IF NOT EXISTS rep_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    rep_index INTEGER NOT NULL,
    peak_rom_deg REAL NOT NULL,
    hold_ms REAL NOT NULL,
    hold_sd_deg REAL NOT NULL,
    ldlj_smoothness REAL,
    lsi_pct REAL,
    dtw_score REAL,
    compensations_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS fine_motor_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    metric_type TEXT NOT NULL,
    payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS safety_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    ts_ms REAL NOT NULL,
    event_type TEXT NOT NULL,
    user_nprs INTEGER,
    action_taken TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prom_responses (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    prom_kind TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    score REAL NOT NULL,
    payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prescriptions (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    clinician_label TEXT NOT NULL,
    issued_at_iso TEXT NOT NULL,
    verified_public_key_b64 TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    action TEXT NOT NULL,
    profile_id TEXT,
    details_json TEXT NOT NULL DEFAULT '{}',
    prev_hash TEXT NOT NULL,
    entry_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_outbox (
    event_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    numeric_payload_json TEXT NOT NULL
);
"#;

/// Applies required pragmas and forward-only SQLite schema migrations.
/// Returns `Ok(true)` if any migration ran and the vault should be re-persisted.
pub fn migrate(conn: &mut Connection) -> Result<bool, VaultError> {
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;")?;
    let current: i32 = conn.query_row("PRAGMA user_version;", [], |row| row.get(0))?;
    if current > SCHEMA_VERSION {
        return Err(VaultError::UnsupportedVersion(current as u16));
    }
    let mut migrated = false;
    if current < 1 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V1)?;
        tx.execute_batch("PRAGMA user_version = 1;")?;
        tx.commit()?;
        migrated = true;
    }
    if current < 2 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V2)?;
        tx.execute_batch(CREATE_AUDIT_TRIGGERS_SQL)?;
        let audit_count: i64 =
            tx.query_row("SELECT COUNT(*) FROM audit_log;", [], |row| row.get(0))?;
        let audit_tip: String = tx
            .query_row(
                "SELECT entry_hash FROM audit_log ORDER BY id DESC LIMIT 1;",
                [],
                |row| row.get(0),
            )
            .unwrap_or_else(|_| {
                "0000000000000000000000000000000000000000000000000000000000000000".to_string()
            });
        tx.execute(
            "INSERT OR IGNORE INTO vault_meta (key, value) VALUES ('epoch_seq', '0')",
            [],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO vault_meta (key, value) VALUES ('audit_count', ?1)",
            [audit_count.to_string()],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO vault_meta (key, value) VALUES ('audit_tip_hash', ?1)",
            [audit_tip],
        )?;
        tx.execute_batch("PRAGMA user_version = 2;")?;
        tx.commit()?;
        migrated = true;
    }
    Ok(migrated)
}
