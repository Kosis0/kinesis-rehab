use crate::error::SpeechError;

/// Abstract local text-to-speech output engine.
pub trait TtsSpeaker: Send {
    /// Speaks `text`, stopping any currently playing utterance when `interrupt` is `true`.
    fn speak(&mut self, text: &str, interrupt: bool) -> Result<(), SpeechError>;

    /// Stops any active speech playback immediately.
    fn stop(&mut self);

    /// Returns `true` when an underlying local OS speech synthesizer is ready.
    fn is_available(&self) -> bool;

    /// Returns `Some(bool)` when the backend can report active playback state directly,
    /// or `None` when the controller should rely on its estimated utterance duration.
    fn is_speaking(&self) -> Option<bool> {
        None
    }
}

/// Fallback speaker used when `native-tts` is disabled or no OS voice backend exists.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopSpeaker;

impl TtsSpeaker for NoopSpeaker {
    fn speak(&mut self, _text: &str, _interrupt: bool) -> Result<(), SpeechError> {
        Ok(())
    }

    fn stop(&mut self) {}

    fn is_available(&self) -> bool {
        false
    }
}

/// Native OS text-to-speech speaker backed by `tts` (WinRT on Windows, AVFoundation
/// on macOS, Speech Dispatcher on Linux when enabled).
#[cfg(feature = "native-tts")]
pub struct OsTtsSpeaker {
    inner: tts::Tts,
}

#[cfg(feature = "native-tts")]
impl OsTtsSpeaker {
    /// Attempts to initialize the default local OS TTS backend.
    ///
    /// Returns `None` gracefully in headless environments without speech services.
    #[must_use]
    pub fn try_new() -> Option<Self> {
        let mut inner = tts::Tts::default().ok()?;
        // Gently tune rate close to normal for calm clinical coaching when supported.
        let normal = inner.normal_rate();
        let min_r = inner.min_rate();
        let max_r = inner.max_rate();
        let target = (normal * 0.98).clamp(min_r, max_r);
        let _ = inner.set_rate(target);
        Some(Self { inner })
    }
}

#[cfg(feature = "native-tts")]
impl TtsSpeaker for OsTtsSpeaker {
    fn speak(&mut self, text: &str, interrupt: bool) -> Result<(), SpeechError> {
        self.inner
            .speak(text, interrupt)
            .map(|_| ())
            .map_err(|e| SpeechError::Tts(e.to_string()))
    }

    fn stop(&mut self) {
        let _ = self.inner.stop();
    }

    fn is_available(&self) -> bool {
        true
    }

    fn is_speaking(&self) -> Option<bool> {
        if self.inner.supported_features().is_speaking {
            self.inner.is_speaking().ok()
        } else {
            None
        }
    }
}

/// Constructs the best available default local TTS speaker (falling back to [`NoopSpeaker`]).
#[must_use]
pub fn default_speaker() -> Box<dyn TtsSpeaker> {
    #[cfg(feature = "native-tts")]
    {
        if let Some(os) = OsTtsSpeaker::try_new() {
            return Box::new(os);
        }
    }
    Box::new(NoopSpeaker)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noop_speaker_reports_unavailable_and_succeeds() {
        let mut s = NoopSpeaker;
        assert!(!s.is_available());
        assert_eq!(s.is_speaking(), None);
        assert!(s.speak("hello", true).is_ok());
        s.stop();
    }
}
