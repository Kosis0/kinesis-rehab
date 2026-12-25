use std::f64::consts::PI;

use kinesis_core::{HandFrame, Handedness, Point2, Point3, PoseFrame};
use kinesis_ik::{Landmark3D, PoseLandmarkId};

use crate::personas::ClinicalPersona;
use crate::rng::SplitMix64;

#[inline]
fn min_jerk(t: f64) -> f64 {
    let u = t.clamp(0.0, 1.0);
    10.0 * u.powi(3) - 15.0 * u.powi(4) + 6.0 * u.powi(5)
}

/// Generates a mathematically consistent 3D coronal shoulder-abduction stream
/// along with the exact ground-truth abduction angles (`deg`) per frame.
pub fn generate_shoulder_abduction_stream(
    persona: ClinicalPersona,
    seed: u64,
    reps: u32,
    fps: f64,
    noise_m: f64,
    dropout_rate: f64,
) -> (Vec<PoseFrame>, Vec<f64>) {
    use PoseLandmarkId::*;

    let mut rng = SplitMix64::new(seed);
    let dt_ms = 1000.0 / fps.max(10.0);

    let (peak_deg, hike_m, lean_deg, jerk_amp_deg, eccentric_s) = match persona {
        ClinicalPersona::FrozenShoulder => (108.0, 0.095, 3.0, 0.6, 2.2),
        ClinicalPersona::PostStrokeHemiparesis => (118.0, 0.02, 16.5, 6.5, 2.2),
        ClinicalPersona::AcutePainOnset => (112.0, 0.06, 10.0, 2.5, 1.4),
        _ => (126.0, 0.0, 0.0, 0.0, 2.2),
    };
    let rest_deg = 12.0;
    let ascent_s = 2.0;
    let hold_s = 1.6;
    let pause_s = 0.6;
    let rep_s = ascent_s + hold_s + eccentric_s + pause_s;
    let total_s = pause_s + reps as f64 * rep_s;
    let frames_n = (total_s * fps.max(10.0)).round() as usize;

    let mut frames = Vec::with_capacity(frames_n);
    let mut truth = Vec::with_capacity(frames_n);

    for i in 0..frames_n {
        let ts_ms = i as f64 * dt_ms;
        let t_s = ts_ms * 0.001;

        let local_t = if t_s < pause_s {
            -1.0
        } else {
            (t_s - pause_s) % rep_s
        };

        let (frac, is_moving) = if local_t < 0.0 {
            (0.0, false)
        } else if local_t < ascent_s {
            (min_jerk(local_t / ascent_s), true)
        } else if local_t < ascent_s + hold_s {
            (1.0, false)
        } else if local_t < ascent_s + hold_s + eccentric_s {
            (
                1.0 - min_jerk((local_t - ascent_s - hold_s) / eccentric_s),
                true,
            )
        } else {
            (0.0, false)
        };

        let jerk_perturbation = if is_moving && jerk_amp_deg > 0.0 {
            jerk_amp_deg * (2.0 * PI * 3.1 * t_s).sin()
                + 0.5 * jerk_amp_deg * (2.0 * PI * 5.2 * t_s).cos()
        } else {
            0.0
        };

        let true_deg =
            (rest_deg + frac * (peak_deg - rest_deg) + jerk_perturbation).clamp(0.0, 180.0);
        let rad = true_deg.to_radians();

        let lean_rad = (frac * lean_deg).to_radians();
        let hike = frac * hike_m;

        // Torso midpoint at pelvis `(0, 0, 0)`, spine length = 0.48 m.
        let spine_len = 0.48;
        let sh_mid_x = -spine_len * lean_rad.sin();
        let sh_mid_y = -spine_len * lean_rad.cos();

        // Rotate shoulder axis rigidly with torso lateral lean so pure lean never fakes shoulder hike.
        let perp_x = lean_rad.cos();
        let perp_y = -lean_rad.sin();
        let spine_up_x = -lean_rad.sin();
        let spine_up_y = -lean_rad.cos();
        let ls_base = (
            sh_mid_x + 0.19 * perp_x + hike * spine_up_x,
            sh_mid_y + 0.19 * perp_y + hike * spine_up_y,
            0.0,
        );
        let rs_base = (sh_mid_x - 0.19 * perp_x, sh_mid_y - 0.19 * perp_y, 0.0);

        // Left arm abducts outward in coronal XY plane relative to the vertical torso axis.
        let upper = 0.30;
        let fore = 0.26;
        let le_x = ls_base.0 + upper * rad.sin();
        let le_y = ls_base.1 + upper * rad.cos();
        let lw_x = le_x + fore * rad.sin();
        let lw_y = le_y + fore * rad.cos();

        // Right arm raises symmetrically for HealthyBaseline, lower for hemiparesis.
        let right_rad = if matches!(persona, ClinicalPersona::PostStrokeHemiparesis) {
            (rest_deg + frac * 116.0).to_radians()
        } else {
            rad
        };
        let re_x = rs_base.0 - upper * right_rad.sin();
        let re_y = rs_base.1 + upper * right_rad.cos();
        let rw_x = re_x - fore * right_rad.sin();
        let rw_y = re_y + fore * right_rad.cos();

        let mut world = [Landmark3D::new(0.0, 0.0, 0.0, 0.96); 33];
        world[Nose.idx()] = Landmark3D::new(sh_mid_x, sh_mid_y - 0.20, 0.0, 0.98);
        world[LeftEar.idx()] = Landmark3D::new(sh_mid_x + 0.08, sh_mid_y - 0.20, 0.0, 0.96);
        world[RightEar.idx()] = Landmark3D::new(sh_mid_x - 0.08, sh_mid_y - 0.20, 0.0, 0.96);
        world[LeftHip.idx()] = Landmark3D::new(0.12, 0.0, 0.0, 0.98);
        world[RightHip.idx()] = Landmark3D::new(-0.12, 0.0, 0.0, 0.98);
        world[LeftShoulder.idx()] = Landmark3D::new(ls_base.0, ls_base.1, ls_base.2, 0.98);
        world[RightShoulder.idx()] = Landmark3D::new(rs_base.0, rs_base.1, rs_base.2, 0.98);
        world[LeftElbow.idx()] = Landmark3D::new(le_x, le_y, 0.0, 0.96);
        world[RightElbow.idx()] = Landmark3D::new(re_x, re_y, 0.0, 0.96);
        world[LeftWrist.idx()] = Landmark3D::new(lw_x, lw_y, 0.0, 0.96);
        world[RightWrist.idx()] = Landmark3D::new(rw_x, rw_y, 0.0, 0.96);
        world[LeftKnee.idx()] = Landmark3D::new(0.12, 0.43, 0.0, 0.97);
        world[RightKnee.idx()] = Landmark3D::new(-0.12, 0.43, 0.0, 0.97);
        world[LeftAnkle.idx()] = Landmark3D::new(0.12, 0.84, 0.0, 0.96);
        world[RightAnkle.idx()] = Landmark3D::new(-0.12, 0.84, 0.0, 0.96);

        // Compute exact reference angle with same anatomical definition (hip -> shoulder -> elbow).
        let exact_deg = kinesis_core::compute_joint_angle_deg(
            Point3::from_landmark(world[LeftHip.idx()]),
            Point3::from_landmark(world[LeftShoulder.idx()]),
            Point3::from_landmark(world[LeftElbow.idx()]),
            kinesis_core::ProjectionPlane::CoronalXy,
        );

        // Inject Gaussian landmark noise and random occlusion spike dropouts.
        if noise_m > 0.0 || dropout_rate > 0.0 {
            for lm in &mut world {
                if noise_m > 0.0 {
                    lm.x += rng.next_gaussian(0.0, noise_m);
                    lm.y += rng.next_gaussian(0.0, noise_m);
                    lm.z += rng.next_gaussian(0.0, noise_m);
                }
            }
            if dropout_rate > 0.0 && rng.next_f64() < dropout_rate {
                world[LeftElbow.idx()].x += rng.next_gaussian(0.0, 0.45);
                world[LeftElbow.idx()].y += rng.next_gaussian(0.0, 0.45);
                world[LeftElbow.idx()].visibility = 0.25;
                world[LeftWrist.idx()].visibility = 0.20;
            }
        }

        // Map world meters -> normalized image frame `[0.08..0.92]` centered at `(0.5, 0.56)`.
        let mut image = [Point2::new(0.5, 0.5); 33];
        for (j, lm) in world.iter().enumerate() {
            image[j] = Point2::new(
                (0.5 + lm.x * 0.55).clamp(0.02, 0.98),
                (0.56 + lm.y * 0.55).clamp(0.02, 0.98),
            );
        }

        frames.push(PoseFrame {
            ts_ms,
            world_landmarks: world,
            image_landmarks: image,
        });
        truth.push(exact_deg);
    }

    (frames, truth)
}

/// Generates a sequential thumb-to-finger opposition hand stream (index -> middle -> ring -> pinky).
pub fn generate_thumb_opposition_stream(
    persona: ClinicalPersona,
    cycles: usize,
    fps: f64,
) -> Vec<HandFrame> {
    let dt_ms = 1000.0 / fps.max(10.0);
    let tap_period_ms = match persona {
        ClinicalPersona::ArthritisHand => 850.0,
        _ => 480.0,
    };
    let touch_dur_ms = 160.0;
    let total_taps = cycles * 4;
    let mut out = Vec::new();
    let tip_indices = [8usize, 12, 16, 20];

    let mut ts = 0.0;
    for tap_i in 0..total_taps {
        let fatigue_extra = if matches!(persona, ClinicalPersona::ArthritisHand) {
            tap_i as f64 * 25.0
        } else {
            0.0
        };
        let period = tap_period_ms + fatigue_extra;
        let target_tip = tip_indices[tap_i % 4];
        let steps = (period / dt_ms).round().max(4.0) as usize;

        for s in 0..steps {
            let phase_ms = s as f64 * dt_ms;
            let mut lm = [Point3::new(0.0, 0.0, 0.0); 21];
            // Wrist at origin; palm width from index MCP (5) to pinky MCP (17) = 0.08 m.
            lm[5] = Point3::new(-0.04, 0.08, 0.0);
            lm[9] = Point3::new(-0.01, 0.085, 0.0);
            lm[13] = Point3::new(0.015, 0.082, 0.0);
            lm[17] = Point3::new(0.04, 0.075, 0.0);

            // Spread fingertips apart by default.
            lm[8] = Point3::new(-0.045, 0.16, 0.0);
            lm[12] = Point3::new(-0.01, 0.17, 0.0);
            lm[16] = Point3::new(0.02, 0.16, 0.0);
            lm[20] = Point3::new(0.05, 0.145, 0.0);

            if phase_ms < touch_dur_ms {
                let p = lm[target_tip];
                lm[4] = Point3::new(p.x + 0.005, p.y - 0.005, 0.0);
            } else {
                lm[4] = Point3::new(-0.10, 0.05, 0.0);
            }

            out.push(HandFrame {
                ts_ms: ts,
                handedness: Handedness::Right,
                world_landmarks: lm,
            });
            ts += dt_ms;
        }
    }
    out
}

/// Generates a synthetic sinusoidal tremor series (`freq_hz`) over `duration_s`.
pub fn generate_tremor_stream(
    freq_hz: f64,
    duration_s: f64,
    fps: f64,
    seed: u64,
) -> (Vec<f64>, Vec<f64>) {
    let mut rng = SplitMix64::new(seed);
    let n = (duration_s * fps).round() as usize;
    let dt_ms = 1000.0 / fps;
    let mut times = Vec::with_capacity(n);
    let mut pos = Vec::with_capacity(n);
    for i in 0..n {
        let t_ms = i as f64 * dt_ms;
        let t_s = t_ms * 0.001;
        let y = 0.008 * (2.0 * PI * freq_hz * t_s).sin() + rng.next_gaussian(0.0, 0.0008);
        times.push(t_ms);
        pos.push(y);
    }
    (times, pos)
}
