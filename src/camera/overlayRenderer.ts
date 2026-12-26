import {
  buildPoseFrame,
  isSagittalProtocol,
  samplePersona,
  type DemoPersona,
} from '../demo/poseSynth';
import type { LoadedProtocol } from '../demo/protocols';
import type { Point2, PoseFrame } from '../demo/types';
import type {
  ActiveSide,
  HandFrame,
  OverlayHand,
  OverlayPoseLandmark,
  OverlaySnapshot,
  Point3,
  VisionFrameOutput,
  VisionModality,
} from '../vision/types';
import type { OverlayStyle, StudioTheme } from './studioModes';

export interface StageViewport {
  x: number;
  y: number;
  w: number;
  h: number;
}


export interface PostureMetricsLike {
  shoulderTiltDeg?: number;
  headRollDeg?: number;
  headPitchDeg?: number;
  headYawDeg?: number;
  forwardHeadDelta?: number;
  earShoulderOffsetNorm?: number;
  postureScore0To100?: number;
  status?: 'aligned' | 'mild_drift' | 'correct_now';
  calibratedBaseline?: boolean;
}

export interface LowerBodyMetricsLike {
  leftKneeFlexDeg?: number;
  rightKneeFlexDeg?: number;
  leftValgusDeg?: number;
  rightValgusDeg?: number;
  hipLevelDeg?: number;
  stanceSymmetryPct?: number;
  hipHeightNorm?: number;
  verticalVelocityNorm?: number;
  phase?: 'seated' | 'rising' | 'standing' | 'lowering';
  lowerBodyVisible?: boolean;
}


type VisionFrameOutputExtended = VisionFrameOutput & {
  postureMetrics?: PostureMetricsLike | null;
  lowerBodyMetrics?: LowerBodyMetricsLike | null;
};


export interface OverlayRendererState {
  repPulseStartMs: number;
  tapPulseStartMs: number;
  tapPulseTipIdx: number;
  /** Pre-allocated scratch buffers eliminating per-frame object/array allocations in rAF. */
  poseX: Float32Array;
  poseY: Float32Array;
  poseVis: Float32Array;
  handX: Float32Array;
  handY: Float32Array;
  /** Cached static studio backdrop for standby & virtual preview modes. */
  backdropCanvas: HTMLCanvasElement | OffscreenCanvas | null;
  backdropKey: string;
}

export function createOverlayRendererState(): OverlayRendererState {
  return {
    repPulseStartMs: -1,
    tapPulseStartMs: -1,
    tapPulseTipIdx: 8,
    poseX: new Float32Array(33),
    poseY: new Float32Array(33),
    poseVis: new Float32Array(33),
    handX: new Float32Array(21),
    handY: new Float32Array(21),
    backdropCanvas: null,
    backdropKey: '',
  };
}

export interface FramingStageOverlay {
  active: boolean;
  ready: boolean;
  countdownSec: number | null;
  guidanceText: string;
  requiredPlane: string;
}

export interface RenderOverlayParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  nowMs: number;
  mode: 'standby' | 'camera' | 'virtual';
  theme: StudioTheme;
  overlayStyle: OverlayStyle;
  sourceWidth: number;
  sourceHeight: number;
  mirrored: boolean;
  showOverlay: boolean;
  paused: boolean;
  safetyPaused: boolean;
  reducedMotion: boolean;
  protocol: LoadedProtocol;
  modality: VisionModality;
  activeSide: ActiveSide;
  targetRomDeg: number;
  /** Latest telemetry/readiness output (may be older than `smoothedOverlay`). */
  output: VisionFrameOutput | null;
  /** 60–120 FPS One-Euro smoothed & latency-compensated overlay snapshot. */
  smoothedOverlay?: OverlaySnapshot | null;
  /** Optional live posture metrics (falls back to output.postureMetrics). */
  postureMetrics?: PostureMetricsLike | null;
  /** Optional live lower-body metrics (falls back to output.lowerBodyMetrics). */
  lowerBodyMetrics?: LowerBodyMetricsLike | null;
  /** Phase 4 optional Velocity Pacer Ghost target angle (degrees). */
  pacerTargetDeg?: number | null;
  /** Phase 4 optional hemineglect spatial anchor rail inside fullscreen canvas. */
  hemineglect?: 'off' | 'left' | 'right';
  /** Pre-start "Find Your Frame" silhouette & countdown overlay. */
  framingStage?: FramingStageOverlay | null;
  /** Optional calm near-joint form callout labels overriding defaults. */
  compensationPillText?: Readonly<Record<string, string>>;
  state: OverlayRendererState;
}

const FONT_MONO = "'Cascadia Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace";

const CYAN = '#06b6d4';
const EMERALD = '#10b981';
const TEAL = '#14b8a6';
const TEAL_LIGHT = '#5eead4';
const AMBER = '#f59e0b';
const ROSE = '#f43f5e';
const PURE_WHITE = '#ffffff';
const CONTRAST_CASING = 'rgba(15, 23, 42, 0.56)';
const NODE_HALO_DARK = 'rgba(15, 23, 42, 0.52)';
const TWO_PI = Math.PI * 2;
const HAND_FINGERTIP_MASK = (1 << 4) | (1 << 8) | (1 << 12) | (1 << 16) | (1 << 20);
const MAIN_JOINT_INDICES_FULL: readonly number[] = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 0];
const CLINICAL_JOINT_CHECKS: ReadonlyArray<{ a: number; v: number; b: number; ox: number; oy: number }> = [
  { a: 11, v: 13, b: 15, ox: -22, oy: -10 },
  { a: 12, v: 14, b: 16, ox: 22, oy: -10 },
  { a: 23, v: 25, b: 27, ox: -24, oy: 0 },
  { a: 24, v: 26, b: 28, ox: 24, oy: 0 },
];
const LOWER_BODY_LEGS: ReadonlyArray<readonly [number, number, number]> = [
  [23, 25, 27],
  [24, 26, 28],
];

const LANDMARK_INDEX_BY_NAME: Readonly<Record<string, number>> = {
  nose: 0,
  left_eye_inner: 1,
  left_eye: 2,
  left_eye_outer: 3,
  right_eye_inner: 4,
  right_eye: 5,
  right_eye_outer: 6,
  left_ear: 7,
  right_ear: 8,
  mouth_left: 9,
  mouth_right: 10,
  left_shoulder: 11,
  right_shoulder: 12,
  left_elbow: 13,
  right_elbow: 14,
  left_wrist: 15,
  right_wrist: 16,
  left_pinky: 17,
  right_pinky: 18,
  left_index: 19,
  right_index: 20,
  left_thumb: 21,
  right_thumb: 22,
  left_hip: 23,
  right_hip: 24,
  left_knee: 25,
  right_knee: 26,
  left_ankle: 27,
  right_ankle: 28,
  left_heel: 29,
  right_heel: 30,
  left_foot_index: 31,
  right_foot_index: 32,
};

/** Full core anatomical torso & limb vector connections. */
const CORE_BODY_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [11, 12],
  [11, 23],
  [12, 24],
  [23, 24],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
];

/** Distal pose hand triangles (auto-hidden when 21-pt HandLandmarker is active). */
const POSE_HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [15, 17],
  [15, 19],
  [15, 21],
  [17, 19],
  [16, 18],
  [16, 20],
  [16, 22],
  [18, 20],
];

/** Distal pose foot triangles for crisp full-body grounding. */
const POSE_FOOT_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [27, 29],
  [27, 31],
  [29, 31],
  [28, 30],
  [28, 32],
  [30, 32],
];

const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

export const OPPOSITION_TARGETS = [
  { tipIdx: 8, code: 'I', label: 'INDEX', color: '#14b8a6' },
  { tipIdx: 12, code: 'M', label: 'MIDDLE', color: '#0ea5e9' },
  { tipIdx: 16, code: 'R', label: 'RING', color: '#8b5cf6' },
  { tipIdx: 20, code: 'P', label: 'PINKY', color: '#f59e0b' },
] as const;

export interface JointTriplet {
  side: 'left' | 'right' | 'single';
  proximal: number;
  vertex: number;
  distal: number;
  labelTag: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function minJerk(u: number): number {
  const t = clamp(u, 0, 1);
  return 10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5;
}

function swapLandmarkSide(name: string): string {
  if (name.startsWith('left_')) return `right_${name.slice(5)}`;
  if (name.startsWith('right_')) return `left_${name.slice(6)}`;
  return name;
}

function resolveLandmarkIndex(name: string): number {
  return LANDMARK_INDEX_BY_NAME[name] ?? -1;
}

interface CompensationFlags {
  any: boolean;
  hike: boolean;
  lean: boolean;
  knee: boolean;
  cervical: boolean;
}

function parseCompensationFlags(activeCompensations: readonly string[] | undefined): CompensationFlags {
  let any = false;
  let hike = false;
  let lean = false;
  let knee = false;
  let cervical = false;
  if (activeCompensations && activeCompensations.length > 0) {
    any = true;
    for (let i = 0; i < activeCompensations.length; i += 1) {
      const raw = activeCompensations[i];
      if (!raw) continue;
      const norm = raw.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      if (norm === 'shoulder_hike') hike = true;
      else if (norm === 'torso_lateral_lean' || norm === 'torso_forward_lean') lean = true;
      else if (norm === 'knee_valgus') knee = true;
      else if (norm === 'cervical_protraction') cervical = true;
    }
  }
  return { any, hike, lean, knee, cervical };
}

function pairMatches(a: number, b: number, x: number, y: number): boolean {
  return (a === x && b === y) || (a === y && b === x);
}

function visibilityAlpha(v: number): number {
  if (!Number.isFinite(v)) return 0.9;
  return clamp((v - 0.12) / 0.68, 0.16, 1);
}

function projectX(nx: number, vp: StageViewport, mirrored: boolean): number {
  return vp.x + (mirrored ? 1 - nx : nx) * vp.w;
}

function projectY(ny: number, vp: StageViewport): number {
  return vp.y + ny * vp.h;
}

function angleDeg2DCoords(
  ax: number,
  ay: number,
  vx: number,
  vy: number,
  bx: number,
  by: number,
): number | null {
  const ux = ax - vx;
  const uy = ay - vy;
  const wx = bx - vx;
  const wy = by - vy;
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(wx, wy);
  if (lu < 1e-4 || lv < 1e-4) return null;
  const c = clamp((ux * wx + uy * wy) / (lu * lv), -1, 1);
  return (Math.acos(c) * 180) / Math.PI;
}

export function getActiveJointTriplets(
  protocol: LoadedProtocol,
  activeSide: ActiveSide,
): JointTriplet[] {
  const pj = protocol.meta.primary_joint;
  if (!pj) return [];
  const lp = resolveLandmarkIndex(pj.proximal);
  const lv = resolveLandmarkIndex(pj.vertex);
  const ld = resolveLandmarkIndex(pj.distal);
  if (lp < 0 || lv < 0 || ld < 0) return [];

  if (!protocol.meta.bilateral) {
    return [{ side: 'single', proximal: lp, vertex: lv, distal: ld, labelTag: '' }];
  }

  const rp = resolveLandmarkIndex(swapLandmarkSide(pj.proximal));
  const rv = resolveLandmarkIndex(swapLandmarkSide(pj.vertex));
  const rd = resolveLandmarkIndex(swapLandmarkSide(pj.distal));

  if (activeSide === 'right' && rp >= 0 && rv >= 0 && rd >= 0) {
    return [{ side: 'right', proximal: rp, vertex: rv, distal: rd, labelTag: 'R' }];
  }
  if (activeSide === 'bilateral' && rp >= 0 && rv >= 0 && rd >= 0) {
    return [
      { side: 'left', proximal: lp, vertex: lv, distal: ld, labelTag: 'L' },
      { side: 'right', proximal: rp, vertex: rv, distal: rd, labelTag: 'R' },
    ];
  }
  return [{ side: 'left', proximal: lp, vertex: lv, distal: ld, labelTag: 'L' }];
}

export function computeStageViewport(
  sourceWidth: number,
  sourceHeight: number,
  stageWidth: number,
  stageHeight: number,
  fit: 'cover' | 'contain',
): StageViewport {
  const sw = sourceWidth > 0 ? sourceWidth : 16;
  const sh = sourceHeight > 0 ? sourceHeight : 9;
  const srcAspect = sw / sh;
  const stageAspect = stageWidth / Math.max(1, stageHeight);

  if (fit === 'cover') {
    if (stageAspect > srcAspect) {
      const w = stageWidth;
      const h = stageWidth / srcAspect;
      return { x: 0, y: (stageHeight - h) * 0.5, w, h };
    }
    const h = stageHeight;
    const w = stageHeight * srcAspect;
    return { x: (stageWidth - w) * 0.5, y: 0, w, h };
  }

  if (stageAspect > srcAspect) {
    const h = stageHeight;
    const w = stageHeight * srcAspect;
    return { x: (stageWidth - w) * 0.5, y: 0, w, h };
  }
  const w = stageWidth;
  const h = stageWidth / srcAspect;
  return { x: 0, y: (stageHeight - h) * 0.5, w, h };
}


/* -------------------------------------------------------------------------- */
/* Main 60–120 FPS Render Entrypoint                                          */
/* -------------------------------------------------------------------------- */

export function renderCameraOverlay(params: RenderOverlayParams): void {
  const {
    ctx,
    width,
    height,
    dpr,
    nowMs,
    mode,
    theme,
    overlayStyle,
    sourceWidth,
    sourceHeight,
    mirrored,
    showOverlay,
    paused,
    safetyPaused,
    reducedMotion,
    protocol,
    modality,
    activeSide,
    targetRomDeg,
    output,
    smoothedOverlay,
    postureMetrics: postureMetricsProp = null,
    lowerBodyMetrics: lowerBodyMetricsProp = null,
    pacerTargetDeg = null,
    hemineglect = 'off',
    framingStage = null,
    compensationPillText,
    state,
  } = params;

  const outExt = output as VisionFrameOutputExtended | null;
  const effectivePosture = postureMetricsProp ?? outExt?.postureMetrics ?? null;
  const effectiveLowerBody = lowerBodyMetricsProp ?? outExt?.lowerBodyMetrics ?? null;

  if (width <= 0 || height <= 0) return;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const isVirtual = mode === 'virtual';
  const isStandby = mode === 'standby';

  // Clean bright or dark architectural grid ONLY when camera isn't live.
  // Cached on an offscreen surface so virtual preview blits in 1 drawImage call.
  if (isVirtual || isStandby) {
    drawStudioGridBackdropCached(ctx, width, height, dpr, theme, isVirtual ? modality : 'full_body', state);
  }

  const vp = computeStageViewport(
    isVirtual ? 16 : sourceWidth,
    isVirtual ? 9 : sourceHeight,
    width,
    height,
    isVirtual ? 'contain' : 'cover',
  );

  const activeOverlay = smoothedOverlay ?? output?.overlay ?? null;

  if (showOverlay && !isStandby && activeOverlay) {
    const poseOverlay = activeOverlay.pose;
    const handsOverlay = activeOverlay.hands;
    const telemetry = output?.poseResult?.telemetry ?? null;
    const comp = parseCompensationFlags(telemetry?.active_compensations);
    const hasPose = poseOverlay !== null && poseOverlay.imageLandmarks.length >= 29;
    const isComplete = modality === 'complete';

    if (hasPose && poseOverlay) {
      const lm = poseOverlay.imageLandmarks;
      const poseX = state.poseX ?? (state.poseX = new Float32Array(33));
      const poseY = state.poseY ?? (state.poseY = new Float32Array(33));
      const poseVis = state.poseVis ?? (state.poseVis = new Float32Array(33));
      const count = Math.min(lm.length, 33);
      for (let i = 0; i < count; i += 1) {
        const pt = lm[i];
        if (pt) {
          poseX[i] = projectX(pt.x, vp, mirrored);
          poseY[i] = projectY(pt.y, vp);
          poseVis[i] = pt.visibility;
        } else {
          poseVis[i] = -1;
        }
      }
      for (let i = count; i < 33; i += 1) {
        poseVis[i] = -1;
      }

      const triplets = getActiveJointTriplets(protocol, activeSide);
      const isGuided = overlayStyle === 'guided';
      const isFramingActive = Boolean(framingStage?.active);

      if (isGuided) {
        drawGuidedBodyRig({
          ctx,
          poseX,
          poseY,
          poseVis,
          triplets,
          comp,
          isVirtual,
          theme,
          rigOpacity: isFramingActive ? 0.52 : isComplete ? 0.88 : 1,
        });
      } else {
        drawOpticalBodyRig({
          ctx,
          poseX,
          poseY,
          poseVis,
          vp,
          overlayStyle,
          modality,
          triplets,
          comp,
          isVirtual,
          theme,
          hasDetailedHands: handsOverlay.length > 0,
          rigOpacity: isComplete ? 0.85 : 1,
        });
      }

      // Mode-specific precision alignment guides (skip cluttered protractor/laser lines in guided framing)
      if (!isGuided && (modality === 'posture' || isComplete)) {
        drawPostureAlignmentGuides(
          ctx,
          poseX,
          poseY,
          poseVis,
          comp,
          overlayStyle,
          theme,
          isVirtual,
          effectivePosture,
          isComplete,
        );
      }
      if (!isGuided && modality === 'balance') {
        drawLowerBodyAlignmentGuides(
          ctx,
          width,
          height,
          poseX,
          poseY,
          poseVis,
          comp,
          effectiveLowerBody,
          overlayStyle,
          mirrored,
        );
      }

      // Active exercise target indicator (for pose-driven protocols)
      if (
        !isFramingActive &&
        protocol.meta.primary_joint &&
        (modality === 'full_body' || modality === 'posture' || modality === 'balance' || isComplete)
      ) {
        if (isGuided) {
          drawGuidedTargetPath({
            ctx,
            width,
            height,
            poseX,
            poseY,
            poseVis,
            triplets,
            restDeg: protocol.meta.fsm.rest_max_deg,
            targetDeg: targetRomDeg,
            primaryAngleDeg: telemetry?.primary_angle_deg ?? null,
            secondaryAngleDeg: telemetry?.secondary_angle_deg ?? null,
            fsmState: telemetry?.fsm_state ?? 'idle',
            holdProgress: telemetry?.hold_progress ?? 0,
            hasCompensation: comp.any,
            repPulseAlpha: reducedMotion
              ? 0
              : clamp(1 - (nowMs - state.repPulseStartMs) / 760, 0, 1),
            pacerTargetDeg: reducedMotion ? null : pacerTargetDeg,
            theme,
          });
        } else {
          drawProtractorGoniometer({
            ctx,
            width,
            height,
            poseX,
            poseY,
            poseVis,
            triplets,
            overlayStyle,
            restDeg: protocol.meta.fsm.rest_max_deg,
            targetDeg: targetRomDeg,
            primaryAngleDeg: telemetry?.primary_angle_deg ?? null,
            secondaryAngleDeg: telemetry?.secondary_angle_deg ?? null,
            fsmState: telemetry?.fsm_state ?? 'idle',
            holdProgress: telemetry?.hold_progress ?? 0,
            hasCompensation: comp.any,
            repPulseAlpha: reducedMotion
              ? 0
              : clamp(1 - (nowMs - state.repPulseStartMs) / 680, 0, 1),
            pacerTargetDeg: reducedMotion ? null : pacerTargetDeg,
            theme,
          });
        }
      }

      // Calm near-joint form callouts in guided mode when compensations persist
      if (isGuided && !isFramingActive && telemetry && telemetry.active_compensations.length > 0) {
        drawGuidedFormCallouts({
          ctx,
          width,
          height,
          poseX,
          poseY,
          poseVis,
          triplets,
          activeCompensations: telemetry.active_compensations,
          theme,
          customLabels: compensationPillText,
          mirrored,
        });
      }
    }

    if (handsOverlay.length > 0) {
      const isFineMotor = modality === 'fine_motor';
      const prominentHands = isFineMotor || isComplete;
      const isOpposition = protocol.id === 'hand_thumb_opposition';
      const primaryHandRes = output?.hands[0]?.result ?? null;
      const expectedSeqIdx = primaryHandRes
        ? primaryHandRes.opposition_summary.correct_sequence_taps % 4
        : 0;
      const tapPulseAlpha = reducedMotion
        ? 0
        : clamp(1 - (nowMs - state.tapPulseStartMs) / 420, 0, 1);
      const handX = state.handX ?? (state.handX = new Float32Array(21));
      const handY = state.handY ?? (state.handY = new Float32Array(21));

      for (let i = 0; i < handsOverlay.length; i += 1) {
        const hand = handsOverlay[i];
        if (!hand) continue;
        if (overlayStyle === 'guided') {
          drawGuidedHandOverlay({
            ctx,
            width,
            height,
            vp,
            mirrored,
            hand,
            handX,
            handY,
            prominent: prominentHands,
            showOppositionGuide: isFineMotor && isOpposition && i === 0,
            isGripExtension: isFineMotor && protocol.id === 'hand_grip_extension' && i === 0,
            expectedSeqIdx,
            tapPulseAlpha: i === 0 ? tapPulseAlpha : 0,
            tapPulseTipIdx: state.tapPulseTipIdx,
            isVirtual,
            theme,
          });
        } else {
          drawPrecisionHandOverlay({
            ctx,
            width,
            height,
            vp,
            mirrored,
            hand,
            handX,
            handY,
            overlayStyle,
            prominent: prominentHands,
            showOppositionGuide: isFineMotor && isOpposition && i === 0,
            expectedSeqIdx,
            tapPulseAlpha: i === 0 ? tapPulseAlpha : 0,
            tapPulseTipIdx: state.tapPulseTipIdx,
            isVirtual,
            theme,
          });
        }
      }
    }

  }

  // Pre-start "Find Your Frame" translucent human silhouette & auto-start countdown
  if (!isStandby && framingStage?.active) {
    drawFramingSilhouetteOverlay({
      ctx,
      width,
      height,
      framing: framingStage,
      theme,
    });
  }

  // Subtle corner frame alignment brackets (only subtle accent, never cluttered)
  if (!isStandby) {
    const readiness = output?.readiness ?? null;
    const allReady =
      readiness !== null
        ? readiness.framing_ok && readiness.distance_ok && readiness.plane_ok && readiness.lighting_ok
        : modality === 'fine_motor'
          ? (activeOverlay?.hands.length ?? 0) > 0
          : (activeOverlay?.pose !== null);
    const cornerColor = safetyPaused
      ? ROSE
      : paused
        ? AMBER
        : allReady
          ? TEAL
          : isVirtual && theme === 'light'
            ? 'rgba(100, 116, 139, 0.32)'
            : 'rgba(255, 255, 255, 0.38)';
    drawMinimalCornerMarks(ctx, width, height, cornerColor);
  }

  // Optional hemineglect spatial anchor stripe inside canvas (preserves cue in Fullscreen / 10-Foot HUD)
  if (!isStandby && hemineglect !== 'off') {
    const railW = 6;
    const x = hemineglect === 'left' ? 0 : width - railW;
    ctx.save();
    ctx.fillStyle =
      theme === 'photophobia'
        ? '#d9933b'
        : theme === 'high_contrast'
          ? '#ffe600'
          : AMBER;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(x, 0, railW, height);
    ctx.restore();
  }

  ctx.restore();
}

/* -------------------------------------------------------------------------- */
/* Clean Daylight / Dark Architectural Backdrop (Cached Offscreen Surface)    */
/* -------------------------------------------------------------------------- */

function drawStudioGridBackdropToContext(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  w: number,
  h: number,
  theme: StudioTheme,
  _modality: VisionModality,
): void {
  const isLight = theme === 'light';
  const isPhoto = theme === 'photophobia';
  const isHc = theme === 'high_contrast';
  const grad = ctx.createRadialGradient(
    w * 0.5,
    h * 0.42,
    Math.min(w, h) * 0.08,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.78,
  );
  if (isLight) {
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.65, '#f2f5f4');
    grad.addColorStop(1, '#e6ecea');
  } else if (isPhoto) {
    grad.addColorStop(0, '#241c13');
    grad.addColorStop(0.6, '#1a140d');
    grad.addColorStop(1, '#120e09');
  } else if (isHc) {
    grad.addColorStop(0, '#0a0a0a');
    grad.addColorStop(1, '#000000');
  } else {
    grad.addColorStop(0, '#131d24');
    grad.addColorStop(0.6, '#0d141a');
    grad.addColorStop(1, '#090e13');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const step = 40;
  ctx.save();
  ctx.beginPath();
  ctx.strokeStyle = isLight
    ? 'rgba(66, 82, 99, 0.14)'
    : isPhoto
      ? 'rgba(217, 147, 59, 0.11)'
      : isHc
        ? 'rgba(255, 255, 255, 0.14)'
        : 'rgba(148, 163, 184, 0.07)';
  ctx.lineWidth = 1;
  for (let x = (w * 0.5) % step; x < w; x += step) {
    const px = Math.round(x) + 0.5;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
  }
  for (let y = (h * 0.5) % step; y < h; y += step) {
    const py = Math.round(y) + 0.5;
    ctx.moveTo(0, py);
    ctx.lineTo(w, py);
  }
  ctx.stroke();

  // Center plumb hairline
  const cx = Math.round(w * 0.5) + 0.5;
  const horizonY = Math.round(h * 0.54) + 0.5;
  ctx.strokeStyle = isLight ? 'rgba(13, 148, 136, 0.18)' : 'rgba(45, 212, 191, 0.16)';
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.moveTo(cx, 24);
  ctx.lineTo(cx, h - 24);
  ctx.moveTo(24, horizonY);
  ctx.lineTo(w - 24, horizonY);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawStudioGridBackdropCached(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dpr: number,
  theme: StudioTheme,
  modality: VisionModality,
  state: OverlayRendererState,
): void {
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  const key = `${pw}x${ph}:${theme}:${modality}`;

  if (state.backdropKey !== key || !state.backdropCanvas) {
    let surface = state.backdropCanvas;
    if (!surface) {
      if (typeof OffscreenCanvas !== 'undefined') {
        surface = new OffscreenCanvas(pw, ph);
      } else if (typeof document !== 'undefined') {
        const el = document.createElement('canvas');
        el.width = pw;
        el.height = ph;
        surface = el;
      }
    }
    if (surface) {
      if (surface.width !== pw) surface.width = pw;
      if (surface.height !== ph) surface.height = ph;
      const bctx = surface.getContext('2d') as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
      if (bctx) {
        bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawStudioGridBackdropToContext(bctx, w, h, theme, modality);
        state.backdropCanvas = surface;
        state.backdropKey = key;
      }
    }
  }

  if (state.backdropCanvas && state.backdropKey === key) {
    ctx.drawImage(state.backdropCanvas as CanvasImageSource, 0, 0, w, h);
    return;
  }

  drawStudioGridBackdropToContext(ctx, w, h, theme, modality);
}

function drawMinimalCornerMarks(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  color: string,
): void {
  const inset = 12;
  const len = 14;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.75;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(inset, inset + len);
  ctx.lineTo(inset, inset);
  ctx.lineTo(inset + len, inset);
  ctx.moveTo(w - inset - len, inset);
  ctx.lineTo(w - inset, inset);
  ctx.lineTo(w - inset, inset + len);
  ctx.moveTo(inset, h - inset - len);
  ctx.lineTo(inset, h - inset);
  ctx.lineTo(inset + len, h - inset);
  ctx.moveTo(w - inset - len, h - inset);
  ctx.lineTo(w - inset, h - inset);
  ctx.lineTo(w - inset, h - inset - len);
  ctx.stroke();
  ctx.restore();
}

/* -------------------------------------------------------------------------- */
/* Pro Optical Motion-Capture Body Rig (Zero-Blur Batched Contrast Paths)     */
/* -------------------------------------------------------------------------- */

/**
 * Strokes the active path with a zero-blur dark contrast casing followed by
 * the crisp foreground color — avoiding Skia Gaussian blur render-target stalls
 * that starve MediaPipe WebGL2 on integrated GPUs.
 */
/**
 * Draws a single circle per `beginPath()` so Skia's Ganesh/Graphite GPU backend
 * hits its analytic distance-field `GrOvalOpFactory` fast path instead of
 * falling back to non-convex compound-path stencil tessellation.
 */
function fillCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TWO_PI);
  ctx.fill();
}

function strokeWithContrastCasing(
  ctx: CanvasRenderingContext2D,
  color: string,
  lineWidth: number,
  useContrast: boolean,
): void {
  if (useContrast) {
    ctx.strokeStyle = CONTRAST_CASING;
    ctx.lineWidth = lineWidth + 2.4;
    ctx.stroke();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function drawPrecisionLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  lineWidth: number,
  alpha: number,
  useContrast: boolean,
  dashed = false,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (dashed) ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  strokeWithContrastCasing(ctx, color, lineWidth, useContrast && !dashed);
  ctx.restore();
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const cr = Math.min(r, w * 0.5, h * 0.5);
  ctx.moveTo(x + cr, y);
  ctx.arcTo(x + w, y, x + w, y + h, cr);
  ctx.arcTo(x + w, y + h, x, y + h, cr);
  ctx.arcTo(x, y + h, x, y, cr);
  ctx.arcTo(x, y, x + w, y, cr);
  ctx.closePath();
}

function drawFloatingTag(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  accentColor: string,
  compact = false,
): void {
  ctx.save();
  ctx.font = compact ? `600 10.5px ${FONT_MONO}` : `700 12px ${FONT_MONO}`;
  const m = ctx.measureText(text);
  const padX = compact ? 6 : 8;
  const h = compact ? 18 : 22;
  const w = Math.ceil(m.width) + padX * 2;
  const rx = x - w * 0.5;
  const ry = y - h * 0.5;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  drawRoundRect(ctx, rx, ry, w, h, 6);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = PURE_WHITE;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 0.5);
  ctx.restore();
}

function isCoreBoneActive(a: number, b: number, triplets: readonly JointTriplet[]): boolean {
  for (let i = 0; i < triplets.length; i += 1) {
    const t = triplets[i];
    if (!t) continue;
    if (pairMatches(a, b, t.proximal, t.vertex) || pairMatches(a, b, t.vertex, t.distal)) {
      return true;
    }
    if (t.vertex === 11 && t.distal === 13 && pairMatches(a, b, 13, 15)) return true;
    if (t.vertex === 12 && t.distal === 14 && pairMatches(a, b, 14, 16)) return true;
    if (t.vertex === 23 && t.distal === 25 && pairMatches(a, b, 25, 27)) return true;
    if (t.vertex === 24 && t.distal === 26 && pairMatches(a, b, 26, 28)) return true;
  }
  return false;
}

function drawOpticalBodyRig(params: {
  ctx: CanvasRenderingContext2D;
  poseX: Float32Array;
  poseY: Float32Array;
  poseVis: Float32Array;
  vp: StageViewport;
  overlayStyle: OverlayStyle;
  modality: VisionModality;
  triplets: readonly JointTriplet[];
  comp: CompensationFlags;
  isVirtual: boolean;
  theme: StudioTheme;
  hasDetailedHands: boolean;
  rigOpacity?: number;
}): void {
  const {
    ctx,
    poseX,
    poseY,
    poseVis,
    vp,
    overlayStyle,
    modality,
    triplets,
    comp,
    isVirtual,
    theme,
    hasDetailedHands,
    rigOpacity = 1,
  } = params;

  const isLightVirtual = isVirtual && theme === 'light';
  const useContrast = !isLightVirtual;
  const isMinimal = overlayStyle === 'minimal';
  const isClinical = overlayStyle === 'clinical';
  const isPrecision = overlayStyle === 'precision';

  const neutralBone = isLightVirtual ? 'rgba(51, 65, 85, 0.68)' : 'rgba(255, 255, 255, 0.88)';
  const subtleBone = isLightVirtual ? 'rgba(100, 116, 139, 0.45)' : 'rgba(226, 232, 240, 0.62)';
  const neutralNodeCore = isLightVirtual ? '#334155' : '#0ea5e9';

  // Integer bitmasks replace Set<string> / Set<number> allocations every frame.
  let activeNodeMask = 0;
  let primaryVertexMask = 0;
  for (let i = 0; i < triplets.length; i += 1) {
    const t = triplets[i];
    if (!t) continue;
    if (t.proximal >= 0 && t.proximal <= 30) activeNodeMask |= 1 << t.proximal;
    if (t.vertex >= 0 && t.vertex <= 30) {
      activeNodeMask |= 1 << t.vertex;
      primaryVertexMask |= 1 << t.vertex;
    }
    if (t.distal >= 0 && t.distal <= 30) activeNodeMask |= 1 << t.distal;
  }

  let compNodeMask = 0;
  if (comp.hike) compNodeMask |= (1 << 11) | (1 << 12);
  if (comp.lean) compNodeMask |= (1 << 11) | (1 << 12) | (1 << 23) | (1 << 24);
  if (comp.knee) compNodeMask |= (1 << 25) | (1 << 26);
  if (comp.cervical) compNodeMask |= (1 << 0) | (1 << 7) | (1 << 8);

  const isBoneComp = (a: number, b: number): boolean => {
    if (comp.hike && pairMatches(a, b, 11, 12)) return true;
    if (
      comp.lean &&
      (pairMatches(a, b, 11, 23) || pairMatches(a, b, 12, 24) || pairMatches(a, b, 23, 24))
    ) {
      return true;
    }
    if (
      comp.knee &&
      (pairMatches(a, b, 23, 25) ||
        pairMatches(a, b, 25, 27) ||
        pairMatches(a, b, 24, 26) ||
        pairMatches(a, b, 26, 28))
    ) {
      return true;
    }
    return false;
  };

  // 1. Subtle anatomical torso balance mesh + thoracic spine centerline (non-minimal)
  const visLs = poseVis[11]!;
  const visRs = poseVis[12]!;
  const visLh = poseVis[23]!;
  const visRh = poseVis[24]!;
  if (!isMinimal && visLs >= 0 && visRs >= 0 && visLh >= 0 && visRh >= 0) {
    const minTorsoVis = Math.min(visLs, visRs, visLh, visRh);
    const alpha = visibilityAlpha(minTorsoVis);
    const lsx = poseX[11]!;
    const lsy = poseY[11]!;
    const rsx = poseX[12]!;
    const rsy = poseY[12]!;
    const lhx = poseX[23]!;
    const lhy = poseY[23]!;
    const rhx = poseX[24]!;
    const rhy = poseY[24]!;

    if (isClinical) {
      ctx.save();
      ctx.globalAlpha = alpha * (isLightVirtual ? 0.1 : 0.09);
      ctx.fillStyle = comp.lean ? AMBER : CYAN;
      ctx.beginPath();
      ctx.moveTo(lsx, lsy);
      ctx.lineTo(rsx, rsy);
      ctx.lineTo(rhx, rhy);
      ctx.lineTo(lhx, lhy);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const midShX = (lsx + rsx) * 0.5;
    const midShY = (lsy + rsy) * 0.5;
    const midHipX = (lhx + rhx) * 0.5;
    const midHipY = (lhy + rhy) * 0.5;
    drawPrecisionLine(
      ctx,
      midHipX,
      midHipY,
      midShX,
      midShY,
      comp.lean ? AMBER : subtleBone,
      1.35,
      alpha * 0.8,
      false,
      true,
    );

    // Subtle neck-to-head axis
    const visNose = poseVis[0]!;
    if (visNose > 0.25) {
      const nx = poseX[0]!;
      const ny = poseY[0]!;
      drawPrecisionLine(
        ctx,
        midShX,
        midShY,
        nx,
        ny,
        comp.cervical ? AMBER : subtleBone,
        1.5,
        visibilityAlpha(visNose) * 0.72,
        useContrast,
      );
      if (poseVis[7]! > 0.3 && poseVis[8]! > 0.3) {
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.lineCap = 'round';
        ctx.strokeStyle = subtleBone;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(poseX[7]!, poseY[7]!);
        ctx.lineTo(nx, ny);
        ctx.lineTo(poseX[8]!, poseY[8]!);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // 2. Batched core skeleton precision lines (at most 3 GPU paths: neutral, active, comp)
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawBoneBucket = (
    bucket: 0 | 1 | 2,
    color: string,
    lineWidth: number,
  ): void => {
    let any = false;
    let minVisSum = 0;
    let count = 0;
    ctx.beginPath();
    for (let i = 0; i < CORE_BODY_CONNECTIONS.length; i += 1) {
      const pair = CORE_BODY_CONNECTIONS[i]!;
      const aIdx = pair[0];
      const bIdx = pair[1];
      const va = poseVis[aIdx]!;
      const vb = poseVis[bIdx]!;
      const minVis = va < vb ? va : vb;
      if (minVis < 0.14) continue;

      const isComp = isBoneComp(aIdx, bIdx);
      const isActive = !isComp && isCoreBoneActive(aIdx, bIdx, triplets);
      const bType: 0 | 1 | 2 = isComp ? 2 : isActive ? 1 : 0;
      if (bType !== bucket) continue;
      if (isMinimal && bType === 0) continue;

      ctx.moveTo(poseX[aIdx]!, poseY[aIdx]!);
      ctx.lineTo(poseX[bIdx]!, poseY[bIdx]!);
      any = true;
      minVisSum += minVis;
      count += 1;
    }
    if (!any) return;
    ctx.globalAlpha = visibilityAlpha(minVisSum / count) * rigOpacity;
    strokeWithContrastCasing(ctx, color, lineWidth, useContrast);
  };

  if (!isMinimal) {
    drawBoneBucket(0, neutralBone, 2.1);
  }
  drawBoneBucket(1, comp.any ? CYAN : EMERALD, isMinimal ? 1.9 : 2.9);
  drawBoneBucket(2, AMBER, isMinimal ? 1.9 : 2.9);

  // 3. Batched distal hand & foot triangles (single GPU path)
  if (!isMinimal) {
    const maxDistalPx = Math.max(48, Math.min(vp.w, vp.h) * 0.14);
    const maxDistalSq = maxDistalPx * maxDistalPx;
    let anyDistal = false;
    ctx.beginPath();

    if (!hasDetailedHands) {
      for (let i = 0; i < POSE_HAND_CONNECTIONS.length; i += 1) {
        const pair = POSE_HAND_CONNECTIONS[i]!;
        const aIdx = pair[0];
        const bIdx = pair[1];
        if (poseVis[aIdx]! < 0.4 || poseVis[bIdx]! < 0.4) continue;
        const ax = poseX[aIdx]!;
        const ay = poseY[aIdx]!;
        const bx = poseX[bIdx]!;
        const by = poseY[bIdx]!;
        const dx = bx - ax;
        const dy = by - ay;
        if (dx * dx + dy * dy > maxDistalSq) continue;
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        anyDistal = true;
      }
    }

    for (let i = 0; i < POSE_FOOT_CONNECTIONS.length; i += 1) {
      const pair = POSE_FOOT_CONNECTIONS[i]!;
      const aIdx = pair[0];
      const bIdx = pair[1];
      if (poseVis[aIdx]! < 0.4 || poseVis[bIdx]! < 0.4) continue;
      const ax = poseX[aIdx]!;
      const ay = poseY[aIdx]!;
      const bx = poseX[bIdx]!;
      const by = poseY[bIdx]!;
      const dx = bx - ax;
      const dy = by - ay;
      if (dx * dx + dy * dy > maxDistalSq) continue;
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      anyDistal = true;
    }

    if (anyDistal) {
      ctx.globalAlpha = 0.72 * rigOpacity;
      strokeWithContrastCasing(ctx, subtleBone, 1.4, useContrast);
    }
  }
  ctx.restore();

  // 4. Precision optical joint capsules (double-circle zero-blur, confidence-weighted alpha)
  const jointIndices = MAIN_JOINT_INDICES_FULL;
  ctx.save();
  ctx.globalAlpha = 0.96 * rigOpacity;

  if (isMinimal) {
    if (useContrast) {
      ctx.fillStyle = NODE_HALO_DARK;
      for (let i = 0; i < jointIndices.length; i += 1) {
        const idx = jointIndices[i]!;
        if (poseVis[idx]! < 0.2) continue;
        const bit = 1 << idx;
        const active = (activeNodeMask & bit) !== 0;
        const isComp = (compNodeMask & bit) !== 0;
        if (!active && !isComp && idx !== 11 && idx !== 12 && idx !== 23 && idx !== 24) continue;
        const r = ((primaryVertexMask & bit) !== 0 ? 4.5 : active ? 3.5 : 2.5) + 1.25;
        fillCircle(ctx, poseX[idx]!, poseY[idx]!, r);
      }
    }

    const fillMinimalBucket = (bucket: 0 | 1 | 2, color: string): void => {
      ctx.fillStyle = color;
      for (let i = 0; i < jointIndices.length; i += 1) {
        const idx = jointIndices[i]!;
        if (poseVis[idx]! < 0.2) continue;
        const bit = 1 << idx;
        const active = (activeNodeMask & bit) !== 0;
        const isComp = (compNodeMask & bit) !== 0;
        if (!active && !isComp && idx !== 11 && idx !== 12 && idx !== 23 && idx !== 24) continue;
        const bType: 0 | 1 | 2 = isComp ? 2 : active ? 1 : 0;
        if (bType !== bucket) continue;
        const r = (primaryVertexMask & bit) !== 0 ? 4.5 : active ? 3.5 : 2.5;
        fillCircle(ctx, poseX[idx]!, poseY[idx]!, r);
      }
    };

    fillMinimalBucket(0, neutralNodeCore);
    fillMinimalBucket(1, CYAN);
    if (compNodeMask !== 0) fillMinimalBucket(2, AMBER);
  } else {
    // 4a. Outer translucent optical rings (cyan active + amber comp)
    ctx.fillStyle = 'rgba(6, 182, 212, 0.20)';
    for (let i = 0; i < jointIndices.length; i += 1) {
      const idx = jointIndices[i]!;
      if (poseVis[idx]! < 0.2) continue;
      const bit = 1 << idx;
      if ((compNodeMask & bit) !== 0 || (activeNodeMask & bit) === 0) continue;
      fillCircle(ctx, poseX[idx]!, poseY[idx]!, (primaryVertexMask & bit) !== 0 ? 10.5 : 7.5);
    }

    if (compNodeMask !== 0) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
      for (let i = 0; i < jointIndices.length; i += 1) {
        const idx = jointIndices[i]!;
        if (poseVis[idx]! < 0.2) continue;
        const bit = 1 << idx;
        if ((compNodeMask & bit) === 0) continue;
        fillCircle(ctx, poseX[idx]!, poseY[idx]!, (primaryVertexMask & bit) !== 0 ? 10.5 : 7.5);
      }
    }

    // 4b. Dark contrast under-halo (zero-blur replacement for shadowBlur)
    if (useContrast) {
      ctx.fillStyle = NODE_HALO_DARK;
      for (let i = 0; i < jointIndices.length; i += 1) {
        const idx = jointIndices[i]!;
        if (poseVis[idx]! < 0.2) continue;
        const bit = 1 << idx;
        const r =
          ((primaryVertexMask & bit) !== 0 ? 5.2 : (activeNodeMask & bit) !== 0 ? 4.2 : 3.4) +
          1.35;
        fillCircle(ctx, poseX[idx]!, poseY[idx]!, r);
      }
    }

    // 4c. Crisp white precision collars
    ctx.fillStyle = PURE_WHITE;
    for (let i = 0; i < jointIndices.length; i += 1) {
      const idx = jointIndices[i]!;
      if (poseVis[idx]! < 0.2) continue;
      const bit = 1 << idx;
      const r =
        (primaryVertexMask & bit) !== 0 ? 5.2 : (activeNodeMask & bit) !== 0 ? 4.2 : 3.4;
      fillCircle(ctx, poseX[idx]!, poseY[idx]!, r);
    }

    // 4d. Colored cores (neutral / active / comp)
    const fillCoreBucket = (bucket: 0 | 1 | 2, color: string): void => {
      ctx.fillStyle = color;
      for (let i = 0; i < jointIndices.length; i += 1) {
        const idx = jointIndices[i]!;
        if (poseVis[idx]! < 0.2) continue;
        const bit = 1 << idx;
        const isComp = (compNodeMask & bit) !== 0;
        const active = (activeNodeMask & bit) !== 0;
        const bType: 0 | 1 | 2 = isComp ? 2 : active ? 1 : 0;
        if (bType !== bucket) continue;
        const r = (primaryVertexMask & bit) !== 0 ? 2.8 : active ? 2.2 : 1.7;
        fillCircle(ctx, poseX[idx]!, poseY[idx]!, r);
      }
    };

    fillCoreBucket(0, neutralNodeCore);
    fillCoreBucket(1, comp.any ? CYAN : EMERALD);
    if (compNodeMask !== 0) fillCoreBucket(2, AMBER);
  }
  ctx.restore();

  // 5. Bilateral secondary joint mini-readout (elbows & knees in clinical & precision modes)
  if (
    (isClinical || (isPrecision && modality === 'full_body')) &&
    (modality === 'full_body' || modality === 'complete' || modality === 'balance')
  ) {
    const minCheckVis = isClinical ? 0.55 : 0.72;
    for (let i = 0; i < CLINICAL_JOINT_CHECKS.length; i += 1) {
      const jc = CLINICAL_JOINT_CHECKS[i]!;
      if ((primaryVertexMask & (1 << jc.v)) !== 0) continue;
      if (poseVis[jc.a]! < minCheckVis || poseVis[jc.v]! < minCheckVis || poseVis[jc.b]! < minCheckVis) {
        continue;
      }
      const deg = angleDeg2DCoords(
        poseX[jc.a]!,
        poseY[jc.a]!,
        poseX[jc.v]!,
        poseY[jc.v]!,
        poseX[jc.b]!,
        poseY[jc.b]!,
      );
      if (deg === null) continue;
      drawFloatingTag(
        ctx,
        poseX[jc.v]! + jc.ox,
        poseY[jc.v]! + jc.oy,
        `${Math.round(deg)}°`,
        'rgba(148,163,184,0.45)',
        true,
      );
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Posture Mode Guides: Shoulder Level Horizon + Plumb Line + Cervical Angle  */
/* -------------------------------------------------------------------------- */

function drawPostureAlignmentGuides(
  ctx: CanvasRenderingContext2D,
  poseX: Float32Array,
  poseY: Float32Array,
  poseVis: Float32Array,
  comp: CompensationFlags,
  overlayStyle: OverlayStyle,
  theme: StudioTheme,
  isVirtual: boolean,
  postureMetrics: PostureMetricsLike | null,
  compactMode = false,
): void {
  if (poseVis[11]! < 0.35 || poseVis[12]! < 0.35) return;

  const lsx = poseX[11]!;
  const lsy = poseY[11]!;
  const rsx = poseX[12]!;
  const rsy = poseY[12]!;
  const midShX = (lsx + rsx) * 0.5;
  const midShY = (lsy + rsy) * 0.5;
  const span = Math.hypot(lsx - rsx, lsy - rsy);
  if (span < 20) return;

  // Compute signed shoulder horizon tilt in degrees (prefer clinical postureMetrics if present)
  const leftFirst = lsx < rsx;
  const lmX = leftFirst ? lsx : rsx;
  const lmY = leftFirst ? lsy : rsy;
  const rmX = leftFirst ? rsx : lsx;
  const rmY = leftFirst ? rsy : lsy;
  const rawTiltDeg = (Math.atan2(rmY - lmY, Math.max(1, rmX - lmX)) * 180) / Math.PI;
  const tiltDeg = postureMetrics?.shoulderTiltDeg ?? rawTiltDeg;
  const tilted = Math.abs(tiltDeg) > 4.5 || comp.hike;
  const guideColor = tilted ? AMBER : EMERALD;

  // Horizontal level reference extending past both shoulders with end ticks
  const ext = Math.max(28, span * 0.28);
  const tickH = 7;
  ctx.save();
  ctx.strokeStyle = isVirtual && theme === 'light' ? 'rgba(15, 23, 42, 0.28)' : 'rgba(255, 255, 255, 0.46)';
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(lmX - ext, midShY);
  ctx.lineTo(rmX + ext, midShY);
  ctx.stroke();
  ctx.setLineDash([]);
  // Reference end ticks
  ctx.beginPath();
  ctx.moveTo(lmX - ext, midShY - tickH);
  ctx.lineTo(lmX - ext, midShY + tickH);
  ctx.moveTo(rmX + ext, midShY - tickH);
  ctx.lineTo(rmX + ext, midShY + tickH);
  ctx.stroke();
  ctx.restore();

  // Live shoulder tilt bar
  drawPrecisionLine(ctx, lmX, lmY, rmX, rmY, guideColor, 2.6, 0.96, true);

  if (overlayStyle !== 'minimal') {
    const sign = tiltDeg >= 0 ? '+' : '';
    drawFloatingTag(
      ctx,
      midShX,
      midShY + (compactMode ? 22 : -18),
      `${sign}${tiltDeg.toFixed(1)}°`,
      guideColor,
      true,
    );
  }

  // Vertical plumb line from shoulder midpoint through nose/ear with lateral drift indicator
  const hasNose = poseVis[0]! > 0.35;
  const noseX = hasNose ? poseX[0]! : midShX;
  const noseY = hasNose ? poseY[0]! : midShY - span * 0.55;
  const plumbTopY = noseY - 34;
  const plumbBotY =
    poseVis[23]! > 0.35 && poseVis[24]! > 0.35
      ? (poseY[23]! + poseY[24]!) * 0.5 + 18
      : midShY + 34;

  drawPrecisionLine(
    ctx,
    midShX,
    plumbBotY,
    midShX,
    plumbTopY,
    comp.lean ? AMBER : 'rgba(20, 184, 166, 0.5)',
    1.25,
    0.78,
    false,
    true,
  );

  // Lateral head drift vector from plumb line to nose
  const driftPx = noseX - midShX;
  if (Math.abs(driftPx) > 8 && hasNose) {
    drawPrecisionLine(
      ctx,
      midShX,
      noseY,
      noseX,
      noseY,
      Math.abs(driftPx) > span * 0.16 ? AMBER : CYAN,
      1.8,
      0.9,
      true,
    );
  }

  // Head Alignment Halo & Forward-Head Gauge above the brow + Posture Score badge
  if (!compactMode && overlayStyle !== 'minimal' && (hasNose || postureMetrics)) {
    const status = postureMetrics?.status ?? (comp.any || tilted ? 'mild_drift' : 'aligned');
    const score =
      postureMetrics?.postureScore0To100 !== undefined
        ? Math.round(postureMetrics.postureScore0To100)
        : clamp(Math.round(100 - Math.abs(tiltDeg) * 3.8 - Math.abs(driftPx / span) * 45), 0, 100);
    const statusColor =
      status === 'correct_now' ? ROSE : status === 'mild_drift' ? AMBER : EMERALD;
    const statusText =
      status === 'correct_now' ? 'Correct' : status === 'mild_drift' ? 'Drift' : 'Aligned';

    const browY = noseY - clamp(span * 0.34, 42, 76);
    const haloY = Math.max(26, browY);

    // Compact head alignment halo arc
    const haloR = clamp(span * 0.14, 16, 26);
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(noseX, haloY + haloR * 0.7, haloR, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();

    // Forward-head / pitch indicator tick along the arc
    const fhd = postureMetrics?.forwardHeadDelta ?? 0;
    const yawDeg = postureMetrics?.headYawDeg ?? 0;
    const frac = clamp(0.5 + yawDeg / 50 + fhd * 0.4, 0, 1);
    const dotA = Math.PI * 1.15 + frac * (Math.PI * 0.7);
    ctx.fillStyle = statusColor;
    fillCircle(ctx, noseX + Math.cos(dotA) * haloR, haloY + haloR * 0.7 + Math.sin(dotA) * haloR, 3.8);
    ctx.restore();

    // Live Posture Score badge
    drawFloatingTag(
      ctx,
      noseX,
      Math.max(20, haloY - 12),
      `${score}% · ${statusText}`,
      statusColor,
      true,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Lower Body Mode Guides: Hip -> Knee -> Ankle Laser + Valgus + STS Bar      */
/* -------------------------------------------------------------------------- */

function drawLowerBodyAlignmentGuides(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  poseX: Float32Array,
  poseY: Float32Array,
  poseVis: Float32Array,
  comp: CompensationFlags,
  lowerBodyMetrics: LowerBodyMetricsLike | null,
  overlayStyle: OverlayStyle,
  mirrored: boolean,
): void {
  const isMinimal = overlayStyle === 'minimal';

  // Hip-level horizon bar when both hips are visible
  if (poseVis[23]! > 0.35 && poseVis[24]! > 0.35) {
    const lhx = poseX[23]!;
    const lhy = poseY[23]!;
    const rhx = poseX[24]!;
    const rhy = poseY[24]!;
    const midHipY = (lhy + rhy) * 0.5;
    const hipLevelDeg =
      lowerBodyMetrics?.hipLevelDeg ??
      (Math.atan2(rhy - lhy, Math.max(1, Math.abs(rhx - lhx))) * 180) / Math.PI;
    const hipWarn = Math.abs(hipLevelDeg) > 5.5;
    const hipColor = hipWarn ? AMBER : EMERALD;
    drawPrecisionLine(
      ctx,
      Math.min(lhx, rhx) - 18,
      midHipY,
      Math.max(lhx, rhx) + 18,
      midHipY,
      'rgba(255, 255, 255, 0.35)',
      1.1,
      0.7,
      false,
      true,
    );
    drawPrecisionLine(ctx, lhx, lhy, rhx, rhy, hipColor, 2.2, 0.9, true);
    if (!isMinimal) {
      drawFloatingTag(
        ctx,
        (lhx + rhx) * 0.5,
        midHipY - 16,
        `Hip ${hipLevelDeg >= 0 ? '+' : ''}${hipLevelDeg.toFixed(1)}°`,
        hipColor,
        true,
      );
    }
  }

  for (let i = 0; i < LOWER_BODY_LEGS.length; i += 1) {
    const leg = LOWER_BODY_LEGS[i]!;
    const hIdx = leg[0];
    const kIdx = leg[1];
    const aIdx = leg[2];
    const isLeft = i === 0;
    const sideLabel = isLeft ? 'L' : 'R';
    if (poseVis[hIdx]! < 0.35 || poseVis[kIdx]! < 0.35 || poseVis[aIdx]! < 0.35) continue;

    const hx = poseX[hIdx]!;
    const hy = poseY[hIdx]!;
    const kx = poseX[kIdx]!;
    const ky = poseY[kIdx]!;
    const ax = poseX[aIdx]!;
    const ay = poseY[aIdx]!;

    const valgusDegRaw = isLeft
      ? lowerBodyMetrics?.leftValgusDeg
      : lowerBodyMetrics?.rightValgusDeg;
    const legValgusWarn = comp.knee || (valgusDegRaw !== undefined && Math.abs(valgusDegRaw) > 8);

    // Ideal plumb line from hip directly to ankle
    drawPrecisionLine(
      ctx,
      hx,
      hy,
      ax,
      ay,
      legValgusWarn ? AMBER : 'rgba(20, 184, 166, 0.72)',
      1.5,
      0.85,
      false,
      true,
    );

    // Knee deviation vector from plumb line + live valgus/varus pill
    const t = clamp((ky - hy) / Math.max(1, ay - hy), 0, 1);
    const idealKx = lerp(hx, ax, t);
    const devPx = kx - idealKx;
    if (Math.abs(devPx) > 4 || legValgusWarn) {
      drawPrecisionLine(ctx, idealKx, ky, kx, ky, legValgusWarn ? AMBER : CYAN, 2.1, 0.92, true);
    }

    if (!isMinimal) {
      const approxValgus = valgusDegRaw ?? (devPx / Math.max(24, Math.hypot(ax - hx, ay - hy))) * 57.3;
      const pillOffsetX = (isLeft ? -36 : 36) * (mirrored ? -1 : 1);
      drawFloatingTag(
        ctx,
        clamp(kx + pillOffsetX, 34, width - 34),
        clamp(ky + 16, 24, height - 24),
        `${sideLabel} ${Math.abs(approxValgus).toFixed(1)}°`,
        legValgusWarn ? AMBER : CYAN,
        true,
      );

      // Bilateral knee-flexion mini-arc + angle badge
      const kneeFlexDeg =
        (isLeft ? lowerBodyMetrics?.leftKneeFlexDeg : lowerBodyMetrics?.rightKneeFlexDeg) ??
        angleDeg2DCoords(hx, hy, kx, ky, ax, ay);
      if (kneeFlexDeg !== null) {
        const aHip = Math.atan2(hy - ky, hx - kx);
        const aAnkle = Math.atan2(ay - ky, ax - kx);
        let dA = aAnkle - aHip;
        while (dA > Math.PI) dA -= TWO_PI;
        while (dA < -Math.PI) dA += TWO_PI;
        ctx.save();
        ctx.strokeStyle = legValgusWarn ? AMBER : EMERALD;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(kx, ky, 22, aHip, aHip + dA, dA < 0);
        ctx.stroke();
        ctx.restore();
        drawFloatingTag(
          ctx,
          clamp(kx + pillOffsetX, 34, width - 34),
          clamp(ky - 12, 24, height - 24),
          `${Math.round(kneeFlexDeg)}°`,
          EMERALD,
          true,
        );
      }
    }
  }

  // Sit-to-Stand vertical elevation progress bar on the right edge when lower body is visible
  const showStsBar =
    !isMinimal &&
    (lowerBodyMetrics?.lowerBodyVisible || (poseVis[23]! > 0.4 && poseVis[25]! > 0.4));
  if (showStsBar && lowerBodyMetrics) {
    const barW = 8;
    const barH = Math.min(180, height * 0.36);
    const bx = width - 26;
    const by = (height - barH) * 0.5;
    const elevFrac = clamp(lowerBodyMetrics.hipHeightNorm ?? 0.5, 0, 1);
    const phase = lowerBodyMetrics.phase ?? 'seated';
    const phaseColor =
      phase === 'standing' ? EMERALD : phase === 'rising' || phase === 'lowering' ? CYAN : 'rgba(148, 163, 184, 0.8)';

    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    drawRoundRect(ctx, bx, by, barW, barH, 999);
    ctx.fill();
    ctx.stroke();

    const fillH = Math.max(8, barH * elevFrac);
    ctx.fillStyle = phaseColor;
    ctx.beginPath();
    drawRoundRect(ctx, bx, by + barH - fillH, barW, fillH, 999);
    ctx.fill();
    ctx.restore();

    drawFloatingTag(
      ctx,
      clamp(bx - 26, 40, width - 40),
      by + barH * (1 - elevFrac),
      phase.toUpperCase(),
      phaseColor,
      true,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Guided Overlay Mode (Active-Limb Ribbon, Target Orb, Hold Ring & Framing)  */
/* -------------------------------------------------------------------------- */

interface GuidedPalette {
  core: string;
  target: string;
  hold: string;
  glowRgb: string;
  targetRgb: string;
  warn: string;
  warnRgb: string;
  silhouette: string;
  track: string;
  pillBg: string;
  pillInk: string;
  casing: string;
}

function getGuidedPalette(theme: StudioTheme, isLightVirtual: boolean): GuidedPalette {
  if (theme === 'photophobia') {
    return {
      core: '#f0b86e',
      target: '#e09f4c',
      hold: '#f5c989',
      glowRgb: '224, 159, 76',
      targetRgb: '240, 184, 110',
      warn: '#d9933b',
      warnRgb: '217, 147, 59',
      silhouette: isLightVirtual ? 'rgba(92, 68, 42, 0.24)' : 'rgba(237, 224, 202, 0.16)',
      track: 'rgba(237, 224, 202, 0.20)',
      pillBg: 'rgba(28, 20, 13, 0.90)',
      pillInk: '#f5e8d2',
      casing: 'rgba(22, 17, 12, 0.56)',
    };
  }
  if (theme === 'high_contrast') {
    return {
      core: '#00f0d8',
      target: '#ffe600',
      hold: '#5efff0',
      glowRgb: '0, 240, 216',
      targetRgb: '255, 230, 0',
      warn: '#ffe600',
      warnRgb: '255, 230, 0',
      silhouette: 'rgba(255, 255, 255, 0.28)',
      track: 'rgba(255, 255, 255, 0.30)',
      pillBg: '#000000',
      pillInk: '#ffffff',
      casing: '#000000',
    };
  }
  return {
    core: '#2dd4bf',
    target: EMERALD,
    hold: '#34d399',
    glowRgb: '45, 212, 191',
    targetRgb: '16, 185, 129',
    warn: AMBER,
    warnRgb: '245, 158, 11',
    silhouette: isLightVirtual ? 'rgba(51, 65, 85, 0.22)' : 'rgba(241, 245, 249, 0.15)',
    track: 'rgba(255, 255, 255, 0.22)',
    pillBg: 'rgba(11, 16, 21, 0.88)',
    pillInk: '#f8fafc',
    casing: 'rgba(11, 16, 21, 0.48)',
  };
}

const DEFAULT_COMPENSATION_PILLS: Readonly<Record<string, string>> = {
  shoulder_hike: 'Relax shoulder',
  torso_lateral_lean: 'Stand tall',
  torso_forward_lean: 'Keep chest lifted',
  knee_valgus: 'Keep knee aligned',
  cervical_protraction: 'Glide chin back',
};

function isHeadInvolvedInTriplets(triplets: readonly JointTriplet[]): boolean {
  for (let i = 0; i < triplets.length; i += 1) {
    const t = triplets[i];
    if (!t) continue;
    if (
      t.proximal === 0 || t.proximal === 7 || t.proximal === 8 ||
      t.vertex === 0 || t.vertex === 7 || t.vertex === 8 ||
      t.distal === 0 || t.distal === 7 || t.distal === 8
    ) {
      return true;
    }
  }
  return false;
}

function drawGuidedBodyRig(params: {
  ctx: CanvasRenderingContext2D;
  poseX: Float32Array;
  poseY: Float32Array;
  poseVis: Float32Array;
  triplets: readonly JointTriplet[];
  comp: CompensationFlags;
  isVirtual: boolean;
  theme: StudioTheme;
  rigOpacity: number;
}): void {
  const { ctx, poseX, poseY, poseVis, triplets, comp, isVirtual, theme, rigOpacity } = params;
  const isLightVirtual = isVirtual && theme === 'light';
  const pal = getGuidedPalette(theme, isLightVirtual);
  const headActive = isHeadInvolvedInTriplets(triplets);

  // 1. Subtle dimmed ~15% anchor silhouette for inactive torso and limbs (no hands/feet/nose clutter)
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = rigOpacity;
  ctx.beginPath();
  for (let i = 0; i < CORE_BODY_CONNECTIONS.length; i += 1) {
    const pair = CORE_BODY_CONNECTIONS[i]!;
    const aIdx = pair[0];
    const bIdx = pair[1];
    if (poseVis[aIdx]! < 0.16 || poseVis[bIdx]! < 0.16) continue;
    if (isCoreBoneActive(aIdx, bIdx, triplets)) continue;
    ctx.moveTo(poseX[aIdx]!, poseY[aIdx]!);
    ctx.lineTo(poseX[bIdx]!, poseY[bIdx]!);
  }
  ctx.strokeStyle = pal.silhouette;
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // If neck/cervical drill is active, draw clean ear-to-nose guide
  if (headActive && poseVis[7]! > 0.25 && poseVis[0]! > 0.25 && poseVis[11]! > 0.25) {
    ctx.strokeStyle = `rgba(${pal.glowRgb}, 0.24)`;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(poseX[11]!, poseY[11]!);
    ctx.lineTo(poseX[7]!, poseY[7]!);
    ctx.lineTo(poseX[0]!, poseY[0]!);
    ctx.stroke();

    ctx.strokeStyle = comp.cervical ? pal.warn : pal.core;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(poseX[11]!, poseY[11]!);
    ctx.lineTo(poseX[7]!, poseY[7]!);
    ctx.lineTo(poseX[0]!, poseY[0]!);
    ctx.stroke();
  }

  // 2. Active-limb luminous capsule ribbon (zero-blur layered round-cap strokes)
  const drawActiveRibbonPath = (): number => {
    let drawn = 0;
    ctx.beginPath();
    for (let i = 0; i < CORE_BODY_CONNECTIONS.length; i += 1) {
      const pair = CORE_BODY_CONNECTIONS[i]!;
      const aIdx = pair[0];
      const bIdx = pair[1];
      if (poseVis[aIdx]! < 0.18 || poseVis[bIdx]! < 0.18) continue;
      if (!isCoreBoneActive(aIdx, bIdx, triplets)) continue;
      ctx.moveTo(poseX[aIdx]!, poseY[aIdx]!);
      ctx.lineTo(poseX[bIdx]!, poseY[bIdx]!);
      drawn += 1;
    }
    return drawn;
  };

  if (drawActiveRibbonPath() > 0) {
    const rgb = comp.any ? pal.warnRgb : pal.glowRgb;
    const coreColor = comp.any ? pal.warn : pal.core;

    ctx.strokeStyle = `rgba(${rgb}, 0.16)`;
    ctx.lineWidth = 16;
    ctx.stroke();

    ctx.strokeStyle = `rgba(${rgb}, 0.34)`;
    ctx.lineWidth = 10;
    ctx.stroke();

    if (!isLightVirtual) {
      ctx.strokeStyle = pal.casing;
      ctx.lineWidth = 6.5;
      ctx.stroke();
    }

    ctx.strokeStyle = coreColor;
    ctx.lineWidth = 4.5;
    ctx.stroke();
  }

  // 3. Clean minimal joint rings strictly on the active moving limb joints
  let activeJointMask = 0;
  let primaryVertexMask = 0;
  for (let i = 0; i < triplets.length; i += 1) {
    const t = triplets[i];
    if (!t) continue;
    if (t.proximal >= 0 && t.proximal <= 30) activeJointMask |= 1 << t.proximal;
    if (t.vertex >= 0 && t.vertex <= 30) {
      activeJointMask |= 1 << t.vertex;
      primaryVertexMask |= 1 << t.vertex;
    }
    if (t.distal >= 0 && t.distal <= 30) activeJointMask |= 1 << t.distal;
    // Extend ring to wrist/ankle for sleek capsule endpoints
    if (t.vertex === 11 && t.distal === 13) activeJointMask |= 1 << 15;
    if (t.vertex === 12 && t.distal === 14) activeJointMask |= 1 << 16;
    if (t.vertex === 23 && t.distal === 25) activeJointMask |= 1 << 27;
    if (t.vertex === 24 && t.distal === 26) activeJointMask |= 1 << 28;
  }

  const ringColor = comp.any ? pal.warn : pal.core;
  for (let idx = 0; idx < 31; idx += 1) {
    if ((activeJointMask & (1 << idx)) === 0) continue;
    if (!headActive && (idx === 0 || idx === 7 || idx === 8)) continue;
    if (poseVis[idx]! < 0.22) continue;
    const isVertex = (primaryVertexMask & (1 << idx)) !== 0;
    const r = isVertex ? 7.5 : 5.2;

    ctx.fillStyle = pal.casing;
    fillCircle(ctx, poseX[idx]!, poseY[idx]!, r + 1.5);
    ctx.strokeStyle = PURE_WHITE;
    ctx.lineWidth = isVertex ? 2.4 : 1.9;
    ctx.beginPath();
    ctx.arc(poseX[idx]!, poseY[idx]!, r, 0, TWO_PI);
    ctx.stroke();
    ctx.fillStyle = ringColor;
    fillCircle(ctx, poseX[idx]!, poseY[idx]!, isVertex ? 3.2 : 2.2);
  }

  ctx.restore();
}

function drawDirectionalChevron(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tangentAngle: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tangentAngle);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-size * 0.55, -size * 0.55);
  ctx.lineTo(size * 0.45, 0);
  ctx.lineTo(-size * 0.55, size * 0.55);
  ctx.stroke();
  ctx.restore();
}

function drawGuidedTargetPath(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  poseX: Float32Array;
  poseY: Float32Array;
  poseVis: Float32Array;
  triplets: readonly JointTriplet[];
  restDeg: number;
  targetDeg: number;
  primaryAngleDeg: number | null;
  secondaryAngleDeg: number | null;
  fsmState: string;
  holdProgress: number;
  hasCompensation: boolean;
  repPulseAlpha: number;
  pacerTargetDeg: number | null;
  theme: StudioTheme;
}): void {
  const {
    ctx,
    width,
    height,
    poseX,
    poseY,
    poseVis,
    triplets,
    restDeg,
    targetDeg,
    primaryAngleDeg,
    secondaryAngleDeg,
    fsmState,
    holdProgress,
    hasCompensation,
    repPulseAlpha,
    pacerTargetDeg,
    theme,
  } = params;

  const pal = getGuidedPalette(theme, false);
  const safeTargetDeg = clamp(targetDeg, 10, 175);
  const safeRestDeg = clamp(restDeg, 0, Math.max(0, safeTargetDeg - 8));
  const radPerDeg = Math.PI / 180;

  for (let i = 0; i < triplets.length; i += 1) {
    const t = triplets[i];
    if (!t) continue;
    if (poseVis[t.vertex]! < 0.25 || poseVis[t.distal]! < 0.25) continue;

    const vx = poseX[t.vertex]!;
    const vy = poseY[t.vertex]!;
    const dx = poseX[t.distal]!;
    const dy = poseY[t.distal]!;
    const limbLen = Math.hypot(dx - vx, dy - vy);

    // Preserve seated-desk vertical torso reference fallback
    const isShoulderVertex = t.vertex === 11 || t.vertex === 12;
    const isHipProximal = t.proximal === 23 || t.proximal === 24;
    const hipOccluded = isShoulderVertex && isHipProximal && poseVis[t.proximal]! < 0.45;

    let px: number;
    let py: number;
    if (hipOccluded) {
      px = vx;
      py = vy + clamp(limbLen * 0.95, 58, 160);
    } else if (poseVis[t.proximal]! < 0.25) {
      continue;
    } else {
      px = poseX[t.proximal]!;
      py = poseY[t.proximal]!;
    }

    const aProx = Math.atan2(py - vy, px - vx);
    const aDist = Math.atan2(dy - vy, dx - vx);
    let delta = aDist - aProx;
    while (delta > Math.PI) delta -= TWO_PI;
    while (delta < -Math.PI) delta += TWO_PI;
    // Stabilize sweep direction near 0° / rest so arcs never jitter/flip 180°.
    const sign =
      Math.abs(delta) > 0.08
        ? delta >= 0
          ? 1
          : -1
        : t.side === 'left'
          ? -1
          : 1;
    const anticlockwise = sign < 0;

    const radius = clamp(limbLen * 0.56, 48, 96);
    const angleDeg =
      i === 0
        ? (primaryAngleDeg ?? Math.abs(delta / radPerDeg))
        : (secondaryAngleDeg ?? Math.abs(delta / radPerDeg));

    const aStart = aProx + sign * safeRestDeg * radPerDeg;
    const aGoal = aProx + sign * safeTargetDeg * radPerDeg;
    const clampedProgressDeg = clamp(angleDeg, safeRestDeg, safeTargetDeg);
    const aProg = aProx + sign * clampedProgressDeg * radPerDeg;
    const goalReached = fsmState === 'holding' || angleDeg >= safeTargetDeg - 5;

    ctx.save();
    ctx.lineCap = 'round';

    // 1. Translucent curved lane showing the full target path
    ctx.strokeStyle = pal.casing;
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.arc(vx, vy, radius, aStart, aGoal, anticlockwise);
    ctx.stroke();

    ctx.strokeStyle = pal.track;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(vx, vy, radius, aStart, aGoal, anticlockwise);
    ctx.stroke();

    // 2. Smoothly filling live progress arc
    if (clampedProgressDeg > safeRestDeg + 1) {
      const rgb = hasCompensation ? pal.warnRgb : goalReached ? pal.targetRgb : pal.glowRgb;
      const strokeColor = hasCompensation ? pal.warn : goalReached ? pal.target : pal.core;

      ctx.strokeStyle = `rgba(${rgb}, 0.25)`;
      ctx.lineWidth = 16;
      ctx.beginPath();
      ctx.arc(vx, vy, radius, aStart, aProg, anticlockwise);
      ctx.stroke();

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 9.5;
      ctx.beginPath();
      ctx.arc(vx, vy, radius, aStart, aProg, anticlockwise);
      ctx.stroke();
    }

    // 3. Optional luminous pacing bead gliding along the curved track
    if (pacerTargetDeg !== null && Number.isFinite(pacerTargetDeg)) {
      const aPacer = aProx + sign * clamp(pacerTargetDeg, safeRestDeg, safeTargetDeg) * radPerDeg;
      const bx = vx + Math.cos(aPacer) * radius;
      const by = vy + Math.sin(aPacer) * radius;
      ctx.fillStyle = `rgba(${pal.glowRgb}, 0.30)`;
      fillCircle(ctx, bx, by, 10);
      ctx.fillStyle = PURE_WHITE;
      fillCircle(ctx, bx, by, 4.2);
    }

    // 4. Subtle directional chevron indicating lift vs controlled lowering
    if (fsmState !== 'holding') {
      const isDescending = fsmState === 'descending';
      const chevronOffset = isDescending ? -1 : 1;
      const aChev = aProx + sign * clamp(clampedProgressDeg + chevronOffset * 8, safeRestDeg + 2, safeTargetDeg - 2) * radPerDeg;
      const cx = vx + Math.cos(aChev) * (radius + 13);
      const cy = vy + Math.sin(aChev) * (radius + 13);
      const tangent = aChev + sign * (isDescending ? -Math.PI * 0.5 : Math.PI * 0.5);
      drawDirectionalChevron(ctx, cx, cy, tangent, 7.5, goalReached ? pal.target : PURE_WHITE);
    }

    // 5. Soft glowing Target Orb at goal angle
    const gx = vx + Math.cos(aGoal) * radius;
    const gy = vy + Math.sin(aGoal) * radius;

    if (repPulseAlpha > 0.01) {
      ctx.strokeStyle = `rgba(${pal.targetRgb}, ${(repPulseAlpha * 0.85).toFixed(3)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(gx, gy, 18 + (1 - repPulseAlpha) * 28, 0, TWO_PI);
      ctx.stroke();
    }

    ctx.fillStyle = goalReached
      ? `rgba(${pal.targetRgb}, 0.34)`
      : `rgba(${pal.glowRgb}, 0.22)`;
    fillCircle(ctx, gx, gy, goalReached ? 18 : 14);

    ctx.fillStyle = pal.casing;
    fillCircle(ctx, gx, gy, goalReached ? 11.5 : 9.5);

    ctx.fillStyle = goalReached ? pal.target : PURE_WHITE;
    ctx.strokeStyle = goalReached ? PURE_WHITE : pal.target;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(gx, gy, goalReached ? 9.5 : 7.5, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();

    // 6. On-body radial Hold Ring filling smoothly around the Target Orb during holding
    if (fsmState === 'holding' && holdProgress > 0.005) {
      const ringR = 19;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(gx, gy, ringR, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = pal.hold;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(gx, gy, ringR, -Math.PI * 0.5, -Math.PI * 0.5 + clamp(holdProgress, 0, 1) * TWO_PI);
      ctx.stroke();
    }

    ctx.restore();

    // 7. Crisp, readable degree pill positioned calmly near the midpoint outside the track
    const midA = aProx + sign * (safeRestDeg + safeTargetDeg) * 0.5 * radPerDeg;
    const tagR = radius + 28;
    const tx = clamp(vx + Math.cos(midA) * tagR, 44, width - 44);
    const ty = clamp(vy + Math.sin(midA) * tagR, 30, height - 30);
    const tagText = t.labelTag ? `${t.labelTag} ${Math.round(angleDeg)}°` : `${Math.round(angleDeg)}°`;
    drawFloatingTag(ctx, tx, ty, tagText, hasCompensation ? pal.warn : goalReached ? pal.target : pal.core, false);
  }
}

function drawGuidedFormCallouts(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  poseX: Float32Array;
  poseY: Float32Array;
  poseVis: Float32Array;
  triplets: readonly JointTriplet[];
  activeCompensations: readonly string[];
  theme: StudioTheme;
  customLabels?: Readonly<Record<string, string>>;
  mirrored: boolean;
}): void {
  const {
    ctx,
    width,
    height,
    poseX,
    poseY,
    poseVis,
    triplets,
    activeCompensations,
    theme,
    customLabels,
    mirrored,
  } = params;
  const pal = getGuidedPalette(theme, false);
  const activeTriplet = triplets[0];
  const seen = new Set<string>();

  for (let i = 0; i < activeCompensations.length && i < 2; i += 1) {
    const raw = activeCompensations[i];
    if (!raw) continue;
    const key = raw.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (seen.has(key)) continue;
    seen.add(key);

    const text = customLabels?.[key] ?? DEFAULT_COMPENSATION_PILLS[key];
    if (!text) continue;

    let ax = width * 0.5;
    let ay = height * 0.35;
    let pillOffsetX = 0;
    let pillOffsetY = -44;
    let arrowDirX = 0;
    let arrowDirY = 1;

    if (key === 'shoulder_hike') {
      const shIdx =
        activeTriplet && (activeTriplet.vertex === 11 || activeTriplet.vertex === 12)
          ? activeTriplet.vertex
          : poseVis[11]! >= poseVis[12]!
            ? 11
            : 12;
      if (poseVis[shIdx]! < 0.25) continue;
      ax = poseX[shIdx]!;
      ay = poseY[shIdx]!;
      pillOffsetY = -46;
      arrowDirY = 1; // gentle downward arrow = relax shoulder
    } else if (key === 'torso_lateral_lean' || key === 'torso_forward_lean') {
      if (poseVis[11]! < 0.25 || poseVis[12]! < 0.25) continue;
      ax = (poseX[11]! + poseX[12]!) * 0.5;
      ay = (poseY[11]! + poseY[12]!) * 0.5;
      pillOffsetY = -48;
      arrowDirY = -1; // gentle upward arrow = stand tall
    } else if (key === 'knee_valgus') {
      const kIdx =
        activeTriplet && (activeTriplet.vertex === 25 || activeTriplet.vertex === 26)
          ? activeTriplet.vertex
          : poseVis[25]! >= poseVis[26]!
            ? 25
            : 26;
      if (poseVis[kIdx]! < 0.25) continue;
      ax = poseX[kIdx]!;
      ay = poseY[kIdx]!;
      const dir = (kIdx === 25 ? -1 : 1) * (mirrored ? -1 : 1);
      pillOffsetX = dir * 72;
      pillOffsetY = -6;
      arrowDirX = dir;
      arrowDirY = 0;
    } else if (key === 'cervical_protraction') {
      const hIdx = poseVis[7]! > 0.25 ? 7 : 0;
      if (poseVis[hIdx]! < 0.25) continue;
      ax = poseX[hIdx]!;
      ay = poseY[hIdx]!;
      pillOffsetY = -48;
      arrowDirX = mirrored ? -1 : 1;
      arrowDirY = 0;
    }

    // Soft warm-amber halo ring on joint (calm, never flashing red)
    ctx.save();
    ctx.fillStyle = `rgba(${pal.warnRgb}, 0.22)`;
    fillCircle(ctx, ax, ay, 18);
    ctx.strokeStyle = pal.warn;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(ax, ay, 12, 0, TWO_PI);
    ctx.stroke();

    // Directional nudge arrow
    const arrowX = ax + arrowDirX * 18;
    const arrowY = ay + arrowDirY * 18;
    ctx.strokeStyle = pal.warn;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(arrowX - arrowDirX * 8, arrowY - arrowDirY * 8);
    ctx.lineTo(arrowX + arrowDirX * 10, arrowY + arrowDirY * 10);
    ctx.stroke();

    const tipX = arrowX + arrowDirX * 10;
    const tipY = arrowY + arrowDirY * 10;
    drawDirectionalChevron(ctx, tipX, tipY, Math.atan2(arrowDirY, arrowDirX), 6.5, pal.warn);
    ctx.restore();

    const px = clamp(ax + pillOffsetX, 74, width - 74);
    const py = clamp(ay + pillOffsetY, 64, height - 96);
    drawFloatingTag(ctx, px, py, text, pal.warn, false);
  }
}

function drawFramingSilhouetteOverlay(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  framing: FramingStageOverlay;
  theme: StudioTheme;
}): void {
  const { ctx, width, height, framing, theme } = params;
  const pal = getGuidedPalette(theme, false);
  const stroke = framing.ready ? pal.target : pal.warn;
  const rgb = framing.ready ? pal.targetRgb : pal.warnRgb;

  const cx = width * 0.5;
  const isHand = framing.requiredPlane === 'tabletop_hand';
  const isSagittal = framing.requiredPlane === 'sagittal';
  const scale = clamp(Math.min(width * 0.42, height * 0.68), 160, 360);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Soft guide vignette behind silhouette edges
  ctx.strokeStyle = `rgba(${rgb}, 0.18)`;
  ctx.lineWidth = 10;
  ctx.setLineDash(framing.ready ? [] : [12, 10]);

  const drawSilhouettePath = () => {
    ctx.beginPath();
    if (isHand) {
      // Friendly palm & fingers outline
      const hy = height * 0.54;
      const rw = scale * 0.34;
      const rh = scale * 0.36;
      drawRoundRect(ctx, cx - rw * 0.5, hy - rh * 0.35, rw, rh * 0.85, rw * 0.36);
      // Simple finger arcs
      ctx.moveTo(cx - rw * 0.36, hy - rh * 0.32);
      ctx.lineTo(cx - rw * 0.36, hy - rh * 0.82);
      ctx.moveTo(cx - rw * 0.12, hy - rh * 0.36);
      ctx.lineTo(cx - rw * 0.12, hy - rh * 0.96);
      ctx.moveTo(cx + rw * 0.12, hy - rh * 0.36);
      ctx.lineTo(cx + rw * 0.12, hy - rh * 0.90);
      ctx.moveTo(cx + rw * 0.35, hy - rh * 0.30);
      ctx.lineTo(cx + rw * 0.35, hy - rh * 0.72);
    } else if (isSagittal) {
      // Clean side-profile standing/seated outline
      const topY = height * 0.18;
      ctx.arc(cx, topY + scale * 0.10, scale * 0.095, 0, TWO_PI);
      ctx.moveTo(cx, topY + scale * 0.21);
      ctx.lineTo(cx, topY + scale * 0.62);
      ctx.moveTo(cx, topY + scale * 0.28);
      ctx.lineTo(cx + scale * 0.16, topY + scale * 0.54);
      ctx.moveTo(cx, topY + scale * 0.62);
      ctx.lineTo(cx + scale * 0.06, topY + scale * 0.98);
    } else {
      // Clean friendly frontal human silhouette
      const topY = height * 0.17;
      ctx.arc(cx, topY + scale * 0.10, scale * 0.095, 0, TWO_PI);
      ctx.moveTo(cx - scale * 0.23, topY + scale * 0.25);
      ctx.lineTo(cx + scale * 0.23, topY + scale * 0.25);
      // Torso capsule
      ctx.moveTo(cx - scale * 0.23, topY + scale * 0.25);
      ctx.lineTo(cx - scale * 0.16, topY + scale * 0.62);
      ctx.lineTo(cx + scale * 0.16, topY + scale * 0.62);
      ctx.lineTo(cx + scale * 0.23, topY + scale * 0.25);
      // Relaxed arms
      ctx.moveTo(cx - scale * 0.23, topY + scale * 0.25);
      ctx.lineTo(cx - scale * 0.30, topY + scale * 0.58);
      ctx.moveTo(cx + scale * 0.23, topY + scale * 0.25);
      ctx.lineTo(cx + scale * 0.30, topY + scale * 0.58);
    }
  };

  drawSilhouettePath();
  ctx.stroke();

  ctx.strokeStyle = stroke;
  ctx.lineWidth = 3.2;
  ctx.stroke();
  ctx.setLineDash([]);

  // Countdown badge (bold calm emerald 3... 2... 1...)
  if (framing.countdownSec !== null && framing.countdownSec > 0) {
    const cy = height * 0.44;
    ctx.fillStyle = `rgba(${pal.targetRgb}, 0.24)`;
    fillCircle(ctx, cx, cy, 58);

    ctx.fillStyle = pal.pillBg;
    ctx.strokeStyle = pal.target;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, 44, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = PURE_WHITE;
    ctx.font = `700 46px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(framing.countdownSec), cx, cy + 2);
  }

  // Live guidance pill near lower third
  if (framing.guidanceText) {
    drawFloatingTag(
      ctx,
      cx,
      clamp(height * 0.80, 64, height - 72),
      framing.guidanceText,
      stroke,
      false,
    );
  }

  ctx.restore();
}

/* -------------------------------------------------------------------------- */
/* Architectural Protractor Goniometer Arc                                    */
/* -------------------------------------------------------------------------- */

function drawProtractorGoniometer(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  poseX: Float32Array;
  poseY: Float32Array;
  poseVis: Float32Array;
  triplets: readonly JointTriplet[];
  overlayStyle: OverlayStyle;
  restDeg: number;
  targetDeg: number;
  primaryAngleDeg: number | null;
  secondaryAngleDeg: number | null;
  fsmState: string;
  holdProgress: number;
  hasCompensation: boolean;
  repPulseAlpha: number;
  pacerTargetDeg?: number | null;
  theme?: StudioTheme;
}): void {
  const {
    ctx,
    width,
    height,
    poseX,
    poseY,
    poseVis,
    triplets,
    overlayStyle,
    restDeg,
    targetDeg,
    primaryAngleDeg,
    secondaryAngleDeg,
    fsmState,
    holdProgress,
    hasCompensation,
    repPulseAlpha,
    pacerTargetDeg = null,
    theme = 'light',
  } = params;

  const isMinimal = overlayStyle === 'minimal';

  for (let i = 0; i < triplets.length; i += 1) {
    const t = triplets[i];
    if (!t) continue;
    if (poseVis[t.vertex]! < 0.25 || poseVis[t.distal]! < 0.25) {
      continue;
    }

    const vx = poseX[t.vertex]!;
    const vy = poseY[t.vertex]!;
    const dx = poseX[t.distal]!;
    const dy = poseY[t.distal]!;
    const limbLen = Math.hypot(dx - vx, dy - vy);

    // Seated-desk fallback: when proximal is hip (23/24) & vertex is shoulder (11/12)
    // and hip visibility is low (< 0.45, matching Rust IkSolver/BiomechanicsEngine),
    // synthesize a dashed vertical torso reference axis directly below the shoulder
    // so the goniometer NEVER vanishes while seated!
    const isShoulderVertex = t.vertex === 11 || t.vertex === 12;
    const isHipProximal = t.proximal === 23 || t.proximal === 24;
    const hipOccluded = isShoulderVertex && isHipProximal && poseVis[t.proximal]! < 0.45;

    let px: number;
    let py: number;
    if (hipOccluded) {
      px = vx;
      py = vy + clamp(limbLen * 0.95, 58, 160);
      drawPrecisionLine(ctx, vx, vy, px, py, 'rgba(255, 255, 255, 0.45)', 1.5, 0.78, false, true);
    } else if (poseVis[t.proximal]! < 0.25) {
      continue;
    } else {
      px = poseX[t.proximal]!;
      py = poseY[t.proximal]!;
    }

    const aProx = Math.atan2(py - vy, px - vx);
    const aDist = Math.atan2(dy - vy, dx - vx);
    let delta = aDist - aProx;
    while (delta > Math.PI) delta -= TWO_PI;
    while (delta < -Math.PI) delta += TWO_PI;
    // Stabilize sweep direction near 0° / rest so arcs never jitter/flip 180°.
    const sign =
      Math.abs(delta) > 0.08
        ? delta >= 0
          ? 1
          : -1
        : t.side === 'left'
          ? -1
          : 1;
    const anticlockwise = sign < 0;

    const radius = clamp(limbLen * 0.42, 34, 68);

    const angleDeg =
      i === 0
        ? (primaryAngleDeg ?? Math.abs((delta * 180) / Math.PI))
        : (secondaryAngleDeg ?? Math.abs((delta * 180) / Math.PI));

    const accent = hasCompensation
      ? AMBER
      : fsmState === 'holding'
        ? TEAL_LIGHT
        : CYAN;

    ctx.save();
    if (!isMinimal) {
      // Translucent architectural protractor sector
      ctx.fillStyle = hasCompensation
        ? 'rgba(245, 158, 11, 0.16)'
        : fsmState === 'holding'
          ? 'rgba(20, 184, 166, 0.24)'
          : 'rgba(6, 182, 212, 0.15)';
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      ctx.arc(vx, vy, radius, aProx, aProx + delta, anticlockwise);
      ctx.closePath();
      ctx.fill();

      // Fine outer protractor rim
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(vx, vy, radius, aProx, aProx + delta, anticlockwise);
      ctx.stroke();

      // Target ROM horizon ray + tick
      const targetRad = clamp(targetDeg, 5, 175) * (Math.PI / 180);
      const aTarget = aProx + sign * targetRad;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(vx + Math.cos(aTarget) * (radius * 0.42), vy + Math.sin(aTarget) * (radius * 0.42));
      ctx.lineTo(vx + Math.cos(aTarget) * (radius + 11), vy + Math.sin(aTarget) * (radius + 11));
      ctx.stroke();
      ctx.setLineDash([]);

      // Rest reference tick
      if (restDeg > 2) {
        const aRest = aProx + sign * clamp(restDeg, 2, 160) * (Math.PI / 180);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(vx + Math.cos(aRest) * (radius - 4), vy + Math.sin(aRest) * (radius - 4));
        ctx.lineTo(vx + Math.cos(aRest) * (radius + 4), vy + Math.sin(aRest) * (radius + 4));
        ctx.stroke();
      }
    }

    // Velocity Pacer Ghost reference limb + pacing beacon orb (zero-blur)
    if (pacerTargetDeg !== null && Number.isFinite(pacerTargetDeg)) {
      const pacerRad = clamp(pacerTargetDeg, 0, 175) * (Math.PI / 180);
      const aPacer = aProx + sign * pacerRad;
      const ghostLen = clamp(limbLen * 0.94, 48, 145);
      const gx = vx + Math.cos(aPacer) * ghostLen;
      const gy = vy + Math.sin(aPacer) * ghostLen;
      const bx = vx + Math.cos(aPacer) * radius;
      const by = vy + Math.sin(aPacer) * radius;
      const pacerColor =
        theme === 'photophobia'
          ? 'rgba(240, 184, 110, 0.85)'
          : theme === 'high_contrast'
            ? '#ffe600'
            : 'rgba(94, 234, 212, 0.88)';

      ctx.strokeStyle = pacerColor;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      ctx.lineTo(gx, gy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Translucent outer pacing halo + crisp inner orb on protractor rim
      ctx.fillStyle =
        theme === 'photophobia'
          ? 'rgba(217, 147, 59, 0.28)'
          : 'rgba(45, 212, 191, 0.28)';
      fillCircle(ctx, bx, by, 10.5);
      ctx.fillStyle = pacerColor;
      fillCircle(ctx, bx, by, 4.8);
    }

    // Hold-progress ring right around vertex joint
    if (fsmState === 'holding' && holdProgress > 0.01) {
      const holdR = 16;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(vx, vy, holdR, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = TEAL_LIGHT;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(
        vx,
        vy,
        holdR,
        -Math.PI / 2,
        -Math.PI / 2 + clamp(holdProgress, 0, 1) * TWO_PI,
      );
      ctx.stroke();
    }

    // Rep completion expanding confirmation ripple
    if (repPulseAlpha > 0.01) {
      ctx.strokeStyle = `rgba(20, 184, 166, ${(repPulseAlpha * 0.85).toFixed(3)})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(vx, vy, 14 + (1 - repPulseAlpha) * 34, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();

    // Floating crisp degree tag placed cleanly outside the bisector
    const midAngle = aProx + delta * 0.5;
    const tagR = radius + 24;
    const tx = clamp(vx + Math.cos(midAngle) * tagR, 38, width - 38);
    const ty = clamp(vy + Math.sin(midAngle) * tagR, 28, height - 28);
    const tagText = t.labelTag ? `${t.labelTag} ${Math.round(angleDeg)}°` : `${Math.round(angleDeg)}°`;
    drawFloatingTag(ctx, tx, ty, tagText, accent, false);
  }
}

/* -------------------------------------------------------------------------- */
/* Precision 21-Point Hand Overlay (Zero-Blur Batched Paths)                  */
/* -------------------------------------------------------------------------- */

function drawGuidedHandOverlay(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  vp: StageViewport;
  mirrored: boolean;
  hand: OverlayHand;
  handX: Float32Array;
  handY: Float32Array;
  prominent: boolean;
  showOppositionGuide: boolean;
  isGripExtension: boolean;
  expectedSeqIdx: number;
  tapPulseAlpha: number;
  tapPulseTipIdx: number;
  isVirtual: boolean;
  theme: StudioTheme;
}): void {
  const {
    ctx,
    width,
    height,
    vp,
    mirrored,
    hand,
    handX,
    handY,
    prominent,
    showOppositionGuide,
    isGripExtension,
    expectedSeqIdx,
    tapPulseAlpha,
    tapPulseTipIdx,
    isVirtual,
    theme,
  } = params;

  const pts = hand.imageLandmarks;
  if (pts.length < 21) return;

  const isLightVirtual = isVirtual && theme === 'light';
  const pal = getGuidedPalette(theme, isLightVirtual);

  for (let i = 0; i < 21; i += 1) {
    const p = pts[i]!;
    handX[i] = projectX(p.x, vp, mirrored);
    handY[i] = projectY(p.y, vp);
  }

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = prominent ? 0.96 : 0.65;

  // Batched luminous finger ribbons (zero-blur layered round strokes matching drawGuidedBodyRig)
  ctx.beginPath();
  for (let i = 0; i < HAND_CONNECTIONS.length; i += 1) {
    const pair = HAND_CONNECTIONS[i]!;
    ctx.moveTo(handX[pair[0]]!, handY[pair[0]]!);
    ctx.lineTo(handX[pair[1]]!, handY[pair[1]]!);
  }
  ctx.strokeStyle = `rgba(${pal.glowRgb}, 0.22)`;
  ctx.lineWidth = prominent ? 12 : 7;
  ctx.stroke();

  if (!isLightVirtual) {
    ctx.strokeStyle = pal.casing;
    ctx.lineWidth = prominent ? 5.8 : 3.6;
    ctx.stroke();
  }

  ctx.strokeStyle = pal.core;
  ctx.lineWidth = prominent ? 3.8 : 2.2;
  ctx.stroke();

  // Optional calm palm halo expanding/contracting smoothly with finger spread during grip drills
  if (isGripExtension) {
    const cx = (handX[0]! + handX[5]! + handX[9]! + handX[13]! + handX[17]!) * 0.2;
    const cy = (handY[0]! + handY[5]! + handY[9]! + handY[13]! + handY[17]!) * 0.2;
    let avgDist = 0;
    for (let tip = 4; tip <= 20; tip += 4) {
      avgDist += Math.hypot(handX[tip]! - cx, handY[tip]! - cy);
    }
    avgDist *= 0.2;
    ctx.strokeStyle = `rgba(${pal.targetRgb}, 0.45)`;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(14, avgDist * 0.85), 0, TWO_PI);
    ctx.stroke();
  }

  // Smooth curved magnetic guide + glowing target fingertip orb for thumb-to-finger taps
  if (showOppositionGuide) {
    const targetDef = OPPOSITION_TARGETS[expectedSeqIdx] ?? OPPOSITION_TARGETS[0];
    const tx = handX[4]!;
    const ty = handY[4]!;
    const gx = handX[targetDef.tipIdx]!;
    const gy = handY[targetDef.tipIdx]!;
    const mx = (tx + gx) * 0.5;
    const my = (ty + gy) * 0.5 - Math.min(28, Math.hypot(gx - tx, gy - ty) * 0.22);

    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.quadraticCurveTo(mx, my, gx, gy);
    ctx.strokeStyle = `rgba(${pal.targetRgb}, 0.28)`;
    ctx.lineWidth = 8;
    ctx.stroke();

    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = PURE_WHITE;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);

    // Target fingertip glowing orb
    ctx.fillStyle = `rgba(${pal.targetRgb}, 0.25)`;
    fillCircle(ctx, gx, gy, 18);
    ctx.fillStyle = pal.target;
    fillCircle(ctx, gx, gy, 10);
    ctx.strokeStyle = PURE_WHITE;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(gx, gy, 10, 0, TWO_PI);
    ctx.stroke();

    drawFloatingTag(
      ctx,
      clamp(gx, 40, width - 40),
      clamp(gy - 28, 26, height - 26),
      `Tap ${targetDef.label}`,
      pal.target,
      true,
    );

    if (tapPulseAlpha > 0.02 && tapPulseTipIdx >= 0 && tapPulseTipIdx < 21) {
      ctx.strokeStyle = `rgba(${pal.targetRgb}, ${(tapPulseAlpha * 0.85).toFixed(3)})`;
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.arc(
        handX[tapPulseTipIdx]!,
        handY[tapPulseTipIdx]!,
        12 + (1 - tapPulseAlpha) * 30,
        0,
        TWO_PI,
      );
      ctx.stroke();
    }
  }

  // Clean minimal fingertip rings ONLY (zero intermediate knuckle dot clutter)
  for (let tip = 4; tip <= 20; tip += 4) {
    const r = tip === 4 ? 7.2 : 5.8;
    ctx.fillStyle = pal.casing;
    fillCircle(ctx, handX[tip]!, handY[tip]!, r + 1.4);
    ctx.strokeStyle = PURE_WHITE;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(handX[tip]!, handY[tip]!, r, 0, TWO_PI);
    ctx.stroke();
    ctx.fillStyle = tip === 4 ? pal.target : pal.core;
    fillCircle(ctx, handX[tip]!, handY[tip]!, tip === 4 ? 3.2 : 2.4);
  }

  ctx.restore();
}

function drawPrecisionHandOverlay(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  vp: StageViewport;
  mirrored: boolean;
  hand: OverlayHand;
  handX: Float32Array;
  handY: Float32Array;
  overlayStyle: OverlayStyle;
  prominent: boolean;
  showOppositionGuide: boolean;
  expectedSeqIdx: number;
  tapPulseAlpha: number;
  tapPulseTipIdx: number;
  isVirtual: boolean;
  theme: StudioTheme;
}): void {
  const {
    ctx,
    width,
    height,
    vp,
    mirrored,
    hand,
    handX,
    handY,
    overlayStyle,
    prominent,
    showOppositionGuide,
    expectedSeqIdx,
    tapPulseAlpha,
    tapPulseTipIdx,
    isVirtual,
    theme,
  } = params;

  const pts = hand.imageLandmarks;
  if (pts.length < 21) return;

  const isLightVirtual = isVirtual && theme === 'light';
  const useContrast = !isLightVirtual;
  const isMinimal = overlayStyle === 'minimal';
  const baseAlpha = prominent ? 0.96 : 0.62;
  const strokeColor = prominent
    ? isLightVirtual
      ? '#0f766e'
      : PURE_WHITE
    : isLightVirtual
      ? 'rgba(51, 65, 85, 0.55)'
      : 'rgba(255, 255, 255, 0.72)';
  const boneWidth = prominent ? (isMinimal ? 1.5 : 2.1) : 1.35;

  for (let i = 0; i < 21; i += 1) {
    const p = pts[i]!;
    handX[i] = projectX(p.x, vp, mirrored);
    handY[i] = projectY(p.y, vp);
  }

  // Batched phalangeal bone vectors (1–2 paths instead of 23 individual stroke calls)
  ctx.save();
  ctx.globalAlpha = baseAlpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Non-thumb bones (or all bones when not prominent)
  const startFingerIdx = prominent ? 4 : 0;
  ctx.beginPath();
  for (let i = startFingerIdx; i < HAND_CONNECTIONS.length; i += 1) {
    const pair = HAND_CONNECTIONS[i]!;
    ctx.moveTo(handX[pair[0]]!, handY[pair[0]]!);
    ctx.lineTo(handX[pair[1]]!, handY[pair[1]]!);
  }
  strokeWithContrastCasing(ctx, strokeColor, boneWidth, useContrast);

  // Prominent thumb chain highlighted in cyan
  if (prominent) {
    ctx.beginPath();
    for (let i = 0; i < 4; i += 1) {
      const pair = HAND_CONNECTIONS[i]!;
      ctx.moveTo(handX[pair[0]]!, handY[pair[0]]!);
      ctx.lineTo(handX[pair[1]]!, handY[pair[1]]!);
    }
    strokeWithContrastCasing(ctx, CYAN, boneWidth, useContrast);
  }
  ctx.restore();

  // Opposition laser guide between thumb tip (4) and next target fingertip
  if (showOppositionGuide) {
    const targetDef = OPPOSITION_TARGETS[expectedSeqIdx] ?? OPPOSITION_TARGETS[0];
    const tx4 = handX[4]!;
    const ty4 = handY[4]!;
    const gx = handX[targetDef.tipIdx]!;
    const gy = handY[targetDef.tipIdx]!;

    drawPrecisionLine(ctx, tx4, ty4, gx, gy, targetDef.color, 1.8, 0.92, useContrast, true);

    ctx.save();
    ctx.fillStyle = `${targetDef.color}33`;
    ctx.strokeStyle = targetDef.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(gx, gy, 13, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    drawFloatingTag(
      ctx,
      clamp(gx, 34, width - 34),
      clamp(gy - 24, 24, height - 24),
      `Tap ${targetDef.label}`,
      targetDef.color,
      true,
    );

    if (tapPulseAlpha > 0.02 && tapPulseTipIdx >= 0 && tapPulseTipIdx < 21) {
      ctx.save();
      ctx.strokeStyle = `rgba(20, 184, 166, ${(tapPulseAlpha * 0.9).toFixed(3)})`;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(handX[tapPulseTipIdx]!, handY[tapPulseTipIdx]!, 10 + (1 - tapPulseAlpha) * 26, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Knuckle & fingertip nodes (style-grouped single-oval Skia GrOvalOp fast path)
  const tipR = prominent ? 4.4 : 3.0;
  const knuckleR = prominent ? 2.8 : 2.0;
  const coreR = prominent ? 2.2 : 1.5;

  ctx.save();
  ctx.globalAlpha = baseAlpha;

  if (useContrast) {
    ctx.fillStyle = NODE_HALO_DARK;
    for (let i = 0; i < 21; i += 1) {
      const isTip = (HAND_FINGERTIP_MASK & (1 << i)) !== 0;
      if (isMinimal && !isTip && i !== 0) continue;
      fillCircle(ctx, handX[i]!, handY[i]!, (isTip ? tipR : knuckleR) + 1.15);
    }
  }

  ctx.fillStyle = PURE_WHITE;
  for (let i = 0; i < 21; i += 1) {
    const isTip = (HAND_FINGERTIP_MASK & (1 << i)) !== 0;
    if (isMinimal && !isTip && i !== 0) continue;
    fillCircle(ctx, handX[i]!, handY[i]!, isTip ? tipR : knuckleR);
  }

  ctx.fillStyle = CYAN;
  fillCircle(ctx, handX[4]!, handY[4]!, coreR);

  ctx.fillStyle = TEAL;
  for (let idx = 8; idx <= 20; idx += 4) {
    fillCircle(ctx, handX[idx]!, handY[idx]!, coreR);
  }

  ctx.restore();
}

/* -------------------------------------------------------------------------- */
/* Precision Face, Eyelid & Iris Overlay (Batched Contours)                   */
/* -------------------------------------------------------------------------- */


export function buildVirtualPoseFrame(
  tsMs: number,
  elapsedS: number,
  protocol: LoadedProtocol,
  persona: DemoPersona,
  activeSide: ActiveSide,
): { pose: PoseFrame; overlay: OverlaySnapshot } {
  const id = protocol.id;

  let synthId = id;
  if (id === 'neuro_reaching_smoothness') synthId = 'ortho_shoulder_flexion';
  else if (id === 'balance_sit_to_stand') synthId = 'ortho_seated_knee_extension';

  const sample = samplePersona(persona, elapsedS, synthId);

  let leftDeg = sample.leftDeg;
  let rightDeg = sample.rightDeg;
  if (id === 'neuro_reaching_smoothness') {
    leftDeg = Math.min(104, sample.leftDeg * 0.9);
    rightDeg = Math.min(104, sample.rightDeg * 0.9);
  } else if (activeSide === 'right' && protocol.meta.bilateral && id !== 'neuro_bilateral_arm_raise') {
    rightDeg = sample.leftDeg;
    leftDeg = 12;
  } else if (activeSide === 'left' && protocol.meta.bilateral && id !== 'neuro_bilateral_arm_raise') {
    rightDeg = 12;
  }

  const needsExtraSagittalYaw =
    protocol.meta.required_plane === 'sagittal' && !isSagittalProtocol(synthId);

  const pose = buildPoseFrame({
    tsMs,
    protocolId: synthId,
    leftDeg,
    rightDeg,
    leanDeg: sample.leanDeg,
    hikeM: sample.hikeM,
    kneeFlexDeg: sample.kneeFlexDeg,
    noiseM: 0.0012,
    occludeLeftElbow: false,
    yawOffsetDeg: needsExtraSagittalYaw ? 90 : 0,
  });

  if (id === 'posture_cervical_reset') {
    const cycle = elapsedS % 7.2;
    let frac = 0;
    if (cycle < 1.5) frac = minJerk(cycle / 1.5);
    else if (cycle < 4.25) frac = 1;
    else if (cycle < 6.05) frac = 1 - minJerk((cycle - 4.25) / 1.8);

    const thetaRad = ((14 + frac * 42) * Math.PI) / 180;
    const ear = pose.world_landmarks[7];
    if (ear) {
      const dist = 0.14;
      const nx = ear.x - Math.sin(thetaRad) * dist;
      const ny = ear.y + Math.cos(thetaRad) * dist;
      const nz = ear.z;
      pose.world_landmarks[0] = { x: nx, y: ny, z: nz, visibility: 0.99 };
      pose.image_landmarks[0] = { x: 0.5 + nx * 0.42, y: 0.53 + ny * 0.42 };
    }
  }

  const imageLandmarks: OverlayPoseLandmark[] = pose.image_landmarks.map((p, idx) => ({
    x: p.x,
    y: p.y,
    visibility: pose.world_landmarks[idx]?.visibility ?? 0.96,
  }));

  return {
    pose,
    overlay: {
      pose: { imageLandmarks },
      hands: [],
    },
  };
}

function makePt3(x: number, y: number, z: number): Point3 {
  return { x, y, z };
}

function lerpPt3(a: Point3, b: Point3, t: number): Point3 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
}

export function buildVirtualHandFrame(
  tsMs: number,
  elapsedS: number,
  protocolId: string,
): { hands: HandFrame[]; overlay: OverlaySnapshot } {
  const isOpposition = protocolId === 'hand_thumb_opposition';
  const lm: Point3[] = Array.from({ length: 21 }, () => makePt3(0, 0, 0));

  lm[0] = makePt3(0, 0.088, 0);
  const mcps: readonly Point3[] = [
    makePt3(-0.042, 0.0, 0),
    makePt3(-0.014, -0.008, 0),
    makePt3(0.014, -0.004, 0),
    makePt3(0.042, 0.008, 0),
  ];
  const lengths: readonly (readonly [number, number, number])[] = [
    [0.036, 0.023, 0.018],
    [0.04, 0.026, 0.019],
    [0.037, 0.024, 0.018],
    [0.029, 0.019, 0.016],
  ];

  const thumbOpen: readonly Point3[] = [
    makePt3(-0.034, 0.058, 0.008),
    makePt3(-0.058, 0.034, 0.015),
    makePt3(-0.076, 0.01, 0.018),
    makePt3(-0.088, -0.014, 0.016),
  ];
  for (let i = 0; i < 4; i += 1) {
    lm[i + 1] = { ...(thumbOpen[i] ?? makePt3(0, 0, 0)) };
  }

  let seqIdx = -1;
  let pinch = 0;
  let gripCurl = 0;

  if (isOpposition) {
    const stepS = 0.96;
    seqIdx = Math.floor(elapsedS / stepS) % 4;
    const u = (elapsedS % stepS) / stepS;
    if (u < 0.24) pinch = minJerk(u / 0.24);
    else if (u < 0.42) pinch = 1;
    else if (u < 0.72) pinch = 1 - minJerk((u - 0.42) / 0.3);
    else pinch = 0;
  } else {
    const cycleS = 4.2;
    const u = (elapsedS % cycleS) / cycleS;
    if (u < 0.35) gripCurl = minJerk(u / 0.35);
    else if (u < 0.52) gripCurl = 1;
    else if (u < 0.87) gripCurl = 1 - minJerk((u - 0.52) / 0.35);
    else gripCurl = 0;
  }

  for (let f = 0; f < 4; f += 1) {
    const baseIdx = 5 + f * 4;
    const mcp = mcps[f] ?? makePt3(0, 0, 0);
    const seg = lengths[f] ?? [0.035, 0.022, 0.018];
    const spreadX = (f - 1.5) * 0.008;
    const jointFlexRad = isOpposition
      ? (18 * Math.PI) / 180
      : ((10 + gripCurl * 58) * Math.PI) / 180;

    lm[baseIdx] = { ...mcp };
    let cur = { ...mcp };
    let cumAngle = 0;
    for (let j = 0; j < 3; j += 1) {
      cumAngle += jointFlexRad;
      const len = seg[j] ?? 0.02;
      cur = makePt3(
        cur.x + spreadX * (1 - gripCurl * 0.85),
        cur.y - Math.cos(cumAngle) * len,
        cur.z + Math.sin(cumAngle) * len,
      );
      lm[baseIdx + 1 + j] = cur;
    }
  }

  if (isOpposition && seqIdx >= 0 && pinch > 0.001) {
    const baseIdx = 5 + seqIdx * 4;
    const tipOpen = lm[baseIdx + 3] ?? makePt3(0, 0, 0);
    const dipOpen = lm[baseIdx + 2] ?? makePt3(0, 0, 0);
    const pipOpen = lm[baseIdx + 1] ?? makePt3(0, 0, 0);
    const t4Open = thumbOpen[3] ?? makePt3(0, 0, 0);
    const t3Open = thumbOpen[2] ?? makePt3(0, 0, 0);
    const t2Open = thumbOpen[1] ?? makePt3(0, 0, 0);

    const meet = makePt3(lerp(t4Open.x, tipOpen.x, 0.52), lerp(t4Open.y, tipOpen.y, 0.42), 0.036);
    const t4Target = makePt3(meet.x - 0.004, meet.y + 0.004, meet.z);
    const tipTarget = makePt3(meet.x + 0.004, meet.y - 0.004, meet.z);

    lm[4] = lerpPt3(t4Open, t4Target, pinch);
    lm[3] = lerpPt3(t3Open, lerpPt3(t2Open, t4Target, 0.58), pinch);
    lm[baseIdx + 3] = lerpPt3(tipOpen, tipTarget, pinch);
    lm[baseIdx + 2] = lerpPt3(dipOpen, lerpPt3(pipOpen, tipTarget, 0.62), pinch);
    lm[baseIdx + 1] = lerpPt3(
      pipOpen,
      makePt3(pipOpen.x, pipOpen.y + 0.014, pipOpen.z + 0.012),
      pinch,
    );
  } else if (!isOpposition && gripCurl > 0.001) {
    lm[3] = lerpPt3(thumbOpen[2]!, makePt3(-0.042, 0.016, 0.036), gripCurl);
    lm[4] = lerpPt3(thumbOpen[3]!, makePt3(-0.016, 0.008, 0.042), gripCurl);
  }

  const imageLandmarks: Point2[] = lm.map((p) => ({
    x: 0.5 + p.x * 2.15,
    y: 0.56 + p.y * 2.75,
  }));

  const handFrame: HandFrame = {
    ts_ms: tsMs,
    handedness: 'right',
    world_landmarks: lm,
  };

  return {
    hands: [handFrame],
    overlay: {
      pose: null,
      hands: [{ handedness: 'right', imageLandmarks }],
    },
  };
}

