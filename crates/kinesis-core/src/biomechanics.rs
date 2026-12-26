use std::collections::{HashMap, VecDeque};

use nalgebra::Vector3;
use serde::{Deserialize, Serialize};

use crate::dtw::{analyze_trajectory, TrajectoryQuality};
use crate::filters::{
    butterworth_lowpass_4th_zero_phase, resample_uniform, savgol_7_deriv1, savgol_7_deriv2,
    savgol_7_smooth, BoneLengthOutlierGate, OneEuroFilter3,
};
use crate::protocol::{AngleMode, CompensationType, ExerciseProtocol};
use crate::types::{
    AnatomicalPlane, CoachingCue, CuePriority, Landmark3D, Point3, PoseFrame, PoseLandmarkId,
    ProjectionPlane, TelemetryFrame,
};

const COMP_RELEASE_GRACE_MS: f64 = 150.0;
const MAX_REP_DURATION_MS: f64 = 30_000.0;
const MAX_REP_SAMPLES: usize = 2_000;
const PRE_ENTRY_MAX_SAMPLES: usize = 45;
const MAX_COMPLETED_REPS: usize = 500;

/// Active limb side tracked by [`BiomechanicsEngine`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActiveSide {
    #[default]
    Left,
    Right,
    Bilateral,
}

/// Rep-counting finite state machine phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FsmState {
    Idle,
    Ascending,
    Holding,
    Descending,
}

impl FsmState {
    pub fn as_str(self) -> &'static str {
        match self {
            FsmState::Idle => "idle",
            FsmState::Ascending => "ascending",
            FsmState::Holding => "holding",
            FsmState::Descending => "descending",
        }
    }
}

/// Debounced compensatory movement event recorded during a session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompensationEvent {
    pub kind: CompensationType,
    pub value: f64,
    pub threshold: f64,
    pub ts_ms: f64,
    pub cue: String,
}

/// Summary metrics emitted when a single repetition finishes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RepSummary {
    pub rep_index: u32,
    pub peak_rom_deg: f64,
    pub target_rom_used_deg: f64,
    pub hold_ms: f64,
    pub hold_met: bool,
    pub hold_sd_deg: f64,
    pub ldlj_smoothness: Option<f64>,
    pub ldlj_concentric: Option<f64>,
    pub ldlj_eccentric: Option<f64>,
    pub lsi_pct: Option<f64>,
    pub trajectory_quality: TrajectoryQuality,
    pub compensations: Vec<CompensationType>,
    pub duration_ms: f64,
    pub mean_confidence: f64,
}

#[derive(Debug, Clone, Copy)]
struct ResolvedJoint {
    prox: PoseLandmarkId,
    vert: PoseLandmarkId,
    dist: PoseLandmarkId,
    plane: ProjectionPlane,
    angle_mode: AngleMode,
}

#[derive(Debug, Clone, Copy)]
struct CompTimer {
    start_ts: f64,
    last_over_ts: f64,
}

/// Computes the interior joint angle (`0.0..=180.0` degrees) at `vertex` between
/// vectors `(proximal - vertex)` and `(distal - vertex)`, projected onto `plane`.
pub fn compute_joint_angle_deg(
    proximal: Point3,
    vertex: Point3,
    distal: Point3,
    plane: ProjectionPlane,
) -> f64 {
    if ![
        proximal.x, proximal.y, proximal.z, vertex.x, vertex.y, vertex.z, distal.x, distal.y,
        distal.z,
    ]
    .iter()
    .all(|v| v.is_finite())
    {
        return 0.0;
    }

    let project = |p: Point3| -> Vector3<f64> {
        match plane {
            ProjectionPlane::CoronalXy => Vector3::new(p.x, p.y, 0.0),
            ProjectionPlane::SagittalZy => Vector3::new(0.0, p.y, p.z),
            ProjectionPlane::TransverseXz => Vector3::new(p.x, 0.0, p.z),
            ProjectionPlane::Full3D => Vector3::new(p.x, p.y, p.z),
        }
    };

    let v1 = project(proximal) - project(vertex);
    let v2 = project(distal) - project(vertex);
    let n1 = v1.norm();
    let n2 = v2.norm();
    if n1 < 1e-6 || n2 < 1e-6 {
        return 0.0;
    }
    let cos_theta = (v1.dot(&v2) / (n1 * n2)).clamp(-1.0, 1.0);
    cos_theta.acos().to_degrees()
}

/// Projects the `(proximal - vertex)` and `(distal - vertex)` vectors onto the subject's
/// torso-local anatomical plane to remove residual `cos(yaw)` foreshortening up to `±25°`.
/// Falls back cleanly to world-plane projection when torso width is degenerate (`< 0.05 m`).
fn compute_joint_angle_in_body_frame(
    lm: &[Landmark3D; 33],
    prox: PoseLandmarkId,
    vert: PoseLandmarkId,
    dist: PoseLandmarkId,
    plane: ProjectionPlane,
) -> f64 {
    let p = Point3::from_landmark(lm[prox.idx()]);
    let v = Point3::from_landmark(lm[vert.idx()]);
    let d = Point3::from_landmark(lm[dist.idx()]);

    if matches!(
        plane,
        ProjectionPlane::Full3D | ProjectionPlane::TransverseXz
    ) {
        return compute_joint_angle_deg(p, v, d, plane);
    }

    use PoseLandmarkId::*;
    let ls = Vector3::new(
        lm[LeftShoulder.idx()].x,
        lm[LeftShoulder.idx()].y,
        lm[LeftShoulder.idx()].z,
    );
    let rs = Vector3::new(
        lm[RightShoulder.idx()].x,
        lm[RightShoulder.idx()].y,
        lm[RightShoulder.idx()].z,
    );
    let lh = Vector3::new(
        lm[LeftHip.idx()].x,
        lm[LeftHip.idx()].y,
        lm[LeftHip.idx()].z,
    );
    let rh = Vector3::new(
        lm[RightHip.idx()].x,
        lm[RightHip.idx()].y,
        lm[RightHip.idx()].z,
    );

    let hip_vec = lh - rh;
    let spine_vec = 0.5 * (ls + rs) - 0.5 * (lh + rh);
    if hip_vec.norm() < 0.05 || spine_vec.norm() < 0.05 {
        return compute_joint_angle_deg(p, v, d, plane);
    }

    let up = spine_vec.normalize();
    let left_raw = hip_vec - up * hip_vec.dot(&up);
    if left_raw.norm() < 0.05 {
        return compute_joint_angle_deg(p, v, d, plane);
    }
    let left = left_raw.normalize();
    let fwd = left.cross(&up);
    if fwd.norm() < 0.05 {
        return compute_joint_angle_deg(p, v, d, plane);
    }
    let forward = fwd.normalize();

    let v1_3d = Vector3::new(p.x - v.x, p.y - v.y, p.z - v.z);
    let v2_3d = Vector3::new(d.x - v.x, d.y - v.y, d.z - v.z);

    let (u, w) = match plane {
        ProjectionPlane::CoronalXy => (left, up),
        ProjectionPlane::SagittalZy => (forward, up),
        _ => return compute_joint_angle_deg(p, v, d, plane),
    };

    let p1 = Vector3::new(v1_3d.dot(&u), v1_3d.dot(&w), 0.0);
    let p2 = Vector3::new(v2_3d.dot(&u), v2_3d.dot(&w), 0.0);
    let n1 = p1.norm();
    let n2 = p2.norm();
    if n1 < 1e-6 || n2 < 1e-6 {
        return 0.0;
    }
    (p1.dot(&p2) / (n1 * n2))
        .clamp(-1.0, 1.0)
        .acos()
        .to_degrees()
}

/// Computes Log Dimensionless Jerk (LDLJ) from angular velocity (`deg/s`) and timestamps (`ms`).
///
/// Resamples uniformly to `20..=60 Hz` and differentiates using 7-point Savitzky-Golay
/// smoothing/2nd-derivative kernels for FPS invariance and low noise amplification.
///
/// Exact clinical sign invariant (Balasubramanian et al., 2015):
/// **Less negative (closer to 0, e.g. `-5.5`) = SMOOTHER; more negative (e.g. `-11.5`) = JERKIER.**
pub fn compute_ldlj(times_ms: &[f64], angular_vel_deg_s: &[f64]) -> Option<f64> {
    let n_in = times_ms.len().min(angular_vel_deg_s.len());
    if n_in < 5 {
        return None;
    }
    let dur_s = (times_ms[n_in - 1] - times_ms[0]) * 0.001;
    if !dur_s.is_finite() || dur_s <= 0.1 {
        return None;
    }

    let raw_fs = (n_in - 1) as f64 / dur_s;
    if raw_fs < 15.0 {
        return None;
    }
    let target_fs = raw_fs.clamp(15.0, 60.0);
    let (u_t, u_v_raw) =
        resample_uniform(&times_ms[..n_in], &angular_vel_deg_s[..n_in], target_fs)?;
    let n = u_v_raw.len();
    if n < 5 {
        return None;
    }
    let dt_s = 1.0 / target_fs;
    let dur = (u_t[n - 1] - u_t[0]) * 0.001;
    if !dur.is_finite() || dur <= 0.1 {
        return None;
    }

    let u_v = if n >= 7 {
        savgol_7_smooth(&u_v_raw)
    } else {
        u_v_raw
    };
    let v_peak = u_v
        .iter()
        .filter(|x| x.is_finite())
        .map(|x| x.abs())
        .fold(0.0_f64, f64::max);
    if v_peak < 1.0 {
        return None;
    }

    let jerk = savgol_7_deriv2(&u_v, dt_s);
    integrate_ldlj(&u_v, &jerk, dt_s)
}

fn integrate_ldlj(vel: &[f64], jerk: &[f64], dt_s: f64) -> Option<f64> {
    let n = vel.len().min(jerk.len());
    if n < 5 || !dt_s.is_finite() || dt_s <= 1e-5 {
        return None;
    }
    let dur = (n - 1) as f64 * dt_s;
    if !dur.is_finite() || dur <= 0.1 {
        return None;
    }
    let v_peak = vel[..n]
        .iter()
        .filter(|x| x.is_finite())
        .map(|x| x.abs())
        .fold(0.0_f64, f64::max);
    if v_peak < 1.0 {
        return None;
    }
    let mut integral = 0.0;
    for i in 1..n {
        let j0 = if jerk[i - 1].is_finite() {
            jerk[i - 1]
        } else {
            0.0
        };
        let j1 = if jerk[i].is_finite() { jerk[i] } else { 0.0 };
        integral += 0.5 * (j1.powi(2) + j0.powi(2)) * dt_s;
    }
    let dlj = (dur.powi(3) / v_peak.powi(2)) * integral;
    if !dlj.is_finite() {
        return None;
    }
    Some(-(dlj.max(1e-12)).ln())
}

/// Computes Limb Symmetry Index (`(affected / unaffected) * 100%`).
pub fn compute_lsi_pct(affected: f64, unaffected: f64) -> Option<f64> {
    if !affected.is_finite() || !unaffected.is_finite() || unaffected <= 1e-6 {
        return None;
    }
    Some(((affected / unaffected) * 100.0).clamp(0.0, 200.0))
}

pub(crate) fn landmark_id_from_name(name: &str) -> Option<PoseLandmarkId> {
    use PoseLandmarkId::*;
    match name {
        "nose" => Some(Nose),
        "left_ear" => Some(LeftEar),
        "right_ear" => Some(RightEar),
        "left_shoulder" => Some(LeftShoulder),
        "right_shoulder" => Some(RightShoulder),
        "left_elbow" => Some(LeftElbow),
        "right_elbow" => Some(RightElbow),
        "left_wrist" => Some(LeftWrist),
        "right_wrist" => Some(RightWrist),
        "left_hip" => Some(LeftHip),
        "right_hip" => Some(RightHip),
        "left_knee" => Some(LeftKnee),
        "right_knee" => Some(RightKnee),
        "left_ankle" => Some(LeftAnkle),
        "right_ankle" => Some(RightAnkle),
        _ => None,
    }
}

fn mirror_landmark_id(id: PoseLandmarkId) -> PoseLandmarkId {
    use PoseLandmarkId::*;
    match id {
        LeftEar => RightEar,
        RightEar => LeftEar,
        LeftShoulder => RightShoulder,
        RightShoulder => LeftShoulder,
        LeftElbow => RightElbow,
        RightElbow => LeftElbow,
        LeftWrist => RightWrist,
        RightWrist => LeftWrist,
        LeftHip => RightHip,
        RightHip => LeftHip,
        LeftKnee => RightKnee,
        RightKnee => LeftKnee,
        LeftAnkle => RightAnkle,
        RightAnkle => LeftAnkle,
        other => other,
    }
}

struct MeasuredAngles {
    driver: f64,
    primary_single: f64,
    secondary: Option<f64>,
    vis_ok: bool,
    bone_ok: bool,
}

/// Stateful per-protocol biomechanics engine with pre-resolved joints, torso-local
/// angle projection, lean-invariant scapular hike, bone-length outlier gating,
/// compensation debounce hysteresis, stalled-rep safety cap, isolated concentric/
/// eccentric LDLJ-V, bilateral/mirrored side support, and adaptive target override.
#[derive(Debug, Clone)]
pub struct BiomechanicsEngine {
    protocol: ExerciseProtocol,
    resolved_joint: Option<ResolvedJoint>,
    active_side: ActiveSide,
    target_rom_override: Option<f64>,
    joint_filters: [OneEuroFilter3; 33],
    prox_bone_gate: BoneLengthOutlierGate,
    dist_bone_gate: BoneLengthOutlierGate,
    state: FsmState,
    awaiting_neutral: bool,
    rep_count: u32,
    session_start_ts: Option<f64>,
    session_limit_warned: bool,
    rep_start_ts: f64,
    last_ts_ms: Option<f64>,
    hold_start_ts: Option<f64>,
    hold_end_ts: Option<f64>,
    hold_angles: Vec<f64>,
    pre_entry_buf: VecDeque<(f64, f64, f64, f64)>,
    rep_times_ms: Vec<f64>,
    rep_angles_deg: Vec<f64>,
    rep_trunk_vels: Vec<f64>,
    rep_conf_sum: f64,
    rep_conf_count: usize,
    rep_peak_deg: f64,
    rep_peak_primary_single_deg: f64,
    rep_peak_secondary_deg: f64,
    prev_trunk_samples: VecDeque<(f64, f64)>,
    comp_timers: HashMap<usize, CompTimer>,
    comp_fired_in_rep: Vec<CompensationType>,
    completed_reps: Vec<RepSummary>,
    last_hold_progress: f64,
    last_telemetry: Option<TelemetryFrame>,
    fatigue_warning: bool,
    best_rep_rom_deg: f64,
    baseline_rep_ldlj: Option<f64>,
}

impl BiomechanicsEngine {
    pub fn new(protocol: ExerciseProtocol) -> Self {
        let resolved_joint = protocol.primary_joint.as_ref().and_then(|j| {
            Some(ResolvedJoint {
                prox: landmark_id_from_name(&j.proximal)?,
                vert: landmark_id_from_name(&j.vertex)?,
                dist: landmark_id_from_name(&j.distal)?,
                plane: j.projection,
                angle_mode: j.angle_mode,
            })
        });
        Self {
            protocol,
            resolved_joint,
            active_side: ActiveSide::Left,
            target_rom_override: None,
            joint_filters: std::array::from_fn(|_| OneEuroFilter3::biomechanics_default()),
            prox_bone_gate: BoneLengthOutlierGate::default_clinical(),
            dist_bone_gate: BoneLengthOutlierGate::default_clinical(),
            state: FsmState::Idle,
            awaiting_neutral: false,
            rep_count: 0,
            session_start_ts: None,
            session_limit_warned: false,
            rep_start_ts: 0.0,
            last_ts_ms: None,
            hold_start_ts: None,
            hold_end_ts: None,
            hold_angles: Vec::new(),
            pre_entry_buf: VecDeque::with_capacity(PRE_ENTRY_MAX_SAMPLES),
            rep_times_ms: Vec::new(),
            rep_angles_deg: Vec::new(),
            rep_trunk_vels: Vec::new(),
            rep_conf_sum: 0.0,
            rep_conf_count: 0,
            rep_peak_deg: 0.0,
            rep_peak_primary_single_deg: 0.0,
            rep_peak_secondary_deg: 0.0,
            prev_trunk_samples: VecDeque::with_capacity(6),
            comp_timers: HashMap::new(),
            comp_fired_in_rep: Vec::new(),
            completed_reps: Vec::new(),
            last_hold_progress: 0.0,
            last_telemetry: None,
            fatigue_warning: false,
            best_rep_rom_deg: 0.0,
            baseline_rep_ldlj: None,
        }
    }

    pub fn with_side(mut self, side: ActiveSide) -> Self {
        self.set_side(side);
        self
    }

    pub fn set_side(&mut self, side: ActiveSide) {
        self.active_side = side;
        self.prox_bone_gate.reset();
        self.dist_bone_gate.reset();
    }

    pub fn active_side(&self) -> ActiveSide {
        self.active_side
    }

    /// Overrides the protocol's target peak angle (e.g., Silbernagel / frozen-shoulder dose).
    pub fn set_target_rom_override(&mut self, deg: Option<f64>) {
        self.target_rom_override = deg.filter(|v| v.is_finite() && *v > 0.0);
    }

    pub fn effective_target_deg(&self) -> f64 {
        self.target_rom_override
            .unwrap_or(self.protocol.fsm.target_deg)
            .max(self.protocol.fsm.rest_max_deg + 5.0)
            .min(180.0)
    }

    fn effective_entry_exit_deg(&self) -> (f64, f64, f64) {
        let target = self.effective_target_deg();
        let base_target = self.protocol.fsm.target_deg;
        if target < base_target && base_target > self.protocol.fsm.rest_max_deg + 1.0 {
            let scale = ((target - self.protocol.fsm.rest_max_deg)
                / (base_target - self.protocol.fsm.rest_max_deg))
                .clamp(0.15, 1.0);
            let entry = self.protocol.fsm.rest_max_deg
                + (self.protocol.fsm.entry_deg - self.protocol.fsm.rest_max_deg) * scale;
            let exit = self.protocol.fsm.rest_max_deg
                + (self.protocol.fsm.exit_deg - self.protocol.fsm.rest_max_deg) * scale;
            (
                entry.min(target - 2.0),
                exit.min(entry - 1.0).max(0.0),
                target,
            )
        } else {
            (
                self.protocol.fsm.entry_deg,
                self.protocol.fsm.exit_deg,
                target,
            )
        }
    }

    pub fn protocol(&self) -> &ExerciseProtocol {
        &self.protocol
    }

    pub fn state(&self) -> FsmState {
        self.state
    }

    pub fn rep_count(&self) -> u32 {
        self.rep_count
    }

    pub fn completed_reps(&self) -> &[RepSummary] {
        &self.completed_reps
    }

    pub fn fatigue_warning(&self) -> bool {
        self.fatigue_warning
    }

    pub fn reset(&mut self) {
        for f in &mut self.joint_filters {
            f.reset();
        }
        self.prox_bone_gate.reset();
        self.dist_bone_gate.reset();
        self.state = FsmState::Idle;
        self.awaiting_neutral = false;
        self.rep_count = 0;
        self.session_start_ts = None;
        self.session_limit_warned = false;
        self.last_ts_ms = None;
        self.hold_start_ts = None;
        self.hold_end_ts = None;
        self.pre_entry_buf.clear();
        self.clear_rep_buffers();
        self.prev_trunk_samples.clear();
        self.comp_timers.clear();
        self.comp_fired_in_rep.clear();
        self.completed_reps.clear();
        self.last_hold_progress = 0.0;
        self.last_telemetry = None;
        self.fatigue_warning = false;
        self.best_rep_rom_deg = 0.0;
        self.baseline_rep_ldlj = None;
    }

    fn clear_rep_buffers(&mut self) {
        self.hold_start_ts = None;
        self.hold_end_ts = None;
        self.hold_angles.clear();
        self.rep_times_ms.clear();
        self.rep_angles_deg.clear();
        self.rep_trunk_vels.clear();
        self.rep_conf_sum = 0.0;
        self.rep_conf_count = 0;
        self.rep_peak_deg = 0.0;
        self.rep_peak_primary_single_deg = 0.0;
        self.rep_peak_secondary_deg = 0.0;
        self.comp_fired_in_rep.clear();
    }

    /// Processes a single pose frame, returning live telemetry plus an optional
    /// [`RepSummary`] when a repetition finishes.
    pub fn update(
        &mut self,
        pose: &PoseFrame,
        confidence: f64,
    ) -> (TelemetryFrame, Option<RepSummary>) {
        let ts = pose.ts_ms;
        // Guard non-monotonic timestamps cleanly.
        if let Some(prev_ts) = self.last_ts_ms {
            if !ts.is_finite() || ts < prev_ts {
                if let Some(cached) = &self.last_telemetry {
                    return (cached.clone(), None);
                }
            }
        }
        if ts.is_finite() {
            if self.session_start_ts.is_none() {
                self.session_start_ts = Some(ts);
            }
            self.last_ts_ms = Some(ts);
        }

        let mut smoothed = [Landmark3D::default(); 33];
        for i in 0..33 {
            let lm = pose.world_landmarks[i];
            let p = self.joint_filters[i].filter(Point3::from_landmark(lm), ts);
            smoothed[i] = Landmark3D::new(p.x, p.y, p.z, lm.visibility);
        }

        let measured = self.measure_primary_and_secondary(&smoothed);
        let primary_angle_deg = measured.driver;
        let secondary_angle_deg = measured.secondary;
        let tracked_vis_ok = measured.vis_ok;
        let bone_ok = measured.bone_ok;
        let eff_confidence = if !confidence.is_finite() {
            0.0
        } else if bone_ok {
            confidence.clamp(0.0, 1.0)
        } else {
            (confidence * 0.6).clamp(0.0, 1.0)
        };

        // Torso tilts & smoothed angular velocity in torso-local BodyFrame for momentum checks.
        let (trunk_lat_deg, trunk_fwd_deg) = compute_trunk_tilts_body_frame(&smoothed);
        let active_trunk_deg = match self.protocol.required_plane {
            AnatomicalPlane::Sagittal => trunk_fwd_deg,
            _ => trunk_lat_deg,
        };
        let trunk_vel_deg_s = if let Some(&(prev_t, prev_a)) = self.prev_trunk_samples.front() {
            let dt_s = (ts - prev_t) * 0.001;
            if (0.02..=0.50).contains(&dt_s) {
                (active_trunk_deg - prev_a) / dt_s
            } else {
                0.0
            }
        } else {
            0.0
        };
        if ts.is_finite() {
            self.prev_trunk_samples.push_back((ts, active_trunk_deg));
            while self.prev_trunk_samples.len() > 5 {
                self.prev_trunk_samples.pop_front();
            }
        }

        // Debounced compensation detection with 150 ms release hysteresis.
        let mut active_compensations = Vec::new();
        let mut cues = Vec::new();
        if let Some(start) = self.session_start_ts {
            let max_ms = self.protocol.safety.max_session_min * 60_000.0;
            if !self.session_limit_warned && max_ms > 0.0 && ts - start > max_ms {
                self.session_limit_warned = true;
                cues.push(CoachingCue {
                    ts_ms: ts,
                    priority: CuePriority::SafetyPause,
                    code: "max_session_time".into(),
                    message: "You reached the recommended session duration — great time to pause and rest.".into(),
                });
            }
        }
        let shoulder_hike_ratio = compute_shoulder_hike_ratio(&smoothed);
        let knee_valgus_deg = compute_knee_valgus_deg(&smoothed, self.active_side);
        let cervical_deg = compute_cervical_protraction_deg(&smoothed, self.active_side);

        for (idx, rule) in self.protocol.compensations.iter().enumerate() {
            let value = match rule.kind {
                CompensationType::TorsoLateralLean => trunk_lat_deg,
                CompensationType::TorsoForwardLean => trunk_fwd_deg,
                CompensationType::ShoulderHike => shoulder_hike_ratio,
                CompensationType::KneeValgus => knee_valgus_deg,
                CompensationType::CervicalProtraction => cervical_deg,
            };
            if value > rule.max_value {
                let timer = self.comp_timers.entry(idx).or_insert(CompTimer {
                    start_ts: ts,
                    last_over_ts: ts,
                });
                timer.last_over_ts = ts;
                if ts - timer.start_ts >= rule.debounce_ms {
                    let name = format!("{:?}", rule.kind);
                    active_compensations.push(name.clone());
                    if !self.comp_fired_in_rep.contains(&rule.kind) {
                        self.comp_fired_in_rep.push(rule.kind);
                        cues.push(CoachingCue {
                            ts_ms: ts,
                            priority: CuePriority::FormCorrection,
                            code: format!("comp_{}", name.to_lowercase()),
                            message: rule.cue.clone(),
                        });
                    }
                }
            } else if let Some(timer) = self.comp_timers.get(&idx) {
                if ts - timer.last_over_ts > COMP_RELEASE_GRACE_MS {
                    self.comp_timers.remove(&idx);
                }
            }
        }

        // Stalled-rep safety timeout (`30 s`) & sample buffer cap (`2000` samples).
        if self.state != FsmState::Idle
            && ((ts - self.rep_start_ts) > MAX_REP_DURATION_MS
                || self.rep_times_ms.len() >= MAX_REP_SAMPLES)
        {
            self.state = FsmState::Idle;
            self.awaiting_neutral = true;
            self.last_hold_progress = 0.0;
            self.clear_rep_buffers();
        }

        let mut completed: Option<RepSummary> = None;
        let (entry_deg, exit_deg, eff_target) = self.effective_entry_exit_deg();
        let hold_ms_req = self.protocol.fsm.hold_ms;
        let min_rep_ms = self.protocol.fsm.min_rep_ms;

        if tracked_vis_ok && bone_ok && primary_angle_deg.is_finite() {
            match self.state {
                FsmState::Idle => {
                    self.last_hold_progress = 0.0;
                    if self.awaiting_neutral {
                        if primary_angle_deg <= exit_deg {
                            self.awaiting_neutral = false;
                        }
                    } else if primary_angle_deg >= entry_deg {
                        self.state = FsmState::Ascending;
                        self.rep_start_ts = ts;
                        self.clear_rep_buffers();
                        // Prepend recent pre-entry onset samples from local angle minimum
                        // so LDLJ and DTW capture the full acceleration bell curve.
                        if !self.pre_entry_buf.is_empty() {
                            let mut min_idx = 0usize;
                            let mut min_a = f64::INFINITY;
                            for (idx, &(_, a, _, _)) in self.pre_entry_buf.iter().enumerate() {
                                if a <= min_a {
                                    min_a = a;
                                    min_idx = idx;
                                }
                            }
                            let pre: Vec<(f64, f64, f64, f64)> =
                                self.pre_entry_buf.drain(min_idx..).collect();
                            self.pre_entry_buf.clear();
                            for (pt, pa, pv, pc) in pre {
                                if ts - pt <= 1500.0 && pt < ts {
                                    self.push_rep_sample(pt, pa, pv, pc);
                                }
                            }
                        }
                        self.rep_peak_deg = primary_angle_deg;
                        self.rep_peak_primary_single_deg = measured.primary_single;
                        self.rep_peak_secondary_deg = secondary_angle_deg.unwrap_or(0.0);
                        self.push_rep_sample(
                            ts,
                            primary_angle_deg,
                            trunk_vel_deg_s,
                            eff_confidence,
                        );
                    } else {
                        self.pre_entry_buf.push_back((
                            ts,
                            primary_angle_deg,
                            trunk_vel_deg_s,
                            eff_confidence,
                        ));
                        while self.pre_entry_buf.len() > PRE_ENTRY_MAX_SAMPLES {
                            self.pre_entry_buf.pop_front();
                        }
                    }
                }
                FsmState::Ascending => {
                    self.push_rep_sample(ts, primary_angle_deg, trunk_vel_deg_s, eff_confidence);
                    self.rep_peak_deg = self.rep_peak_deg.max(primary_angle_deg);
                    self.rep_peak_primary_single_deg = self
                        .rep_peak_primary_single_deg
                        .max(measured.primary_single);
                    if let Some(sec) = secondary_angle_deg {
                        self.rep_peak_secondary_deg = self.rep_peak_secondary_deg.max(sec);
                    }
                    if primary_angle_deg >= eff_target * 0.90 {
                        self.state = FsmState::Holding;
                        self.hold_start_ts = Some(ts);
                        self.hold_angles.push(primary_angle_deg);
                        self.last_hold_progress = if hold_ms_req <= 0.0 { 1.0 } else { 0.0 };
                    } else if primary_angle_deg < exit_deg {
                        self.state = FsmState::Idle;
                        self.last_hold_progress = 0.0;
                    }
                }
                FsmState::Holding => {
                    self.push_rep_sample(ts, primary_angle_deg, trunk_vel_deg_s, eff_confidence);
                    self.rep_peak_deg = self.rep_peak_deg.max(primary_angle_deg);
                    self.rep_peak_primary_single_deg = self
                        .rep_peak_primary_single_deg
                        .max(measured.primary_single);
                    if let Some(sec) = secondary_angle_deg {
                        self.rep_peak_secondary_deg = self.rep_peak_secondary_deg.max(sec);
                    }
                    self.hold_angles.push(primary_angle_deg);
                    let elapsed = ts - self.hold_start_ts.unwrap_or(ts);
                    self.last_hold_progress = if hold_ms_req <= 0.0 {
                        1.0
                    } else {
                        (elapsed / hold_ms_req).clamp(0.0, 1.0)
                    };
                    if primary_angle_deg < eff_target * 0.80 {
                        self.hold_end_ts = Some(ts);
                        self.state = FsmState::Descending;
                    }
                }
                FsmState::Descending => {
                    self.push_rep_sample(ts, primary_angle_deg, trunk_vel_deg_s, eff_confidence);
                    if let Some(sec) = secondary_angle_deg {
                        self.rep_peak_secondary_deg = self.rep_peak_secondary_deg.max(sec);
                    }
                    if primary_angle_deg <= exit_deg {
                        let dur_ms = ts - self.rep_start_ts;
                        if dur_ms >= min_rep_ms {
                            let rep = self.finalize_rep(ts, dur_ms, eff_target, hold_ms_req);
                            if self.check_within_set_fatigue(&rep) {
                                self.fatigue_warning = true;
                                cues.push(CoachingCue {
                                    ts_ms: ts,
                                    priority: CuePriority::FatigueWarning,
                                    code: "within_set_fatigue".into(),
                                    message: "Form or smoothness is dipping—great moment to rest and end this set early.".into(),
                                });
                            }
                            if self.completed_reps.len() >= MAX_COMPLETED_REPS {
                                self.completed_reps.remove(0);
                            }
                            self.completed_reps.push(rep.clone());
                            completed = Some(rep);
                        }
                        self.state = FsmState::Idle;
                        self.last_hold_progress = 0.0;
                    }
                }
            }
        }

        let last = self.completed_reps.last();
        let telemetry = TelemetryFrame {
            ts_ms: ts,
            primary_angle_deg,
            secondary_angle_deg,
            fsm_state: self.state.as_str().to_string(),
            rep_count: self.rep_count,
            hold_progress: self.last_hold_progress,
            last_rep_ldlj: last.and_then(|r| r.ldlj_smoothness),
            last_rep_lsi_pct: last.and_then(|r| r.lsi_pct),
            last_rep_dtw_score: last.map(|r| r.trajectory_quality.quality_score_0_100),
            fatigue_warning: self.fatigue_warning,
            active_compensations,
            confidence: eff_confidence,
            cues,
        };
        self.last_telemetry = Some(telemetry.clone());

        (telemetry, completed)
    }

    fn push_rep_sample(&mut self, ts: f64, angle_deg: f64, trunk_vel: f64, conf: f64) {
        self.rep_times_ms.push(ts);
        self.rep_angles_deg.push(angle_deg);
        self.rep_trunk_vels.push(trunk_vel);
        self.rep_conf_sum += conf.clamp(0.0, 1.0);
        self.rep_conf_count += 1;
    }

    fn measure_primary_and_secondary(&mut self, lm: &[Landmark3D; 33]) -> MeasuredAngles {
        let Some(joint) = self.resolved_joint else {
            return MeasuredAngles {
                driver: 0.0,
                primary_single: 0.0,
                secondary: None,
                vis_ok: false,
                bone_ok: true,
            };
        };

        let (p_id, v_id, d_id, mp_id, mv_id, md_id) = match self.active_side {
            ActiveSide::Right => (
                mirror_landmark_id(joint.prox),
                mirror_landmark_id(joint.vert),
                mirror_landmark_id(joint.dist),
                joint.prox,
                joint.vert,
                joint.dist,
            ),
            ActiveSide::Left | ActiveSide::Bilateral => (
                joint.prox,
                joint.vert,
                joint.dist,
                mirror_landmark_id(joint.prox),
                mirror_landmark_id(joint.vert),
                mirror_landmark_id(joint.dist),
            ),
        };

        let lp = lm[p_id.idx()];
        let lv = lm[v_id.idx()];
        let ld = lm[d_id.idx()];
        let is_hip_to_shoulder = matches!(
            (p_id, v_id),
            (PoseLandmarkId::LeftHip, PoseLandmarkId::LeftShoulder)
                | (PoseLandmarkId::RightHip, PoseLandmarkId::RightShoulder)
        );
        let primary_seated_fallback = is_hip_to_shoulder
            && lp.visibility < 0.45
            && lv.visibility >= 0.45
            && ld.visibility >= 0.45;
        let vis_ok = if primary_seated_fallback {
            true
        } else {
            lp.visibility >= 0.50 && lv.visibility >= 0.50 && ld.visibility >= 0.50
        };

        let len_dist = (ld.to_vec() - lv.to_vec()).norm();
        let bone_ok = if primary_seated_fallback {
            self.dist_bone_gate.check(len_dist)
        } else if vis_ok {
            let len_prox = (lv.to_vec() - lp.to_vec()).norm();
            self.prox_bone_gate.check(len_prox) && self.dist_bone_gate.check(len_dist)
        } else {
            true
        };

        let use_body_frame = matches!(
            self.protocol.required_plane,
            AnatomicalPlane::Coronal | AnatomicalPlane::Sagittal
        );
        let angle_mode = joint.angle_mode;
        let measure_with_seated =
            |a: PoseLandmarkId, b: PoseLandmarkId, c: PoseLandmarkId, seated: bool| {
                match angle_mode {
                    AngleMode::Craniovertebral => {
                        let p = Point3::from_landmark(lm[a.idx()]); // shoulder
                        let v = Point3::from_landmark(lm[b.idx()]); // ear
                        let horiz = (v.x - p.x).hypot(v.z - p.z).max(1e-6);
                        let vert = (p.y - v.y).max(0.0); // MediaPipe Y-down: ear above shoulder -> p.y > v.y
                        vert.atan2(horiz).to_degrees().clamp(0.0, 90.0)
                    }
                    AngleMode::Interior | AngleMode::DeviationFromStraight => {
                        let base = if seated {
                            let vb = lm[b.idx()];
                            let virtual_hip = Point3::new(vb.x, vb.y + 0.48, vb.z);
                            compute_joint_angle_deg(
                                virtual_hip,
                                Point3::from_landmark(vb),
                                Point3::from_landmark(lm[c.idx()]),
                                joint.plane,
                            )
                        } else if use_body_frame {
                            compute_joint_angle_in_body_frame(lm, a, b, c, joint.plane)
                        } else {
                            compute_joint_angle_deg(
                                Point3::from_landmark(lm[a.idx()]),
                                Point3::from_landmark(lm[b.idx()]),
                                Point3::from_landmark(lm[c.idx()]),
                                joint.plane,
                            )
                        };
                        if angle_mode == AngleMode::DeviationFromStraight {
                            (180.0 - base).clamp(0.0, 180.0)
                        } else {
                            base
                        }
                    }
                }
            };

        let primary_single = measure_with_seated(p_id, v_id, d_id, primary_seated_fallback);
        let secondary = if self.protocol.bilateral || self.active_side == ActiveSide::Bilateral {
            let lmp = lm[mp_id.idx()];
            let lmv = lm[mv_id.idx()];
            let lmd = lm[md_id.idx()];
            let sec_is_hip_to_shoulder = matches!(
                (mp_id, mv_id),
                (PoseLandmarkId::LeftHip, PoseLandmarkId::LeftShoulder)
                    | (PoseLandmarkId::RightHip, PoseLandmarkId::RightShoulder)
            );
            let sec_seated_fallback = sec_is_hip_to_shoulder
                && lmp.visibility < 0.45
                && lmv.visibility >= 0.45
                && lmd.visibility >= 0.45;
            if sec_seated_fallback
                || (lmp.visibility >= 0.50 && lmv.visibility >= 0.50 && lmd.visibility >= 0.50)
            {
                Some(measure_with_seated(
                    mp_id,
                    mv_id,
                    md_id,
                    sec_seated_fallback,
                ))
            } else {
                None
            }
        } else {
            None
        };

        let driver = match (self.active_side, secondary) {
            (ActiveSide::Bilateral, Some(sec)) => 0.5 * (primary_single + sec),
            _ => primary_single,
        };

        MeasuredAngles {
            driver,
            primary_single,
            secondary,
            vis_ok,
            bone_ok,
        }
    }

    fn finalize_rep(
        &mut self,
        ts_ms: f64,
        dur_ms: f64,
        eff_target_deg: f64,
        hold_ms_req: f64,
    ) -> RepSummary {
        self.rep_count += 1;

        let hold_ms = self.hold_start_ts.map_or(0.0, |start| {
            let end_ts = self.hold_end_ts.unwrap_or(ts_ms);
            (end_ts - start).max(0.0)
        });
        let hold_met = hold_ms_req <= 0.0 || hold_ms >= hold_ms_req * 0.85;
        let hold_sd_deg = std_dev(&self.hold_angles);

        // Compute isolated concentric & eccentric LDLJ-V using 4th-order zero-phase Butterworth
        // + 7-pt Savitzky-Golay derivative (excludes static isometric hold from T³!).
        let (ldlj_concentric, ldlj_eccentric) =
            compute_phase_ldlj(&self.rep_times_ms, &self.rep_angles_deg, eff_target_deg);
        let ldlj_smoothness = match (ldlj_concentric, ldlj_eccentric) {
            (Some(c), Some(e)) => Some(0.5 * (c + e)),
            (Some(c), None) => Some(c),
            (None, Some(e)) => Some(e),
            (None, None) => None,
        };

        // Only emit intra-rep LSI when BOTH limbs are actively moving (never against a
        // resting ~12° contralateral arm, which produced bogus 200% unilateral LSI).
        let lsi_pct = if self.active_side == ActiveSide::Bilateral
            && self.rep_peak_secondary_deg >= self.protocol.fsm.entry_deg
        {
            let lo = self
                .rep_peak_primary_single_deg
                .min(self.rep_peak_secondary_deg);
            let hi = self
                .rep_peak_primary_single_deg
                .max(self.rep_peak_secondary_deg);
            compute_lsi_pct(lo, hi)
        } else {
            None
        };

        let trajectory_quality = analyze_trajectory(
            &self.rep_times_ms,
            &self.rep_angles_deg,
            &self.protocol.reference_trajectory,
            self.protocol.fsm.target_eccentric_s,
            &self.rep_trunk_vels,
        );

        let mean_confidence = if self.rep_conf_count > 0 {
            self.rep_conf_sum / self.rep_conf_count as f64
        } else {
            0.0
        };

        RepSummary {
            rep_index: self.rep_count,
            peak_rom_deg: self.rep_peak_deg,
            target_rom_used_deg: eff_target_deg,
            hold_ms,
            hold_met,
            hold_sd_deg,
            ldlj_smoothness,
            ldlj_concentric,
            ldlj_eccentric,
            lsi_pct,
            trajectory_quality,
            compensations: self.comp_fired_in_rep.clone(),
            duration_ms: dur_ms,
            mean_confidence,
        }
    }

    fn check_within_set_fatigue(&mut self, rep: &RepSummary) -> bool {
        if rep.peak_rom_deg > self.best_rep_rom_deg {
            self.best_rep_rom_deg = rep.peak_rom_deg;
        }
        if self.baseline_rep_ldlj.is_none() {
            self.baseline_rep_ldlj = rep.ldlj_smoothness;
        }

        if let Some(prev) = self.completed_reps.last() {
            if self.best_rep_rom_deg > 10.0
                && rep.peak_rom_deg < self.best_rep_rom_deg * 0.85
                && prev.peak_rom_deg < self.best_rep_rom_deg * 0.85
            {
                return true;
            }
            if let (Some(base), Some(cur), Some(pr)) = (
                self.baseline_rep_ldlj,
                rep.ldlj_smoothness,
                prev.ldlj_smoothness,
            ) {
                if cur < base - 2.5 && pr < base - 2.5 {
                    return true;
                }
            }
        }
        false
    }
}

/// Segments a rep into concentric (ascent) and eccentric (descent) moving phases using
/// Balasubramanian (2015) outermost 5% peak-speed thresholds after a single-pass uniform
/// resample, 4th-order zero-phase Butterworth filter (6 Hz), and 7-point Savitzky-Golay
/// velocity and jerk differentiation over the full rep. Returns `(ldlj_concentric, ldlj_eccentric)`.
fn compute_phase_ldlj(
    times_ms: &[f64],
    angles_deg: &[f64],
    _eff_target_deg: f64,
) -> (Option<f64>, Option<f64>) {
    let n = times_ms.len().min(angles_deg.len());
    if n < 10 {
        return (None, None);
    }
    let dur_s = (times_ms[n - 1] - times_ms[0]) * 0.001;
    if dur_s <= 0.3 {
        return (None, None);
    }
    let fs = ((n - 1) as f64 / dur_s).clamp(20.0, 60.0);
    let dt_s = 1.0 / fs;
    let Some((_, u_ang_raw)) = resample_uniform(&times_ms[..n], &angles_deg[..n], fs) else {
        return (None, None);
    };
    let u_ang = butterworth_lowpass_4th_zero_phase(&u_ang_raw, fs, 6.0);
    let u_vel = savgol_7_deriv1(&u_ang, dt_s);
    let u_jerk = savgol_7_deriv2(&u_vel, dt_s);

    let mut min_a = f64::INFINITY;
    let mut max_a = f64::NEG_INFINITY;
    let mut peak_idx = 0usize;
    for (i, &a) in u_ang.iter().enumerate() {
        min_a = min_a.min(a);
        if a > max_a {
            max_a = a;
            peak_idx = i;
        }
    }
    let rom = max_a - min_a;
    if rom < 5.0 {
        return (None, None);
    }

    let v_conc_peak = u_vel[..=peak_idx].iter().copied().fold(0.0_f64, f64::max);
    let l_conc = if v_conc_peak >= 5.0 {
        let thr = (0.05 * v_conc_peak).max(3.0);
        let c_start = (0..=peak_idx).find(|&i| u_vel[i] >= thr);
        let c_end = (0..=peak_idx).rfind(|&i| u_vel[i] >= thr);
        match (c_start, c_end) {
            (Some(s), Some(e)) if e >= s + 4 => integrate_ldlj(&u_vel[s..=e], &u_jerk[s..=e], dt_s),
            _ => None,
        }
    } else {
        None
    };

    let v_ecc_peak = u_vel[peak_idx..]
        .iter()
        .map(|&v| -v)
        .fold(0.0_f64, f64::max);
    let l_ecc = if v_ecc_peak >= 5.0 {
        let thr = (0.05 * v_ecc_peak).max(3.0);
        let e_start = (peak_idx..u_vel.len()).find(|&i| -u_vel[i] >= thr);
        let e_end = (peak_idx..u_vel.len()).rfind(|&i| -u_vel[i] >= thr);
        match (e_start, e_end) {
            (Some(s), Some(e)) if e >= s + 4 => integrate_ldlj(&u_vel[s..=e], &u_jerk[s..=e], dt_s),
            _ => None,
        }
    } else {
        None
    };

    (l_conc, l_ecc)
}

fn std_dev(vals: &[f64]) -> f64 {
    if vals.len() < 2 {
        return 0.0;
    }
    let mean = vals.iter().sum::<f64>() / vals.len() as f64;
    let var = vals.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (vals.len() - 1) as f64;
    var.max(0.0).sqrt()
}

/// Computes `(lateral_tilt_deg, forward_tilt_deg)` in the subject's torso-local horizontal
/// basis so sideways sagittal users report true forward lean (not 0° forward / 45° lateral).
fn compute_trunk_tilts_body_frame(lm: &[Landmark3D; 33]) -> (f64, f64) {
    use PoseLandmarkId::*;
    let pelvis_vis = lm[LeftHip.idx()]
        .visibility
        .min(lm[RightHip.idx()].visibility);
    let shoulder_vis = lm[LeftShoulder.idx()]
        .visibility
        .min(lm[RightShoulder.idx()].visibility);
    if pelvis_vis < 0.45 && shoulder_vis >= 0.45 {
        return (0.0, 0.0);
    }
    let ls = lm[LeftShoulder.idx()].to_vec();
    let rs = lm[RightShoulder.idx()].to_vec();
    let lh = lm[LeftHip.idx()].to_vec();
    let rh = lm[RightHip.idx()].to_vec();
    let spine = 0.5 * (ls + rs) - 0.5 * (lh + rh);
    if spine.norm() < 0.05 {
        return (0.0, 0.0);
    }
    let world_up = Vector3::new(0.0, -1.0, 0.0);
    let up_comp = spine.dot(&world_up).max(1e-6);
    let hip_h = Vector3::new(lh.x - rh.x, 0.0, lh.z - rh.z);
    let sh_h = Vector3::new(ls.x - rs.x, 0.0, ls.z - rs.z);
    let left_raw = if hip_h.norm() >= 0.05 { hip_h } else { sh_h };
    if left_raw.norm() < 0.05 {
        return (
            compute_trunk_tilt_deg(lm, ProjectionPlane::CoronalXy),
            compute_trunk_tilt_deg(lm, ProjectionPlane::SagittalZy),
        );
    }
    let left = left_raw.normalize();
    let forward = left.cross(&world_up);
    let fwd_dir = if forward.norm() >= 1e-6 {
        forward.normalize()
    } else {
        Vector3::new(0.0, 0.0, -1.0)
    };
    let lat_deg = spine.dot(&left).abs().atan2(up_comp).to_degrees();
    let fwd_deg = spine.dot(&fwd_dir).abs().atan2(up_comp).to_degrees();
    (lat_deg, fwd_deg)
}

fn compute_trunk_tilt_deg(lm: &[Landmark3D; 33], plane: ProjectionPlane) -> f64 {
    use PoseLandmarkId::*;
    let pelvis_vis = lm[LeftHip.idx()]
        .visibility
        .min(lm[RightHip.idx()].visibility);
    let shoulder_vis = lm[LeftShoulder.idx()]
        .visibility
        .min(lm[RightShoulder.idx()].visibility);
    if pelvis_vis < 0.45 && shoulder_vis >= 0.45 {
        return 0.0;
    }
    let mid_hip = Point3::new(
        0.5 * (lm[LeftHip.idx()].x + lm[RightHip.idx()].x),
        0.5 * (lm[LeftHip.idx()].y + lm[RightHip.idx()].y),
        0.5 * (lm[LeftHip.idx()].z + lm[RightHip.idx()].z),
    );
    let mid_sh = Point3::new(
        0.5 * (lm[LeftShoulder.idx()].x + lm[RightShoulder.idx()].x),
        0.5 * (lm[LeftShoulder.idx()].y + lm[RightShoulder.idx()].y),
        0.5 * (lm[LeftShoulder.idx()].z + lm[RightShoulder.idx()].z),
    );
    let vertical_up = Point3::new(mid_hip.x, mid_hip.y - 1.0, mid_hip.z);
    compute_joint_angle_deg(mid_sh, mid_hip, vertical_up, plane)
}

/// Lean-invariant scapular hike ratio: measures shoulder height asymmetry projected
/// onto the subject's `spine_up` axis so a pure lateral trunk lean produces `~0.0`.
fn compute_shoulder_hike_ratio(lm: &[Landmark3D; 33]) -> f64 {
    use PoseLandmarkId::*;
    let ls = lm[LeftShoulder.idx()].to_vec();
    let rs = lm[RightShoulder.idx()].to_vec();
    let pelvis_vis = lm[LeftHip.idx()]
        .visibility
        .min(lm[RightHip.idx()].visibility);
    let shoulder_vis = lm[LeftShoulder.idx()]
        .visibility
        .min(lm[RightShoulder.idx()].visibility);
    let spine_vec = if pelvis_vis < 0.45 && shoulder_vis >= 0.45 {
        Vector3::new(0.0, -0.48, 0.0)
    } else {
        let lh = lm[LeftHip.idx()].to_vec();
        let rh = lm[RightHip.idx()].to_vec();
        0.5 * (ls + rs) - 0.5 * (lh + rh)
    };
    let torso_h = spine_vec.norm().max(0.1);
    let spine_up = spine_vec / torso_h;
    (ls - rs).dot(&spine_up).abs() / torso_h
}

fn compute_knee_valgus_deg(lm: &[Landmark3D; 33], side: ActiveSide) -> f64 {
    use PoseLandmarkId::*;
    let (h, k, a) = match side {
        ActiveSide::Right => (RightHip, RightKnee, RightAnkle),
        _ => (LeftHip, LeftKnee, LeftAnkle),
    };
    let lh = lm[LeftHip.idx()].to_vec();
    let rh = lm[RightHip.idx()].to_vec();
    let hip_h = Vector3::new(lh.x - rh.x, 0.0, lh.z - rh.z);
    if hip_h.norm() < 0.05 {
        return 0.0;
    }
    let left = hip_h.normalize();
    let world_up = Vector3::new(0.0, -1.0, 0.0);
    // Project hip->knee->ankle onto the subject's frontal (left, up) plane so sagittal
    // knee flexion in side-on Sit-to-Stand never triggers false frontal knee valgus.
    let p = lm[h.idx()].to_vec();
    let v = lm[k.idx()].to_vec();
    let d = lm[a.idx()].to_vec();
    let v1 = p - v;
    let v2 = d - v;
    let p1 = nalgebra::Vector2::new(v1.dot(&left), v1.dot(&world_up));
    let p2 = nalgebra::Vector2::new(v2.dot(&left), v2.dot(&world_up));
    let n1 = p1.norm();
    let n2 = p2.norm();
    if n1 < 1e-6 || n2 < 1e-6 {
        return 0.0;
    }
    let ang = (p1.dot(&p2) / (n1 * n2))
        .clamp(-1.0, 1.0)
        .acos()
        .to_degrees();
    (180.0 - ang).max(0.0)
}

fn compute_cervical_protraction_deg(lm: &[Landmark3D; 33], side: ActiveSide) -> f64 {
    use PoseLandmarkId::*;
    let (sh_id, ear_id) = match side {
        ActiveSide::Right => (RightShoulder, RightEar),
        _ => (LeftShoulder, LeftEar),
    };
    let sh = lm[sh_id.idx()].to_vec();
    let ear = lm[ear_id.idx()].to_vec();
    let delta = ear - sh;
    let horiz = delta.x.hypot(delta.z);
    let vert = (-delta.y).max(1e-6);
    horiz.atan2(vert).to_degrees()
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn min_jerk(t: f64) -> f64 {
        let u = t.clamp(0.0, 1.0);
        10.0 * u.powi(3) - 15.0 * u.powi(4) + 6.0 * u.powi(5)
    }

    fn make_frame(ts_ms: f64, left_deg: f64, right_deg: f64) -> PoseFrame {
        use PoseLandmarkId::*;
        let mut w = [Landmark3D::new(0.0, 0.0, 0.0, 0.96); 33];
        w[Nose.idx()] = Landmark3D::new(0.0, -0.68, 0.0, 0.99);
        w[LeftHip.idx()] = Landmark3D::new(0.12, 0.0, 0.0, 0.99);
        w[RightHip.idx()] = Landmark3D::new(-0.12, 0.0, 0.0, 0.99);
        w[LeftShoulder.idx()] = Landmark3D::new(0.19, -0.48, 0.0, 0.99);
        w[RightShoulder.idx()] = Landmark3D::new(-0.19, -0.48, 0.0, 0.99);
        let lr = left_deg.to_radians();
        let rr = right_deg.to_radians();
        w[LeftElbow.idx()] =
            Landmark3D::new(0.19 + 0.30 * lr.sin(), -0.48 + 0.30 * lr.cos(), 0.0, 0.99);
        w[LeftWrist.idx()] =
            Landmark3D::new(0.19 + 0.56 * lr.sin(), -0.48 + 0.56 * lr.cos(), 0.0, 0.99);
        w[RightElbow.idx()] =
            Landmark3D::new(-0.19 - 0.30 * rr.sin(), -0.48 + 0.30 * rr.cos(), 0.0, 0.99);
        w[RightWrist.idx()] =
            Landmark3D::new(-0.19 - 0.56 * rr.sin(), -0.48 + 0.56 * rr.cos(), 0.0, 0.99);
        PoseFrame {
            ts_ms,
            world_landmarks: w,
            image_landmarks: [crate::types::Point2::new(0.5, 0.5); 33],
        }
    }

    #[test]
    fn test_joint_angle_right_straight_and_zero() {
        let p = Point3::new(0.0, 1.0, 0.0);
        let v = Point3::new(0.0, 0.0, 0.0);
        let d90 = Point3::new(1.0, 0.0, 0.0);
        assert!(
            (compute_joint_angle_deg(p, v, d90, ProjectionPlane::CoronalXy) - 90.0).abs() < 1e-6
        );
        let d180 = Point3::new(0.0, -1.0, 0.0);
        assert!(
            (compute_joint_angle_deg(p, v, d180, ProjectionPlane::Full3D) - 180.0).abs() < 1e-6
        );
        assert!((compute_joint_angle_deg(p, v, p, ProjectionPlane::Full3D) - 0.0).abs() < 1e-6);
    }

    #[test]
    fn test_ldlj_smoother_is_less_negative_than_jerky() {
        let n = 60;
        let times: Vec<f64> = (0..n).map(|i| i as f64 * 33.3).collect();
        let dur_s = times[n - 1] * 0.001;
        let smooth_v: Vec<f64> = times
            .iter()
            .map(|&t_ms| {
                let u = (t_ms * 0.001) / dur_s;
                90.0 * 30.0 * u.powi(2) * (1.0 - u).powi(2) / 1.875
            })
            .collect();
        let jerky_v: Vec<f64> = smooth_v
            .iter()
            .enumerate()
            .map(|(i, &v)| v + 22.0 * (i as f64 * 1.1).sin() + 14.0 * (i as f64 * 2.3).cos())
            .collect();

        let l_smooth = compute_ldlj(&times, &smooth_v).unwrap();
        let l_jerky = compute_ldlj(&times, &jerky_v).unwrap();
        assert!(l_smooth < 0.0 && l_jerky < 0.0);
        assert!(
            l_smooth > l_jerky,
            "expected smooth LDLJ ({l_smooth}) > jerky LDLJ ({l_jerky})"
        );
    }

    #[test]
    fn test_lean_invariant_shoulder_hike() {
        use PoseLandmarkId::*;
        let mut lm = [Landmark3D::new(0.0, 0.0, 0.0, 0.99); 33];
        let lean = 20.0_f64.to_radians();
        let spine_up = Vector3::new(-lean.sin(), -lean.cos(), 0.0);
        let sh_perp = Vector3::new(lean.cos(), -lean.sin(), 0.0);
        let sh_mid = spine_up * 0.48;
        lm[LeftHip.idx()] = Landmark3D::new(0.12, 0.0, 0.0, 0.99);
        lm[RightHip.idx()] = Landmark3D::new(-0.12, 0.0, 0.0, 0.99);
        lm[LeftShoulder.idx()] = Landmark3D::from_vec(sh_mid + sh_perp * 0.19, 0.99);
        lm[RightShoulder.idx()] = Landmark3D::from_vec(sh_mid - sh_perp * 0.19, 0.99);
        assert!(compute_shoulder_hike_ratio(&lm) < 1e-6);

        // True left shoulder hike along spine_up -> ratio ≈ 0.095 / 0.48 ≈ 0.198 > 0.14.
        lm[LeftShoulder.idx()] =
            Landmark3D::from_vec(sh_mid + sh_perp * 0.19 + spine_up * 0.095, 0.99);
        assert!(compute_shoulder_hike_ratio(&lm) > 0.18);
    }

    #[test]
    fn test_right_side_mirror_and_target_override() {
        let proto = ExerciseProtocol::from_json(include_str!(
            "../../../protocols/ortho_shoulder_abduction.json"
        ))
        .unwrap();
        let mut engine = BiomechanicsEngine::new(proto).with_side(ActiveSide::Right);
        engine.set_target_rom_override(Some(75.0));

        let mut completed = None;
        for i in 0..160 {
            let t_ms = i as f64 * 33.3;
            let t_s = t_ms * 0.001;
            let frac = if t_s < 1.5 {
                min_jerk(t_s / 1.5)
            } else if t_s < 3.2 {
                1.0
            } else {
                1.0 - min_jerk((t_s - 3.2) / 1.8)
            };
            // Only right arm lifts to 78 deg (left stays resting at 10 deg).
            let (_, rep) = engine.update(&make_frame(t_ms, 10.0, 12.0 + frac * 66.0), 0.95);
            if rep.is_some() {
                completed = rep;
            }
        }
        let r = completed.expect("right-side adapted 75 deg rep should complete");
        assert!((r.target_rom_used_deg - 75.0).abs() < 1e-6);
        assert!(r.peak_rom_deg >= 72.0);
        assert!(r.hold_met);
    }

    #[test]
    fn test_phase_ldlj_invariant_to_hold_duration() {
        let build_rep = |hold_s: f64| -> (Vec<f64>, Vec<f64>) {
            let dt_ms = 33.333;
            let total_s = 2.0 + hold_s + 2.0;
            let n = (total_s * 30.0).round() as usize;
            let mut ts = Vec::with_capacity(n);
            let mut ang = Vec::with_capacity(n);
            for i in 0..n {
                let t_ms = i as f64 * dt_ms;
                let t_s = t_ms * 0.001;
                let frac = if t_s < 2.0 {
                    min_jerk(t_s / 2.0)
                } else if t_s < 2.0 + hold_s {
                    1.0
                } else {
                    1.0 - min_jerk((t_s - 2.0 - hold_s) / 2.0)
                };
                ts.push(t_ms);
                ang.push(15.0 + frac * 105.0);
            }
            (ts, ang)
        };

        let (t1, a1) = build_rep(1.0);
        let (t5, a5) = build_rep(5.0);
        let (c1, e1) = compute_phase_ldlj(&t1, &a1, 120.0);
        let (c5, e5) = compute_phase_ldlj(&t5, &a5, 120.0);
        let diff = (c1.unwrap() - c5.unwrap()).abs();
        assert!(
            diff < 0.3,
            "concentric LDLJ drifted across hold duration: {diff}"
        );
        let diff_e = (e1.unwrap() - e5.unwrap()).abs();
        assert!(
            diff_e < 0.3,
            "eccentric LDLJ drifted across hold duration: {diff_e}"
        );
    }

    #[test]
    fn test_stalled_rep_timeout_clears_buffers() {
        let proto = ExerciseProtocol::from_json(include_str!(
            "../../../protocols/ortho_shoulder_abduction.json"
        ))
        .unwrap();
        let mut engine = BiomechanicsEngine::new(proto);
        engine.update(&make_frame(0.0, 55.0, 10.0), 0.95);
        assert_eq!(engine.state(), FsmState::Ascending);
        engine.update(&make_frame(31_000.0, 55.0, 10.0), 0.95);
        assert_eq!(engine.state(), FsmState::Idle);
        assert!(engine.rep_times_ms.is_empty());
        // Holding elevated after timeout must stay Idle until returning below exit_deg.
        engine.update(&make_frame(31_033.0, 55.0, 10.0), 0.95);
        assert_eq!(engine.state(), FsmState::Idle);
        engine.update(&make_frame(32_000.0, 10.0, 10.0), 0.95);
        assert_eq!(engine.state(), FsmState::Idle);
        engine.update(&make_frame(33_000.0, 55.0, 10.0), 0.95);
        assert_eq!(engine.state(), FsmState::Ascending);
    }

    #[test]
    fn test_seated_shoulder_abduction_rep_counting_low_hip_vis() {
        use PoseLandmarkId::*;
        let proto = ExerciseProtocol::from_json(include_str!(
            "../../../protocols/ortho_shoulder_abduction.json"
        ))
        .unwrap();
        let mut engine = BiomechanicsEngine::new(proto).with_side(ActiveSide::Left);

        let mut completed = None;
        for i in 0..170 {
            let t_ms = i as f64 * 33.3;
            let t_s = t_ms * 0.001;
            let frac = if t_s < 1.5 {
                min_jerk(t_s / 1.5)
            } else if t_s < 3.4 {
                1.0
            } else {
                1.0 - min_jerk((t_s - 3.4) / 1.8)
            };
            let mut frame = make_frame(t_ms, 12.0 + frac * 115.0, 10.0);
            // Simulate seated user with virtually invisible / drifting hips.
            frame.world_landmarks[LeftHip.idx()] = Landmark3D::new(0.95, 0.85, 0.4, 0.05);
            frame.world_landmarks[RightHip.idx()] = Landmark3D::new(-0.90, 0.80, -0.3, 0.05);
            let (_, rep) = engine.update(&frame, 0.90);
            if rep.is_some() {
                completed = rep;
            }
        }
        let r = completed.expect("seated shoulder abduction rep should complete with hip vis 0.05");
        assert!(r.peak_rom_deg >= 115.0, "peak ROM was {}", r.peak_rom_deg);
        assert_eq!(engine.rep_count(), 1);
    }

    #[test]
    fn test_within_set_fatigue_warning() {
        let raw = include_str!("../../../protocols/ortho_shoulder_abduction.json");
        let proto = ExerciseProtocol::from_json(raw).unwrap();
        let mut engine = BiomechanicsEngine::new(proto);
        engine.best_rep_rom_deg = 130.0;
        let dummy_q = TrajectoryQuality {
            quality_score_0_100: 90.0,
            tempo_score_0_100: 95.0,
            dtw_distance: 0.02,
            concentric_s: 2.0,
            hold_s: 1.5,
            eccentric_s: 2.4,
            eccentric_ratio: Some(0.96),
            eccentric_collapse: false,
            momentum_cheating: false,
            hesitation_arcs_deg: vec![],
        };
        let r1 = RepSummary {
            rep_index: 1,
            peak_rom_deg: 105.0,
            target_rom_used_deg: 120.0,
            hold_ms: 1500.0,
            hold_met: true,
            hold_sd_deg: 1.0,
            ldlj_smoothness: Some(-6.0),
            ldlj_concentric: Some(-6.0),
            ldlj_eccentric: Some(-6.0),
            lsi_pct: None,
            trajectory_quality: dummy_q,
            compensations: vec![],
            duration_ms: 4000.0,
            mean_confidence: 0.9,
        };
        engine.completed_reps.push(r1.clone());
        let r2 = RepSummary {
            rep_index: 2,
            peak_rom_deg: 104.0,
            ..r1
        };
        assert!(engine.check_within_set_fatigue(&r2));
    }

    proptest! {
        #[test]
        fn prop_joint_angle_bounded(
            coords in prop::collection::vec(-10.0_f64..10.0_f64, 9),
        ) {
            let p = Point3::new(coords[0], coords[1], coords[2]);
            let v = Point3::new(coords[3], coords[4], coords[5]);
            let d = Point3::new(coords[6], coords[7], coords[8]);
            let ang = compute_joint_angle_deg(p, v, d, ProjectionPlane::Full3D);
            prop_assert!(ang.is_finite());
            prop_assert!((0.0..=180.0).contains(&ang));
        }

        #[test]
        fn prop_ldlj_finite_when_some(
            vels in prop::collection::vec(-200.0_f64..200.0_f64, 10..40),
        ) {
            let ts: Vec<f64> = (0..vels.len()).map(|i| i as f64 * 33.0).collect();
            if let Some(l) = compute_ldlj(&ts, &vels) {
                prop_assert!(l.is_finite());
            }
        }
    }
}
