import type {
  CalibrationReadiness,
  LowerBodyMetrics,
  Point2,
  PoseFrame,
  PostureMetrics,
  ProcessPoseResult,
  RepSummary,
} from '../demo/types';

export type { LowerBodyMetrics, PostureMetrics };

export type VisionModality =
  | 'full_body'
  | 'posture'
  | 'balance'
  | 'fine_motor'
  | 'complete';

export type VisionProviderKind =
  | 'mediapipe_lite'
  | 'mediapipe_full'
  | 'rtmpose_whole_body'
  | 'arkit_truedepth'
  | 'android_nnapi'
  | 'synthetic';

export type VisionDelegate = 'GPU' | 'CPU';
export type VisionTier = 'full' | 'lite';
export type ActiveSide = 'left' | 'right' | 'bilateral';
export type Handedness = 'left' | 'right';

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface CaptureResolution {
  width: number;
  height: number;
  label: string;
}

export const CAPTURE_RESOLUTION_LADDER: readonly CaptureResolution[] = [
  { width: 640, height: 480, label: '640×480' },
  { width: 480, height: 360, label: '480×360' },
  { width: 320, height: 240, label: '320×240' },
] as const;

export interface HandFrame {
  ts_ms: number;
  handedness: Handedness;
  world_landmarks: Point3[];
}

export interface FingerCurlAngles {
  mcp_deg: number;
  pip_deg: number;
  dip_deg: number;
}

export interface OppositionSummary {
  tap_count: number;
  correct_sequence_taps: number;
  accuracy_pct: number;
  iti_mean_ms: number;
  iti_cv_pct: number;
  fatigue_slope_ms_per_tap: number;
  mean_opening_ratio: number;
  aperture_fatigue_slope: number;
}

export interface GestureEvent {
  name: string;
  confidence: number;
  ts_ms: number;
}

export interface ProcessHandResult {
  curls: FingerCurlAngles[];
  enslaving_index: number;
  tap_finger: number | null;
  opposition_summary: OppositionSummary;
  gesture: GestureEvent | null;
}

export interface OverlayPoseLandmark {
  x: number;
  y: number;
  visibility: number;
}

export interface OverlayPose {
  imageLandmarks: OverlayPoseLandmark[];
}

export interface OverlayHand {
  handedness: Handedness;
  imageLandmarks: Point2[];
}

export interface OverlaySnapshot {
  pose: OverlayPose | null;
  hands: OverlayHand[];
}

export interface ScheduleDecision {
  runPose: boolean;
  runHands: boolean;
}

export interface ThermalState {
  emaLatencyMs: number;
  tier: VisionTier;
  resolutionIndex: number;
  resolution: CaptureResolution;
  throttled: boolean;
  highLatencyDurationMs: number;
  delegate: VisionDelegate;
}

export interface ModelLoadProgress {
  stage:
    | 'idle'
    | 'verifying'
    | 'loading_wasm'
    | 'loading_pose'
    | 'loading_hands'
    | 'ready'
    | 'error';
  modelId?: string;
  verifiedCount: number;
  totalCount: number;
  message: string;
}

export interface VisionWorkerError {
  code: string;
  message: string;
  recoverable: boolean;
}

export interface VisionWorkerMetrics {
  inferenceMs: number;
  wasmMs: number;
  totalMs: number;
  droppedFrames: number;
  processedFrames: number;
  fps: number;
  poseHz: number;
  handsHz: number;
  meanLuma: number;
  thermal: ThermalState;
  contextLostCount: number;
  bitmapsClosed: number;
  masksClosed: number;
  modelsVerified: boolean;
}

export interface VisionFrameOutput {
  tsMs: number;
  modality: VisionModality;
  provider: VisionProviderKind;
  poseResult: ProcessPoseResult | null;
  readiness: CalibrationReadiness | null;
  hands: Array<{ handedness: Handedness; result: ProcessHandResult }>;
  postureMetrics: PostureMetrics | null;
  lowerBodyMetrics: LowerBodyMetrics | null;
  overlay: OverlaySnapshot;
  metrics: VisionWorkerMetrics;
  completedRep: RepSummary | null;
  gestureEvent: GestureEvent | null;
}

export interface ClosableResource {
  close(): void;
}

export interface ClosableBitmap {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface RawDetectionResult {
  pose: PoseFrame | null;
  hands: HandFrame[];
  overlay: OverlaySnapshot;
  disposables: ClosableResource[];
  inferenceMs: number;
}

export interface VisionProviderInitOptions {
  modelsBaseUrl: string;
  verifyChecksums: boolean;
  preferredDelegate: VisionDelegate;
  preferredTier: VisionTier;
  initialModality?: VisionModality;
  initialActiveSide?: ActiveSide;
  onProgress?: (progress: ModelLoadProgress) => void;
  onContextLost?: (reason: string) => void;
}

export interface VisionProviderInitResult {
  delegate: VisionDelegate;
  tier: VisionTier;
  modelsVerified: boolean;
  loadedModels: string[];
}

export interface VisionProvider {
  readonly kind: VisionProviderKind;
  readonly delegate: VisionDelegate;
  readonly tier: VisionTier;
  readonly modelsVerified: boolean;
  init(options: VisionProviderInitOptions): Promise<VisionProviderInitResult>;
  detect(
    bitmap: ClosableBitmap,
    tsMs: number,
    schedule: ScheduleDecision,
  ): Promise<RawDetectionResult>;
  setTier(tier: VisionTier): Promise<void>;
  setModality?(modality: VisionModality, activeSide?: ActiveSide): void;
  fallbackToCpu(reason?: string): Promise<void>;
  dispose(): void;
}

export type VisionWorkerRequest =
  | {
      type: 'init';
      protocolJson: string;
      modality: VisionModality;
      activeSide: ActiveSide;
      targetRomOverride?: number | null;
      enableGestures?: boolean;
      modelsBaseUrl?: string;
      verifyChecksums?: boolean;
      preferredDelegate?: VisionDelegate;
      preferredTier?: VisionTier;
      syntheticOnly?: boolean;
      allowSyntheticFallback?: boolean;
    }
  | {
      type: 'set_protocol';
      protocolJson: string;
      modality: VisionModality;
      activeSide: ActiveSide;
      targetRomOverride?: number | null;
      enableGestures?: boolean;
    }
  | {
      type: 'set_gestures';
      enabled: boolean;
    }
  | {
      type: 'set_side';
      activeSide: ActiveSide;
    }
  | {
      type: 'set_target_rom';
      deg: number | null;
    }
  | {
      type: 'set_tier';
      tier: VisionTier;
    }
  | {
      type: 'set_delegate';
      delegate: VisionDelegate;
    }
  | {
      type: 'calibrate_ik';
      targetFrames?: number;
    }
  | {
      type: 'calibrate_neutral_posture';
    }
  | {
      type: 'reset_session';
    }
  | {
      type: 'simulate_context_lost';
    }
  | {
      type: 'frame';
      bitmap: ImageBitmap;
      tsMs: number;
      meanLuma?: number;
      droppedSinceLast?: number;
    }
  | {
      type: 'synthetic_frame';
      tsMs: number;
      pose?: PoseFrame | null;
      poseConfidence?: number;
      hands?: HandFrame[];
      overlay?: OverlaySnapshot;
      meanLuma?: number;
      droppedSinceLast?: number;
    }
  | {
      type: 'dispose';
    };

export type VisionWorkerResponse =
  | {
      type: 'progress';
      progress: ModelLoadProgress;
    }
  | {
      type: 'ready';
      provider: VisionProviderKind;
      delegate: VisionDelegate;
      tier: VisionTier;
      modelsVerified: boolean;
      loadedModels?: string[];
    }
  | {
      type: 'result';
      output: VisionFrameOutput;
    }
  | {
      type: 'calibration_ik';
      status: 'collecting' | 'done' | 'error';
      collected: number;
      target: number;
      message?: string;
    }
  | {
      type: 'thermal_step_down';
      thermal: ThermalState;
      reason: string;
    }
  | {
      type: 'delegate_fallback';
      from: VisionDelegate;
      to: VisionDelegate;
      reason: string;
    }
  | {
      type: 'error';
      error: VisionWorkerError;
    }
  | {
      type: 'disposed';
    };
