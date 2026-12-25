use thiserror::Error;

/// Errors returned by [`crate::PatientVault`], keystore, envelope, and crypto operations.
#[derive(Debug, Error)]
pub enum VaultError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("invalid vault envelope header or truncated file")]
    InvalidEnvelope,
    #[error("unsupported vault envelope version: {0}")]
    UnsupportedVersion(u16),
    #[error("vault decryption or authentication tag verification failed")]
    AuthenticationFailed,
    #[error("keystore error: {0}")]
    KeyStore(String),
    #[error("PIN verification failed")]
    PinMismatch,
    #[error("a PIN is configured for this profile and must be provided")]
    PinRequired,
    #[error("profile not found: {0}")]
    ProfileNotFound(String),
    #[error("explicit biometric consent (BIPA / GDPR Art. 9) is required before enrolling")]
    BiometricConsentRequired,
    #[error("audit log hash chain broken at entry id {id}")]
    AuditChainBroken { id: i64 },
    #[error("prescription validation failed: {0}")]
    PrescriptionInvalid(String),
    #[error("prescription Ed25519 signature verification failed")]
    SignatureInvalid,
    #[error("serialization error: {0}")]
    Serialization(String),
    #[error("OS CSPRNG error: {0}")]
    Rng(String),
    #[error("vault is currently locked by another process")]
    VaultLocked,
    #[error("PIN entry temporarily locked; retry after {retry_after_s}s")]
    PinLocked { retry_after_s: u32 },
    #[error("PIN must be between 4 and 64 characters")]
    InvalidPin,
    #[error("backup passphrase must be at least 12 characters")]
    WeakPassphrase,
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("prescription has expired")]
    PrescriptionExpired,
    #[error("prescription has already been imported for this profile")]
    PrescriptionDuplicate,
    #[error("clinician signing key is not trusted")]
    UntrustedClinician,
    #[error("clinician signing key has been revoked")]
    ClinicianKeyRevoked,
    #[error("vault backup file not found")]
    BackupNotFound,
    #[error("audit log appears truncated or inconsistent with vault metadata")]
    AuditTruncated,
}
