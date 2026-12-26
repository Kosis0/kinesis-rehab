use std::collections::HashMap;
use std::sync::Mutex;

use zeroize::Zeroizing;

use crate::error::VaultError;

const KEYRING_SERVICE: &str = "com.kinesis.rehab";

/// Storage backend for the 256-bit vault Data Encryption Key (DEK).
pub trait KeyStore: Send + Sync {
    /// Returns the existing 32-byte DEK for `account`, or generates and persists a new one.
    fn get_or_create_dek(&self, account: &str) -> Result<Zeroizing<[u8; 32]>, VaultError>;

    /// Returns the existing 32-byte DEK for `account` without creating one if missing.
    fn get_dek(&self, _account: &str) -> Result<Option<Zeroizing<[u8; 32]>>, VaultError> {
        Ok(None)
    }

    /// Stores (or replaces) the 32-byte DEK for `account`.
    fn set_dek(&self, account: &str, dek: &[u8; 32]) -> Result<(), VaultError>;

    /// Removes the DEK for `account` (called during cryptographic shred).
    fn delete_dek(&self, account: &str) -> Result<(), VaultError>;
}

/// Native OS credential-store backend (Windows Credential Manager, macOS/iOS Keychain, Linux keyutils).
#[derive(Debug, Default)]
pub struct OsKeyringStore;

#[cfg(any(windows, target_os = "macos", target_os = "ios", target_os = "linux"))]
impl KeyStore for OsKeyringStore {
    fn get_or_create_dek(&self, account: &str) -> Result<Zeroizing<[u8; 32]>, VaultError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account)
            .map_err(|e| VaultError::KeyStore(e.to_string()))?;

        match entry.get_password() {
            Ok(hex_key) => {
                let hex_key = Zeroizing::new(hex_key);
                let raw = Zeroizing::new(
                    hex::decode(hex_key.trim())
                        .map_err(|e| VaultError::KeyStore(format!("corrupt DEK hex: {e}")))?,
                );
                let arr: [u8; 32] = raw
                    .as_slice()
                    .try_into()
                    .map_err(|_| VaultError::KeyStore("stored DEK must be 32 bytes".into()))?;
                Ok(Zeroizing::new(arr))
            }
            Err(keyring::Error::NoEntry) => {
                let mut key = Zeroizing::new([0u8; 32]);
                getrandom::getrandom(key.as_mut()).map_err(|e| VaultError::Rng(e.to_string()))?;
                let encoded = Zeroizing::new(hex::encode(*key));
                entry
                    .set_password(&encoded)
                    .map_err(|e| VaultError::KeyStore(e.to_string()))?;
                Ok(key)
            }
            Err(e) => Err(VaultError::KeyStore(e.to_string())),
        }
    }

    fn get_dek(&self, account: &str) -> Result<Option<Zeroizing<[u8; 32]>>, VaultError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account)
            .map_err(|e| VaultError::KeyStore(e.to_string()))?;
        match entry.get_password() {
            Ok(hex_key) => {
                let hex_key = Zeroizing::new(hex_key);
                let raw = Zeroizing::new(
                    hex::decode(hex_key.trim())
                        .map_err(|e| VaultError::KeyStore(format!("corrupt DEK hex: {e}")))?,
                );
                let mut key = Zeroizing::new([0u8; 32]);
                if raw.len() != 32 {
                    return Err(VaultError::KeyStore("stored DEK must be 32 bytes".into()));
                }
                key.copy_from_slice(&raw);
                Ok(Some(key))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(VaultError::KeyStore(e.to_string())),
        }
    }

    fn set_dek(&self, account: &str, dek: &[u8; 32]) -> Result<(), VaultError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account)
            .map_err(|e| VaultError::KeyStore(e.to_string()))?;
        let encoded = Zeroizing::new(hex::encode(*dek));
        entry
            .set_password(&encoded)
            .map_err(|e| VaultError::KeyStore(e.to_string()))
    }

    fn delete_dek(&self, account: &str) -> Result<(), VaultError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account)
            .map_err(|e| VaultError::KeyStore(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(VaultError::KeyStore(e.to_string())),
        }
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "ios", target_os = "linux")))]
impl KeyStore for OsKeyringStore {
    fn get_or_create_dek(&self, _account: &str) -> Result<Zeroizing<[u8; 32]>, VaultError> {
        let _ = KEYRING_SERVICE;
        Err(VaultError::KeyStore(
            "OS keyring backend is not yet bridged on this mobile target (planned Phase 6 Android Keystore)".into(),
        ))
    }

    fn set_dek(&self, _account: &str, _dek: &[u8; 32]) -> Result<(), VaultError> {
        Err(VaultError::KeyStore(
            "OS keyring backend is not yet bridged on this mobile target (planned Phase 6 Android Keystore)".into(),
        ))
    }

    fn delete_dek(&self, _account: &str) -> Result<(), VaultError> {
        Ok(())
    }
}

/// Deterministic isolated in-memory keystore for tests (never touches host OS credentials).
#[derive(Debug, Default)]
pub struct MemoryKeyStore {
    entries: Mutex<HashMap<String, Zeroizing<[u8; 32]>>>,
}

impl MemoryKeyStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn contains(&self, account: &str) -> bool {
        self.entries
            .lock()
            .map(|m| m.contains_key(account))
            .unwrap_or(false)
    }
}

impl KeyStore for MemoryKeyStore {
    fn get_or_create_dek(&self, account: &str) -> Result<Zeroizing<[u8; 32]>, VaultError> {
        let mut map = self
            .entries
            .lock()
            .map_err(|_| VaultError::KeyStore("memory keystore lock poisoned".into()))?;
        if let Some(existing) = map.get(account) {
            return Ok(Zeroizing::new(**existing));
        }
        let mut key = Zeroizing::new([0u8; 32]);
        getrandom::getrandom(key.as_mut()).map_err(|e| VaultError::Rng(e.to_string()))?;
        let copy = Zeroizing::new(*key);
        map.insert(account.to_string(), key);
        Ok(copy)
    }

    fn get_dek(&self, account: &str) -> Result<Option<Zeroizing<[u8; 32]>>, VaultError> {
        let map = self
            .entries
            .lock()
            .map_err(|_| VaultError::KeyStore("memory keystore lock poisoned".into()))?;
        Ok(map.get(account).map(|existing| Zeroizing::new(**existing)))
    }

    fn set_dek(&self, account: &str, dek: &[u8; 32]) -> Result<(), VaultError> {
        let mut map = self
            .entries
            .lock()
            .map_err(|_| VaultError::KeyStore("memory keystore lock poisoned".into()))?;
        map.insert(account.to_string(), Zeroizing::new(*dek));
        Ok(())
    }

    fn delete_dek(&self, account: &str) -> Result<(), VaultError> {
        let mut map = self
            .entries
            .lock()
            .map_err(|_| VaultError::KeyStore("memory keystore lock poisoned".into()))?;
        map.remove(account);
        Ok(())
    }
}
