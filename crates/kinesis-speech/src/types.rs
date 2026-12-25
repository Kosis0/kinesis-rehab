use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Canonical clinical voice commands supported by KINESIS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceCommand {
    Stop,
    Pause,
    Pain,
    Start,
    Next,
    Repeat,
    Calibrate,
    Resume,
    Reset,
}

impl VoiceCommand {
    /// Parses a command name or common phrase case-insensitively.
    #[must_use]
    pub fn from_str_loose(input: &str) -> Option<Self> {
        crate::grammar::match_clinical_phrase(input)
    }

    /// Returns the canonical `snake_case` wire identifier.
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Stop => "stop",
            Self::Pause => "pause",
            Self::Pain => "pain",
            Self::Start => "start",
            Self::Next => "next",
            Self::Repeat => "repeat",
            Self::Calibrate => "calibrate",
            Self::Resume => "resume",
            Self::Reset => "reset",
        }
    }

    /// Returns `true` for safety-critical commands (`stop`, `pain`) that receive
    /// shorter cooldowns and lower confirmation thresholds.
    #[must_use]
    pub const fn is_safety_critical(&self) -> bool {
        matches!(self, Self::Stop | Self::Pain)
    }
}

/// Modality that originated a [`VoiceCommandEvent`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceCommandSource {
    Kws,
    Hotkey,
    Gesture,
    Simulated,
    Ui,
}

impl VoiceCommandSource {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Kws => "kws",
            Self::Hotkey => "hotkey",
            Self::Gesture => "gesture",
            Self::Simulated => "simulated",
            Self::Ui => "ui",
        }
    }
}

/// Dispatched clinical command event emitted to observers and the frontend.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceCommandEvent {
    pub command: VoiceCommand,
    pub raw_phrase: String,
    pub confidence: f32,
    pub latency_ms: f64,
    pub source: VoiceCommandSource,
    pub ts_ms: f64,
}

/// Active speech recognition backend reported in [`SpeechStatus`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeechBackendKind {
    NativeSherpaKws,
    NativeEnergyVadOnly,
    BrowserFallback,
    Unavailable,
}

impl SpeechBackendKind {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::NativeSherpaKws => "native_sherpa_kws",
            Self::NativeEnergyVadOnly => "native_energy_vad_only",
            Self::BrowserFallback => "browser_fallback",
            Self::Unavailable => "unavailable",
        }
    }
}

/// Lifecycle state of the speech controller.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeechLifecycleState {
    Idle,
    Starting,
    Listening,
    Speaking,
    Paused,
    Error,
}

impl SpeechLifecycleState {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Starting => "starting",
            Self::Listening => "listening",
            Self::Speaking => "speaking",
            Self::Paused => "paused",
            Self::Error => "error",
        }
    }
}

/// Metadata describing an available audio input device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub sample_rate_hz: u32,
    pub channels: u16,
}

/// Result of verifying a bundled speech model asset against `manifest.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechModelCheck {
    pub id: String,
    pub filename: String,
    pub present: bool,
    pub verified: bool,
    pub extracted_dir_present: bool,
    pub message: String,
}

/// Snapshot of the speech subsystem state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpeechStatus {
    pub state: SpeechLifecycleState,
    pub backend: SpeechBackendKind,
    pub listening: bool,
    pub muted: bool,
    pub speaking: bool,
    pub vad_active: bool,
    pub echo_suppressed: bool,
    pub mic_level_01: f32,
    pub input_device: Option<String>,
    pub models_verified: bool,
    pub tts_available: bool,
    pub last_command: Option<VoiceCommandEvent>,
    pub error: Option<String>,
}

/// Priority levels for spoken coaching and safety cues.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CuePriority {
    Info = 0,
    FormCorrection = 1,
    FatigueWarning = 2,
    SafetyPause = 3,
}

impl CuePriority {
    #[must_use]
    pub fn from_str_loose(input: &str) -> Option<Self> {
        let normalized = input.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match normalized.as_str() {
            "info" => Some(Self::Info),
            "form_correction" => Some(Self::FormCorrection),
            "fatigue_warning" => Some(Self::FatigueWarning),
            "safety_pause" => Some(Self::SafetyPause),
            _ => None,
        }
    }

    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::FormCorrection => "form_correction",
            Self::FatigueWarning => "fatigue_warning",
            Self::SafetyPause => "safety_pause",
        }
    }
}

/// Request to enqueue a spoken cue through the priority TTS queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechCueRequest {
    pub code: String,
    pub text: String,
    pub priority: CuePriority,
    #[serde(default)]
    pub interrupt: bool,
}

/// Configuration parameters for [`crate::SpeechController`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpeechConfig {
    pub target_sample_rate_hz: u32,
    pub frame_samples: usize,
    pub hangover_ms: f64,
    pub barge_in_rms: f32,
    pub vad_threshold: f32,
    pub normal_cooldown_ms: f64,
    pub safety_cooldown_ms: f64,
    pub normal_confidence_threshold: f32,
    pub safety_confidence_threshold: f32,
    pub models_dir: Option<PathBuf>,
    pub device_id: Option<String>,
}

impl Default for SpeechConfig {
    fn default() -> Self {
        Self {
            target_sample_rate_hz: 16_000,
            frame_samples: 512,
            hangover_ms: 250.0,
            barge_in_rms: 0.35,
            vad_threshold: 0.5,
            normal_cooldown_ms: 1500.0,
            safety_cooldown_ms: 400.0,
            normal_confidence_threshold: 0.55,
            safety_confidence_threshold: 0.45,
            models_dir: None,
            device_id: None,
        }
    }
}
