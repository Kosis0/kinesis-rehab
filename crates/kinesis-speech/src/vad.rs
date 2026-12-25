/// Output of evaluating a single `16_000 Hz` mono frame with a [`VadEngine`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VadDecision {
    pub is_speech: bool,
    pub probability: f32,
    pub rms: f32,
}

/// Voice activity detector interface for `16_000 Hz` mono audio frames.
pub trait VadEngine: Send {
    fn process_frame(&mut self, frame_16k: &[f32]) -> VadDecision;
    fn reset(&mut self);
}

/// Adaptive-noise-floor energy + zero-crossing-rate voice activity detector.
///
/// Uses onset hysteresis (`2` frames) and hangover (`8` frames ≈ 256 ms at 512-sample
/// windows) to prevent transient clicks from triggering speech and avoid clipping
/// brief pauses inside clinical phrases.
#[derive(Debug, Clone)]
pub struct EnergyVad {
    threshold: f32,
    noise_floor: f32,
    min_noise_floor: f32,
    onset_frames: u32,
    hangover_frames: u32,
    active: bool,
    onset_count: u32,
    hangover_remaining: u32,
}

impl Default for EnergyVad {
    fn default() -> Self {
        Self::new(0.5)
    }
}

impl EnergyVad {
    /// Creates an `EnergyVad` with probability activation `threshold` in `[0.05, 0.95]`.
    #[must_use]
    pub fn new(threshold: f32) -> Self {
        let threshold = if threshold.is_finite() {
            threshold.clamp(0.05, 0.95)
        } else {
            0.5
        };
        Self {
            threshold,
            noise_floor: 0.008,
            min_noise_floor: 0.004,
            onset_frames: 2,
            hangover_frames: 8,
            active: false,
            onset_count: 0,
            hangover_remaining: 0,
        }
    }

    /// Computes RMS and zero-crossing rate in `[0, 1]` for a frame.
    #[must_use]
    pub fn frame_stats(frame: &[f32]) -> (f32, f32) {
        if frame.is_empty() {
            return (0.0, 0.0);
        }
        let mut sum_sq = 0.0_f64;
        let mut crossings = 0_usize;
        let mut prev = 0.0_f32;
        for (i, &raw) in frame.iter().enumerate() {
            let s = if raw.is_finite() { raw } else { 0.0 };
            sum_sq += f64::from(s) * f64::from(s);
            if i > 0 && ((prev >= 0.0 && s < 0.0) || (prev < 0.0 && s >= 0.0)) {
                crossings += 1;
            }
            prev = s;
        }
        let rms = (sum_sq / (frame.len() as f64)).sqrt() as f32;
        let zcr = if frame.len() > 1 {
            (crossings as f32) / ((frame.len() - 1) as f32)
        } else {
            0.0
        };
        (rms, zcr)
    }
}

impl VadEngine for EnergyVad {
    fn process_frame(&mut self, frame_16k: &[f32]) -> VadDecision {
        let (rms, zcr) = Self::frame_stats(frame_16k);
        let floor = self.noise_floor.max(self.min_noise_floor);

        // Energy score relative to adaptive noise floor (SNR ratio).
        let snr = rms / floor;
        let energy_score = if rms < 0.006 {
            0.0
        } else {
            ((snr - 1.5) / 4.5).clamp(0.0, 1.0)
        };

        // Typical voiced/unvoiced speech at 16 kHz spans ZCR ~0.015..0.38.
        let zcr_score = if (0.01..=0.45).contains(&zcr) {
            1.0
        } else if zcr < 0.01 {
            (zcr / 0.01).clamp(0.25, 1.0)
        } else {
            (1.0 - (zcr - 0.45) / 0.45).clamp(0.2, 1.0)
        };

        let probability = (energy_score * (0.7 + 0.3 * zcr_score)).clamp(0.0, 1.0);
        let raw_speech = probability >= self.threshold;

        if raw_speech {
            self.onset_count = self.onset_count.saturating_add(1);
            if self.onset_count >= self.onset_frames {
                self.active = true;
                self.hangover_remaining = self.hangover_frames;
            }
        } else {
            self.onset_count = 0;
            if self.active {
                if self.hangover_remaining > 0 {
                    self.hangover_remaining -= 1;
                } else {
                    self.active = false;
                }
            }
        }

        // Adapt noise floor slowly upward during speech/loud frames, faster down during silence.
        let alpha = if self.active || raw_speech {
            0.002
        } else if rms < self.noise_floor {
            0.08
        } else {
            0.02
        };
        self.noise_floor =
            (self.noise_floor + alpha * (rms - self.noise_floor)).clamp(self.min_noise_floor, 0.25);

        VadDecision {
            is_speech: self.active,
            probability,
            rms,
        }
    }

    fn reset(&mut self) {
        self.noise_floor = 0.008;
        self.active = false;
        self.onset_count = 0;
        self.hangover_remaining = 0;
    }
}

#[cfg(test)]
mod tests {
    use std::f32::consts::PI;

    use super::*;

    fn speech_like_frame(amp: f32, freq_hz: f32) -> Vec<f32> {
        (0..512)
            .map(|i| amp * (2.0 * PI * freq_hz * (i as f32) / 16_000.0).sin())
            .collect()
    }

    #[test]
    fn silence_stays_inactive() {
        let mut vad = EnergyVad::default();
        let silence = vec![0.0_f32; 512];
        for _ in 0..20 {
            let d = vad.process_frame(&silence);
            assert!(!d.is_speech);
            assert_eq!(d.probability, 0.0);
        }
    }

    #[test]
    fn onset_hysteresis_requires_two_frames_and_hangover_holds_eight() {
        let mut vad = EnergyVad::default();
        let loud = speech_like_frame(0.2, 500.0);
        let silence = vec![0.0_f32; 512];

        // Single click should not latch active.
        assert!(!vad.process_frame(&loud).is_speech);
        assert!(!vad.process_frame(&silence).is_speech);

        // Two consecutive voiced frames activate speech.
        assert!(!vad.process_frame(&loud).is_speech);
        assert!(vad.process_frame(&loud).is_speech);

        // Hangover retains speech for 8 silent frames, drops on 9th.
        for i in 0..8 {
            assert!(
                vad.process_frame(&silence).is_speech,
                "expected hangover on silent frame {i}"
            );
        }
        assert!(!vad.process_frame(&silence).is_speech);
    }

    #[test]
    fn adapts_to_steady_background_noise() {
        let mut vad = EnergyVad::default();
        let hum = speech_like_frame(0.03, 120.0);
        for _ in 0..300 {
            let _ = vad.process_frame(&hum);
        }
        let d = vad.process_frame(&hum);
        assert!(!d.is_speech, "steady hum should settle into noise floor");
    }

    #[test]
    fn handles_non_finite_samples_without_nan() {
        let mut vad = EnergyVad::default();
        let mut frame = vec![0.0_f32; 512];
        frame[10] = f32::NAN;
        frame[20] = f32::INFINITY;
        let d = vad.process_frame(&frame);
        assert!(d.rms.is_finite());
        assert!(d.probability.is_finite());
    }
}
