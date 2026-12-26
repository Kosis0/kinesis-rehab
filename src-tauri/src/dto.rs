use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct VaultStatusDto {
    pub initialized: bool,
    pub path: String,
    pub encryption: String,
    pub profile_count: u32,
    pub schema_version: u32,
    pub envelope_version: u16,
    pub epoch_seq: u32,
    pub has_backup: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ProfileDto {
    pub id: String,
    pub display_name: String,
    pub has_pin: bool,
    pub biometric_enrolled: bool,
    pub accessibility_preset: String,
    pub consent_flags_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct CreateProfileRequestDto {
    pub display_name: String,
    pub pin: Option<String>,
    pub accessibility_preset: String,
    pub consent_flags_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct PinAuthResultDto {
    pub authenticated: bool,
    pub locked_retry_after_s: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ChangePinRequestDto {
    pub profile_id: String,
    pub current_pin: Option<String>,
    pub new_pin: Option<String>,
    pub now_iso: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct BiometricEnrollmentDto {
    pub profile_id: String,
    pub signature: Vec<f64>,
    pub consent_granted: bool,
    pub consent_timestamp: String,
    pub consent_notice_version: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct BiometricMatchDto {
    pub profile_id: String,
    pub similarity: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RepMetricDto {
    pub rep_index: u32,
    pub peak_rom_deg: f64,
    pub hold_ms: f64,
    pub hold_sd_deg: f64,
    pub ldlj_smoothness: Option<f64>,
    pub lsi_pct: Option<f64>,
    pub dtw_score: Option<f64>,
    pub compensations: Vec<String>,
    pub target_rom_used_deg: Option<f64>,
    pub hold_met: Option<bool>,
    pub ldlj_concentric: Option<f64>,
    pub ldlj_eccentric: Option<f64>,
    pub tempo_score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SafetyEventDto {
    pub ts_ms: f64,
    pub event_type: String,
    pub user_nprs: Option<u8>,
    pub action_taken: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct FineMotorMetricDto {
    pub metric_type: String,
    pub payload_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RecordSessionRequestDto {
    pub profile_id: String,
    pub protocol_id: String,
    pub started_at: String,
    pub ended_at: String,
    pub day_index: f64,
    pub mean_rom_deg: f64,
    pub peak_rom_deg: f64,
    pub rep_count: u32,
    pub mean_ldlj: Option<f64>,
    pub mean_lsi_pct: Option<f64>,
    pub mean_dtw_score: Option<f64>,
    pub mean_confidence: f64,
    pub pre_screen_json: String,
    pub post_nprs: Option<u8>,
    pub post_rpe: Option<u8>,
    pub device_tier: String,
    pub reps: Vec<RepMetricDto>,
    pub safety_events: Vec<SafetyEventDto>,
    pub fine_motor_metrics: Vec<FineMotorMetricDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SessionDto {
    pub id: String,
    pub profile_id: String,
    pub protocol_id: String,
    pub started_at: String,
    pub ended_at: String,
    pub day_index: f64,
    pub mean_rom_deg: f64,
    pub peak_rom_deg: f64,
    pub rep_count: u32,
    pub mean_ldlj: Option<f64>,
    pub mean_lsi_pct: Option<f64>,
    pub mean_dtw_score: Option<f64>,
    pub mean_confidence: f64,
    pub post_nprs: Option<u8>,
    pub post_rpe: Option<u8>,
    pub device_tier: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RecordPromRequestDto {
    pub profile_id: String,
    pub prom_kind: String,
    pub recorded_at: String,
    pub score: f64,
    pub payload_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct PromDto {
    pub id: String,
    pub profile_id: String,
    pub prom_kind: String,
    pub recorded_at: String,
    pub score: f64,
    pub payload_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ImportPrescriptionResultDto {
    pub id: String,
    pub clinician_trusted: bool,
    pub key_fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct TrustedClinicianDto {
    pub public_key_b64: String,
    pub label: String,
    pub fingerprint: String,
    pub added_at: String,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct PrescriptionDto {
    pub id: String,
    pub profile_id: String,
    pub clinician_label: String,
    pub issued_at_iso: String,
    pub verified_public_key_b64: String,
    pub payload_json: String,
    pub imported_at: String,
    pub expires_at_iso: Option<String>,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AuditEntryDto {
    pub id: i32,
    pub ts: String,
    pub action: String,
    pub profile_id: Option<String>,
    pub details_json: String,
    pub prev_hash: String,
    pub entry_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ProgressionSummaryDto {
    pub baseline_rom_deg: f64,
    pub latest_rom_deg: f64,
    pub delta_rom_deg: f64,
    pub rom_slope_deg_per_week: f64,
    pub ols_slope_deg_per_week: f64,
    pub r_squared: f64,
    pub mdc_status: String,
    pub ldlj_delta: Option<f64>,
    pub latest_lsi_pct: Option<f64>,
    pub total_pause_events: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SilbernagelRequestDto {
    pub protocol_id: String,
    pub target_rom_deg: f64,
    pub sets: u32,
    pub reps_per_set: u32,
    pub hold_ms: u32,
    pub rest_between_sets_s: u32,
    pub consecutive_flares: u32,
    pub consecutive_green: u32,
    pub post_pain_0_10: u8,
    pub next_day_flare: bool,
    pub resting_pain_trend_rising: bool,
    pub avg_rom_deg: f64,
    pub clinician_ceiling_deg: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SilbernagelDecisionDto {
    pub zone: String,
    pub next_target_rom_deg: f64,
    pub next_sets: u32,
    pub next_reps_per_set: u32,
    pub next_rest_between_sets_s: u32,
    pub next_consecutive_flares: u32,
    pub next_consecutive_green: u32,
    pub active_assisted_fallback: bool,
    pub notify_clinician: bool,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ReportRequestDto {
    pub profile_id: String,
    pub protocol_id: String,
    pub generated_at_iso: String,
    pub clinician_notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ProtocolSummaryDto {
    pub id: String,
    pub version: String,
    pub pack: String,
    pub name: String,
    pub modality: String,
    pub required_plane: String,
    pub loinc: String,
    pub mdc95: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechDeviceInfoDto {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub sample_rate_hz: u32,
    pub channels: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModelCheckDto {
    pub id: String,
    pub filename: String,
    pub present: bool,
    pub verified: bool,
    pub extracted_dir_present: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCommandEventDto {
    pub command: String,
    pub raw_phrase: String,
    pub confidence: f64,
    pub latency_ms: f64,
    pub source: String,
    pub ts_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechStatusDto {
    pub state: String,
    pub backend: String,
    pub listening: bool,
    pub muted: bool,
    pub speaking: bool,
    pub vad_active: bool,
    pub echo_suppressed: bool,
    pub mic_level_01: f64,
    pub input_device: Option<String>,
    pub models_verified: bool,
    pub tts_available: bool,
    pub last_command: Option<VoiceCommandEventDto>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechCueRequestDto {
    pub code: String,
    pub text: String,
    pub priority: String,
    #[serde(default)]
    pub interrupt: Option<bool>,
}
