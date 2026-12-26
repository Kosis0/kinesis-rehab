use serde::{Deserialize, Serialize};

/// 10-second pre-session red-flag safety screening responses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RedFlagScreen {
    pub chest_pain_or_shortness_of_breath: bool,
    pub severe_dizziness_or_vertigo: bool,
    pub sharp_radiating_pain_or_new_numbness: bool,
    pub acute_swelling_or_joint_locking: bool,
    #[serde(default)]
    pub sudden_weakness: bool,
    #[serde(default)]
    pub facial_droop_or_slurred_speech: bool,
    #[serde(default)]
    pub unsupported_fall_risk: bool,
    #[serde(default)]
    pub acute_trauma_or_fever: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum RedFlagDecision {
    Clear,
    HoldAndConsultClinician { reasons: Vec<String> },
}

pub fn evaluate_red_flags(screen: &RedFlagScreen) -> RedFlagDecision {
    let mut reasons = Vec::new();
    if screen.chest_pain_or_shortness_of_breath {
        reasons.push("chest pain or shortness of breath".into());
    }
    if screen.severe_dizziness_or_vertigo {
        reasons.push("severe dizziness or vertigo".into());
    }
    if screen.sharp_radiating_pain_or_new_numbness {
        reasons.push("sharp radiating pain or new numbness".into());
    }
    if screen.acute_swelling_or_joint_locking {
        reasons.push("acute joint swelling or locking".into());
    }
    if screen.sudden_weakness {
        reasons.push("sudden new limb weakness".into());
    }
    if screen.facial_droop_or_slurred_speech {
        reasons.push("facial droop or slurred speech".into());
    }
    if screen.unsupported_fall_risk {
        reasons.push("unsupported balance or fall risk".into());
    }
    if screen.acute_trauma_or_fever {
        reasons.push("recent acute trauma, fever, or wound concern".into());
    }
    if reasons.is_empty() {
        RedFlagDecision::Clear
    } else {
        RedFlagDecision::HoldAndConsultClinician { reasons }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_red_flag_screen() {
        assert_eq!(
            evaluate_red_flags(&RedFlagScreen::default()),
            RedFlagDecision::Clear
        );
        let flagged = evaluate_red_flags(&RedFlagScreen {
            severe_dizziness_or_vertigo: true,
            ..Default::default()
        });
        assert!(matches!(
            flagged,
            RedFlagDecision::HoldAndConsultClinician { .. }
        ));
    }
}
