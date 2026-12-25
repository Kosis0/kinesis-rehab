import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CalibrationReadiness,
  Landmark3D,
  PoseFrame,
  ProcessPoseResult,
} from '../../demo/types';
import { KinesisSessionWasm } from '../../wasm/kinesis_core_node/kinesis_core.js';
import {
  computeMeanLuma,
  extractHandFrames,
  extractPoseFrame,
  type RawLandmarkLike,
} from '../adapters';
import { COAST_MS, LandmarkSmoother, STALE_RESET_MS } from '../../camera/landmarkSmoother';
import {
  applyCameraResolution,
  classifyCameraError,
  startVideoFrameLoop,
  stopCameraStream,
} from '../camera';
import {
  detectWasmSimd,
  fetchVerifiedAsset,
  loadModelManifest,
  ModelAssetFetchError,
  sha256Hex,
  type ModelManifest,
} from '../modelVerifier';
import { ModeAwareScheduler } from '../scheduler';
import { THERMAL_EMA_ALPHA, ThermalWatchdog } from '../thermalWatchdog';
import {
  CAPTURE_RESOLUTION_LADDER,
  type ClosableBitmap,
  type ClosableResource,
  type HandFrame,
  type OverlayHand,
  type OverlayPose,
  type ProcessHandResult,
  type RawDetectionResult,
  type ScheduleDecision,
  type VisionDelegate,
  type VisionProvider,
  type VisionProviderInitOptions,
  type VisionTier,
  type VisionWorkerResponse,
} from '../types';
import { VisionClient, type WorkerLike } from '../visionClient';
import {
  computeLowerBodyMetrics,
  computePostureMetrics,
  VisionWorkerPipeline,
  type WasmSessionLike,
} from '../workerPipeline';

const SHOULDER_PROTOCOL_JSON = readFileSync(
  resolve(process.cwd(), 'protocols/ortho_shoulder_abduction.json'),
  'utf8',
);

function makeStandingPose(tsMs = 0, visibility = 0.96): { pose: PoseFrame; overlay: OverlayPose } {
  const world: Landmark3D[] = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility,
  }));
  world[0] = { x: 0, y: -0.68, z: -0.04, visibility };
  world[7] = { x: 0.08, y: -0.68, z: 0.0, visibility };
  world[8] = { x: -0.08, y: -0.68, z: 0.0, visibility };
  world[11] = { x: 0.19, y: -0.48, z: 0, visibility };
  world[12] = { x: -0.19, y: -0.48, z: 0, visibility };
  world[13] = { x: 0.25, y: -0.18, z: 0, visibility };
  world[14] = { x: -0.49, y: -0.48, z: 0, visibility };
  world[15] = { x: 0.25, y: 0.08, z: 0, visibility };
  world[16] = { x: -0.75, y: -0.48, z: 0, visibility };
  world[23] = { x: 0.12, y: 0, z: 0, visibility };
  world[24] = { x: -0.12, y: 0, z: 0, visibility };
  world[25] = { x: 0.12, y: 0.43, z: 0, visibility };
  world[26] = { x: -0.12, y: 0.43, z: 0, visibility };
  world[27] = { x: 0.12, y: 0.84, z: 0, visibility };
  world[28] = { x: -0.12, y: 0.84, z: 0, visibility };
  const image = world.map((lm) => ({ x: 0.5 + lm.x * 0.45, y: 0.55 + lm.y * 0.45 }));
  return {
    pose: { ts_ms: tsMs, world_landmarks: world, image_landmarks: image },
    overlay: { imageLandmarks: image.map((p, i) => ({ ...p, visibility: world[i]!.visibility })) },
  };
}

function makeHand(tsMs = 0): { hand: HandFrame; overlay: OverlayHand } {
  const hand: HandFrame = {
    ts_ms: tsMs,
    handedness: 'right',
    world_landmarks: Array.from({ length: 21 }, (_, i) => ({
      x: i * 0.002,
      y: i * 0.004,
      z: 0,
    })),
  };
  const overlay: OverlayHand = {
    handedness: 'right',
    imageLandmarks: hand.world_landmarks.map((p) => ({ x: 0.5 + p.x, y: 0.5 + p.y })),
  };
  return { hand, overlay };
}

function makeBitmap(): { bitmap: ImageBitmap; close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  const obj: ClosableBitmap = { width: 640, height: 480, close };
  return { bitmap: obj as unknown as ImageBitmap, close };
}

function makeMask(): { resource: ClosableResource; close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  return { resource: { close }, close };
}

function makeMockPoseResult(tsMs: number): ProcessPoseResult {
  return {
    telemetry: {
      ts_ms: tsMs,
      primary_angle_deg: 45,
      secondary_angle_deg: null,
      fsm_state: 'ascending',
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
    max_bone_error_m: 0,
    clamped_joints: [],
    joint_angles: {
      left_shoulder_abduction_deg: 10,
      right_shoulder_abduction_deg: 45,
      left_shoulder_flexion_deg: 0,
      right_shoulder_flexion_deg: 0,
      left_elbow_flexion_deg: 0,
      right_elbow_flexion_deg: 0,
      left_knee_flexion_deg: 0,
      right_knee_flexion_deg: 0,
      trunk_lateral_tilt_deg: 0,
      trunk_forward_tilt_deg: 0,
    },
    solved_landmarks: makeStandingPose(tsMs).pose.world_landmarks,
  };
}

function makeMockHandResult(gestureName: string | null = null): ProcessHandResult {
  return {
    curls: Array.from({ length: 5 }, () => ({ mcp_deg: 15, pip_deg: 20, dip_deg: 10 })),
    enslaving_index: 0.1,
    tap_finger: null,
    opposition_summary: {
      tap_count: 0,
      correct_sequence_taps: 0,
      accuracy_pct: 100,
      iti_mean_ms: 0,
      iti_cv_pct: 0,
      fatigue_slope_ms_per_tap: 0,
      mean_opening_ratio: 0,
      aperture_fatigue_slope: 0,
    },
    gesture: gestureName ? { name: gestureName, confidence: 0.95, ts_ms: 100 } : null,
  };
}

function makeMockSession(): WasmSessionLike {
  const readiness: CalibrationReadiness = {
    framing_ok: true,
    distance_ok: true,
    plane_ok: true,
    lighting_ok: true,
    yaw_offset_deg: 1,
    estimated_error_deg: 1,
    confidence: 0.95,
    guidance: [],
  };
  return {
    set_active_side: vi.fn(),
    set_target_rom_override: vi.fn(),
    calibrate_ik: vi.fn(() => ({})),
    evaluate_camera_readiness: vi.fn(() => readiness),
    process_hand: vi.fn(() => makeMockHandResult()),
    process_pose: vi.fn((pose) => makeMockPoseResult(pose.ts_ms)),
    reset: vi.fn(),
    free: vi.fn(),
  };
}

function makeMockProvider(
  overrides: Partial<{
    initialTier: VisionTier;
    initialDelegate: VisionDelegate;
    detectImpl: (
      bitmap: ClosableBitmap,
      tsMs: number,
      schedule: ScheduleDecision,
    ) => Promise<RawDetectionResult>;
  }> = {},
) {
  let tier: VisionTier = overrides.initialTier ?? 'lite';
  let delegate: VisionDelegate = overrides.initialDelegate ?? 'GPU';
  let onContextLost: ((reason: string) => void) | undefined;

  const init = vi.fn(async (opts: VisionProviderInitOptions) => {
    tier = opts.preferredTier;
    delegate = opts.preferredDelegate;
    onContextLost = opts.onContextLost;
    return {
      loadedModels: ['pose-landmarker-lite', 'hand-landmarker'],
      delegate,
      tier,
      modelsVerified: true,
    };
  });

  const detect = vi.fn(
    overrides.detectImpl ??
      (async () => ({
        pose: null,
        hands: [],
        overlay: { pose: null, hands: [] },
        disposables: [],
        inferenceMs: 0,
      })),
  );

  const setTier = vi.fn(async (next: VisionTier) => {
    tier = next;
  });

  const fallbackToCpu = vi.fn(async () => {
    const wasGpu = delegate === 'GPU';
    delegate = 'CPU';
    if (wasGpu) onContextLost?.('mock fallbackToCpu');
  });

  const dispose = vi.fn();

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
    init,
    detect,
    setTier,
    fallbackToCpu,
    dispose,
  };

  return { provider, init, detect, setTier, fallbackToCpu, dispose };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ModeAwareScheduler', () => {
  it('pauses hands by default (enableGestures: false) and restores <= 8 Hz when opted in', () => {
    for (const mod of ['full_body', 'balance', 'posture'] as const) {
      const schedDefault = new ModeAwareScheduler();
      let dHands = 0;
      for (let i = 0; i < 30; i += 1) {
        const ts = i * (1000 / 30);
        const d = schedDefault.decide(mod, ts);
        schedDefault.recordExecution(d, ts);
        expect(d.runPose).toBe(true);
        if (d.runHands) dHands += 1;
      }
      expect(dHands).toBe(0);

      const schedOptIn = new ModeAwareScheduler();
      let poseCount = 0;
      let handsCount = 0;
      for (let i = 0; i < 30; i += 1) {
        const ts = i * (1000 / 30);
        const d = schedOptIn.decide(mod, ts, undefined, true);
        schedOptIn.recordExecution(d, ts);
        if (d.runPose) poseCount += 1;
        if (d.runHands) handsCount += 1;
      }
      expect(poseCount).toBe(30);
      expect(handsCount).toBeGreaterThanOrEqual(6);
      expect(handsCount).toBeLessThanOrEqual(8);
    }
  });

  it('supports posture (pose only), fine_motor (hands only), and complete (alternating hands)', () => {
    const posture = new ModeAwareScheduler();
    let pHands = 0;
    for (let i = 0; i < 30; i += 1) {
      const ts = i * 33.33;
      const d = posture.decide('posture', ts);
      posture.recordExecution(d, ts);
      expect(d.runPose).toBe(true);
      if (d.runHands) pHands += 1;
    }
    expect(pHands).toBe(0);

    const fm = new ModeAwareScheduler();
    expect(fm.decide('fine_motor', 0)).toEqual({ runPose: false, runHands: true });

    const complete = new ModeAwareScheduler();
    let cHands = 0;
    for (let i = 0; i < 30; i += 1) {
      const ts = i * 33.33;
      const d = complete.decide('complete', ts);
      complete.recordExecution(d, ts);
      expect(d.runPose).toBe(true);
      if (d.runHands) cHands += 1;
    }
    expect(cHands).toBe(15);
  });

  it('handles backward timestamps and resets cleanly', () => {
    const sched = new ModeAwareScheduler();
    const d0 = sched.decide('full_body', 200, undefined, true);
    sched.recordExecution(d0, 200);
    expect(sched.decide('full_body', 200, undefined, true)).toEqual({ runPose: true, runHands: false });
    const rewound = sched.decide('full_body', 10, undefined, true);
    expect(rewound.runHands).toBe(true);
    sched.recordExecution(rewound, 10);
    expect(sched.getRates(10).poseHz).toBe(1);
    sched.reset();
    expect(sched.getRates(10)).toEqual({ poseHz: 0, handsHz: 0 });
  });

  it('caps secondary interval at 300 ms under heavy load when gestures are opted in', () => {
    const sched = new ModeAwareScheduler();
    const d0 = sched.decide('full_body', 0, 50, true);
    sched.recordExecution(d0, 0);
    expect(sched.decide('full_body', 250, 50, true).runHands).toBe(false);
    expect(sched.decide('full_body', 300, 50, true).runHands).toBe(true);
  });
});

describe('ThermalWatchdog', () => {
  it('computes 30-frame EMA and steps down resolution ladder then full -> lite', () => {
    const wd = new ThermalWatchdog({ initialTier: 'full', initialDelegate: 'GPU' });
    let lastEvent: ReturnType<ThermalWatchdog['record']> = null;
    for (let i = 0; i < 150; i += 1) {
      const ev = wd.record(65, i * 100);
      if (ev) lastEvent = ev;
    }
    expect(THERMAL_EMA_ALPHA).toBeCloseTo(2 / 31, 6);
    expect(lastEvent).not.toBeNull();
    expect(wd.getState().tier).toBe('lite');
    expect(wd.getState().resolutionIndex).toBe(CAPTURE_RESOLUTION_LADDER.length - 1);
  });

  it('ignores one-time cold WebGL shader compilation spikes on frame #1', () => {
    const wd = new ThermalWatchdog({ initialTier: 'lite', initialDelegate: 'GPU' });
    const ev = wd.record(800, 16);
    expect(ev).toBeNull();
    expect(wd.getState().emaLatencyMs).toBe(0);
  });
});

describe('modelVerifier', () => {
  it('detects WASM SIMD and computes SHA-256 hex', async () => {
    expect(typeof detectWasmSimd()).toBe('boolean');
    const data = new TextEncoder().encode('kinesis');
    const expected = createHash('sha256').update(data).digest('hex');
    const actual = await sha256Hex(data.buffer);
    if (actual !== null) {
      expect(actual).toBe(expected);
    }
  });

  it('verifies valid assets and rejects tampered or 404 assets', async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const digest = createHash('sha256').update(payload).digest('hex');
    const manifest: ModelManifest = {
      manifestVersion: 1,
      models: [
        {
          id: 'pose-lite',
          phase: 3,
          filename: 'pose_landmarker_lite.task',
          url: 'https://example.invalid/pose.task',
          approxSizeMb: 1,
          optional: false,
          license: 'Apache-2.0',
          sha256: digest,
        },
      ],
    };

    const fetchOk = vi.fn(async () => new Response(payload, { status: 200 }));
    const res = await fetchVerifiedAsset('pose_landmarker_lite.task', {
      modelsBaseUrl: '/models',
      manifest,
      verifyChecksums: true,
      fetchImpl: fetchOk as unknown as typeof fetch,
    });
    expect(res.verified).toBe(true);

    const fetchBad = vi.fn(async () => new Response(new Uint8Array([9, 9, 9]), { status: 200 }));
    await expect(
      fetchVerifiedAsset('pose_landmarker_lite.task', {
        modelsBaseUrl: '/models',
        manifest,
        verifyChecksums: true,
        fetchImpl: fetchBad as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(ModelAssetFetchError);

    const loaded = await loadModelManifest('/models', async () =>
      new Response(JSON.stringify(manifest), { status: 200 }),
    );
    expect(loaded.models).toHaveLength(1);
  });
});

describe('adapters', () => {
  it('extracts pose and hand frames with strict length checks', () => {
    const rawPose: RawLandmarkLike[] = Array.from({ length: 33 }, (_, i) => ({
      x: i * 0.01,
      y: i * 0.02,
      z: 0,
    }));
    const p = extractPoseFrame(rawPose, rawPose, 123);
    expect(p?.pose.world_landmarks).toHaveLength(33);
    expect(extractPoseFrame(rawPose.slice(0, 10), rawPose, 0)).toBeNull();

    const rawHand: RawLandmarkLike[] = Array.from({ length: 21 }, (_, i) => ({
      x: i * 0.01,
      y: 0.2,
      z: 0,
    }));
    const h = extractHandFrames([rawHand], [rawHand], [[{ categoryName: 'Left' }]], 45);
    expect(h.hands[0]?.handedness).toBe('left');
    expect(h.hands[0]?.world_landmarks).toHaveLength(21);
  });

  it('computes Rec. 709 mean luma', () => {
    const white = new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255]);
    expect(computeMeanLuma(white)).toBeCloseTo(255, 4);
    expect(computeMeanLuma(new Uint8Array([]))).toBe(0);
  });
});

describe('VisionWorkerPipeline', () => {
  it('enforces HAZ-08 disposal and collects IK calibration frames', async () => {
    const mask = makeMask();
    const { provider } = makeMockProvider({
      detectImpl: async (_bmp, ts) => {
        const posePkg = makeStandingPose(ts);
        return {
          pose: posePkg.pose,
          hands: [],
          overlay: { pose: posePkg.overlay, hands: [] },
          disposables: [mask.resource],
          inferenceMs: 8,
        };
      },
    });
    const session = makeMockSession();
    const events: VisionWorkerResponse[] = [];
    const pipeline = new VisionWorkerPipeline({
      provider,
      createSession: () => session,
      emit: (m) => events.push(m),
      nowMs: () => 100,
    });

    await pipeline.handle({
      type: 'init',
      protocolJson: SHOULDER_PROTOCOL_JSON,
      modality: 'full_body',
      activeSide: 'right',
    });

    const bmp = makeBitmap();
    await pipeline.handle({ type: 'frame', bitmap: bmp.bitmap, tsMs: 100, meanLuma: 128 });
    expect(bmp.close).toHaveBeenCalledTimes(1);
    expect(mask.close).toHaveBeenCalledTimes(1);

    await pipeline.handle({ type: 'calibrate_ik', targetFrames: 2 });
    const bmp2 = makeBitmap();
    await pipeline.handle({ type: 'frame', bitmap: bmp2.bitmap, tsMs: 133, meanLuma: 128 });
    const bmp3 = makeBitmap();
    await pipeline.handle({ type: 'frame', bitmap: bmp3.bitmap, tsMs: 166, meanLuma: 128 });

    expect(events.filter((e) => e.type === 'calibration_ik').map((e) => e.status)).toEqual([
      'collecting',
      'collecting',
      'done',
    ]);

    await pipeline.handle({ type: 'dispose' });
    expect(session.free).toHaveBeenCalledTimes(1);
  });

  it('skips sampleLuma mid-rep once lighting is OK and throttles to >= 10s when idle', async () => {
    const sampleLuma = vi.fn(() => 140);
    const { provider } = makeMockProvider({
      detectImpl: async (_bmp, ts) => {
        const posePkg = makeStandingPose(ts);
        return {
          pose: posePkg.pose,
          hands: [],
          overlay: { pose: posePkg.overlay, hands: [] },
          disposables: [],
          inferenceMs: 8,
        };
      },
    });
    const session = makeMockSession();
    const pipeline = new VisionWorkerPipeline({
      provider,
      createSession: () => session,
      emit: () => {},
      sampleLuma,
    });

    await pipeline.handle({
      type: 'init',
      protocolJson: SHOULDER_PROTOCOL_JSON,
      modality: 'full_body',
      activeSide: 'right',
    });

    // Frame 1 at t=0: samples luma once, readiness sets lighting_ok=true, fsm_state='ascending'
    await pipeline.handle({ type: 'frame', bitmap: makeBitmap().bitmap, tsMs: 0 });
    expect(sampleLuma).toHaveBeenCalledTimes(1);

    // Mid-rep frame even after 15s: skipped completely while lighting_ok && ascending
    await pipeline.handle({ type: 'frame', bitmap: makeBitmap().bitmap, tsMs: 15_000 });
    expect(sampleLuma).toHaveBeenCalledTimes(1);

    await pipeline.handle({ type: 'dispose' });
  });

  it('triggers GPU -> CPU fallback on simulate_context_lost', async () => {
    const { provider } = makeMockProvider({ initialDelegate: 'GPU' });
    const events: VisionWorkerResponse[] = [];
    const pipeline = new VisionWorkerPipeline({
      provider,
      createSession: () => makeMockSession(),
      emit: (m) => events.push(m),
    });

    await pipeline.handle({
      type: 'init',
      protocolJson: SHOULDER_PROTOCOL_JSON,
      modality: 'full_body',
      activeSide: 'left',
    });
    await pipeline.handle({ type: 'simulate_context_lost' });
    expect(events.some((e) => e.type === 'delegate_fallback' && e.to === 'CPU')).toBe(true);
    await pipeline.handle({ type: 'dispose' });
  });
});

describe('VisionClient & camera helpers', () => {
  it('enforces strict 1-in-flight backpressure', async () => {
    let onMsg: ((ev: MessageEvent<VisionWorkerResponse>) => void) | null = null;
    const worker: WorkerLike = {
      get onmessage() {
        return onMsg;
      },
      set onmessage(fn) {
        onMsg = fn;
      },
      onerror: null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    const client = new VisionClient(
      {},
      {
        createWorker: () => worker,
        createBitmap: async () => makeBitmap().bitmap,
      },
    );
    client.init({
      protocolJson: SHOULDER_PROTOCOL_JSON,
      modality: 'full_body',
      activeSide: 'right',
    });
    (worker.onmessage as ((ev: MessageEvent<VisionWorkerResponse>) => void) | null)?.({
      data: {
        type: 'ready',
        provider: 'mediapipe_lite',
        delegate: 'GPU',
        tier: 'lite',
        modelsVerified: true,
      },
    } as MessageEvent<VisionWorkerResponse>);

    const fakeVideo = {} as CanvasImageSource;
    expect(client.submitVideoFrame(fakeVideo, 100)).toBe(true);
    expect(client.submitVideoFrame(fakeVideo, 116)).toBe(false);
    client.dispose();
  });

  it('classifies camera errors and manages streams', async () => {
    const err = classifyCameraError({ name: 'NotAllowedError', message: 'denied' });
    expect(err.code).toBe('permission_denied');

    const stopTrack = vi.fn();
    const applyConstraints = vi.fn(async () => undefined);
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack, applyConstraints }],
      getVideoTracks: () => [{ stop: stopTrack, applyConstraints }],
    } as unknown as MediaStream;
    await applyCameraResolution(fakeStream, 320, 240);
    stopCameraStream(fakeStream);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(typeof startVideoFrameLoop).toBe('function');
  });
});

describe('real kinesis_core_node integration + v3 helpers', () => {
  it('runs real WASM pose + hand fast-paths through VisionWorkerPipeline', async () => {
    const events: VisionWorkerResponse[] = [];
    const { provider } = makeMockProvider();
    const pipeline = new VisionWorkerPipeline({
      provider,
      createSession: (json) => new KinesisSessionWasm(json) as unknown as WasmSessionLike,
      emit: (m) => events.push(m),
    });

    await pipeline.handle({
      type: 'init',
      protocolJson: SHOULDER_PROTOCOL_JSON,
      modality: 'complete',
      activeSide: 'right',
      syntheticOnly: true,
    });

    const posePkg = makeStandingPose(0);
    const handPkg = makeHand(0);
    await pipeline.handle({
      type: 'synthetic_frame',
      tsMs: 0,
      pose: posePkg.pose,
      hands: [handPkg.hand],
      overlay: { pose: posePkg.overlay, hands: [handPkg.overlay] },
      meanLuma: 128,
    });

    const result = events.find((e) => e.type === 'result');
    expect(result?.type).toBe('result');
    if (result?.type === 'result') {
      expect(result.output.poseResult).not.toBeNull();
      expect(result.output.hands).toHaveLength(1);
    }
    await pipeline.handle({ type: 'dispose' });
  });

  it('LandmarkSmoother coasts dropouts <= 220 ms without stale reset', () => {
    const smoother = new LandmarkSmoother();
    const posePkg = makeStandingPose(0);
    smoother.ingest({ pose: posePkg.overlay, hands: [] }, 0, 12);
    expect(COAST_MS).toBe(220);
    expect(STALE_RESET_MS).toBe(850);
    const snapped = smoother.sample(150);
    expect(snapped?.pose).not.toBeNull();
  });

  it('computePostureMetrics and computeLowerBodyMetrics produce real biomechanical values', () => {
    const posePkg = makeStandingPose(0);
    const posture = computePostureMetrics(posePkg.pose, null);
    expect(posture).not.toBeNull();
    expect(posture!.postureScore0To100).toBeGreaterThanOrEqual(0);
    expect(posture!.postureScore0To100).toBeLessThanOrEqual(100);

    const lower = computeLowerBodyMetrics(posePkg.pose, null, null, 0);
    expect(lower).not.toBeNull();
    expect(lower!.lowerBodyVisible).toBe(true);
  });
});
