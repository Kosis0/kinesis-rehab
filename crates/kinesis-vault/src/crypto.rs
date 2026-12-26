use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use kinesis_rx::SignedPrescription;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::error::VaultError;

type HmacSha256 = Hmac<Sha256>;

/// Default cosine-similarity match threshold for strictly opt-in 32-dim face profile matching.
pub const BIOMETRIC_MATCH_THRESHOLD: f64 = 0.94;

const HKDF_SALT: &[u8] = b"com.kinesis.rehab.hkdf.v1";
const INFO_ENVELOPE: &[u8] = b"kinesis-vault-v1/envelope";
const INFO_AUDIT: &[u8] = b"kinesis-vault-v1/audit-hmac";
const INFO_BIOMETRIC: &[u8] = b"kinesis-vault-v1/biometric-wrap";
const BIO_ENC_PREFIX: &str = "enc:v1:";
const AUDIT_V2_DOMAIN: &[u8] = b"KINESIS-AUDIT-V2\0";

/// Domain-separated subkeys derived from the OS-Keyring-stored master DEK via HKDF-SHA256.
pub struct VaultKeys {
    pub envelope_key: Zeroizing<[u8; 32]>,
    pub audit_key: Zeroizing<[u8; 32]>,
    pub biometric_key: Zeroizing<[u8; 32]>,
}

/// Derives independent envelope AEAD, audit HMAC, and biometric-column AEAD keys.
pub fn derive_vault_keys(master_dek: &[u8; 32]) -> VaultKeys {
    let hk = Hkdf::<Sha256>::new(Some(HKDF_SALT), master_dek);
    let mut env_k = Zeroizing::new([0u8; 32]);
    let mut aud_k = Zeroizing::new([0u8; 32]);
    let mut bio_k = Zeroizing::new([0u8; 32]);
    hk.expand(INFO_ENVELOPE, env_k.as_mut())
        .expect("32-byte HKDF output always fits SHA-256");
    hk.expand(INFO_AUDIT, aud_k.as_mut())
        .expect("32-byte HKDF output always fits SHA-256");
    hk.expand(INFO_BIOMETRIC, bio_k.as_mut())
        .expect("32-byte HKDF output always fits SHA-256");
    VaultKeys {
        envelope_key: env_k,
        audit_key: aud_k,
        biometric_key: bio_k,
    }
}

/// Configurable Argon2id parameters (OWASP default for production; lightweight option for tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Argon2Config {
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl Default for Argon2Config {
    /// OWASP recommended minimum Argon2id baseline (`19 MiB`, `t=2`, `p=1`).
    fn default() -> Self {
        Self {
            m_cost_kib: 19_456,
            t_cost: 2,
            p_cost: 1,
        }
    }
}

impl Argon2Config {
    /// Fast configuration strictly for deterministic unit tests.
    pub fn fast_for_tests() -> Self {
        Self {
            m_cost_kib: 256,
            t_cost: 1,
            p_cost: 1,
        }
    }

    /// Rejects extreme or zero parameters (prevents DoS from crafted backup headers).
    pub fn validate_bounds(self) -> Result<(), VaultError> {
        if !(64..=262_144).contains(&self.m_cost_kib)
            || !(1..=16).contains(&self.t_cost)
            || !(1..=8).contains(&self.p_cost)
        {
            return Err(VaultError::InvalidEnvelope);
        }
        Ok(())
    }

    fn build(self) -> Result<Argon2<'static>, VaultError> {
        self.validate_bounds()?;
        let params = Params::new(self.m_cost_kib, self.t_cost, self.p_cost, None)
            .map_err(|e| VaultError::KeyStore(format!("invalid Argon2 params: {e}")))?;
        Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
    }
}

/// Derives a 256-bit backup encryption key from a user passphrase and random salt via Argon2id.
pub fn derive_backup_key(
    passphrase: &str,
    salt: &[u8; 16],
    cfg: Argon2Config,
) -> Result<Zeroizing<[u8; 32]>, VaultError> {
    cfg.validate_bounds()?;
    let argon2 = cfg.build()?;
    let mut out = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, out.as_mut())
        .map_err(|e| VaultError::KeyStore(format!("backup key derivation failed: {e}")))?;
    Ok(out)
}

/// Hashes a user PIN using Argon2id and a 16-byte OS CSPRNG salt.
pub fn hash_pin(pin: &str, cfg: Argon2Config) -> Result<String, VaultError> {
    let mut salt_bytes = [0u8; 16];
    getrandom::getrandom(&mut salt_bytes).map_err(|e| VaultError::Rng(e.to_string()))?;
    let salt = SaltString::encode_b64(&salt_bytes)
        .map_err(|e| VaultError::KeyStore(format!("salt encoding failed: {e}")))?;
    let argon2 = cfg.build()?;
    let hash = argon2
        .hash_password(pin.as_bytes(), &salt)
        .map_err(|e| VaultError::KeyStore(format!("PIN hashing failed: {e}")))?;
    Ok(hash.to_string())
}

/// Verifies a plaintext PIN against a stored PHC Argon2id hash string.
/// Validates parsed `m`, `t`, `p` bounds first so crafted backups cannot trigger OOM DoS.
pub fn verify_pin(pin: &str, phc_hash: &str) -> Result<bool, VaultError> {
    let parsed = PasswordHash::new(phc_hash)
        .map_err(|e| VaultError::KeyStore(format!("corrupt PIN hash: {e}")))?;
    let m = parsed
        .params
        .get_decimal("m")
        .unwrap_or(Argon2Config::default().m_cost_kib);
    let t = parsed
        .params
        .get_decimal("t")
        .unwrap_or(Argon2Config::default().t_cost);
    let p = parsed
        .params
        .get_decimal("p")
        .unwrap_or(Argon2Config::default().p_cost);
    Argon2Config {
        m_cost_kib: m,
        t_cost: t,
        p_cost: p,
    }
    .validate_bounds()?;
    Ok(Argon2::default()
        .verify_password(pin.as_bytes(), &parsed)
        .is_ok())
}

/// Returns `true` when an existing PHC Argon2id PIN hash uses weaker parameters than `target`.
pub fn pin_needs_rehash(phc_hash: &str, target: Argon2Config) -> bool {
    let Ok(parsed) = PasswordHash::new(phc_hash) else {
        return false;
    };
    let get_u32 = |name: &str| -> Option<u32> { parsed.params.get_decimal(name) };
    match (get_u32("m"), get_u32("t"), get_u32("p")) {
        (Some(m), Some(t), Some(p)) => {
            m < target.m_cost_kib || t < target.t_cost || p < target.p_cost
        }
        _ => true,
    }
}

/// Encrypts a 32-dim biometric vector with the derived biometric subkey and `profile_id` AAD.
pub fn seal_biometric_template(
    key: &[u8; 32],
    profile_id: &str,
    sig: &[f64; 32],
) -> Result<String, VaultError> {
    let json = Zeroizing::new(
        serde_json::to_vec(sig).map_err(|e| VaultError::Serialization(e.to_string()))?,
    );
    let mut nonce_bytes = [0u8; 24];
    getrandom::getrandom(&mut nonce_bytes).map_err(|e| VaultError::Rng(e.to_string()))?;
    let cipher = XChaCha20Poly1305::new(key.into());
    let ct = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &json,
                aad: profile_id.as_bytes(),
            },
        )
        .map_err(|_| VaultError::AuthenticationFailed)?;
    let mut combined = Zeroizing::new(Vec::with_capacity(24 + ct.len()));
    combined.extend_from_slice(&nonce_bytes);
    combined.extend_from_slice(&ct);
    Ok(format!("{BIO_ENC_PREFIX}{}", BASE64.encode(&*combined)))
}

/// Decrypts an `"enc:v1:..."` biometric column (or parses legacy v1 plaintext JSON arrays).
pub fn open_biometric_template(
    key: &[u8; 32],
    profile_id: &str,
    stored: &str,
) -> Result<Zeroizing<[f64; 32]>, VaultError> {
    let arr: [f64; 32] = if let Some(b64) = stored.strip_prefix(BIO_ENC_PREFIX) {
        let raw = Zeroizing::new(
            BASE64
                .decode(b64.trim())
                .map_err(|_| VaultError::AuthenticationFailed)?,
        );
        if raw.len() < 24 + 16 {
            return Err(VaultError::AuthenticationFailed);
        }
        let cipher = XChaCha20Poly1305::new(key.into());
        let pt = Zeroizing::new(
            cipher
                .decrypt(
                    XNonce::from_slice(&raw[..24]),
                    Payload {
                        msg: &raw[24..],
                        aad: profile_id.as_bytes(),
                    },
                )
                .map_err(|_| VaultError::AuthenticationFailed)?,
        );
        serde_json::from_slice(&pt).map_err(|e| VaultError::Serialization(e.to_string()))?
    } else {
        serde_json::from_str(stored).map_err(|e| VaultError::Serialization(e.to_string()))?
    };
    if arr.iter().any(|v| !v.is_finite()) {
        return Err(VaultError::InvalidInput(
            "stored biometric vector contains non-finite value".into(),
        ));
    }
    Ok(Zeroizing::new(arr))
}

fn feed_audit_v2_mac(
    mac: &mut HmacSha256,
    id: i64,
    prev_hash: &str,
    ts: &str,
    action: &str,
    profile_id: Option<&str>,
    details_json: &str,
) {
    let feed_lp = |m: &mut HmacSha256, bytes: &[u8]| {
        let len = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        m.update(&len.to_le_bytes());
        m.update(bytes);
    };
    mac.update(AUDIT_V2_DOMAIN);
    mac.update(&id.to_le_bytes());
    feed_lp(mac, prev_hash.as_bytes());
    feed_lp(mac, ts.as_bytes());
    feed_lp(mac, action.as_bytes());
    match profile_id {
        Some(pid) => {
            mac.update(&[1u8]);
            feed_lp(mac, pid.as_bytes());
        }
        None => {
            mac.update(&[0u8]);
            mac.update(&0u32.to_le_bytes());
        }
    }
    feed_lp(mac, details_json.as_bytes());
}

/// Computes a length-prefixed keyed HMAC-SHA256 audit link (chain version 2).
pub fn compute_audit_hmac_v2(
    audit_key: &[u8; 32],
    id: i64,
    prev_hash: &str,
    ts: &str,
    action: &str,
    profile_id: Option<&str>,
    details_json: &str,
) -> String {
    let mut mac =
        <HmacSha256 as Mac>::new_from_slice(audit_key).expect("HMAC accepts any key length");
    feed_audit_v2_mac(
        &mut mac,
        id,
        prev_hash,
        ts,
        action,
        profile_id,
        details_json,
    );
    hex::encode(mac.finalize().into_bytes())
}

/// Constant-time verification of a chain-version-2 HMAC-SHA256 audit entry.
#[allow(clippy::too_many_arguments)]
pub fn verify_audit_hmac_v2(
    audit_key: &[u8; 32],
    id: i64,
    prev_hash: &str,
    ts: &str,
    action: &str,
    profile_id: Option<&str>,
    details_json: &str,
    expected_hex: &str,
) -> bool {
    let Ok(expected) = hex::decode(expected_hex) else {
        return false;
    };
    let mut mac =
        <HmacSha256 as Mac>::new_from_slice(audit_key).expect("HMAC accepts any key length");
    feed_audit_v2_mac(
        &mut mac,
        id,
        prev_hash,
        ts,
        action,
        profile_id,
        details_json,
    );
    mac.verify_slice(&expected).is_ok()
}

/// Legacy v1 unkeyed SHA-256 pipe-delimited audit hash (strictly for verifying migrated v1 rows).
pub fn compute_audit_hash_v1(
    prev_hash: &str,
    ts: &str,
    action: &str,
    profile_id: Option<&str>,
    details_json: &str,
) -> String {
    let mut hasher = Sha256::new();
    let pid = profile_id.unwrap_or("");
    hasher.update(format!("{prev_hash}|{ts}|{action}|{pid}|{details_json}").as_bytes());
    hex::encode(hasher.finalize())
}

/// Decodes and validates a base64-encoded 32-byte Ed25519 verifying key.
pub fn validate_ed25519_public_key(pk_b64: &str) -> Result<[u8; 32], VaultError> {
    let raw = BASE64
        .decode(pk_b64.trim())
        .map_err(|_| VaultError::SignatureInvalid)?;
    let bytes: [u8; 32] = raw.try_into().map_err(|_| VaultError::SignatureInvalid)?;
    VerifyingKey::from_bytes(&bytes).map_err(|_| VaultError::SignatureInvalid)?;
    Ok(bytes)
}

/// Computes a human-verifiable `XXXX-XXXX-XXXX-XXXX` SHA-256 fingerprint for a clinician key.
pub fn compute_key_fingerprint(pk_b64: &str) -> Result<String, VaultError> {
    let bytes = validate_ed25519_public_key(pk_b64)?;
    let digest = Sha256::digest(bytes);
    let h = hex::encode_upper(&digest[..8]);
    Ok(format!(
        "{}-{}-{}-{}",
        &h[0..4],
        &h[4..8],
        &h[8..12],
        &h[12..16]
    ))
}

/// Signs an offline `.kinesis-rx` prescription bundle with an Ed25519 signing key.
pub fn sign_prescription(
    rx: &mut SignedPrescription,
    signing_key_bytes: &[u8; 32],
) -> Result<(), VaultError> {
    rx.validate_structure()
        .map_err(|e| VaultError::PrescriptionInvalid(e.to_string()))?;
    let payload = rx
        .canonical_unsigned_bytes()
        .map_err(|e| VaultError::Serialization(e.to_string()))?;
    let signing_key = SigningKey::from_bytes(signing_key_bytes);
    let verifying_key = signing_key.verifying_key();
    let signature = signing_key.sign(&payload);
    rx.ed25519_public_key_b64 = BASE64.encode(verifying_key.to_bytes());
    rx.signature_b64 = BASE64.encode(signature.to_bytes());
    Ok(())
}

/// Validates structure and verifies the Ed25519 signature of a `.kinesis-rx` prescription bundle.
pub fn verify_prescription(rx: &SignedPrescription) -> Result<(), VaultError> {
    rx.validate_structure()
        .map_err(|e| VaultError::PrescriptionInvalid(e.to_string()))?;
    let pk_bytes = validate_ed25519_public_key(&rx.ed25519_public_key_b64)?;
    let sig_vec = BASE64
        .decode(rx.signature_b64.trim())
        .map_err(|_| VaultError::SignatureInvalid)?;
    let sig_bytes: [u8; 64] = sig_vec
        .try_into()
        .map_err(|_| VaultError::SignatureInvalid)?;
    let verifying_key =
        VerifyingKey::from_bytes(&pk_bytes).map_err(|_| VaultError::SignatureInvalid)?;
    let signature = Signature::from_bytes(&sig_bytes);
    let payload = rx
        .canonical_unsigned_bytes()
        .map_err(|e| VaultError::Serialization(e.to_string()))?;
    verifying_key
        .verify(&payload, &signature)
        .map_err(|_| VaultError::SignatureInvalid)
}

/// Scale-invariant cosine similarity across two 32-dimensional craniofacial signatures.
pub fn cosine_similarity_32(a: &[f64; 32], b: &[f64; 32]) -> f64 {
    let mut dot = 0.0;
    let mut na = 0.0;
    let mut nb = 0.0;
    for i in 0..32 {
        let ai = if a[i].is_finite() { a[i] } else { 0.0 };
        let bi = if b[i].is_finite() { b[i] } else { 0.0 };
        dot += ai * bi;
        na += ai * ai;
        nb += bi * bi;
    }
    let denom = (na * nb).sqrt();
    if denom < 1e-12 {
        0.0
    } else {
        (dot / denom).clamp(-1.0, 1.0)
    }
}
