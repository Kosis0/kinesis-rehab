use serde::{Deserialize, Serialize};

/// Continuous trajectory fidelity & eccentric control assessment produced via Sakoe-Chiba DTW.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrajectoryQuality {
    pub quality_score_0_100: f64,
    pub tempo_score_0_100: f64,
    pub dtw_distance: f64,
    pub concentric_s: f64,
    pub hold_s: f64,
    pub eccentric_s: f64,
    pub eccentric_ratio: Option<f64>,
    pub eccentric_collapse: bool,
    pub momentum_cheating: bool,
    pub hesitation_arcs_deg: Vec<(f64, f64)>,
}

/// Resamples a series linearly to `n` evenly spaced samples and normalizes amplitude to `[0.0, 1.0]`.
pub fn resample_normalized(series: &[f64], n: usize) -> Vec<f64> {
    if n == 0 || series.is_empty() {
        return Vec::new();
    }
    if series.len() == 1 {
        return vec![0.0; n];
    }

    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    for &v in series {
        if v.is_finite() {
            min_v = min_v.min(v);
            max_v = max_v.max(v);
        }
    }
    if !min_v.is_finite() || !max_v.is_finite() {
        return vec![0.0; n];
    }
    let span = (max_v - min_v).max(1e-9);

    let last = (series.len() - 1) as f64;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let pos = if n == 1 {
            0.0
        } else {
            (i as f64 / (n - 1) as f64) * last
        };
        let lo = pos.floor() as usize;
        let hi = (lo + 1).min(series.len() - 1);
        let frac = pos - lo as f64;
        let v_lo = if series[lo].is_finite() {
            series[lo]
        } else {
            min_v
        };
        let v_hi = if series[hi].is_finite() {
            series[hi]
        } else {
            min_v
        };
        let interp = v_lo + (v_hi - v_lo) * frac;
        out.push(((interp - min_v) / span).clamp(0.0, 1.0));
    }
    out
}

/// Constrained Sakoe-Chiba Dynamic Time Warping distance normalized by average path length.
/// Returns `0.0` for identical curves; larger values mean greater shape deviation.
pub fn sakoe_chiba_dtw(a: &[f64], b: &[f64], window: usize) -> f64 {
    let n = a.len();
    let m = b.len();
    if n == 0 && m == 0 {
        return 0.0;
    }
    if n == 0 || m == 0 {
        return 1.0;
    }
    let w = window.max(n.abs_diff(m));
    let mut prev = vec![f64::INFINITY; m + 1];
    let mut curr = vec![f64::INFINITY; m + 1];
    prev[0] = 0.0;

    for i in 1..=n {
        curr.fill(f64::INFINITY);
        let j_start = i.saturating_sub(w).max(1);
        let j_end = (i + w).min(m);
        let ai = if a[i - 1].is_finite() { a[i - 1] } else { 0.0 };
        for j in j_start..=j_end {
            let bj = if b[j - 1].is_finite() { b[j - 1] } else { 0.0 };
            let cost = (ai - bj).abs();
            let min_prev = prev[j].min(curr[j - 1]).min(prev[j - 1]);
            curr[j] = cost + min_prev;
        }
        std::mem::swap(&mut prev, &mut curr);
    }

    let dist = prev[m];
    if !dist.is_finite() {
        return 1.0;
    }
    dist / ((n + m) as f64 * 0.5)
}

/// Evaluates continuous rep shape fidelity (DTW) AND separated phase tempo quality,
/// rejecting low-amplitude micro-movements (`rom < 5.0°`).
pub fn analyze_trajectory(
    times_ms: &[f64],
    angles_deg: &[f64],
    reference_curve: &[f64],
    target_eccentric_s: f64,
    trunk_vel_deg_s: &[f64],
) -> TrajectoryQuality {
    let len = times_ms.len().min(angles_deg.len());
    if len < 4 {
        return TrajectoryQuality {
            quality_score_0_100: 0.0,
            tempo_score_0_100: 0.0,
            dtw_distance: 1.0,
            concentric_s: 0.0,
            hold_s: 0.0,
            eccentric_s: 0.0,
            eccentric_ratio: None,
            eccentric_collapse: false,
            momentum_cheating: false,
            hesitation_arcs_deg: Vec::new(),
        };
    }

    let ts = &times_ms[..len];
    let ang = &angles_deg[..len];

    let mut peak_idx = 0usize;
    let mut peak_ang = f64::NEG_INFINITY;
    let mut min_ang = f64::INFINITY;
    for (i, &a) in ang.iter().enumerate() {
        if a.is_finite() {
            if a > peak_ang {
                peak_ang = a;
                peak_idx = i;
            }
            if a < min_ang {
                min_ang = a;
            }
        }
    }

    let rom = (peak_ang - min_ang).max(0.0);
    if rom < 5.0 {
        return TrajectoryQuality {
            quality_score_0_100: 0.0,
            tempo_score_0_100: 0.0,
            dtw_distance: 1.0,
            concentric_s: 0.0,
            hold_s: 0.0,
            eccentric_s: 0.0,
            eccentric_ratio: None,
            eccentric_collapse: false,
            momentum_cheating: false,
            hesitation_arcs_deg: Vec::new(),
        };
    }

    // 1. DTW shape similarity against reference trajectory (time-based resampling).
    let (dtw_distance, quality_score_0_100) = if !reference_curve.is_empty() {
        let m = reference_curve.len();
        let t0 = ts[0];
        let t1 = ts[len - 1];
        let mut time_angles = Vec::with_capacity(m);
        if t1 > t0 + 1e-6 && m > 1 {
            let mut j = 0usize;
            for i in 0..m {
                let target_t = t0 + (i as f64 / (m - 1) as f64) * (t1 - t0);
                while j + 1 < len && ts[j + 1] < target_t {
                    j += 1;
                }
                let next = (j + 1).min(len - 1);
                let dt = ts[next] - ts[j];
                let frac = if dt > 1e-6 {
                    ((target_t - ts[j]) / dt).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let a0 = if ang[j].is_finite() { ang[j] } else { min_ang };
                let a1 = if ang[next].is_finite() { ang[next] } else { a0 };
                time_angles.push(a0 + (a1 - a0) * frac);
            }
        }
        let resampled = if time_angles.len() == m {
            resample_normalized(&time_angles, m)
        } else {
            resample_normalized(ang, m)
        };
        let win = (m / 6).max(4);
        let d = sakoe_chiba_dtw(&resampled, reference_curve, win);
        let score = (100.0 * (-4.5 * d).exp()).clamp(0.0, 100.0);
        (d, score)
    } else {
        (1.0, 0.0)
    };

    // 2. Phase boundaries around the 90% ROM plateau (separates concentric, hold, eccentric).
    let plateau_floor = peak_ang - rom * 0.10;
    let mut hold_start_idx = peak_idx;
    while hold_start_idx > 0
        && (!ang[hold_start_idx - 1].is_finite() || ang[hold_start_idx - 1] >= plateau_floor)
    {
        hold_start_idx -= 1;
    }
    let mut hold_end_idx = peak_idx;
    while hold_end_idx + 1 < len
        && (!ang[hold_end_idx + 1].is_finite() || ang[hold_end_idx + 1] >= plateau_floor)
    {
        hold_end_idx += 1;
    }

    let concentric_s = ((ts[hold_start_idx] - ts[0]).max(0.0)) * 0.001;
    let hold_s = ((ts[hold_end_idx] - ts[hold_start_idx]).max(0.0)) * 0.001;
    let eccentric_s = ((ts[len - 1] - ts[hold_end_idx]).max(0.0)) * 0.001;

    let eccentric_ratio = if target_eccentric_s > 0.0 {
        Some(eccentric_s / target_eccentric_s)
    } else {
        None
    };
    let eccentric_collapse = target_eccentric_s > 0.0
        && hold_end_idx < len - 1
        && eccentric_s < 0.55 * target_eccentric_s;

    let tempo_score_0_100 = match eccentric_ratio {
        Some(r) => {
            // Ideal eccentric ratio >= 0.85..=1.40; rapid drop penalizes steeply.
            if (0.85..=1.40).contains(&r) {
                100.0
            } else if r < 0.85 {
                ((r / 0.85).clamp(0.0, 1.0) * 100.0).clamp(0.0, 100.0)
            } else {
                (100.0 - (r - 1.40) * 30.0).clamp(40.0, 100.0)
            }
        }
        None => 100.0,
    };

    // 3. Early-ascent ballistic momentum cheating (trunk angular velocity spike > 35 deg/s).
    let early_end = (peak_idx / 2).max(1).min(trunk_vel_deg_s.len());
    let momentum_cheating = trunk_vel_deg_s[..early_end]
        .iter()
        .any(|v| v.is_finite() && v.abs() > 35.0);

    // 4. Mid-ascent hesitation arcs (speed drops < 15% of peak ascent speed for >= 250 ms).
    let mut hesitation_arcs_deg = Vec::new();
    if hold_start_idx >= 3 {
        let mut speeds = Vec::with_capacity(hold_start_idx);
        let mut max_speed = 0.0_f64;
        for i in 1..=hold_start_idx {
            let dt_s = (ts[i] - ts[i - 1]) * 0.001;
            if dt_s > 1e-4 {
                let spd = (ang[i] - ang[i - 1]) / dt_s;
                max_speed = max_speed.max(spd);
                speeds.push((i, spd));
            }
        }
        if max_speed > 5.0 {
            let low_thresh = 0.15 * max_speed;
            let mut stall_start: Option<usize> = None;
            let lo_guard = (hold_start_idx as f64 * 0.15) as usize;
            let hi_guard = (hold_start_idx as f64 * 0.85) as usize;
            for (i, spd) in speeds {
                if i < lo_guard || i > hi_guard {
                    if let Some(s) = stall_start.take() {
                        if ts[i] - ts[s] >= 250.0 {
                            hesitation_arcs_deg.push((ang[s], ang[i]));
                        }
                    }
                    continue;
                }
                if spd < low_thresh {
                    if stall_start.is_none() {
                        stall_start = Some(i);
                    }
                } else if let Some(s) = stall_start.take() {
                    if ts[i] - ts[s] >= 250.0 {
                        hesitation_arcs_deg.push((ang[s], ang[i]));
                    }
                }
            }
            if let Some(s) = stall_start {
                if ts[hold_start_idx] - ts[s] >= 250.0 {
                    hesitation_arcs_deg.push((ang[s], ang[hold_start_idx]));
                }
            }
        }
    }

    TrajectoryQuality {
        quality_score_0_100,
        tempo_score_0_100,
        dtw_distance,
        concentric_s,
        hold_s,
        eccentric_s,
        eccentric_ratio,
        eccentric_collapse,
        momentum_cheating,
        hesitation_arcs_deg,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn min_jerk(t: f64) -> f64 {
        let u = t.clamp(0.0, 1.0);
        10.0 * u.powi(3) - 15.0 * u.powi(4) + 6.0 * u.powi(5)
    }

    #[test]
    fn test_identical_smooth_curve_scores_high() {
        let n = 64;
        let ref_curve: Vec<f64> = (0..n)
            .map(|i| {
                let u = i as f64 / (n - 1) as f64;
                if u <= 0.4 {
                    min_jerk(u / 0.4)
                } else if u <= 0.6 {
                    1.0
                } else {
                    1.0 - min_jerk((u - 0.6) / 0.4)
                }
            })
            .collect();

        let times: Vec<f64> = (0..n).map(|i| i as f64 * 100.0).collect();
        let angles: Vec<f64> = ref_curve.iter().map(|v| 15.0 + v * 110.0).collect();
        let trunk = vec![2.0; n];

        let q = analyze_trajectory(&times, &angles, &ref_curve, 2.0, &trunk);
        assert!(
            q.quality_score_0_100 >= 90.0,
            "score was {}",
            q.quality_score_0_100
        );
        assert!(q.tempo_score_0_100 >= 80.0);
        assert!(!q.eccentric_collapse);
        assert!(!q.momentum_cheating);
    }

    #[test]
    fn test_micro_movement_rejected() {
        let times: Vec<f64> = (0..20).map(|i| i as f64 * 50.0).collect();
        let angles: Vec<f64> = (0..20).map(|i| 10.0 + (i as f64 * 0.1).sin()).collect();
        let q = analyze_trajectory(&times, &angles, &[], 2.0, &[0.0; 20]);
        assert_eq!(q.quality_score_0_100, 0.0);
        assert_eq!(q.tempo_score_0_100, 0.0);
    }

    #[test]
    fn test_eccentric_collapse_and_momentum_cheating() {
        let mut times = Vec::new();
        let mut angles = Vec::new();
        for i in 0..=40 {
            let t = i as f64 * 50.0;
            times.push(t);
            angles.push(15.0 + 110.0 * min_jerk(t / 2000.0));
        }
        for i in 1..=8 {
            let t = 2000.0 + i as f64 * 50.0;
            times.push(t);
            angles.push(125.0 - 110.0 * (i as f64 / 8.0));
        }
        let mut trunk = vec![2.0; times.len()];
        trunk[4] = 42.0;

        let q = analyze_trajectory(&times, &angles, &[], 2.0, &trunk);
        assert!(q.eccentric_collapse);
        assert!(q.momentum_cheating);
        assert!(q.tempo_score_0_100 < 50.0);
    }

    proptest! {
        #[test]
        fn prop_dtw_non_negative_and_finite(
            a in prop::collection::vec(0.0_f64..1.0_f64, 1..32),
            b in prop::collection::vec(0.0_f64..1.0_f64, 1..32),
        ) {
            let d = sakoe_chiba_dtw(&a, &b, 6);
            prop_assert!(d.is_finite());
            prop_assert!(d >= 0.0);
        }
    }
}
