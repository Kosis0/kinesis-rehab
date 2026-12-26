use kinesis_core::{
    estimate_tremor_band, BiomechanicsEngine, CompensationType, ExerciseProtocol,
    ThumbOppositionTracker,
};
use kinesis_ik::IkSolver;
use kinesis_sim::{
    generate_shoulder_abduction_stream, generate_thumb_opposition_stream, generate_tremor_stream,
    ClinicalPersona,
};

fn shoulder_protocol() -> ExerciseProtocol {
    ExerciseProtocol::from_json(include_str!(
        "../../../protocols/ortho_shoulder_abduction.json"
    ))
    .unwrap()
}

#[test]
fn test_clean_shoulder_abduction_mae() {
    let (frames, truth) =
        generate_shoulder_abduction_stream(ClinicalPersona::HealthyBaseline, 42, 3, 30.0, 0.0, 0.0);
    let mut ik = IkSolver::default();
    let cal_frames: Vec<_> = frames.iter().take(5).map(|f| f.world_landmarks).collect();
    ik.calibrate(&cal_frames).unwrap();

    let mut engine = BiomechanicsEngine::new(shoulder_protocol());
    let mut err_sum = 0.0;
    let mut reps = Vec::new();
    for (mut f, gt) in frames.into_iter().zip(truth) {
        let solved = ik.solve(&f.world_landmarks);
        assert!(solved.max_bone_error_m < 1e-4);
        f.world_landmarks = solved.landmarks;
        let (tel, rep) = engine.update(&f, 0.95);
        err_sum += (tel.primary_angle_deg - gt).abs();
        if let Some(r) = rep {
            reps.push(r);
        }
    }

    let mae = err_sum / engine_sample_count(3, 30.0);
    assert!(mae <= 2.0, "expected MAE <= 2.0 deg, got {mae:.3} deg");
    assert_eq!(reps.len(), 3, "expected exactly 3 reps");
    for r in &reps {
        assert!(
            r.compensations.is_empty(),
            "unexpected compensations in healthy baseline: {:?}",
            r.compensations
        );
        assert!(
            r.trajectory_quality.quality_score_0_100 >= 75.0,
            "unexpected low DTW score: {}",
            r.trajectory_quality.quality_score_0_100
        );
    }
}

fn engine_sample_count(reps: u32, fps: f64) -> f64 {
    let total_s = 0.6 + reps as f64 * (2.0 + 1.6 + 2.2 + 0.6);
    (total_s * fps).round()
}

#[test]
fn test_noisy_occluded_no_false_reps() {
    let (frames, _) = generate_shoulder_abduction_stream(
        ClinicalPersona::HealthyBaseline,
        1337,
        3,
        30.0,
        0.015,
        0.10,
    );
    let mut ik = IkSolver::default();
    let mut engine = BiomechanicsEngine::new(shoulder_protocol());
    for mut f in frames {
        let solved = ik.solve(&f.world_landmarks);
        assert!(solved.max_bone_error_m < 1e-4);
        f.world_landmarks = solved.landmarks;
        engine.update(&f, 0.85);
    }
    assert!(
        engine.rep_count() <= 3,
        "noise/occlusion caused false extra reps: {}",
        engine.rep_count()
    );
    assert!(
        engine.rep_count() >= 2,
        "expected most real reps to survive noise, got {}",
        engine.rep_count()
    );
}

#[test]
fn test_post_stroke_ldlj_and_torso_lean() {
    let run = |persona| {
        let (frames, _) = generate_shoulder_abduction_stream(persona, 7, 2, 30.0, 0.0, 0.0);
        let mut engine = BiomechanicsEngine::new(shoulder_protocol());
        let mut reps = Vec::new();
        for f in frames {
            if let (_, Some(r)) = engine.update(&f, 0.95) {
                reps.push(r);
            }
        }
        reps
    };

    let healthy = run(ClinicalPersona::HealthyBaseline);
    let stroke = run(ClinicalPersona::PostStrokeHemiparesis);
    assert_eq!(healthy.len(), 2);
    assert_eq!(stroke.len(), 2);

    let h_ldlj = healthy[0].ldlj_smoothness.unwrap();
    let s_ldlj = stroke[0].ldlj_smoothness.unwrap();
    assert!(
        s_ldlj < h_ldlj,
        "expected stroke LDLJ ({s_ldlj:.3}) < healthy LDLJ ({h_ldlj:.3})"
    );
    assert!(
        stroke[0]
            .compensations
            .contains(&CompensationType::TorsoLateralLean),
        "expected torso lateral lean detected in post-stroke persona"
    );
}

#[test]
fn test_frozen_shoulder_hike() {
    let (frames, _) =
        generate_shoulder_abduction_stream(ClinicalPersona::FrozenShoulder, 9, 2, 30.0, 0.0, 0.0);
    let mut engine = BiomechanicsEngine::new(shoulder_protocol());
    let mut reps = Vec::new();
    for f in frames {
        if let (_, Some(r)) = engine.update(&f, 0.95) {
            reps.push(r);
        }
    }
    assert_eq!(reps.len(), 2);
    assert!(
        reps[0]
            .compensations
            .contains(&CompensationType::ShoulderHike),
        "expected shoulder hike compensation in frozen shoulder persona"
    );
    assert!(reps[0].peak_rom_deg < 120.0);
}

#[test]
fn test_thumb_opposition_and_fatigue_slope() {
    let frames = generate_thumb_opposition_stream(ClinicalPersona::ArthritisHand, 2, 30.0);
    let mut tracker = ThumbOppositionTracker::default();
    for f in &frames {
        tracker.update(f);
    }
    let summary = tracker.summary();
    assert_eq!(summary.tap_count, 8);
    assert!((summary.accuracy_pct - 100.0).abs() < 1e-6);
    assert!(
        summary.fatigue_slope_ms_per_tap > 0.0,
        "expected slowing/positive fatigue slope for arthritis persona"
    );
}

#[test]
fn test_tremor_frequency_recovery() {
    let (times, pos) = generate_tremor_stream(6.0, 4.0, 60.0, 99);
    let res = estimate_tremor_band(&times, &pos).expect("tremor FFT succeeds");
    assert!(!res.is_diagnostic);
    assert!(
        (5.0..=7.0).contains(&res.dominant_freq_hz),
        "expected ~6.0 Hz peak, got {} Hz",
        res.dominant_freq_hz
    );
    assert!(res.band_power_ratio_4_12hz > 0.5);
}

#[test]
fn test_tremor_30hz_short_window_no_scaling_error() {
    // Regression test: 30 FPS × 2.5s = 76 samples < WIN_N (128).
    // Previously divided bin frequencies by `fs=30` instead of `fs_actual`, reporting ~3.5 Hz.
    let (times, pos) = generate_tremor_stream(6.0, 2.5, 30.0, 123);
    let res = estimate_tremor_band(&times, &pos).expect("30 Hz 2.5s tremor FFT succeeds");
    assert!(
        (5.0..=7.0).contains(&res.dominant_freq_hz),
        "expected ~6.0 Hz peak at 30Hz/2.5s, got {} Hz",
        res.dominant_freq_hz
    );
    assert!(res.band_power_ratio_4_12hz > 0.4);
}

#[test]
fn test_unilateral_shoulder_emits_no_bogus_lsi() {
    let (frames, _) =
        generate_shoulder_abduction_stream(ClinicalPersona::HealthyBaseline, 42, 2, 30.0, 0.0, 0.0);
    let mut engine = BiomechanicsEngine::new(shoulder_protocol());
    let mut reps = Vec::new();
    for f in frames {
        if let (_, Some(r)) = engine.update(&f, 0.95) {
            reps.push(r);
        }
    }
    assert_eq!(reps.len(), 2);
    for r in &reps {
        assert!(
            r.lsi_pct.is_none(),
            "unilateral rep must not emit bogus LSI against resting limb: {:?}",
            r.lsi_pct
        );
    }
}

#[test]
fn test_hip_abduction_and_cervical_reset_protocols_do_not_deadlock() {
    use kinesis_core::{Point2, PoseFrame};
    use kinesis_ik::{Landmark3D, PoseLandmarkId::*};

    // 1. Standing Hip Abduction (deviation_from_straight): 0° at rest -> 40° abducted -> 0°
    let hip_proto =
        ExerciseProtocol::from_json(include_str!("../../../protocols/ortho_hip_abduction.json"))
            .unwrap();
    let mut hip_eng = BiomechanicsEngine::new(hip_proto);
    let mut hip_reps = 0;
    for i in 0..180 {
        let t_ms = i as f64 * 33.3;
        let phase = if i < 20 {
            0.0
        } else if i < 60 {
            (i - 20) as f64 / 40.0
        } else if i < 110 {
            1.0
        } else if i < 150 {
            1.0 - (i - 110) as f64 / 40.0
        } else {
            0.0
        };
        let ang = (phase * 42.0).to_radians();
        let mut w = [Landmark3D::new(0.0, 0.0, 0.0, 0.99); 33];
        w[LeftShoulder.idx()] = Landmark3D::new(0.19, -0.48, 0.0, 0.99);
        w[RightShoulder.idx()] = Landmark3D::new(-0.19, -0.48, 0.0, 0.99);
        w[LeftHip.idx()] = Landmark3D::new(0.12, 0.0, 0.0, 0.99);
        w[RightHip.idx()] = Landmark3D::new(-0.12, 0.0, 0.0, 0.99);
        w[LeftKnee.idx()] = Landmark3D::new(0.12 + 0.43 * ang.sin(), 0.43 * ang.cos(), 0.0, 0.99);
        w[RightKnee.idx()] = Landmark3D::new(-0.12, 0.43, 0.0, 0.99);
        let f = PoseFrame {
            ts_ms: t_ms,
            world_landmarks: w,
            image_landmarks: [Point2::new(0.5, 0.5); 33],
        };
        if hip_eng.update(&f, 0.95).1.is_some() {
            hip_reps += 1;
        }
    }
    assert_eq!(
        hip_reps, 1,
        "ortho_hip_abduction must complete 1 rep cleanly"
    );

    // 2. Cervical Posture Reset (craniovertebral): 42° forward head -> 62° tall tuck -> 42°
    let cerv_proto = ExerciseProtocol::from_json(include_str!(
        "../../../protocols/posture_cervical_reset.json"
    ))
    .unwrap();
    let mut cerv_eng = BiomechanicsEngine::new(cerv_proto);
    let mut cerv_reps = 0;
    for i in 0..220 {
        let t_ms = i as f64 * 33.3;
        let phase = if i < 20 {
            0.0
        } else if i < 60 {
            (i - 20) as f64 / 40.0
        } else if i < 150 {
            1.0
        } else if i < 190 {
            1.0 - (i - 150) as f64 / 40.0
        } else {
            0.0
        };
        let cva = (42.0 + phase * 22.0).to_radians();
        let mut w = [Landmark3D::new(0.0, 0.0, 0.0, 0.99); 33];
        w[LeftShoulder.idx()] = Landmark3D::new(0.0, -0.48, 0.18, 0.99);
        w[RightShoulder.idx()] = Landmark3D::new(0.0, -0.48, -0.18, 0.99);
        w[LeftHip.idx()] = Landmark3D::new(0.0, 0.0, 0.12, 0.99);
        w[RightHip.idx()] = Landmark3D::new(0.0, 0.0, -0.12, 0.99);
        let neck_len = 0.22;
        w[LeftEar.idx()] = Landmark3D::new(
            neck_len * cva.cos(),
            -0.48 - neck_len * cva.sin(),
            0.18,
            0.99,
        );
        w[Nose.idx()] = Landmark3D::new(w[LeftEar.idx()].x + 0.10, w[LeftEar.idx()].y, 0.0, 0.99);
        let f = PoseFrame {
            ts_ms: t_ms,
            world_landmarks: w,
            image_landmarks: [Point2::new(0.5, 0.5); 33],
        };
        if cerv_eng.update(&f, 0.95).1.is_some() {
            cerv_reps += 1;
        }
    }
    assert_eq!(
        cerv_reps, 1,
        "posture_cervical_reset must complete 1 rep cleanly"
    );
}

#[test]
fn test_sagittal_sit_to_stand_no_false_knee_valgus() {
    use kinesis_core::{Point2, PoseFrame};
    use kinesis_ik::{Landmark3D, PoseLandmarkId::*};
    let sts_proto =
        ExerciseProtocol::from_json(include_str!("../../../protocols/balance_sit_to_stand.json"))
            .unwrap();
    let mut eng = BiomechanicsEngine::new(sts_proto);
    // Sideways (sagittal) seated knee at 90° flexion in world XY — must NOT trigger knee_valgus.
    for i in 0..40 {
        let mut w = [Landmark3D::new(0.0, 0.0, 0.0, 0.99); 33];
        w[LeftShoulder.idx()] = Landmark3D::new(0.0, -0.48, 0.19, 0.99);
        w[RightShoulder.idx()] = Landmark3D::new(0.0, -0.48, -0.19, 0.99);
        w[LeftHip.idx()] = Landmark3D::new(0.0, 0.0, 0.12, 0.99);
        w[RightHip.idx()] = Landmark3D::new(0.0, 0.0, -0.12, 0.99);
        w[LeftKnee.idx()] = Landmark3D::new(0.43, 0.0, 0.12, 0.99);
        w[LeftAnkle.idx()] = Landmark3D::new(0.43, 0.41, 0.12, 0.99);
        w[RightKnee.idx()] = Landmark3D::new(0.43, 0.0, -0.12, 0.99);
        w[RightAnkle.idx()] = Landmark3D::new(0.43, 0.41, -0.12, 0.99);
        let f = PoseFrame {
            ts_ms: i as f64 * 33.3,
            world_landmarks: w,
            image_landmarks: [Point2::new(0.5, 0.5); 33],
        };
        let (tel, _) = eng.update(&f, 0.95);
        assert!(
            !tel.active_compensations.iter().any(|c| c == "KneeValgus"),
            "sagittal 90° knee flexion falsely triggered KneeValgus: {:?}",
            tel.active_compensations
        );
    }
}

#[test]
fn test_resample_uniform_rejects_huge_timestamp_jump() {
    let times = [0.0, 33.0, 66.0, 100.0, 1e10];
    let vals = [0.0, 10.0, 20.0, 30.0, 40.0];
    assert!(kinesis_core::resample_uniform(&times, &vals, 30.0).is_none());
}
