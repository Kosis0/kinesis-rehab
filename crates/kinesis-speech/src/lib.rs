//! Zero-network native offline speech pipeline for KINESIS.
//!
//! Provides streaming `16 kHz` resampling and framing, adaptive energy VAD,
//! half-duplex echo suppression (`HAZ-07`) with safety shout barge-in,
//! clinical command grammar routing and `sherpa-onnx` BPE keyword generation,
//! 4-level priority TTS cue queueing, SHA-256 model verification, and optional
//! native audio capture (`native-audio`), OS TTS (`native-tts`), and `sherpa-onnx`
//! Zipformer keyword spotting (`sherpa-kws`).

pub mod audio_input;
pub mod controller;
pub mod echo;
pub mod error;
pub mod grammar;
pub mod kws;
pub mod models;
pub mod queue;
pub mod resampler;
pub mod tts_engine;
pub mod types;
pub mod vad;

pub use audio_input::list_input_devices;
pub use controller::{NoopObserver, SpeechController, SpeechObserver};
pub use echo::EchoSuppressor;
pub use error::SpeechError;
pub use grammar::{
    generate_clinical_keywords_txt, match_clinical_phrase, normalize_phrase, CommandMatch,
    CommandRouter,
};
pub use kws::{KeywordSpotter, KwsHit, NullSpotter};
pub use models::{resolve_kws_assets, verify_speech_models, KwsModelPaths};
pub use queue::{CueAction, CueSpeechQueue};
pub use resampler::{FrameChunker, Resampler16k, TARGET_SAMPLE_RATE_HZ};
pub use tts_engine::{NoopSpeaker, TtsSpeaker};
pub use types::{
    CuePriority, SpeechBackendKind, SpeechConfig, SpeechCueRequest, SpeechDeviceInfo,
    SpeechLifecycleState, SpeechModelCheck, SpeechStatus, VoiceCommand, VoiceCommandEvent,
    VoiceCommandSource,
};
pub use vad::{EnergyVad, VadDecision, VadEngine};

#[cfg(feature = "native-audio")]
pub use audio_input::{AudioCaptureHandle, CaptureFormat};
#[cfg(feature = "native-tts")]
pub use tts_engine::OsTtsSpeaker;
