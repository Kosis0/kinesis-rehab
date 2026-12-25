import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPoseFrame, createRng, samplePersona } from '../../demo/poseSynth';
import { KinesisSessionWasm } from '../../wasm/kinesis_core_node/kinesis_core.js';

interface HandFrameResult {
  opposition_summary?: { tap_count?: number; mean_peak_speed_cm_s?: number };
  tremor_hz?: number | null;
  finger_angles_deg?: number[];
}

interface PoseFrameResult {
  telemetry: {
    primary_angle_deg: number;
    rep_count: number;
    phase?: string;
    state?: string;
  };
  max_bone_error_m: number;
  solved_landmarks: Array<{ x: number; y: number; z: number; visibility: number }>;
}

function buildSyntheticHandFrame(tsMs: number, phase01: number) {
  // 21 MediaPipe hand world landmarks (in meters); oscillate thumb tip (4) toward index tip (8)
  const pinch = 0.5 - 0.5 * Math.cos(phase01 * Math.PI * 2);
  const landmarks = Array.from({ length: 21 }, (_, idx) => ({
    x: 0.015 * Math.floor(idx / 4),
    y: -0.02 * (idx % 4),
    z: 0,
    visibility: 0.98,
  }));
  // Wrist anchored at origin
  landmarks[0] = { x: 0, y: 0, z: 0, visibility: 0.99 };
  // Thumb tip approaches index tip on pinch
  landmarks[4] = { x: 0.04 - 0.028 * pinch, y: -0.05 - 0.025 * pinch, z: 0, visibility: 0.99 };
  landmarks[8] = { x: 0.012, y: -0.075, z: 0, visibility: 0.99 };
  return {
    ts_ms: tsMs,
    handedness: 'right',
    world_landmarks: landmarks.map(({ x, y, z }) => ({ x, y, z })),
  };
}

function assertAllFinite(value: unknown, path: string): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} must be finite, got ${value}`).toBe(true);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertAllFinite(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertAllFinite(v, `${path}.${k}`);
    }
  }
}

describe('All 10 bundled protocols — WASM calibration & synthetic frame stability', () => {
  const protocolsDir = resolve(process.cwd(), 'protocols');
  const files = readdirSync(protocolsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  it('contains exactly 10 bundled protocol definitions', () => {
    expect(files).toHaveLength(10);
  });

  for (const file of files) {
    const raw = readFileSync(resolve(protocolsDir, file), 'utf8');
    const parsed = JSON.parse(raw) as { id: string; pack: string; modality: string; name: string };

    it(`calibrates and steps cleanly with zero NaNs: ${parsed.id} (${parsed.pack})`, () => {
      const session = new KinesisSessionWasm(raw);
      try {
        if (parsed.pack === 'hand_fine_motor' || parsed.modality === 'hand_fine_motor') {
          for (let frame = 0; frame < 90; frame++) {
            const tsMs = frame * 33;
            const res = session.process_hand(
              buildSyntheticHandFrame(tsMs, frame / 30),
            ) as HandFrameResult;
            assertAllFinite(res, `${parsed.id}.hand[${frame}]`);
          }
        } else {
          const rng = createRng(101);
          const neutralFrames = Array.from({ length: 5 }, (_, i) =>
            buildPoseFrame({
              tsMs: i * 33,
              protocolId: parsed.id,
              leftDeg: 0,
              rightDeg: 0,
              leanDeg: 0,
              hikeM: 0,
              kneeFlexDeg: 0,
              noiseM: 0.002,
              occludeLeftElbow: false,
              yawOffsetDeg: 0,
              rng,
            }),
          );
          const calib = session.calibrate_ik(neutralFrames.map((f) => f.world_landmarks));
          assertAllFinite(calib, `${parsed.id}.calibrate_ik`);

          let minAngle = Infinity;
          let maxAngle = -Infinity;
          let lastError = 0;

          for (let frame = 0; frame < 150; frame++) {
            const elapsedS = frame / 30;
            const sample = samplePersona('healthy', elapsedS, parsed.id);
            const pose = buildPoseFrame({
              tsMs: Math.round(elapsedS * 1000),
              protocolId: parsed.id,
              leftDeg: sample.leftDeg,
              rightDeg: sample.rightDeg,
              leanDeg: sample.leanDeg,
              hikeM: sample.hikeM,
              kneeFlexDeg: sample.kneeFlexDeg,
              noiseM: 0.003,
              occludeLeftElbow: false,
              yawOffsetDeg: 0,
              rng,
            });
            const res = session.process_pose(pose, 0.95) as PoseFrameResult;
            assertAllFinite(res.telemetry, `${parsed.id}.telemetry[${frame}]`);
            expect(res.solved_landmarks).toHaveLength(33);
            expect(res.max_bone_error_m).toBeLessThan(1e-3);
            minAngle = Math.min(minAngle, res.telemetry.primary_angle_deg);
            maxAngle = Math.max(maxAngle, res.telemetry.primary_angle_deg);
            lastError = res.max_bone_error_m;
          }

          expect(Number.isFinite(lastError)).toBe(true);
          expect(maxAngle).toBeGreaterThanOrEqual(minAngle);
        }
      } finally {
        session.free();
      }
    });
  }
});
