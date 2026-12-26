use serde::{Deserialize, Serialize};

use crate::types::{AnatomicalPlane, PoseFrame, PoseLandmarkId};

const MIN_VISIBILITY: f64 = 0.65;
const MARGIN_MIN: f64 = 0.08;
const MARGIN_MAX: f64 = 0.92;
const MAX_PLANE_YAW_ERR_DEG: f64 = 20.0;

/// Real-time pre-exercise camera setup & plane-of-motion gate output.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CalibrationReadiness {
    pub framing_ok: bool,
    pub distance_ok: bool,
    pub plane_ok: bool,
    pub lighting_ok: bool,
    pub yaw_offset_deg: f64,
    pub estimated_error_deg: f64,
    pub confidence: f64,
    pub guidance: Vec<String>,
}

/// Evaluates whether the camera framing, subject distance, scene luminance,
/// and anatomical plane-of-motion alignment are valid for reliable tracking.
pub fn evaluate_camera_readiness(
    pose: &PoseFrame,
    required_plane: AnatomicalPlane,
    required_indices: &[usize],
    mean_luma: f64,
) -> CalibrationReadiness {
    let mut guidance = Vec::new();

    // 1. Viewport framing & landmark visibility check.
    // Detect seated upper-body coronal posture: upper-body core landmarks are cleanly
    // visible inside the frame while lower-body landmarks are occluded/out-of-frame.
    let lower_body_low_vis = [
        PoseLandmarkId::LeftHip.idx(),
        PoseLandmarkId::RightHip.idx(),
        PoseLandmarkId::LeftKnee.idx(),
        PoseLandmarkId::RightKnee.idx(),
        PoseLandmarkId::LeftAnkle.idx(),
        PoseLandmarkId::RightAnkle.idx(),
    ]
    .iter()
    .any(|&idx| required_indices.contains(&idx) && pose.world_landmarks[idx].visibility < 0.45);

    let upper_body_core = [
        PoseLandmarkId::LeftShoulder.idx(),
        PoseLandmarkId::RightShoulder.idx(),
        PoseLandmarkId::LeftElbow.idx(),
        PoseLandmarkId::RightElbow.idx(),
    ];
    let is_lower_body_idx = |idx: usize| -> bool { matches!(idx, 23..=32) };
    let upper_core_framed = upper_body_core.iter().all(|&idx| {
        let p2 = pose.image_landmarks[idx];
        let lm = pose.world_landmarks[idx];
        p2.x.is_finite()
            && p2.y.is_finite()
            && (MARGIN_MIN..=MARGIN_MAX).contains(&p2.x)
            && (MARGIN_MIN..=MARGIN_MAX).contains(&p2.y)
            && lm.visibility >= 0.50
    });
    let seated_coronal = matches!(required_plane, AnatomicalPlane::Coronal)
        && lower_body_low_vis
        && upper_core_framed;

    let mut framing_ok = true;
    let mut vis_sum = 0.0;
    let mut vis_count = 0usize;
    for &idx in required_indices {
        if idx >= 33 {
            continue;
        }
        if seated_coronal && is_lower_body_idx(idx) {
            continue;
        }
        let p2 = pose.image_landmarks[idx];
        let lm = pose.world_landmarks[idx];
        let v = if lm.visibility.is_finite() {
            lm.visibility.clamp(0.0, 1.0)
        } else {
            0.0
        };
        vis_sum += v;
        vis_count += 1;
        let min_vis = if seated_coronal { 0.50 } else { MIN_VISIBILITY };
        let in_box = p2.x.is_finite()
            && p2.y.is_finite()
            && (MARGIN_MIN..=MARGIN_MAX).contains(&p2.x)
            && (MARGIN_MIN..=MARGIN_MAX).contains(&p2.y);
        if !in_box || v < min_vis {
            framing_ok = false;
        }
    }
    if !framing_ok {
        guidance.push("Step back slightly so all tracked joints remain inside the frame.".into());
    }

    let mean_vis = if vis_count > 0 {
        vis_sum / vis_count as f64
    } else {
        0.0
    };

    // 2. Normalized torso height distance heuristic (or shoulder width when seated).
    let ls2 = pose.image_landmarks[PoseLandmarkId::LeftShoulder.idx()];
    let rs2 = pose.image_landmarks[PoseLandmarkId::RightShoulder.idx()];
    let lh2 = pose.image_landmarks[PoseLandmarkId::LeftHip.idx()];
    let rh2 = pose.image_landmarks[PoseLandmarkId::RightHip.idx()];
    let torso_h = (((ls2.y + rs2.y) * 0.5) - ((lh2.y + rh2.y) * 0.5)).abs();
    let shoulder_w = (ls2.x - rs2.x).abs();
    let distance_ok = match required_plane {
        AnatomicalPlane::TabletopHand => true,
        _ if seated_coronal => shoulder_w.is_finite() && (0.14..=0.55).contains(&shoulder_w),
        _ => torso_h.is_finite() && (0.18..=0.62).contains(&torso_h),
    };
    if !distance_ok {
        if seated_coronal {
            if !shoulder_w.is_finite() || shoulder_w < 0.14 {
                guidance.push(
                    "Move slightly closer to the camera so your shoulders fill the frame.".into(),
                );
            } else {
                guidance.push("Move slightly farther back so both arms fit comfortably.".into());
            }
        } else if !torso_h.is_finite() || torso_h < 0.18 {
            guidance.push("Move slightly closer to the camera (about 1.8 to 2.5 m away).".into());
        } else {
            guidance.push("Move slightly farther back so your full torso fits comfortably.".into());
        }
    }

    // 3. Luminance check (`0..=255` mean frame brightness).
    let lighting_ok = mean_luma.is_finite() && (45.0..=225.0).contains(&mean_luma);
    if !lighting_ok {
        if !mean_luma.is_finite() {
            guidance.push("Adjust camera lighting so your body is evenly lit.".into());
        } else if mean_luma < 45.0 {
            guidance.push("Add soft front lighting so landmarks stay clear.".into());
        } else {
            guidance.push("Reduce bright backlight or glare behind you.".into());
        }
    }

    // 4. Plane-of-motion orthogonality from shoulder line in world space.
    // `yaw = 0°` means facing camera squarely (shoulders parallel to X axis).
    // `|yaw| = 90°` means standing side-on (shoulders along Z axis).
    let ls = pose.world_landmarks[PoseLandmarkId::LeftShoulder.idx()];
    let rs = pose.world_landmarks[PoseLandmarkId::RightShoulder.idx()];
    let shoulders_valid = ls.is_finite()
        && rs.is_finite()
        && ls.visibility >= 0.50
        && rs.visibility >= 0.50
        && ((ls.x - rs.x).hypot(ls.z - rs.z) >= 0.15);
    let dx = ls.x - rs.x;
    let dz = ls.z - rs.z;
    let abs_yaw_deg = if shoulders_valid {
        dz.abs().atan2(dx.abs().max(1e-6)).to_degrees()
    } else {
        match required_plane {
            AnatomicalPlane::Coronal => 90.0,
            AnatomicalPlane::Sagittal => 0.0,
            _ => 0.0,
        }
    };

    let (plane_ok, yaw_offset_deg) = match required_plane {
        AnatomicalPlane::Coronal => {
            let err = abs_yaw_deg;
            if !shoulders_valid {
                guidance
                    .push("Ensure both shoulders are clearly visible facing the camera.".into());
            } else if err > MAX_PLANE_YAW_ERR_DEG {
                guidance.push("Turn squarely to face the camera.".into());
            }
            (shoulders_valid && err <= MAX_PLANE_YAW_ERR_DEG, err)
        }
        AnatomicalPlane::Sagittal => {
            let err = (abs_yaw_deg - 90.0).abs();
            if !shoulders_valid {
                guidance.push(
                    "Ensure your shoulders are clearly visible sideways to the camera.".into(),
                );
            } else if err > MAX_PLANE_YAW_ERR_DEG {
                guidance.push("Turn sideways (90 degrees) to the camera for this drill.".into());
            }
            (shoulders_valid && err <= MAX_PLANE_YAW_ERR_DEG, err)
        }
        AnatomicalPlane::TabletopHand | AnatomicalPlane::Any3D => (true, 0.0),
    };

    // Estimate measurement uncertainty band & normalized confidence.
    let mut est_err = 2.5;
    if !plane_ok {
        est_err += (yaw_offset_deg - MAX_PLANE_YAW_ERR_DEG).max(0.0) * 0.25 + 4.0;
    }
    if mean_vis < 0.85 {
        est_err += (0.85 - mean_vis).max(0.0) * 18.0;
    }
    if !lighting_ok {
        est_err += 2.0;
    }
    est_err = est_err.clamp(2.0, 20.0);

    let mut conf = mean_vis;
    if !plane_ok {
        conf *= 0.65;
    }
    if !framing_ok {
        conf *= 0.55;
    }
    if !distance_ok {
        conf *= 0.8;
    }
    if !lighting_ok {
        conf *= 0.85;
    }

    CalibrationReadiness {
        framing_ok,
        distance_ok,
        plane_ok,
        lighting_ok,
        yaw_offset_deg,
        estimated_error_deg: est_err,
        confidence: conf.clamp(0.0, 1.0),
        guidance,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{Landmark3D, Point2};

    fn make_pose(shoulder_dx: f64, shoulder_dz: f64, vis: f64) -> PoseFrame {
        use PoseLandmarkId::*;
        let mut world = [Landmark3D::new(0.0, 0.0, 0.0, vis); 33];
        let mut img = [Point2::new(0.5, 0.5); 33];
        world[LeftShoulder.idx()] =
            Landmark3D::new(0.5 * shoulder_dx, -0.48, 0.5 * shoulder_dz, vis);
        world[RightShoulder.idx()] =
            Landmark3D::new(-0.5 * shoulder_dx, -0.48, -0.5 * shoulder_dz, vis);
        img[LeftShoulder.idx()] = Point2::new(0.42, 0.30);
        img[RightShoulder.idx()] = Point2::new(0.58, 0.30);
        img[LeftHip.idx()] = Point2::new(0.44, 0.58);
        img[RightHip.idx()] = Point2::new(0.56, 0.58);
        img[LeftElbow.idx()] = Point2::new(0.38, 0.45);
        PoseFrame {
            ts_ms: 0.0,
            world_landmarks: world,
            image_landmarks: img,
        }
    }

    #[test]
    fn test_coronal_and_sagittal_plane_gate() {
        let req = [
            PoseLandmarkId::LeftShoulder.idx(),
            PoseLandmarkId::RightShoulder.idx(),
            PoseLandmarkId::LeftHip.idx(),
            PoseLandmarkId::LeftElbow.idx(),
        ];

        let frontal = make_pose(0.38, 0.02, 0.95);
        let ok_coronal = evaluate_camera_readiness(&frontal, AnatomicalPlane::Coronal, &req, 128.0);
        assert!(ok_coronal.framing_ok);
        assert!(ok_coronal.distance_ok);
        assert!(ok_coronal.plane_ok);
        assert!(ok_coronal.lighting_ok);
        assert!(ok_coronal.estimated_error_deg <= 3.5);
        assert!(ok_coronal.confidence > 0.85);

        let bad_sag = evaluate_camera_readiness(&frontal, AnatomicalPlane::Sagittal, &req, 128.0);
        assert!(!bad_sag.plane_ok);
        assert!(bad_sag.estimated_error_deg > 10.0);

        let side_on = make_pose(0.02, 0.38, 0.95);
        let ok_sag = evaluate_camera_readiness(&side_on, AnatomicalPlane::Sagittal, &req, 128.0);
        assert!(ok_sag.plane_ok);
        assert!(ok_sag.estimated_error_deg <= 3.5);
    }

    #[test]
    fn test_low_lighting_and_out_of_frame_detected() {
        let mut p = make_pose(0.38, 0.0, 0.95);
        p.image_landmarks[PoseLandmarkId::LeftElbow.idx()] = Point2::new(0.02, 0.45);
        let res = evaluate_camera_readiness(
            &p,
            AnatomicalPlane::Coronal,
            &[PoseLandmarkId::LeftElbow.idx()],
            20.0,
        );
        assert!(!res.framing_ok);
        assert!(!res.lighting_ok);
        assert!(res.guidance.len() >= 2);
    }
}
