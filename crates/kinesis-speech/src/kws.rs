use crate::types::SpeechBackendKind;

/// Keyword spotting hit reported by a [`KeywordSpotter`].
#[derive(Debug, Clone, PartialEq)]
pub struct KwsHit {
    pub keyword: String,
    pub confidence: f32,
}

/// Streaming offline keyword spotter interface consuming `16_000 Hz` mono audio.
///
/// The bundled int8 Zipformer KWS model (`sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`)
/// is verified by [`crate::models::verify_speech_models`] and tokenized by
/// [`crate::grammar::generate_clinical_keywords_txt`]. A `sherpa-rs` 0.6.8 backend
/// (`SherpaOnnxKeywordSpotter` using `keywords_buf`, `SherpaOnnxDecodeKeywordStream`, and
/// `SherpaOnnxResetKeywordStream`) is deferred until `libclang` is provisioned, because
/// `sherpa-rs-sys` 0.6.8 unconditionally runs `bindgen` 0.69.5 and omits pregenerated
/// `src/bindings.rs` from its crates.io package.
pub trait KeywordSpotter: Send {
    fn feed_samples(&mut self, samples_16k: &[f32]);
    fn poll_hit(&mut self) -> Option<KwsHit>;
    fn reset(&mut self);
    fn backend_kind(&self) -> SpeechBackendKind;
}

/// No-op keyword spotter used when only native VAD / multi-modal commands are active.
#[derive(Debug, Default, Clone, Copy)]
pub struct NullSpotter;

impl KeywordSpotter for NullSpotter {
    fn feed_samples(&mut self, _samples_16k: &[f32]) {}

    fn poll_hit(&mut self) -> Option<KwsHit> {
        None
    }

    fn reset(&mut self) {}

    fn backend_kind(&self) -> SpeechBackendKind {
        SpeechBackendKind::NativeEnergyVadOnly
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn null_spotter_never_emits_hits() {
        let mut s = NullSpotter;
        assert_eq!(s.backend_kind(), SpeechBackendKind::NativeEnergyVadOnly);
        s.feed_samples(&[0.1; 512]);
        assert!(s.poll_hit().is_none());
        s.reset();
    }
}
