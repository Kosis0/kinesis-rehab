import type {
  CalibrationReadiness,
  Landmark3D,
  LowerBodyMetrics,
  PoseFrame,
  PostureMetrics,
  ProcessPoseResult,
  RepSummary,
} from '../demo/types';
import { computePoseConfidence } from './adapters';
import { ModeAwareScheduler } from './scheduler';
import { ThermalWatchdog } from './thermalWatchdog';
import type {
  ActiveSide,
  ClosableBitmap,
  GestureEvent,
  Handedness,
  HandFrame,
  OverlaySnapshot,
  ProcessHandResult,
  RawDetectionResult,
  ScheduleDecision,
  VisionDelegate,
  VisionFrameOutput,
  VisionModality,
  VisionProvider,
  VisionTier,
  VisionWorkerMetrics,
  VisionWorkerRequest,
  VisionWorkerResponse,
} from './types';

const READINESS_INTERVAL_MS = 1000 / 6;
export const LUMA_PRE_START_INTERVAL_MS = 1500;
export const LUMA_ACTIVE_INTERVAL_MS = 10_000;
const FPS_WINDOW_MS = 1000;
const IK_MIN_CONFIDENCE = 0.7;
const DEFAULT_IK_TARGET_FRAMES = 24;
const DEFAULT_MEAN_LUMA = 128;
const DROPOUT_COAST_MS = 220;
const EMPTY_SOLVED_LANDMARKS: Landmark3D[] = [];
const RAD_TO_DEG = 180 / Math.PI;

export interface NeutralPostureBaseline {
  shoulderTiltDeg: number;
  headRollDeg: number;
  headPitchDeg: number;
  earShoulderOffsetNorm: number;
}

export interface WasmSessionLike {
  set_active_side(side: string): void;
  set_target_rom_override(deg?: number | null): void;
  calibrate_ik(neutral_frames_js: Landmark3D[][]): unknown;
  evaluate_camera_readiness(pose_js: PoseFrame, mean_luma: number): CalibrationReadiness;
  evaluate_camera_readiness_fast?(
    ts_ms: number,
    world_xyzv: Float64Array,
    image_xy: Float64Array,
    mean_luma: number,
  ): CalibrationReadiness;
  process_hand(hand_js: HandFrame): ProcessHandResult;
  process_hand_fast?(
    ts_ms: number,
    is_left: boolean,
    world_xyz: Float64Array,
  ): ProcessHandResult;
  process_pose(pose_js: PoseFrame, confidence: number): ProcessPoseResult;
  process_pose_fast?(
    ts_ms: number,
    world_xyzv: Float64Array,
    image_xy: Float64Array,
    confidence: number,
  ): Omit<ProcessPoseResult, 'solved_landmarks'> & { solved_landmarks?: Landmark3D[] };
  reset(): void;
  free(): void;
}

export interface VisionWorkerPipelineOptions {
  provider: VisionProvider;
  createSession: (protocolJson: string) => WasmSessionLike;
  emit: (msg: VisionWorkerResponse) => void;
  nowMs?: () => number;
  sampleLuma?: (bitmap: ClosableBitmap) => number;
}

interface ProviderWithOptionalSetDelegate extends VisionProvider {
  setDelegate?: (delegate: VisionDelegate) => Promise<void>;
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function jointAngleDeg3D(a: Landmark3D, b: Landmark3D, c: Landmark3D): number {
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const baz = a.z - b.z;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const bcz = c.z - b.z;
  const magA = Math.hypot(bax, bay, baz);
  const magC = Math.hypot(bcx, bcy, bcz);
  if (magA < 1e-6 || magC < 1e-6) return 180;
  const cosAngle = clamp((bax * bcx + bay * bcy + baz * bcz) / (magA * magC), -1, 1);
  return Math.acos(cosAngle) * RAD_TO_DEG;
}

/**
 * Computes real-time posture metrics from Pose shoulder/ear alignment
 * and optional neutral baseline.
 */
export function computePostureMetrics(
  pose: PoseFrame | null,
  baseline: NeutralPostureBaseline | null,
): PostureMetrics | null {
  if (!pose || pose.world_landmarks.length < 13) return null;
  const w = pose.world_landmarks;
  const lEar = w[7];
  const rEar = w[8];
  const lSh = w[11];
  const rSh = w[12];
  if (!lSh || !rSh) return null;

  const shoulderDx = Math.max(Math.abs(lSh.x - rSh.x), 0.05);
  const shoulderTiltDeg = Math.atan2(lSh.y - rSh.y, shoulderDx) * RAD_TO_DEG;

  let headRollDeg = 0;
  const headPitchDeg = 0;
  const headYawDeg = 0;
  if (lEar && rEar) {
    const earDx = Math.max(Math.abs(lEar.x - rEar.x), 0.03);
    headRollDeg = Math.atan2(lEar.y - rEar.y, earDx) * RAD_TO_DEG;
  }

  const earMidZ = lEar && rEar ? (lEar.z + rEar.z) * 0.5 : (lSh.z + rSh.z) * 0.5;
  const shoulderMidZ = (lSh.z + rSh.z) * 0.5;
  const shoulderWidth = Math.max(Math.hypot(lSh.x - rSh.x, lSh.z - rSh.z), 0.15);
  const earShoulderOffsetNorm = clamp((shoulderMidZ - earMidZ) / shoulderWidth, -1, 1);

  const forwardHeadDelta = baseline
    ? earShoulderOffsetNorm - baseline.earShoulderOffsetNorm
    : earShoulderOffsetNorm;

  const baseShoulderTilt = baseline ? baseline.shoulderTiltDeg : 0;
  const baseHeadRoll = baseline ? baseline.headRollDeg : 0;
  const baseHeadPitch = baseline ? baseline.headPitchDeg : 0;

  const shoulderErr = Math.abs(shoulderTiltDeg - baseShoulderTilt);
  const rollErr = Math.abs(headRollDeg - baseHeadRoll);
  const pitchErr = Math.abs(headPitchDeg - baseHeadPitch);
  const fwdErr = Math.abs(forwardHeadDelta) * 100;

  const postureScore0To100 = Math.round(
    clamp(100 - shoulderErr * 2.5 - rollErr * 1.8 - pitchErr * 1.1 - fwdErr * 1.0, 0, 100),
  );

  const status: PostureMetrics['status'] =
    postureScore0To100 >= 80
      ? 'aligned'
      : postureScore0To100 >= 55
        ? 'mild_drift'
        : 'correct_now';

  return {
    shoulderTiltDeg: Number(shoulderTiltDeg.toFixed(1)),
    headRollDeg: Number(headRollDeg.toFixed(1)),
    headPitchDeg: Number(headPitchDeg.toFixed(1)),
    headYawDeg: Number(headYawDeg.toFixed(1)),
    forwardHeadDelta: Number(forwardHeadDelta.toFixed(3)),
    earShoulderOffsetNorm: Number(earShoulderOffsetNorm.toFixed(3)),
    postureScore0To100,
    status,
    calibratedBaseline: baseline !== null,
  };
}

/**
 * Computes real-time lower-body biomechanics from MediaPipe hip-knee-ankle geometry.
 */
export function computeLowerBodyMetrics(
  pose: PoseFrame | null,
  prevHipHeightNorm: number | null,
  prevTsMs: number | null,
  tsMs: number,
): LowerBodyMetrics | null {
  if (!pose || pose.world_landmarks.length < 29 || pose.image_landmarks.length < 29) {
    return null;
  }
  const w = pose.world_landmarks;
  const im = pose.image_landmarks;
  const lHip = w[23];
  const rHip = w[24];
  const lKnee = w[25];
  const rKnee = w[26];
  const lAnkle = w[27];
  const rAnkle = w[28];
  const lHipIm = im[23];
  const rHipIm = im[24];
  if (!lHip || !rHip || !lKnee || !rKnee || !lAnkle || !rAnkle || !lHipIm || !rHipIm) {
    return null;
  }

  const lowerBodyVisible =
    lHip.visibility >= 0.4 &&
    rHip.visibility >= 0.4 &&
    lKnee.visibility >= 0.4 &&
    rKnee.visibility >= 0.4 &&
    lAnkle.visibility >= 0.4 &&
    rAnkle.visibility >= 0.4;

  const leftKneeFlexDeg = clamp(180 - jointAngleDeg3D(lHip, lKnee, lAnkle), 0, 165);
  const rightKneeFlexDeg = clamp(180 - jointAngleDeg3D(rHip, rKnee, rAnkle), 0, 165);

  const computeValgusDeg = (
    hip: Landmark3D,
    knee: Landmark3D,
    ankle: Landmark3D,
    sign: number,
  ): number => {
    const dyTotal = ankle.y - hip.y;
    const t = Math.abs(dyTotal) > 1e-4 ? clamp((knee.y - hip.y) / dyTotal, 0, 1) : 0.5;
    const expectedX = hip.x + (ankle.x - hip.x) * t;
    // Positive = medial collapse (valgus); negative = lateral bow (varus)
    const medialOffset = (knee.x - expectedX) * sign;
    const legLen = Math.max(Math.hypot(ankle.x - hip.x, ankle.y - hip.y), 0.2);
    return clamp(Math.atan2(medialOffset, legLen) * RAD_TO_DEG, -45, 45);
  };

  // Gate frontal-plane knee valgus on horizontal hip separation so sagittal views do not emit bogus collapse.
  const frontalViewVisible = Math.abs(lHip.x - rHip.x) > 0.12;
  const medialSignLeft = lHip.x >= rHip.x ? -1 : 1;
  const medialSignRight = -medialSignLeft;
  const leftValgusDeg = frontalViewVisible
    ? computeValgusDeg(lHip, lKnee, lAnkle, medialSignLeft)
    : 0;
  const rightValgusDeg = frontalViewVisible
    ? computeValgusDeg(rHip, rKnee, rAnkle, medialSignRight)
    : 0;

  const hipDx = Math.max(Math.abs(lHip.x - rHip.x), 0.05);
  const hipLevelDeg = Math.atan2(lHip.y - rHip.y, hipDx) * RAD_TO_DEG;

  const stanceSymmetryPct = clamp(
    100 - Math.abs(leftKneeFlexDeg - rightKneeFlexDeg) * 2.2 - Math.abs(leftValgusDeg - rightValgusDeg) * 1.5,
    0,
    100,
  );

  const hipHeightNorm = clamp(1 - (lHipIm.y + rHipIm.y) * 0.5, 0, 1);
  let verticalVelocityNorm = 0;
  if (prevHipHeightNorm !== null && prevTsMs !== null && tsMs > prevTsMs) {
    const dtS = Math.max((tsMs - prevTsMs) / 1000, 0.008);
    verticalVelocityNorm = clamp((hipHeightNorm - prevHipHeightNorm) / dtS, -2, 2);
  }

  const avgKneeFlex = (leftKneeFlexDeg + rightKneeFlexDeg) * 0.5;
  let phase: LowerBodyMetrics['phase'];
  if (verticalVelocityNorm > 0.08) {
    phase = 'rising';
  } else if (verticalVelocityNorm < -0.08) {
    phase = 'lowering';
  } else if (hipHeightNorm >= 0.48 && avgKneeFlex < 45) {
    phase = 'standing';
  } else {
    phase = 'seated';
  }

  return {
    leftKneeFlexDeg: Number(leftKneeFlexDeg.toFixed(1)),
    rightKneeFlexDeg: Number(rightKneeFlexDeg.toFixed(1)),
    leftValgusDeg: Number(leftValgusDeg.toFixed(1)),
    rightValgusDeg: Number(rightValgusDeg.toFixed(1)),
    hipLevelDeg: Number(hipLevelDeg.toFixed(1)),
    stanceSymmetryPct: Number(stanceSymmetryPct.toFixed(1)),
    hipHeightNorm: Number(hipHeightNorm.toFixed(3)),
    verticalVelocityNorm: Number(verticalVelocityNorm.toFixed(3)),
    phase,
    lowerBodyVisible,
  };
}

/**
 * Pure, DOM-free vision processing pipeline driving a `VisionProvider`,
 * `ModeAwareScheduler`, `ThermalWatchdog`, and `KinesisSessionWasm`.
 *
 * Enforces `HAZ-08` disposal hygiene: every `ImageBitmap` and provider disposable
 * (segmentation mask / result handle) is closed inside `finally`, and every replaced
 * or retired WASM session has `.free()` called exactly once.
 */
export class VisionWorkerPipeline {
  private readonly provider: ProviderWithOptionalSetDelegate;
  private readonly createSession: (protocolJson: string) => WasmSessionLike;
  private readonly emit: (msg: VisionWorkerResponse) => void;
  private readonly nowMs: () => number;
  private readonly sampleLuma: ((bitmap: ClosableBitmap) => number) | undefined;

  private readonly scheduler = new ModeAwareScheduler();
  private readonly watchdog = new ThermalWatchdog();

  private session: WasmSessionLike | null = null;
  private initialized = false;
  private disposed = false;
  private syntheticOnly = false;
  private suppressContextLost = false;

  private modality: VisionModality = 'full_body';
  private activeSide: ActiveSide = 'right';
  private targetRomOverride: number | null = null;
  private enableGestures = false;
  private modelsVerified = false;

  private processedFrames = 0;
  private droppedFrames = 0;
  private contextLostCount = 0;
  private bitmapsClosed = 0;
  private masksClosed = 0;
  private lastInferenceMs = 0;
  private lastWasmMs = 0;
  private lastTotalMs = 0;
  private lastMeanLuma = DEFAULT_MEAN_LUMA;
  private lastLumaTsMs: number | null = null;
  private lastFrameTsMs = 0;
  private fpsTimestamps: number[] = [];

  private lastPoseResult: ProcessPoseResult | null = null;
  private lastReadiness: CalibrationReadiness | null = null;
  private lastReadinessTsMs: number | null = null;
  private lastHands: Array<{ handedness: Handedness; result: ProcessHandResult }> = [];
  private lastPostureMetrics: PostureMetrics | null = null;
  private lastLowerBodyMetrics: LowerBodyMetrics | null = null;
  private lastHipHeightNorm: number | null = null;
  private lastHipHeightTsMs: number | null = null;
  private lastRawPose: PoseFrame | null = null;
  private postureBaseline: NeutralPostureBaseline | null = null;
  private lastOverlay: OverlaySnapshot = { pose: null, hands: [] };
  private lastPoseSeenTsMs: number | null = null;
  private lastHandsSeenTsMs: number | null = null;

  private ikCollector: { target: number; frames: Landmark3D[][] } | null = null;

  // Reusable zero-allocation typed-array scratch buffers for WASM fast-paths.
  private readonly poseWorldBuf = new Float64Array(132);
  private readonly poseImageBuf = new Float64Array(66);
  private readonly handWorldBuf = new Float64Array(63);

  constructor(options: VisionWorkerPipelineOptions) {
    this.provider = options.provider;
    this.createSession = options.createSession;
    this.emit = options.emit;
    this.nowMs = options.nowMs ?? defaultNowMs;
    this.sampleLuma = options.sampleLuma;
  }

  getMetrics(): VisionWorkerMetrics {
    const rates = this.scheduler.getRates(this.lastFrameTsMs);
    return {
      inferenceMs: this.lastInferenceMs,
      wasmMs: this.lastWasmMs,
      totalMs: this.lastTotalMs,
      droppedFrames: this.droppedFrames,
      processedFrames: this.processedFrames,
      fps: this.fpsTimestamps.length,
      poseHz: rates.poseHz,
      handsHz: rates.handsHz,
      meanLuma: this.lastMeanLuma,
      thermal: this.watchdog.getState(),
      contextLostCount: this.contextLostCount,
      bitmapsClosed: this.bitmapsClosed,
      masksClosed: this.masksClosed,
      modelsVerified: this.modelsVerified,
    };
  }

  async handle(req: VisionWorkerRequest): Promise<void> {
    if (this.disposed) {
      if (req.type === 'frame') {
        this.closeBitmap(req.bitmap);
      }
      return;
    }

    switch (req.type) {
      case 'init':
        await this.handleInit(req);
        break;
      case 'frame':
        await this.handleFrame(req);
        break;
      case 'synthetic_frame':
        this.handleSyntheticFrame(req);
        break;
      case 'set_protocol':
        this.handleSetProtocol(req);
        break;
      case 'set_gestures':
        this.enableGestures = Boolean(req.enabled);
        if (
          !this.enableGestures &&
          (this.modality === 'full_body' ||
            this.modality === 'balance' ||
            this.modality === 'posture')
        ) {
          this.lastHands = [];
          this.lastOverlay = { pose: this.lastOverlay.pose, hands: [] };
          this.lastHandsSeenTsMs = null;
        }
        break;
      case 'set_side':
        this.activeSide = req.activeSide;
        this.provider.setModality?.(this.modality, req.activeSide);
        try {
          this.session?.set_active_side(req.activeSide);
        } catch (err) {
          this.emitError('SESSION_ERROR', formatError(err), true);
        }
        break;
      case 'set_target_rom':
        this.targetRomOverride = req.deg;
        try {
          this.session?.set_target_rom_override(req.deg);
        } catch (err) {
          this.emitError('SESSION_ERROR', formatError(err), true);
        }
        break;
      case 'calibrate_ik':
        this.handleStartIkCalibration(req.targetFrames);
        break;
      case 'calibrate_neutral_posture':
        this.handleCalibrateNeutralPosture();
        break;
      case 'reset_session':
        this.handleResetSession();
        break;
      case 'set_tier':
        await this.handleSetTier(req.tier);
        break;
      case 'set_delegate':
        await this.handleSetDelegate(req.delegate);
        break;
      case 'simulate_context_lost':
        await this.handleSimulateContextLost();
        break;
      case 'dispose':
        this.handleDispose();
        break;
    }
  }

  private async handleInit(req: Extract<VisionWorkerRequest, { type: 'init' }>): Promise<void> {
    this.freeSession();
    this.initialized = false;
    this.resetTrackingState();
    this.scheduler.reset();
    this.fpsTimestamps = [];

    this.syntheticOnly = Boolean(req.syntheticOnly);
    this.modality = req.modality;
    this.activeSide = req.activeSide;
    this.targetRomOverride = req.targetRomOverride ?? null;
    this.enableGestures = Boolean(req.enableGestures);

    let newSession: WasmSessionLike | null = null;
    try {
      newSession = this.createSession(req.protocolJson);
      newSession.set_active_side(this.activeSide);
      newSession.set_target_rom_override(this.targetRomOverride);
      this.session = newSession;

      const preferredTier: VisionTier = req.preferredTier ?? 'lite';
      const preferredDelegate: VisionDelegate = req.preferredDelegate ?? 'GPU';

      if (this.syntheticOnly) {
        this.modelsVerified = false;
        const delegate: VisionDelegate = req.preferredDelegate ?? 'CPU';
        this.watchdog.reset({ tier: preferredTier, delegate, resolutionIndex: 0 });
        this.initialized = true;
        this.emit({
          type: 'ready',
          provider: 'synthetic',
          delegate,
          tier: preferredTier,
          modelsVerified: false,
          loadedModels: [],
        });
        return;
      }

      this.watchdog.reset({ tier: preferredTier, delegate: preferredDelegate, resolutionIndex: 0 });

      const initRes = await this.provider.init({
        modelsBaseUrl: req.modelsBaseUrl ?? '/models',
        preferredTier,
        preferredDelegate,
        verifyChecksums: req.verifyChecksums ?? true,
        initialModality: this.modality,
        initialActiveSide: this.activeSide,
        onProgress: (progress) => {
          if (!this.disposed) this.emit({ type: 'progress', progress });
        },
        onContextLost: (reason) => {
          this.handleProviderContextLost(reason);
        },
      });

      if (this.disposed) {
        this.freeSession();
        return;
      }

      this.modelsVerified = initRes.modelsVerified;
      this.watchdog.reset({
        tier: initRes.tier,
        delegate: initRes.delegate,
        resolutionIndex: 0,
      });
      this.initialized = true;
      this.emit({
        type: 'ready',
        provider: this.provider.kind,
        delegate: initRes.delegate,
        tier: initRes.tier,
        modelsVerified: initRes.modelsVerified,
        loadedModels: initRes.loadedModels,
      });
    } catch (err) {
      if (newSession && this.session === newSession) {
        this.freeSession();
      } else if (newSession) {
        try {
          newSession.free();
        } catch {
          // Ignore secondary cleanup error.
        }
      }
      this.initialized = false;
      if (!this.disposed) {
        this.emitError('INIT_ERROR', formatError(err), false);
      }
    }
  }

  private async handleFrame(req: Extract<VisionWorkerRequest, { type: 'frame' }>): Promise<void> {
    if (req.droppedSinceLast && req.droppedSinceLast > 0) {
      this.droppedFrames += Math.floor(req.droppedSinceLast);
    }

    let raw: RawDetectionResult | null = null;
    let pendingOutput: VisionFrameOutput | null = null;

    try {
      if (!this.initialized || !this.session) {
        this.emitError('FRAME_ERROR', 'Vision pipeline is not initialized.', true);
        return;
      }
      if (this.syntheticOnly) {
        this.emitError(
          'FRAME_ERROR',
          'Cannot process video frames while pipeline is initialized in syntheticOnly mode.',
          true,
        );
        return;
      }

      const tStart = this.nowMs();
      const tsMs = Number.isFinite(req.tsMs) ? req.tsMs : tStart;
      let meanLuma = this.lastMeanLuma;
      if (req.meanLuma !== undefined && Number.isFinite(req.meanLuma)) {
        meanLuma = clamp(req.meanLuma, 0, 255);
        this.lastLumaTsMs = tsMs;
      } else if (this.sampleLuma && this.modality !== 'fine_motor') {
        const lightingOk = this.lastReadiness?.lighting_ok === true;
        const fsmState = this.lastPoseResult?.telemetry.fsm_state;
        const midRep =
          fsmState === 'ascending' || fsmState === 'holding' || fsmState === 'descending';
        // Avoid GPU->CPU getImageData readback stalls mid-rep once lighting is verified OK.
        if (!(lightingOk && midRep)) {
          const interval = lightingOk ? LUMA_ACTIVE_INTERVAL_MS : LUMA_PRE_START_INTERVAL_MS;
          const lumaDue =
            this.lastLumaTsMs === null ||
            tsMs < this.lastLumaTsMs ||
            tsMs - this.lastLumaTsMs >= interval;
          if (lumaDue) {
            meanLuma = clamp(this.sampleLuma(req.bitmap), 0, 255);
            this.lastLumaTsMs = tsMs;
          }
        }
      }

      const emaMs = this.processedFrames > 0 ? this.watchdog.getState().emaLatencyMs : 0;
      const schedule = this.scheduler.decide(
        this.modality,
        tsMs,
        emaMs > 0 ? emaMs : undefined,
        this.enableGestures,
      );
      const tInfStart = this.nowMs();
      raw = await this.provider.detect(req.bitmap, tsMs, schedule);
      const tInfEnd = this.nowMs();
      const inferenceMs =
        raw.inferenceMs !== undefined && Number.isFinite(raw.inferenceMs)
          ? Math.max(0, raw.inferenceMs)
          : Math.max(0, tInfEnd - tInfStart);

      if (this.disposed || !this.session) {
        return;
      }

      this.scheduler.recordExecution(schedule, tsMs);
      const stepDown = this.watchdog.record(inferenceMs, tsMs);
      if (stepDown) {
        this.emit({
          type: 'thermal_step_down',
          thermal: stepDown.state,
          reason: stepDown.reason,
        });
        if (stepDown.kind === 'tier' && !this.disposed) {
          try {
            await this.provider.setTier('lite');
            this.watchdog.setTier(this.provider.tier);
          } catch (tierErr) {
            this.emitError('TIER_ERROR', formatError(tierErr), true);
          }
        }
      }

      if (this.disposed || !this.session) {
        return;
      }

      pendingOutput = this.processDetections(
        this.session,
        raw,
        schedule,
        tsMs,
        meanLuma,
        inferenceMs,
        tStart,
      );
    } catch (err) {
      if (!this.disposed) {
        this.emitError('FRAME_ERROR', formatError(err), true);
      }
    } finally {
      if (raw?.disposables) {
        for (let i = 0; i < raw.disposables.length; i += 1) {
          const item = raw.disposables[i];
          if (!item) continue;
          try {
            item.close();
          } catch {
            // Ignore already-closed GPU resource.
          }
          this.masksClosed += 1;
        }
      }
      this.closeBitmap(req.bitmap);
    }

    if (pendingOutput && !this.disposed) {
      pendingOutput.metrics.bitmapsClosed = this.bitmapsClosed;
      pendingOutput.metrics.masksClosed = this.masksClosed;
      this.emit({ type: 'result', output: pendingOutput });
    }
  }

  private handleSyntheticFrame(
    req: Extract<VisionWorkerRequest, { type: 'synthetic_frame' }>,
  ): void {
    if (!this.initialized || !this.session) {
      this.emitError('FRAME_ERROR', 'Vision pipeline is not initialized.', true);
      return;
    }

    try {
      if (req.droppedSinceLast && req.droppedSinceLast > 0) {
        this.droppedFrames += Math.floor(req.droppedSinceLast);
      }
      const tStart = this.nowMs();
      const tsMs = Number.isFinite(req.tsMs) ? req.tsMs : tStart;
      const meanLuma =
        req.meanLuma !== undefined && Number.isFinite(req.meanLuma)
          ? clamp(req.meanLuma, 0, 255)
          : DEFAULT_MEAN_LUMA;

      const schedule: ScheduleDecision = {
        runPose:
          req.pose !== null ||
          this.modality === 'full_body' ||
          this.modality === 'posture' ||
          this.modality === 'balance' ||
          this.modality === 'complete',
        runHands:
          (req.hands?.length ?? 0) > 0 ||
          this.modality === 'fine_motor' ||
          this.modality === 'complete',
      };

      const raw: RawDetectionResult = {
        pose: req.pose ?? null,
        hands: req.hands ?? [],
        overlay: req.overlay ?? { pose: null, hands: [] },
        disposables: [],
        inferenceMs: 0,
      };

      this.scheduler.recordExecution(
        {
          runPose: (req.pose ?? null) !== null,
          runHands: (req.hands?.length ?? 0) > 0,
        },
        tsMs,
      );

      const output = this.processDetections(
        this.session,
        raw,
        schedule,
        tsMs,
        meanLuma,
        0,
        tStart,
        req.poseConfidence,
      );
      this.emit({ type: 'result', output });
    } catch (err) {
      this.emitError('FRAME_ERROR', formatError(err), true);
    }
  }

  private processDetections(
    session: WasmSessionLike,
    raw: RawDetectionResult,
    schedule: ScheduleDecision,
    tsMs: number,
    meanLuma: number,
    inferenceMs: number,
    tStart: number,
    poseConfidenceOverride?: number,
  ): VisionFrameOutput {
    const tWasmStart = this.nowMs();

    const freshPose = schedule.runPose ? raw.pose : null;
    let completedRep: RepSummary | null = null;
    let gestureEvent: GestureEvent | null = null;
    let overlayPose = this.lastOverlay.pose;
    let overlayHands = this.lastOverlay.hands;

    // 1. Pose
    if (freshPose !== null) {
      const confidence =
        poseConfidenceOverride !== undefined && Number.isFinite(poseConfidenceOverride)
          ? clamp(poseConfidenceOverride, 0, 1)
          : computePoseConfidence(freshPose.world_landmarks);
      const usePoseFast =
        typeof session.process_pose_fast === 'function' &&
        freshPose.world_landmarks.length === 33 &&
        freshPose.image_landmarks.length === 33;
      let poseRes: ProcessPoseResult;
      if (usePoseFast) {
        this.packPoseBuffers(freshPose);
        const fastRes = session.process_pose_fast!(
          freshPose.ts_ms,
          this.poseWorldBuf,
          this.poseImageBuf,
          confidence,
        );
        poseRes = {
          ...fastRes,
          solved_landmarks: fastRes.solved_landmarks ?? EMPTY_SOLVED_LANDMARKS,
        };
      } else {
        poseRes = session.process_pose(freshPose, confidence);
      }

      this.lastPoseResult = poseRes;
      this.lastRawPose = freshPose;
      this.lastPoseSeenTsMs = tsMs;
      completedRep = poseRes.completed_rep ?? null;
      overlayPose = raw.overlay.pose;

      this.lastPostureMetrics = computePostureMetrics(freshPose, this.postureBaseline);
      const lowerBody = computeLowerBodyMetrics(
        freshPose,
        this.lastHipHeightNorm,
        this.lastHipHeightTsMs,
        tsMs,
      );
      this.lastLowerBodyMetrics = lowerBody;
      if (lowerBody) {
        this.lastHipHeightNorm = lowerBody.hipHeightNorm;
        this.lastHipHeightTsMs = tsMs;
      }

      if (
        this.lastReadinessTsMs === null ||
        tsMs < this.lastReadinessTsMs ||
        tsMs - this.lastReadinessTsMs >= READINESS_INTERVAL_MS - 1e-6
      ) {
        if (usePoseFast && typeof session.evaluate_camera_readiness_fast === 'function') {
          this.lastReadiness = session.evaluate_camera_readiness_fast(
            freshPose.ts_ms,
            this.poseWorldBuf,
            this.poseImageBuf,
            meanLuma,
          );
        } else {
          this.lastReadiness = session.evaluate_camera_readiness(freshPose, meanLuma);
        }
        this.lastReadinessTsMs = tsMs;
      }

      this.collectIkFrame(session, freshPose, confidence);
    } else if (schedule.runPose) {
      const coastExpired =
        this.lastPoseSeenTsMs === null ||
        tsMs < this.lastPoseSeenTsMs ||
        tsMs - this.lastPoseSeenTsMs > DROPOUT_COAST_MS;
      if (coastExpired) {
        this.lastPoseResult = null;
        this.lastRawPose = null;
        this.lastPostureMetrics = null;
        this.lastLowerBodyMetrics = null;
        overlayPose = null;
      }
    } else if (this.modality === 'fine_motor') {
      this.lastPoseResult = null;
      this.lastRawPose = null;
      this.lastReadiness = null;
      this.lastPostureMetrics = null;
      this.lastLowerBodyMetrics = null;
      overlayPose = null;
    }

    // 3. Hands (retain between staggered ticks; clear when a scheduled tick finds no hands).
    if (schedule.runHands) {
      const handResults: Array<{ handedness: Handedness; result: ProcessHandResult }> = [];
      const useHandFast = typeof session.process_hand_fast === 'function';
      for (let i = 0; i < raw.hands.length; i += 1) {
        const hand = raw.hands[i];
        if (!hand) continue;
        let res: ProcessHandResult;
        if (useHandFast && hand.world_landmarks.length === 21) {
          this.packHandBuffer(hand);
          res = session.process_hand_fast!(
            hand.ts_ms,
            hand.handedness === 'left',
            this.handWorldBuf,
          );
        } else {
          res = session.process_hand(hand);
        }
        handResults.push({ handedness: hand.handedness, result: res });
        if (res.gesture && !gestureEvent) {
          gestureEvent = res.gesture;
        }
      }
      if (handResults.length > 0 || raw.overlay.hands.length > 0) {
        this.lastHands = handResults;
        overlayHands = raw.overlay.hands;
        this.lastHandsSeenTsMs = tsMs;
      } else {
        const coastExpired =
          this.lastHandsSeenTsMs === null ||
          tsMs < this.lastHandsSeenTsMs ||
          tsMs - this.lastHandsSeenTsMs > DROPOUT_COAST_MS;
        if (coastExpired) {
          this.lastHands = [];
          overlayHands = [];
        }
      }
    }

    this.lastOverlay = {
      pose: overlayPose,
      hands: overlayHands,
    };

    const tWasmEnd = this.nowMs();
    const wasmMs = Math.max(0, tWasmEnd - tWasmStart);
    const totalMs = Math.max(0, tWasmEnd - tStart);

    this.processedFrames += 1;
    this.lastInferenceMs = inferenceMs;
    this.lastWasmMs = wasmMs;
    this.lastTotalMs = totalMs;
    this.lastMeanLuma = meanLuma;
    this.lastFrameTsMs = tsMs;
    const fps = this.recordFps(tWasmEnd);
    const rates = this.scheduler.getRates(tsMs);

    return {
      tsMs,
      modality: this.modality,
      provider: this.syntheticOnly ? 'synthetic' : this.provider.kind,
      poseResult: this.lastPoseResult,
      readiness: this.lastReadiness,
      hands: this.lastHands,
      postureMetrics: this.lastPostureMetrics,
      lowerBodyMetrics: this.lastLowerBodyMetrics,
      overlay: this.lastOverlay,
      metrics: {
        inferenceMs,
        wasmMs,
        totalMs,
        droppedFrames: this.droppedFrames,
        processedFrames: this.processedFrames,
        fps,
        poseHz: rates.poseHz,
        handsHz: rates.handsHz,
        meanLuma,
        thermal: this.watchdog.getState(),
        contextLostCount: this.contextLostCount,
        bitmapsClosed: this.bitmapsClosed,
        masksClosed: this.masksClosed,
        modelsVerified: this.modelsVerified,
      },
      completedRep,
      gestureEvent,
    };
  }

  private collectIkFrame(session: WasmSessionLike, pose: PoseFrame, confidence: number): void {
    const collector = this.ikCollector;
    if (!collector || confidence < IK_MIN_CONFIDENCE) return;

    collector.frames.push(pose.world_landmarks.map((lm) => ({ ...lm })));
    const collected = collector.frames.length;
    const target = collector.target;

    if (collected < target) {
      this.emit({ type: 'calibration_ik', status: 'collecting', collected, target });
      return;
    }

    const frames = collector.frames;
    this.ikCollector = null;
    try {
      session.calibrate_ik(frames);
      this.emit({ type: 'calibration_ik', status: 'done', collected, target });
    } catch (err) {
      this.emit({
        type: 'calibration_ik',
        status: 'error',
        collected,
        target,
        message: formatError(err),
      });
    }
  }

  private handleSetProtocol(req: Extract<VisionWorkerRequest, { type: 'set_protocol' }>): void {
    let nextSession: WasmSessionLike | null = null;
    try {
      nextSession = this.createSession(req.protocolJson);
      nextSession.set_active_side(req.activeSide);
      nextSession.set_target_rom_override(req.targetRomOverride ?? null);
    } catch (err) {
      if (nextSession) {
        try {
          nextSession.free();
        } catch {
          // Ignore cleanup failure.
        }
      }
      this.emitError('PROTOCOL_ERROR', formatError(err), true);
      return;
    }

    this.freeSession();
    this.session = nextSession;
    this.modality = req.modality;
    this.activeSide = req.activeSide;
    this.targetRomOverride = req.targetRomOverride ?? null;
    if (req.enableGestures !== undefined) {
      this.enableGestures = Boolean(req.enableGestures);
    }
    this.provider.setModality?.(req.modality, req.activeSide);
    this.resetTrackingState();
    this.scheduler.reset();
  }

  private packPoseBuffers(pose: PoseFrame): void {
    const wb = this.poseWorldBuf;
    const ib = this.poseImageBuf;
    const wl = pose.world_landmarks;
    const il = pose.image_landmarks;
    for (let i = 0; i < 33; i += 1) {
      const w = wl[i]!;
      const o4 = i * 4;
      wb[o4] = w.x;
      wb[o4 + 1] = w.y;
      wb[o4 + 2] = w.z;
      wb[o4 + 3] = w.visibility;
      const im = il[i]!;
      const o2 = i * 2;
      ib[o2] = im.x;
      ib[o2 + 1] = im.y;
    }
  }

  private packHandBuffer(hand: HandFrame): void {
    const hb = this.handWorldBuf;
    const wl = hand.world_landmarks;
    for (let i = 0; i < 21; i += 1) {
      const w = wl[i]!;
      const o3 = i * 3;
      hb[o3] = w.x;
      hb[o3 + 1] = w.y;
      hb[o3 + 2] = w.z;
    }
  }

  private handleStartIkCalibration(targetFrames?: number): void {
    const target = Math.max(
      1,
      Math.round(
        targetFrames !== undefined && Number.isFinite(targetFrames)
          ? targetFrames
          : DEFAULT_IK_TARGET_FRAMES,
      ),
    );
    if (!this.initialized || !this.session) {
      this.emit({
        type: 'calibration_ik',
        status: 'error',
        collected: 0,
        target,
        message: 'Vision pipeline is not initialized.',
      });
      return;
    }
    if (this.modality !== 'full_body' && this.modality !== 'balance') {
      this.emit({
        type: 'calibration_ik',
        status: 'error',
        collected: 0,
        target,
        message: 'IK calibration requires a full-body or balance protocol.',
      });
      return;
    }
    this.ikCollector = { target, frames: [] };
    this.emit({ type: 'calibration_ik', status: 'collecting', collected: 0, target });
  }

  private handleCalibrateNeutralPosture(): void {
    if (!this.lastRawPose) return;
    const current = computePostureMetrics(this.lastRawPose, null);
    if (!current) return;
    this.postureBaseline = {
      shoulderTiltDeg: current.shoulderTiltDeg,
      headRollDeg: current.headRollDeg,
      headPitchDeg: current.headPitchDeg,
      earShoulderOffsetNorm: current.earShoulderOffsetNorm,
    };
    this.lastPostureMetrics = computePostureMetrics(this.lastRawPose, this.postureBaseline);
  }

  private handleResetSession(): void {
    try {
      this.session?.reset();
    } catch (err) {
      this.emitError('SESSION_ERROR', formatError(err), true);
    }
    this.resetTrackingState();
    this.scheduler.reset();
    const state = this.watchdog.getState();
    this.watchdog.reset({ tier: state.tier, delegate: state.delegate });
  }

  private async handleSetTier(tier: VisionTier): Promise<void> {
    if (this.syntheticOnly || !this.initialized) {
      this.watchdog.setTier(tier);
      return;
    }
    try {
      await this.provider.setTier(tier);
      this.watchdog.setTier(this.provider.tier);
    } catch (err) {
      this.emitError('TIER_ERROR', formatError(err), true);
    }
  }

  private async handleSetDelegate(delegate: VisionDelegate): Promise<void> {
    if (this.syntheticOnly || !this.initialized) {
      this.watchdog.setDelegate(delegate);
      return;
    }
    try {
      if (delegate === 'CPU') {
        const prev = this.provider.delegate;
        this.suppressContextLost = true;
        try {
          await this.provider.fallbackToCpu();
        } finally {
          this.suppressContextLost = false;
        }
        this.watchdog.setDelegate(this.provider.delegate);
        if (prev !== this.provider.delegate) {
          this.emit({
            type: 'delegate_fallback',
            from: prev,
            to: this.provider.delegate,
            reason: 'Switched vision delegate to CPU by request.',
          });
        }
        return;
      }

      if (typeof this.provider.setDelegate === 'function') {
        this.suppressContextLost = true;
        try {
          await this.provider.setDelegate('GPU');
        } finally {
          this.suppressContextLost = false;
        }
        this.watchdog.setDelegate(this.provider.delegate);
      } else {
        this.emitError(
          'DELEGATE_ERROR',
          'Active vision provider does not support switching back to GPU.',
          true,
        );
      }
    } catch (err) {
      this.watchdog.setDelegate(this.provider.delegate);
      this.emitError('DELEGATE_ERROR', formatError(err), true);
    }
  }

  private async handleSimulateContextLost(): Promise<void> {
    const prev = this.syntheticOnly ? this.watchdog.getState().delegate : this.provider.delegate;
    this.contextLostCount += 1;

    if (!this.syntheticOnly && this.initialized) {
      this.suppressContextLost = true;
      try {
        await this.provider.fallbackToCpu();
      } catch (err) {
        this.emitError('DELEGATE_ERROR', formatError(err), true);
      } finally {
        this.suppressContextLost = false;
      }
    }

    const to: VisionDelegate = this.syntheticOnly ? 'CPU' : this.provider.delegate;
    this.watchdog.setDelegate(to);
    if (!this.disposed) {
      this.emit({
        type: 'delegate_fallback',
        from: prev,
        to,
        reason: 'Simulated WebGL context loss (webglcontextlost); switched to CPU WASM.',
      });
    }
  }

  private handleProviderContextLost(reason: string): void {
    if (this.suppressContextLost || this.disposed) return;
    const prev = this.watchdog.getState().delegate;
    this.contextLostCount += 1;
    this.watchdog.setDelegate('CPU');
    this.emit({
      type: 'delegate_fallback',
      from: prev,
      to: 'CPU',
      reason,
    });
  }

  private handleDispose(): void {
    this.disposed = true;
    this.initialized = false;
    this.resetTrackingState();
    this.scheduler.reset();
    this.fpsTimestamps = [];
    this.freeSession();
    try {
      this.provider.dispose();
    } catch {
      // Ignore provider dispose failure.
    }
    this.emit({ type: 'disposed' });
  }

  private freeSession(): void {
    const current = this.session;
    this.session = null;
    if (!current) return;
    try {
      current.free();
    } catch {
      // Ignore already-freed WASM handle.
    }
  }

  private closeBitmap(bitmap: ClosableBitmap): void {
    try {
      bitmap.close();
    } catch {
      // Ignore already-closed ImageBitmap.
    }
    this.bitmapsClosed += 1;
  }

  private resetTrackingState(): void {
    this.lastPoseResult = null;
    this.lastRawPose = null;
    this.lastReadiness = null;
    this.lastReadinessTsMs = null;
    this.lastLumaTsMs = null;
    this.lastHands = [];
    this.lastPostureMetrics = null;
    this.lastLowerBodyMetrics = null;
    this.lastHipHeightNorm = null;
    this.lastHipHeightTsMs = null;
    this.postureBaseline = null;
    this.lastOverlay = { pose: null, hands: [] };
    this.lastPoseSeenTsMs = null;
    this.lastHandsSeenTsMs = null;
    this.ikCollector = null;
  }

  private recordFps(now: number): number {
    if (this.fpsTimestamps.length > 0) {
      const last = this.fpsTimestamps[this.fpsTimestamps.length - 1];
      if (last !== undefined && now < last) {
        this.fpsTimestamps = [];
      }
    }
    this.fpsTimestamps.push(now);
    const cutoff = now - FPS_WINDOW_MS;
    let drop = 0;
    while (drop < this.fpsTimestamps.length) {
      const val = this.fpsTimestamps[drop];
      if (val === undefined || val <= cutoff) {
        drop += 1;
      } else {
        break;
      }
    }
    if (drop > 0) {
      this.fpsTimestamps.splice(0, drop);
    }
    return this.fpsTimestamps.length;
  }

  private emitError(code: string, message: string, recoverable: boolean): void {
    this.emit({ type: 'error', error: { code, message, recoverable } });
  }
}
