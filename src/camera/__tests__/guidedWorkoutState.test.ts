import { describe, expect, it } from 'vitest';
import {
  createInitialWorkoutState,
  evaluateFramingReadiness,
  finishWorkoutEarly,
  recordCompletedRep,
  resetToPreview,
  skipFramingToActive,
  skipRestToNextSet,
  startCameraWorkout,
  startPacedTimerWorkout,
  tickFramingReadiness,
  tickNoCameraPacer,
  tickRestTimer,
} from '../guidedWorkoutState';

describe('guidedWorkoutState', () => {
  it('transitions cleanly through preview -> framing -> active -> rest -> complete', () => {
    let state = createInitialWorkoutState({ totalSets: 2, repsPerSet: 2, restDurationS: 30 });
    expect(state.stage).toBe('preview');

    state = startCameraWorkout(state);
    expect(state.stage).toBe('framing');

    // Framing countdown 3 -> 2 -> 1 -> active
    const t0 = tickFramingReadiness(state, true, 1000, 3000);
    expect(t0.startedCountdown).toBe(true);
    expect(t0.state.framingCountdownSec).toBe(3);

    const t1 = tickFramingReadiness(t0.state, true, 2100, 3000);
    expect(t1.state.framingCountdownSec).toBe(2);

    // Leaving frame resets countdown cleanly
    const lost = tickFramingReadiness(t1.state, false, 2400, 3000);
    expect(lost.state.framingCountdownSec).toBeNull();
    expect(lost.state.framingReadySinceMs).toBeNull();

    // Re-enter frame and complete countdown
    const re0 = tickFramingReadiness(lost.state, true, 3000, 3000);
    const done = tickFramingReadiness(re0.state, true, 6000, 3000);
    expect(done.completedCountdown).toBe(true);
    expect(done.state.stage).toBe('active');
    state = done.state;

    // Set 1 reps -> enters rest
    const r1 = recordCompletedRep(state);
    expect(r1.setCompleted).toBe(false);
    expect(r1.state.repInSet).toBe(1);

    const r2 = recordCompletedRep(r1.state);
    expect(r2.setCompleted).toBe(true);
    expect(r2.workoutCompleted).toBe(false);
    expect(r2.state.stage).toBe('rest');
    expect(r2.state.restRemainingS).toBe(30);

    // Rest countdown fires 10s warning once then advances to set 2
    const rest1 = tickRestTimer(r2.state, 20.5);
    expect(rest1.tenSecWarning).toBe(true);
    const rest2 = tickRestTimer(rest1.state, 2);
    expect(rest2.tenSecWarning).toBe(false);
    const rest3 = tickRestTimer(rest2.state, 8);
    expect(rest3.restFinished).toBe(true);
    expect(rest3.state.stage).toBe('active');
    expect(rest3.state.currentSet).toBe(2);
    expect(rest3.state.repInSet).toBe(0);

    // Set 2 reps -> completes workout
    const r3 = recordCompletedRep(rest3.state);
    const r4 = recordCompletedRep(r3.state);
    expect(r4.workoutCompleted).toBe(true);
    expect(r4.state.stage).toBe('complete');
    expect(r4.state.totalRepsCompleted).toBe(4);
  });

  it('supports skipFramingToActive, skipRestToNextSet, finishWorkoutEarly, and resetToPreview', () => {
    const start = startCameraWorkout(
      createInitialWorkoutState({ totalSets: 2, repsPerSet: 1, restDurationS: 45 }),
    );
    const skipped = skipFramingToActive(start);
    expect(skipped.stage).toBe('active');

    const resting = recordCompletedRep(skipped).state;
    expect(resting.stage).toBe('rest');

    const set2 = skipRestToNextSet(resting);
    expect(set2.stage).toBe('active');
    expect(set2.currentSet).toBe(2);

    const early = finishWorkoutEarly(set2);
    expect(early.stage).toBe('complete');

    const reset = resetToPreview(early);
    expect(reset.stage).toBe('preview');
    expect(reset.totalRepsCompleted).toBe(0);
  });

  it('drives the no-camera paced timer accurately from FSM timings', () => {
    const fsm = {
      target_concentric_s: 1.0,
      hold_ms: 500,
      target_eccentric_s: 1.0,
      rest_between_reps_s: 0.5,
    };

    let state = startPacedTimerWorkout(
      createInitialWorkoutState({ totalSets: 1, repsPerSet: 1, restDurationS: 30 }),
    );

    const p1 = tickNoCameraPacer(state, 1.0, fsm);
    expect(p1.phaseChanged).toBe(true);
    expect(p1.state.pacerPhase).toBe('holding');

    const p2 = tickNoCameraPacer(p1.state, 0.5, fsm);
    expect(p2.state.pacerPhase).toBe('descending');

    const p3 = tickNoCameraPacer(p2.state, 1.0, fsm);
    expect(p3.state.pacerPhase).toBe('rest');

    const p4 = tickNoCameraPacer(p3.state, 0.5, fsm);
    expect(p4.repCompleted).toBe(true);
    expect(p4.workoutCompleted).toBe(true);
    expect(p4.state.stage).toBe('complete');
  });

  it('evaluates framing readiness gracefully with null output', () => {
    expect(evaluateFramingReadiness('full_body', null).isReady).toBe(false);
    expect(evaluateFramingReadiness('fine_motor', null).isReady).toBe(false);
  });
});
