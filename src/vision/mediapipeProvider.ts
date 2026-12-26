import { HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import { extractHandFrames, extractPoseFrame } from './adapters';
import {
  detectWasmSimd,
  fetchVerifiedAsset,
  loadModelManifest,
  ModelAssetFetchError,
  normalizeModelsBaseUrl,
  type ModelManifest,
} from './modelVerifier';
import type {
  ActiveSide,
  ClosableBitmap,
  ClosableResource,
  HandFrame,
  ModelLoadProgress,
  OverlayHand,
  OverlayPose,
  RawDetectionResult,
  ScheduleDecision,
  VisionDelegate,
  VisionModality,
  VisionProvider,
  VisionProviderInitOptions,
  VisionProviderInitResult,
  VisionProviderKind,
  VisionTier,
} from './types';
import type { PoseFrame } from '../demo/types';

const WASM_SIMD_STEM = 'vision_wasm_internal';
const WASM_NOSIMD_STEM = 'vision_wasm_nosimd_internal';
const POSE_LITE_FILE = 'pose_landmarker_lite.task';
const POSE_FULL_FILE = 'pose_landmarker_full.task';
const HAND_FILE = 'hand_landmarker.task';
const TOTAL_ASSET_STEPS = 4;

/** `WasmFileset` is declared but not exported by `@mediapipe/tasks-vision@0.10.21`. */
type WasmFileset = Parameters<typeof PoseLandmarker.createFromOptions>[0];

const WEBGL_ERROR_RE =
  /webgl|context[\s_-]*lost|gpu|gl_|shader|framebuffer|opengl|khr|canvas/i;

type GlobalWithModuleFactory = typeof globalThis & {
  ModuleFactory?: unknown;
  self?: { ModuleFactory?: unknown };
  location?: { href: string; origin?: string };
};

function resolveAssetUrl(path: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
  const g = globalThis as GlobalWithModuleFactory;
  const loc = g.location;
  if (!loc) return path;
  if (path.startsWith('/') && loc.origin && loc.origin !== 'null') {
    return `${loc.origin}${path}`;
  }
  try {
    return new URL(path, loc.href).href;
  } catch {
    return path;
  }
}

function isClosable(value: unknown): value is ClosableResource {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { close?: unknown }).close === 'function'
  );
}

function isWebGlError(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return WEBGL_ERROR_RE.test(text);
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function safeClose(resource: { close(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.close();
  } catch {
    // Ignore double-close or post-context-loss cleanup failures.
  }
}

interface OwnedGlSurface {
  canvas: OffscreenCanvas;
  gl: WebGL2RenderingContext | WebGLRenderingContext | null;
  lost: boolean;
  onLost?: (ev: Event) => void;
}

const GL_CONTEXT_ATTRS: WebGLContextAttributes = {
  powerPreference: 'high-performance',
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
};

function createOwnedGlSurface(
  delegate: VisionDelegate,
  onUnexpectedLoss?: () => void,
): OwnedGlSurface | null {
  if (delegate === 'CPU' || typeof OffscreenCanvas === 'undefined') return null;
  const canvas = new OffscreenCanvas(1, 1);
  let gl: WebGL2RenderingContext | WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', GL_CONTEXT_ATTRS);
  } catch {
    gl = null;
  }
  if (!gl || gl.isContextLost()) {
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // Ignore cleanup error.
    }
    throw new Error('WebGL2 GPU context unavailable or context lost.');
  }

  const surface: OwnedGlSurface = { canvas, gl, lost: false };
  if (typeof canvas.addEventListener === 'function') {
    const onLost = (ev: Event) => {
      ev.preventDefault?.();
      surface.lost = true;
      onUnexpectedLoss?.();
    };
    surface.onLost = onLost;
    canvas.addEventListener('webglcontextlost', onLost);
  }
  return surface;
}

function releaseOwnedGlSurface(surface: OwnedGlSurface | null): void {
  if (!surface) return;
  if (surface.onLost && typeof surface.canvas.removeEventListener === 'function') {
    try {
      surface.canvas.removeEventListener('webglcontextlost', surface.onLost);
    } catch {
      // Ignore listener removal errors.
    }
  }
  try {
    const gl =
      surface.gl ??
      surface.canvas.getContext('webgl2') ??
      surface.canvas.getContext('webgl');
    if (gl && !gl.isContextLost()) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    // Ignore context-loss cleanup errors.
  }
  try {
    surface.canvas.width = 0;
    surface.canvas.height = 0;
  } catch {
    // Ignore canvas shrink errors.
  }
}

function desiredNumHandsForModality(modality: VisionModality, activeSide: ActiveSide): 1 | 2 {
  // Running `numHands: 2` when only 1 hand is visible forces MediaPipe's full-frame Palm Detector
  // to run on every frame (~3x slower). Use 2 hands for Track All or explicit bilateral fine-motor.
  if (modality === 'complete') return 2;
  if (modality === 'fine_motor' && activeSide === 'bilateral') return 2;
  return 1;
}

function nowMsSafe(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function nextMonotonicTs(tsMs: number, lastTs: number): number {
  const rounded = Number.isFinite(tsMs) ? Math.round(tsMs) : lastTs + 1;
  return Math.max(rounded, lastTs + 1);
}

function setGlobalModuleFactory(factory: unknown): void {
  const g = globalThis as GlobalWithModuleFactory;
  g.ModuleFactory = factory;
  if (g.self && g.self !== g) {
    g.self.ModuleFactory = factory;
  }
}

/**
 * MediaPipe Tasks Vision provider (`PoseLandmarker`, `HandLandmarker`)
 * compatible with strict ES module Web Workers and KINESIS's zero-network CSP.
 *
 * Loads the pinned Emscripten `.mjs` wrapper via dynamic `import()` from `'self'` (never
 * `importScripts()`, `blob:`, or `unsafe-eval`), verifies SHA-256 checksums against
 * `manifest.json`, assigns `globalThis.ModuleFactory` sequentially before each landmarker
 * instantiation, and passes a fresh `Uint8Array` copy of each cached `.task` model buffer.
 */
export class MediaPipeVisionProvider implements VisionProvider {
  private _delegate: VisionDelegate = 'GPU';
  private _tier: VisionTier = 'lite';
  private _modelsVerified = false;

  private modelsBaseUrl = '/models';
  private verifyChecksums = true;
  private manifest: ModelManifest | null = null;
  private wasmStem = WASM_SIMD_STEM;
  private moduleFactory: unknown = null;
  private onContextLost: ((reason: string) => void) | undefined;

  private poseLiteBytes: Uint8Array | null = null;
  private poseFullBytes: Uint8Array | null = null;
  private handBytes: Uint8Array | null = null;
  private verifiedWasmBytes: Uint8Array | null = null;

  private poseLandmarker: PoseLandmarker | null = null;
  private handLandmarker: HandLandmarker | null = null;

  private poseSurface: OwnedGlSurface | null = null;
  private handSurface: OwnedGlSurface | null = null;

  private currentModality: VisionModality = 'full_body';
  private currentActiveSide: ActiveSide = 'left';
  private currentNumHands: 1 | 2 = 1;
  private moduleFactoryChain: Promise<unknown> = Promise.resolve();

  private lastPoseTs = -1;
  private lastHandsTs = -1;

  private fallbackPromise: Promise<void> | null = null;
  private disposed = false;

  get kind(): VisionProviderKind {
    return this._tier === 'full' ? 'mediapipe_full' : 'mediapipe_lite';
  }

  get delegate(): VisionDelegate {
    return this._delegate;
  }

  get tier(): VisionTier {
    return this._tier;
  }

  get modelsVerified(): boolean {
    return this._modelsVerified;
  }

  setModality(modality: VisionModality, activeSide?: ActiveSide): void {
    this.currentModality = modality;
    if (activeSide !== undefined) {
      this.currentActiveSide = activeSide;
    }
  }

  async init(options: VisionProviderInitOptions): Promise<VisionProviderInitResult> {
    this.disposed = false;
    this.closeLandmarkers();
    this.resetTimestamps();

    this.modelsBaseUrl = normalizeModelsBaseUrl(options.modelsBaseUrl);
    this.verifyChecksums = options.verifyChecksums;
    this.onContextLost = options.onContextLost;
    this._delegate = options.preferredDelegate;
    this._tier = options.preferredTier;
    this.currentModality = options.initialModality ?? 'full_body';
    this.currentActiveSide = options.initialActiveSide ?? 'left';
    this.currentNumHands = desiredNumHandsForModality(this.currentModality, this.currentActiveSide);

    const emitProgress = (progress: ModelLoadProgress): void => {
      options.onProgress?.(progress);
    };

    let verifiedCount = 0;
    let allVerified = options.verifyChecksums;
    const loadedModels: string[] = [];
    const needsHandsAtInit =
      this.currentModality === 'fine_motor' || this.currentModality === 'complete';
    const totalSteps = needsHandsAtInit ? TOTAL_ASSET_STEPS : TOTAL_ASSET_STEPS - 1;

    try {
      this.wasmStem = detectWasmSimd() ? WASM_SIMD_STEM : WASM_NOSIMD_STEM;
      const wasmJsFile = `${this.wasmStem}.js`;
      const wasmBinFile = `${this.wasmStem}.wasm`;

      emitProgress({
        stage: 'verifying',
        verifiedCount,
        totalCount: totalSteps,
        message: 'Loading local model manifest…',
      });

      const manifest = await loadModelManifest(this.modelsBaseUrl);
      this.manifest = manifest;

      emitProgress({
        stage: 'verifying',
        verifiedCount,
        totalCount: totalSteps,
        message: 'Verifying MediaPipe runtime and local models in parallel…',
      });

      // Fetch & SHA-256 verify only runtime + active modality assets concurrently.
      // Hand landmarker (~7.5 MB) is deferred until fine_motor/complete or opt-in gestures.
      const [jsRes, wasmRes, poseLoaded, handLoaded] = await Promise.all([
        this.verifyChecksums
          ? fetchVerifiedAsset(wasmJsFile, {
              modelsBaseUrl: this.modelsBaseUrl,
              manifest,
              verifyChecksums: true,
            })
          : Promise.resolve(null),
        this.verifyChecksums
          ? fetchVerifiedAsset(wasmBinFile, {
              modelsBaseUrl: this.modelsBaseUrl,
              manifest,
              verifyChecksums: true,
            })
          : Promise.resolve(null),
        this.ensurePoseBytes(this._tier, true),
        needsHandsAtInit ? this.ensureHandBytes() : Promise.resolve(null),
      ]);

      if (wasmRes) {
        this.verifiedWasmBytes = wasmRes.bytes;
        allVerified = allVerified && wasmRes.verified;
        if (wasmRes.verified) verifiedCount += 1;
      }
      await this.loadModuleFactory(jsRes?.bytes ?? null);

      if (jsRes) {
        allVerified = allVerified && jsRes.verified;
        if (jsRes.verified) verifiedCount += 1;
      }
      allVerified = allVerified && poseLoaded.verified;
      if (poseLoaded.verified) verifiedCount += 1;
      loadedModels.push(poseLoaded.modelId);

      if (handLoaded) {
        allVerified = allVerified && handLoaded.verified;
        if (handLoaded.verified) verifiedCount += 1;
        loadedModels.push(handLoaded.modelId);
      }
      this._modelsVerified = allVerified;

      if (this.disposed) {
        return this.buildInitResult(loadedModels);
      }

      // Instantiate ONLY the primary landmarker needed for the active modality so
      // startup is ~3x faster and unused WebGL2 contexts / VRAM are never allocated.
      try {
        await this.createPrimaryLandmarkerForModality(
          this.currentModality,
          this._delegate,
          emitProgress,
          verifiedCount,
          totalSteps,
        );
      } catch (err) {
        if (this._delegate !== 'GPU' || this.disposed) {
          throw err;
        }
        const reason = `GPU delegate initialization failed (${formatError(err)}); falling back to CPU WASM.`;
        this.closeLandmarkers();
        this._delegate = 'CPU';
        this.onContextLost?.(reason);
        await this.createPrimaryLandmarkerForModality(
          this.currentModality,
          'CPU',
          emitProgress,
          verifiedCount,
          totalSteps,
        );
      }

      if (this.disposed) {
        this.closeLandmarkers();
        return this.buildInitResult(loadedModels);
      }

      emitProgress({
        stage: 'ready',
        verifiedCount,
        totalCount: totalSteps,
        message: `Vision ready (${this._tier}, ${this._delegate}).`,
      });

      return this.buildInitResult(loadedModels);
    } catch (err) {
      this.closeLandmarkers();
      emitProgress({
        stage: 'error',
        verifiedCount,
        totalCount: totalSteps,
        message: formatError(err),
      });
      throw err;
    }
  }

  async detect(
    bitmap: ClosableBitmap,
    tsMs: number,
    schedule: ScheduleDecision,
  ): Promise<RawDetectionResult> {
    if (this.disposed) {
      return {
        pose: null,
        hands: [],
        overlay: { pose: null, hands: [] },
        disposables: [],
        inferenceMs: 0,
      };
    }

    try {
      await this.ensureScheduledLandmarkersReady(schedule);
      if (this.disposed) {
        return {
          pose: null,
          hands: [],
          overlay: { pose: null, hands: [] },
          disposables: [],
          inferenceMs: 0,
        };
      }
      return this.runDetectPass(bitmap, tsMs, schedule);
    } catch (err) {
      if (this._delegate === 'GPU' && isWebGlError(err) && !this.disposed) {
        const reason = `WebGL inference error (${formatError(err)}); switched to CPU WASM.`;
        await this.fallbackToCpuWithReason(reason);
        if (!this.disposed) {
          await this.ensureScheduledLandmarkersReady(schedule);
          return this.runDetectPass(bitmap, tsMs, schedule);
        }
      }
      throw err;
    }
  }

  async setTier(tier: VisionTier): Promise<void> {
    if (this.disposed) return;
    if (tier === this._tier && this.poseLandmarker) return;
    if (!this.manifest || !this.moduleFactory) {
      throw new Error('MediaPipeVisionProvider must be initialized before switching tier.');
    }

    await this.ensurePoseBytes(tier, false);
    if (this.disposed) return;

    // If pose is not currently instantiated (e.g. fine_motor),
    // remember the tier and instantiate lazily when pose is next scheduled.
    if (!this.poseLandmarker) {
      this._tier = tier;
      return;
    }

    this.closePoseLandmarker();
    this.lastPoseTs = -1;

    try {
      await this.initPoseLandmarker(tier, this._delegate);
      this._tier = tier;
    } catch (err) {
      if (this._delegate === 'GPU' && !this.disposed) {
        const reason = `GPU delegate failed while loading ${tier} pose model (${formatError(err)}); switched to CPU WASM.`;
        this._tier = tier;
        await this.fallbackToCpuWithReason(reason);
        return;
      }
      throw err;
    }
  }

  async setDelegate(delegate: VisionDelegate): Promise<void> {
    if (this.disposed) return;
    if (delegate === 'CPU') {
      await this.fallbackToCpu();
      return;
    }
    if (this._delegate === 'GPU' && this.hasPrimaryLandmarkerForModality(this.currentModality)) {
      return;
    }
    if (!this.moduleFactory) {
      throw new Error('MediaPipeVisionProvider must be initialized before switching delegate.');
    }
    this.closeLandmarkers();
    this.resetTimestamps();
    try {
      this._delegate = 'GPU';
      await this.createPrimaryLandmarkerForModality(this.currentModality, 'GPU');
    } catch (err) {
      const reason = `Failed to switch delegate to GPU (${formatError(err)}); restoring CPU WASM.`;
      this.closeLandmarkers();
      this._delegate = 'CPU';
      await this.createPrimaryLandmarkerForModality(this.currentModality, 'CPU');
      this.onContextLost?.(reason);
      throw err;
    }
  }

  async fallbackToCpu(): Promise<void> {
    await this.fallbackToCpuWithReason('Switched vision delegate from GPU to CPU WASM.');
  }

  dispose(): void {
    this.disposed = true;
    this.closeLandmarkers();
    this.resetTimestamps();
    this.poseLiteBytes = null;
    this.poseFullBytes = null;
    this.handBytes = null;
    this.verifiedWasmBytes = null;
    this.manifest = null;
    this.moduleFactory = null;
    this.onContextLost = undefined;
    this.fallbackPromise = null;
  }

  private async fallbackToCpuWithReason(reason: string): Promise<void> {
    if (this.disposed) return;
    if (this.fallbackPromise) {
      await this.fallbackPromise;
      return;
    }
    const wasGpu = this._delegate === 'GPU';
    if (!wasGpu && this.hasPrimaryLandmarkerForModality(this.currentModality)) {
      return;
    }

    const task = (async () => {
      this.closeLandmarkers();
      this.resetTimestamps();
      this._delegate = 'CPU';
      const hasPrimaryBytes =
        this.currentModality === 'fine_motor'
          ? Boolean(this.handBytes)
          : Boolean(this.getCachedPoseBytes(this._tier));
      if (this.moduleFactory && hasPrimaryBytes) {
        await this.createPrimaryLandmarkerForModality(this.currentModality, 'CPU');
      }
      if (wasGpu && !this.disposed) {
        this.onContextLost?.(reason);
      }
    })();

    this.fallbackPromise = task;
    try {
      await task;
    } finally {
      if (this.fallbackPromise === task) {
        this.fallbackPromise = null;
      }
    }
  }

  private hasPrimaryLandmarkerForModality(modality: VisionModality): boolean {
    if (modality === 'fine_motor') return this.handLandmarker !== null;
    return this.poseLandmarker !== null;
  }

  private async ensureScheduledLandmarkersReady(schedule: ScheduleDecision): Promise<void> {
    if (schedule.runPose) {
      if (this.poseSurface?.lost) {
        throw new Error('Pose WebGL context lost.');
      }
      if (!this.poseLandmarker) {
        await this.initPoseLandmarker(this._tier, this._delegate);
      }
    }

    if (schedule.runHands) {
      if (this.handSurface?.lost) {
        throw new Error('Hand WebGL context lost.');
      }
      const desiredHands = desiredNumHandsForModality(this.currentModality, this.currentActiveSide);
      if (!this.handLandmarker) {
        if (!this.handBytes) {
          const handRes = await this.ensureHandBytes();
          this._modelsVerified = this._modelsVerified && handRes.verified;
        }
        if (this.disposed) return;
        await this.initHandLandmarker(this._delegate, desiredHands);
      } else if (this.currentNumHands !== desiredHands) {
        await this.handLandmarker.setOptions({ numHands: desiredHands });
        this.currentNumHands = desiredHands;
      }
    }
  }

  private runDetectPass(
    bitmap: ClosableBitmap,
    tsMs: number,
    schedule: ScheduleDecision,
  ): RawDetectionResult {
    const disposables: ClosableResource[] = [];
    const image = bitmap as unknown as ImageBitmap;

    let pose: PoseFrame | null = null;
    let overlayPose: OverlayPose | null = null;
    let hands: HandFrame[] = [];
    let overlayHands: OverlayHand[] = [];

    const tInfStart = nowMsSafe();
    try {
      if (schedule.runPose && this.poseLandmarker) {
        const poseTs = nextMonotonicTs(tsMs, this.lastPoseTs);
        this.lastPoseTs = poseTs;
        const res = this.poseLandmarker.detectForVideo(image, poseTs);
        if (res.segmentationMasks) {
          for (let i = 0; i < res.segmentationMasks.length; i += 1) {
            const mask = res.segmentationMasks[i];
            if (isClosable(mask)) disposables.push(mask);
          }
        }
        if (isClosable(res)) disposables.push(res);

        const extracted = extractPoseFrame(res.worldLandmarks[0], res.landmarks[0], tsMs);
        if (extracted) {
          pose = extracted.pose;
          overlayPose = extracted.overlay;
        }
      }

      if (schedule.runHands && this.handLandmarker) {
        const handsTs = nextMonotonicTs(tsMs, this.lastHandsTs);
        this.lastHandsTs = handsTs;
        const res = this.handLandmarker.detectForVideo(image, handsTs);
        if (isClosable(res)) disposables.push(res);

        const handedness = res.handedness ?? res.handednesses;
        const extracted = extractHandFrames(res.worldLandmarks, res.landmarks, handedness, tsMs);
        hands = extracted.hands;
        overlayHands = extracted.overlay;
      }

      const inferenceMs = Math.max(0, nowMsSafe() - tInfStart);
      return {
        pose,
        hands,
        overlay: { pose: overlayPose, hands: overlayHands },
        disposables,
        inferenceMs,
      };
    } catch (err) {
      for (let i = 0; i < disposables.length; i += 1) {
        safeClose(disposables[i]);
      }
      throw err;
    }
  }

  private buildWasmFileset(): WasmFileset {
    return {
      wasmLoaderPath: '',
      wasmBinaryPath: resolveAssetUrl(`${this.modelsBaseUrl}/${this.wasmStem}.wasm`),
    };
  }

  private async loadModuleFactory(verifiedJsBytes: Uint8Array | null): Promise<void> {
    const mjsUrl = resolveAssetUrl(`${this.modelsBaseUrl}/${this.wasmStem}.mjs`);
    if (this.verifyChecksums && verifiedJsBytes) {
      const expectedWrapped = `function custom_dbg(...args) { console.warn(...args); }\n${new TextDecoder().decode(verifiedJsBytes)}\nexport default ModuleFactory;\n`;
      const mjsResp = await fetch(mjsUrl);
      if (!mjsResp.ok) {
        throw new ModelAssetFetchError(
          'HTTP_ERROR',
          `${this.wasmStem}.mjs`,
          `Failed to fetch MediaPipe ESM wrapper "${mjsUrl}" (HTTP ${mjsResp.status}).`,
          mjsResp.status,
        );
      }
      const actualWrapped = await mjsResp.text();
      if (actualWrapped !== expectedWrapped) {
        throw new ModelAssetFetchError(
          'CHECKSUM_MISMATCH',
          `${this.wasmStem}.mjs`,
          `Integrity check failed for "${this.wasmStem}.mjs": wrapper does not match verified "${this.wasmStem}.js".`,
        );
      }
    }
    const mod = (await import(/* @vite-ignore */ mjsUrl)) as { default?: unknown };
    if (typeof mod?.default !== 'function') {
      throw new Error(`MediaPipe loader "${mjsUrl}" did not export a default ModuleFactory function.`);
    }
    const rawFactory = mod.default as (opts?: Record<string, unknown>) => unknown;
    // Inject verified wasmBinary directly into Emscripten's ModuleFactory so MediaPipe never
    // performs a second unverified network fetch for the WASM binary.
    this.moduleFactory = (opts: Record<string, unknown> = {}) => {
      if (this.verifiedWasmBytes) {
        return rawFactory({ ...opts, wasmBinary: this.verifiedWasmBytes.slice() });
      }
      return rawFactory(opts);
    };
  }

  private withModuleFactory<T>(createFn: (fileset: WasmFileset) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      if (!this.moduleFactory) {
        throw new Error('MediaPipe ModuleFactory is not loaded.');
      }
      const fileset = this.buildWasmFileset();
      setGlobalModuleFactory(this.moduleFactory);
      try {
        return await createFn(fileset);
      } finally {
        setGlobalModuleFactory(undefined);
      }
    };
    const next = this.moduleFactoryChain.then(run, run);
    this.moduleFactoryChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async initPoseLandmarker(tier: VisionTier, delegate: VisionDelegate): Promise<void> {
    const cached = this.getCachedPoseBytes(tier);
    if (!cached) {
      throw new Error(`Pose model bytes for tier "${tier}" are not cached.`);
    }
    const surface = createOwnedGlSurface(delegate, () => {
      void this.fallbackToCpuWithReason('Pose WebGL context lost; switched to CPU WASM.');
    });
    const bufferCopy = new Uint8Array(cached);
    try {
      const landmarker = await this.withModuleFactory((fileset) =>
        PoseLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetBuffer: bufferCopy,
            delegate,
          },
          ...(surface ? { canvas: surface.canvas } : {}),
          runningMode: 'VIDEO',
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
          outputSegmentationMasks: false,
        }),
      );
      if (this.disposed) {
        safeClose(landmarker);
        releaseOwnedGlSurface(surface);
        return;
      }
      this.closePoseLandmarker();
      this.poseLandmarker = landmarker;
      this.poseSurface = surface;
    } catch (err) {
      releaseOwnedGlSurface(surface);
      throw err;
    }
  }

  private async initHandLandmarker(delegate: VisionDelegate, numHands: 1 | 2): Promise<void> {
    if (!this.handBytes) {
      throw new Error('Hand landmarker model bytes are not cached.');
    }
    const surface = createOwnedGlSurface(delegate, () => {
      void this.fallbackToCpuWithReason('Hand WebGL context lost; switched to CPU WASM.');
    });
    const bufferCopy = new Uint8Array(this.handBytes);
    try {
      const landmarker = await this.withModuleFactory((fileset) =>
        HandLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetBuffer: bufferCopy,
            delegate,
          },
          ...(surface ? { canvas: surface.canvas } : {}),
          runningMode: 'VIDEO',
          numHands,
          minHandDetectionConfidence: 0.4,
          minHandPresenceConfidence: 0.35,
          minTrackingConfidence: 0.35,
        }),
      );
      if (this.disposed) {
        safeClose(landmarker);
        releaseOwnedGlSurface(surface);
        return;
      }
      this.closeHandLandmarker();
      this.handLandmarker = landmarker;
      this.handSurface = surface;
      this.currentNumHands = numHands;
    } catch (err) {
      releaseOwnedGlSurface(surface);
      throw err;
    }
  }

  private async createPrimaryLandmarkerForModality(
    modality: VisionModality,
    delegate: VisionDelegate,
    emitProgress?: (progress: ModelLoadProgress) => void,
    verifiedCount = TOTAL_ASSET_STEPS,
    totalCount = TOTAL_ASSET_STEPS,
  ): Promise<void> {
    if (modality === 'fine_motor') {
      emitProgress?.({
        stage: 'loading_hands',
        modelId: HAND_FILE,
        verifiedCount,
        totalCount,
        message: `Initializing hand landmarker (${delegate})…`,
      });
      if (!this.handBytes) {
        const handRes = await this.ensureHandBytes();
        this._modelsVerified = this._modelsVerified && handRes.verified;
      }
      await this.initHandLandmarker(
        delegate,
        desiredNumHandsForModality(modality, this.currentActiveSide),
      );
      return;
    }

    emitProgress?.({
      stage: 'loading_pose',
      modelId: this._tier === 'full' ? POSE_FULL_FILE : POSE_LITE_FILE,
      verifiedCount,
      totalCount,
      message: `Initializing pose landmarker (${this._tier}, ${delegate})…`,
    });
    await this.initPoseLandmarker(this._tier, delegate);
  }

  private getCachedPoseBytes(tier: VisionTier): Uint8Array | null {
    return tier === 'full' ? this.poseFullBytes : this.poseLiteBytes;
  }

  private async ensurePoseBytes(
    tier: VisionTier,
    allowFullFallbackToLite: boolean,
  ): Promise<{ modelId: string; verified: boolean }> {
    const manifest = this.manifest;
    if (!manifest) {
      throw new Error('Model manifest is not loaded.');
    }

    if (tier === 'full') {
      if (this.poseFullBytes) {
        return { modelId: 'pose-landmarker-full', verified: this._modelsVerified };
      }
      try {
        const res = await fetchVerifiedAsset(POSE_FULL_FILE, {
          modelsBaseUrl: this.modelsBaseUrl,
          manifest,
          verifyChecksums: this.verifyChecksums,
        });
        this.poseFullBytes = res.bytes;
        this._tier = 'full';
        return { modelId: res.entry.id, verified: res.verified };
      } catch (err) {
        if (err instanceof ModelAssetFetchError && err.code === 'CHECKSUM_MISMATCH') {
          throw err;
        }
        if (!allowFullFallbackToLite) {
          throw err;
        }
        this._tier = 'lite';
      }
    }

    if (this.poseLiteBytes) {
      return { modelId: 'pose-landmarker-lite', verified: this._modelsVerified };
    }
    const res = await fetchVerifiedAsset(POSE_LITE_FILE, {
      modelsBaseUrl: this.modelsBaseUrl,
      manifest,
      verifyChecksums: this.verifyChecksums,
    });
    this.poseLiteBytes = res.bytes;
    this._tier = 'lite';
    return { modelId: res.entry.id, verified: res.verified };
  }

  private async ensureHandBytes(): Promise<{ modelId: string; verified: boolean }> {
    const manifest = this.manifest;
    if (!manifest) throw new Error('Model manifest is not loaded.');
    if (this.handBytes) return { modelId: 'hand-landmarker', verified: this._modelsVerified };
    const res = await fetchVerifiedAsset(HAND_FILE, {
      modelsBaseUrl: this.modelsBaseUrl,
      manifest,
      verifyChecksums: this.verifyChecksums,
    });
    this.handBytes = res.bytes;
    return { modelId: res.entry.id, verified: res.verified };
  }

  private buildInitResult(loadedModels: string[]): VisionProviderInitResult {
    return {
      loadedModels,
      delegate: this._delegate,
      tier: this._tier,
      modelsVerified: this._modelsVerified,
    };
  }

  private closePoseLandmarker(): void {
    const landmarker = this.poseLandmarker;
    const surface = this.poseSurface;
    this.poseLandmarker = null;
    this.poseSurface = null;
    safeClose(landmarker);
    releaseOwnedGlSurface(surface);
  }

  private closeHandLandmarker(): void {
    const landmarker = this.handLandmarker;
    const surface = this.handSurface;
    this.handLandmarker = null;
    this.handSurface = null;
    safeClose(landmarker);
    releaseOwnedGlSurface(surface);
  }

  private closeLandmarkers(): void {
    this.closePoseLandmarker();
    this.closeHandLandmarker();
  }

  private resetTimestamps(): void {
    this.lastPoseTs = -1;
    this.lastHandsTs = -1;
  }
}
