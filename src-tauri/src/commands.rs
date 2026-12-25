use std::sync::{Arc, Mutex, OnceLock};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use kinesis_core::{summarize_progression, ExerciseProtocol, MdcStatus, SessionSnapshot};
use kinesis_fhir::{
    build_fhir_r4_bundle, render_soap_html_report, validate_fhir_bundle, ClinicalReportInput,
    ClinicalSessionInput, PromSummary, SafetyEventSummary,
};
use kinesis_rx::{
    adapt_prescription_v2, DailyDose, SessionSymptomInput, SignedPrescription, SilbernagelZone,
};
use kinesis_speech::{
    CuePriority, SpeechController, SpeechCueRequest, SpeechDeviceInfo, SpeechModelCheck,
    SpeechStatus, VoiceCommandEvent,
};
use kinesis_vault::{
    compute_key_fingerprint, BiometricEnrollment, FineMotorMetricInput, KeyStore, NewProfile,
    NewSessionRecord, PatientVault, PrescriptionRecord, ProfileRecord, PromRecordInput,
    RepMetricInput, SafetyEventInput, SessionRecord, TrustedClinician, VaultError,
};
use tauri::State;

use crate::dto::{
    AuditEntryDto, BiometricEnrollmentDto, BiometricMatchDto, ChangePinRequestDto,
    CreateProfileRequestDto, ImportPrescriptionResultDto, PinAuthResultDto, PrescriptionDto,
    ProfileDto, ProgressionSummaryDto, ProtocolSummaryDto, RecordPromRequestDto,
    RecordSessionRequestDto, ReportRequestDto, SessionDto, SilbernagelDecisionDto,
    SilbernagelRequestDto, SpeechCueRequestDto, SpeechDeviceInfoDto, SpeechModelCheckDto,
    SpeechStatusDto, TrustedClinicianDto, VaultStatusDto, VoiceCommandEventDto,
};
use crate::VAULT_KEY_ACCOUNT;

pub struct AppState {
    pub vault: Mutex<PatientVault>,
    pub keystore: Arc<dyn KeyStore>,
    pub speech: Arc<Mutex<SpeechController>>,
}

const BUILTIN_PROTOCOL_JSONS: &[&str] = &[
    include_str!("../../protocols/ortho_shoulder_abduction.json"),
    include_str!("../../protocols/ortho_shoulder_flexion.json"),
    include_str!("../../protocols/ortho_seated_knee_extension.json"),
    include_str!("../../protocols/ortho_hip_abduction.json"),
    include_str!("../../protocols/neuro_reaching_smoothness.json"),
    include_str!("../../protocols/neuro_bilateral_arm_raise.json"),
    include_str!("../../protocols/hand_thumb_opposition.json"),
    include_str!("../../protocols/hand_grip_extension.json"),
    include_str!("../../protocols/balance_sit_to_stand.json"),
    include_str!("../../protocols/posture_cervical_reset.json"),
];

fn cached_protocols() -> &'static [(&'static str, ExerciseProtocol)] {
    static CACHE: OnceLock<Vec<(&'static str, ExerciseProtocol)>> = OnceLock::new();
    CACHE.get_or_init(|| {
        BUILTIN_PROTOCOL_JSONS
            .iter()
            .map(|&raw| {
                let p = ExerciseProtocol::from_json(raw)
                    .expect("bundled builtin protocol JSON must validate");
                (raw, p)
            })
            .collect()
    })
}

fn load_builtin_protocol(protocol_id: &str) -> Result<ExerciseProtocol, String> {
    cached_protocols()
        .iter()
        .find(|(_, p)| p.id == protocol_id)
        .map(|(_, p)| p.clone())
        .ok_or_else(|| format!("unknown protocol id: {protocol_id}"))
}

fn to_profile_dto(p: ProfileRecord) -> ProfileDto {
    ProfileDto {
        id: p.id,
        display_name: p.display_name,
        has_pin: p.has_pin,
        biometric_enrolled: p.biometric_enrolled,
        accessibility_preset: p.accessibility_preset,
        consent_flags_json: p.consent_flags_json,
        created_at: p.created_at,
    }
}

fn to_session_dto(s: SessionRecord) -> SessionDto {
    SessionDto {
        id: s.id,
        profile_id: s.profile_id,
        protocol_id: s.protocol_id,
        started_at: s.started_at,
        ended_at: s.ended_at,
        day_index: s.day_index,
        mean_rom_deg: s.mean_rom_deg,
        peak_rom_deg: s.peak_rom_deg,
        rep_count: s.rep_count,
        mean_ldlj: s.mean_ldlj,
        mean_lsi_pct: s.mean_lsi_pct,
        mean_dtw_score: s.mean_dtw_score,
        mean_confidence: s.mean_confidence,
        post_nprs: s.post_nprs,
        post_rpe: s.post_rpe,
        device_tier: s.device_tier,
    }
}

fn to_prescription_dto(p: PrescriptionRecord) -> PrescriptionDto {
    PrescriptionDto {
        id: p.id,
        profile_id: p.profile_id,
        clinician_label: p.clinician_label,
        issued_at_iso: p.issued_at_iso,
        verified_public_key_b64: p.verified_public_key_b64,
        payload_json: p.payload_json,
        imported_at: p.imported_at,
        expires_at_iso: p.expires_at_iso,
        revoked_at: p.revoked_at,
    }
}

fn to_trusted_clinician_dto(c: TrustedClinician) -> TrustedClinicianDto {
    TrustedClinicianDto {
        public_key_b64: c.public_key_b64,
        label: c.label,
        fingerprint: c.fingerprint,
        added_at: c.added_at,
        revoked_at: c.revoked_at,
    }
}

fn zone_str(zone: SilbernagelZone) -> String {
    match zone {
        SilbernagelZone::Green => "green",
        SilbernagelZone::Amber => "amber",
        SilbernagelZone::Red => "red",
    }
    .to_string()
}

fn build_report_input(
    vault: &PatientVault,
    req: &ReportRequestDto,
) -> Result<ClinicalReportInput, String> {
    let profile = vault
        .get_profile(&req.profile_id)
        .map_err(|e| e.to_string())?;
    let proto = load_builtin_protocol(&req.protocol_id)?;
    let sessions_raw = vault
        .list_sessions(&req.profile_id, Some(&req.protocol_id))
        .map_err(|e| e.to_string())?;

    let mut sessions = Vec::with_capacity(sessions_raw.len());
    let mut safety_events = Vec::new();
    for s in sessions_raw {
        let reps = vault.get_session_reps(&s.id).map_err(|e| e.to_string())?;
        let mut comps = Vec::new();
        for r in &reps {
            for c in &r.compensations {
                if !comps.contains(c) {
                    comps.push(c.clone());
                }
            }
        }
        let evs = vault
            .get_session_safety_events(&s.id)
            .map_err(|e| e.to_string())?;
        let pause_events = evs.len() as u32;
        for ev in evs {
            safety_events.push(SafetyEventSummary {
                session_id: s.id.clone(),
                ts_ms: ev.ts_ms,
                event_type: ev.event_type,
                user_nprs: ev.user_nprs,
                action_taken: ev.action_taken,
            });
        }
        sessions.push(ClinicalSessionInput {
            session_id: s.id,
            day_index: s.day_index,
            recorded_at_iso: s.ended_at,
            mean_rom_deg: s.mean_rom_deg,
            peak_rom_deg: s.peak_rom_deg,
            rep_count: s.rep_count,
            mean_ldlj: s.mean_ldlj,
            mean_lsi_pct: s.mean_lsi_pct,
            mean_dtw_score: s.mean_dtw_score,
            mean_confidence: s.mean_confidence,
            post_nprs: s.post_nprs,
            post_rpe: s.post_rpe,
            pause_events,
            compensations: comps,
        });
    }

    let proms = vault
        .list_proms(&req.profile_id)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|p| PromSummary {
            prom_kind: p.prom_kind,
            recorded_at_iso: p.recorded_at,
            score: p.score,
        })
        .collect();

    Ok(ClinicalReportInput {
        patient_alias: profile.display_name,
        generated_at_iso: req.generated_at_iso.clone(),
        protocol_id: proto.id,
        protocol_name: proto.name,
        loinc: proto.coding.loinc,
        snomed_body_site: proto.coding.snomed_body_site,
        ucum_unit: proto.coding.ucum_unit,
        mdc95: proto.mdc95,
        sessions,
        safety_events,
        proms,
        clinician_notes: req.clinician_notes.clone(),
    })
}

fn eval_silbernagel(req: SilbernagelRequestDto) -> SilbernagelDecisionDto {
    let current = DailyDose {
        protocol_id: req.protocol_id,
        target_rom_deg: req.target_rom_deg,
        sets: req.sets,
        reps_per_set: req.reps_per_set,
        hold_ms: req.hold_ms,
        rest_between_sets_s: req.rest_between_sets_s,
        consecutive_flares: req.consecutive_flares,
        consecutive_green: req.consecutive_green,
    };
    let d = adapt_prescription_v2(
        &current,
        &SessionSymptomInput {
            post_pain_0_10: req.post_pain_0_10,
            next_day_flare: req.next_day_flare,
            resting_pain_trend_rising: req.resting_pain_trend_rising,
            avg_rom_deg: req.avg_rom_deg,
        },
        req.clinician_ceiling_deg,
    );
    SilbernagelDecisionDto {
        zone: zone_str(d.zone),
        next_target_rom_deg: d.next_dose.target_rom_deg,
        next_sets: d.next_dose.sets,
        next_reps_per_set: d.next_dose.reps_per_set,
        next_rest_between_sets_s: d.next_dose.rest_between_sets_s,
        next_consecutive_flares: d.next_dose.consecutive_flares,
        next_consecutive_green: d.next_dose.consecutive_green,
        active_assisted_fallback: d.active_assisted_fallback,
        notify_clinician: d.notify_clinician,
        rationale: d.rationale,
    }
}

#[tauri::command]
pub fn vault_status(state: State<'_, AppState>) -> Result<VaultStatusDto, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    let profiles = vault.list_profiles().map_err(|e| e.to_string())?;
    Ok(VaultStatusDto {
        initialized: true,
        path: vault.path().display().to_string(),
        encryption: "XChaCha20-Poly1305 AEAD-Sealed In-Memory SQLite (KVLT v2, 64 KiB padded)"
            .into(),
        profile_count: profiles.len() as u32,
        schema_version: vault.schema_version(),
        envelope_version: vault.envelope_version(),
        epoch_seq: u32::try_from(vault.epoch_seq()).unwrap_or(u32::MAX),
        has_backup: vault.has_backup(),
    })
}

#[tauri::command]
pub fn create_profile(
    state: State<'_, AppState>,
    req: CreateProfileRequestDto,
) -> Result<ProfileDto, String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .create_profile(NewProfile {
            display_name: req.display_name,
            pin: req.pin,
            accessibility_preset: req.accessibility_preset,
            consent_flags_json: req.consent_flags_json,
            created_at: req.created_at,
        })
        .map(to_profile_dto)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_profiles(state: State<'_, AppState>) -> Result<Vec<ProfileDto>, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .list_profiles()
        .map(|items| items.into_iter().map(to_profile_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn authenticate_pin(
    state: State<'_, AppState>,
    profile_id: String,
    pin: Option<String>,
) -> Result<PinAuthResultDto, String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    match vault.authenticate_pin(&profile_id, pin.as_deref()) {
        Ok(authenticated) => Ok(PinAuthResultDto {
            authenticated,
            locked_retry_after_s: None,
        }),
        Err(VaultError::PinLocked { retry_after_s }) => Ok(PinAuthResultDto {
            authenticated: false,
            locked_retry_after_s: Some(retry_after_s),
        }),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn change_pin(state: State<'_, AppState>, req: ChangePinRequestDto) -> Result<(), String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .change_pin(
            &req.profile_id,
            req.current_pin.as_deref(),
            req.new_pin.as_deref(),
            &req.now_iso,
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_profile(
    state: State<'_, AppState>,
    profile_id: String,
    now_iso: String,
) -> Result<(), String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .delete_profile(&profile_id, &now_iso)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn enroll_biometric_template(
    state: State<'_, AppState>,
    req: BiometricEnrollmentDto,
) -> Result<(), String> {
    let signature: [f64; 32] = req
        .signature
        .try_into()
        .map_err(|_| "biometric signature must contain exactly 32 floats".to_string())?;
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .enroll_biometric_template(BiometricEnrollment {
            profile_id: req.profile_id,
            signature,
            consent_granted: req.consent_granted,
            consent_timestamp: req.consent_timestamp,
            consent_notice_version: req.consent_notice_version,
            expires_at: req.expires_at,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn match_biometric_template(
    state: State<'_, AppState>,
    signature: Vec<f64>,
    now_iso: String,
) -> Result<Option<BiometricMatchDto>, String> {
    let probe: [f64; 32] = signature
        .try_into()
        .map_err(|_| "biometric probe must contain exactly 32 floats".to_string())?;
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .match_biometric_template(&probe, &now_iso)
        .map(|opt| {
            opt.map(|(profile_id, similarity)| BiometricMatchDto {
                profile_id,
                similarity,
            })
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn purge_expired_biometrics(
    state: State<'_, AppState>,
    now_iso: String,
) -> Result<u32, String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .purge_expired_biometrics(&now_iso)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn wipe_biometric_template(
    state: State<'_, AppState>,
    profile_id: String,
    now_iso: String,
) -> Result<(), String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .wipe_biometric_template(&profile_id, &now_iso)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn record_session(
    state: State<'_, AppState>,
    req: RecordSessionRequestDto,
) -> Result<String, String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .record_session(NewSessionRecord {
            profile_id: req.profile_id,
            protocol_id: req.protocol_id,
            started_at: req.started_at,
            ended_at: req.ended_at,
            day_index: req.day_index,
            mean_rom_deg: req.mean_rom_deg,
            peak_rom_deg: req.peak_rom_deg,
            rep_count: req.rep_count,
            mean_ldlj: req.mean_ldlj,
            mean_lsi_pct: req.mean_lsi_pct,
            mean_dtw_score: req.mean_dtw_score,
            mean_confidence: req.mean_confidence,
            pre_screen_json: req.pre_screen_json,
            post_nprs: req.post_nprs,
            post_rpe: req.post_rpe,
            device_tier: req.device_tier,
            reps: req
                .reps
                .into_iter()
                .map(|r| RepMetricInput {
                    rep_index: r.rep_index,
                    peak_rom_deg: r.peak_rom_deg,
                    hold_ms: r.hold_ms,
                    hold_sd_deg: r.hold_sd_deg,
                    ldlj_smoothness: r.ldlj_smoothness,
                    lsi_pct: r.lsi_pct,
                    dtw_score: r.dtw_score,
                    compensations: r.compensations,
                    target_rom_used_deg: r.target_rom_used_deg,
                    hold_met: r.hold_met,
                    ldlj_concentric: r.ldlj_concentric,
                    ldlj_eccentric: r.ldlj_eccentric,
                    tempo_score: r.tempo_score,
                })
                .collect(),
            safety_events: req
                .safety_events
                .into_iter()
                .map(|e| SafetyEventInput {
                    ts_ms: e.ts_ms,
                    event_type: e.event_type,
                    user_nprs: e.user_nprs,
                    action_taken: e.action_taken,
                })
                .collect(),
            fine_motor_metrics: req
                .fine_motor_metrics
                .into_iter()
                .map(|m| FineMotorMetricInput {
                    metric_type: m.metric_type,
                    payload_json: m.payload_json,
                })
                .collect(),
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_sessions(
    state: State<'_, AppState>,
    profile_id: String,
    protocol_id: Option<String>,
) -> Result<Vec<SessionDto>, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .list_sessions(&profile_id, protocol_id.as_deref())
        .map(|items| items.into_iter().map(to_session_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn record_prom(
    state: State<'_, AppState>,
    req: RecordPromRequestDto,
) -> Result<String, String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .record_prom(PromRecordInput {
            profile_id: req.profile_id,
            prom_kind: req.prom_kind,
            recorded_at: req.recorded_at,
            score: req.score,
            payload_json: req.payload_json,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn import_prescription(
    state: State<'_, AppState>,
    profile_id: String,
    prescription_json: String,
    imported_at: String,
    strict_trust: bool,
) -> Result<ImportPrescriptionResultDto, String> {
    let rx: SignedPrescription = serde_json::from_str(&prescription_json)
        .map_err(|e| format!("invalid prescription JSON: {e}"))?;
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .import_verified_prescription_ex(&profile_id, &rx, &imported_at, strict_trust)
        .map(|r| ImportPrescriptionResultDto {
            id: r.id,
            clinician_trusted: r.clinician_trusted,
            key_fingerprint: r.key_fingerprint,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_prescriptions(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<Vec<PrescriptionDto>, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .list_prescriptions(&profile_id)
        .map(|items| items.into_iter().map(to_prescription_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn revoke_prescription(
    state: State<'_, AppState>,
    profile_id: String,
    prescription_id: String,
    now_iso: String,
) -> Result<(), String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .revoke_prescription(&profile_id, &prescription_id, &now_iso)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn trust_clinician_key(
    state: State<'_, AppState>,
    label: String,
    public_key_b64: String,
    now_iso: String,
) -> Result<String, String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .trust_clinician_key(&label, &public_key_b64, &now_iso)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn revoke_clinician_key(
    state: State<'_, AppState>,
    public_key_b64: String,
    now_iso: String,
) -> Result<(), String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .revoke_clinician_key(&public_key_b64, &now_iso)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_trusted_clinicians(
    state: State<'_, AppState>,
) -> Result<Vec<TrustedClinicianDto>, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .list_trusted_clinicians()
        .map(|items| items.into_iter().map(to_trusted_clinician_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clinician_key_fingerprint(public_key_b64: String) -> Result<String, String> {
    compute_key_fingerprint(&public_key_b64).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn verify_audit_chain(state: State<'_, AppState>) -> Result<u32, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault.verify_audit_chain().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_audit_log(
    state: State<'_, AppState>,
    limit: u32,
    offset: u32,
) -> Result<Vec<AuditEntryDto>, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .list_audit_log(limit, offset)
        .map(|items| {
            items
                .into_iter()
                .map(|e| AuditEntryDto {
                    id: e.id,
                    ts: e.ts,
                    action: e.action,
                    profile_id: e.profile_id,
                    details_json: e.details_json,
                    prev_hash: e.prev_hash,
                    entry_hash: e.entry_hash,
                })
                .collect()
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_profile_json(
    state: State<'_, AppState>,
    profile_id: String,
    now_iso: String,
) -> Result<String, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    let export = vault
        .export_profile_data(&profile_id, &now_iso)
        .map_err(|e| e.to_string())?;
    serde_json::to_string_pretty(&export).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_encrypted_backup_b64(
    state: State<'_, AppState>,
    passphrase: String,
) -> Result<String, String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    let bytes = vault
        .export_encrypted_backup(&passphrase)
        .map_err(|e| e.to_string())?;
    Ok(BASE64.encode(bytes))
}

#[tauri::command]
pub fn rotate_vault_dek(state: State<'_, AppState>, now_iso: String) -> Result<(), String> {
    let mut vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    vault
        .rotate_dek(state.keystore.as_ref(), VAULT_KEY_ACCOUNT, &now_iso)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_progression_summary(
    state: State<'_, AppState>,
    profile_id: String,
    protocol_id: String,
) -> Result<Option<ProgressionSummaryDto>, String> {
    let proto = load_builtin_protocol(&protocol_id)?;
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    let sessions = vault
        .list_sessions(&profile_id, Some(&protocol_id))
        .map_err(|e| e.to_string())?;
    let mut snaps = Vec::with_capacity(sessions.len());
    for s in sessions {
        let pause_events = vault
            .get_session_safety_events(&s.id)
            .map_err(|e| e.to_string())?
            .len() as u32;
        snaps.push(SessionSnapshot {
            day_index: s.day_index,
            mean_rom_deg: s.mean_rom_deg,
            mean_ldlj: s.mean_ldlj,
            mean_lsi_pct: s.mean_lsi_pct,
            pause_events,
        });
    }
    Ok(summarize_progression(&snaps, proto.mdc95).map(|p| {
        let mdc_status = match p.mdc_status {
            MdcStatus::MeaningfulGain => "meaningful_gain",
            MdcStatus::WithinVariance => "within_variance",
            MdcStatus::MeaningfulDecline => "meaningful_decline",
        }
        .to_string();
        ProgressionSummaryDto {
            baseline_rom_deg: p.baseline_rom_deg,
            latest_rom_deg: p.latest_rom_deg,
            delta_rom_deg: p.delta_rom_deg,
            rom_slope_deg_per_week: p.rom_slope_deg_per_week,
            ols_slope_deg_per_week: p.ols_slope_deg_per_week,
            r_squared: p.r_squared,
            mdc_status,
            ldlj_delta: p.ldlj_delta,
            latest_lsi_pct: p.latest_lsi_pct,
            total_pause_events: p.total_pause_events,
        }
    }))
}

#[tauri::command]
pub fn generate_fhir_bundle(
    state: State<'_, AppState>,
    req: ReportRequestDto,
) -> Result<String, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    let input = build_report_input(&vault, &req)?;
    let bundle = build_fhir_r4_bundle(&input);
    validate_fhir_bundle(&bundle)
        .map_err(|errs| format!("FHIR validation failed: {}", errs.join("; ")))?;
    serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn generate_soap_report_html(
    state: State<'_, AppState>,
    req: ReportRequestDto,
) -> Result<String, String> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| "vault lock poisoned".to_string())?;
    let input = build_report_input(&vault, &req)?;
    Ok(render_soap_html_report(&input))
}

#[tauri::command]
pub fn adapt_silbernagel_dose(
    req: SilbernagelRequestDto,
) -> Result<SilbernagelDecisionDto, String> {
    Ok(eval_silbernagel(req))
}

#[tauri::command]
pub fn list_builtin_protocols() -> Result<Vec<ProtocolSummaryDto>, String> {
    Ok(cached_protocols()
        .iter()
        .map(|(_, p)| ProtocolSummaryDto {
            id: p.id.clone(),
            version: p.version.clone(),
            pack: format!("{:?}", p.pack),
            name: p.name.clone(),
            modality: format!("{:?}", p.modality),
            required_plane: format!("{:?}", p.required_plane),
            loinc: p.coding.loinc.clone(),
            mdc95: p.mdc95,
        })
        .collect())
}

#[tauri::command]
pub fn get_protocol_json(protocol_id: String) -> Result<String, String> {
    cached_protocols()
        .iter()
        .find(|(_, p)| p.id == protocol_id)
        .map(|&(raw, _)| raw.to_string())
        .ok_or_else(|| format!("unknown protocol id: {protocol_id}"))
}

pub(crate) fn to_voice_command_event_dto(ev: VoiceCommandEvent) -> VoiceCommandEventDto {
    VoiceCommandEventDto {
        command: ev.command.as_str().to_string(),
        raw_phrase: ev.raw_phrase,
        confidence: f64::from(ev.confidence),
        latency_ms: ev.latency_ms,
        source: ev.source.as_str().to_string(),
        ts_ms: ev.ts_ms,
    }
}

pub(crate) fn to_speech_status_dto(st: SpeechStatus) -> SpeechStatusDto {
    SpeechStatusDto {
        state: st.state.as_str().to_string(),
        backend: st.backend.as_str().to_string(),
        listening: st.listening,
        muted: st.muted,
        speaking: st.speaking,
        vad_active: st.vad_active,
        echo_suppressed: st.echo_suppressed,
        mic_level_01: f64::from(st.mic_level_01),
        input_device: st.input_device,
        models_verified: st.models_verified,
        tts_available: st.tts_available,
        last_command: st.last_command.map(to_voice_command_event_dto),
        error: st.error,
    }
}

fn to_speech_device_dto(d: SpeechDeviceInfo) -> SpeechDeviceInfoDto {
    SpeechDeviceInfoDto {
        id: d.id,
        name: d.name,
        is_default: d.is_default,
        sample_rate_hz: d.sample_rate_hz,
        channels: d.channels,
    }
}

fn to_speech_model_check_dto(c: SpeechModelCheck) -> SpeechModelCheckDto {
    SpeechModelCheckDto {
        id: c.id,
        filename: c.filename,
        present: c.present,
        verified: c.verified,
        extracted_dir_present: c.extracted_dir_present,
        message: c.message,
    }
}

fn parse_cue_request(req: SpeechCueRequestDto) -> Result<SpeechCueRequest, String> {
    let priority = CuePriority::from_str_loose(&req.priority)
        .ok_or_else(|| format!("invalid cue priority: {}", req.priority))?;
    Ok(SpeechCueRequest {
        code: req.code,
        text: req.text,
        priority,
        interrupt: req.interrupt.unwrap_or(false),
    })
}

fn lock_speech<'a>(
    state: &'a State<'_, AppState>,
) -> Result<std::sync::MutexGuard<'a, SpeechController>, String> {
    state
        .speech
        .lock()
        .map_err(|_| "speech controller lock poisoned".to_string())
}

#[tauri::command]
pub fn speech_status(state: State<'_, AppState>) -> Result<SpeechStatusDto, String> {
    let mut speech = lock_speech(&state)?;
    Ok(to_speech_status_dto(speech.poll_speech()))
}

#[tauri::command]
pub fn speech_list_devices(state: State<'_, AppState>) -> Result<Vec<SpeechDeviceInfoDto>, String> {
    let speech = lock_speech(&state)?;
    Ok(speech
        .list_devices()
        .into_iter()
        .map(to_speech_device_dto)
        .collect())
}

#[tauri::command]
pub fn speech_start(
    state: State<'_, AppState>,
    device_id: Option<String>,
) -> Result<SpeechStatusDto, String> {
    let mut speech = lock_speech(&state)?;
    speech
        .start(device_id)
        .map(to_speech_status_dto)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn speech_stop(state: State<'_, AppState>) -> Result<SpeechStatusDto, String> {
    let mut speech = lock_speech(&state)?;
    Ok(to_speech_status_dto(speech.stop()))
}

#[tauri::command]
pub fn speech_set_muted(
    state: State<'_, AppState>,
    muted: bool,
) -> Result<SpeechStatusDto, String> {
    let mut speech = lock_speech(&state)?;
    Ok(to_speech_status_dto(speech.set_muted(muted)))
}

#[tauri::command]
pub fn speech_speak_cue(
    state: State<'_, AppState>,
    req: SpeechCueRequestDto,
) -> Result<(), String> {
    let parsed = parse_cue_request(req)?;
    let mut speech = lock_speech(&state)?;
    let _ = speech.poll_speech();
    speech
        .speak_cue(parsed)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn speech_cancel_speech(state: State<'_, AppState>) -> Result<(), String> {
    let mut speech = lock_speech(&state)?;
    let _ = speech.cancel_speech();
    Ok(())
}

#[tauri::command]
pub fn speech_verify_models(
    state: State<'_, AppState>,
) -> Result<Vec<SpeechModelCheckDto>, String> {
    let mut speech = lock_speech(&state)?;
    Ok(speech
        .verify_models()
        .into_iter()
        .map(to_speech_model_check_dto)
        .collect())
}

#[tauri::command]
pub fn speech_simulate_command(
    state: State<'_, AppState>,
    command: String,
) -> Result<VoiceCommandEventDto, String> {
    let mut speech = lock_speech(&state)?;
    speech
        .simulate_command(&command)
        .map(to_voice_command_event_dto)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cached_protocols_and_lookup() {
        let list = list_builtin_protocols().unwrap();
        assert_eq!(list.len(), 10);
        let raw = get_protocol_json("ortho_shoulder_abduction".into()).unwrap();
        assert!(raw.contains("ortho_shoulder_abduction"));
        assert!(get_protocol_json("does_not_exist".into()).is_err());
    }

    #[test]
    fn test_silbernagel_v2_rule_3_command() {
        let d = eval_silbernagel(SilbernagelRequestDto {
            protocol_id: "ortho_shoulder_abduction".into(),
            target_rom_deg: 100.0,
            sets: 3,
            reps_per_set: 10,
            hold_ms: 1500,
            rest_between_sets_s: 60,
            consecutive_flares: 0,
            consecutive_green: 1,
            post_pain_0_10: 1,
            next_day_flare: false,
            resting_pain_trend_rising: true,
            avg_rom_deg: 98.0,
            clinician_ceiling_deg: 120.0,
        });
        assert_eq!(d.zone, "red");
        assert!(d.notify_clinician);
        assert_eq!(d.next_consecutive_green, 0);
    }

    #[test]
    fn test_fhir_bundle_generation_passes_validator() {
        let input = ClinicalReportInput {
            patient_alias: "Test".into(),
            generated_at_iso: "2026-12-18T12:00:00Z".into(),
            protocol_id: "ortho_shoulder_abduction".into(),
            protocol_name: "Shoulder Abduction".into(),
            loinc: "41357-5".into(),
            snomed_body_site: "16982005".into(),
            ucum_unit: "deg".into(),
            mdc95: 5.0,
            sessions: vec![],
            safety_events: vec![],
            proms: vec![],
            clinician_notes: String::new(),
        };
        let bundle = build_fhir_r4_bundle(&input);
        validate_fhir_bundle(&bundle).expect("empty-session bundle remains valid FHIR R4");
    }

    #[test]
    fn test_speech_dto_conversions_and_camel_case_wire_format() {
        use kinesis_speech::{
            EnergyVad, NoopObserver, NoopSpeaker, NullSpotter, SpeechConfig, SpeechController,
        };

        let mut ctrl = SpeechController::with_components(
            SpeechConfig::default(),
            Box::new(EnergyVad::default()),
            Box::new(NullSpotter),
            Box::new(NoopSpeaker),
            Arc::new(NoopObserver),
        );
        let ev = ctrl.simulate_command_at("pause", 4200.0).unwrap();
        let ev_dto = to_voice_command_event_dto(ev);
        let ev_json = serde_json::to_value(&ev_dto).unwrap();
        assert_eq!(ev_json["command"], "pause");
        assert_eq!(ev_json["rawPhrase"], "pause");
        assert_eq!(ev_json["source"], "simulated");
        assert_eq!(ev_json["latencyMs"], 0.0);
        assert_eq!(ev_json["tsMs"], 4200.0);

        let st_dto = to_speech_status_dto(ctrl.status());
        let st_json = serde_json::to_value(&st_dto).unwrap();
        assert_eq!(st_json["state"], "idle");
        assert_eq!(st_json["backend"], "native_energy_vad_only");
        assert_eq!(st_json["vadActive"], false);
        assert_eq!(st_json["echoSuppressed"], false);
        assert_eq!(st_json["micLevel01"], 0.0);
        assert_eq!(st_json["modelsVerified"], false);
        assert_eq!(st_json["ttsAvailable"], false);
        assert!(st_json["lastCommand"].is_object());
        assert!(st_json["inputDevice"].is_null());

        let cue_dto: SpeechCueRequestDto = serde_json::from_value(serde_json::json!({
            "code": "pause_now",
            "text": "Pausing exercise",
            "priority": "safety_pause"
        }))
        .unwrap();
        let parsed = parse_cue_request(cue_dto).unwrap();
        assert_eq!(parsed.priority, CuePriority::SafetyPause);
        assert!(!parsed.interrupt);

        let bad_cue = SpeechCueRequestDto {
            code: "x".into(),
            text: "y".into(),
            priority: "bogus".into(),
            interrupt: Some(true),
        };
        assert!(parse_cue_request(bad_cue).is_err());

        let dev_json = serde_json::to_value(to_speech_device_dto(SpeechDeviceInfo {
            id: "dev-1".into(),
            name: "Mic".into(),
            is_default: true,
            sample_rate_hz: 48_000,
            channels: 2,
        }))
        .unwrap();
        assert_eq!(dev_json["isDefault"], true);
        assert_eq!(dev_json["sampleRateHz"], 48_000);

        let chk_json = serde_json::to_value(to_speech_model_check_dto(SpeechModelCheck {
            id: "silero-vad".into(),
            filename: "silero_vad.onnx".into(),
            present: true,
            verified: true,
            extracted_dir_present: true,
            message: "ok".into(),
        }))
        .unwrap();
        assert_eq!(chk_json["extractedDirPresent"], true);
    }
}
