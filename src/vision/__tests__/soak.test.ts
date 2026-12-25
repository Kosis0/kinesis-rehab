import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Landmark3D, PoseFrame } from '../../demo/types';
import { KinesisSessionWasm } from '../../wasm/kinesis_core_node/kinesis_core.js';
import type {
  ClosableBitmap,
  ClosableResource,
  OverlayPose,
  VisionDelegate,
  VisionProvider,
  VisionTier,
  VisionWorkerResponse,
} from '../types';
import { VisionWorkerPipeline, type WasmSessionLike } from '../workerPipeline';

const SHOULDER_PROTOCOL_JSON = readFileSync(
  resolve(process.cwd(), 'protocols/ortho_shoulder_abduction.json'),
  'utf8',
);

const SOAK_FRAMES = 54_000; // 30 minutes equivalent at 30 FPS

function makeBasePose(): { pose: PoseFrame; overlay: OverlayPose } {
  const world: Landmark3D[] = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility: 0.96,
  }));
  world[0] = { x: 0, y: -0.68, z: -0.04, visibility: 0.96 };
  world[7] = { x: 0.08, y: -0.68, z: 0.0, visibility: 0.96 };
  world[8] = { x: -0.08, y: -0.68, z: 0.0, visibility: 0.96 };
  world[11] = { x: 0.19, y: -0.48, z: 0, visibility: 0.96 };
  world[12] = { x: -0.19, y: -0.48, z: 0, visibility: 0.96 };
  world[13] = { x: 0.25, y: -0.18, z: 0, visibility: 0.96 };
  world[14] = { x: -0.49, y: -0.48, z: 0, visibility: 0.96 };
  world[15] = { x: 0.25, y: 0.08, z: 0, visibility: 0.96 };
  world[16] = { x: -0.75, y: -0.48, z: 0, visibility: 0.96 };
  world[23] = { x: 0.12, y: 0, z: 0, visibility: 0.96 };
  world[24] = { x: -0.12, y: 0, z: 0, visibility: 0.96 };
  world[25] = { x: 0.12, y: 0.43, z: 0, visibility: 0.96 };
  world[26] = { x: -0.12, y: 0.43, z: 0, visibility: 0.96 };
  world[27] = { x: 0.12, y: 0.84, z: 0, visibility: 0.96 };
  world[28] = { x: -0.12, y: 0.84, z: 0, visibility: 0.96 };
  const image = world.map((lm) => ({ x: 0.5 + lm.x * 0.45, y: 0.55 + lm.y * 0.45 }));
  return {
    pose: { ts_ms: 0, world_landmarks: world, image_landmarks: image },
    overlay: { imageLandmarks: image.map((p, i) => ({ ...p, visibility: world[i]!.visibility })) },
  };
}

describe('VisionWorkerPipeline 30-min equivalent soak (54,000 frames @ 30 FPS)', () => {
  it('closes every bitmap/mask, handles thermal step-down + WebGL fallback, and keeps memory bounded', async () => {
    const base = makeBasePose();
    let bitmapsClosed = 0;
    let masksClosed = 0;
    let delegate: VisionDelegate = 'GPU';
    let tier: VisionTier = 'full';
    let frameIndex = 0;

    const disposable: ClosableResource = {
      close: () => {
        masksClosed += 1;
      },
    };
    const reusableBitmap = {
      width: 320,
      height: 240,
      close: () => {
        bitmapsClosed += 1;
      },
    } as unknown as ImageBitmap & ClosableBitmap;

    const provider: VisionProvider = {
      get kind() {
        return tier === 'full' ? 'mediapipe_full' : 'mediapipe_lite';
      },
      get delegate() {
        return delegate;
      },
      get tier() {
        return tier;
      },
      get modelsVerified() {
        return true;
      },
      init: vi.fn(async (opts) => {
        tier = opts.preferredTier;
        delegate = opts.preferredDelegate;
        return {
          delegate,
          tier,
          modelsVerified: true,
          loadedModels: ['pose-landmarker-full'],
        };
      }),
      detect: vi.fn(async (_bmp, tsMs) => {
        frameIndex += 1;
        base.pose.ts_ms = tsMs;
        // Gently sweep the right elbow to exercise the full FSM + One-Euro + IK path
        const angleRad = 0.25 + 0.9 * (0.5 - 0.5 * Math.cos((frameIndex / 90) * Math.PI * 2));
        base.pose.world_landmarks[14] = {
          x: -0.19 - Math.sin(angleRad) * 0.3,
          y: -0.48 + Math.cos(angleRad) * 0.3,
          z: 0,
          visibility: 0.96,
        };
        // Inject sustained high latency burst (20s @ 30 FPS) to exercise all thermal steps (res ladder + full -> lite)
        const simulatedInferMs = frameIndex >= 1000 && frameIndex <= 1600 ? 60 : 12;
        return {
          pose: base.pose,
          hands: [],
          overlay: { pose: base.overlay, hands: [] },
          disposables: frameIndex % 10 === 0 ? [disposable] : [],
          inferenceMs: simulatedInferMs,
        };
      }),
      setTier: vi.fn(async (nextTier) => {
        tier = nextTier;
      }),
      fallbackToCpu: vi.fn(async () => {
        delegate = 'CPU';
      }),
      dispose: vi.fn(),
    };

    const events: VisionWorkerResponse[] = [];
    const pipeline = new VisionWorkerPipeline({
      provider,
      createSession: (json) => new KinesisSessionWasm(json) as unknown as WasmSessionLike,
      emit: (m) => {
        if (m.type !== 'result') events.push(m);
      },
    });

    await pipeline.handle({
      type: 'init',
      protocolJson: SHOULDER_PROTOCOL_JSON,
      modality: 'full_body',
      activeSide: 'right',
      preferredTier: 'full',
      preferredDelegate: 'GPU',
    });

    const heapStart = process.memoryUsage().heapUsed;

    for (let i = 0; i < SOAK_FRAMES; i += 1) {
      await pipeline.handle({
        type: 'frame',
        bitmap: reusableBitmap,
        tsMs: i * (1000 / 30),
        meanLuma: 132,
      });

      if (i === 25_000) {
        await pipeline.handle({ type: 'simulate_context_lost' });
      }
    }

    const metrics = pipeline.getMetrics();
    const heapEnd = process.memoryUsage().heapUsed;
    const heapGrowthMb = (heapEnd - heapStart) / (1024 * 1024);

    expect(metrics.processedFrames).toBe(SOAK_FRAMES);
    expect(bitmapsClosed).toBe(SOAK_FRAMES);
    expect(metrics.bitmapsClosed).toBe(SOAK_FRAMES);
    expect(masksClosed).toBe(SOAK_FRAMES / 10);
    expect(metrics.masksClosed).toBe(SOAK_FRAMES / 10);
    expect(events.some((e) => e.type === 'thermal_step_down')).toBe(true);
    expect(tier).toBe('lite');
    expect(events.some((e) => e.type === 'delegate_fallback' && e.to === 'CPU')).toBe(true);
    expect(delegate).toBe('CPU');
    // Heap must remain tightly bounded across 54,000 frames (allow generous GC headroom)
    expect(heapGrowthMb).toBeLessThan(64);

    await pipeline.handle({ type: 'dispose' });
  }, 60_000);
});
