//! Pure-Rust clinical signal processing, biomechanics, fine-motor tracking,
//! pre-session red-flag safety screening, and longitudinal analytics.
//!
//! Compiles to both native Rust (`src-tauri`, CLI benchmarks, fuzzers) and
//! WebAssembly (`--features wasm`, executed inside the Vision Web Worker).

pub mod analytics;
pub mod biomechanics;
pub mod calibration;
pub mod dtw;
pub mod filters;
pub mod fine_motor;
pub mod pain_safety;
pub mod protocol;
pub mod types;

#[cfg(feature = "wasm")]
pub mod wasm_api;

pub use analytics::{
    compute_dual_task_cost_pct, summarize_progression, MdcStatus, ProgressionSummary,
    SessionSnapshot,
};
pub use biomechanics::{
    compute_joint_angle_deg, compute_ldlj, compute_lsi_pct, ActiveSide, BiomechanicsEngine,
    CompensationEvent, FsmState, RepSummary,
};
pub use calibration::{evaluate_camera_readiness, CalibrationReadiness};
pub use dtw::{analyze_trajectory, resample_normalized, sakoe_chiba_dtw, TrajectoryQuality};
pub use filters::{
    butterworth_lowpass_4th_zero_phase, resample_uniform, savgol_7_deriv1, savgol_7_deriv2,
    savgol_7_smooth, BoneLengthOutlierGate, KalmanFilter1D, OneEuroFilter, OneEuroFilter3,
};
pub use fine_motor::{
    compute_enslaving_index, compute_finger_curls, estimate_tremor_band, AdaptiveGestureClassifier,
    DefaultGesture, FingerCurlAngles, GestureEvent, OppositionSummary, ThumbOppositionTracker,
    TremorSummary,
};
pub use pain_safety::{evaluate_red_flags, RedFlagDecision, RedFlagScreen};
pub use protocol::{
    CompensationRule, CompensationType, ExerciseProtocol, FsmConfig, PromKind, ProtocolCoding,
    ProtocolCues, ProtocolError, ProtocolJoint, ProtocolPack, ProtocolSafety,
};
pub use types::{
    AnatomicalPlane, CoachingCue, CuePriority, HandFrame, Handedness, Modality, Point2, Point3,
    PoseFrame, ProjectionPlane, SkeletonFrame, TelemetryFrame, VisionProviderKind,
};
