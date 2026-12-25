use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClinicalSessionInput {
    pub session_id: String,
    pub day_index: f64,
    pub recorded_at_iso: String,
    pub mean_rom_deg: f64,
    pub peak_rom_deg: f64,
    pub rep_count: u32,
    pub mean_ldlj: Option<f64>,
    pub mean_lsi_pct: Option<f64>,
    pub mean_dtw_score: Option<f64>,
    pub mean_confidence: f64,
    pub post_nprs: Option<u8>,
    pub post_rpe: Option<u8>,
    pub pause_events: u32,
    pub compensations: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SafetyEventSummary {
    pub session_id: String,
    pub ts_ms: f64,
    pub event_type: String,
    pub user_nprs: Option<u8>,
    pub action_taken: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PromSummary {
    pub prom_kind: String,
    pub recorded_at_iso: String,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClinicalReportInput {
    pub patient_alias: String,
    pub generated_at_iso: String,
    pub protocol_id: String,
    pub protocol_name: String,
    pub loinc: String,
    pub snomed_body_site: String,
    pub ucum_unit: String,
    pub mdc95: f64,
    pub sessions: Vec<ClinicalSessionInput>,
    pub safety_events: Vec<SafetyEventSummary>,
    pub proms: Vec<PromSummary>,
    pub clinician_notes: String,
}
