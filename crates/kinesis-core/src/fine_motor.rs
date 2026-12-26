use std::f64::consts::PI;

use nalgebra::Vector3;
use rustfft::{num_complex::Complex, FftPlanner};
use serde::{Deserialize, Serialize};

use crate::types::{HandFrame, Point3};

/// 3D flexion angles (degrees) for a single digit's MCP, PIP, and DIP joints.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct FingerCurlAngles {
    pub mcp_deg: f64,
    pub pip_deg: f64,
    pub dip_deg: f64,
}

impl FingerCurlAngles {
    #[inline]
    pub fn total_flexion_deg(self) -> f64 {
        self.mcp_deg + self.pip_deg + self.dip_deg
    }
}

/// Computes `[Thumb, Index, Middle, Ring, Pinky]` MCP/PIP/DIP flexion angles from
/// 21 3D hand world landmarks (MediaPipe / RTMPose WholeBody hand indexing).
pub fn compute_finger_curls(hand: &HandFrame) -> [FingerCurlAngles; 5] {
    let lm = &hand.world_landmarks;
    let chains = [
        (0, 1, 2, 3, 4),
        (0, 5, 6, 7, 8),
        (0, 9, 10, 11, 12),
        (0, 13, 14, 15, 16),
        (0, 17, 18, 19, 20),
    ];
    let mut out = [FingerCurlAngles::default(); 5];
    for (i, (w, a, b, c, d)) in chains.into_iter().enumerate() {
        out[i] = FingerCurlAngles {
            mcp_deg: flexion_deg(lm[w], lm[a], lm[b]),
            pip_deg: flexion_deg(lm[a], lm[b], lm[c]),
            dip_deg: flexion_deg(lm[b], lm[c], lm[d]),
        };
    }
    out
}

fn flexion_deg(p: Point3, v: Point3, d: Point3) -> f64 {
    let a = Vector3::new(v.x - p.x, v.y - p.y, v.z - p.z);
    let b = Vector3::new(d.x - v.x, d.y - v.y, d.z - v.z);
    let na = a.norm();
    let nb = b.norm();
    if na < 1e-6 || nb < 1e-6 {
        return 0.0;
    }
    let cos_t = (a.dot(&b) / (na * nb)).clamp(-1.0, 1.0);
    cos_t.acos().to_degrees()
}

/// Quantifies involuntary curling of non-target fingers during isolated flexion (`0..=1`).
pub fn compute_enslaving_index(flexions_deg: [f64; 5], target_finger: usize) -> f64 {
    if target_finger >= 5 {
        return 0.0;
    }
    let target = flexions_deg[target_finger].max(0.0);
    if target < 5.0 {
        return 0.0;
    }
    let non_target_sum: f64 = flexions_deg
        .iter()
        .enumerate()
        .filter(|&(i, _)| i != target_finger)
        .map(|(_, &v)| v.max(0.0))
        .sum();
    ((non_target_sum / 4.0) / target).clamp(0.0, 1.0)
}

/// Summary metrics for sequential Thumb-to-Finger Opposition drills.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OppositionSummary {
    pub tap_count: u32,
    pub correct_sequence_taps: u32,
    pub accuracy_pct: f64,
    pub iti_mean_ms: f64,
    pub iti_cv_pct: f64,
    /// Linear slope of inter-tap interval across reps (`ms/tap`; positive = slowing/fatigue).
    pub fatigue_slope_ms_per_tap: f64,
    /// Mean peak normalized thumb-to-target opening between taps (bradykinesia decrement marker).
    pub mean_opening_ratio: f64,
    /// Linear slope of opening aperture across taps (negative = shrinking amplitude / sequence effect).
    pub aperture_fatigue_slope: f64,
}

/// Tracks sequential thumb-to-fingertip taps (`Index -> Middle -> Ring -> Pinky`)
/// using palm-width-normalized tip distance hysteresis and inter-tap pinch aperture tracking.
#[derive(Debug, Clone)]
pub struct ThumbOppositionTracker {
    touch_ratio: f64,
    release_ratio: f64,
    expected_idx: usize,
    active_finger: Option<usize>,
    last_tapped_finger: Option<usize>,
    current_max_opening: f64,
    tap_times_ms: Vec<f64>,
    openings: Vec<f64>,
    correct_taps: u32,
    total_taps: u32,
}

impl Default for ThumbOppositionTracker {
    fn default() -> Self {
        Self::new(0.42, 0.65)
    }
}

impl ThumbOppositionTracker {
    pub fn new(touch_ratio: f64, release_ratio: f64) -> Self {
        let touch = touch_ratio.clamp(0.15, 0.8);
        let release = release_ratio.clamp(0.25, 1.2).max(touch + 0.05);
        Self {
            touch_ratio: touch,
            release_ratio: release,
            expected_idx: 0,
            active_finger: None,
            last_tapped_finger: None,
            current_max_opening: 0.0,
            tap_times_ms: Vec::new(),
            openings: Vec::new(),
            correct_taps: 0,
            total_taps: 0,
        }
    }

    pub fn update(&mut self, hand: &HandFrame) -> Option<usize> {
        let lm = &hand.world_landmarks;
        if !lm[4].x.is_finite()
            || !lm[5].x.is_finite()
            || !lm[17].x.is_finite()
            || !lm[5].y.is_finite()
            || !lm[17].y.is_finite()
        {
            return None;
        }
        let palm_w = dist(lm[5], lm[17]).max(1e-4);
        if !palm_w.is_finite() {
            return None;
        }
        let thumb_tip = lm[4];
        let tips = [lm[8], lm[12], lm[16], lm[20]];

        let mut best_i = 0usize;
        let mut best_ratio = f64::INFINITY;
        for (i, tip) in tips.iter().enumerate() {
            let r = dist(thumb_tip, *tip) / palm_w;
            if r < best_ratio {
                best_ratio = r;
                best_i = i;
            }
        }

        if let Some(active) = self.active_finger {
            let active_ratio = dist(thumb_tip, tips[active]) / palm_w;
            if active_ratio >= self.release_ratio {
                self.active_finger = None;
                self.current_max_opening = active_ratio;
            }
            return None;
        }

        if let Some(prev_f) = self.last_tapped_finger {
            let r = dist(thumb_tip, tips[prev_f]) / palm_w;
            self.current_max_opening = self.current_max_opening.max(r);
        }

        if best_ratio <= self.touch_ratio {
            if self.last_tapped_finger.is_some() && self.current_max_opening > 0.0 {
                self.openings.push(self.current_max_opening);
            }
            self.active_finger = Some(best_i);
            self.last_tapped_finger = Some(best_i);
            self.current_max_opening = 0.0;
            self.total_taps += 1;
            self.tap_times_ms.push(hand.ts_ms);
            if best_i == self.expected_idx {
                self.correct_taps += 1;
                self.expected_idx = (self.expected_idx + 1) % 4;
            }
            return Some(best_i);
        }
        None
    }

    pub fn summary(&self) -> OppositionSummary {
        let mut itis = Vec::new();
        for w in self.tap_times_ms.windows(2) {
            let dt = w[1] - w[0];
            if dt.is_finite() && dt > 0.0 {
                itis.push(dt);
            }
        }
        let iti_mean_ms = if itis.is_empty() {
            0.0
        } else {
            itis.iter().sum::<f64>() / itis.len() as f64
        };
        let iti_cv_pct = if itis.len() >= 2 && iti_mean_ms > 1e-6 {
            let var = itis.iter().map(|x| (x - iti_mean_ms).powi(2)).sum::<f64>()
                / (itis.len() - 1) as f64;
            (var.sqrt() / iti_mean_ms) * 100.0
        } else {
            0.0
        };
        let fatigue_slope_ms_per_tap = ols_slope(&itis);
        let mean_opening_ratio = if self.openings.is_empty() {
            0.0
        } else {
            self.openings.iter().sum::<f64>() / self.openings.len() as f64
        };
        let aperture_fatigue_slope = ols_slope(&self.openings);
        let accuracy_pct = if self.total_taps > 0 {
            (self.correct_taps as f64 / self.total_taps as f64) * 100.0
        } else {
            0.0
        };
        OppositionSummary {
            tap_count: self.total_taps,
            correct_sequence_taps: self.correct_taps,
            accuracy_pct,
            iti_mean_ms,
            iti_cv_pct,
            fatigue_slope_ms_per_tap,
            mean_opening_ratio,
            aperture_fatigue_slope,
        }
    }
}

/// Non-diagnostic postural tremor spectral stability estimate (`4–12 Hz` band)
/// computed with Welch's overlapping Hann-windowed PSD and parabolic sub-bin interpolation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TremorSummary {
    pub band_power_ratio_4_12hz: f64,
    pub dominant_freq_hz: f64,
    pub sample_rate_hz: f64,
    pub window_count: usize,
    pub is_diagnostic: bool,
}

/// Computes Welch's PSD (`N = 128`, 50% overlap, Hann window, linear detrending)
/// strictly enforcing a real input Nyquist check (`fs_in >= 25 Hz`).
pub fn estimate_tremor_band(times_ms: &[f64], positions: &[f64]) -> Option<TremorSummary> {
    let n_raw = times_ms.len().min(positions.len());
    if n_raw < 16 {
        return None;
    }
    // Filter non-finite and non-monotonic timestamps before computing sample rate.
    let mut clean_t = Vec::with_capacity(n_raw);
    let mut clean_x = Vec::with_capacity(n_raw);
    for i in 0..n_raw {
        let t = times_ms[i];
        let x = positions[i];
        if !t.is_finite() || !x.is_finite() {
            continue;
        }
        if let Some(&prev_t) = clean_t.last() {
            if t <= prev_t {
                continue;
            }
        }
        clean_t.push(t);
        clean_x.push(x);
    }
    let n_in = clean_t.len();
    if n_in < 16 {
        return None;
    }
    let t0 = clean_t[0];
    let t1 = clean_t[n_in - 1];
    let span_s = (t1 - t0) * 0.001;
    if !span_s.is_finite() || span_s < 2.0 || span_s > 600.0 {
        return None;
    }

    // Check TRUE input sample rate (no fake upsampling past Nyquist!).
    let fs_in = (n_in - 1) as f64 / span_s;
    if fs_in < 25.0 {
        return None;
    }

    const WIN_N: usize = 128;
    const HOP: usize = 64;
    const MAX_UNIFORM_SAMPLES: usize = 20_000;

    // Resample onto a bounded grid matching true input rate (capped at 64 Hz with
    // anti-aliasing pre-filter when downsampling from > 64 Hz).
    let target_fs = fs_in.min(64.0);
    let n_uni_f = (span_s * target_fs).floor() + 1.0;
    if !n_uni_f.is_finite() || n_uni_f > MAX_UNIFORM_SAMPLES as f64 {
        return None;
    }
    let n_uni = (n_uni_f as usize).max(WIN_N);
    let fs_actual = (n_uni - 1) as f64 / span_s;

    let mut uniform = vec![0.0_f64; n_uni];
    let mut j = 0usize;
    for (i, slot) in uniform.iter_mut().enumerate() {
        let target_t = t0 + (i as f64 / (n_uni - 1) as f64) * (t1 - t0);
        while j + 1 < n_in && clean_t[j + 1] < target_t {
            j += 1;
        }
        let next = (j + 1).min(n_in - 1);
        let dt = clean_t[next] - clean_t[j];
        let frac = if dt > 1e-6 {
            ((target_t - clean_t[j]) / dt).clamp(0.0, 1.0)
        } else {
            0.0
        };
        *slot = clean_x[j] + (clean_x[next] - clean_x[j]) * frac;
    }
    // Zero-phase anti-aliasing filter when downsampling high-rate input (> 64 Hz).
    if fs_in > 64.0 {
        uniform = crate::filters::butterworth_lowpass_4th_zero_phase(&uniform, fs_actual, 20.0);
    }
    // Always use actual grid sample rate for FFT bin frequencies (prevents >2× scaling error
    // when `span_s * fs_in < WIN_N`, e.g. 2.5s @ 30 Hz!).
    let fs = fs_actual;

    let mut planner = FftPlanner::<f64>::new();
    let fft = planner.plan_fft_forward(WIN_N);
    let mut psd_acc = vec![0.0_f64; WIN_N / 2];
    let mut window_count = 0usize;

    let mut start = 0usize;
    while start + WIN_N <= n_uni {
        let seg = &uniform[start..start + WIN_N];
        let (intercept, slope) = ols_line(seg);
        let mut buffer: Vec<Complex<f64>> = seg
            .iter()
            .enumerate()
            .map(|(i, &x)| {
                let detrended = x - (intercept + slope * i as f64);
                let hann = 0.5 * (1.0 - ((2.0 * PI * i as f64) / (WIN_N - 1) as f64).cos());
                Complex::new(detrended * hann, 0.0)
            })
            .collect();
        fft.process(&mut buffer);
        for k in 1..(WIN_N / 2) {
            psd_acc[k] += buffer[k].norm_sqr();
        }
        window_count += 1;
        start += HOP;
    }

    if window_count == 0 {
        return None;
    }
    let inv_w = 1.0 / window_count as f64;
    for p in &mut psd_acc {
        *p *= inv_w;
    }

    let mut total_power = 0.0;
    let mut band_power = 0.0;
    let mut peak_k = 0usize;
    let mut peak_power = -1.0;

    for (k, &p) in psd_acc.iter().enumerate().take(WIN_N / 2).skip(1) {
        let freq = (k as f64) * fs / (WIN_N as f64);
        total_power += p;
        if (4.0..=12.0).contains(&freq) {
            band_power += p;
            if p > peak_power {
                peak_power = p;
                peak_k = k;
            }
        }
    }

    // Parabolic log-magnitude sub-bin interpolation around peak_k.
    let bin_offset = if peak_k > 1 && peak_k + 1 < WIN_N / 2 {
        let a = psd_acc[peak_k - 1].max(1e-18).ln();
        let b = psd_acc[peak_k].max(1e-18).ln();
        let c = psd_acc[peak_k + 1].max(1e-18).ln();
        let denom = a - 2.0 * b + c;
        if denom.abs() > 1e-12 {
            (0.5 * (a - c) / denom).clamp(-0.5, 0.5)
        } else {
            0.0
        }
    } else {
        0.0
    };
    let dominant_freq_hz = if peak_k > 0 {
        ((peak_k as f64 + bin_offset) * fs / (WIN_N as f64)).clamp(4.0, 12.0)
    } else {
        0.0
    };

    let ratio = if total_power > 1e-12 {
        (band_power / total_power).clamp(0.0, 1.0)
    } else {
        0.0
    };

    Some(TremorSummary {
        band_power_ratio_4_12hz: ratio,
        dominant_freq_hz,
        sample_rate_hz: fs,
        window_count,
        is_diagnostic: false,
    })
}

/// Built-in hands-free control gestures.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DefaultGesture {
    ThumbsUp,
    OpenPalm,
    Peace,
    Fist,
}

/// Hold-confirmed gesture trigger emitted by [`AdaptiveGestureClassifier`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GestureEvent {
    pub name: String,
    pub confidence: f64,
    pub ts_ms: f64,
}

/// Hands-free gesture classifier with 600 ms hold confirmation and a scale-gated
/// custom gesture adapter (`cosine >= 0.96` AND `RMS diff <= 18.0°`).
#[derive(Debug, Clone)]
pub struct AdaptiveGestureClassifier {
    hold_ms: f64,
    custom_templates: Vec<(String, [f64; 15])>,
    candidate: Option<(String, f64)>,
    fired: bool,
}

impl Default for AdaptiveGestureClassifier {
    fn default() -> Self {
        Self::new(600.0)
    }
}

impl AdaptiveGestureClassifier {
    pub fn new(hold_ms: f64) -> Self {
        Self {
            hold_ms: hold_ms.max(100.0),
            custom_templates: Vec::new(),
            candidate: None,
            fired: false,
        }
    }

    pub fn register_custom_gesture(&mut self, name: impl Into<String>, samples: &[[f64; 15]]) {
        if samples.is_empty() {
            return;
        }
        let mut proto = [0.0; 15];
        for s in samples {
            for i in 0..15 {
                proto[i] += s[i];
            }
        }
        let inv = 1.0 / samples.len() as f64;
        for v in &mut proto {
            *v *= inv;
        }
        self.custom_templates.push((name.into(), proto));
    }

    pub fn angle_vector(hand: &HandFrame) -> [f64; 15] {
        let curls = compute_finger_curls(hand);
        let mut vec = [0.0; 15];
        for (i, c) in curls.iter().enumerate() {
            vec[i * 3] = c.mcp_deg;
            vec[i * 3 + 1] = c.pip_deg;
            vec[i * 3 + 2] = c.dip_deg;
        }
        vec
    }

    pub fn match_vector_custom(&self, vec: &[f64; 15]) -> Option<(String, f64)> {
        let mut best_custom: Option<(String, f64)> = None;
        for (name, tpl) in &self.custom_templates {
            let sim = cosine_similarity(vec, tpl);
            let rms_deg = rms_diff_15(vec, tpl);
            if sim >= 0.96 && rms_deg <= 18.0 && best_custom.as_ref().is_none_or(|b| sim > b.1) {
                best_custom = Some((name.clone(), sim));
            }
        }
        best_custom
    }

    pub fn match_instant(&self, hand: &HandFrame) -> Option<(String, f64)> {
        let vec = Self::angle_vector(hand);
        if let Some(hit) = self.match_vector_custom(&vec) {
            return Some(hit);
        }

        let curls = compute_finger_curls(hand);
        let extended = |i: usize| curls[i].total_flexion_deg() < 45.0;
        let curled = |i: usize| curls[i].total_flexion_deg() > 110.0;

        if extended(0) && extended(1) && extended(2) && extended(3) && extended(4) {
            Some(("open_palm".into(), 0.92))
        } else if curled(0) && curled(1) && curled(2) && curled(3) && curled(4) {
            Some(("fist".into(), 0.92))
        } else if extended(0) && curled(1) && curled(2) && curled(3) && curled(4) {
            Some(("thumbs_up".into(), 0.90))
        } else if extended(1) && extended(2) && curled(3) && curled(4) {
            Some(("peace".into(), 0.90))
        } else {
            None
        }
    }

    pub fn update(&mut self, hand: &HandFrame) -> Option<GestureEvent> {
        let Some((name, conf)) = self.match_instant(hand) else {
            self.candidate = None;
            self.fired = false;
            return None;
        };

        match &self.candidate {
            Some((cur_name, start_ts)) if cur_name == &name => {
                if !self.fired && hand.ts_ms - start_ts >= self.hold_ms {
                    self.fired = true;
                    return Some(GestureEvent {
                        name,
                        confidence: conf,
                        ts_ms: hand.ts_ms,
                    });
                }
                None
            }
            _ => {
                self.candidate = Some((name, hand.ts_ms));
                self.fired = false;
                None
            }
        }
    }
}

fn dist(a: Point3, b: Point3) -> f64 {
    ((a.x - b.x).powi(2) + (a.y - b.y).powi(2) + (a.z - b.z).powi(2)).sqrt()
}

fn cosine_similarity(a: &[f64; 15], b: &[f64; 15]) -> f64 {
    let mut dot = 0.0;
    let mut na = 0.0;
    let mut nb = 0.0;
    for i in 0..15 {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    let denom = (na * nb).sqrt();
    if denom < 1e-9 {
        0.0
    } else {
        (dot / denom).clamp(-1.0, 1.0)
    }
}

fn rms_diff_15(a: &[f64; 15], b: &[f64; 15]) -> f64 {
    let sq: f64 = (0..15).map(|i| (a[i] - b[i]).powi(2)).sum();
    (sq / 15.0).sqrt()
}

fn ols_slope(ys: &[f64]) -> f64 {
    ols_line(ys).1
}

fn ols_line(ys: &[f64]) -> (f64, f64) {
    let n = ys.len();
    if n < 2 {
        return (ys.first().copied().unwrap_or(0.0), 0.0);
    }
    let mean_x = (n - 1) as f64 * 0.5;
    let mean_y = ys.iter().sum::<f64>() / n as f64;
    let mut num = 0.0;
    let mut den = 0.0;
    for (i, &y) in ys.iter().enumerate() {
        let dx = i as f64 - mean_x;
        num += dx * (y - mean_y);
        den += dx * dx;
    }
    let slope = if den > 1e-9 { num / den } else { 0.0 };
    let intercept = mean_y - slope * mean_x;
    (intercept, slope)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Handedness;

    #[test]
    fn test_enslaving_index() {
        assert!((compute_enslaving_index([0.0, 80.0, 0.0, 0.0, 0.0], 1) - 0.0).abs() < 1e-6);
        let partial = compute_enslaving_index([20.0, 80.0, 20.0, 20.0, 20.0], 1);
        assert!((partial - 0.25).abs() < 1e-6);
        let clamped = compute_enslaving_index([100.0, 20.0, 100.0, 100.0, 100.0], 1);
        assert!((clamped - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_custom_gesture_scale_gate_rejects_scaled_hand() {
        let mut clf = AdaptiveGestureClassifier::new(600.0);
        let fist = [90.0; 15];
        clf.register_custom_gesture("tight_fist", &[fist, fist, fist]);
        assert!(clf.match_vector_custom(&fist).is_some());

        // Same direction vector (`cosine == 1.0`), completely different amplitude (`10°` vs `90°`).
        let relaxed = [10.0; 15];
        assert!(clf.match_vector_custom(&relaxed).is_none());

        let dummy_hand = HandFrame {
            ts_ms: 0.0,
            handedness: Handedness::Right,
            world_landmarks: [Point3::default(); 21],
        };
        assert_eq!(clf.update(&dummy_hand), None);
    }

    #[test]
    fn test_welch_tremor_long_duration_and_nyquist_guard() {
        let fps = 40.0;
        let n = 400; // 10 seconds!
        let ts: Vec<f64> = (0..n).map(|i| i as f64 * (1000.0 / fps)).collect();
        let ys: Vec<f64> = ts
            .iter()
            .map(|&t| {
                let s = t * 0.001;
                0.006 * (2.0 * PI * 6.3 * s).sin() + 0.002 * s // includes slow linear drift!
            })
            .collect();
        let res = estimate_tremor_band(&ts, &ys).expect("10s Welch PSD succeeds");
        assert!(res.window_count >= 4);
        assert!(
            (res.dominant_freq_hz - 6.3).abs() <= 0.25,
            "got {} Hz",
            res.dominant_freq_hz
        );
        assert!(!res.is_diagnostic);

        // Low 10 Hz camera rejected by Nyquist guard.
        let low_ts: Vec<f64> = (0..40).map(|i| i as f64 * 100.0).collect();
        let low_ys: Vec<f64> = low_ts.iter().map(|&t| (t * 0.01).sin()).collect();
        assert!(estimate_tremor_band(&low_ts, &low_ys).is_none());
    }
}
