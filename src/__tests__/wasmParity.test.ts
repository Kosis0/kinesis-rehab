import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KinesisSessionWasm,
  check_red_flags,
  compute_ldlj_wasm,
  evaluate_joint_angle,
  version,
} from '../wasm/kinesis_core_node/kinesis_core.js';

describe('kinesis-core WASM parity', () => {
  it('exports workspace crate version', () => {
    expect(version()).toBe('0.1.0');
  });

  it('matches exact analytical joint angles across planes', () => {
    const rightAngle = evaluate_joint_angle(0, 1, 0, 0, 0, 0, 1, 0, 0, 'coronal_xy');
    expect(Math.abs(rightAngle - 90)).toBeLessThan(1e-5);

    const straight = evaluate_joint_angle(0, 1, 0, 0, 0, 0, 0, -1, 0, 'full_3d');
    expect(Math.abs(straight - 180)).toBeLessThan(1e-5);

    const sagittal = evaluate_joint_angle(0, 1, 0, 0, 0, 0, 0, 0, 1, 'sagittal_zy');
    expect(Math.abs(sagittal - 90)).toBeLessThan(1e-5);
  });

  it('preserves LDLJ clinical sign invariant (smoother > jerky)', () => {
    const n = 60;
    const times = new Float64Array(n);
    const smoothV = new Float64Array(n);
    const jerkyV = new Float64Array(n);
    const durS = (n - 1) * 33.3 * 0.001;

    for (let i = 0; i < n; i++) {
      times[i] = i * 33.3;
      const u = (times[i]! * 0.001) / durS;
      const base = (90 * 30 * u ** 2 * (1 - u) ** 2) / 1.875;
      smoothV[i] = base;
      jerkyV[i] = base + 22 * Math.sin(i * 1.1) + 14 * Math.cos(i * 2.3);
    }

    const lSmooth = compute_ldlj_wasm(times, smoothV);
    const lJerky = compute_ldlj_wasm(times, jerkyV);
    expect(lSmooth).toBeDefined();
    expect(lJerky).toBeDefined();
    expect(lSmooth!).toBeLessThan(0);
    expect(lSmooth!).toBeGreaterThan(lJerky!);
  });

  it('evaluates red-flag screen via WASM', () => {
    const clear = check_red_flags({
      chest_pain_or_shortness_of_breath: false,
      severe_dizziness_or_vertigo: false,
      sharp_radiating_pain_or_new_numbness: false,
      acute_swelling_or_joint_locking: false,
    });
    expect(clear).toBe('Clear');

    const held = check_red_flags({
      chest_pain_or_shortness_of_breath: false,
      severe_dizziness_or_vertigo: true,
      sharp_radiating_pain_or_new_numbness: false,
      acute_swelling_or_joint_locking: false,
    }) as { HoldAndConsultClinician: { reasons: string[] } };
    expect(held.HoldAndConsultClinician.reasons.length).toBe(1);
  });

  it('runs stateful KinesisSessionWasm with side mirroring and camera readiness', () => {
    const protocolJson = readFileSync(
      resolve(process.cwd(), 'protocols/ortho_shoulder_abduction.json'),
      'utf8',
    );
    const session = new KinesisSessionWasm(protocolJson);
    session.set_active_side('right');
    session.set_target_rom_override(90);

    const world = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
    world[11] = { x: 0.19, y: -0.48, z: 0, visibility: 0.99 };
    world[12] = { x: -0.19, y: -0.48, z: 0, visibility: 0.99 };
    world[23] = { x: 0.12, y: 0, z: 0, visibility: 0.99 };
    world[24] = { x: -0.12, y: 0, z: 0, visibility: 0.99 };
    world[13] = { x: 0.19, y: -0.18, z: 0, visibility: 0.99 };
    world[15] = { x: 0.19, y: 0.08, z: 0, visibility: 0.99 };
    // Right arm abducted ~90 deg
    world[14] = { x: -0.49, y: -0.48, z: 0, visibility: 0.99 };
    world[16] = { x: -0.75, y: -0.48, z: 0, visibility: 0.99 };
    world[25] = { x: 0.12, y: 0.43, z: 0, visibility: 0.99 };
    world[26] = { x: -0.12, y: 0.43, z: 0, visibility: 0.99 };
    world[27] = { x: 0.12, y: 0.84, z: 0, visibility: 0.99 };
    world[28] = { x: -0.12, y: 0.84, z: 0, visibility: 0.99 };
    world[0] = { x: 0, y: -0.68, z: 0, visibility: 0.99 };

    const image = Array.from({ length: 33 }, (_, i) => {
      const lm = world[i]!;
      return { x: 0.5 + lm.x * 0.45, y: 0.55 + lm.y * 0.45 };
    });

    const readiness = session.evaluate_camera_readiness(
      { ts_ms: 0, world_landmarks: world, image_landmarks: image },
      128,
    ) as { plane_ok: boolean; lighting_ok: boolean };
    expect(readiness.plane_ok).toBe(true);
    expect(readiness.lighting_ok).toBe(true);

    const res = session.process_pose(
      { ts_ms: 0, world_landmarks: world, image_landmarks: image },
      0.95,
    ) as {
      telemetry: { primary_angle_deg: number; rep_count: number };
      max_bone_error_m: number;
      joint_angles: { right_shoulder_abduction_deg: number };
      solved_landmarks: Array<{ x: number; y: number; z: number; visibility: number }>;
    };

    expect(res.max_bone_error_m).toBeLessThan(1e-4);
    expect(res.solved_landmarks.length).toBe(33);
    expect(Math.abs(res.telemetry.primary_angle_deg - 90)).toBeLessThan(10);
    expect(Math.abs(res.joint_angles.right_shoulder_abduction_deg - 90)).toBeLessThan(10);
    expect(res.telemetry.rep_count).toBe(0);

    session.free();
  });

  it('guards huge timestamp jumps in compute_ldlj_wasm without OOM and checks lower-body readiness', () => {
    const huge = new Float64Array([0, 33, 66, 100, 1e10]);
    const vel = new Float64Array([0, 10, 20, 10, 0]);
    expect(compute_ldlj_wasm(huge, vel)).toBeUndefined();

    const kneeProto = readFileSync(
      resolve(process.cwd(), 'protocols/ortho_seated_knee_extension.json'),
      'utf8',
    );
    const session = new KinesisSessionWasm(kneeProto);
    const world = new Float64Array(33 * 4);
    const img = new Float64Array(33 * 2);
    for (let i = 0; i < 33; i++) {
      world[i * 4 + 3] = 0.99;
      img[i * 2] = 0.5;
      img[i * 2 + 1] = 0.5;
    }
    // Shoulders side-on (valid sagittal)
    world[11 * 4 + 2] = 0.19;
    world[12 * 4 + 2] = -0.19;
    // Push ankle off-screen to prove lower-body readiness now actually checks ankles!
    img[27 * 2 + 1] = 0.98;
    const readiness = session.evaluate_camera_readiness_fast(0, world, img, 128) as {
      framing_ok: boolean;
      plane_ok: boolean;
    };
    expect(readiness.plane_ok).toBe(true);
    expect(readiness.framing_ok).toBe(false);

    // process_pose_fast sanitizes NaN confidence
    const poseFast = session.process_pose_fast(33, world, img, Number.NaN) as {
      telemetry: { confidence: number };
    };
    expect(Number.isFinite(poseFast.telemetry.confidence)).toBe(true);
    expect(poseFast.telemetry.confidence).toBe(0);

    session.free();
  });
});
