use nalgebra::Vector3;
use serde::{Deserialize, Serialize};

/// BlazePose / MediaPipe 33-landmark skeletal topology.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(usize)]
pub enum PoseLandmarkId {
    Nose = 0,
    LeftEyeInner = 1,
    LeftEye = 2,
    LeftEyeOuter = 3,
    RightEyeInner = 4,
    RightEye = 5,
    RightEyeOuter = 6,
    LeftEar = 7,
    RightEar = 8,
    MouthLeft = 9,
    MouthRight = 10,
    LeftShoulder = 11,
    RightShoulder = 12,
    LeftElbow = 13,
    RightElbow = 14,
    LeftWrist = 15,
    RightWrist = 16,
    LeftPinky = 17,
    RightPinky = 18,
    LeftIndex = 19,
    RightIndex = 20,
    LeftThumb = 21,
    RightThumb = 22,
    LeftHip = 23,
    RightHip = 24,
    LeftKnee = 25,
    RightKnee = 26,
    LeftAnkle = 27,
    RightAnkle = 28,
    LeftHeel = 29,
    RightHeel = 30,
    LeftFootIndex = 31,
    RightFootIndex = 32,
}

impl PoseLandmarkId {
    #[inline]
    pub const fn idx(self) -> usize {
        self as usize
    }
}

/// 3D metric landmark with per-landmark visibility score (`0.0..=1.0`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Landmark3D {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub visibility: f64,
}

impl Landmark3D {
    #[inline]
    pub const fn new(x: f64, y: f64, z: f64, visibility: f64) -> Self {
        Self {
            x,
            y,
            z,
            visibility,
        }
    }

    #[inline]
    pub fn to_vec(self) -> Vector3<f64> {
        Vector3::new(self.x, self.y, self.z)
    }

    #[inline]
    pub fn from_vec(v: Vector3<f64>, visibility: f64) -> Self {
        Self {
            x: v.x,
            y: v.y,
            z: v.z,
            visibility: visibility.clamp(0.0, 1.0),
        }
    }

    #[inline]
    pub fn is_finite(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.z.is_finite()
            && self.visibility.is_finite()
    }
}

/// Orthonormal subject-local coordinate frame (right-handed MediaPipe convention):
/// - `left`: toward subject's anatomical left (`+X` when facing camera)
/// - `up`: superior along spine (`-Y` in MediaPipe Y-down coords)
/// - `forward`: anterior (`left × up`, pointing toward camera `-Z`)
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BodyFrame {
    pub origin: Vector3<f64>,
    pub left: Vector3<f64>,
    pub up: Vector3<f64>,
    pub forward: Vector3<f64>,
}

impl Default for BodyFrame {
    fn default() -> Self {
        Self {
            origin: Vector3::zeros(),
            left: Vector3::new(1.0, 0.0, 0.0),
            up: Vector3::new(0.0, -1.0, 0.0),
            forward: Vector3::new(0.0, 0.0, -1.0),
        }
    }
}

/// Anatomical joint angles computed in the subject's torso-local [`BodyFrame`] (degrees).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct AnatomicalJointAngles {
    pub left_shoulder_abduction_deg: f64,
    pub right_shoulder_abduction_deg: f64,
    pub left_shoulder_flexion_deg: f64,
    pub right_shoulder_flexion_deg: f64,
    pub left_elbow_flexion_deg: f64,
    pub right_elbow_flexion_deg: f64,
    pub left_knee_flexion_deg: f64,
    pub right_knee_flexion_deg: f64,
    pub trunk_lateral_tilt_deg: f64,
    pub trunk_forward_tilt_deg: f64,
}

/// Subject-specific rigid anthropometric segment lengths in meters.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SegmentLengths {
    pub pelvis_width: f64,
    pub spine: f64,
    pub shoulder_width: f64,
    pub left_upper_arm: f64,
    pub right_upper_arm: f64,
    pub left_forearm: f64,
    pub right_forearm: f64,
    pub left_thigh: f64,
    pub right_thigh: f64,
    pub left_shin: f64,
    pub right_shin: f64,
    pub neck: f64,
}

impl Default for SegmentLengths {
    /// Average adult anthropometric proportions (meters) as a safe fallback.
    fn default() -> Self {
        Self {
            pelvis_width: 0.24,
            spine: 0.48,
            shoulder_width: 0.38,
            left_upper_arm: 0.30,
            right_upper_arm: 0.30,
            left_forearm: 0.26,
            right_forearm: 0.26,
            left_thigh: 0.43,
            right_thigh: 0.43,
            left_shin: 0.41,
            right_shin: 0.41,
            neck: 0.20,
        }
    }
}

impl SegmentLengths {
    /// Returns `(parent_idx, child_idx, target_length_m)` for all 8 rigid limb bones.
    pub fn limb_bones(&self) -> [(usize, usize, f64); 8] {
        use PoseLandmarkId::*;
        [
            (LeftShoulder.idx(), LeftElbow.idx(), self.left_upper_arm),
            (RightShoulder.idx(), RightElbow.idx(), self.right_upper_arm),
            (LeftElbow.idx(), LeftWrist.idx(), self.left_forearm),
            (RightElbow.idx(), RightWrist.idx(), self.right_forearm),
            (LeftHip.idx(), LeftKnee.idx(), self.left_thigh),
            (RightHip.idx(), RightKnee.idx(), self.right_thigh),
            (LeftKnee.idx(), LeftAnkle.idx(), self.left_shin),
            (RightKnee.idx(), RightAnkle.idx(), self.right_shin),
        ]
    }
}

/// Physiological joint range-of-motion limits (degrees of flexion).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AnatomicalLimits {
    pub elbow_flexion_min_deg: f64,
    pub elbow_flexion_max_deg: f64,
    pub knee_flexion_min_deg: f64,
    pub knee_flexion_max_deg: f64,
    pub shoulder_elevation_max_deg: f64,
    pub trunk_lateral_tilt_max_deg: f64,
}

impl Default for AnatomicalLimits {
    fn default() -> Self {
        Self {
            elbow_flexion_min_deg: 0.0,
            elbow_flexion_max_deg: 155.0,
            knee_flexion_min_deg: 0.0,
            knee_flexion_max_deg: 150.0,
            shoulder_elevation_max_deg: 180.0,
            trunk_lateral_tilt_max_deg: 60.0,
        }
    }
}
