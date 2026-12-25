/// Half-duplex echo suppression guard (`HAZ-07`) with safety shout barge-in.
///
/// Suppresses microphone keyword spotting while local TTS is speaking and for a
/// configurable acoustic hangover window after TTS finishes, unless the incoming
/// frame RMS reaches `barge_in_rms` (allowing a patient to shout "STOP" or "PAIN").
#[derive(Debug, Clone)]
pub struct EchoSuppressor {
    speaking: bool,
    suppress_until_ms: f64,
    hangover_ms: f64,
    barge_in_rms: f32,
}

impl Default for EchoSuppressor {
    fn default() -> Self {
        Self::new(250.0, 0.35)
    }
}

impl EchoSuppressor {
    /// Creates an echo suppressor with `hangover_ms` tail and `barge_in_rms` override.
    #[must_use]
    pub fn new(hangover_ms: f64, barge_in_rms: f32) -> Self {
        let hangover_ms = if hangover_ms.is_finite() {
            hangover_ms.max(0.0)
        } else {
            250.0
        };
        let barge_in_rms = if barge_in_rms.is_finite() {
            barge_in_rms.clamp(0.05, 1.0)
        } else {
            0.35
        };
        Self {
            speaking: false,
            suppress_until_ms: f64::NEG_INFINITY,
            hangover_ms,
            barge_in_rms,
        }
    }

    /// Updates TTS playback state. On `true -> false`, arms the hangover tail.
    pub fn set_speaking(&mut self, speaking: bool, now_ms: f64) {
        if self.speaking && !speaking {
            self.suppress_until_ms = now_ms + self.hangover_ms;
        }
        self.speaking = speaking;
    }

    /// Returns `true` when TTS is currently reported as speaking.
    #[must_use]
    pub const fn is_speaking(&self) -> bool {
        self.speaking
    }

    /// Returns `true` if a frame at `now_ms` with `frame_rms` should be suppressed.
    #[must_use]
    pub fn should_suppress(&self, now_ms: f64, frame_rms: f32) -> bool {
        let in_window = self.speaking || now_ms < self.suppress_until_ms;
        if !in_window {
            return false;
        }
        let rms = if frame_rms.is_finite() {
            frame_rms
        } else {
            0.0
        };
        rms < self.barge_in_rms
    }

    /// Clears active speaking and hangover state.
    pub fn reset(&mut self) {
        self.speaking = false;
        self.suppress_until_ms = f64::NEG_INFINITY;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suppresses_during_tts_and_hangover_then_releases() {
        let mut echo = EchoSuppressor::default();
        assert!(!echo.should_suppress(1000.0, 0.1));

        echo.set_speaking(true, 1000.0);
        assert!(echo.should_suppress(1200.0, 0.1));

        // Transition true -> false starts 250 ms hangover until 1450 ms.
        echo.set_speaking(false, 1200.0);
        assert!(echo.should_suppress(1200.0, 0.1));
        assert!(echo.should_suppress(1449.9, 0.1));
        assert!(!echo.should_suppress(1450.0, 0.1));
    }

    #[test]
    fn allows_safety_shout_barge_in() {
        let mut echo = EchoSuppressor::new(250.0, 0.35);
        echo.set_speaking(true, 100.0);
        assert!(echo.should_suppress(150.0, 0.34));
        assert!(!echo.should_suppress(150.0, 0.35));
        assert!(!echo.should_suppress(150.0, 0.6));
    }

    #[test]
    fn false_to_false_does_not_arm_hangover() {
        let mut echo = EchoSuppressor::default();
        echo.set_speaking(false, 500.0);
        assert!(!echo.should_suppress(500.0, 0.01));
    }
}
