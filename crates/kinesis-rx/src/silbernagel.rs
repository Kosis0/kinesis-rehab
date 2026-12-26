use serde::{Deserialize, Serialize};

/// Silbernagel Traffic-Light pain-monitoring zones.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SilbernagelZone {
    /// Pain 0–2/10, cleared by next morning, resting pain NOT rising: progress (`<= 10%`).
    Green,
    /// Pain 3–5/10, cleared by next morning, resting pain NOT rising: maintain dose + extra rest.
    Amber,
    /// Pain >= 6/10, persistent 24h flare, OR week-over-week resting pain trend rising (Rule #3).
    Red,
}

/// Current daily exercise prescription dose for a single protocol.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DailyDose {
    pub protocol_id: String,
    pub target_rom_deg: f64,
    pub sets: u32,
    pub reps_per_set: u32,
    pub hold_ms: u32,
    pub rest_between_sets_s: u32,
    pub consecutive_flares: u32,
    #[serde(default)]
    pub consecutive_green: u32,
}

/// Full symptom check-in input enforcing all 3 Silbernagel rules.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SessionSymptomInput {
    pub post_pain_0_10: u8,
    pub next_day_flare: bool,
    /// Rule #3: week-over-week resting pain or morning stiffness increased.
    pub resting_pain_trend_rising: bool,
    pub avg_rom_deg: f64,
}

/// Adapted dose decision produced after a session + optional next-morning check-in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DoseDecision {
    pub zone: SilbernagelZone,
    pub next_dose: DailyDose,
    pub active_assisted_fallback: bool,
    pub notify_clinician: bool,
    pub rationale: String,
}

/// Backward-compatible wrapper calling [`adapt_prescription_v2`] with
/// `resting_pain_trend_rising = false`.
pub fn adapt_prescription(
    current: &DailyDose,
    post_pain_0_10: u8,
    next_day_flare: bool,
    avg_rom_deg: f64,
    clinician_ceiling_deg: f64,
) -> DoseDecision {
    adapt_prescription_v2(
        current,
        &SessionSymptomInput {
            post_pain_0_10,
            next_day_flare,
            resting_pain_trend_rising: false,
            avg_rom_deg,
        },
        clinician_ceiling_deg,
    )
}

/// Applies all 3 rules of the Silbernagel Pain-Monitoring Model:
/// 1. During/after session pain `<= 5/10`
/// 2. Pain subsides to baseline by next morning (`!next_day_flare`)
/// 3. Week-over-week resting pain/morning stiffness does NOT rise (`!resting_pain_trend_rising`)
pub fn adapt_prescription_v2(
    current: &DailyDose,
    sym: &SessionSymptomInput,
    clinician_ceiling_deg: f64,
) -> DoseDecision {
    let pain = sym.post_pain_0_10.min(10);
    let ceiling = clinician_ceiling_deg.max(0.0);
    let mut next = current.clone();

    if pain >= 6 || sym.next_day_flare || sym.resting_pain_trend_rising {
        next.consecutive_flares = current.consecutive_flares.saturating_add(1);
        next.consecutive_green = 0;
        let deloaded_reps = ((current.reps_per_set as f64) * 0.75).floor() as u32;
        next.reps_per_set = deloaded_reps.max(1).min(current.reps_per_set.max(1));
        next.sets = current.sets.max(1);
        next.rest_between_sets_s = (current.rest_between_sets_s + 30).min(180);
        let rom_floor = (current.target_rom_deg * 0.85).max(15.0);
        let safe_ref = if sym.avg_rom_deg.is_finite() && sym.avg_rom_deg > 0.0 {
            sym.avg_rom_deg.min(current.target_rom_deg)
        } else {
            current.target_rom_deg
        };
        next.target_rom_deg = (safe_ref * 0.9).max(rom_floor).min(ceiling).max(0.0);

        let notify = pain >= 8 || next.consecutive_flares >= 2 || sym.resting_pain_trend_rising;
        let rationale = if sym.resting_pain_trend_rising {
            "Silbernagel Rule #3 triggered: week-over-week resting pain/stiffness rose. Deloading ~25% and flagging clinician review.".to_string()
        } else if sym.next_day_flare {
            "24-hour symptom flare reported: volume reduced by ~25% with active-assisted option."
                .to_string()
        } else {
            format!(
                "Discomfort ({pain}/10) exceeded safe amber threshold: deloading volume by ~25% and extending rest."
            )
        };

        return DoseDecision {
            zone: SilbernagelZone::Red,
            next_dose: next,
            active_assisted_fallback: true,
            notify_clinician: notify,
            rationale,
        };
    }

    if pain >= 3 {
        // Preserve consecutive_flares across Amber so Red -> Amber -> Red still alerts clinician.
        next.consecutive_green = 0;
        next.target_rom_deg = current.target_rom_deg.min(ceiling).max(0.0);
        next.rest_between_sets_s = (current.rest_between_sets_s + 15).min(180);
        return DoseDecision {
            zone: SilbernagelZone::Amber,
            next_dose: next,
            active_assisted_fallback: false,
            notify_clinician: false,
            rationale: format!(
                "Manageable symptom level ({pain}/10) cleared within 24h: holding dose steady with extra recovery rest."
            ),
        };
    }

    // Green zone (`0..=2`, no flare, stable resting trend): gradual progression capped <= 10%.
    next.consecutive_flares = 0;
    next.consecutive_green = current.consecutive_green.saturating_add(1);
    let achieved_enough_rom =
        !sym.avg_rom_deg.is_finite() || sym.avg_rom_deg >= current.target_rom_deg * 0.75;
    if achieved_enough_rom {
        let rom_step =
            if sym.avg_rom_deg.is_finite() && sym.avg_rom_deg >= current.target_rom_deg * 0.92 {
                3.0
            } else {
                1.5
            };
        next.target_rom_deg = (current.target_rom_deg + rom_step).min(ceiling).max(0.0);

        let max_rep_delta = ((current.reps_per_set as f64) * 0.10).floor() as u32;
        if max_rep_delta > 0 && current.reps_per_set < 20 {
            next.reps_per_set = current.reps_per_set + max_rep_delta;
        } else if current.reps_per_set < 10 && next.consecutive_green >= 2 {
            // Prevent 5–9 rep patients from getting stuck at `floor(0.10 * reps) == 0`.
            next.reps_per_set = current.reps_per_set + 1;
            next.consecutive_green = 0;
        }
    } else {
        next.target_rom_deg = current.target_rom_deg.min(ceiling).max(0.0);
    }
    if current.rest_between_sets_s > 45 && next.consecutive_green >= 1 {
        next.rest_between_sets_s = current.rest_between_sets_s.saturating_sub(15).max(45);
    }

    DoseDecision {
        zone: SilbernagelZone::Green,
        next_dose: next,
        active_assisted_fallback: false,
        notify_clinician: false,
        rationale: format!(
            "Comfortable pain level ({pain}/10) with no flare: progressing smoothly within clinician ceiling."
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_dose() -> DailyDose {
        DailyDose {
            protocol_id: "ortho_shoulder_abduction".into(),
            target_rom_deg: 100.0,
            sets: 3,
            reps_per_set: 10,
            hold_ms: 1500,
            rest_between_sets_s: 60,
            consecutive_flares: 0,
            consecutive_green: 0,
        }
    }

    #[test]
    fn test_green_zone_progresses_and_clamps_to_ceiling() {
        let d = base_dose();
        let res = adapt_prescription(&d, 1, false, 98.0, 102.0);
        assert_eq!(res.zone, SilbernagelZone::Green);
        assert!((res.next_dose.target_rom_deg - 102.0).abs() < 1e-6);
        assert_eq!(res.next_dose.reps_per_set, 11);
        assert!(!res.notify_clinician);
    }

    #[test]
    fn test_low_rep_green_progression_after_two_sessions() {
        let mut d = base_dose();
        d.reps_per_set = 8;
        let r1 = adapt_prescription(&d, 1, false, 100.0, 130.0);
        assert_eq!(r1.next_dose.reps_per_set, 8);
        assert_eq!(r1.next_dose.consecutive_green, 1);
        let r2 = adapt_prescription(&r1.next_dose, 1, false, 103.0, 130.0);
        assert_eq!(r2.next_dose.reps_per_set, 9);
    }

    #[test]
    fn test_silbernagel_rule_3_downgrades_green_to_red() {
        let d = base_dose();
        let res = adapt_prescription_v2(
            &d,
            &SessionSymptomInput {
                post_pain_0_10: 1,
                next_day_flare: false,
                resting_pain_trend_rising: true,
                avg_rom_deg: 100.0,
            },
            130.0,
        );
        assert_eq!(res.zone, SilbernagelZone::Red);
        assert!(res.notify_clinician);
        assert!(res.rationale.contains("Rule #3"));
    }

    #[test]
    fn test_amber_zone_maintains_volume_and_adds_rest() {
        let d = base_dose();
        let res = adapt_prescription(&d, 4, false, 96.0, 130.0);
        assert_eq!(res.zone, SilbernagelZone::Amber);
        assert_eq!(res.next_dose.reps_per_set, d.reps_per_set);
        assert_eq!(res.next_dose.rest_between_sets_s, 75);
    }

    #[test]
    fn test_red_zone_deloads_and_flags_clinician_on_high_pain_or_repeat_flare() {
        let d = base_dose();
        let r1 = adapt_prescription(&d, 6, false, 90.0, 130.0);
        assert_eq!(r1.zone, SilbernagelZone::Red);
        assert_eq!(r1.next_dose.reps_per_set, 7);
        assert!(r1.active_assisted_fallback);
        assert!(!r1.notify_clinician);

        let r2 = adapt_prescription(&r1.next_dose, 4, true, 85.0, 130.0);
        assert_eq!(r2.next_dose.consecutive_flares, 2);
        assert!(r2.notify_clinician);
    }
}
