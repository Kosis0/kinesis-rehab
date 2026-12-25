pub use kinesis_ik::{Landmark3D, PoseLandmarkId};
use serde::{Deserialize, Serialize};

/// 2D normalized image coordinate (`0.0..=1.0`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Point2 {
    pub x: f64,
    pub y: f64,
}

impl Point2 {
    #[inline]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
}

/// 3D metric coordinate (meters) or vector.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Point3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Point3 {
    #[inline]
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    #[inline]
    pub fn from_landmark(l: Landmark3D) -> Self {
        Self {
            x: l.x,
            y: l.y,
            z: l.z,
        }
    }
}

/// Projection plane used when computing 3D joint angles to suppress off-plane monocular noise.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectionPlane {
    CoronalXy,
    SagittalZy,
    TransverseXz,
    #[serde(rename = "full_3d")]
    Full3D,
}

/// Required anatomical camera viewing plane for a protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnatomicalPlane {
    Coronal,
    Sagittal,
    TabletopHand,
    #[serde(rename = "any_3d")]
    Any3D,
}

/// Active sensing modality controlling the mode-aware CV scheduler.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Modality {
    FullBody,
    FineMotor,
    Balance,
}

/// Vision backend producing normalized [`SkeletonFrame`] payloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VisionProviderKind {
    MediaPipeLite,
    MediaPipeFull,
    RtmposeWholeBody,
    ArKitTrueDepth,
    AndroidNnapi,
    Synthetic,
}

/// Left or right hand identifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Handedness {
    Left,
    Right,
}

/// Full-body pose frame carrying both normalized 2D image landmarks (framing check)
/// and metric 3D world landmarks (IK + kinematics).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PoseFrame {
    pub ts_ms: f64,
    #[serde(with = "kinesis_ik::serde_array_33")]
    pub world_landmarks: [Landmark3D; 33],
    #[serde(with = "kinesis_ik::serde_array_33")]
    pub image_landmarks: [Point2; 33],
}

/// 21-landmark 3D hand frame (MediaPipe / RTMPose WholeBody compatible).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandFrame {
    pub ts_ms: f64,
    pub handedness: Handedness,
    pub world_landmarks: [Point3; 21],
}

/// Unified provider-agnostic vision frame consumed by `kinesis-core`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkeletonFrame {
    pub ts_ms: f64,
    pub provider: VisionProviderKind,
    pub pose: Option<PoseFrame>,
    pub hands: Vec<HandFrame>,
    pub mean_luma: f64,
}

/// Priority level for coaching and safety cues (higher priority preempts speech queue).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CuePriority {
    Info,
    FormCorrection,
    FatigueWarning,
    SafetyPause,
}

/// Structured coaching or safety message emitted for UI/TTS/sonification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CoachingCue {
    pub ts_ms: f64,
    pub priority: CuePriority,
    pub code: String,
    pub message: String,
}

/// Per-frame telemetry emitted from the Vision Web Worker to the 10-Foot HUD.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TelemetryFrame {
    pub ts_ms: f64,
    pub primary_angle_deg: f64,
    pub secondary_angle_deg: Option<f64>,
    pub fsm_state: String,
    pub rep_count: u32,
    pub hold_progress: f64,
    pub last_rep_ldlj: Option<f64>,
    pub last_rep_lsi_pct: Option<f64>,
    pub last_rep_dtw_score: Option<f64>,
    pub fatigue_warning: bool,
    pub active_compensations: Vec<String>,
    pub confidence: f64,
    pub cues: Vec<CoachingCue>,
}
