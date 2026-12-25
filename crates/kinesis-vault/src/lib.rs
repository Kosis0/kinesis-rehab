//! AEAD-sealed in-memory SQLite vault (`KVLT v2`, `XChaCha20-Poly1305`) for KINESIS v3.
//!
//! Active SQLite operates strictly in RAM so no plaintext `.db`, `-wal`, or
//! `-shm` files ever touch disk. Every mutation commits atomically to a 64 KiB
//! bucket-padded authenticated `KVLT v2` envelope using HKDF-SHA256 subkeys
//! derived from an OS-Keyring-stored 256-bit master DEK, with an append-only
//! keyed HMAC-SHA256 audit log, exclusive process lock, encrypted backups, and
//! clinician trust pinning.

pub mod crypto;
pub mod envelope;
pub mod error;
pub mod keystore;
pub mod models;
pub mod schema;
pub mod vault;

pub use crypto::{
    compute_audit_hmac_v2, compute_key_fingerprint, cosine_similarity_32, derive_backup_key,
    derive_vault_keys, hash_pin, open_biometric_template, pin_needs_rehash,
    seal_biometric_template, sign_prescription, validate_ed25519_public_key, verify_audit_hmac_v2,
    verify_pin, verify_prescription, Argon2Config, VaultKeys, BIOMETRIC_MATCH_THRESHOLD,
};
pub use error::VaultError;
pub use keystore::{KeyStore, MemoryKeyStore, OsKeyringStore};
pub use models::{
    AuditEntry, BiometricEnrollment, FineMotorMetricInput, ImportPrescriptionResult, NewProfile,
    NewSessionRecord, PrescriptionRecord, ProfileDataExport, ProfileRecord, PromRecord,
    PromRecordInput, RepMetricInput, SafetyEventInput, SessionDetailExport, SessionRecord,
    TrustedClinician,
};
pub use vault::PatientVault;
