use serde::{Deserialize, Serialize};

/// Five canonical clinical personas used in KINESIS verification and the Virtual Patient Studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClinicalPersona {
    HealthyBaseline,
    FrozenShoulder,
    PostStrokeHemiparesis,
    ArthritisHand,
    AcutePainOnset,
}
