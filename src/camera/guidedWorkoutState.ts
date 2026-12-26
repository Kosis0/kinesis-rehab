import type { VisionFrameOutput, VisionModality } from '../vision/types';

export type WorkoutStage = 'preview' | 'framing' | 'active' | 'rest' | 'complete';

export type WorkoutInputMode = 'camera' | 'virtual' | 'paced_timer';

export type PacerRepPhase = 'ascending' | 'holding' | 'descending' | 'rest';

export interface PacerFsmTiming {
  target_concentric_s: number;
  hold_ms: number;
  target_eccentric_s: number;
  rest_between_reps_s?: number;
}

export interface GuidedWorkoutState {
  stage: WorkoutStage;
  inputMode: WorkoutInputMode;
  currentSet: number;
  totalSets: number;
  repInSet: number;
  repsPerSet: number;
  totalRepsCompleted: number;
  restDurationS: number;
  restRemainingS: number;
  tenSecWarningFired: boolean;
  framingReadySinceMs: number | null;
  framingCountdownSec: number | null;
  pacerPhase: PacerRepPhase;
  pacerPhaseElapsedS: number;
  pacerPhaseProgress: number;
}

export interface InitialWorkoutConfig {
  totalSets: number;
  repsPerSet: number;
  restDurationS: number;
}

export function createInitialWorkoutState(config: InitialWorkoutConfig): GuidedWorkoutState {
  const totalSets = Math.max(1, Math.round(config.totalSets));
  const repsPerSet = Math.max(1, Math.round(config.repsPerSet));
  const restDurationS = Math.max(5, Math.round(config.restDurationS));
  return {
    stage: 'preview',
    inputMode: 'camera',
    currentSet: 1,
    totalSets,
    repInSet: 0,
    repsPerSet,
    totalRepsCompleted: 0,
    restDurationS,
    restRemainingS: restDurationS,
    tenSecWarningFired: false,
    framingReadySinceMs: null,
    framingCountdownSec: null,
    pacerPhase: 'ascending',
    pacerPhaseElapsedS: 0,
    pacerPhaseProgress: 0,
  };
}

export function startCameraWorkout(state: GuidedWorkoutState): GuidedWorkoutState {
  return {
    ...createInitialWorkoutState({
      totalSets: state.totalSets,
      repsPerSet: state.repsPerSet,
      restDurationS: state.restDurationS,
    }),
    stage: 'framing',
    inputMode: 'camera',
  };
}

export function startVirtualWorkout(state: GuidedWorkoutState): GuidedWorkoutState {
  return {
    ...createInitialWorkoutState({
      totalSets: state.totalSets,
      repsPerSet: state.repsPerSet,
      restDurationS: state.restDurationS,
    }),
    stage: 'active',
    inputMode: 'virtual',
  };
}

export function startPacedTimerWorkout(state: GuidedWorkoutState): GuidedWorkoutState {
  return {
    ...createInitialWorkoutState({
      totalSets: state.totalSets,
      repsPerSet: state.repsPerSet,
      restDurationS: state.restDurationS,
    }),
    stage: 'active',
    inputMode: 'paced_timer',
  };
}

export function skipFramingToActive(state: GuidedWorkoutState): GuidedWorkoutState {
  if (state.stage !== 'framing') return state;
  return {
    ...state,
    stage: 'active',
    framingReadySinceMs: null,
    framingCountdownSec: null,
  };
}

export function evaluateFramingReadiness(
  modality: VisionModality,
  output: VisionFrameOutput | null,
  mirrored = true,
): { isReady: boolean; guidanceText: string } {
  if (!output) {
    return {
      isReady: false,
      guidanceText:
        modality === 'fine_motor'
          ? 'Bring your open hand into view'
          : 'Step into the camera view',
    };
  }

  if (modality === 'fine_motor') {
    const hasHand = output.overlay.hands.length > 0;
    return hasHand
      ? { isReady: true, guidanceText: 'Hand in view — hold still' }
      : { isReady: false, guidanceText: 'Hold your open palm inside the guide' };
  }

  const pose = output.overlay.pose;
  if (!pose || pose.imageLandmarks.length < 13) {
    return {
      isReady: false,
      guidanceText: 'Step into the outline so your shoulders are visible',
    };
  }

  const lSh = pose.imageLandmarks[11];
  const rSh = pose.imageLandmarks[12];
  if (!lSh || !rSh || lSh.visibility < 0.35 || rSh.visibility < 0.35) {
    return {
      isReady: false,
      guidanceText: 'Step back slightly so both shoulders show clearly',
    };
  }

  const readiness = output.readiness;
  if (readiness) {
    if (!readiness.lighting_ok) {
      return {
        isReady: false,
        guidanceText: 'Face a soft light so we can see you clearly',
      };
    }
    if (!readiness.distance_ok) {
      return {
        isReady: false,
        guidanceText: 'Step back a little so your movement arc fits',
      };
    }
    if (!readiness.framing_ok) {
      const rawMidX = (lSh.x + rSh.x) * 0.5;
      const midX = mirrored ? 1 - rawMidX : rawMidX;
      if (midX < 0.34) {
        return { isReady: false, guidanceText: 'Move slightly right to center yourself' };
      }
      if (midX > 0.66) {
        return { isReady: false, guidanceText: 'Move slightly left to center yourself' };
      }
      return {
        isReady: false,
        guidanceText: readiness.guidance[0] ?? 'Center yourself inside the guide',
      };
    }
  }

  return { isReady: true, guidanceText: 'Great framing — get ready' };
}

export function tickFramingReadiness(
  state: GuidedWorkoutState,
  isReady: boolean,
  nowMs: number,
  countdownDurationMs: number = 3000,
): {
  state: GuidedWorkoutState;
  startedCountdown: boolean;
  completedCountdown: boolean;
} {
  if (state.stage !== 'framing') {
    return { state, startedCountdown: false, completedCountdown: false };
  }

  if (!isReady) {
    if (state.framingReadySinceMs === null && state.framingCountdownSec === null) {
      return { state, startedCountdown: false, completedCountdown: false };
    }
    return {
      state: { ...state, framingReadySinceMs: null, framingCountdownSec: null },
      startedCountdown: false,
      completedCountdown: false,
    };
  }

  if (state.framingReadySinceMs === null) {
    const secs = Math.max(1, Math.ceil(countdownDurationMs / 1000));
    return {
      state: {
        ...state,
        framingReadySinceMs: nowMs,
        framingCountdownSec: secs,
      },
      startedCountdown: true,
      completedCountdown: false,
    };
  }

  const elapsed = Math.max(0, nowMs - state.framingReadySinceMs);
  if (elapsed >= countdownDurationMs) {
    return {
      state: {
        ...state,
        stage: 'active',
        framingReadySinceMs: null,
        framingCountdownSec: null,
      },
      startedCountdown: false,
      completedCountdown: true,
    };
  }

  const remainingSec = Math.max(1, Math.ceil((countdownDurationMs - elapsed) / 1000));
  if (remainingSec === state.framingCountdownSec) {
    return { state, startedCountdown: false, completedCountdown: false };
  }

  return {
    state: { ...state, framingCountdownSec: remainingSec },
    startedCountdown: false,
    completedCountdown: false,
  };
}

export function recordCompletedRep(state: GuidedWorkoutState): {
  state: GuidedWorkoutState;
  setCompleted: boolean;
  workoutCompleted: boolean;
} {
  if (state.stage !== 'active') {
    return { state, setCompleted: false, workoutCompleted: false };
  }

  const nextRepInSet = state.repInSet + 1;
  const nextTotal = state.totalRepsCompleted + 1;

  if (nextRepInSet >= state.repsPerSet) {
    if (state.currentSet >= state.totalSets) {
      return {
        state: {
          ...state,
          stage: 'complete',
          repInSet: state.repsPerSet,
          totalRepsCompleted: nextTotal,
        },
        setCompleted: true,
        workoutCompleted: true,
      };
    }
    return {
      state: {
        ...state,
        stage: 'rest',
        repInSet: state.repsPerSet,
        totalRepsCompleted: nextTotal,
        restRemainingS: state.restDurationS,
        tenSecWarningFired: false,
        pacerPhase: 'rest',
        pacerPhaseElapsedS: 0,
        pacerPhaseProgress: 0,
      },
      setCompleted: true,
      workoutCompleted: false,
    };
  }

  return {
    state: {
      ...state,
      repInSet: nextRepInSet,
      totalRepsCompleted: nextTotal,
    },
    setCompleted: false,
    workoutCompleted: false,
  };
}

export function tickRestTimer(
  state: GuidedWorkoutState,
  dtS: number,
): {
  state: GuidedWorkoutState;
  tenSecWarning: boolean;
  restFinished: boolean;
} {
  if (state.stage !== 'rest') {
    return { state, tenSecWarning: false, restFinished: false };
  }

  const safeDt = Math.max(0, Number.isFinite(dtS) ? dtS : 0);
  const nextRemaining = Math.max(0, state.restRemainingS - safeDt);

  if (nextRemaining <= 0) {
    return {
      state: {
        ...state,
        stage: 'active',
        currentSet: state.currentSet + 1,
        repInSet: 0,
        restRemainingS: state.restDurationS,
        tenSecWarningFired: false,
        pacerPhase: 'ascending',
        pacerPhaseElapsedS: 0,
        pacerPhaseProgress: 0,
      },
      tenSecWarning: false,
      restFinished: true,
    };
  }

  const shouldWarnTen =
    !state.tenSecWarningFired && nextRemaining <= 10 && state.restDurationS > 12;

  return {
    state: {
      ...state,
      restRemainingS: nextRemaining,
      tenSecWarningFired: state.tenSecWarningFired || shouldWarnTen,
    },
    tenSecWarning: shouldWarnTen,
    restFinished: false,
  };
}

export function skipRestToNextSet(state: GuidedWorkoutState): GuidedWorkoutState {
  if (state.stage !== 'rest') return state;
  return {
    ...state,
    stage: 'active',
    currentSet: state.currentSet + 1,
    repInSet: 0,
    restRemainingS: state.restDurationS,
    tenSecWarningFired: false,
    pacerPhase: 'ascending',
    pacerPhaseElapsedS: 0,
    pacerPhaseProgress: 0,
  };
}

export function finishWorkoutEarly(state: GuidedWorkoutState): GuidedWorkoutState {
  return {
    ...state,
    stage: 'complete',
    framingReadySinceMs: null,
    framingCountdownSec: null,
  };
}

export function resetToPreview(state: GuidedWorkoutState): GuidedWorkoutState {
  return createInitialWorkoutState({
    totalSets: state.totalSets,
    repsPerSet: state.repsPerSet,
    restDurationS: state.restDurationS,
  });
}

export function tickNoCameraPacer(
  state: GuidedWorkoutState,
  dtS: number,
  fsm: PacerFsmTiming,
): {
  state: GuidedWorkoutState;
  phaseChanged: boolean;
  repCompleted: boolean;
  setCompleted: boolean;
  workoutCompleted: boolean;
} {
  if (state.stage !== 'active' || state.inputMode !== 'paced_timer') {
    return {
      state,
      phaseChanged: false,
      repCompleted: false,
      setCompleted: false,
      workoutCompleted: false,
    };
  }

  const durations: Record<PacerRepPhase, number> = {
    ascending: Math.max(0.6, fsm.target_concentric_s || 2.0),
    holding: Math.max(0.3, (Number.isFinite(fsm.hold_ms) && fsm.hold_ms > 0 ? fsm.hold_ms : 1200) / 1000),
    descending: Math.max(0.6, fsm.target_eccentric_s || 2.0),
    rest: Math.max(0.3, fsm.rest_between_reps_s ?? 0.6),
  };

  let phase: PacerRepPhase = state.pacerPhase;
  let elapsed = state.pacerPhaseElapsedS + Math.max(0, Number.isFinite(dtS) ? dtS : 0);
  let phaseChanged = false;
  let repCompleted = false;

  const order: readonly PacerRepPhase[] = ['ascending', 'holding', 'descending', 'rest'];
  let idx = order.indexOf(phase);
  let curState = state;

  while (elapsed >= durations[phase]) {
    elapsed -= durations[phase];
    phaseChanged = true;
    idx = (idx + 1) % order.length;
    phase = order[idx]!;
    if (phase === 'ascending') {
      repCompleted = true;
      const repRes = recordCompletedRep(curState);
      curState = repRes.state;
      if (repRes.setCompleted || repRes.workoutCompleted) {
        return {
          state: {
            ...curState,
            pacerPhase: 'rest',
            pacerPhaseElapsedS: 0,
            pacerPhaseProgress: 0,
          },
          phaseChanged: true,
          repCompleted: true,
          setCompleted: repRes.setCompleted,
          workoutCompleted: repRes.workoutCompleted,
        };
      }
    }
  }

  const progress = Math.max(0, Math.min(1, elapsed / durations[phase]));
  return {
    state: {
      ...curState,
      pacerPhase: phase,
      pacerPhaseElapsedS: elapsed,
      pacerPhaseProgress: progress,
    },
    phaseChanged,
    repCompleted,
    setCompleted: false,
    workoutCompleted: false,
  };
}
