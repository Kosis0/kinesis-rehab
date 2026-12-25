/**
 * Deterministic minimum-jerk Velocity Pacer Ghost calculator.
 * Drives both the 60–120 FPS Canvas2D ghost reference limb and the 10-Foot HUD
 * cadence badge with zero per-frame heap allocations when passing an `out` buffer.
 */

export type PacerPhase = 'concentric' | 'hold' | 'eccentric' | 'rest';

export type PacerSync =
  | 'on_pace'
  | 'too_fast'
  | 'eccentric_rush'
  | 'behind'
  | 'hold_steady'
  | 'rest';

export interface PacerFsmSpec {
  rest_max_deg: number;
  target_deg: number;
  hold_ms: number;
  target_concentric_s: number;
  target_eccentric_s: number;
}

export interface VelocityPacerState {
  phase: PacerPhase;
  phaseProgress: number;
  targetAngleDeg: number;
  sync: PacerSync;
  label: string;
}

const DEFAULT_REST_S = 1.2;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function minJerk(u: number): number {
  const t = clamp01(u);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

export function createVelocityPacerState(): VelocityPacerState {
  return {
    phase: 'rest',
    phaseProgress: 0,
    targetAngleDeg: 0,
    sync: 'rest',
    label: 'Reset',
  };
}

export function evaluateVelocityPacer(
  elapsedS: number,
  fsm: PacerFsmSpec,
  targetDegOverride: number,
  actualAngleDeg: number | null,
  actualFsmState: string,
  out: VelocityPacerState = createVelocityPacerState(),
): VelocityPacerState {
  const concS = Math.max(0.8, fsm.target_concentric_s || 2.0);
  const holdS = Math.max(0.3, (fsm.hold_ms || 1500) / 1000);
  const eccS = Math.max(1.0, fsm.target_eccentric_s || 2.5);
  const cycleS = concS + holdS + eccS + DEFAULT_REST_S;
  const t = ((elapsedS % cycleS) + cycleS) % cycleS;

  const restDeg = Math.max(0, fsm.rest_max_deg || 10);
  const peakDeg = Math.max(restDeg + 10, targetDegOverride || fsm.target_deg || 90);

  let phase: PacerPhase = 'rest';
  let phaseProgress = 0;
  let frac = 0;

  if (t < concS) {
    phase = 'concentric';
    phaseProgress = clamp01(t / concS);
    frac = minJerk(phaseProgress);
  } else if (t < concS + holdS) {
    phase = 'hold';
    phaseProgress = clamp01((t - concS) / holdS);
    frac = 1;
  } else if (t < concS + holdS + eccS) {
    phase = 'eccentric';
    phaseProgress = clamp01((t - concS - holdS) / eccS);
    frac = 1 - minJerk(phaseProgress);
  } else {
    phase = 'rest';
    phaseProgress = clamp01((t - concS - holdS - eccS) / DEFAULT_REST_S);
    frac = 0;
  }

  const targetAngleDeg = restDeg + (peakDeg - restDeg) * frac;

  let sync: PacerSync = 'rest';
  let label = 'Breathe & reset';

  if (phase === 'concentric') {
    if (actualAngleDeg !== null && actualAngleDeg > targetAngleDeg + 18) {
      sync = 'too_fast';
      label = 'Slow the lift';
    } else if (actualAngleDeg !== null && actualAngleDeg < targetAngleDeg - 24) {
      sync = 'behind';
      label = 'Lift smoothly';
    } else {
      sync = 'on_pace';
      label = 'Lift · In sync';
    }
  } else if (phase === 'hold') {
    sync = actualFsmState === 'holding' || (actualAngleDeg !== null && actualAngleDeg >= peakDeg - 15)
      ? 'hold_steady'
      : 'behind';
    label = sync === 'hold_steady' ? 'Hold steady' : 'Reach & hold';
  } else if (phase === 'eccentric') {
    if (actualAngleDeg !== null && actualAngleDeg < targetAngleDeg - 18) {
      sync = 'eccentric_rush';
      label = 'Control descent';
    } else {
      sync = 'on_pace';
      label = 'Lower slowly';
    }
  }

  out.phase = phase;
  out.phaseProgress = phaseProgress;
  out.targetAngleDeg = targetAngleDeg;
  out.sync = sync;
  out.label = label;
  return out;
}
