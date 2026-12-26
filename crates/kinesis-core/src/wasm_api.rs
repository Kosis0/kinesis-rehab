//! WebAssembly bindings (`--features wasm`) exposing `kinesis-core` + `kinesis-ik`
//! directly inside the dedicated Vision Web Worker with zero main-thread IPC overhead.

use kinesis_ik::{AnatomicalJointAngles, AnatomicalLimits, IkSolver, Landmark3D, SegmentLengths};
use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::biomechanics::{
    compute_joint_angle_deg, compute_ldlj, ActiveSide, BiomechanicsEngine, RepSummary,
};
use crate::calibration::evaluate_camera_readiness;
use crate::fine_motor::{
    compute_enslaving_index, compute_finger_curls, AdaptiveGestureClassifier, FingerCurlAngles,
    GestureEvent, OppositionSummary, ThumbOppositionTracker,
};
use crate::pain_safety::{evaluate_red_flags, RedFlagScreen};
use crate::protocol::ExerciseProtocol;
use crate::types::{
    HandFrame, Handedness, Point2, Point3, PoseFrame, PoseLandmarkId, ProjectionPlane,
    TelemetryFrame,
};

#[derive(Serialize)]
struct ProcessHandPayload {
    curls: [FingerCurlAngles; 5],
    enslaving_index: f64,
    tap_finger: Option<usize>,
    opposition_summary: OppositionSummary,
    gesture: Option<GestureEvent>,
}

#[derive(Serialize)]
struct ProcessPosePayload<'a> {
    telemetry: TelemetryFrame,
    completed_rep: Option<RepSummary>,
    max_bone_error_m: f64,
    clamped_joints: Vec<String>,
    joint_angles: AnatomicalJointAngles,
    solved_landmarks: &'a [Landmark3D],
}

#[derive(Serialize)]
struct ProcessPoseFastPayload {
    telemetry: TelemetryFrame,
    completed_rep: Option<RepSummary>,
    max_bone_error_m: f64,
    clamped_joints: Vec<String>,
}

fn unpack_pose_flat(
    ts_ms: f64,
    world_xyzv: &[f64],
    image_xy: &[f64],
) -> Result<PoseFrame, JsValue> {
    if world_xyzv.len() < 33 * 4 {
        return Err(JsValue::from_str(
            "world_xyzv must contain at least 132 floats (33 x 4)",
        ));
    }
    if image_xy.len() < 33 * 2 {
        return Err(JsValue::from_str(
            "image_xy must contain at least 66 floats (33 x 2)",
        ));
    }
    let mut world = [Landmark3D::default(); 33];
    let mut image = [Point2::default(); 33];
    for i in 0..33 {
        let wi = i * 4;
        world[i] = Landmark3D::new(
            world_xyzv[wi],
            world_xyzv[wi + 1],
            world_xyzv[wi + 2],
            world_xyzv[wi + 3],
        );
        let ii = i * 2;
        image[i] = Point2::new(image_xy[ii], image_xy[ii + 1]);
    }
    Ok(PoseFrame {
        ts_ms,
        world_landmarks: world,
        image_landmarks: image,
    })
}

fn to_js_json<T: Serialize + ?Sized>(val: &T) -> Result<JsValue, JsValue> {
    val.serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn evaluate_joint_angle(
    px: f64,
    py: f64,
    pz: f64,
    vx: f64,
    vy: f64,
    vz: f64,
    dx: f64,
    dy: f64,
    dz: f64,
    plane: &str,
) -> Result<f64, JsValue> {
    let proj = match plane {
        "coronal_xy" => ProjectionPlane::CoronalXy,
        "sagittal_zy" => ProjectionPlane::SagittalZy,
        "transverse_xz" => ProjectionPlane::TransverseXz,
        "full_3d" => ProjectionPlane::Full3D,
        other => {
            return Err(JsValue::from_str(&format!(
                "unknown projection plane: {other}"
            )));
        }
    };
    Ok(compute_joint_angle_deg(
        Point3::new(px, py, pz),
        Point3::new(vx, vy, vz),
        Point3::new(dx, dy, dz),
        proj,
    ))
}

#[wasm_bindgen]
pub fn compute_ldlj_wasm(times_ms: &[f64], angular_vel_deg_s: &[f64]) -> Option<f64> {
    compute_ldlj(times_ms, angular_vel_deg_s)
}

#[wasm_bindgen]
pub fn check_red_flags(screen_js: JsValue) -> Result<JsValue, JsValue> {
    let screen: RedFlagScreen = serde_wasm_bindgen::from_value(screen_js)
        .map_err(|e| JsValue::from_str(&format!("invalid RedFlagScreen: {e}")))?;
    to_js_json(&evaluate_red_flags(&screen))
}

/// Stateful WASM session combining [`IkSolver`], [`BiomechanicsEngine`],
/// [`ThumbOppositionTracker`], and [`AdaptiveGestureClassifier`] inside the Vision Web Worker.
#[wasm_bindgen]
pub struct KinesisSessionWasm {
    ik: IkSolver,
    bio: BiomechanicsEngine,
    opposition: ThumbOppositionTracker,
    gestures: AdaptiveGestureClassifier,
    cached_opposition_taps: u32,
    cached_opposition_summary: OppositionSummary,
}

fn required_readiness_indices(protocol: &ExerciseProtocol, active_side: ActiveSide) -> Vec<usize> {
    use PoseLandmarkId::*;
    let mut indices = vec![LeftShoulder.idx(), RightShoulder.idx()];
    let id_opt = |n: &str| crate::biomechanics::landmark_id_from_name(n).map(|id| id.idx());
    if let Some(joint) = &protocol.primary_joint {
        for name in [&joint.proximal, &joint.vertex, &joint.distal] {
            if let Some(idx) = id_opt(name) {
                if !indices.contains(&idx) {
                    indices.push(idx);
                }
            }
        }
    }
    match protocol.id.as_str() {
        "ortho_seated_knee_extension" | "ortho_hip_abduction" | "balance_sit_to_stand" => {
            for id in [
                LeftHip, RightHip, LeftKnee, RightKnee, LeftAnkle, RightAnkle,
            ] {
                if !indices.contains(&id.idx()) {
                    indices.push(id.idx());
                }
            }
        }
        "posture_cervical_reset" => {
            for id in [Nose, LeftEar, RightEar] {
                if !indices.contains(&id.idx()) {
                    indices.push(id.idx());
                }
            }
        }
        _ => {
            for id in [LeftHip, RightHip, LeftElbow, RightElbow] {
                if !indices.contains(&id.idx()) {
                    indices.push(id.idx());
                }
            }
        }
    }
    if active_side == ActiveSide::Right && !indices.contains(&RightElbow.idx()) {
        indices.push(RightElbow.idx());
    }
    indices
}

#[wasm_bindgen]
impl KinesisSessionWasm {
    #[wasm_bindgen(constructor)]
    pub fn new(protocol_json: &str) -> Result<KinesisSessionWasm, JsValue> {
        let protocol = ExerciseProtocol::from_json(protocol_json)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let opposition = ThumbOppositionTracker::default();
        let cached_opposition_summary = opposition.summary();
        Ok(Self {
            ik: IkSolver::new(SegmentLengths::default(), AnatomicalLimits::default()),
            bio: BiomechanicsEngine::new(protocol),
            opposition,
            gestures: AdaptiveGestureClassifier::default(),
            cached_opposition_taps: 0,
            cached_opposition_summary,
        })
    }

    pub fn set_active_side(&mut self, side: &str) -> Result<(), JsValue> {
        let active = match side {
            "left" => ActiveSide::Left,
            "right" => ActiveSide::Right,
            "bilateral" => ActiveSide::Bilateral,
            other => {
                return Err(JsValue::from_str(&format!(
                    "unknown active side: {other} (expected left, right, or bilateral)"
                )));
            }
        };
        self.bio.set_side(active);
        Ok(())
    }

    pub fn set_target_rom_override(&mut self, deg: Option<f64>) {
        self.bio.set_target_rom_override(deg);
    }

    pub fn calibrate_ik(&mut self, neutral_frames_js: JsValue) -> Result<JsValue, JsValue> {
        let frames: Vec<Vec<Landmark3D>> = serde_wasm_bindgen::from_value(neutral_frames_js)
            .map_err(|e| JsValue::from_str(&format!("invalid neutral frames: {e}")))?;
        let mut arrays = Vec::with_capacity(frames.len());
        for f in frames {
            let arr: [Landmark3D; 33] = f
                .try_into()
                .map_err(|_| JsValue::from_str("each frame must have exactly 33 landmarks"))?;
            arrays.push(arr);
        }
        let segs = self
            .ik
            .calibrate(&arrays)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        to_js_json(&segs)
    }

    pub fn evaluate_camera_readiness(
        &self,
        pose_js: JsValue,
        mean_luma: f64,
    ) -> Result<JsValue, JsValue> {
        let pose: PoseFrame = serde_wasm_bindgen::from_value(pose_js)
            .map_err(|e| JsValue::from_str(&format!("invalid PoseFrame: {e}")))?;
        let req_indices = required_readiness_indices(self.bio.protocol(), self.bio.active_side());
        let readiness = evaluate_camera_readiness(
            &pose,
            self.bio.protocol().required_plane,
            &req_indices,
            mean_luma,
        );
        to_js_json(&readiness)
    }

    pub fn process_hand(&mut self, hand_js: JsValue) -> Result<JsValue, JsValue> {
        let hand: HandFrame = serde_wasm_bindgen::from_value(hand_js)
            .map_err(|e| JsValue::from_str(&format!("invalid HandFrame: {e}")))?;
        self.process_hand_inner(&hand)
    }

    /// Zero-reflection typed-array fast-path for hand biomechanics inside the Vision Worker.
    pub fn process_hand_fast(
        &mut self,
        ts_ms: f64,
        is_left: bool,
        world_xyz: &[f64],
    ) -> Result<JsValue, JsValue> {
        if world_xyz.len() < 21 * 3 {
            return Err(JsValue::from_str(
                "world_xyz must contain at least 63 floats (21 x 3)",
            ));
        }
        let mut world = [Point3::default(); 21];
        for (i, slot) in world.iter_mut().enumerate() {
            let bi = i * 3;
            *slot = Point3::new(world_xyz[bi], world_xyz[bi + 1], world_xyz[bi + 2]);
        }
        let hand = HandFrame {
            ts_ms,
            handedness: if is_left {
                Handedness::Left
            } else {
                Handedness::Right
            },
            world_landmarks: world,
        };
        self.process_hand_inner(&hand)
    }

    fn process_hand_inner(&mut self, hand: &HandFrame) -> Result<JsValue, JsValue> {
        let curls = compute_finger_curls(hand);
        let totals = [
            curls[0].total_flexion_deg(),
            curls[1].total_flexion_deg(),
            curls[2].total_flexion_deg(),
            curls[3].total_flexion_deg(),
            curls[4].total_flexion_deg(),
        ];
        let tap_finger = self.opposition.update(hand);
        if tap_finger.is_some() || self.cached_opposition_taps == 0 {
            let summary = self.opposition.summary();
            if summary.tap_count != self.cached_opposition_taps || tap_finger.is_some() {
                self.cached_opposition_taps = summary.tap_count;
                self.cached_opposition_summary = summary;
            }
        }
        let target_digit = tap_finger.map_or(1, |idx| (idx + 1).min(4));
        let enslaving_index = compute_enslaving_index(totals, target_digit);
        let gesture = self.gestures.update(hand);
        let payload = ProcessHandPayload {
            curls,
            enslaving_index,
            tap_finger,
            opposition_summary: self.cached_opposition_summary.clone(),
            gesture,
        };
        to_js_json(&payload)
    }

    pub fn process_pose(&mut self, pose_js: JsValue, confidence: f64) -> Result<JsValue, JsValue> {
        let mut pose: PoseFrame = serde_wasm_bindgen::from_value(pose_js)
            .map_err(|e| JsValue::from_str(&format!("invalid PoseFrame: {e}")))?;
        let ik_res = self.ik.solve_with_ts(&pose.world_landmarks, pose.ts_ms);
        pose.world_landmarks = ik_res.landmarks;

        let (telemetry, completed_rep) = self.bio.update(&pose, confidence);
        let payload = ProcessPosePayload {
            telemetry,
            completed_rep,
            max_bone_error_m: ik_res.max_bone_error_m,
            clamped_joints: ik_res.clamped_joints,
            joint_angles: ik_res.joint_angles,
            solved_landmarks: &ik_res.landmarks[..],
        };
        to_js_json(&payload)
    }

    /// Zero-reflection flat `Float64Array` fast-path for live camera pose processing.
    /// Omits the 33-element `solved_landmarks` array to minimize WASM->JS and postMessage churn.
    pub fn process_pose_fast(
        &mut self,
        ts_ms: f64,
        world_xyzv: &[f64],
        image_xy: &[f64],
        confidence: f64,
    ) -> Result<JsValue, JsValue> {
        let mut pose = unpack_pose_flat(ts_ms, world_xyzv, image_xy)?;
        let safe_conf = if confidence.is_finite() {
            confidence.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let ik_res = self.ik.solve_with_ts(&pose.world_landmarks, pose.ts_ms);
        pose.world_landmarks = ik_res.landmarks;

        let (telemetry, completed_rep) = self.bio.update(&pose, safe_conf);
        let payload = ProcessPoseFastPayload {
            telemetry,
            completed_rep,
            max_bone_error_m: ik_res.max_bone_error_m,
            clamped_joints: ik_res.clamped_joints,
        };
        to_js_json(&payload)
    }

    /// Zero-reflection flat `Float64Array` fast-path for camera readiness checks.
    pub fn evaluate_camera_readiness_fast(
        &self,
        ts_ms: f64,
        world_xyzv: &[f64],
        image_xy: &[f64],
        mean_luma: f64,
    ) -> Result<JsValue, JsValue> {
        let pose = unpack_pose_flat(ts_ms, world_xyzv, image_xy)?;
        let req_indices = required_readiness_indices(self.bio.protocol(), self.bio.active_side());
        let readiness = evaluate_camera_readiness(
            &pose,
            self.bio.protocol().required_plane,
            &req_indices,
            mean_luma,
        );
        to_js_json(&readiness)
    }

    pub fn get_completed_reps(&self) -> Result<JsValue, JsValue> {
        to_js_json(self.bio.completed_reps())
    }

    pub fn reset(&mut self) {
        self.ik.reset_state();
        self.bio.reset();
        self.opposition = ThumbOppositionTracker::default();
        self.cached_opposition_taps = 0;
        self.cached_opposition_summary = self.opposition.summary();
        self.gestures = AdaptiveGestureClassifier::default();
    }
}
