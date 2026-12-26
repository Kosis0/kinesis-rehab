use std::f64::consts::PI;

use nalgebra::Vector3;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::skeleton::{
    AnatomicalJointAngles, AnatomicalLimits, BodyFrame, Landmark3D, PoseLandmarkId, SegmentLengths,
};

const MIN_VECTOR_NORM: f64 = 1e-6;
const DEFAULT_VISIBILITY_THRESHOLD: f64 = 0.65;
const RECOVERY_RAMP_MS: f64 = 200.0;
const FABRIK_ITERATIONS: usize = 3;

/// Errors returned by [`IkSolver`] calibration or configuration.
#[derive(Debug, Error, PartialEq)]
pub enum IkError {
    #[error("calibration requires at least one neutral frame")]
    EmptyCalibration,
    #[error("insufficient high-visibility landmarks to calibrate segment '{0}'")]
    InsufficientVisibility(&'static str),
    #[error(
        "calibrated segment '{segment}' length {length_m:.4} m is outside physiological bounds"
    )]
    InvalidSegmentLength {
        segment: &'static str,
        length_m: f64,
    },
}

/// Output of a single constrained IK solve step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IkResult {
    #[serde(with = "crate::serde_array_33")]
    pub landmarks: [Landmark3D; 33],
    pub max_bone_error_m: f64,
    pub residual_rms_m: f64,
    pub clamped_joints: Vec<String>,
    pub mean_visibility: f64,
    pub joint_angles: AnatomicalJointAngles,
    pub body_frame_confidence: f64,
}

/// Subject-calibrated rigid-bone Inverse Kinematics solver with visibility-weighted
/// 3-iteration FABRIK, cosine occlusion-recovery ramping, signed anatomical hinge
/// constraints, distal rigid attachment propagation, and torso-local angle output.
#[derive(Debug, Clone)]
pub struct IkSolver {
    segments: SegmentLengths,
    limits: AnatomicalLimits,
    visibility_threshold: f64,
    prev_pose: Option<[Landmark3D; 33]>,
    recovery_progress: [f64; 33],
    last_ts_ms: Option<f64>,
}

impl Default for IkSolver {
    fn default() -> Self {
        Self::new(SegmentLengths::default(), AnatomicalLimits::default())
    }
}

impl IkSolver {
    pub fn new(segments: SegmentLengths, limits: AnatomicalLimits) -> Self {
        Self {
            segments,
            limits,
            visibility_threshold: DEFAULT_VISIBILITY_THRESHOLD,
            prev_pose: None,
            recovery_progress: [1.0; 33],
            last_ts_ms: None,
        }
    }

    pub fn segments(&self) -> SegmentLengths {
        self.segments
    }

    pub fn limits(&self) -> AnatomicalLimits {
        self.limits
    }

    pub fn set_visibility_threshold(&mut self, threshold: f64) {
        self.visibility_threshold = threshold.clamp(0.0, 1.0);
    }

    pub fn reset_state(&mut self) {
        self.prev_pose = None;
        self.recovery_progress = [1.0; 33];
        self.last_ts_ms = None;
    }

    /// Calibrates rigid segment lengths using the median distance across neutral frames,
    /// ignoring frames where either endpoint has low visibility or non-finite coordinates.
    pub fn calibrate(
        &mut self,
        neutral_frames: &[[Landmark3D; 33]],
    ) -> Result<SegmentLengths, IkError> {
        if neutral_frames.is_empty() {
            return Err(IkError::EmptyCalibration);
        }

        use PoseLandmarkId::*;
        let vis_th = self.visibility_threshold;

        let try_calibrate = |th: f64| -> Result<SegmentLengths, IkError> {
            let measure_pair = |a: PoseLandmarkId,
                                b: PoseLandmarkId,
                                name: &'static str|
             -> Result<f64, IkError> {
                let mut vals = Vec::with_capacity(neutral_frames.len());
                for frame in neutral_frames {
                    let la = frame[a.idx()];
                    let lb = frame[b.idx()];
                    if la.is_finite()
                        && lb.is_finite()
                        && la.visibility >= th
                        && lb.visibility >= th
                    {
                        let d = (lb.to_vec() - la.to_vec()).norm();
                        if d.is_finite() && d > 0.01 {
                            vals.push(d);
                        }
                    }
                }
                let len = median(&mut vals).ok_or(IkError::InsufficientVisibility(name))?;
                let (min_b, max_b) = segment_bounds(name);
                if !(min_b..=max_b).contains(&len) {
                    return Err(IkError::InvalidSegmentLength {
                        segment: name,
                        length_m: len,
                    });
                }
                Ok(len)
            };

            let measure_mid_to_mid = |a1: PoseLandmarkId,
                                      a2: PoseLandmarkId,
                                      b1: PoseLandmarkId,
                                      b2: PoseLandmarkId,
                                      name: &'static str|
             -> Result<f64, IkError> {
                let mut vals = Vec::with_capacity(neutral_frames.len());
                for frame in neutral_frames {
                    let la1 = frame[a1.idx()];
                    let la2 = frame[a2.idx()];
                    let lb1 = frame[b1.idx()];
                    let lb2 = frame[b2.idx()];
                    if la1.is_finite()
                        && la2.is_finite()
                        && lb1.is_finite()
                        && lb2.is_finite()
                        && la1.visibility >= th
                        && la2.visibility >= th
                        && lb1.visibility >= th
                        && lb2.visibility >= th
                    {
                        let ma = 0.5 * (la1.to_vec() + la2.to_vec());
                        let mb = 0.5 * (lb1.to_vec() + lb2.to_vec());
                        let d = (mb - ma).norm();
                        if d.is_finite() && d > 0.01 {
                            vals.push(d);
                        }
                    }
                }
                let len = median(&mut vals).ok_or(IkError::InsufficientVisibility(name))?;
                let (min_b, max_b) = segment_bounds(name);
                if !(min_b..=max_b).contains(&len) {
                    return Err(IkError::InvalidSegmentLength {
                        segment: name,
                        length_m: len,
                    });
                }
                Ok(len)
            };

            let measure_mid_to_pt = |a1: PoseLandmarkId,
                                     a2: PoseLandmarkId,
                                     b: PoseLandmarkId,
                                     name: &'static str|
             -> Result<f64, IkError> {
                let mut vals = Vec::with_capacity(neutral_frames.len());
                for frame in neutral_frames {
                    let la1 = frame[a1.idx()];
                    let la2 = frame[a2.idx()];
                    let lb = frame[b.idx()];
                    if la1.is_finite()
                        && la2.is_finite()
                        && lb.is_finite()
                        && la1.visibility >= th
                        && la2.visibility >= th
                        && lb.visibility >= th
                    {
                        let ma = 0.5 * (la1.to_vec() + la2.to_vec());
                        let d = (lb.to_vec() - ma).norm();
                        if d.is_finite() && d > 0.01 {
                            vals.push(d);
                        }
                    }
                }
                let len = median(&mut vals).ok_or(IkError::InsufficientVisibility(name))?;
                let (min_b, max_b) = segment_bounds(name);
                if !(min_b..=max_b).contains(&len) {
                    return Err(IkError::InvalidSegmentLength {
                        segment: name,
                        length_m: len,
                    });
                }
                Ok(len)
            };

            Ok(SegmentLengths {
                pelvis_width: measure_pair(LeftHip, RightHip, "pelvis_width")?,
                spine: measure_mid_to_mid(LeftHip, RightHip, LeftShoulder, RightShoulder, "spine")?,
                shoulder_width: measure_pair(LeftShoulder, RightShoulder, "shoulder_width")?,
                left_upper_arm: measure_pair(LeftShoulder, LeftElbow, "left_upper_arm")?,
                right_upper_arm: measure_pair(RightShoulder, RightElbow, "right_upper_arm")?,
                left_forearm: measure_pair(LeftElbow, LeftWrist, "left_forearm")?,
                right_forearm: measure_pair(RightElbow, RightWrist, "right_forearm")?,
                left_thigh: measure_pair(LeftHip, LeftKnee, "left_thigh")?,
                right_thigh: measure_pair(RightHip, RightKnee, "right_thigh")?,
                left_shin: measure_pair(LeftKnee, LeftAnkle, "left_shin")?,
                right_shin: measure_pair(RightKnee, RightAnkle, "right_shin")?,
                neck: measure_mid_to_pt(LeftShoulder, RightShoulder, Nose, "neck")?,
            })
        };

        let calibrated = match try_calibrate(vis_th) {
            Ok(full) => full,
            Err(full_err) => {
                // Graceful per-segment partial calibration fallback: preserve any valid
                // lower-body/head segments that WERE visible and only infer missing ones
                // proportionally from shoulder width (avoiding discarding good legs when
                // nose or far leg is occluded).
                let upper_th = vis_th.min(0.50);
                let measure_pair_opt =
                    |a: PoseLandmarkId, b: PoseLandmarkId, name: &'static str| -> Option<f64> {
                        let mut vals = Vec::with_capacity(neutral_frames.len());
                        for frame in neutral_frames {
                            let la = frame[a.idx()];
                            let lb = frame[b.idx()];
                            if la.is_finite()
                                && lb.is_finite()
                                && la.visibility >= upper_th
                                && lb.visibility >= upper_th
                            {
                                let d = (lb.to_vec() - la.to_vec()).norm();
                                if d.is_finite() && d > 0.01 {
                                    vals.push(d);
                                }
                            }
                        }
                        let (min_b, max_b) = segment_bounds(name);
                        median(&mut vals).filter(|len| (min_b..=max_b).contains(len))
                    };
                let measure_pair_upper = |a: PoseLandmarkId,
                                          b: PoseLandmarkId,
                                          name: &'static str|
                 -> Result<f64, IkError> {
                    let mut vals = Vec::with_capacity(neutral_frames.len());
                    for frame in neutral_frames {
                        let la = frame[a.idx()];
                        let lb = frame[b.idx()];
                        if la.is_finite()
                            && lb.is_finite()
                            && la.visibility >= upper_th
                            && lb.visibility >= upper_th
                        {
                            let d = (lb.to_vec() - la.to_vec()).norm();
                            if d.is_finite() && d > 0.01 {
                                vals.push(d);
                            }
                        }
                    }
                    let len = median(&mut vals).ok_or(IkError::InsufficientVisibility(name))?;
                    let (min_b, max_b) = segment_bounds(name);
                    if !(min_b..=max_b).contains(&len) {
                        return Err(IkError::InvalidSegmentLength {
                            segment: name,
                            length_m: len,
                        });
                    }
                    Ok(len)
                };

                let measure_mid_to_mid_opt = |a1: PoseLandmarkId,
                                              a2: PoseLandmarkId,
                                              b1: PoseLandmarkId,
                                              b2: PoseLandmarkId,
                                              name: &'static str|
                 -> Option<f64> {
                    let mut vals = Vec::with_capacity(neutral_frames.len());
                    for frame in neutral_frames {
                        let (la1, la2, lb1, lb2) = (
                            frame[a1.idx()],
                            frame[a2.idx()],
                            frame[b1.idx()],
                            frame[b2.idx()],
                        );
                        if la1.is_finite()
                            && la2.is_finite()
                            && lb1.is_finite()
                            && lb2.is_finite()
                            && la1.visibility >= upper_th
                            && la2.visibility >= upper_th
                            && lb1.visibility >= upper_th
                            && lb2.visibility >= upper_th
                        {
                            let d = (0.5 * (lb1.to_vec() + lb2.to_vec())
                                - 0.5 * (la1.to_vec() + la2.to_vec()))
                            .norm();
                            if d.is_finite() && d > 0.01 {
                                vals.push(d);
                            }
                        }
                    }
                    let (min_b, max_b) = segment_bounds(name);
                    median(&mut vals).filter(|len| (min_b..=max_b).contains(len))
                };

                let measure_neck_opt = || -> Option<f64> {
                    let mut vals = Vec::with_capacity(neutral_frames.len());
                    for frame in neutral_frames {
                        let ls = frame[LeftShoulder.idx()];
                        let rs = frame[RightShoulder.idx()];
                        let nose = frame[Nose.idx()];
                        if ls.is_finite()
                            && rs.is_finite()
                            && nose.is_finite()
                            && ls.visibility >= upper_th
                            && rs.visibility >= upper_th
                            && nose.visibility >= upper_th
                        {
                            let ma = 0.5 * (ls.to_vec() + rs.to_vec());
                            let d = (nose.to_vec() - ma).norm();
                            let (min_b, max_b) = segment_bounds("neck");
                            if d.is_finite() && (min_b..=max_b).contains(&d) {
                                vals.push(d);
                            }
                        }
                    }
                    median(&mut vals)
                };

                if matches!(
                    full_err,
                    IkError::InsufficientVisibility(
                        "pelvis_width"
                            | "spine"
                            | "left_thigh"
                            | "right_thigh"
                            | "left_shin"
                            | "right_shin"
                            | "neck"
                    )
                ) {
                    let shoulder_w =
                        measure_pair_upper(LeftShoulder, RightShoulder, "shoulder_width")?;
                    let left_upper_arm =
                        measure_pair_upper(LeftShoulder, LeftElbow, "left_upper_arm")?;
                    let right_upper_arm =
                        measure_pair_upper(RightShoulder, RightElbow, "right_upper_arm")?;
                    let left_forearm = measure_pair_upper(LeftElbow, LeftWrist, "left_forearm")?;
                    let right_forearm =
                        measure_pair_upper(RightElbow, RightWrist, "right_forearm")?;
                    let neck =
                        measure_neck_opt().unwrap_or_else(|| (0.53 * shoulder_w).clamp(0.12, 0.30));
                    let left_thigh = measure_pair_opt(LeftHip, LeftKnee, "left_thigh")
                        .unwrap_or_else(|| (1.10 * shoulder_w).clamp(0.28, 0.60));
                    let right_thigh = measure_pair_opt(RightHip, RightKnee, "right_thigh")
                        .unwrap_or_else(|| (1.10 * shoulder_w).clamp(0.28, 0.60));
                    let left_shin = measure_pair_opt(LeftKnee, LeftAnkle, "left_shin")
                        .unwrap_or_else(|| (1.05 * shoulder_w).clamp(0.28, 0.58));
                    let right_shin = measure_pair_opt(RightKnee, RightAnkle, "right_shin")
                        .unwrap_or_else(|| (1.05 * shoulder_w).clamp(0.28, 0.58));
                    let pelvis_width = measure_pair_opt(LeftHip, RightHip, "pelvis_width")
                        .unwrap_or_else(|| (0.63 * shoulder_w).clamp(0.16, 0.45));
                    let spine = measure_mid_to_mid_opt(
                        LeftHip,
                        RightHip,
                        LeftShoulder,
                        RightShoulder,
                        "spine",
                    )
                    .unwrap_or_else(|| (1.35 * shoulder_w).clamp(0.32, 0.72));

                    SegmentLengths {
                        pelvis_width,
                        spine,
                        shoulder_width: shoulder_w,
                        left_upper_arm,
                        right_upper_arm,
                        left_forearm,
                        right_forearm,
                        left_thigh,
                        right_thigh,
                        left_shin,
                        right_shin,
                        neck,
                    }
                } else {
                    return Err(full_err);
                }
            }
        };

        self.segments = calibrated;
        self.reset_state();
        Ok(calibrated)
    }

    /// Convenience wrapper assuming a nominal 30 FPS step (`+33.333 ms`).
    pub fn solve(&mut self, raw: &[Landmark3D; 33]) -> IkResult {
        let next_ts = self.last_ts_ms.map_or(0.0, |t| t + 33.333_333);
        self.solve_with_ts(raw, next_ts)
    }

    /// Solves a single frame at monotonic timestamp `ts_ms` with:
    /// 1. Finite sanitization & smooth cosine occlusion-recovery ramp (`200 ms`).
    /// 2. Pelvis/spine root solve with `trunk_lateral_tilt_max_deg` clamping.
    /// 3. Visibility-weighted 3-iteration FABRIK on all 4 limbs (`< 1e-4 m` bone error).
    /// 4. Signed anatomical hinge constraints (anterior knee & posterior elbow hyperextension).
    /// 5. Distal rigid attachment propagation (ears, hand markers, foot markers).
    pub fn solve_with_ts(&mut self, raw: &[Landmark3D; 33], ts_ms: f64) -> IkResult {
        use PoseLandmarkId::*;

        let dt_ms = match self.last_ts_ms {
            Some(prev) if ts_ms.is_finite() && ts_ms > prev => (ts_ms - prev).clamp(1.0, 250.0),
            Some(_) => 0.0,
            None => 33.333_333,
        };
        if ts_ms.is_finite() {
            self.last_ts_ms = Some(match self.last_ts_ms {
                Some(prev) if ts_ms < prev => prev,
                _ => ts_ms,
            });
        }

        let mut working = [Landmark3D::default(); 33];
        let mut sanitized = [Landmark3D::default(); 33];
        let mut vis_sum = 0.0;

        for i in 0..33 {
            let r = raw[i];
            let safe_r = if r.is_finite() {
                Landmark3D::new(r.x, r.y, r.z, r.visibility.clamp(0.0, 1.0))
            } else if let Some(prev) = &self.prev_pose {
                // Zero visibility on NaN/Inf frame fallback so corrupted input is never
                // treated as high-confidence live tracking.
                Landmark3D::new(prev[i].x, prev[i].y, prev[i].z, 0.0)
            } else {
                Landmark3D::new(0.0, 0.0, 0.0, 0.0)
            };
            sanitized[i] = safe_r;

            let blended = if let Some(prev) = &self.prev_pose {
                if safe_r.visibility < self.visibility_threshold {
                    // Decay recovery progress while occluded and hold prior valid pose tightly.
                    self.recovery_progress[i] =
                        (self.recovery_progress[i] - dt_ms / 120.0).clamp(0.0, 1.0);
                    let w =
                        (safe_r.visibility / self.visibility_threshold.max(1e-6)).powi(2) * 0.12;
                    let v = prev[i].to_vec() * (1.0 - w) + safe_r.to_vec() * w;
                    Landmark3D::from_vec(v, safe_r.visibility)
                } else if self.recovery_progress[i] < 1.0 {
                    // Smooth cosine ramp back to live tracking over 200 ms (prevents teleport LDLJ spikes).
                    self.recovery_progress[i] =
                        (self.recovery_progress[i] + dt_ms / RECOVERY_RAMP_MS).clamp(0.0, 1.0);
                    let alpha = 0.5 * (1.0 - (PI * self.recovery_progress[i]).cos());
                    let step = alpha.clamp(0.08, 1.0);
                    let v = prev[i].to_vec() * (1.0 - step) + safe_r.to_vec() * step;
                    Landmark3D::from_vec(v, safe_r.visibility)
                } else {
                    safe_r
                }
            } else {
                self.recovery_progress[i] = if safe_r.visibility >= self.visibility_threshold {
                    1.0
                } else {
                    0.0
                };
                safe_r
            };

            vis_sum += safe_r.visibility;
            working[i] = blended;
        }

        let prev_nose = working[Nose.idx()].to_vec();
        let prev_lw = working[LeftWrist.idx()].to_vec();
        let prev_rw = working[RightWrist.idx()].to_vec();
        let prev_la = working[LeftAnkle.idx()].to_vec();
        let prev_ra = working[RightAnkle.idx()].to_vec();

        let mut clamped_joints = Vec::new();
        let s = self.segments;

        // 1-2. Anchor pelvis/shoulders. When lower body is occluded/out-of-frame (seated),
        // anchor the upper body from raw `shoulder_mid` and project clean virtual hips
        // along the vertical torso axis (+Y downward in MediaPipe world coordinates).
        let pelvis_vis = working[LeftHip.idx()]
            .visibility
            .min(working[RightHip.idx()].visibility);
        let shoulder_vis = working[LeftShoulder.idx()]
            .visibility
            .min(working[RightShoulder.idx()].visibility);
        let seated_anchor = pelvis_vis < 0.45 && shoulder_vis >= 0.45;

        let world_up = Vector3::new(0.0, -1.0, 0.0);
        let half_pelvis = 0.5 * s.pelvis_width;
        let half_sh = 0.5 * s.shoulder_width;

        let (pelvis_mid, hip_dir, sh_mid, sh_dir, spine_dir, body_frame_confidence) =
            if seated_anchor {
                let ls = working[LeftShoulder.idx()].to_vec();
                let rs = working[RightShoulder.idx()].to_vec();
                let sh_mid = 0.5 * (ls + rs);
                let sh_dir = safe_unit(ls - rs, Vector3::new(1.0, 0.0, 0.0));
                working[LeftShoulder.idx()] = Landmark3D::from_vec(
                    sh_mid + sh_dir * half_sh,
                    working[LeftShoulder.idx()].visibility,
                );
                working[RightShoulder.idx()] = Landmark3D::from_vec(
                    sh_mid - sh_dir * half_sh,
                    working[RightShoulder.idx()].visibility,
                );

                let spine_dir = world_up;
                // In MediaPipe Y-down coordinates, straight below `shoulder_mid` is `+Y`.
                let pelvis_mid = sh_mid + Vector3::new(0.0, s.spine, 0.0);
                let hip_dir = safe_unit(
                    Vector3::new(sh_dir.x, 0.0, sh_dir.z),
                    Vector3::new(1.0, 0.0, 0.0),
                );
                working[LeftHip.idx()] = Landmark3D::from_vec(
                    pelvis_mid + hip_dir * half_pelvis,
                    working[LeftHip.idx()].visibility,
                );
                working[RightHip.idx()] = Landmark3D::from_vec(
                    pelvis_mid - hip_dir * half_pelvis,
                    working[RightHip.idx()].visibility,
                );
                let conf = (working[LeftShoulder.idx()].visibility
                    + working[RightShoulder.idx()].visibility)
                    * 0.5
                    * 0.85;
                (pelvis_mid, hip_dir, sh_mid, sh_dir, spine_dir, conf)
            } else {
                let lh = working[LeftHip.idx()].to_vec();
                let rh = working[RightHip.idx()].to_vec();
                let pelvis_mid = 0.5 * (lh + rh);
                let hip_dir = safe_unit(lh - rh, Vector3::new(1.0, 0.0, 0.0));
                working[LeftHip.idx()] = Landmark3D::from_vec(
                    pelvis_mid + hip_dir * half_pelvis,
                    working[LeftHip.idx()].visibility,
                );
                working[RightHip.idx()] = Landmark3D::from_vec(
                    pelvis_mid - hip_dir * half_pelvis,
                    working[RightHip.idx()].visibility,
                );

                let ls = working[LeftShoulder.idx()].to_vec();
                let rs = working[RightShoulder.idx()].to_vec();
                let raw_sh_mid = 0.5 * (ls + rs);
                let mut spine_dir = safe_unit(raw_sh_mid - pelvis_mid, world_up);
                let sh_dir_init = safe_unit(ls - rs, hip_dir);
                let frame_left_init =
                    safe_unit(sh_dir_init - world_up * sh_dir_init.dot(&world_up), hip_dir);
                let lat_comp = spine_dir.dot(&frame_left_init);
                let up_comp = spine_dir.dot(&world_up).max(1e-6);
                let lat_angle_rad = lat_comp.atan2(up_comp).abs();
                let max_lat_rad = self.limits.trunk_lateral_tilt_max_deg.to_radians();
                if lat_angle_rad > max_lat_rad && max_lat_rad > 0.0 {
                    let fwd_init = safe_unit(
                        frame_left_init.cross(&world_up),
                        Vector3::new(0.0, 0.0, -1.0),
                    );
                    let fwd_comp = spine_dir.dot(&fwd_init);
                    let sign_lat = if lat_comp >= 0.0 { 1.0 } else { -1.0 };
                    let planar_len = (lat_comp * lat_comp + up_comp * up_comp).sqrt();
                    spine_dir = safe_unit(
                        frame_left_init * (sign_lat * planar_len * max_lat_rad.sin())
                            + world_up * (planar_len * max_lat_rad.cos())
                            + fwd_init * fwd_comp,
                        world_up,
                    );
                    clamped_joints.push("trunk_lateral_tilt".to_string());
                }

                let sh_mid = pelvis_mid + spine_dir * s.spine;
                let sh_dir = safe_unit(ls - rs, hip_dir);
                working[LeftShoulder.idx()] = Landmark3D::from_vec(
                    sh_mid + sh_dir * half_sh,
                    working[LeftShoulder.idx()].visibility,
                );
                working[RightShoulder.idx()] = Landmark3D::from_vec(
                    sh_mid - sh_dir * half_sh,
                    working[RightShoulder.idx()].visibility,
                );
                let conf = (working[LeftHip.idx()].visibility
                    + working[RightHip.idx()].visibility
                    + working[LeftShoulder.idx()].visibility
                    + working[RightShoulder.idx()].visibility)
                    * 0.25;
                (pelvis_mid, hip_dir, sh_mid, sh_dir, spine_dir, conf)
            };

        // Compute orthonormal torso-local BodyFrame (left, up, forward = anterior toward -Z).
        let frame_left = safe_unit(sh_dir - spine_dir * sh_dir.dot(&spine_dir), hip_dir);
        let frame_forward = safe_unit(frame_left.cross(&spine_dir), Vector3::new(0.0, 0.0, -1.0));
        let body_frame = BodyFrame {
            origin: pelvis_mid,
            left: frame_left,
            up: spine_dir,
            forward: frame_forward,
        };
        let pelvis_fwd = safe_unit(hip_dir.cross(&spine_dir), frame_forward);
        let _ = pelvis_fwd;

        // 3. Project neck -> nose.
        project_child(
            &mut working,
            sh_mid,
            Nose.idx(),
            s.neck,
            Vector3::new(0.0, -1.0, 0.0),
        );

        // 4. Upper limbs via visibility-weighted 3-iteration FABRIK + elbow hinge clamp.
        let (l_el_obs, l_wr_obs) = (
            working[LeftElbow.idx()].to_vec(),
            working[LeftWrist.idx()].to_vec(),
        );
        let (l_el_vis, l_wr_vis) = (
            working[LeftElbow.idx()].visibility,
            working[LeftWrist.idx()].visibility,
        );
        solve_limb_fabrik(
            &mut working,
            LeftShoulder.idx(),
            LeftElbow.idx(),
            LeftWrist.idx(),
            s.left_upper_arm,
            s.left_forearm,
            l_el_obs,
            l_wr_obs,
            l_el_vis,
            l_wr_vis,
        );
        if clamp_elbow_hinge(
            &mut working,
            LeftShoulder.idx(),
            LeftElbow.idx(),
            LeftWrist.idx(),
            s.left_forearm,
            &body_frame,
            self.limits.elbow_flexion_min_deg,
            self.limits.elbow_flexion_max_deg,
        ) {
            clamped_joints.push("left_elbow".to_string());
        }

        let (r_el_obs, r_wr_obs) = (
            working[RightElbow.idx()].to_vec(),
            working[RightWrist.idx()].to_vec(),
        );
        let (r_el_vis, r_wr_vis) = (
            working[RightElbow.idx()].visibility,
            working[RightWrist.idx()].visibility,
        );
        solve_limb_fabrik(
            &mut working,
            RightShoulder.idx(),
            RightElbow.idx(),
            RightWrist.idx(),
            s.right_upper_arm,
            s.right_forearm,
            r_el_obs,
            r_wr_obs,
            r_el_vis,
            r_wr_vis,
        );
        if clamp_elbow_hinge(
            &mut working,
            RightShoulder.idx(),
            RightElbow.idx(),
            RightWrist.idx(),
            s.right_forearm,
            &body_frame,
            self.limits.elbow_flexion_min_deg,
            self.limits.elbow_flexion_max_deg,
        ) {
            clamped_joints.push("right_elbow".to_string());
        }

        // 5. Lower limbs via visibility-weighted 3-iteration FABRIK + signed knee hinge clamp.
        let (l_kn_obs, l_an_obs) = (
            working[LeftKnee.idx()].to_vec(),
            working[LeftAnkle.idx()].to_vec(),
        );
        let (l_kn_vis, l_an_vis) = (
            working[LeftKnee.idx()].visibility,
            working[LeftAnkle.idx()].visibility,
        );
        solve_limb_fabrik(
            &mut working,
            LeftHip.idx(),
            LeftKnee.idx(),
            LeftAnkle.idx(),
            s.left_thigh,
            s.left_shin,
            l_kn_obs,
            l_an_obs,
            l_kn_vis,
            l_an_vis,
        );
        if clamp_knee_hinge(
            &mut working,
            LeftHip.idx(),
            LeftKnee.idx(),
            LeftAnkle.idx(),
            s.left_shin,
            hip_dir,
            body_frame.up,
            self.limits.knee_flexion_min_deg,
            self.limits.knee_flexion_max_deg,
        ) {
            clamped_joints.push("left_knee".to_string());
        }

        let (r_kn_obs, r_an_obs) = (
            working[RightKnee.idx()].to_vec(),
            working[RightAnkle.idx()].to_vec(),
        );
        let (r_kn_vis, r_an_vis) = (
            working[RightKnee.idx()].visibility,
            working[RightAnkle.idx()].visibility,
        );
        solve_limb_fabrik(
            &mut working,
            RightHip.idx(),
            RightKnee.idx(),
            RightAnkle.idx(),
            s.right_thigh,
            s.right_shin,
            r_kn_obs,
            r_an_obs,
            r_kn_vis,
            r_an_vis,
        );
        if clamp_knee_hinge(
            &mut working,
            RightHip.idx(),
            RightKnee.idx(),
            RightAnkle.idx(),
            s.right_shin,
            hip_dir,
            body_frame.up,
            self.limits.knee_flexion_min_deg,
            self.limits.knee_flexion_max_deg,
        ) {
            clamped_joints.push("right_knee".to_string());
        }

        // 6. Propagate distal rigid attachments (ears with nose; hands with wrists; feet with ankles).
        let nose_delta = working[Nose.idx()].to_vec() - prev_nose;
        for idx in [
            LeftEyeInner.idx(),
            LeftEye.idx(),
            LeftEyeOuter.idx(),
            RightEyeInner.idx(),
            RightEye.idx(),
            RightEyeOuter.idx(),
            LeftEar.idx(),
            RightEar.idx(),
            MouthLeft.idx(),
            MouthRight.idx(),
        ] {
            working[idx] =
                Landmark3D::from_vec(working[idx].to_vec() + nose_delta, working[idx].visibility);
        }
        let lw_delta = working[LeftWrist.idx()].to_vec() - prev_lw;
        for idx in [LeftPinky.idx(), LeftIndex.idx(), LeftThumb.idx()] {
            working[idx] =
                Landmark3D::from_vec(working[idx].to_vec() + lw_delta, working[idx].visibility);
        }
        let rw_delta = working[RightWrist.idx()].to_vec() - prev_rw;
        for idx in [RightPinky.idx(), RightIndex.idx(), RightThumb.idx()] {
            working[idx] =
                Landmark3D::from_vec(working[idx].to_vec() + rw_delta, working[idx].visibility);
        }
        let la_delta = working[LeftAnkle.idx()].to_vec() - prev_la;
        for idx in [LeftHeel.idx(), LeftFootIndex.idx()] {
            working[idx] =
                Landmark3D::from_vec(working[idx].to_vec() + la_delta, working[idx].visibility);
        }
        let ra_delta = working[RightAnkle.idx()].to_vec() - prev_ra;
        for idx in [RightHeel.idx(), RightFootIndex.idx()] {
            working[idx] =
                Landmark3D::from_vec(working[idx].to_vec() + ra_delta, working[idx].visibility);
        }

        // Compute bone-length error & RMS residual on tracked core joints.
        let mut max_bone_error_m = 0.0_f64;
        for (p_idx, c_idx, target_len) in s.limb_bones() {
            let actual = (working[c_idx].to_vec() - working[p_idx].to_vec()).norm();
            max_bone_error_m = max_bone_error_m.max((actual - target_len).abs());
        }
        let pelvis_err = ((working[LeftHip.idx()].to_vec() - working[RightHip.idx()].to_vec())
            .norm()
            - s.pelvis_width)
            .abs();
        let sh_err =
            ((working[LeftShoulder.idx()].to_vec() - working[RightShoulder.idx()].to_vec()).norm()
                - s.shoulder_width)
                .abs();
        max_bone_error_m = max_bone_error_m.max(pelvis_err).max(sh_err);

        let core_indices = [
            LeftShoulder.idx(),
            RightShoulder.idx(),
            LeftElbow.idx(),
            RightElbow.idx(),
            LeftWrist.idx(),
            RightWrist.idx(),
            LeftHip.idx(),
            RightHip.idx(),
            LeftKnee.idx(),
            RightKnee.idx(),
            LeftAnkle.idx(),
            RightAnkle.idx(),
        ];
        let mut sq_sum = 0.0;
        let mut count = 0usize;
        for idx in core_indices {
            if sanitized[idx].is_finite() {
                let d = working[idx].to_vec() - raw[idx].to_vec();
                if d.iter().all(|c| c.is_finite()) {
                    sq_sum += d.norm_squared();
                    count += 1;
                }
            }
        }
        let residual_rms_m = if count > 0 {
            (sq_sum / count as f64).sqrt()
        } else {
            0.0
        };

        let joint_angles = compute_anatomical_angles(&working, &body_frame);
        self.prev_pose = Some(working);

        IkResult {
            landmarks: working,
            max_bone_error_m,
            residual_rms_m,
            clamped_joints,
            mean_visibility: vis_sum / 33.0,
            joint_angles,
            body_frame_confidence: body_frame_confidence.clamp(0.0, 1.0),
        }
    }
}

fn compute_anatomical_angles(lm: &[Landmark3D; 33], bf: &BodyFrame) -> AnatomicalJointAngles {
    use PoseLandmarkId::*;
    let down = -bf.up;

    let arm_plane_angle = |sh: PoseLandmarkId, el: PoseLandmarkId, axis: Vector3<f64>| -> f64 {
        let v = lm[el.idx()].to_vec() - lm[sh.idx()].to_vec();
        let proj = down * v.dot(&down) + axis * v.dot(&axis);
        let n = proj.norm();
        if n < MIN_VECTOR_NORM {
            0.0
        } else {
            (proj.dot(&down) / n).clamp(-1.0, 1.0).acos().to_degrees()
        }
    };

    let hinge_flex = |p: PoseLandmarkId, v: PoseLandmarkId, d: PoseLandmarkId| -> f64 {
        let a = safe_unit(lm[v.idx()].to_vec() - lm[p.idx()].to_vec(), down);
        let b = safe_unit(lm[d.idx()].to_vec() - lm[v.idx()].to_vec(), a);
        a.dot(&b).clamp(-1.0, 1.0).acos().to_degrees()
    };

    let trunk_lateral_tilt_deg = bf.up.x.atan2((-bf.up.y).max(1e-6)).abs().to_degrees();
    let trunk_forward_tilt_deg = bf.up.z.atan2((-bf.up.y).max(1e-6)).abs().to_degrees();

    AnatomicalJointAngles {
        left_shoulder_abduction_deg: arm_plane_angle(LeftShoulder, LeftElbow, bf.left),
        right_shoulder_abduction_deg: arm_plane_angle(RightShoulder, RightElbow, -bf.left),
        left_shoulder_flexion_deg: arm_plane_angle(LeftShoulder, LeftElbow, bf.forward),
        right_shoulder_flexion_deg: arm_plane_angle(RightShoulder, RightElbow, bf.forward),
        left_elbow_flexion_deg: hinge_flex(LeftShoulder, LeftElbow, LeftWrist),
        right_elbow_flexion_deg: hinge_flex(RightShoulder, RightElbow, RightWrist),
        left_knee_flexion_deg: hinge_flex(LeftHip, LeftKnee, LeftAnkle),
        right_knee_flexion_deg: hinge_flex(RightHip, RightKnee, RightAnkle),
        trunk_lateral_tilt_deg,
        trunk_forward_tilt_deg,
    }
}

fn segment_bounds(name: &str) -> (f64, f64) {
    match name {
        "pelvis_width" => (0.12, 0.48),
        "shoulder_width" => (0.20, 0.62),
        "spine" => (0.28, 0.78),
        "left_upper_arm" | "right_upper_arm" => (0.16, 0.48),
        "left_forearm" | "right_forearm" => (0.14, 0.42),
        "left_thigh" | "right_thigh" => (0.24, 0.62),
        "left_shin" | "right_shin" => (0.24, 0.60),
        "neck" => (0.06, 0.35),
        _ => (0.05, 1.2),
    }
}

fn safe_unit(v: Vector3<f64>, fallback: Vector3<f64>) -> Vector3<f64> {
    let safe_fb = if fallback.iter().all(|c| c.is_finite()) && fallback.norm() >= MIN_VECTOR_NORM {
        fallback.normalize()
    } else {
        Vector3::new(0.0, -1.0, 0.0)
    };
    if !v.iter().all(|c| c.is_finite()) {
        return safe_fb;
    }
    let n = v.norm();
    if n < MIN_VECTOR_NORM {
        safe_fb
    } else {
        v / n
    }
}

fn project_child(
    pose: &mut [Landmark3D; 33],
    parent: Vector3<f64>,
    child_idx: usize,
    length: f64,
    fallback: Vector3<f64>,
) {
    let dir = safe_unit(pose[child_idx].to_vec() - parent, fallback);
    pose[child_idx] = Landmark3D::from_vec(parent + dir * length, pose[child_idx].visibility);
}

/// Visibility-weighted 3-iteration FABRIK solver for a 2-segment limb (`root -> mid -> end`).
/// A high-visibility distal endpoint gently pulls a noisier mid-joint while preserving exact
/// root-anchored bone lengths at termination.
#[allow(clippy::too_many_arguments)]
fn solve_limb_fabrik(
    pose: &mut [Landmark3D; 33],
    root_idx: usize,
    mid_idx: usize,
    end_idx: usize,
    l1: f64,
    l2: f64,
    raw_mid: Vector3<f64>,
    raw_end: Vector3<f64>,
    vis_mid: f64,
    vis_end: f64,
) {
    let root = pose[root_idx].to_vec();
    let mut mid = raw_mid;
    let mut end = raw_end;
    let end_weight = (vis_end / (vis_mid + vis_end + 1e-6)).clamp(0.15, 0.90);
    let mid_pull = if vis_end > vis_mid + 0.05 {
        end_weight * 0.75
    } else {
        end_weight * 0.25
    };

    for _ in 0..FABRIK_ITERATIONS {
        // Backward pass: anchor end softly toward observed distal landmark, pull mid along l2.
        let end_target = end * (1.0 - end_weight) + raw_end * end_weight;
        let back_dir = safe_unit(mid - end_target, Vector3::new(0.0, -1.0, 0.0));
        let mid_back = end_target + back_dir * l2;
        mid = mid * (1.0 - mid_pull) + mid_back * mid_pull;

        // Forward pass: re-anchor rigidly at root, preserving exact l1 and l2.
        let d1 = safe_unit(mid - root, Vector3::new(0.0, 1.0, 0.0));
        mid = root + d1 * l1;
        let d2 = safe_unit(raw_end - mid, d1);
        end = mid + d2 * l2;
    }

    pose[mid_idx] = Landmark3D::from_vec(mid, pose[mid_idx].visibility);
    pose[end_idx] = Landmark3D::from_vec(end, pose[end_idx].visibility);
}

/// Signed knee hinge constraint: knee flexes strictly posteriorly (`-ant_dir`).
/// Uses `through_dir × hip_dir` (singularity-free across 0°–180° hip flexion, including
/// low-chair seated poses where Gram-Schmidt of `pelvis_fwd` flips 180°!).
/// Anterior bending (`distal_dir` pointing toward `+ant_dir` relative to femur) is clamped to `0°`.
#[allow(clippy::too_many_arguments)]
fn clamp_knee_hinge(
    pose: &mut [Landmark3D; 33],
    hip_idx: usize,
    knee_idx: usize,
    ankle_idx: usize,
    shin_len: f64,
    hip_dir: Vector3<f64>,
    body_up: Vector3<f64>,
    min_flex_deg: f64,
    max_flex_deg: f64,
) -> bool {
    let p = pose[hip_idx].to_vec();
    let v = pose[knee_idx].to_vec();
    let d = pose[ankle_idx].to_vec();

    let through_dir = safe_unit(v - p, Vector3::new(0.0, 1.0, 0.0));
    let distal_dir = safe_unit(d - v, through_dir);
    let cos_flex = through_dir.dot(&distal_dir).clamp(-1.0, 1.0);
    let flex_deg = cos_flex.acos().to_degrees();

    // MediaPipe Y-down: hip_dir points left (+X), standing through_dir is +Y.
    // `through_dir × hip_dir` = (0,1,0) × (1,0,0) = (0,0,-1) = anterior.
    // Seated horizontal femur (0,0,-1) × (1,0,0) = (0,-1,0) = superior/anterior patella.
    let ant_dir = safe_unit(through_dir.cross(&hip_dir), body_up);
    let ant_component = distal_dir.dot(&ant_dir);

    // Hyperextension check: distal shin bends anteriorly (> 2 deg tolerance).
    if ant_component > 2.0_f64.to_radians().sin() {
        let clamped_dir = safe_unit(through_dir, Vector3::new(0.0, 1.0, 0.0));
        pose[ankle_idx] =
            Landmark3D::from_vec(v + clamped_dir * shin_len, pose[ankle_idx].visibility);
        return true;
    }

    if flex_deg < min_flex_deg || flex_deg > max_flex_deg {
        let target_deg = flex_deg.clamp(min_flex_deg, max_flex_deg);
        let perp = safe_unit(distal_dir - through_dir * cos_flex, -ant_dir);
        let rad = target_deg.to_radians();
        let new_dir = through_dir * rad.cos() + perp * rad.sin();
        pose[ankle_idx] = Landmark3D::from_vec(v + new_dir * shin_len, pose[ankle_idx].visibility);
        return true;
    }
    false
}

/// Elbow hinge constraint: clamps max flexion and guards against strict posterior
/// hyperextension when the upper arm hangs near neutral.
#[allow(clippy::too_many_arguments)]
fn clamp_elbow_hinge(
    pose: &mut [Landmark3D; 33],
    sh_idx: usize,
    el_idx: usize,
    wr_idx: usize,
    forearm_len: f64,
    bf: &BodyFrame,
    min_flex_deg: f64,
    max_flex_deg: f64,
) -> bool {
    let p = pose[sh_idx].to_vec();
    let v = pose[el_idx].to_vec();
    let d = pose[wr_idx].to_vec();

    let through_dir = safe_unit(v - p, Vector3::new(0.0, 1.0, 0.0));
    let distal_dir = safe_unit(d - v, through_dir);
    let cos_flex = through_dir.dot(&distal_dir).clamp(-1.0, 1.0);
    let flex_deg = cos_flex.acos().to_degrees();

    // When upper arm hangs downward (`dot(-up) > 0.35`), forearm should not bend strictly behind torso.
    if through_dir.dot(&(-bf.up)) > 0.35 {
        let ant_raw = bf.forward - through_dir * bf.forward.dot(&through_dir);
        let ant_dir = safe_unit(ant_raw, bf.forward);
        let post_component = -distal_dir.dot(&ant_dir);
        let medial_component = distal_dir.dot(&bf.left).abs();
        if post_component > 2.0_f64.to_radians().sin() && medial_component < 0.35 {
            pose[wr_idx] =
                Landmark3D::from_vec(v + through_dir * forearm_len, pose[wr_idx].visibility);
            return true;
        }
    }

    if flex_deg < min_flex_deg || flex_deg > max_flex_deg {
        let target_deg = flex_deg.clamp(min_flex_deg, max_flex_deg);
        let fallback_perp = if through_dir.x.abs() < 0.9 {
            through_dir.cross(&Vector3::new(1.0, 0.0, 0.0))
        } else {
            through_dir.cross(&Vector3::new(0.0, 0.0, 1.0))
        };
        let perp = safe_unit(distal_dir - through_dir * cos_flex, fallback_perp);
        let rad = target_deg.to_radians();
        let new_dir = through_dir * rad.cos() + perp * rad.sin();
        pose[wr_idx] = Landmark3D::from_vec(v + new_dir * forearm_len, pose[wr_idx].visibility);
        return true;
    }
    false
}

fn median(values: &mut [f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(|a, b| a.total_cmp(b));
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        Some(values[mid])
    } else {
        Some(0.5 * (values[mid - 1] + values[mid]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn neutral_skeleton() -> [Landmark3D; 33] {
        use PoseLandmarkId::*;
        let mut p = [Landmark3D::new(0.0, 0.0, 0.0, 0.95); 33];
        p[Nose.idx()] = Landmark3D::new(0.0, -0.68, 0.0, 0.99);
        p[LeftEar.idx()] = Landmark3D::new(0.08, -0.68, 0.0, 0.96);
        p[RightEar.idx()] = Landmark3D::new(-0.08, -0.68, 0.0, 0.96);
        p[LeftHip.idx()] = Landmark3D::new(0.12, 0.0, 0.0, 0.99);
        p[RightHip.idx()] = Landmark3D::new(-0.12, 0.0, 0.0, 0.99);
        p[LeftShoulder.idx()] = Landmark3D::new(0.19, -0.48, 0.0, 0.99);
        p[RightShoulder.idx()] = Landmark3D::new(-0.19, -0.48, 0.0, 0.99);
        p[LeftElbow.idx()] = Landmark3D::new(0.19, -0.18, 0.0, 0.99);
        p[RightElbow.idx()] = Landmark3D::new(-0.19, -0.18, 0.0, 0.99);
        p[LeftWrist.idx()] = Landmark3D::new(0.19, 0.08, 0.0, 0.99);
        p[RightWrist.idx()] = Landmark3D::new(-0.19, 0.08, 0.0, 0.99);
        p[LeftKnee.idx()] = Landmark3D::new(0.12, 0.43, 0.0, 0.99);
        p[RightKnee.idx()] = Landmark3D::new(-0.12, 0.43, 0.0, 0.99);
        p[LeftAnkle.idx()] = Landmark3D::new(0.12, 0.84, 0.0, 0.99);
        p[RightAnkle.idx()] = Landmark3D::new(-0.12, 0.84, 0.0, 0.99);
        p
    }

    #[test]
    fn test_calibrate_and_preserve_rigid_bone_lengths() {
        let mut solver = IkSolver::default();
        let base = neutral_skeleton();
        let segs = solver
            .calibrate(&[base, base, base])
            .expect("calibration succeeds");
        assert!((segs.left_upper_arm - 0.30).abs() < 1e-6);
        assert!((segs.left_forearm - 0.26).abs() < 1e-6);
        assert!((segs.pelvis_width - 0.24).abs() < 1e-6);

        let mut noisy = base;
        noisy[PoseLandmarkId::LeftElbow.idx()].x += 0.14;
        noisy[PoseLandmarkId::LeftWrist.idx()].y += 0.22;
        noisy[PoseLandmarkId::RightKnee.idx()].z += 0.18;

        let res = solver.solve(&noisy);
        assert!(
            res.max_bone_error_m < 1e-4,
            "max bone error was {}",
            res.max_bone_error_m
        );
        assert!(res.residual_rms_m > 0.01);
        assert!(res.body_frame_confidence > 0.9);
    }

    #[test]
    fn test_knee_anterior_hyperextension_clamped() {
        let mut solver = IkSolver::default();
        let base = neutral_skeleton();
        solver.calibrate(&[base]).unwrap();

        // Push left ankle anteriorly in -Z (impossible forward knee bend).
        let mut hyper = base;
        hyper[PoseLandmarkId::LeftAnkle.idx()] = Landmark3D::new(0.12, 0.82, -0.15, 0.99);
        let res = solver.solve(&hyper);
        assert!(
            res.clamped_joints.contains(&"left_knee".to_string()),
            "expected left_knee hyperextension clamp, got {:?}",
            res.clamped_joints
        );
        assert!(res.max_bone_error_m < 1e-4);
        assert!(res.joint_angles.left_knee_flexion_deg < 1.0);
    }

    #[test]
    fn test_fabrik_uses_crisp_wrist_to_correct_noisy_elbow() {
        let mut solver = IkSolver::default();
        let base = neutral_skeleton();
        solver.calibrate(&[base]).unwrap();

        // Noisy elbow shifted right with moderate visibility, crisp wrist on true vertical line.
        let mut frame = base;
        frame[PoseLandmarkId::LeftElbow.idx()] = Landmark3D::new(0.31, -0.18, 0.0, 0.66);
        frame[PoseLandmarkId::LeftWrist.idx()] = Landmark3D::new(0.19, 0.08, 0.0, 0.99);

        let res = solver.solve(&frame);
        let raw_err = (frame[PoseLandmarkId::LeftElbow.idx()].x - 0.19).abs();
        let solved_err = (res.landmarks[PoseLandmarkId::LeftElbow.idx()].x - 0.19).abs();
        assert!(
            solved_err < raw_err,
            "expected FABRIK to pull elbow closer to true line: solved={solved_err:.4} raw={raw_err:.4}"
        );
        assert!(res.max_bone_error_m < 1e-4);
    }

    #[test]
    fn test_occlusion_recovery_ramps_smoothly() {
        let mut solver = IkSolver::default();
        let base = neutral_skeleton();
        solver.calibrate(&[base]).unwrap();
        let mut ts = 0.0;
        let first = solver.solve_with_ts(&base, ts);
        let prev_w = first.landmarks[PoseLandmarkId::LeftWrist.idx()].to_vec();

        // Occlude wrist for 10 frames while moving target 0.30 m laterally.
        let mut occluded = base;
        occluded[PoseLandmarkId::LeftElbow.idx()] = Landmark3D::new(0.45, -0.35, 0.0, 0.20);
        occluded[PoseLandmarkId::LeftWrist.idx()] = Landmark3D::new(0.49, -0.12, 0.0, 0.10);
        for _ in 0..10 {
            ts += 33.3;
            let _ = solver.solve_with_ts(&occluded, ts);
        }

        // Restore visibility abruptly — first recovery frame should NOT teleport > 25% of jump.
        let mut recovered = base;
        recovered[PoseLandmarkId::LeftElbow.idx()] = Landmark3D::new(0.45, -0.35, 0.0, 0.98);
        recovered[PoseLandmarkId::LeftWrist.idx()] = Landmark3D::new(0.49, -0.12, 0.0, 0.98);
        let target_w = recovered[PoseLandmarkId::LeftWrist.idx()].to_vec();
        let total_jump = (target_w - prev_w).norm();

        ts += 33.3;
        let r1 = solver.solve_with_ts(&recovered, ts);
        let step1 = (r1.landmarks[PoseLandmarkId::LeftWrist.idx()].to_vec() - prev_w).norm();
        assert!(
            step1 < total_jump * 0.30,
            "recovery snapped too fast: step1={step1:.3} total={total_jump:.3}"
        );

        // After 250ms, wrist converges smoothly toward target.
        let mut last = r1;
        for _ in 0..8 {
            ts += 33.3;
            last = solver.solve_with_ts(&recovered, ts);
        }
        let final_err =
            (last.landmarks[PoseLandmarkId::LeftWrist.idx()].to_vec() - target_w).norm();
        assert!(
            final_err < total_jump * 0.25,
            "recovery did not converge: final_err={final_err:.3}"
        );
    }

    #[test]
    fn test_elbow_max_flexion_clamped() {
        let mut solver = IkSolver::default();
        let base = neutral_skeleton();
        solver.calibrate(&[base]).unwrap();

        let mut overflex = base;
        overflex[PoseLandmarkId::LeftWrist.idx()] = Landmark3D::new(0.195, -0.44, 0.0, 0.99);
        let res = solver.solve(&overflex);
        assert!(res.clamped_joints.contains(&"left_elbow".to_string()));
        assert!(res.max_bone_error_m < 1e-4);

        let p = res.landmarks[PoseLandmarkId::LeftShoulder.idx()].to_vec();
        let v = res.landmarks[PoseLandmarkId::LeftElbow.idx()].to_vec();
        let d = res.landmarks[PoseLandmarkId::LeftWrist.idx()].to_vec();
        let flex_deg = (v - p)
            .normalize()
            .dot(&(d - v).normalize())
            .clamp(-1.0, 1.0)
            .acos()
            .to_degrees();
        assert!(flex_deg <= 155.1, "clamped elbow flex was {flex_deg}");
    }

    #[test]
    fn test_calibration_rejects_low_visibility_frames() {
        let mut solver = IkSolver::default();
        let mut bad = neutral_skeleton();
        bad[PoseLandmarkId::LeftElbow.idx()].visibility = 0.2;
        assert!(matches!(
            solver.calibrate(&[bad]),
            Err(IkError::InsufficientVisibility(_))
        ));
    }

    #[test]
    fn test_seated_upper_body_calibration_and_solve() {
        use PoseLandmarkId::*;
        let mut solver = IkSolver::default();
        let mut seated = neutral_skeleton();
        // Simulate seated webcam view: hips, knees, ankles occluded/low-vis.
        for id in [
            LeftHip, RightHip, LeftKnee, RightKnee, LeftAnkle, RightAnkle,
        ] {
            seated[id.idx()].visibility = 0.10;
            // Also inject drifting/hallucinated hip coordinates.
            seated[id.idx()].x += 0.40;
            seated[id.idx()].y -= 0.30;
        }
        // Moderate upper-body visibility (>= 0.50).
        for id in [
            LeftShoulder,
            RightShoulder,
            LeftElbow,
            RightElbow,
            LeftWrist,
            RightWrist,
        ] {
            seated[id.idx()].visibility = 0.55;
        }

        let segs = solver
            .calibrate(&[seated, seated])
            .expect("seated upper-body calibration should succeed");
        assert!((segs.shoulder_width - 0.38).abs() < 1e-6);
        assert!((segs.left_upper_arm - 0.30).abs() < 1e-6);
        assert!((segs.left_forearm - 0.26).abs() < 1e-6);
        assert!((segs.spine - 1.35 * 0.38).abs() < 1e-6);
        assert!((segs.left_thigh - 1.10 * 0.38).abs() < 1e-6);
        assert!((segs.left_shin - 1.05 * 0.38).abs() < 1e-6);

        let res = solver.solve(&seated);
        assert!(res.max_bone_error_m < 1e-4);
        // Shoulders remain anchored near raw shoulder midpoint (x ≈ 0, y ≈ -0.48),
        // not pulled toward drifted hips.
        let solved_sh_mid = 0.5
            * (res.landmarks[LeftShoulder.idx()].to_vec()
                + res.landmarks[RightShoulder.idx()].to_vec());
        assert!(solved_sh_mid.x.abs() < 1e-6);
        assert!((solved_sh_mid.y + 0.48).abs() < 1e-6);
        // Virtual pelvis is straight below shoulder_mid (+Y in MediaPipe coords).
        let solved_pelvis_mid =
            0.5 * (res.landmarks[LeftHip.idx()].to_vec() + res.landmarks[RightHip.idx()].to_vec());
        assert!(solved_pelvis_mid.x.abs() < 1e-6);
        assert!((solved_pelvis_mid.y - (solved_sh_mid.y + segs.spine)).abs() < 1e-6);
        assert!(res.body_frame_confidence > 0.4);
    }

    #[test]
    fn test_seated_low_chair_knee_does_not_snap_to_straight() {
        use PoseLandmarkId::*;
        let mut solver = IkSolver::default();
        let base = neutral_skeleton();
        solver.calibrate(&[base]).unwrap();

        // Low-chair seated pose: hip flexed 100° (thigh tilts slightly upward toward -Z/-Y),
        // shin hangs straight down (+Y), so true knee flexion is ~100° (NOT hyperextension!).
        let mut seated = base;
        let hip_y = 0.0;
        let thigh_angle = 10.0_f64.to_radians(); // 10 deg above horizontal
        let knee_l = Vector3::new(
            0.12,
            hip_y - 0.43 * thigh_angle.sin(),
            -0.43 * thigh_angle.cos(),
        );
        let ankle_l = knee_l + Vector3::new(0.0, 0.41, 0.0);
        let knee_r = Vector3::new(
            -0.12,
            hip_y - 0.43 * thigh_angle.sin(),
            -0.43 * thigh_angle.cos(),
        );
        let ankle_r = knee_r + Vector3::new(0.0, 0.41, 0.0);
        seated[LeftKnee.idx()] = Landmark3D::from_vec(knee_l, 0.99);
        seated[LeftAnkle.idx()] = Landmark3D::from_vec(ankle_l, 0.99);
        seated[RightKnee.idx()] = Landmark3D::from_vec(knee_r, 0.99);
        seated[RightAnkle.idx()] = Landmark3D::from_vec(ankle_r, 0.99);

        let res = solver.solve(&seated);
        assert!(
            !res.clamped_joints.contains(&"left_knee".to_string()),
            "seated knee falsely clamped as hyperextension: {:?}",
            res.clamped_joints
        );
        assert!(
            res.joint_angles.left_knee_flexion_deg > 85.0
                && res.joint_angles.left_knee_flexion_deg < 115.0,
            "expected ~100 deg flexion, got {}",
            res.joint_angles.left_knee_flexion_deg
        );
    }

    #[test]
    fn test_nan_landmark_fallback_zeros_visibility() {
        use PoseLandmarkId::*;
        let mut solver = IkSolver::default();
        let base = neutral_skeleton();
        solver.calibrate(&[base]).unwrap();
        let _ = solver.solve(&base);

        let mut bad = base;
        bad[LeftWrist.idx()].x = f64::NAN;
        let res = solver.solve(&bad);
        assert_eq!(res.landmarks[LeftWrist.idx()].visibility, 0.0);
        assert!(res.landmarks[LeftWrist.idx()].is_finite());
    }

    proptest! {
        #[test]
        fn prop_solve_always_finite_and_preserves_bones(
            coords in prop::collection::vec(-5.0_f64..5.0_f64, 99),
            vis in prop::collection::vec(0.0_f64..1.0_f64, 33),
        ) {
            let mut solver = IkSolver::default();
            let mut frame = [Landmark3D::default(); 33];
            for i in 0..33 {
                frame[i] = Landmark3D::new(coords[i * 3], coords[i * 3 + 1], coords[i * 3 + 2], vis[i]);
            }
            let res = solver.solve(&frame);
            prop_assert!(res.max_bone_error_m.is_finite());
            prop_assert!(res.max_bone_error_m < 1e-4);
            prop_assert!(res.residual_rms_m.is_finite());
            for lm in &res.landmarks {
                prop_assert!(lm.is_finite());
            }
        }
    }
}
