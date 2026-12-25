//! Hardware-backed Android Keystore bridge for `kinesis-vault`.
//!
//! On Android, the 256-bit vault Data Encryption Key (DEK) is wrapped with an
//! AES-256-GCM Key Encryption Key (KEK) stored inside `AndroidKeyStore`
//! (StrongBox-backed when available, falling back to TEE). Only the Kotlin
//! plugin (`com.kinesis.rehab.KinesisKeystorePlugin`) touches `AndroidKeyStore`;
//! this module exposes it as a [`kinesis_vault::KeyStore`] implementation.

use kinesis_vault::VaultError;
use zeroize::Zeroizing;

/// Decodes a 64-character hex string into a zeroizing 32-byte DEK.
#[allow(dead_code)]
pub(crate) fn decode_dek_hex(dek_hex: &str) -> Result<Zeroizing<[u8; 32]>, VaultError> {
    let trimmed = dek_hex.trim();
    if trimmed.is_empty() {
        return Err(VaultError::KeyStore(
            "android keystore returned empty DEK".into(),
        ));
    }
    let raw = Zeroizing::new(hex::decode(trimmed).map_err(|e| {
        VaultError::KeyStore(format!("corrupt DEK hex from android keystore: {e}"))
    })?);
    let arr: [u8; 32] = raw
        .as_slice()
        .try_into()
        .map_err(|_| VaultError::KeyStore("stored DEK must be 32 bytes".into()))?;
    Ok(Zeroizing::new(arr))
}

#[cfg(target_os = "android")]
mod imp {
    use std::sync::Arc;

    use kinesis_vault::{KeyStore, VaultError};
    use serde::{Deserialize, Serialize};
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{Manager, Wry};
    use zeroize::Zeroizing;

    use super::decode_dek_hex;

    const PLUGIN_NAME: &str = "kinesis-keystore";
    const ANDROID_PACKAGE: &str = "com.kinesis.rehab";
    const ANDROID_CLASS: &str = "KinesisKeystorePlugin";

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AccountPayload<'a> {
        account: &'a str,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SetDekPayload<'a> {
        account: &'a str,
        dek_hex: &'a str,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct DekResponse {
        dek_hex: String,
    }

    /// Managed Tauri state holding the Kotlin plugin handle.
    pub struct AndroidKeystoreState {
        handle: Arc<PluginHandle<Wry>>,
    }

    impl AndroidKeystoreState {
        pub fn handle(&self) -> Arc<PluginHandle<Wry>> {
            Arc::clone(&self.handle)
        }
    }

    /// Registers the `KinesisKeystorePlugin` Tauri Android plugin.
    pub fn init() -> TauriPlugin<Wry> {
        Builder::new(PLUGIN_NAME)
            .setup(|app, api| {
                let handle = api.register_android_plugin(ANDROID_PACKAGE, ANDROID_CLASS)?;
                app.manage(AndroidKeystoreState {
                    handle: Arc::new(handle),
                });
                Ok(())
            })
            .build()
    }

    /// `kinesis_vault::KeyStore` implementation backed by `AndroidKeyStore` via JNI plugin IPC.
    pub struct AndroidKeystoreBridge {
        handle: Arc<PluginHandle<Wry>>,
    }

    impl AndroidKeystoreBridge {
        pub fn new(handle: Arc<PluginHandle<Wry>>) -> Self {
            Self { handle }
        }
    }

    impl KeyStore for AndroidKeystoreBridge {
        fn get_or_create_dek(&self, account: &str) -> Result<Zeroizing<[u8; 32]>, VaultError> {
            let response: DekResponse = self
                .handle
                .run_mobile_plugin("getOrCreateDek", AccountPayload { account })
                .map_err(|e| VaultError::KeyStore(e.to_string()))?;
            let dek_hex = Zeroizing::new(response.dek_hex);
            decode_dek_hex(dek_hex.as_str())
        }

        fn set_dek(&self, account: &str, dek: &[u8; 32]) -> Result<(), VaultError> {
            let encoded = Zeroizing::new(hex::encode(dek));
            self.handle
                .run_mobile_plugin::<()>(
                    "setDek",
                    SetDekPayload {
                        account,
                        dek_hex: encoded.as_str(),
                    },
                )
                .map_err(|e| VaultError::KeyStore(e.to_string()))
        }

        fn delete_dek(&self, account: &str) -> Result<(), VaultError> {
            self.handle
                .run_mobile_plugin::<()>("deleteDek", AccountPayload { account })
                .map_err(|e| VaultError::KeyStore(e.to_string()))
        }
    }
}

#[cfg(target_os = "android")]
pub use imp::{init, AndroidKeystoreBridge, AndroidKeystoreState};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_dek_hex_accepts_valid_32_byte_hex() {
        let input = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
        let decoded = decode_dek_hex(input).expect("valid 64-char hex must decode");
        assert_eq!(decoded[0], 0x00);
        assert_eq!(decoded[15], 0x0f);
        assert_eq!(decoded[31], 0x1f);
    }

    #[test]
    fn decode_dek_hex_trims_whitespace() {
        let input = "  \nAABBCCDD00112233445566778899AABBCCDDEEFF00112233445566778899AABB\r\n ";
        let decoded = decode_dek_hex(input).expect("whitespace around valid hex must decode");
        assert_eq!(decoded[0], 0xaa);
        assert_eq!(decoded[31], 0xbb);
    }

    #[test]
    fn decode_dek_hex_rejects_empty_input() {
        assert!(decode_dek_hex("").is_err());
        assert!(decode_dek_hex("   \n\t  ").is_err());
    }

    #[test]
    fn decode_dek_hex_rejects_invalid_hex_chars() {
        let bad = "zzzz02030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
        assert!(decode_dek_hex(bad).is_err());
    }

    #[test]
    fn decode_dek_hex_rejects_wrong_length() {
        assert!(decode_dek_hex("00112233").is_err());
        let too_long = "00".repeat(33);
        assert!(decode_dek_hex(&too_long).is_err());
    }
}
