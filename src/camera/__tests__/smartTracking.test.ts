import { describe, expect, it } from 'vitest';
import type {
  AnatomicalJointAngles,
  CalibrationReadiness,
  Landmark3D,
  ProcessPoseResult,
} from '../../demo/types';
import type {
  OverlayPoseLandmark,
  OverlaySnapshot,
  ProcessHandResult,
  VisionFrameOutput,
} from '../../vision/types';
import {
  AutoSideDetector,
  createReactivePacerState,
  evaluateSmartFramingReadiness,
  FineMotorRepBridge,
  ReactiveVelocityPacer,
  RepFeedbackCoach,
} from '../smartTracking';
import type { PacerFsmSpec } from '../velocityPacer';

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

function makePoseResult(
  angles: Partial<AnatomicalJointAngles> = {},
  solvedLandmarks: Landmark3D[] = [],
): ProcessPoseResult {
  return {
    telemetry: {
      ts_ms: 0,
      primary_angle_deg: 20,
      secondary_angle_deg: null,
      fsm_state: 'idle',
      rep_count: 0,
      hold_progress: 0,
      last_rep_ldlj: null,
      last_rep_lsi_pct: null,
      last_rep_dtw_score: null,
      fatigue_warning: false,
      active_compensations: [],
      confidence: 0.95,
      cues: [],
    },
    completed_rep: null,
    max_bone_error_m: 0.001,
    clamped_joints: [],
    joint_angles: {
      left_shoulder_abduction_deg: 12,
      right_shoulder_abduction_deg: 12,
      left_shoulder_flexion_deg: 10,
      right_shoulder_flexion_deg: 10,
      left_elbow_flexion_deg: 15,
      right_elbow_flexion_deg: 15,
      left_knee_flexion_deg: 85,
      right_knee_flexion_deg: 85,
      trunk_lateral_tilt_deg: 1,
      trunk_forward_tilt_deg: 2,
      ...angles,
    },
    solved_landmarks: solvedLandmarks,
  };
}

function makeHipLandmarks(leftAbductDeg: number, rightAbductDeg: number): Landmark3D[] {
  const lm: Landmark3D[] = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility: 0.95,
  }));
  const lRad = (leftAbductDeg * Math.PI) / 180;
  const rRad = (rightAbductDeg * Math.PI) / 180;
  // Shoulders straight above hips
  lm[11] = { x: 0.15, y: -0.5, z: 0, visibility: 0.95 };
  lm[12] = { x: -0.15, y: -0.5, z: 0, visibility: 0.95 };
  // Hips at y = 0
  lm[23] = { x: 0.1, y: 0, z: 0, visibility: 0.95 };
  lm[24] = { x: -0.1, y: 0, z: 0, visibility: 0.95 };
  // Knees abducted laterally in coronal XY (+y is downward)
  lm[25] = { x: 0.1 + Math.sin(lRad) * 0.45, y: Math.cos(lRad) * 0.45, z: 0, visibility: 0.95 };
  lm[26] = { x: -0.1 - Math.sin(rRad) * 0.45, y: Math.cos(rRad) * 0.45, z: 0, visibility: 0.95 };
  return lm;
}

function makeHandResult(opts: {
  tapCount?: number;
  correctSequenceTaps?: number;
  fingerTotalCurlDeg?: number;
  thumbTotalCurlDeg?: number;
}): ProcessHandResult {
  const fingerCurl = opts.fingerTotalCurlDeg ?? 24;
  const thumbCurl = opts.thumbTotalCurlDeg ?? fingerCurl;
  const split = (total: number) => ({
    mcp_deg: total / 3,
    pip_deg: total / 3,
    dip_deg: total / 3,
  });
  return {
    curls: [
      split(thumbCurl),
      split(fingerCurl),
      split(fingerCurl),
      split(fingerCurl),
      split(fingerCurl),
    ],
    enslaving_index: 0.1,
    tap_finger: null,
    opposition_summary: {
      tap_count: opts.tapCount ?? 0,
      correct_sequence_taps: opts.correctSequenceTaps ?? 0,
      accuracy_pct: 100,
      iti_mean_ms: 320,
      iti_cv_pct: 8,
      fatigue_slope_ms_per_tap: 0,
      mean_opening_ratio: 0.85,
      aperture_fatigue_slope: 0,
    },
    gesture: null,
  };
}

function makeFramingOutput(opts: {
  lSh?: Partial<OverlayPoseLandmark>;
  rSh?: Partial<OverlayPoseLandmark>;
  lEl?: Partial<OverlayPoseLandmark>;
  rEl?: Partial<OverlayPoseLandmark>;
  lHip?: Partial<OverlayPoseLandmark>;
  rHip?: Partial<OverlayPoseLandmark>;
  readiness?: Partial<CalibrationReadiness> | null;
  hasHand?: boolean;
  hasPose?: boolean;
}): VisionFrameOutput {
  const lm: OverlayPoseLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 0.9,
  }));
  lm[11] = { x: 0.38, y: 0.42, visibility: 0.92, ...opts.lSh };
  lm[12] = { x: 0.62, y: 0.42, visibility: 0.92, ...opts.rSh };
  lm[13] = { x: 0.34, y: 0.65, visibility: 0.88, ...opts.lEl };
  lm[14] = { x: 0.66, y: 0.65, visibility: 0.88, ...opts.rEl };
  lm[23] = { x: 0.42, y: 0.88, visibility: 0.9, ...opts.lHip };
  lm[24] = { x: 0.58, y: 0.88, visibility: 0.9, ...opts.rHip };

  const defaultReadiness: CalibrationReadiness = {
    framing_ok: true,
    distance_ok: true,
    plane_ok: true,
    lighting_ok: true,
    yaw_offset_deg: 2,
    estimated_error_deg: 1.5,
    confidence: 0.95,
    guidance: [],
  };

  return {
    tsMs: 1000,
    modality: 'full_body',
    provider: 'mediapipe_lite',
    poseResult: null,
    readiness:
      opts.readiness === null
        ? null
        : {
            ...defaultReadiness,
            ...opts.readiness,
          },
    hands: opts.hasHand
      ? [{ handedness: 'right', result: makeHandResult({}) }]
      : [],
    postureMetrics: null,
    lowerBodyMetrics: null,
    overlay: {
      pose: opts.hasPose === false ? null : { imageLandmarks: lm },
      hands: opts.hasHand
        ? [{ handedness: 'right', imageLandmarks: [{ x: 0.5, y: 0.5 }] }]
        : [],
    },
    metrics: {
      inferenceMs: 12,
      wasmMs: 1,
      totalMs: 13,
      droppedFrames: 0,
      processedFrames: 10,
      fps: 30,
      poseHz: 30,
      handsHz: 0,
      meanLuma: 128,
      thermal: {
        emaLatencyMs: 13,
        tier: 'lite',
        resolutionIndex: 0,
        resolution: { width: 640, height: 480, label: '640×480' },
        throttled: false,
        highLatencyDurationMs: 0,
        delegate: 'GPU',
      },
      contextLostCount: 0,
      bitmapsClosed: 10,
      masksClosed: 0,
      modelsVerified: true,
    },
    completedRep: null,
    gestureEvent: null,
  };
}

// ---------------------------------------------------------------------------
// 1. AutoSideDetector Tests
// ---------------------------------------------------------------------------

describe('AutoSideDetector', () => {
  it('switches from left to right when right leads by >= 18 deg for >= 450 ms', () => {
    const detector = new AutoSideDetector();
    const res = makePoseResult({
      left_shoulder_abduction_deg: 15,
      right_shoulder_abduction_deg: 55, // leads by 40 deg
    });

    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', res, 1000)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', res, 1449)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', res, 1450)).toBe('right');
  });

  it('requires continuous lead without dropping below 18 deg', () => {
    const detector = new AutoSideDetector();
    const strongLead = makePoseResult({
      left_shoulder_abduction_deg: 15,
      right_shoulder_abduction_deg: 33, // exact 18 deg threshold
    });
    const weakLead = makePoseResult({
      left_shoulder_abduction_deg: 15,
      right_shoulder_abduction_deg: 32.5, // 17.5 deg (< 18)
    });

    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', strongLead, 1000)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', strongLead, 1300)).toBeNull();
    // Brief drop resets the 450 ms timer
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', weakLead, 1350)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', strongLead, 1400)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', strongLead, 1800)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', strongLead, 1850)).toBe('right');
  });

  it('enforces a 2500 ms cooldown between side switches and clears on reset()', () => {
    const detector = new AutoSideDetector();
    const rightLead = makePoseResult({
      left_shoulder_abduction_deg: 12,
      right_shoulder_abduction_deg: 50,
    });
    const leftLead = makePoseResult({
      left_shoulder_abduction_deg: 55,
      right_shoulder_abduction_deg: 12,
    });

    // Switch to right at t = 1450
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', rightLead, 1000)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', rightLead, 1450)).toBe('right');

    // Within 2500 ms cooldown (until 3950 ms), cannot switch back to left
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'right', leftLead, 2000)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'right', leftLead, 3900)).toBeNull();

    // After cooldown expires at 3950 ms, needs full 450 ms sustained lead -> switches at 4400 ms
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'right', leftLead, 3950)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'right', leftLead, 4399)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'right', leftLead, 4400)).toBe('left');

    // reset() clears cooldown immediately
    detector.reset();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', rightLead, 4500)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'left', rightLead, 4950)).toBe('right');
  });

  it('ignores non-bilateral protocols, bilateral active side, and neuro_bilateral_arm_raise', () => {
    const detector = new AutoSideDetector();
    const res = makePoseResult({
      left_shoulder_abduction_deg: 10,
      right_shoulder_abduction_deg: 90,
    });

    expect(detector.evaluate('ortho_shoulder_abduction', false, 'left', res, 1000)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', false, 'left', res, 2000)).toBeNull();

    expect(detector.evaluate('ortho_shoulder_abduction', true, 'bilateral', res, 1000)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_abduction', true, 'bilateral', res, 2000)).toBeNull();

    expect(detector.evaluate('neuro_bilateral_arm_raise', true, 'left', res, 1000)).toBeNull();
    expect(detector.evaluate('neuro_bilateral_arm_raise', true, 'left', res, 2000)).toBeNull();
  });

  it('tracks shoulder flexion, seated knee extension, and hip abduction landmark fallback', () => {
    const detector = new AutoSideDetector();

    // Shoulder flexion
    const flexRes = makePoseResult({
      left_shoulder_flexion_deg: 12,
      right_shoulder_flexion_deg: 65,
    });
    expect(detector.evaluate('ortho_shoulder_flexion', true, 'left', flexRes, 0)).toBeNull();
    expect(detector.evaluate('ortho_shoulder_flexion', true, 'left', flexRes, 500)).toBe('right');

    // Seated knee extension: WASM flexion drops toward 15 deg when extending straight, vs 85 deg seated
    detector.reset();
    const kneeRes = makePoseResult({
      left_knee_flexion_deg: 85, // seated rest -> 95 deg extension
      right_knee_flexion_deg: 20, // actively extending -> 160 deg extension (leads by 65 deg)
    });
    expect(detector.evaluate('ortho_seated_knee_extension', true, 'left', kneeRes, 0)).toBeNull();
    expect(detector.evaluate('ortho_seated_knee_extension', true, 'left', kneeRes, 500)).toBe('right');

    // Hip abduction via solved_landmarks
    detector.reset();
    const hipRes = makePoseResult({}, makeHipLandmarks(5, 38));
    expect(detector.evaluate('ortho_hip_abduction', true, 'left', hipRes, 0)).toBeNull();
    expect(detector.evaluate('ortho_hip_abduction', true, 'left', hipRes, 500)).toBe('right');

    // Hip abduction via overlay landmarks fallback when solved_landmarks is empty
    detector.reset();
    const emptySolvedHipRes = makePoseResult({}, []);
    const hipOverlay: OverlaySnapshot = {
      pose: {
        imageLandmarks: makeHipLandmarks(40, 6).map((p) => ({
          x: p.x,
          y: p.y,
          visibility: p.visibility,
        })),
      },
      hands: [],
    };
    expect(
      detector.evaluate('ortho_hip_abduction', true, 'right', emptySolvedHipRes, 0, hipOverlay),
    ).toBeNull();
    expect(
      detector.evaluate('ortho_hip_abduction', true, 'right', emptySolvedHipRes, 500, hipOverlay),
    ).toBe('left');
  });

  it('handles process_pose_fast payloads with undefined joint_angles & solved_landmarks without throwing', () => {
    const detector = new AutoSideDetector();

    // Simulate WASM `process_pose_fast` which omits `joint_angles` and `solved_landmarks`
    const makeFastPoseResult = (
      primaryDeg = 15,
      secondaryDeg: number | null = null,
    ): ProcessPoseResult =>
      ({
        telemetry: {
          ts_ms: 0,
          primary_angle_deg: primaryDeg,
          secondary_angle_deg: secondaryDeg,
          fsm_state: 'idle',
          rep_count: 0,
          hold_progress: 0,
          last_rep_ldlj: null,
          last_rep_lsi_pct: null,
          last_rep_dtw_score: null,
          fatigue_warning: false,
          active_compensations: [],
          confidence: 0.95,
          cues: [],
        },
        completed_rep: null,
        max_bone_error_m: 0.001,
        clamped_joints: [],
      }) as unknown as ProcessPoseResult;

    const makeShoulderOverlay = (
      leftArmDeg: number,
      rightArmDeg: number,
      hipVis = 0.95,
    ): OverlaySnapshot => {
      const lm: OverlayPoseLandmark[] = Array.from({ length: 33 }, () => ({
        x: 0.5,
        y: 0.5,
        visibility: 0.95,
      }));
      const lRad = (leftArmDeg * Math.PI) / 180;
      const rRad = (rightArmDeg * Math.PI) / 180;
      lm[11] = { x: 0.4, y: 0.35, visibility: 0.95 };
      lm[12] = { x: 0.6, y: 0.35, visibility: 0.95 };
      lm[13] = { x: 0.4 - Math.sin(lRad) * 0.2, y: 0.35 + Math.cos(lRad) * 0.2, visibility: 0.95 };
      lm[14] = { x: 0.6 + Math.sin(rRad) * 0.2, y: 0.35 + Math.cos(rRad) * 0.2, visibility: 0.95 };
      lm[23] = { x: 0.42, y: 0.72, visibility: hipVis };
      lm[24] = { x: 0.58, y: 0.72, visibility: hipVis };
      return { pose: { imageLandmarks: lm }, hands: [] };
    };

    // 1. No overlay & no secondary_angle_deg -> returns null safely without throwing
    expect(() =>
      detector.evaluate('ortho_shoulder_abduction', true, 'left', makeFastPoseResult(), 0, null),
    ).not.toThrow();
    expect(
      detector.evaluate('ortho_shoulder_abduction', true, 'left', makeFastPoseResult(), 500, null),
    ).toBeNull();

    // 2. Shoulder abduction via overlay landmarks (standing)
    const fastRes = makeFastPoseResult();
    const shOverlay = makeShoulderOverlay(12, 85, 0.95);
    expect(
      detector.evaluate('ortho_shoulder_abduction', true, 'left', fastRes, 1000, shOverlay),
    ).toBeNull();
    expect(
      detector.evaluate('ortho_shoulder_abduction', true, 'left', fastRes, 1450, shOverlay),
    ).toBe('right');

    // 3. Shoulder flexion via overlay landmarks while seated (occluded hips < 0.45)
    detector.reset();
    const seatedFlexOverlay = makeShoulderOverlay(90, 10, 0.1);
    expect(
      detector.evaluate('ortho_shoulder_flexion', true, 'right', fastRes, 0, seatedFlexOverlay),
    ).toBeNull();
    expect(
      detector.evaluate('ortho_shoulder_flexion', true, 'right', fastRes, 500, seatedFlexOverlay),
    ).toBe('left');

    // 4. Seated knee extension via overlay landmarks (left bent ~90 deg, right straight ~170 deg)
    detector.reset();
    const kneeLm: OverlayPoseLandmark[] = Array.from({ length: 33 }, () => ({
      x: 0.5,
      y: 0.5,
      visibility: 0.95,
    }));
    // Left knee bent 90 deg: hip(0.3, 0.5) -> knee(0.5, 0.5) -> ankle(0.5, 0.75)
    kneeLm[23] = { x: 0.3, y: 0.5, visibility: 0.95 };
    kneeLm[25] = { x: 0.5, y: 0.5, visibility: 0.95 };
    kneeLm[27] = { x: 0.5, y: 0.75, visibility: 0.95 };
    // Right knee extended ~175 deg: hip(0.3, 0.52) -> knee(0.5, 0.52) -> ankle(0.75, 0.54)
    kneeLm[24] = { x: 0.3, y: 0.52, visibility: 0.95 };
    kneeLm[26] = { x: 0.5, y: 0.52, visibility: 0.95 };
    kneeLm[28] = { x: 0.75, y: 0.54, visibility: 0.95 };
    const kneeOverlay: OverlaySnapshot = { pose: { imageLandmarks: kneeLm }, hands: [] };

    expect(
      detector.evaluate('ortho_seated_knee_extension', true, 'left', fastRes, 0, kneeOverlay),
    ).toBeNull();
    expect(
      detector.evaluate('ortho_seated_knee_extension', true, 'left', fastRes, 500, kneeOverlay),
    ).toBe('right');

    // 5. Hip abduction via overlay landmarks on fast-path
    detector.reset();
    const hipOverlay: OverlaySnapshot = {
      pose: {
        imageLandmarks: makeHipLandmarks(5, 42).map((p) => ({
          x: p.x,
          y: p.y,
          visibility: p.visibility,
        })),
      },
      hands: [],
    };
    expect(
      detector.evaluate('ortho_hip_abduction', true, 'left', fastRes, 0, hipOverlay),
    ).toBeNull();
    expect(
      detector.evaluate('ortho_hip_abduction', true, 'left', fastRes, 500, hipOverlay),
    ).toBe('right');

    // 6. Telemetry primary/secondary angle fallback when overlay is absent
    detector.reset();
    const fastWithSecondary = makeFastPoseResult(15, 72);
    expect(
      detector.evaluate('ortho_shoulder_abduction', true, 'left', fastWithSecondary, 0, null),
    ).toBeNull();
    expect(
      detector.evaluate('ortho_shoulder_abduction', true, 'left', fastWithSecondary, 500, null),
    ).toBe('right');
  });
});

// ---------------------------------------------------------------------------
// 2. RepFeedbackCoach Tests
// ---------------------------------------------------------------------------

describe('RepFeedbackCoach', () => {
  it('diagnoses short_rom when peak falls more than 10 deg below target', () => {
    const coach = new RepFeedbackCoach();
    // Lift above restDeg + 15 (25 + 15 = 40)
    expect(
      coach.update({
        fsmState: 'ascending',
        angleDeg: 50,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 1000,
      }),
    ).toBeNull();
    // Peak at 98 (< 120 - 10 = 110)
    expect(
      coach.update({
        fsmState: 'ascending',
        angleDeg: 98,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 2200,
      }),
    ).toBeNull();
    // Return to idle without completing rep
    const diag = coach.update({
      fsmState: 'idle',
      angleDeg: 22,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 3200,
    });
    expect(diag).toEqual({
      code: 'short_rom',
      message: 'Almost there — lift a little closer to the glowing target.',
      shortPill: 'Lift slightly higher',
    });
  });

  it('diagnoses short_hold when peak reaches target zone but holdProgress < 0.85', () => {
    const coach = new RepFeedbackCoach();
    coach.update({
      fsmState: 'ascending',
      angleDeg: 60,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 1000,
    });
    coach.update({
      fsmState: 'holding',
      angleDeg: 118,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0.55,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 2500,
    });
    const diag = coach.update({
      fsmState: 'idle',
      angleDeg: 20,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 4000,
    });
    expect(diag).toEqual({
      code: 'short_hold',
      message: 'Great height — hold steady at the top just a touch longer.',
      shortPill: 'Hold a touch longer',
    });
  });

  it('diagnoses too_fast when peak and hold are reached but total duration < minRepMs', () => {
    const coach = new RepFeedbackCoach();
    coach.update({
      fsmState: 'ascending',
      angleDeg: 50,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 1000,
    });
    coach.update({
      fsmState: 'holding',
      angleDeg: 122,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0.92,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 1600,
    });
    const diag = coach.update({
      fsmState: 'idle',
      angleDeg: 22,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 2100, // 1100 ms < 1500 ms
    });
    expect(diag).toEqual({
      code: 'too_fast',
      message: 'Nice reach — move a little slower so every rep counts.',
      shortPill: 'Slow down slightly',
    });
  });

  it('suppresses feedback on completed reps, minor rest fidgets, and during 4000 ms cooldown', () => {
    const coach = new RepFeedbackCoach();

    // 1. Minor fidget below restDeg + 15 -> null
    coach.update({
      fsmState: 'ascending',
      angleDeg: 38,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 100,
    });
    expect(
      coach.update({
        fsmState: 'idle',
        angleDeg: 22,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 500,
      }),
    ).toBeNull();

    // 2. Completed rep (even when completedRep fires on descending before idle) -> null
    coach.update({
      fsmState: 'ascending',
      angleDeg: 55,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 1000,
    });
    coach.update({
      fsmState: 'descending',
      angleDeg: 40,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: true,
      nowMs: 3000,
    });
    expect(
      coach.update({
        fsmState: 'idle',
        angleDeg: 20,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 3200,
      }),
    ).toBeNull();

    // 3. Failed attempt triggers diagnosis, then 4000 ms cooldown suppresses immediate repeat
    coach.update({
      fsmState: 'ascending',
      angleDeg: 65,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 4000,
    });
    expect(
      coach.update({
        fsmState: 'idle',
        angleDeg: 20,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 5000,
      })?.code,
    ).toBe('short_rom');

    // Attempt ending at 8500 ms (3500 ms since 5000 < 4000 ms) -> suppressed
    coach.update({
      fsmState: 'ascending',
      angleDeg: 65,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 7500,
    });
    expect(
      coach.update({
        fsmState: 'idle',
        angleDeg: 20,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 8500,
      }),
    ).toBeNull();

    // Attempt ending at 9100 ms (4100 ms since 5000 >= 4000 ms) -> fires again
    coach.update({
      fsmState: 'ascending',
      angleDeg: 65,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 8700,
    });
    expect(
      coach.update({
        fsmState: 'idle',
        angleDeg: 20,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 9100,
      })?.code,
    ).toBe('short_rom');

    // reset() clears cooldown immediately
    coach.reset();
    coach.update({
      fsmState: 'ascending',
      angleDeg: 65,
      targetDeg: 120,
      restDeg: 25,
      holdProgress: 0,
      minRepMs: 1500,
      completedRep: false,
      nowMs: 9200,
    });
    expect(
      coach.update({
        fsmState: 'idle',
        angleDeg: 20,
        targetDeg: 120,
        restDeg: 25,
        holdProgress: 0,
        minRepMs: 1500,
        completedRep: false,
        nowMs: 9500,
      })?.code,
    ).toBe('short_rom');
  });
});

// ---------------------------------------------------------------------------
// 3. ReactiveVelocityPacer Tests
// ---------------------------------------------------------------------------

describe('ReactiveVelocityPacer', () => {
  const FSM: PacerFsmSpec = {
    rest_max_deg: 20,
    target_deg: 120,
    hold_ms: 1500,
    target_concentric_s: 2.0,
    target_eccentric_s: 2.5,
  };

  it('waits patiently at rest until the user initiates a lift', () => {
    const pacer = new ReactiveVelocityPacer();
    const s0 = pacer.update(0, FSM, 120, 18, 'idle');
    const s1 = pacer.update(10_000, FSM, 120, 25, 'idle'); // below rest + 10 (30)

    expect(s0.waitingForUser).toBe(true);
    expect(s0.phase).toBe('rest');
    expect(s0.label).toBe('Lift when ready');
    expect(s0.targetAngleDeg).toBe(20);

    expect(s1.waitingForUser).toBe(true);
    expect(s1.targetAngleDeg).toBe(20);
  });

  it('guides concentric -> hold -> eccentric via minimum-jerk then returns to waiting', () => {
    const pacer = new ReactiveVelocityPacer();

    // User initiates lift at t = 5000 via actualAngleDeg >= restDeg + 10 (30)
    const start = pacer.update(5000, FSM, 120, 32, 'ascending');
    expect(start.waitingForUser).toBe(false);
    expect(start.phase).toBe('concentric');
    expect(start.targetAngleDeg).toBeCloseTo(20, 3);

    // Mid concentric (t = 6000 -> 1.0s / 2.0s => minJerk(0.5) = 0.5 => 70 deg)
    const midConc = pacer.update(6000, FSM, 120, 70, 'ascending');
    expect(midConc.phase).toBe('concentric');
    expect(midConc.targetAngleDeg).toBeCloseTo(70, 3);
    expect(midConc.sync).toBe('on_pace');

    // Hold phase (t = 7500 -> 2.5s; conc=2.0, hold=1.5 -> 2.0..3.5s)
    const hold = pacer.update(7500, FSM, 120, 118, 'holding');
    expect(hold.phase).toBe('hold');
    expect(hold.targetAngleDeg).toBeCloseTo(120, 3);
    expect(hold.sync).toBe('hold_steady');

    // Mid eccentric (t = 9750 -> 4.75s; ecc starts at 3.5s, len 2.5s -> progress 0.5 => 70 deg)
    const midEcc = pacer.update(9750, FSM, 120, 40, 'descending');
    expect(midEcc.phase).toBe('eccentric');
    expect(midEcc.targetAngleDeg).toBeCloseTo(70, 3);
    expect(midEcc.sync).toBe('eccentric_rush');

    // Cycle finishes at 5000 + 6000 = 11000 ms -> waits patiently again
    const done = pacer.update(11_000, FSM, 120, 20, 'idle');
    expect(done.waitingForUser).toBe(true);
    expect(done.phase).toBe('rest');
    expect(done.label).toBe('Lift when ready');
    expect(done.targetAngleDeg).toBe(20);
  });

  it('does not prematurely re-trigger if user is still finishing a slow descent', () => {
    const pacer = new ReactiveVelocityPacer();
    // Trigger via fsmState === 'ascending'
    pacer.update(0, FSM, 120, 22, 'ascending');
    // Cycle finishes at 6000 ms while user is still at 35 deg descending
    const finished = pacer.update(6000, FSM, 120, 35, 'descending');
    expect(finished.waitingForUser).toBe(true);

    // Next frame still descending at 32 deg -> stays waiting!
    const stillDescending = pacer.update(6200, FSM, 120, 32, 'descending');
    expect(stillDescending.waitingForUser).toBe(true);

    // User returns to rest (22 deg) -> still waiting
    const rested = pacer.update(6500, FSM, 120, 22, 'idle');
    expect(rested.waitingForUser).toBe(true);

    // User lifts again (35 deg) -> smoothly starts rep 2!
    const rep2 = pacer.update(7000, FSM, 120, 35, 'ascending');
    expect(rep2.waitingForUser).toBe(false);
    expect(rep2.phase).toBe('concentric');
  });

  it('supports zero-allocation out scratch buffer and reset()', () => {
    const pacer = new ReactiveVelocityPacer();
    const scratch = createReactivePacerState();

    const ref1 = pacer.update(0, FSM, 120, 35, 'ascending', scratch);
    expect(ref1).toBe(scratch);
    expect(scratch.waitingForUser).toBe(false);

    pacer.reset();
    const ref2 = pacer.update(500, FSM, 120, 20, 'idle', scratch);
    expect(ref2).toBe(scratch);
    expect(scratch.waitingForUser).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. FineMotorRepBridge Tests
// ---------------------------------------------------------------------------

describe('FineMotorRepBridge', () => {
  it('counts 1 rep per 4 new correct_sequence_taps on hand_thumb_opposition', () => {
    const bridge = new FineMotorRepBridge();

    expect(bridge.update('hand_thumb_opposition', null, 0).phase).toBe('idle');

    const t1 = bridge.update(
      'hand_thumb_opposition',
      makeHandResult({ tapCount: 1, correctSequenceTaps: 1 }),
      300,
    );
    expect(t1.completedRep).toBe(false);
    expect(t1.phase).toBe('ascending');
    expect(t1.progress01).toBeCloseTo(0.25, 3);

    const t3 = bridge.update(
      'hand_thumb_opposition',
      makeHandResult({ tapCount: 3, correctSequenceTaps: 3 }),
      900,
    );
    expect(t3.completedRep).toBe(false);
    expect(t3.progress01).toBeCloseTo(0.75, 3);

    const t4 = bridge.update(
      'hand_thumb_opposition',
      makeHandResult({ tapCount: 4, correctSequenceTaps: 4 }),
      1200,
    );
    expect(t4.completedRep).toBe(true);
    expect(t4.progress01).toBe(1);

    // Next 4 taps (5..8) -> second rep at 8
    const t6 = bridge.update(
      'hand_thumb_opposition',
      makeHandResult({ tapCount: 6, correctSequenceTaps: 6 }),
      1800,
    );
    expect(t6.completedRep).toBe(false);
    expect(t6.progress01).toBeCloseTo(0.5, 3);

    const t8 = bridge.update(
      'hand_thumb_opposition',
      makeHandResult({ tapCount: 8, correctSequenceTaps: 8 }),
      2400,
    );
    expect(t8.completedRep).toBe(true);
  });

  it('does not falsely complete an opposition rep from out-of-order taps alone', () => {
    const bridge = new FineMotorRepBridge();

    expect(
      bridge.update(
        'hand_thumb_opposition',
        makeHandResult({ tapCount: 3, correctSequenceTaps: 1 }),
        500,
      ).completedRep,
    ).toBe(false);

    expect(
      bridge.update(
        'hand_thumb_opposition',
        makeHandResult({ tapCount: 4, correctSequenceTaps: 2 }),
        800,
      ).completedRep,
    ).toBe(false);

    expect(
      bridge.update(
        'hand_thumb_opposition',
        makeHandResult({ tapCount: 6, correctSequenceTaps: 4 }),
        1200,
      ).completedRep,
    ).toBe(true);
  });

  it('counts grip extension reps when curl crosses > 135 deg closed then < 65 deg open in >= 600 ms', () => {
    const bridge = new FineMotorRepBridge();

    // Open at rest
    const r0 = bridge.update(
      'hand_grip_extension',
      makeHandResult({ fingerTotalCurlDeg: 30 }),
      0,
    );
    expect(r0.completedRep).toBe(false);
    expect(r0.phase).toBe('idle');

    // Closing mid-way
    const r1 = bridge.update(
      'hand_grip_extension',
      makeHandResult({ fingerTotalCurlDeg: 100 }),
      200,
    );
    expect(r1.completedRep).toBe(false);
    expect(r1.phase).toBe('ascending');
    expect(r1.progress01).toBeCloseTo(0.5, 2);

    // Closed fist (> 135 deg) even with relaxed thumb
    const r2 = bridge.update(
      'hand_grip_extension',
      makeHandResult({ fingerTotalCurlDeg: 150, thumbTotalCurlDeg: 45 }),
      450,
    );
    expect(r2.completedRep).toBe(false);
    expect(r2.phase).toBe('holding');
    expect(r2.progress01).toBe(1);

    // Opening mid-way
    const r3 = bridge.update(
      'hand_grip_extension',
      makeHandResult({ fingerTotalCurlDeg: 95 }),
      700,
    );
    expect(r3.completedRep).toBe(false);
    expect(r3.phase).toBe('descending');

    // Fully open (< 65 deg) at t = 900 ms (700 ms since close started at 200 >= 600 ms)
    const r4 = bridge.update(
      'hand_grip_extension',
      makeHandResult({ fingerTotalCurlDeg: 35 }),
      900,
    );
    expect(r4.completedRep).toBe(true);
    expect(r4.phase).toBe('idle');
    expect(r4.progress01).toBe(1);
  });

  it('rejects grip extension cycles shorter than 600 ms and resets cleanly', () => {
    const bridge = new FineMotorRepBridge();

    bridge.update('hand_grip_extension', makeHandResult({ fingerTotalCurlDeg: 155 }), 1000);
    const tooFast = bridge.update(
      'hand_grip_extension',
      makeHandResult({ fingerTotalCurlDeg: 30 }),
      1450, // 450 ms < 600 ms
    );
    expect(tooFast.completedRep).toBe(false);
    expect(tooFast.phase).toBe('idle');

    bridge.reset();
    bridge.update('hand_grip_extension', makeHandResult({ fingerTotalCurlDeg: 155 }), 2000);
    const valid = bridge.update(
      'hand_grip_extension',
      makeHandResult({ fingerTotalCurlDeg: 30 }),
      2600, // exact 600 ms
    );
    expect(valid.completedRep).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. evaluateSmartFramingReadiness Tests
// ---------------------------------------------------------------------------

describe('evaluateSmartFramingReadiness', () => {
  it('handles null output and fine_motor hand readiness', () => {
    const emptyPose = evaluateSmartFramingReadiness('full_body', null, 'auto');
    expect(emptyPose.isReady).toBe(false);
    expect(emptyPose.detectedSeated).toBe(false);

    const noHand = evaluateSmartFramingReadiness(
      'fine_motor',
      makeFramingOutput({ hasHand: false }),
      'auto',
    );
    expect(noHand.isReady).toBe(false);

    const withHand = evaluateSmartFramingReadiness(
      'fine_motor',
      makeFramingOutput({ hasHand: true }),
      'seated_desk',
    );
    expect(withHand.isReady).toBe(true);
    expect(withHand.detectedSeated).toBe(true);
  });

  it('auto-detects seated desk posture when shoulders >= 0.55 and hips < 0.45 without blocking on missing hips or distance', () => {
    const seatedAtDesk = makeFramingOutput({
      lSh: { x: 0.36, y: 0.42, visibility: 0.85 },
      rSh: { x: 0.64, y: 0.42, visibility: 0.88 },
      lEl: { x: 0.32, y: 0.68, visibility: 0.72 },
      rEl: { x: 0.68, y: 0.68, visibility: 0.74 },
      lHip: { x: 0.42, y: 0.96, visibility: 0.15 },
      rHip: { x: 0.58, y: 0.96, visibility: 0.2 },
      readiness: {
        framing_ok: false,
        distance_ok: false,
        lighting_ok: true,
        guidance: ['Step back slightly so all tracked joints remain inside the frame.'],
      },
    });

    const autoRes = evaluateSmartFramingReadiness('full_body', seatedAtDesk, 'auto');
    expect(autoRes.detectedSeated).toBe(true);
    expect(autoRes.isReady).toBe(true);

    // Explicit seated_desk mode also confirms readiness
    const explicitSeated = evaluateSmartFramingReadiness('full_body', seatedAtDesk, 'seated_desk');
    expect(explicitSeated.detectedSeated).toBe(true);
    expect(explicitSeated.isReady).toBe(true);

    // Standing mode enforces strict distance/framing checks
    const standingRes = evaluateSmartFramingReadiness('full_body', seatedAtDesk, 'standing');
    expect(standingRes.detectedSeated).toBe(false);
    expect(standingRes.isReady).toBe(false);

    // Balance (lower-body) modality in auto mode does NOT bypass framing for occluded hips
    const balanceRes = evaluateSmartFramingReadiness('balance', seatedAtDesk, 'auto');
    expect(balanceRes.detectedSeated).toBe(false);
    expect(balanceRes.isReady).toBe(false);
  });

  it('still guides seated users when lighting is poor, elbows are cut off, or shoulders are off-center', () => {
    const darkSeated = makeFramingOutput({
      lHip: { visibility: 0.1 },
      rHip: { visibility: 0.1 },
      readiness: { lighting_ok: false, framing_ok: false, distance_ok: false },
    });
    expect(evaluateSmartFramingReadiness('full_body', darkSeated, 'seated_desk').isReady).toBe(
      false,
    );

    const noElbowsSeated = makeFramingOutput({
      lEl: { visibility: 0.1 },
      rEl: { visibility: 0.1 },
      lHip: { visibility: 0.1 },
      rHip: { visibility: 0.1 },
      readiness: { lighting_ok: true, framing_ok: false, distance_ok: false },
    });
    const noElbowsRes = evaluateSmartFramingReadiness('full_body', noElbowsSeated, 'seated_desk');
    expect(noElbowsRes.isReady).toBe(false);
    expect(noElbowsRes.detectedSeated).toBe(true);

    const offCenterSeated = makeFramingOutput({
      lSh: { x: 0.08, y: 0.42, visibility: 0.9 },
      rSh: { x: 0.28, y: 0.42, visibility: 0.9 },
      lHip: { visibility: 0.1 },
      rHip: { visibility: 0.1 },
      readiness: { lighting_ok: true, framing_ok: false, distance_ok: false },
    });
    const offCenterMirrored = evaluateSmartFramingReadiness('full_body', offCenterSeated, 'seated_desk', undefined, true);
    expect(offCenterMirrored.isReady).toBe(false);
    expect(offCenterMirrored.guidanceText.toLowerCase()).toContain('left');

    const offCenterRes = evaluateSmartFramingReadiness('full_body', offCenterSeated, 'seated_desk', undefined, false);
    expect(offCenterRes.isReady).toBe(false);
    expect(offCenterRes.guidanceText.toLowerCase()).toContain('right');
  });
});
