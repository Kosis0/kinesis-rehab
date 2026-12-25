use thiserror::Error;

/// Errors returned by the offline native speech pipeline.
#[derive(Debug, Error)]
pub enum SpeechError {
    #[error("invalid sample rate: {0} Hz (must be > 0)")]
    InvalidSampleRate(u32),

    #[error("invalid channel count: {0} (must be > 0)")]
    InvalidChannels(u16),

    #[error("invalid frame length: {0} samples (must be > 0)")]
    InvalidFrameLength(usize),

    #[error("audio input device not found: {0}")]
    AudioDeviceNotFound(String),

    #[error("native audio capture backend unavailable: {0}")]
    AudioBackendUnavailable(String),

    #[error("audio input stream error: {0}")]
    AudioStream(String),

    #[error("text-to-speech backend unavailable: {0}")]
    TtsUnavailable(String),

    #[error("text-to-speech error: {0}")]
    Tts(String),

    #[error("unknown voice command: {0}")]
    UnknownCommand(String),

    #[error("invalid cue priority: {0}")]
    InvalidPriority(String),

    #[error("speech model error: {0}")]
    Model(String),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}
