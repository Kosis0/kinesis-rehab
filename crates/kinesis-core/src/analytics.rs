use serde::{Deserialize, Serialize};

/// Minimal session snapshot for longitudinal progression & MDC95 analytics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionSnapshot {
    pub day_index: f64,
    pub mean_rom_deg: f64,
    pub mean_ldlj: Option<f64>,
    pub mean_lsi_pct: Option<f64>,
    pub pause_events: u32,
}

/// Whether observed ROM delta exceeds the Minimal Detectable Change (`MDC95`) noise floor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MdcStatus {
    MeaningfulGain,
    WithinVariance,
    MeaningfulDecline,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProgressionSummary {
    pub baseline_rom_deg: f64,
    pub latest_rom_deg: f64,
    pub delta_rom_deg: f64,
    /// Robust Theil-Sen median pairwise slope (`deg/week`), resistant to outlier sessions.
    pub rom_slope_deg_per_week: f64,
    /// Ordinary least-squares slope (`deg/week`).
    pub ols_slope_deg_per_week: f64,
    /// Coefficient of determination (`0..=1`) for the OLS linear trend.
    pub r_squared: f64,
    pub mdc_status: MdcStatus,
    pub ldlj_delta: Option<f64>,
    pub latest_lsi_pct: Option<f64>,
    pub total_pause_events: u32,
}

fn median(vals: &mut [f64]) -> f64 {
    vals.sort_by(|a, b| a.total_cmp(b));
    let m = vals.len() / 2;
    if vals.len() % 2 == 1 {
        vals[m]
    } else {
        0.5 * (vals[m - 1] + vals[m])
    }
}

/// Summarizes longitudinal ROM using robust rolling baselines, Theil-Sen slope,
/// OLS `R²`, LDLJ smoothness delta (positive = smoother), LSI symmetry, and MDC95 status.
pub fn summarize_progression(
    sessions: &[SessionSnapshot],
    mdc95: f64,
) -> Option<ProgressionSummary> {
    let mut clean: Vec<SessionSnapshot> = sessions
        .iter()
        .filter(|s| s.day_index.is_finite() && s.mean_rom_deg.is_finite())
        .cloned()
        .collect();
    let n = clean.len();
    if n == 0 {
        return None;
    }
    clean.sort_by(|a, b| a.day_index.total_cmp(&b.day_index));
    let sessions = clean.as_slice();

    let (baseline, latest) = if n <= 2 {
        (sessions[0].mean_rom_deg, sessions[n - 1].mean_rom_deg)
    } else {
        let k = if n >= 4 { 3 } else { 2 };
        let mut head: Vec<f64> = sessions[..k].iter().map(|s| s.mean_rom_deg).collect();
        let mut tail: Vec<f64> = sessions[n - k..].iter().map(|s| s.mean_rom_deg).collect();
        (median(&mut head), median(&mut tail))
    };

    let delta = latest - baseline;
    let threshold = mdc95.max(0.1);
    let mdc_status = if delta >= threshold {
        MdcStatus::MeaningfulGain
    } else if delta <= -threshold {
        MdcStatus::MeaningfulDecline
    } else {
        MdcStatus::WithinVariance
    };

    // OLS slope + R² + Theil-Sen median pairwise slope.
    let (ols_slope_deg_per_week, r_squared, rom_slope_deg_per_week) = if n >= 2 {
        let nf = n as f64;
        let mx = sessions.iter().map(|s| s.day_index).sum::<f64>() / nf;
        let my = sessions.iter().map(|s| s.mean_rom_deg).sum::<f64>() / nf;
        let mut sxx = 0.0;
        let mut syy = 0.0;
        let mut sxy = 0.0;
        for s in sessions {
            let dx = s.day_index - mx;
            let dy = s.mean_rom_deg - my;
            sxx += dx * dx;
            syy += dy * dy;
            sxy += dx * dy;
        }
        let ols = if sxx > 1e-9 { (sxy / sxx) * 7.0 } else { 0.0 };
        let r2 = if sxx > 1e-9 && syy > 1e-9 {
            ((sxy * sxy) / (sxx * syy)).clamp(0.0, 1.0)
        } else {
            0.0
        };

        let mut slopes = Vec::new();
        for i in 0..n {
            for j in (i + 1)..n {
                let dx = sessions[j].day_index - sessions[i].day_index;
                if dx > 1e-6 {
                    slopes.push(((sessions[j].mean_rom_deg - sessions[i].mean_rom_deg) / dx) * 7.0);
                }
            }
        }
        let theil_sen = if slopes.is_empty() {
            ols
        } else {
            median(&mut slopes)
        };
        (ols, r2, theil_sen)
    } else {
        (0.0, 0.0, 0.0)
    };

    let first_ldlj = sessions.iter().find_map(|s| s.mean_ldlj);
    let last_ldlj = sessions.iter().rev().find_map(|s| s.mean_ldlj);
    let ldlj_delta = match (first_ldlj, last_ldlj) {
        (Some(a), Some(b)) => Some(b - a),
        _ => None,
    };

    let latest_lsi_pct = sessions.iter().rev().find_map(|s| s.mean_lsi_pct);
    let total_pause_events = sessions.iter().map(|s| s.pause_events).sum();

    Some(ProgressionSummary {
        baseline_rom_deg: baseline,
        latest_rom_deg: latest,
        delta_rom_deg: delta,
        rom_slope_deg_per_week,
        ols_slope_deg_per_week,
        r_squared,
        mdc_status,
        ldlj_delta,
        latest_lsi_pct,
        total_pause_events,
    })
}

/// Computes Cognitive-Motor Dual-Task Cost: `((single - dual) / single) * 100%`.
pub fn compute_dual_task_cost_pct(single: f64, dual: f64) -> Option<f64> {
    if !single.is_finite() || !dual.is_finite() || single.abs() < 1e-6 {
        return None;
    }
    Some(((single - dual) / single) * 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_progression_mdc95_and_dual_task_cost() {
        let s = [
            SessionSnapshot {
                day_index: 0.0,
                mean_rom_deg: 95.0,
                mean_ldlj: Some(-9.5),
                mean_lsi_pct: Some(78.0),
                pause_events: 1,
            },
            SessionSnapshot {
                day_index: 7.0,
                mean_rom_deg: 102.5,
                mean_ldlj: Some(-7.0),
                mean_lsi_pct: Some(85.0),
                pause_events: 0,
            },
        ];
        let p = summarize_progression(&s, 5.0).unwrap();
        assert_eq!(p.mdc_status, MdcStatus::MeaningfulGain);
        assert!((p.delta_rom_deg - 7.5).abs() < 1e-6);
        assert!((p.rom_slope_deg_per_week - 7.5).abs() < 1e-6);
        assert!((p.ols_slope_deg_per_week - 7.5).abs() < 1e-6);
        assert!((p.ldlj_delta.unwrap() - 2.5).abs() < 1e-6);

        let dtc = compute_dual_task_cost_pct(100.0, 82.0).unwrap();
        assert!((dtc - 18.0).abs() < 1e-6);
    }

    #[test]
    fn test_theil_sen_resists_outlier_session() {
        let s = [
            SessionSnapshot {
                day_index: 0.0,
                mean_rom_deg: 90.0,
                mean_ldlj: None,
                mean_lsi_pct: None,
                pause_events: 0,
            },
            SessionSnapshot {
                day_index: 7.0,
                mean_rom_deg: 95.0,
                mean_ldlj: None,
                mean_lsi_pct: None,
                pause_events: 0,
            },
            SessionSnapshot {
                day_index: 14.0,
                mean_rom_deg: 140.0,
                mean_ldlj: None,
                mean_lsi_pct: None,
                pause_events: 0,
            }, // outlier glitch!
            SessionSnapshot {
                day_index: 21.0,
                mean_rom_deg: 105.0,
                mean_ldlj: None,
                mean_lsi_pct: None,
                pause_events: 0,
            },
            SessionSnapshot {
                day_index: 28.0,
                mean_rom_deg: 110.0,
                mean_ldlj: None,
                mean_lsi_pct: None,
                pause_events: 0,
            },
        ];
        let p = summarize_progression(&s, 5.0).unwrap();
        assert!(
            (p.rom_slope_deg_per_week - 5.0).abs() < 1.5,
            "expected robust slope ~5 deg/wk, got {}",
            p.rom_slope_deg_per_week
        );
    }
}
