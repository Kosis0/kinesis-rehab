use std::f64::consts::PI;

use crate::types::Point3;

const MIN_DT_MS: f64 = 1.0;
const MAX_DT_MS: f64 = 250.0;

/// Adaptive One-Euro low-pass filter (Casiez et al., CHI 2012) with monotonic
/// timestamp guards (`dt in [1ms, 250ms]`; resets cleanly after pauses).
#[derive(Debug, Clone)]
pub struct OneEuroFilter {
    pub min_cutoff: f64,
    pub beta: f64,
    pub d_cutoff: f64,
    last_ts_ms: Option<f64>,
    prev_x: f64,
    prev_dx: f64,
}

impl OneEuroFilter {
    pub fn new(min_cutoff: f64, beta: f64, d_cutoff: f64) -> Self {
        Self {
            min_cutoff: min_cutoff.max(0.01),
            beta: beta.max(0.0),
            d_cutoff: d_cutoff.max(0.01),
            last_ts_ms: None,
            prev_x: 0.0,
            prev_dx: 0.0,
        }
    }

    /// Biomechanics default tuned for metric-meter (`worldLandmarks`) coordinates
    /// at 20–60 FPS: damps stationary jitter while preventing phase lag on moving limbs.
    pub fn biomechanics_default() -> Self {
        Self::new(2.0, 12.0, 1.5)
    }

    pub fn reset(&mut self) {
        self.last_ts_ms = None;
        self.prev_x = 0.0;
        self.prev_dx = 0.0;
    }

    pub fn filter(&mut self, value: f64, ts_ms: f64) -> f64 {
        if !value.is_finite() || !ts_ms.is_finite() {
            return self.prev_x;
        }
        let Some(prev_ts) = self.last_ts_ms else {
            self.last_ts_ms = Some(ts_ms);
            self.prev_x = value;
            self.prev_dx = 0.0;
            return value;
        };

        let dt_ms = ts_ms - prev_ts;
        if dt_ms < MIN_DT_MS {
            return self.prev_x;
        }
        if dt_ms > MAX_DT_MS {
            self.last_ts_ms = Some(ts_ms);
            self.prev_x = value;
            self.prev_dx = 0.0;
            return value;
        }

        let dt_s = dt_ms * 0.001;
        let dx = (value - self.prev_x) / dt_s;
        let a_d = smoothing_factor(dt_s, self.d_cutoff);
        let edx = a_d * dx + (1.0 - a_d) * self.prev_dx;

        let cutoff = self.min_cutoff + self.beta * edx.abs();
        let a = smoothing_factor(dt_s, cutoff);
        let filtered = a * value + (1.0 - a) * self.prev_x;

        self.last_ts_ms = Some(ts_ms);
        self.prev_x = filtered;
        self.prev_dx = edx;
        filtered
    }
}

#[inline]
fn smoothing_factor(dt_s: f64, cutoff_hz: f64) -> f64 {
    let r = 2.0 * PI * cutoff_hz * dt_s;
    r / (r + 1.0)
}

/// 3-axis synchronized [`OneEuroFilter`] for 3D landmark smoothing.
#[derive(Debug, Clone)]
pub struct OneEuroFilter3 {
    x: OneEuroFilter,
    y: OneEuroFilter,
    z: OneEuroFilter,
}

impl OneEuroFilter3 {
    pub fn new(min_cutoff: f64, beta: f64, d_cutoff: f64) -> Self {
        Self {
            x: OneEuroFilter::new(min_cutoff, beta, d_cutoff),
            y: OneEuroFilter::new(min_cutoff, beta, d_cutoff),
            z: OneEuroFilter::new(min_cutoff, beta, d_cutoff),
        }
    }

    pub fn biomechanics_default() -> Self {
        Self::new(2.0, 12.0, 1.5)
    }

    pub fn reset(&mut self) {
        self.x.reset();
        self.y.reset();
        self.z.reset();
    }

    pub fn filter(&mut self, p: Point3, ts_ms: f64) -> Point3 {
        Point3::new(
            self.x.filter(p.x, ts_ms),
            self.y.filter(p.y, ts_ms),
            self.z.filter(p.z, ts_ms),
        )
    }
}

/// 1D constant-velocity Kalman filter tracking `[position, velocity]`.
#[derive(Debug, Clone)]
pub struct KalmanFilter1D {
    q_accel: f64,
    r_meas: f64,
    x: f64,
    v: f64,
    p00: f64,
    p01: f64,
    p10: f64,
    p11: f64,
    last_ts_ms: Option<f64>,
}

impl KalmanFilter1D {
    pub fn new(q_accel: f64, r_meas: f64) -> Self {
        Self {
            q_accel: q_accel.max(1e-6),
            r_meas: r_meas.max(1e-6),
            x: 0.0,
            v: 0.0,
            p00: 1.0,
            p01: 0.0,
            p10: 0.0,
            p11: 1.0,
            last_ts_ms: None,
        }
    }

    pub fn reset(&mut self) {
        self.last_ts_ms = None;
        self.x = 0.0;
        self.v = 0.0;
        self.p00 = 1.0;
        self.p01 = 0.0;
        self.p10 = 0.0;
        self.p11 = 1.0;
    }

    /// Updates state and returns `(smoothed_position, estimated_velocity_per_sec)`.
    pub fn update(&mut self, z: f64, ts_ms: f64) -> (f64, f64) {
        if !z.is_finite() || !ts_ms.is_finite() {
            return (self.x, self.v);
        }
        let Some(prev_ts) = self.last_ts_ms else {
            self.x = z;
            self.v = 0.0;
            self.last_ts_ms = Some(ts_ms);
            return (self.x, self.v);
        };

        let dt_ms = ts_ms - prev_ts;
        if dt_ms < MIN_DT_MS {
            return (self.x, self.v);
        }
        if dt_ms > MAX_DT_MS {
            self.x = z;
            self.v = 0.0;
            self.p00 = 1.0;
            self.p01 = 0.0;
            self.p10 = 0.0;
            self.p11 = 1.0;
            self.last_ts_ms = Some(ts_ms);
            return (self.x, self.v);
        }

        let dt = dt_ms * 0.001;
        let dt2 = dt * dt;
        let dt3 = dt2 * dt;
        let dt4 = dt3 * dt;

        let x_pred = self.x + self.v * dt;
        let v_pred = self.v;
        let q00 = 0.25 * dt4 * self.q_accel;
        let q01 = 0.5 * dt3 * self.q_accel;
        let q11 = dt2 * self.q_accel;

        let p00 = self.p00 + dt * (self.p10 + self.p01) + dt2 * self.p11 + q00;
        let p01 = self.p01 + dt * self.p11 + q01;
        let p10 = self.p10 + dt * self.p11 + q01;
        let p11 = self.p11 + q11;

        let s = p00 + self.r_meas;
        let k0 = p00 / s;
        let k1 = p10 / s;
        let innov = z - x_pred;

        self.x = x_pred + k0 * innov;
        self.v = v_pred + k1 * innov;
        self.p00 = (1.0 - k0) * p00;
        self.p01 = (1.0 - k0) * p01;
        self.p10 = p10 - k1 * p00;
        self.p11 = p11 - k1 * p01;
        self.last_ts_ms = Some(ts_ms);

        (self.x, self.v)
    }
}

/// Sliding-window running-median gate that flags sudden single-frame bone length spikes
/// exceeding `max_rel_deviation` (default `0.25` = ±25%).
#[derive(Debug, Clone)]
pub struct BoneLengthOutlierGate {
    window: Vec<f64>,
    scratch: Vec<f64>,
    head: usize,
    max_window: usize,
    max_rel_deviation: f64,
    consecutive_rejects: usize,
    last_reject_m: f64,
}

impl BoneLengthOutlierGate {
    pub fn new(max_window: usize, max_rel_deviation: f64) -> Self {
        let cap = max_window.max(5);
        Self {
            window: Vec::with_capacity(cap),
            scratch: Vec::with_capacity(cap),
            head: 0,
            max_window: cap,
            max_rel_deviation: max_rel_deviation.clamp(0.05, 1.0),
            consecutive_rejects: 0,
            last_reject_m: 0.0,
        }
    }

    pub fn default_clinical() -> Self {
        Self::new(31, 0.25)
    }

    pub fn reset(&mut self) {
        self.window.clear();
        self.scratch.clear();
        self.head = 0;
        self.consecutive_rejects = 0;
        self.last_reject_m = 0.0;
    }

    /// Returns `true` if `length_m` is accepted as anatomically consistent; `false` if outlier spike.
    /// Rejects non-anatomical values even during warmup and re-seeds after 10 consecutive consistent
    /// rejections so posture/distance scale shifts never permanently lock out tracking.
    pub fn check(&mut self, length_m: f64) -> bool {
        if !length_m.is_finite() || !(0.08..=0.90).contains(&length_m) {
            return false;
        }
        if self.window.len() >= 5 {
            self.scratch.clear();
            self.scratch.extend_from_slice(&self.window);
            let mid = self.scratch.len() / 2;
            let (_, med_ref, _) = self
                .scratch
                .select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
            let med = *med_ref;
            let rel_dev = (length_m - med).abs() / med.max(1e-6);
            if rel_dev > self.max_rel_deviation {
                if self.consecutive_rejects > 0
                    && ((length_m - self.last_reject_m).abs() / self.last_reject_m.max(1e-6))
                        <= 0.10
                {
                    self.consecutive_rejects += 1;
                } else {
                    self.consecutive_rejects = 1;
                }
                self.last_reject_m = length_m;
                if self.consecutive_rejects >= 10 {
                    self.reset();
                } else {
                    return false;
                }
            }
        }
        self.consecutive_rejects = 0;
        if self.window.len() < self.max_window {
            self.window.push(length_m);
        } else {
            self.window[self.head] = length_m;
            self.head = (self.head + 1) % self.max_window;
        }
        true
    }
}

/// Linearly resamples a timestamped series (`ms`) onto a uniform grid at `target_fs_hz`.
/// Skips non-finite pairs and enforces strict monotonicity on retained timestamps.
pub fn resample_uniform(
    times_ms: &[f64],
    values: &[f64],
    target_fs_hz: f64,
) -> Option<(Vec<f64>, Vec<f64>)> {
    let n_in = times_ms.len().min(values.len());
    if n_in < 4 || !target_fs_hz.is_finite() || target_fs_hz <= 1.0 {
        return None;
    }

    let mut clean_t = Vec::with_capacity(n_in);
    let mut clean_v = Vec::with_capacity(n_in);
    for i in 0..n_in {
        let t = times_ms[i];
        let v = values[i];
        if !t.is_finite() || !v.is_finite() {
            continue;
        }
        if let Some(&prev_t) = clean_t.last() {
            if t <= prev_t {
                continue;
            }
        }
        clean_t.push(t);
        clean_v.push(v);
    }
    if clean_t.len() < 4 {
        return None;
    }

    let t0 = clean_t[0];
    let t1 = clean_t[clean_t.len() - 1];
    let span_s = (t1 - t0) * 0.001;
    if !span_s.is_finite() || span_s <= 0.05 || span_s > 600.0 {
        return None;
    }

    const MAX_RESAMPLE_SAMPLES: usize = 20_000;
    let dt_ms = 1000.0 / target_fs_hz;
    let n_out_f = ((t1 - t0) / dt_ms) + 1e-9;
    if !n_out_f.is_finite() || n_out_f < 3.0 || n_out_f > (MAX_RESAMPLE_SAMPLES - 1) as f64 {
        return None;
    }
    let n_out = n_out_f.floor() as usize + 1;
    if n_out < 4 {
        return None;
    }

    let mut out_t = Vec::with_capacity(n_out);
    let mut out_v = Vec::with_capacity(n_out);
    let mut j = 0usize;
    for i in 0..n_out {
        let ts = (t0 + i as f64 * dt_ms).min(t1);
        while j + 1 < clean_t.len() && clean_t[j + 1] < ts {
            j += 1;
        }
        let next = (j + 1).min(clean_t.len() - 1);
        let seg_dt = clean_t[next] - clean_t[j];
        let frac = if seg_dt > 1e-9 {
            ((ts - clean_t[j]) / seg_dt).clamp(0.0, 1.0)
        } else {
            0.0
        };
        out_t.push(ts);
        out_v.push(clean_v[j] + (clean_v[next] - clean_v[j]) * frac);
    }
    Some((out_t, out_v))
}

/// Zero-phase 4th-order Butterworth low-pass filter (`filtfilt` of a 2nd-order bilinear
/// biquad with reflected edge padding to suppress boundary transients; Winter 2009).
pub fn butterworth_lowpass_4th_zero_phase(values: &[f64], fs_hz: f64, cutoff_hz: f64) -> Vec<f64> {
    let n = values.len();
    if n < 6 || !fs_hz.is_finite() || fs_hz <= 2.0 {
        return values.to_vec();
    }
    let first_finite = values
        .iter()
        .copied()
        .find(|v| v.is_finite())
        .unwrap_or(0.0);
    let mut sanitized = Vec::with_capacity(n);
    let mut last_good = first_finite;
    for &v in values {
        if v.is_finite() {
            last_good = v;
            sanitized.push(v);
        } else {
            sanitized.push(last_good);
        }
    }
    let values = &sanitized;

    // Correct cutoff frequency for dual-pass (Winter 2009: c = (2^(1/n) - 1)^0.25 with n = 2 passes)
    // so the combined 4th-order zero-phase response hits -3 dB at `cutoff_hz`.
    let wc_hz = cutoff_hz.clamp(0.2, 0.42 * fs_hz) / (std::f64::consts::SQRT_2 - 1.0).powf(0.25);
    let fc = wc_hz.clamp(0.2, 0.44 * fs_hz);
    let ita = 1.0 / (PI * fc / fs_hz).tan();
    let q = std::f64::consts::FRAC_1_SQRT_2;
    let inv_a0 = 1.0 / (1.0 + ita / q + ita * ita);
    let b0 = inv_a0;
    let b1 = 2.0 * b0;
    let b2 = b0;
    let a1 = 2.0 * (1.0 - ita * ita) * inv_a0;
    let a2 = (1.0 - ita / q + ita * ita) * inv_a0;

    let pad = 12usize.min(n - 1);
    let mut padded = Vec::with_capacity(n + 2 * pad);
    let x0 = values[0];
    for i in (1..=pad).rev() {
        padded.push(2.0 * x0 - values[i]);
    }
    padded.extend_from_slice(values);
    let xn = values[n - 1];
    for i in 1..=pad {
        padded.push(2.0 * xn - values[n - 1 - i]);
    }

    let fwd = biquad_pass(&padded, b0, b1, b2, a1, a2);
    let mut rev_in = fwd;
    rev_in.reverse();
    let mut rev_out = biquad_pass(&rev_in, b0, b1, b2, a1, a2);
    rev_out.reverse();
    rev_out[pad..pad + n].to_vec()
}

fn biquad_pass(x: &[f64], b0: f64, b1: f64, b2: f64, a1: f64, a2: f64) -> Vec<f64> {
    let mut y = vec![0.0; x.len()];
    if x.is_empty() {
        return y;
    }
    // Initialize steady state to first sample value to prevent startup step.
    let mut x1 = x[0];
    let mut x2 = x[0];
    let mut y1 = x[0];
    let mut y2 = x[0];
    for (i, &xi) in x.iter().enumerate() {
        let yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        y[i] = if yi.is_finite() { yi } else { xi };
        x2 = x1;
        x1 = xi;
        y2 = y1;
        y1 = y[i];
    }
    y
}

fn reflect_index(idx: isize, n: usize) -> usize {
    let last = n as isize - 1;
    if idx < 0 {
        (-idx).min(last) as usize
    } else if idx > last {
        (2 * last - idx).max(0) as usize
    } else {
        idx as usize
    }
}

/// 7-point cubic/quadratic Savitzky-Golay smoothing kernel: `[-2, 3, 6, 7, 6, 3, -2] / 21`.
pub fn savgol_7_smooth(values: &[f64]) -> Vec<f64> {
    let n = values.len();
    if n < 7 {
        return values.to_vec();
    }
    const K: [f64; 7] = [-2.0, 3.0, 6.0, 7.0, 6.0, 3.0, -2.0];
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let mut acc = 0.0;
        for (m, &w) in K.iter().enumerate() {
            let offset = m as isize - 3;
            let val = if (i as isize + offset) < 0 {
                2.0 * values[0] - values[reflect_index(i as isize + offset, n)]
            } else if (i as isize + offset) >= n as isize {
                2.0 * values[n - 1] - values[reflect_index(i as isize + offset, n)]
            } else {
                values[(i as isize + offset) as usize]
            };
            acc += w * val;
        }
        out.push(acc / 21.0);
    }
    out
}

/// 7-point cubic Savitzky-Golay first derivative kernel: `[22, -67, -58, 0, 58, 67, -22] / (252 * dt)`.
/// Positive sign convention matches `d/dt` on increasing series.
pub fn savgol_7_deriv1(values: &[f64], dt_s: f64) -> Vec<f64> {
    let n = values.len();
    let dt = dt_s.max(1e-5);
    if n < 7 {
        if n < 2 {
            return vec![0.0; n];
        }
        let mut out = vec![0.0; n];
        out[0] = (values[1] - values[0]) / dt;
        out[n - 1] = (values[n - 1] - values[n - 2]) / dt;
        for i in 1..(n - 1) {
            out[i] = (values[i + 1] - values[i - 1]) / (2.0 * dt);
        }
        return out;
    }
    const K: [f64; 7] = [22.0, -67.0, -58.0, 0.0, 58.0, 67.0, -22.0];
    let scale = 252.0 * dt;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        if i >= 3 && i + 3 < n {
            let mut acc = 0.0;
            for (m, &w) in K.iter().enumerate() {
                acc += w * values[i + m - 3];
            }
            out.push(acc / scale);
        } else if i == 0 {
            out.push((values[1] - values[0]) / dt);
        } else if i == n - 1 {
            out.push((values[n - 1] - values[n - 2]) / dt);
        } else {
            out.push((values[i + 1] - values[i - 1]) / (2.0 * dt));
        }
    }
    out
}

/// 7-point Savitzky-Golay second derivative kernel: `[5, 0, -3, -4, -3, 0, 5] / (42 * dt^2)`.
pub fn savgol_7_deriv2(values: &[f64], dt_s: f64) -> Vec<f64> {
    let n = values.len();
    let dt = dt_s.max(1e-5);
    if n < 7 {
        if n < 3 {
            return vec![0.0; n];
        }
        let mut out = vec![0.0; n];
        let dt2 = dt * dt;
        for i in 1..(n - 1) {
            out[i] = (values[i + 1] - 2.0 * values[i] + values[i - 1]) / dt2;
        }
        out[0] = out[1];
        out[n - 1] = out[n - 2];
        return out;
    }
    const K: [f64; 7] = [5.0, 0.0, -3.0, -4.0, -3.0, 0.0, 5.0];
    let scale = 42.0 * dt * dt;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        if i >= 3 && i + 3 < n {
            let mut acc = 0.0;
            for (m, &w) in K.iter().enumerate() {
                acc += w * values[i + m - 3];
            }
            out.push(acc / scale);
        } else if i > 0 && i + 1 < n {
            out.push((values[i + 1] - 2.0 * values[i] + values[i - 1]) / (dt * dt));
        } else {
            out.push(0.0);
        }
    }
    if n >= 3 {
        out[0] = out[1];
        out[n - 1] = out[n - 2];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn test_one_euro_monotonic_guard_and_reset() {
        let mut f = OneEuroFilter::biomechanics_default();
        assert!((f.filter(10.0, 0.0) - 10.0).abs() < 1e-9);
        assert!((f.filter(999.0, 0.0) - 10.0).abs() < 1e-9);
        assert!((f.filter(999.0, -5.0) - 10.0).abs() < 1e-9);
        let y = f.filter(50.0, 33.0);
        assert!(y > 10.0 && y < 50.0);
        assert!((f.filter(80.0, 1000.0) - 80.0).abs() < 1e-9);
    }

    #[test]
    fn test_kalman_tracks_constant_velocity() {
        let mut kf = KalmanFilter1D::new(20.0, 0.5);
        let mut vel = 0.0;
        for i in 0..40 {
            let t_ms = i as f64 * 25.0;
            let x = 30.0 * (t_ms * 0.001);
            let (_, v) = kf.update(x, t_ms);
            vel = v;
        }
        assert!(
            (vel - 30.0).abs() < 3.0,
            "expected vel ~30 deg/s, got {vel}"
        );
    }

    #[test]
    fn test_bone_length_outlier_gate() {
        let mut gate = BoneLengthOutlierGate::default_clinical();
        for _ in 0..10 {
            assert!(gate.check(0.30));
        }
        assert!(!gate.check(0.55));
        assert!(!gate.check(0.15));
        assert!(gate.check(0.33));
    }

    #[test]
    fn test_butterworth_zero_phase_attenuates_high_freq() {
        let fs = 30.0;
        let n = 150; // 5 seconds
        let clean: Vec<f64> = (0..n)
            .map(|i| (2.0 * PI * 1.0 * (i as f64 / fs)).sin())
            .collect();
        let noisy: Vec<f64> = clean
            .iter()
            .enumerate()
            .map(|(i, &s)| s + 0.5 * (2.0 * PI * 10.0 * (i as f64 / fs)).sin())
            .collect();

        let filtered = butterworth_lowpass_4th_zero_phase(&noisy, fs, 4.0);
        // Check interior samples (avoiding edge region) for low residual vs clean 1 Hz wave.
        let mut err_noisy = 0.0;
        let mut err_filt = 0.0;
        for i in 30..(n - 30) {
            err_noisy += (noisy[i] - clean[i]).powi(2);
            err_filt += (filtered[i] - clean[i]).powi(2);
        }
        let rms_noisy = (err_noisy / (n - 60) as f64).sqrt();
        let rms_filt = (err_filt / (n - 60) as f64).sqrt();
        assert!(
            rms_filt < rms_noisy / 10.0,
            "expected >10x attenuation: noisy={rms_noisy:.4}, filt={rms_filt:.4}"
        );
    }

    #[test]
    fn test_savgol_7_exact_polynomial_derivatives() {
        let dt = 0.05;
        let n = 25;
        let xs: Vec<f64> = (0..n).map(|i| i as f64 * dt).collect();
        let ys: Vec<f64> = xs
            .iter()
            .map(|&x| x.powi(3) - 2.0 * x.powi(2) + 3.0 * x)
            .collect();
        let sm = savgol_7_smooth(&ys);
        let d1 = savgol_7_deriv1(&ys, dt);
        let d2 = savgol_7_deriv2(&ys, dt);

        for i in 4..(n - 4) {
            let x = xs[i];
            assert!((sm[i] - ys[i]).abs() < 1e-6);
            let exact_d1 = 3.0 * x * x - 4.0 * x + 3.0;
            let exact_d2 = 6.0 * x - 4.0;
            assert!(
                (d1[i] - exact_d1).abs() < 1e-6,
                "d1 mismatch at {i}: {} vs {}",
                d1[i],
                exact_d1
            );
            assert!(
                (d2[i] - exact_d2).abs() < 1e-6,
                "d2 mismatch at {i}: {} vs {}",
                d2[i],
                exact_d2
            );
        }
    }

    proptest! {
        #[test]
        fn prop_one_euro_finite(
            vals in prop::collection::vec(-1000.0_f64..1000.0_f64, 50),
            dts in prop::collection::vec(1.0_f64..100.0_f64, 50),
        ) {
            let mut f = OneEuroFilter::biomechanics_default();
            let mut ts = 0.0;
            for (v, dt) in vals.into_iter().zip(dts) {
                ts += dt;
                let out = f.filter(v, ts);
                prop_assert!(out.is_finite());
            }
        }
    }
}
