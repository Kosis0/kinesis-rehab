use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::types::{AnatomicalPlane, Modality, ProjectionPlane};

/// Errors raised when parsing or validating a declarative exercise protocol.
#[derive(Debug, Error)]
pub enum ProtocolError {
    #[error("failed to parse protocol JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid protocol '{id}': {reason}")]
    Invalid { id: String, reason: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtocolPack {
    OrthoMsk,
    NeuroStroke,
    HandFineMotor,
    BalanceGait,
    ErgonomicsPosture,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PromKind {
    #[serde(rename = "PSFS")]
    Psfs,
    #[serde(rename = "QuickDASH")]
    QuickDash,
    #[serde(rename = "KOOS-JR", alias = "KOOS_JR")]
    KoosJr,
    #[serde(rename = "NDI")]
    Ndi,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AngleMode {
    #[default]
    Interior,
    DeviationFromStraight,
    Craniovertebral,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolCoding {
    pub loinc: String,
    pub snomed_body_site: String,
    pub ucum_unit: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolJoint {
    pub proximal: String,
    pub vertex: String,
    pub distal: String,
    pub projection: ProjectionPlane,
    #[serde(default)]
    pub angle_mode: AngleMode,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FsmConfig {
    pub rest_max_deg: f64,
    pub entry_deg: f64,
    pub target_deg: f64,
    pub hold_ms: f64,
    pub exit_deg: f64,
    pub min_rep_ms: f64,
    pub target_concentric_s: f64,
    pub target_eccentric_s: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompensationType {
    TorsoLateralLean,
    TorsoForwardLean,
    ShoulderHike,
    KneeValgus,
    CervicalProtraction,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompensationRule {
    #[serde(rename = "type")]
    pub kind: CompensationType,
    pub max_value: f64,
    pub debounce_ms: f64,
    pub cue: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProtocolSafety {
    pub max_session_min: f64,
    pub red_flags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolCues {
    pub setup: String,
    pub ascent: String,
    pub hold: String,
    pub descent: String,
    pub complete: String,
}

/// Declarative exercise protocol loaded from `protocols/*.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExerciseProtocol {
    pub id: String,
    pub version: String,
    pub pack: ProtocolPack,
    pub name: String,
    pub description: String,
    pub modality: Modality,
    pub required_plane: AnatomicalPlane,
    pub coding: ProtocolCoding,
    pub mdc95: f64,
    pub recommended_proms: Vec<PromKind>,
    pub primary_joint: Option<ProtocolJoint>,
    pub bilateral: bool,
    pub fsm: FsmConfig,
    pub compensations: Vec<CompensationRule>,
    pub reference_trajectory: Vec<f64>,
    pub safety: ProtocolSafety,
    pub cues: ProtocolCues,
}

impl ExerciseProtocol {
    pub fn from_json(json_str: &str) -> Result<Self, ProtocolError> {
        let protocol: Self = serde_json::from_str(json_str)?;
        protocol.validate()?;
        Ok(protocol)
    }

    pub fn validate(&self) -> Result<(), ProtocolError> {
        let err = |reason: &str| ProtocolError::Invalid {
            id: self.id.clone(),
            reason: reason.to_string(),
        };
        if self.id.is_empty() {
            return Err(err("id must not be empty"));
        }
        if !self.mdc95.is_finite() || self.mdc95 <= 0.0 {
            return Err(err("mdc95 must be > 0"));
        }
        if matches!(self.modality, Modality::FullBody | Modality::Balance) {
            if !self.fsm.entry_deg.is_finite()
                || !self.fsm.rest_max_deg.is_finite()
                || self.fsm.entry_deg <= self.fsm.rest_max_deg
            {
                return Err(err("entry_deg must be > rest_max_deg"));
            }
            if !self.fsm.target_deg.is_finite()
                || self.fsm.target_deg <= self.fsm.entry_deg
                || self.fsm.target_deg > 180.0
            {
                return Err(err("target_deg must be > entry_deg and <= 180"));
            }
            if !self.fsm.exit_deg.is_finite()
                || self.fsm.exit_deg < 0.0
                || self.fsm.exit_deg >= self.fsm.target_deg
            {
                return Err(err("exit_deg must be finite, >= 0, and < target_deg"));
            }
            if !self.fsm.hold_ms.is_finite() || self.fsm.hold_ms < 0.0 {
                return Err(err("hold_ms must be finite and >= 0"));
            }
            if !self.fsm.min_rep_ms.is_finite() || self.fsm.min_rep_ms <= 0.0 {
                return Err(err("min_rep_ms must be finite and > 0"));
            }
            let Some(joint) = &self.primary_joint else {
                return Err(err(
                    "full_body/balance/posture protocol requires primary_joint",
                ));
            };
            for lm_name in [&joint.proximal, &joint.vertex, &joint.distal] {
                if crate::biomechanics::landmark_id_from_name(lm_name).is_none() {
                    return Err(ProtocolError::Invalid {
                        id: self.id.clone(),
                        reason: format!("unknown primary_joint landmark '{lm_name}'"),
                    });
                }
            }
        }
        if !self.safety.max_session_min.is_finite() || self.safety.max_session_min <= 0.0 {
            return Err(err("safety.max_session_min must be > 0"));
        }
        for rule in &self.compensations {
            if !rule.max_value.is_finite() || rule.max_value <= 0.0 {
                return Err(err("compensation max_value must be > 0"));
            }
            if !rule.debounce_ms.is_finite() || rule.debounce_ms < 0.0 {
                return Err(err("compensation debounce_ms must be >= 0"));
            }
        }
        if !(self.reference_trajectory.is_empty() || self.reference_trajectory.len() == 64) {
            return Err(err("reference_trajectory must have 0 or 64 samples"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_starter_shoulder_abduction_protocol() {
        let raw = include_str!("../../../protocols/ortho_shoulder_abduction.json");
        let p = ExerciseProtocol::from_json(raw).expect("valid starter protocol");
        assert_eq!(p.id, "ortho_shoulder_abduction");
        assert_eq!(p.pack, ProtocolPack::OrthoMsk);
        assert_eq!(p.reference_trajectory.len(), 64);
        assert!(p.bilateral);
    }

    #[test]
    fn test_parse_all_starter_protocols() {
        let jsons = [
            include_str!("../../../protocols/ortho_shoulder_abduction.json"),
            include_str!("../../../protocols/ortho_shoulder_flexion.json"),
            include_str!("../../../protocols/ortho_seated_knee_extension.json"),
            include_str!("../../../protocols/ortho_hip_abduction.json"),
            include_str!("../../../protocols/neuro_reaching_smoothness.json"),
            include_str!("../../../protocols/neuro_bilateral_arm_raise.json"),
            include_str!("../../../protocols/hand_thumb_opposition.json"),
            include_str!("../../../protocols/hand_grip_extension.json"),
            include_str!("../../../protocols/balance_sit_to_stand.json"),
            include_str!("../../../protocols/posture_cervical_reset.json"),
        ];
        for raw in jsons {
            ExerciseProtocol::from_json(raw).expect("all 10 starter protocols parse cleanly");
        }
    }
}
