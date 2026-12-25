import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WORKOUT_ROUTINES,
  completeCurrentRoutineItem,
  createRoutineProgress,
  findWorkoutRoutine,
} from '../workoutRoutines';

function loadBundledProtocolIds(): Set<string> {
  const protocolsDir = resolve(process.cwd(), 'protocols');
  const files = readdirSync(protocolsDir).filter((f) => f.endsWith('.json'));
  const ids = new Set<string>();
  for (const file of files) {
    const json = JSON.parse(readFileSync(resolve(protocolsDir, file), 'utf8')) as { id: string };
    ids.add(json.id);
  }
  return ids;
}

describe('workoutRoutines', () => {
  it('defines 4 curated routines with valid metadata and protocolIds covering all 10 bundled protocols', () => {
    const bundledProtocolIds = loadBundledProtocolIds();
    expect(bundledProtocolIds.size).toBe(10);

    expect(WORKOUT_ROUTINES).toHaveLength(4);
    expect(WORKOUT_ROUTINES.map((r) => r.id)).toEqual([
      'morning_shoulder_mobility',
      'desk_neck_hand_reset',
      'lower_body_strength_balance',
      'neuro_control_symmetry',
    ]);

    const coveredProtocols = new Set<string>();

    for (const routine of WORKOUT_ROUTINES) {
      expect(routine.title.trim().length).toBeGreaterThan(0);
      expect(routine.subtitle.trim().length).toBeGreaterThan(0);
      expect(routine.badge.trim().length).toBeGreaterThan(0);
      expect(routine.focusArea.trim().length).toBeGreaterThan(0);
      expect(typeof routine.seatedFriendly).toBe('boolean');
      expect(routine.estimatedMinutes).toBeGreaterThanOrEqual(1);
      expect(routine.items.length).toBeGreaterThanOrEqual(3);

      for (const item of routine.items) {
        expect(
          bundledProtocolIds.has(item.protocolId),
          `Unknown protocolId "${item.protocolId}" in routine "${routine.id}"`,
        ).toBe(true);
        expect(item.sets).toBeGreaterThanOrEqual(1);
        expect(item.repsPerSet).toBeGreaterThanOrEqual(1);
        expect(item.restS).toBeGreaterThanOrEqual(10);
        expect(item.transitionCue.trim().length).toBeGreaterThan(0);
        coveredProtocols.add(item.protocolId);
      }
    }

    expect(coveredProtocols.size).toBe(bundledProtocolIds.size);
    for (const protocolId of bundledProtocolIds) {
      expect(coveredProtocols.has(protocolId), `Protocol "${protocolId}" not covered by any routine`).toBe(true);
    }

    expect(findWorkoutRoutine('morning_shoulder_mobility').seatedFriendly).toBe(true);
    expect(findWorkoutRoutine('desk_neck_hand_reset').seatedFriendly).toBe(true);
    expect(findWorkoutRoutine('lower_body_strength_balance').seatedFriendly).toBe(false);
    expect(findWorkoutRoutine('neuro_control_symmetry').seatedFriendly).toBe(false);
  });

  it('finds routines by id and safely falls back to the first routine for unknown ids', () => {
    for (const routine of WORKOUT_ROUTINES) {
      expect(findWorkoutRoutine(routine.id)).toBe(routine);
    }
    expect(findWorkoutRoutine('unknown_routine_id')).toBe(WORKOUT_ROUTINES[0]);
  });

  it('advances routine session progress cleanly through every item to completion without mutating prior state', () => {
    for (const routine of WORKOUT_ROUTINES) {
      const initial = createRoutineProgress(routine);
      expect(initial.routineId).toBe(routine.id);
      expect(initial.currentItemIndex).toBe(0);
      expect(initial.completedItems).toEqual([]);

      let current = initial;
      for (let i = 0; i < routine.items.length; i += 1) {
        const expectedItem = routine.items[i]!;
        const isLast = i === routine.items.length - 1;
        const previousSnapshot = {
          currentItemIndex: current.currentItemIndex,
          completedCount: current.completedItems.length,
        };

        const step = completeCurrentRoutineItem(current, routine, {
          repsCompleted: expectedItem.sets * expectedItem.repsPerSet,
          peakRomDeg: 65 + i * 10,
        });

        // Verify immutability of prior progress object
        expect(current.currentItemIndex).toBe(previousSnapshot.currentItemIndex);
        expect(current.completedItems).toHaveLength(previousSnapshot.completedCount);

        expect(step.progress.routineId).toBe(routine.id);
        expect(step.progress.currentItemIndex).toBe(i + 1);
        expect(step.progress.completedItems).toHaveLength(i + 1);
        expect(step.progress.completedItems[i]).toEqual({
          protocolId: expectedItem.protocolId,
          repsCompleted: expectedItem.sets * expectedItem.repsPerSet,
          peakRomDeg: 65 + i * 10,
        });

        if (isLast) {
          expect(step.nextItem).toBeNull();
          expect(step.routineCompleted).toBe(true);
        } else {
          expect(step.nextItem).toEqual(routine.items[i + 1]);
          expect(step.routineCompleted).toBe(false);
        }

        current = step.progress;
      }

      // Calling complete again after completion stays safely completed without duplicating entries
      const extraStep = completeCurrentRoutineItem(current, routine, {
        repsCompleted: 5,
        peakRomDeg: 40,
      });
      expect(extraStep.routineCompleted).toBe(true);
      expect(extraStep.nextItem).toBeNull();
      expect(extraStep.progress.completedItems).toHaveLength(routine.items.length);
    }
  });
});
