/**
 * KINESIS v4 Smart Live Tracking Engine
 *
 * Pure, zero-DOM, zero-allocation-friendly TypeScript module powering:
 *  1. AutoSideDetector            – Seamless bilateral left/right limb auto-switching
 *  2. RepFeedbackCoach            – Gentle, actionable "why didn't that count?" diagnostics
 *  3. ReactiveVelocityPacer       – Patient user-triggered minimum-jerk ghost pacer
 *  4. FineMotorRepBridge          – Real rep/cycle counting for thumb opposition & grip extension
 *  5. evaluateSmartFramingReadiness – Forgiving seated-desk / couch & auto posture framing
 */

import type { AnatomicalJointAngles, Landmark3D, ProcessPoseResult } from '../demo/types';
import type {
  ActiveSide,
  OverlayPoseLandmark,
  OverlaySnapshot,
  ProcessHandResult,
  VisionFrameOutput,
  VisionModality,
} from '../vision/types';
import type { PacerFsmSpec, PacerPhase, PacerSync, VelocityPacerState } from './velocityPacer';

// ---------------------------------------------------------------------------
// 1. Posture Support Mode
// ---------------------------------------------------------------------------

export type PostureSupportMode = 'auto' | 'standing' | 'seated_desk';

// ---------------------------------------------------------------------------
// Shared pure math helpers (zero allocation)
// ---------------------------------------------------------------------------

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function minJerk(u: number): number {
  const t = clamp01(u);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Computes shoulder elevation angle (degrees away from downward trunk axis in XY)
 * for one side using 3D solved landmarks or 2D overlay landmarks.
 * Uses the hip-to-shoulder trunk vector when hips are visible, or vertical down (0, +1)
 * when seated with occluded hips. Falls back to wrist if elbow visibility is low.
 * Returns `NaN` when required landmarks are missing or low visibility.
 */
function computeShoulderElevationDegFromLandmarks(
  landmarks: readonly (Landmark3D | OverlayPoseLandmark)[] | undefined,
  shoulderIdx: number,
  elbowIdx: number,
  wristIdx: number,
  hipIdx: number,
): number {
  if (!landmarks || landmarks.length <= elbowIdx) return Number.NaN;
  const shoulder = landmarks[shoulderIdx];
  if (!shoulder || shoulder.visibility < 0.35) return Number.NaN;

  const elbow = landmarks[elbowIdx];
  const wrist = landmarks.length > wristIdx ? landmarks[wristIdx] : undefined;
  const distal =
    elbow && elbow.visibility >= 0.35
      ? elbow
      : wrist && wrist.visibility >= 0.35
        ? wrist
        : undefined;
  if (!distal) return Number.NaN;

  const armX = distal.x - shoulder.x;
  const armY = distal.y - shoulder.y;
  const armNorm = Math.hypot(armX, armY);
  if (!Number.isFinite(armNorm) || armNorm < 1e-5) return Number.NaN;

  let downX = 0;
  let downY = 1;
  const hip = landmarks.length > hipIdx ? landmarks[hipIdx] : undefined;
  if (hip && hip.visibility >= 0.45) {
    const sx = hip.x - shoulder.x;
    const sy = hip.y - shoulder.y;
    const sn = Math.hypot(sx, sy);
    if (Number.isFinite(sn) && sn >= 1e-5) {
      downX = sx / sn;
      downY = sy / sn;
    }
  }

  const cosTheta = (armX * downX + armY * downY) / armNorm;
  const clamped = cosTheta <= -1 ? -1 : cosTheta >= 1 ? 1 : cosTheta;
  return Math.acos(clamped) * RAD_TO_DEG;
}

/**
 * Computes interior knee extension angle (0..180 deg, where ~90 deg is seated bent
 * and ~170-180 deg is straight extended) at the knee vertex between hip and ankle in XY.
 * Returns `NaN` when required landmarks are missing or low visibility.
 */
function computeKneeExtensionDegFromLandmarks(
  landmarks: readonly (Landmark3D | OverlayPoseLandmark)[] | undefined,
  hipIdx: number,
  kneeIdx: number,
  ankleIdx: number,
): number {
  if (!landmarks || landmarks.length <= ankleIdx) return Number.NaN;
  const hip = landmarks[hipIdx];
  const knee = landmarks[kneeIdx];
  const ankle = landmarks[ankleIdx];
  if (!hip || !knee || !ankle) return Number.NaN;
  if (hip.visibility < 0.35 || knee.visibility < 0.35 || ankle.visibility < 0.35) {
    return Number.NaN;
  }

  const v1x = hip.x - knee.x;
  const v1y = hip.y - knee.y;
  const v2x = ankle.x - knee.x;
  const v2y = ankle.y - knee.y;
  const n1 = Math.hypot(v1x, v1y);
  const n2 = Math.hypot(v2x, v2y);
  if (!Number.isFinite(n1) || !Number.isFinite(n2) || n1 < 1e-5 || n2 < 1e-5) {
    return Number.NaN;
  }

  const cosTheta = (v1x * v2x + v1y * v2y) / (n1 * n2);
  const clamped = cosTheta <= -1 ? -1 : cosTheta >= 1 ? 1 : cosTheta;
  return Math.acos(clamped) * RAD_TO_DEG;
}

/**
 * Computes lateral hip abduction angle (degrees away from downward trunk axis in
 * coronal XY) for one side using 3D solved landmarks or 2D overlay landmarks.
 * Returns `NaN` when required landmarks are missing or low visibility.
 */
function computeHipAbductionDegFromLandmarks(
  landmarks: readonly (Landmark3D | OverlayPoseLandmark)[] | undefined,
  shoulderIdx: number,
  hipIdx: number,
  kneeIdx: number,
): number {
  if (!landmarks || landmarks.length <= kneeIdx) return Number.NaN;
  const hip = landmarks[hipIdx];
  const knee = landmarks[kneeIdx];
  if (!hip || !knee) return Number.NaN;
  if (hip.visibility < 0.35 || knee.visibility < 0.35) return Number.NaN;

  const thighX = knee.x - hip.x;
  const thighY = knee.y - hip.y;
  const thighNorm = Math.hypot(thighX, thighY);
  if (!Number.isFinite(thighNorm) || thighNorm < 1e-5) return Number.NaN;

  // Prefer subject's coronal trunk-down vector (hip - shoulder) when shoulder is visible;
  // otherwise fall back to image/world vertical down (0, +1).
  let downX = 0;
  let downY = 1;
  const shoulder = landmarks[shoulderIdx];
  if (shoulder && shoulder.visibility >= 0.35) {
    const sx = hip.x - shoulder.x;
    const sy = hip.y - shoulder.y;
    const sn = Math.hypot(sx, sy);
    if (Number.isFinite(sn) && sn >= 1e-5) {
      downX = sx / sn;
      downY = sy / sn;
    }
  }

  const cosTheta = (thighX * downX + thighY * downY) / thighNorm;
  const clamped = cosTheta <= -1 ? -1 : cosTheta >= 1 ? 1 : cosTheta;
  return Math.acos(clamped) * RAD_TO_DEG;
}

// ---------------------------------------------------------------------------
// 2. AutoSideDetector
// ---------------------------------------------------------------------------

const AUTO_SIDE_LEAD_THRESHOLD_DEG = 18;
const AUTO_SIDE_HOLD_MS = 450;
const AUTO_SIDE_COOLDOWN_MS = 2500;

export class AutoSideDetector {
  private candidateSide: 'left' | 'right' | null = null;
  private candidateSinceMs: number | null = null;
  private lastSwitchMs: number | null = null;

  /**
   * Evaluates left vs right joint kinematics and returns the opposite side
   * (`'left' | 'right'`) when it continuously leads by `>= 18 deg` for
   * `>= 450 ms` (subject to a `2500 ms` switch cooldown).
   */
  evaluate(
    protocolId: string,
    bilateral: boolean,
    currentSide: ActiveSide,
    result: ProcessPoseResult,
    nowMs: number,
    overlay?: OverlaySnapshot | null,
  ): ActiveSide | null {
    if (
      !bilateral ||
      currentSide === 'bilateral' ||
      protocolId === 'neuro_bilateral_arm_raise' ||
      !Number.isFinite(nowMs)
    ) {
      this.candidateSide = null;
      this.candidateSinceMs = null;
      return null;
    }

    if (this.lastSwitchMs !== null) {
      if (nowMs < this.lastSwitchMs) {
        // Clock moved backwards (e.g., new session); reset cooldown cleanly.
        this.lastSwitchMs = null;
      } else if (nowMs - this.lastSwitchMs < AUTO_SIDE_COOLDOWN_MS) {
        this.candidateSide = null;
        this.candidateSinceMs = null;
        return null;
      }
    }

    const pair = this.extractLeftRightAngles(protocolId, currentSide, result, overlay);
    if (!pair) {
      this.candidateSide = null;
      this.candidateSinceMs = null;
      return null;
    }

    const { leftDeg, rightDeg } = pair;
    if (!Number.isFinite(leftDeg) || !Number.isFinite(rightDeg)) {
      this.candidateSide = null;
      this.candidateSinceMs = null;
      return null;
    }

    const oppositeSide: 'left' | 'right' = currentSide === 'left' ? 'right' : 'left';
    const currentDeg = currentSide === 'left' ? leftDeg : rightDeg;
    const oppositeDeg = oppositeSide === 'left' ? leftDeg : rightDeg;
    const leadDeg = oppositeDeg - currentDeg;

    if (leadDeg >= AUTO_SIDE_LEAD_THRESHOLD_DEG) {
      if (
        this.candidateSide !== oppositeSide ||
        this.candidateSinceMs === null ||
        nowMs < this.candidateSinceMs
      ) {
        this.candidateSide = oppositeSide;
        this.candidateSinceMs = nowMs;
      } else if (nowMs - this.candidateSinceMs >= AUTO_SIDE_HOLD_MS) {
        this.lastSwitchMs = nowMs;
        this.candidateSide = null;
        this.candidateSinceMs = null;
        return oppositeSide;
      }
    } else {
      this.candidateSide = null;
      this.candidateSinceMs = null;
    }

    return null;
  }

  reset(): void {
    this.candidateSide = null;
    this.candidateSinceMs = null;
    this.lastSwitchMs = null;
  }

  private extractLeftRightAngles(
    protocolId: string,
    currentSide: 'left' | 'right',
    result: ProcessPoseResult | null | undefined,
    overlay?: OverlaySnapshot | null,
  ): { leftDeg: number; rightDeg: number } | null {
    if (!result) return null;

    // Fast-path WASM (`process_pose_fast`) omits `joint_angles` and `solved_landmarks`.
    const ja = result.joint_angles as AnatomicalJointAngles | undefined;
    const solvedLm = result.solved_landmarks as readonly Landmark3D[] | undefined;
    const overlayLm = overlay?.pose?.imageLandmarks;

    const isHipAbduction =
      protocolId === 'ortho_hip_abduction' || protocolId.includes('hip_abduction');
    const isKneeExtension =
      protocolId === 'ortho_seated_knee_extension' ||
      (protocolId.includes('knee') && protocolId.includes('extension'));
    const isKneeOther = !isKneeExtension && protocolId.includes('knee');
    const isShoulderAbduction =
      protocolId === 'ortho_shoulder_abduction' ||
      (protocolId.includes('shoulder') && protocolId.includes('abduction'));
    const isShoulderFlexion =
      protocolId === 'ortho_shoulder_flexion' ||
      protocolId === 'neuro_reaching_smoothness' ||
      (protocolId.includes('shoulder') && protocolId.includes('flexion')) ||
      protocolId.includes('reaching');

    // 1. Prefer full WASM `joint_angles` when available (non-hip protocols).
    if (ja && !isHipAbduction) {
      if (isShoulderAbduction) {
        return {
          leftDeg: ja.left_shoulder_abduction_deg,
          rightDeg: ja.right_shoulder_abduction_deg,
        };
      }
      if (isShoulderFlexion) {
        return {
          leftDeg: ja.left_shoulder_flexion_deg,
          rightDeg: ja.right_shoulder_flexion_deg,
        };
      }
      if (isKneeExtension) {
        // WASM AnatomicalJointAngles reports knee flexion (0 deg = straight, ~90 deg = seated).
        // Convert to extension (180 - flexion) so the actively extending leg leads with a higher angle.
        return {
          leftDeg: 180 - ja.left_knee_flexion_deg,
          rightDeg: 180 - ja.right_knee_flexion_deg,
        };
      }
      if (isKneeOther) {
        return {
          leftDeg: ja.left_knee_flexion_deg,
          rightDeg: ja.right_knee_flexion_deg,
        };
      }
      // Generic upper-body bilateral fallback
      return {
        leftDeg: Math.max(ja.left_shoulder_abduction_deg, ja.left_shoulder_flexion_deg),
        rightDeg: Math.max(ja.right_shoulder_abduction_deg, ja.right_shoulder_flexion_deg),
      };
    }

    // 2. Landmark fallback (required for hip abduction and `process_pose_fast` fast-path).
    const fromSolved = this.extractLeftRightFromLandmarks(
      isHipAbduction,
      isKneeExtension,
      isKneeOther,
      solvedLm,
    );
    if (fromSolved) return fromSolved;

    const fromOverlay = this.extractLeftRightFromLandmarks(
      isHipAbduction,
      isKneeExtension,
      isKneeOther,
      overlayLm,
    );
    if (fromOverlay) return fromOverlay;

    // 3. Final fallback: WASM telemetry `primary_angle_deg` vs `secondary_angle_deg`
    // (for bilateral protocols, `secondary_angle_deg` is the opposite limb's angle).
    const telemetry = result.telemetry;
    if (
      telemetry &&
      telemetry.secondary_angle_deg !== null &&
      Number.isFinite(telemetry.primary_angle_deg) &&
      Number.isFinite(telemetry.secondary_angle_deg)
    ) {
      return currentSide === 'left'
        ? { leftDeg: telemetry.primary_angle_deg, rightDeg: telemetry.secondary_angle_deg }
        : { leftDeg: telemetry.secondary_angle_deg, rightDeg: telemetry.primary_angle_deg };
    }

    return null;
  }

  private extractLeftRightFromLandmarks(
    isHipAbduction: boolean,
    isKneeExtension: boolean,
    isKneeOther: boolean,
    landmarks: readonly (Landmark3D | OverlayPoseLandmark)[] | undefined,
  ): { leftDeg: number; rightDeg: number } | null {
    if (!landmarks || landmarks.length === 0) return null;

    if (isHipAbduction) {
      const leftHip = computeHipAbductionDegFromLandmarks(landmarks, 11, 23, 25);
      const rightHip = computeHipAbductionDegFromLandmarks(landmarks, 12, 24, 26);
      if (Number.isFinite(leftHip) && Number.isFinite(rightHip)) {
        return { leftDeg: leftHip, rightDeg: rightHip };
      }
      return null;
    }

    if (isKneeExtension || isKneeOther) {
      const leftExt = computeKneeExtensionDegFromLandmarks(landmarks, 23, 25, 27);
      const rightExt = computeKneeExtensionDegFromLandmarks(landmarks, 24, 26, 28);
      if (Number.isFinite(leftExt) && Number.isFinite(rightExt)) {
        return isKneeExtension
          ? { leftDeg: leftExt, rightDeg: rightExt }
          : { leftDeg: 180 - leftExt, rightDeg: 180 - rightExt };
      }
      return null;
    }

    // Upper-body shoulder abduction / flexion / reaching fallback
    const leftSh = computeShoulderElevationDegFromLandmarks(landmarks, 11, 13, 15, 23);
    const rightSh = computeShoulderElevationDegFromLandmarks(landmarks, 12, 14, 16, 24);
    if (Number.isFinite(leftSh) && Number.isFinite(rightSh)) {
      return { leftDeg: leftSh, rightDeg: rightSh };
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// 3. RepFeedbackCoach
// ---------------------------------------------------------------------------

export interface RepAttemptDiagnosis {
  code: 'short_rom' | 'short_hold' | 'too_fast';
  message: string;
  shortPill: string;
}

export interface RepFeedbackUpdateParams {
  fsmState: string;
  angleDeg: number;
  targetDeg: number;
  restDeg: number;
  holdProgress: number;
  minRepMs: number;
  completedRep: boolean;
  nowMs: number;
}

const FEEDBACK_COOLDOWN_MS = 4000;
const ATTEMPT_LIFT_DELTA_DEG = 15;
const SHORT_ROM_TOLERANCE_DEG = 10;
const MIN_HOLD_PROGRESS_THRESHOLD = 0.85;

export class RepFeedbackCoach {
  private attemptActive = false;
  private attemptStartMs = 0;
  private peakAngleDeg = 0;
  private maxHoldProgress = 0;
  private attemptCompleted = false;
  private lastFeedbackMs: number | null = null;

  update(params: RepFeedbackUpdateParams): RepAttemptDiagnosis | null {
    const {
      fsmState,
      angleDeg,
      targetDeg,
      restDeg,
      holdProgress,
      minRepMs,
      completedRep,
      nowMs,
    } = params;

    if (
      !Number.isFinite(angleDeg) ||
      !Number.isFinite(targetDeg) ||
      !Number.isFinite(restDeg) ||
      !Number.isFinite(nowMs) ||
      targetDeg <= restDeg
    ) {
      return null;
    }

    const safeHold = Number.isFinite(holdProgress) ? clamp01(holdProgress) : 0;

    if (completedRep) {
      this.attemptCompleted = true;
    }

    const isIdle = fsmState === 'idle';
    const liftedAboveThreshold = angleDeg > restDeg + ATTEMPT_LIFT_DELTA_DEG;

    if (!isIdle) {
      if (!this.attemptActive && liftedAboveThreshold) {
        this.attemptActive = true;
        this.attemptStartMs = nowMs;
        this.peakAngleDeg = angleDeg;
        this.maxHoldProgress = safeHold;
        this.attemptCompleted = completedRep;
      } else if (this.attemptActive) {
        if (angleDeg > this.peakAngleDeg) this.peakAngleDeg = angleDeg;
        if (safeHold > this.maxHoldProgress) this.maxHoldProgress = safeHold;
      }
      return null;
    }

    // Returned to idle: if no active attempt was underway, nothing to diagnose.
    if (!this.attemptActive) {
      this.attemptCompleted = false;
      return null;
    }

    // Capture attempt metrics and immediately clear attempt state.
    const wasCompleted = this.attemptCompleted || completedRep;
    const peak = Math.max(this.peakAngleDeg, angleDeg);
    const maxHold = Math.max(this.maxHoldProgress, safeHold);
    const durationMs = Math.max(0, nowMs - this.attemptStartMs);

    this.attemptActive = false;
    this.attemptStartMs = 0;
    this.peakAngleDeg = 0;
    this.maxHoldProgress = 0;
    this.attemptCompleted = false;

    if (wasCompleted) {
      return null;
    }

    if (this.lastFeedbackMs !== null) {
      if (nowMs < this.lastFeedbackMs) {
        this.lastFeedbackMs = null;
      } else if (nowMs - this.lastFeedbackMs < FEEDBACK_COOLDOWN_MS) {
        return null;
      }
    }

    if (peak < targetDeg - SHORT_ROM_TOLERANCE_DEG) {
      this.lastFeedbackMs = nowMs;
      return {
        code: 'short_rom',
        message: 'Almost there — lift a little closer to the glowing target.',
        shortPill: 'Lift slightly higher',
      };
    }

    if (maxHold < MIN_HOLD_PROGRESS_THRESHOLD) {
      this.lastFeedbackMs = nowMs;
      return {
        code: 'short_hold',
        message: 'Great height — hold steady at the top just a touch longer.',
        shortPill: 'Hold a touch longer',
      };
    }

    if (Number.isFinite(minRepMs) && durationMs < minRepMs) {
      this.lastFeedbackMs = nowMs;
      return {
        code: 'too_fast',
        message: 'Nice reach — move a little slower so every rep counts.',
        shortPill: 'Slow down slightly',
      };
    }

    return null;
  }

  reset(): void {
    this.attemptActive = false;
    this.attemptStartMs = 0;
    this.peakAngleDeg = 0;
    this.maxHoldProgress = 0;
    this.attemptCompleted = false;
    this.lastFeedbackMs = null;
  }
}

// ---------------------------------------------------------------------------
// 4. ReactiveVelocityPacer
// ---------------------------------------------------------------------------

export interface ReactivePacerState extends VelocityPacerState {
  waitingForUser: boolean;
}

const REACTIVE_TRIGGER_DELTA_DEG = 10;

export function createReactivePacerState(): ReactivePacerState {
  return {
    phase: 'rest',
    phaseProgress: 0,
    targetAngleDeg: 0,
    sync: 'rest',
    label: 'Lift when ready',
    waitingForUser: true,
  };
}

export class ReactiveVelocityPacer {
  private active = false;
  private cycleStartMs: number | null = null;
  private needsRestRelease = false;

  /**
   * Waits patiently at rest (`waitingForUser: true`) until the user initiates
   * a lift (`actualAngleDeg >= restDeg + 10` or `fsmState === 'ascending'`),
   * then smoothly guides `concentric -> hold -> eccentric` with minimum-jerk
   * curves before returning to rest for the next rep.
   *
   * Pass a pre-allocated `out` state buffer in 60-120 FPS rAF loops for zero
   * per-frame heap allocations.
   */
  update(
    nowMs: number,
    fsm: PacerFsmSpec,
    targetDeg: number,
    actualAngleDeg: number | null,
    fsmState: string,
    out?: ReactivePacerState,
  ): ReactivePacerState {
    const dest = out ?? createReactivePacerState();
    const restDeg = Number.isFinite(fsm.rest_max_deg) ? Math.max(0, fsm.rest_max_deg) : 10;
    const peakDeg = Math.max(
      restDeg + 10,
      Number.isFinite(targetDeg) && targetDeg > 0
        ? targetDeg
        : Number.isFinite(fsm.target_deg) && fsm.target_deg > 0
          ? fsm.target_deg
          : 90,
    );
    const hasActual = actualAngleDeg !== null && Number.isFinite(actualAngleDeg);

    if (!this.active) {
      // If the previous eccentric finished while the user was still descending,
      // wait for them to drop below the lift threshold (or explicitly begin ascending).
      if (this.needsRestRelease) {
        if (fsmState === 'ascending' || !hasActual || actualAngleDeg < restDeg + REACTIVE_TRIGGER_DELTA_DEG) {
          this.needsRestRelease = false;
        }
      }

      const userStarted =
        !this.needsRestRelease &&
        (fsmState === 'ascending' ||
          (hasActual && actualAngleDeg >= restDeg + REACTIVE_TRIGGER_DELTA_DEG));

      if (!userStarted) {
        dest.phase = 'rest';
        dest.phaseProgress = 0;
        dest.targetAngleDeg = restDeg;
        dest.sync = 'rest';
        dest.label = 'Lift when ready';
        dest.waitingForUser = true;
        return dest;
      }

      this.active = true;
      this.cycleStartMs = Number.isFinite(nowMs) ? nowMs : 0;
    }

    const concS = Math.max(0.8, fsm.target_concentric_s || 2.0);
    const holdS = Math.max(0.3, (fsm.hold_ms || 1500) / 1000);
    const eccS = Math.max(1.0, fsm.target_eccentric_s || 2.5);
    const totalCycleS = concS + holdS + eccS;

    const startMs = this.cycleStartMs ?? nowMs;
    const elapsedS = Number.isFinite(nowMs) ? Math.max(0, (nowMs - startMs) / 1000) : 0;

    if (elapsedS >= totalCycleS) {
      this.active = false;
      this.cycleStartMs = null;
      if (hasActual && actualAngleDeg >= restDeg + REACTIVE_TRIGGER_DELTA_DEG && fsmState !== 'ascending') {
        this.needsRestRelease = true;
      }
      dest.phase = 'rest';
      dest.phaseProgress = 0;
      dest.targetAngleDeg = restDeg;
      dest.sync = 'rest';
      dest.label = 'Lift when ready';
      dest.waitingForUser = true;
      return dest;
    }

    let phase: PacerPhase = 'concentric';
    let phaseProgress = 0;
    let frac = 0;

    if (elapsedS < concS) {
      phase = 'concentric';
      phaseProgress = clamp01(elapsedS / concS);
      frac = minJerk(phaseProgress);
    } else if (elapsedS < concS + holdS) {
      phase = 'hold';
      phaseProgress = clamp01((elapsedS - concS) / holdS);
      frac = 1;
    } else {
      phase = 'eccentric';
      phaseProgress = clamp01((elapsedS - concS - holdS) / eccS);
      frac = 1 - minJerk(phaseProgress);
    }

    const targetAngleDeg = restDeg + (peakDeg - restDeg) * frac;

    let sync: PacerSync = 'on_pace';
    let label = 'Lift · In sync';

    if (phase === 'concentric') {
      if (hasActual && actualAngleDeg > targetAngleDeg + 18) {
        sync = 'too_fast';
        label = 'Slow the lift';
      } else if (hasActual && actualAngleDeg < targetAngleDeg - 24) {
        sync = 'behind';
        label = 'Lift smoothly';
      } else {
        sync = 'on_pace';
        label = 'Lift · In sync';
      }
    } else if (phase === 'hold') {
      sync =
        fsmState === 'holding' || (hasActual && actualAngleDeg >= peakDeg - 15)
          ? 'hold_steady'
          : 'behind';
      label = sync === 'hold_steady' ? 'Hold steady' : 'Reach & hold';
    } else {
      if (hasActual && actualAngleDeg < targetAngleDeg - 18) {
        sync = 'eccentric_rush';
        label = 'Control descent';
      } else {
        sync = 'on_pace';
        label = 'Lower slowly';
      }
    }

    dest.phase = phase;
    dest.phaseProgress = phaseProgress;
    dest.targetAngleDeg = targetAngleDeg;
    dest.sync = sync;
    dest.label = label;
    dest.waitingForUser = false;
    return dest;
  }

  reset(): void {
    this.active = false;
    this.cycleStartMs = null;
    this.needsRestRelease = false;
  }
}

// ---------------------------------------------------------------------------
// 5. FineMotorRepBridge
// ---------------------------------------------------------------------------

export interface FineMotorRepUpdate {
  completedRep: boolean;
  phase: 'ascending' | 'holding' | 'descending' | 'idle';
  progress01: number;
  label: string;
}

const OPPOSITION_TAPS_PER_REP = 4;
const GRIP_CLOSED_CURL_DEG = 135;
const GRIP_OPEN_CURL_DEG = 65;
const GRIP_MIN_CYCLE_MS = 600;
const OPPOSITION_NEXT_FINGER_LABELS: readonly string[] = [
  'Tap thumb to index finger',
  'Tap 1/4 — next: middle finger',
  'Tap 2/4 — next: ring finger',
  'Tap 3/4 — next: pinky finger',
];

function computeAverageFingerCurlDeg(hand: ProcessHandResult): number {
  const curls = hand.curls;
  if (!curls || curls.length === 0) return Number.NaN;

  // WASM returns 5 digits: [Thumb, Index, Middle, Ring, Pinky].
  // Average Index..Pinky (indices 1..4) when all 5 digits are present so a relaxed
  // thumb does not suppress a true closed-fist grip; otherwise average all provided digits.
  const startIdx = curls.length >= 5 ? 1 : 0;
  const endIdx = curls.length >= 5 ? 5 : curls.length;
  let sum = 0;
  let count = 0;
  for (let i = startIdx; i < endIdx; i += 1) {
    const f = curls[i];
    if (!f) continue;
    const total = f.mcp_deg + f.pip_deg + f.dip_deg;
    if (Number.isFinite(total)) {
      sum += total;
      count += 1;
    }
  }
  return count > 0 ? sum / count : Number.NaN;
}

export class FineMotorRepBridge {
  private lastProtocolId: string | null = null;
  private lastHandSeenMs: number | null = null;

  // Thumb opposition state
  private lastCountedCorrectTaps = 0;
  private lastCountedTotalTaps = 0;

  // Grip extension state
  private gripState: 'idle' | 'closing' | 'closed' | 'opening' = 'idle';
  private gripCycleStartMs: number | null = null;

  update(
    protocolId: string,
    hand: ProcessHandResult | null,
    nowMs: number,
  ): FineMotorRepUpdate {
    if (this.lastProtocolId !== null && this.lastProtocolId !== protocolId) {
      this.reset();
    }
    this.lastProtocolId = protocolId;

    if (!hand) {
      if (
        this.lastHandSeenMs !== null &&
        Number.isFinite(nowMs) &&
        nowMs - this.lastHandSeenMs > 1500
      ) {
        this.reset();
      }
      return {
        completedRep: false,
        phase: 'idle',
        progress01: 0,
        label:
          protocolId === 'hand_grip_extension'
            ? 'Show your open hand in view'
            : 'Show your hand to begin tapping',
      };
    }

    if (Number.isFinite(nowMs)) {
      this.lastHandSeenMs = nowMs;
    }

    if (protocolId === 'hand_thumb_opposition') {
      return this.updateThumbOpposition(hand);
    }

    if (protocolId === 'hand_grip_extension') {
      return this.updateGripExtension(hand, nowMs);
    }

    return {
      completedRep: false,
      phase: 'idle',
      progress01: 0,
      label: 'Ready',
    };
  }

  reset(): void {
    this.lastHandSeenMs = null;
    this.lastCountedCorrectTaps = 0;
    this.lastCountedTotalTaps = 0;
    this.gripState = 'idle';
    this.gripCycleStartMs = null;
  }

  private updateThumbOpposition(hand: ProcessHandResult): FineMotorRepUpdate {
    const summary = hand.opposition_summary;
    const curCorrect = Math.max(0, Math.floor(summary.correct_sequence_taps || 0));
    const curTotal = Math.max(0, Math.floor(summary.tap_count || 0));

    // Handle WASM reset where cumulative counters drop backwards.
    if (curCorrect < this.lastCountedCorrectTaps) {
      this.lastCountedCorrectTaps = 0;
    }
    if (curTotal < this.lastCountedTotalTaps) {
      this.lastCountedTotalTaps = 0;
    }

    const deltaCorrect = curCorrect - this.lastCountedCorrectTaps;

    if (deltaCorrect >= OPPOSITION_TAPS_PER_REP) {
      this.lastCountedCorrectTaps = curCorrect;
      this.lastCountedTotalTaps = curTotal;
      return {
        completedRep: true,
        phase: 'idle',
        progress01: 1,
        label: 'Opposition cycle complete!',
      };
    }

    if (deltaCorrect <= 0) {
      return {
        completedRep: false,
        phase: 'idle',
        progress01: 0,
        label: OPPOSITION_NEXT_FINGER_LABELS[0]!,
      };
    }

    const clampedIdx = Math.min(OPPOSITION_NEXT_FINGER_LABELS.length - 1, deltaCorrect);
    return {
      completedRep: false,
      phase: 'ascending',
      progress01: clamp01(deltaCorrect / OPPOSITION_TAPS_PER_REP),
      label: OPPOSITION_NEXT_FINGER_LABELS[clampedIdx]!,
    };
  }

  private updateGripExtension(hand: ProcessHandResult, nowMs: number): FineMotorRepUpdate {
    const avgCurlDeg = computeAverageFingerCurlDeg(hand);
    if (!Number.isFinite(avgCurlDeg)) {
      return {
        completedRep: false,
        phase: 'idle',
        progress01: 0,
        label: 'Show your open hand in view',
      };
    }

    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    const span = GRIP_CLOSED_CURL_DEG - GRIP_OPEN_CURL_DEG;

    if (this.gripState === 'idle') {
      if (avgCurlDeg > GRIP_CLOSED_CURL_DEG) {
        this.gripState = 'closed';
        this.gripCycleStartMs = safeNow;
        return {
          completedRep: false,
          phase: 'holding',
          progress01: 1,
          label: 'Hold gently, then spread fingers wide',
        };
      }
      if (avgCurlDeg >= GRIP_OPEN_CURL_DEG) {
        this.gripState = 'closing';
        this.gripCycleStartMs = safeNow;
        return {
          completedRep: false,
          phase: 'ascending',
          progress01: clamp01((avgCurlDeg - GRIP_OPEN_CURL_DEG) / span),
          label: 'Curl fingers into a soft fist',
        };
      }
      return {
        completedRep: false,
        phase: 'idle',
        progress01: 0,
        label: 'Curl fingers gently into a fist',
      };
    }

    if (this.gripState === 'closing') {
      if (avgCurlDeg > GRIP_CLOSED_CURL_DEG) {
        this.gripState = 'closed';
        return {
          completedRep: false,
          phase: 'holding',
          progress01: 1,
          label: 'Hold gently, then spread fingers wide',
        };
      }
      if (avgCurlDeg < GRIP_OPEN_CURL_DEG) {
        this.gripState = 'idle';
        this.gripCycleStartMs = null;
        return {
          completedRep: false,
          phase: 'idle',
          progress01: 0,
          label: 'Curl fingers gently into a fist',
        };
      }
      return {
        completedRep: false,
        phase: 'ascending',
        progress01: clamp01((avgCurlDeg - GRIP_OPEN_CURL_DEG) / span),
        label: 'Curl fingers into a soft fist',
      };
    }

    // States: 'closed' or 'opening'
    if (avgCurlDeg < GRIP_OPEN_CURL_DEG) {
      const elapsedMs =
        this.gripCycleStartMs !== null ? Math.max(0, safeNow - this.gripCycleStartMs) : 0;
      this.gripState = 'idle';
      this.gripCycleStartMs = null;

      if (elapsedMs >= GRIP_MIN_CYCLE_MS) {
        return {
          completedRep: true,
          phase: 'idle',
          progress01: 1,
          label: 'Full grip cycle complete!',
        };
      }
      return {
        completedRep: false,
        phase: 'idle',
        progress01: 0,
        label: 'Squeeze and open a little slower',
      };
    }

    if (avgCurlDeg > GRIP_CLOSED_CURL_DEG) {
      this.gripState = 'closed';
      return {
        completedRep: false,
        phase: 'holding',
        progress01: 1,
        label: 'Hold gently, then spread fingers wide',
      };
    }

    this.gripState = 'opening';
    return {
      completedRep: false,
      phase: 'descending',
      progress01: clamp01((GRIP_CLOSED_CURL_DEG - avgCurlDeg) / span),
      label: 'Spread fingers wide',
    };
  }
}

// ---------------------------------------------------------------------------
// 6. evaluateSmartFramingReadiness
// ---------------------------------------------------------------------------

export interface SmartFramingReadinessResult {
  isReady: boolean;
  guidanceText: string;
  detectedSeated: boolean;
}

const SEATED_SHOULDER_MIN_VIS = 0.55;
const SEATED_HIP_OCCLUDED_VIS = 0.45;
const SEATED_EXPLICIT_SHOULDER_MIN_VIS = 0.45;
const SEATED_ELBOW_MIN_VIS = 0.35;

export function evaluateSmartFramingReadiness(
  modality: VisionModality,
  output: VisionFrameOutput | null,
  postureMode: PostureSupportMode,
  protocolId?: string,
  mirrored = true,
): SmartFramingReadinessResult {
  if (!output) {
    return {
      isReady: false,
      guidanceText:
        modality === 'fine_motor'
          ? 'Bring your open hand into view'
          : postureMode === 'seated_desk'
            ? 'Sit comfortably so your shoulders and arms show in frame'
            : 'Step into the camera view',
      detectedSeated: postureMode === 'seated_desk',
    };
  }

  if (modality === 'fine_motor') {
    const hasHand = output.overlay.hands.length > 0;
    return hasHand
      ? {
          isReady: true,
          guidanceText: 'Hand in view — hold still',
          detectedSeated: postureMode === 'seated_desk',
        }
      : {
          isReady: false,
          guidanceText: 'Hold your open palm inside the guide',
          detectedSeated: postureMode === 'seated_desk',
        };
  }

  const pose = output.overlay.pose;
  if (!pose || pose.imageLandmarks.length < 13) {
    return {
      isReady: false,
      guidanceText:
        postureMode === 'seated_desk'
          ? 'Center your upper body in the camera view'
          : 'Step into the outline so your shoulders are visible',
      detectedSeated: postureMode === 'seated_desk',
    };
  }

  const lm = pose.imageLandmarks;
  const lSh = lm[11];
  const rSh = lm[12];
  const lShVis = lSh?.visibility ?? 0;
  const rShVis = rSh?.visibility ?? 0;

  const lHipVis = lm[23]?.visibility ?? 0;
  const rHipVis = lm[24]?.visibility ?? 0;

  const isLowerBodyDrill =
    modality === 'balance' ||
    protocolId === 'balance_sit_to_stand' ||
    protocolId === 'ortho_hip_abduction' ||
    protocolId === 'ortho_seated_knee_extension';

  const shouldersClear = lShVis >= SEATED_SHOULDER_MIN_VIS && rShVis >= SEATED_SHOULDER_MIN_VIS;
  const hipsOccluded = lHipVis < SEATED_HIP_OCCLUDED_VIS && rHipVis < SEATED_HIP_OCCLUDED_VIS;

  const detectedSeated =
    postureMode === 'seated_desk'
      ? true
      : postureMode === 'standing'
        ? false
        : !isLowerBodyDrill && shouldersClear && hipsOccluded;

  const useSeatedRules = postureMode === 'seated_desk' || detectedSeated;

  if (!lSh || !rSh || lShVis < 0.35 || rShVis < 0.35) {
    return {
      isReady: false,
      guidanceText: useSeatedRules
        ? 'Center your shoulders clearly in front of the camera'
        : 'Step back slightly so both shoulders show clearly',
      detectedSeated,
    };
  }

  const readiness = output.readiness;
  if (readiness && !readiness.lighting_ok) {
    return {
      isReady: false,
      guidanceText: 'Face a soft light so we can see you clearly',
      detectedSeated,
    };
  }

  const rawMidX = (lSh.x + rSh.x) * 0.5;
  const midX = mirrored ? 1 - rawMidX : rawMidX;
  const midY = (lSh.y + rSh.y) * 0.5;

  if (useSeatedRules) {
    if (lShVis < SEATED_EXPLICIT_SHOULDER_MIN_VIS || rShVis < SEATED_EXPLICIT_SHOULDER_MIN_VIS) {
      return {
        isReady: false,
        guidanceText: 'Center your shoulders clearly in front of the camera',
        detectedSeated,
      };
    }

    const lEl = lm[13];
    const rEl = lm[14];
    const lElVis = lEl?.visibility ?? 0;
    const rElVis = rEl?.visibility ?? 0;
    const shoulderSpanX = Math.abs(lSh.x - rSh.x);

    // Sideways sagittal view has narrow shoulder span -> require at least one clear elbow.
    // Front-facing view -> require both elbows visible so upper-limb tracking is accurate.
    const elbowsReady =
      shoulderSpanX < 0.12
        ? Math.max(lElVis, rElVis) >= SEATED_ELBOW_MIN_VIS
        : lElVis >= SEATED_ELBOW_MIN_VIS && rElVis >= SEATED_ELBOW_MIN_VIS;

    if (!elbowsReady) {
      return {
        isReady: false,
        guidanceText: 'Sit back slightly or tilt the camera so your elbows show',
        detectedSeated,
      };
    }

    if (midX < 0.25) {
      return {
        isReady: false,
        guidanceText: 'Shift slightly right to center your shoulders',
        detectedSeated,
      };
    }
    if (midX > 0.75) {
      return {
        isReady: false,
        guidanceText: 'Shift slightly left to center your shoulders',
        detectedSeated,
      };
    }
    if (midY < 0.08 || midY > 0.85) {
      return {
        isReady: false,
        guidanceText: 'Adjust camera tilt so your shoulders sit comfortably in frame',
        detectedSeated,
      };
    }

    return {
      isReady: true,
      guidanceText: 'Seated desk view ready — get ready',
      detectedSeated: true,
    };
  }

  // Standard standing / full-body readiness evaluation
  if (readiness) {
    if (!readiness.distance_ok) {
      return {
        isReady: false,
        guidanceText: 'Step back a little so your movement arc fits',
        detectedSeated: false,
      };
    }
    if (!readiness.framing_ok) {
      if (midX < 0.34) {
        return {
          isReady: false,
          guidanceText: 'Move slightly right to center yourself',
          detectedSeated: false,
        };
      }
      if (midX > 0.66) {
        return {
          isReady: false,
          guidanceText: 'Move slightly left to center yourself',
          detectedSeated: false,
        };
      }
      return {
        isReady: false,
        guidanceText: readiness.guidance[0] ?? 'Center yourself inside the guide',
        detectedSeated: false,
      };
    }
  }

  return {
    isReady: true,
    guidanceText: 'Great framing — get ready',
    detectedSeated: false,
  };
}
