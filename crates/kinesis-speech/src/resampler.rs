use std::f64::consts::PI;

use crate::error::SpeechError;

/// Canonical audio sample rate required by Silero VAD and sherpa-onnx KWS.
pub const TARGET_SAMPLE_RATE_HZ: u32 = 16_000;

/// Streaming mono down/up-sampler targeting `16_000 Hz`.
///
/// Mixes interleaved multi-channel PCM to mono, sanitizes non-finite values to `0.0`,
/// applies a single-pole IIR anti-aliasing low-pass filter when downsampling, and
/// linearly interpolates while preserving fractional phase across calls.
#[derive(Debug, Clone)]
pub struct Resampler16k {
    input_sample_rate: u32,
    channels: usize,
    /// Input samples consumed per output sample (`input_rate / 16_000`).
    step: f64,
    /// Fractional offset of the next output sample relative to `prev_sample` (at 0.0)
    /// and the current input sample (at 1.0) once initialized.
    phase: f64,
    /// Previous filtered mono sample.
    prev_sample: f32,
    /// Whether at least one mono input sample has been consumed.
    has_prev: bool,
    /// Single-pole IIR low-pass smoothing coefficient (`1.0` disables filtering).
    lp_alpha: f32,
    /// Single-pole IIR low-pass state.
    lp_state: f32,
}

impl Resampler16k {
    /// Creates a new resampler from `(input_sample_rate, channels)` to `16_000 Hz` mono.
    /// Enforces sane audio sample-rate bounds (`8_000..=384_000 Hz`) to prevent upsampling OOM.
    pub fn new(input_sample_rate: u32, channels: u16) -> Result<Self, SpeechError> {
        if !(8_000..=384_000).contains(&input_sample_rate) {
            return Err(SpeechError::InvalidSampleRate(input_sample_rate));
        }
        if channels == 0 || channels > 32 {
            return Err(SpeechError::InvalidChannels(channels));
        }

        let step = f64::from(input_sample_rate) / f64::from(TARGET_SAMPLE_RATE_HZ);
        let lp_alpha = if input_sample_rate > TARGET_SAMPLE_RATE_HZ {
            // Place cutoff at ~0.42 * target_fs (6.72 kHz) to attenuate energy above 8 kHz Nyquist.
            let cutoff_hz = 0.42 * f64::from(TARGET_SAMPLE_RATE_HZ);
            let rc = 1.0 / (2.0 * PI * cutoff_hz);
            let dt = 1.0 / f64::from(input_sample_rate);
            (dt / (rc + dt)) as f32
        } else {
            1.0
        };

        Ok(Self {
            input_sample_rate,
            channels: usize::from(channels),
            step,
            phase: 0.0,
            prev_sample: 0.0,
            has_prev: false,
            lp_alpha,
            lp_state: 0.0,
        })
    }

    /// Configured input sample rate in Hz.
    #[must_use]
    pub const fn input_sample_rate(&self) -> u32 {
        self.input_sample_rate
    }

    /// Configured interleaved input channel count.
    #[must_use]
    pub const fn channels(&self) -> usize {
        self.channels
    }

    /// Resets filter and phase state.
    pub fn reset(&mut self) {
        self.phase = 0.0;
        self.prev_sample = 0.0;
        self.has_prev = false;
        self.lp_state = 0.0;
    }

    /// Processes interleaved `f32` frames and appends resampled `16_000 Hz` mono
    /// samples to `out`.
    ///
    /// Any trailing partial frame (fewer than `channels` samples) is ignored.
    /// Does not allocate if `out` already has sufficient spare capacity.
    pub fn process_interleaved(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if input.len() < self.channels {
            return;
        }
        let inv_channels = 1.0 / (self.channels as f32);
        let passthrough = self.input_sample_rate == TARGET_SAMPLE_RATE_HZ;

        for frame in input.chunks_exact(self.channels) {
            let mut sum = 0.0_f32;
            for &s in frame {
                sum += sanitize_sample(s);
            }
            let mono = sum * inv_channels;

            let filtered = if self.lp_alpha < 1.0 {
                self.lp_state += self.lp_alpha * (mono - self.lp_state);
                self.lp_state
            } else {
                mono
            };

            if passthrough {
                out.push(filtered);
                continue;
            }

            if !self.has_prev {
                self.prev_sample = filtered;
                self.has_prev = true;
                self.phase = 0.0;
                continue;
            }

            while self.phase < 1.0 {
                let t = self.phase as f32;
                out.push(self.prev_sample + (filtered - self.prev_sample) * t);
                self.phase += self.step;
            }
            self.phase -= 1.0;
            self.prev_sample = filtered;
        }
    }
}

#[inline]
fn sanitize_sample(s: f32) -> f32 {
    if s.is_finite() {
        s.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Fixed-size window accumulator for `16_000 Hz` mono frames (default `512` = 32 ms).
#[derive(Debug, Clone)]
pub struct FrameChunker {
    frame_len: usize,
    buf: Vec<f32>,
}

impl FrameChunker {
    /// Creates a chunker yielding windows of exactly `frame_len` samples.
    pub fn new(frame_len: usize) -> Result<Self, SpeechError> {
        if frame_len == 0 {
            return Err(SpeechError::InvalidFrameLength(frame_len));
        }
        Ok(Self {
            frame_len,
            buf: Vec::with_capacity(frame_len),
        })
    }

    /// Configured frame window length in samples.
    #[must_use]
    pub const fn frame_len(&self) -> usize {
        self.frame_len
    }

    /// Number of buffered partial-frame samples currently waiting.
    #[must_use]
    pub fn buffered_len(&self) -> usize {
        self.buf.len()
    }

    /// Clears any buffered partial frame.
    pub fn reset(&mut self) {
        self.buf.clear();
    }

    /// Pushes mono samples and invokes `on_frame` for every complete `frame_len` slice.
    pub fn push<F: FnMut(&[f32])>(&mut self, samples: &[f32], mut on_frame: F) {
        let mut offset = 0;
        while offset < samples.len() {
            if self.buf.is_empty() && samples.len() - offset >= self.frame_len {
                on_frame(&samples[offset..offset + self.frame_len]);
                offset += self.frame_len;
                continue;
            }
            let needed = self.frame_len - self.buf.len();
            let take = needed.min(samples.len() - offset);
            self.buf.extend_from_slice(&samples[offset..offset + take]);
            offset += take;
            if self.buf.len() == self.frame_len {
                on_frame(&self.buf);
                self.buf.clear();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_zero_parameters() {
        assert!(Resampler16k::new(0, 1).is_err());
        assert!(Resampler16k::new(48_000, 0).is_err());
        assert!(FrameChunker::new(0).is_err());
    }

    #[test]
    fn downsamples_48k_stereo_to_16k_mono_preserving_count_and_phase() {
        let mut r = Resampler16k::new(48_000, 2).unwrap();
        let mut input = Vec::with_capacity(48_000 * 2);
        for i in 0..48_000 {
            let v = (2.0 * PI * 440.0 * (i as f64) / 48_000.0).sin() as f32;
            input.push(v);
            input.push(v);
        }
        let mut out_whole = Vec::with_capacity(16_100);
        r.process_interleaved(&input, &mut out_whole);
        assert!(
            (out_whole.len() as i64 - 16_000).abs() <= 1,
            "got {} samples",
            out_whole.len()
        );

        // Streamed in irregular chunks must match single-shot output identically.
        let mut r_stream = Resampler16k::new(48_000, 2).unwrap();
        let mut out_stream = Vec::with_capacity(16_100);
        let chunk_frames = [17, 131, 511, 3, 256, 1024];
        let mut pos = 0;
        let mut ci = 0;
        while pos < input.len() {
            let len = (chunk_frames[ci % chunk_frames.len()] * 2).min(input.len() - pos);
            r_stream.process_interleaved(&input[pos..pos + len], &mut out_stream);
            pos += len;
            ci += 1;
        }
        assert_eq!(out_whole.len(), out_stream.len());
        for (a, b) in out_whole.iter().zip(out_stream.iter()) {
            assert!((a - b).abs() < 1e-6);
        }
    }

    #[test]
    fn sanitizes_non_finite_and_avoids_realloc_when_reserved() {
        let mut r = Resampler16k::new(16_000, 2).unwrap();
        let input = [f32::NAN, 0.5, f32::INFINITY, -0.5, f32::NEG_INFINITY, 2.0];
        let mut out = Vec::with_capacity(16);
        let ptr_before = out.as_ptr();
        r.process_interleaved(&input, &mut out);
        assert_eq!(out.as_ptr(), ptr_before);
        assert_eq!(out.len(), 3);
        assert!((out[0] - 0.25).abs() < 1e-6);
        assert!((out[1] - -0.25).abs() < 1e-6);
        assert!((out[2] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn downsamples_44100_to_16k_ratio() {
        let mut r = Resampler16k::new(44_100, 1).unwrap();
        let input = vec![0.25_f32; 44_100];
        let mut out = Vec::with_capacity(16_100);
        r.process_interleaved(&input, &mut out);
        assert!((out.len() as i64 - 16_000).abs() <= 2);
        assert!((out[out.len() - 1] - 0.25).abs() < 1e-4);
    }

    #[test]
    fn upsamples_8k_to_16k_ratio() {
        let mut r = Resampler16k::new(8_000, 1).unwrap();
        let input = vec![0.5_f32; 8_000];
        let mut out = Vec::with_capacity(16_100);
        r.process_interleaved(&input, &mut out);
        assert!((out.len() as i64 - 16_000).abs() <= 3);
    }

    #[test]
    fn anti_aliasing_attenuates_high_frequency_when_downsampling() {
        let mut r = Resampler16k::new(48_000, 1).unwrap();
        // 20 kHz tone is well above 8 kHz Nyquist of 16 kHz output.
        let high: Vec<f32> = (0..4800)
            .map(|i| (2.0 * PI * 20_000.0 * (i as f64) / 48_000.0).sin() as f32)
            .collect();
        let mut out = Vec::new();
        r.process_interleaved(&high, &mut out);
        let peak = out
            .iter()
            .skip(100)
            .map(|s| s.abs())
            .fold(0.0_f32, f32::max);
        assert!(peak < 0.75, "expected attenuation, peak={peak}");
    }

    #[test]
    fn chunker_emits_exact_windows_across_boundaries() {
        let mut chunker = FrameChunker::new(512).unwrap();
        let mut emitted = Vec::new();
        let data: Vec<f32> = (0..1300).map(|i| i as f32).collect();
        chunker.push(&data[..200], |f| emitted.push(f.to_vec()));
        assert_eq!(emitted.len(), 0);
        assert_eq!(chunker.buffered_len(), 200);

        chunker.push(&data[200..], |f| emitted.push(f.to_vec()));
        assert_eq!(emitted.len(), 2);
        assert_eq!(emitted[0].len(), 512);
        assert_eq!(emitted[0][0], 0.0);
        assert_eq!(emitted[1][0], 512.0);
        assert_eq!(chunker.buffered_len(), 1300 - 1024);

        chunker.reset();
        assert_eq!(chunker.buffered_len(), 0);
    }
}
