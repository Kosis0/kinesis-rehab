mod android_keystore;
pub mod commands;
pub mod dto;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use kinesis_speech::{
    SpeechConfig, SpeechController, SpeechObserver, SpeechStatus, VoiceCommandEvent,
};
#[cfg(not(target_os = "android"))]
use kinesis_vault::OsKeyringStore;
use kinesis_vault::{Argon2Config, KeyStore, PatientVault, VaultError};
use tauri::{AppHandle, Emitter, Manager};
use tauri_specta::{collect_commands, Builder};

use crate::commands::{
    adapt_silbernagel_dose, authenticate_pin, change_pin, clinician_key_fingerprint,
    create_profile, cryptographic_shred, delete_profile, enroll_biometric_template,
    export_encrypted_backup_b64, export_profile_json, generate_fhir_bundle,
    generate_soap_report_html, get_progression_summary, get_protocol_json, import_prescription,
    list_audit_log, list_builtin_protocols, list_prescriptions, list_profiles, list_proms,
    list_sessions, list_trusted_clinicians, lock_vault, match_biometric_template,
    purge_expired_biometrics, record_prom, record_session, recover_from_backup,
    revoke_clinician_key, revoke_prescription, rotate_vault_dek, select_unprotected_profile,
    speech_cancel_speech, speech_list_devices, speech_set_muted, speech_simulate_command,
    speech_speak_cue, speech_start, speech_status, speech_stop, speech_verify_models,
    to_speech_status_dto, to_voice_command_event_dto, trust_clinician_key, utc_now_iso,
    vault_status, verify_audit_chain, wipe_biometric_template, AppState, VaultSessionState,
};

const VAULT_FILE: &str = "kinesis.kvault";
pub(crate) const VAULT_KEY_ACCOUNT: &str = "primary-vault-dek-v1";
const VOICE_COMMAND_EVENT: &str = "kinesis://voice-command";
const SPEECH_STATUS_EVENT: &str = "kinesis://speech-status";

struct TauriSpeechObserver {
    app: AppHandle,
}

impl SpeechObserver for TauriSpeechObserver {
    fn on_command(&self, event: VoiceCommandEvent) {
        let _ = self
            .app
            .emit(VOICE_COMMAND_EVENT, to_voice_command_event_dto(event));
    }

    fn on_status(&self, status: SpeechStatus) {
        let _ = self
            .app
            .emit(SPEECH_STATUS_EVENT, to_speech_status_dto(status));
    }
}

fn resolve_models_dir(app: &tauri::App) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("models");
        if bundled.is_dir() {
            return bundled;
        }
    }
    let parent_models = PathBuf::from("../models");
    if parent_models.is_dir() {
        return parent_models;
    }
    PathBuf::from("models")
}

pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        vault_status,
        create_profile,
        list_profiles,
        select_unprotected_profile,
        lock_vault,
        authenticate_pin,
        change_pin,
        delete_profile,
        enroll_biometric_template,
        match_biometric_template,
        purge_expired_biometrics,
        wipe_biometric_template,
        record_session,
        list_sessions,
        record_prom,
        list_proms,
        import_prescription,
        list_prescriptions,
        revoke_prescription,
        trust_clinician_key,
        revoke_clinician_key,
        list_trusted_clinicians,
        clinician_key_fingerprint,
        verify_audit_chain,
        list_audit_log,
        export_profile_json,
        export_encrypted_backup_b64,
        rotate_vault_dek,
        recover_from_backup,
        cryptographic_shred,
        get_progression_summary,
        generate_fhir_bundle,
        generate_soap_report_html,
        adapt_silbernagel_dose,
        list_builtin_protocols,
        get_protocol_json,
        speech_status,
        speech_list_devices,
        speech_start,
        speech_stop,
        speech_set_muted,
        speech_speak_cue,
        speech_cancel_speech,
        speech_verify_models,
        speech_simulate_command,
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    let tauri_builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let tauri_builder = tauri_builder.plugin(android_keystore::init());

    tauri_builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let vault_path = data_dir.join(VAULT_FILE);
            #[cfg(target_os = "android")]
            let keystore: Arc<dyn KeyStore> =
                Arc::new(android_keystore::AndroidKeystoreBridge::new(
                    app.state::<android_keystore::AndroidKeystoreState>()
                        .handle(),
                ));
            #[cfg(not(target_os = "android"))]
            let keystore: Arc<dyn KeyStore> = Arc::new(OsKeyringStore);
            let vault = match PatientVault::open(
                vault_path.clone(),
                keystore.as_ref(),
                VAULT_KEY_ACCOUNT,
                Argon2Config::default(),
            ) {
                Ok(v) => v,
                Err(open_err) => {
                    let recoverable = matches!(
                        open_err,
                        VaultError::InvalidEnvelope
                            | VaultError::Io(_)
                            | VaultError::AuditChainBroken { .. }
                            | VaultError::AuditTruncated
                    );
                    if !recoverable {
                        return Err(Box::new(open_err) as Box<dyn std::error::Error>);
                    }
                    eprintln!(
                        "[kinesis-vault] primary vault open failed ({open_err}); attempting backup recovery"
                    );
                    PatientVault::recover_from_backup(
                        vault_path.clone(),
                        keystore.as_ref(),
                        VAULT_KEY_ACCOUNT,
                        Argon2Config::default(),
                        &utc_now_iso(),
                    )
                    .map_err(|_| Box::new(open_err) as Box<dyn std::error::Error>)?
                }
            };
            let models_dir = resolve_models_dir(app);
            let observer = Arc::new(TauriSpeechObserver {
                app: app.handle().clone(),
            });
            let speech_config = SpeechConfig {
                models_dir: Some(models_dir),
                ..SpeechConfig::default()
            };
            let speech = SpeechController::new(speech_config, observer);
            app.manage(AppState {
                vault: Arc::new(Mutex::new(Some(vault))),
                session: Arc::new(Mutex::new(VaultSessionState::default())),
                vault_path,
                keystore,
                speech: Arc::new(Mutex::new(speech)),
            });
            Ok(())
        })
        .invoke_handler(builder.invoke_handler())
        .run(tauri::generate_context!())
        .expect("error while running KINESIS Tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn export_typescript_bindings() {
        let out_path = Path::new("../src/bindings.ts");
        specta_builder()
            .export(specta_typescript::Typescript::default(), out_path)
            .expect("tauri-specta TypeScript export succeeds");
        let content = std::fs::read_to_string(out_path).expect("bindings.ts readable");
        assert!(!content.is_empty());
        assert!(content.contains("vaultStatus"));
        assert!(content.contains("selectUnprotectedProfile"));
        assert!(content.contains("lockVault"));
        assert!(content.contains("listProms"));
        assert!(content.contains("recoverFromBackup"));
        assert!(content.contains("cryptographicShred"));
        assert!(content.contains("changePin"));
        assert!(content.contains("trustClinicianKey"));
        assert!(content.contains("getProgressionSummary"));
        assert!(content.contains("exportEncryptedBackupB64"));
        assert!(content.contains("rotateVaultDek"));
        assert!(content.contains("generateFhirBundle"));
        assert!(content.contains("listBuiltinProtocols"));
        assert!(content.contains("speechStatus"));
        assert!(content.contains("speechSimulateCommand"));
    }
}
