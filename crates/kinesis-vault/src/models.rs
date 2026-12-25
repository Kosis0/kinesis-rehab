use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProfileRecord {
    pub id: String,
    pub display_name: String,
    pub has_pin: bool,
    pub biometric_enrolled: bool,
    pub accessibility_preset: String,
    pub consent_flags_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewProfile {
    pub display_name: String,
    pub pin: Option<String>,
    pub accessibility_preset: String,
    pub consent_flags_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BiometricEnrollment {
    pub profile_id: String,
    pub signature: [f64; 32],
    pub consent_granted: bool,
    pub consent_timestamp: String,
    pub consent_notice_version: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RepMetricInput {
    pub rep_index: u32,
    pub peak_rom_deg: f64,
    pub hold_ms: f64,
    pub hold_sd_deg: f64,
    pub ldlj_smoothness: Option<f64>,
    pub lsi_pct: Option<f64>,
    pub dtw_score: Option<f64>,
    pub compensations: Vec<String>,
    #[serde(default)]
    pub target_rom_used_deg: Option<f64>,
    #[serde(default)]
    pub hold_met: Option<bool>,
    #[serde(default)]
    pub ldlj_concentric: Option<f64>,
    #[serde(default)]
    pub ldlj_eccentric: Option<f64>,
    #[serde(default)]
    pub tempo_score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SafetyEventInput {
    pub ts_ms: f64,
    pub event_type: String,
    pub user_nprs: Option<u8>,
    pub action_taken: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FineMotorMetricInput {
    pub metric_type: String,
    pub payload_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewSessionRecord {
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
    pub reps: Vec<RepMetricInput>,
    pub safety_events: Vec<SafetyEventInput>,
    pub fine_motor_metrics: Vec<FineMotorMetricInput>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionRecord {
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PromRecordInput {
    pub profile_id: String,
    pub prom_kind: String,
    pub recorded_at: String,
    pub score: f64,
    pub payload_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PromRecord {
    pub id: String,
    pub profile_id: String,
    pub prom_kind: String,
    pub recorded_at: String,
    pub score: f64,
    pub payload_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrescriptionRecord {
    pub id: String,
    pub profile_id: String,
    pub clinician_label: String,
    pub issued_at_iso: String,
    pub verified_public_key_b64: String,
    pub payload_json: String,
    pub imported_at: String,
    #[serde(default)]
    pub expires_at_iso: Option<String>,
    #[serde(default)]
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrustedClinician {
    pub public_key_b64: String,
    pub label: String,
    pub fingerprint: String,
    pub added_at: String,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportPrescriptionResult {
    pub id: String,
    pub clinician_trusted: bool,
    pub key_fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AuditEntry {
    pub id: i32,
    pub ts: String,
    pub action: String,
    pub profile_id: Option<String>,
    pub details_json: String,
    pub prev_hash: String,
    pub entry_hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionDetailExport {
    pub session: SessionRecord,
    pub reps: Vec<RepMetricInput>,
    pub safety_events: Vec<SafetyEventInput>,
    pub fine_motor_metrics: Vec<FineMotorMetricInput>,
}

/// Portable GDPR/HIPAA user data export (never includes `pin_hash` or raw biometric vector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProfileDataExport {
    pub exported_at_iso: String,
    pub profile: ProfileRecord,
    pub sessions: Vec<SessionRecord>,
    #[serde(default)]
    pub session_details: Vec<SessionDetailExport>,
    pub proms: Vec<PromRecord>,
    pub prescriptions: Vec<PrescriptionRecord>,
}
