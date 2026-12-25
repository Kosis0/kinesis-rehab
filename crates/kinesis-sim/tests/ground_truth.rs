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
