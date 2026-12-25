import { describe, expect, it, vi } from 'vitest';
import type { SpeechCueRequest } from '../types';
import { WorkoutVoiceCoach } from '../workoutVoiceCoach';

const PHASE_CUES = {
  ascent: 'Slowly raise your arm toward the glowing target.',
  hold: 'Hold steady.',
  descent: 'Lower slowly with control.',
};

function createSink() {
  const spoken: SpeechCueRequest[] = [];
  const cancelSpeech = vi.fn();
  return {
    spoken,
    cancelSpeech,
    sink: {
      speakCue: (cue: SpeechCueRequest) => {
        spoken.push(cue);
      },
      cancelSpeech,
    },
  };
}

describe('WorkoutVoiceCoach', () => {
  it('speaks full phase cues on reps 1-2 and fades on reps 3+', () => {
    const { sink, spoken } = createSink();
    const coach = new WorkoutVoiceCoach(sink, { verbosity: 'full' });

    // Rep 1 (completedRepsInSet = 0)
    expect(coach.onPhaseChange('ascending', 0, PHASE_CUES)).toBe(true);
    expect(coach.onPhaseChange('ascending', 0, PHASE_CUES)).toBe(false); // no duplicate within same rep
    expect(coach.onPhaseChange('holding', 0, PHASE_CUES)).toBe(true);
    expect(coach.onPhaseChange('descending', 0, PHASE_CUES)).toBe(true);

    // Rep 2 (completedRepsInSet = 1)
    expect(coach.onPhaseChange('ascending', 1, PHASE_CUES)).toBe(true);
    expect(coach.onPhaseChange('holding', 1, PHASE_CUES)).toBe(true);
    expect(coach.onPhaseChange('descending', 1, PHASE_CUES)).toBe(true);
    expect(spoken).toHaveLength(6);

    // Rep 3+ (completedRepsInSet = 2): faded phase cues stay silent
    expect(coach.onPhaseChange('ascending', 2, PHASE_CUES)).toBe(false);
    expect(coach.onPhaseChange('holding', 2, PHASE_CUES)).toBe(false);
    expect(coach.onPhaseChange('descending', 2, PHASE_CUES)).toBe(false);
    expect(spoken).toHaveLength(6);
  });

  it('re-voices a gentle lowering cue on reps 3+ when eccentricCollapse occurred', () => {
    const { sink, spoken } = createSink();
    const coach = new WorkoutVoiceCoach(sink, { verbosity: 'full' });

    coach.onRepCompleted({
      repInSet: 3,
      repsPerSet: 10,
      setIndex: 1,
      totalSets: 3,
      eccentricCollapse: true,
    });
    expect(spoken.at(-1)?.text).toBe('Three');

    expect(coach.onPhaseChange('descending', 3, PHASE_CUES)).toBe(true);
    expect(spoken.at(-1)?.text).toContain('Lower slowly');
    expect(spoken.at(-1)?.priority).toBe('form_correction');

    // Cleared after re-voicing once
    expect(coach.onPhaseChange('descending', 4, PHASE_CUES)).toBe(false);
  });

  it('speaks milestones in minimal mode and stays completely quiet when muted', () => {
    const { sink, spoken } = createSink();
    const coach = new WorkoutVoiceCoach(sink, { verbosity: 'minimal' });

    expect(coach.onRepCompleted({ repInSet: 1, repsPerSet: 10, setIndex: 1, totalSets: 2 })).toBe(false);
    expect(coach.onRepCompleted({ repInSet: 5, repsPerSet: 10, setIndex: 1, totalSets: 2 })).toBe(true);
    expect(spoken.at(-1)?.text).toContain('Halfway');
    expect(coach.onRepCompleted({ repInSet: 8, repsPerSet: 10, setIndex: 1, totalSets: 2 })).toBe(true);
    expect(spoken.at(-1)?.text).toBe('Two more.');
    expect(coach.onRepCompleted({ repInSet: 10, repsPerSet: 10, setIndex: 1, totalSets: 2 })).toBe(true);
    expect(spoken.at(-1)?.text).toContain('Set complete');

    // Workout complete on final rep of final set
    expect(coach.onRepCompleted({ repInSet: 10, repsPerSet: 10, setIndex: 2, totalSets: 2 })).toBe(true);
    expect(spoken.at(-1)?.text).toContain('Workout complete');

    coach.setVerbosity('muted');
    expect(coach.speakSetup('Face camera')).toBe(false);
    expect(coach.onFormCorrection('shoulder_hike', 'Relax shoulder', 10000)).toBe(false);
  });

  it('enforces global and per-type form correction cooldowns and framing nudges', () => {
    const { sink, spoken } = createSink();
    const coach = new WorkoutVoiceCoach(sink, { verbosity: 'full' });

    expect(coach.speakFramingNudge('Step back slightly', 1000)).toBe(true);
    expect(coach.speakFramingNudge('Move left', 3000)).toBe(false); // within 4.5s cooldown
    expect(coach.speakFramingNudge('Step back slightly', 6000)).toBe(false); // deduped within 8s
    expect(coach.speakFramingNudge('Step back slightly', 10000)).toBe(true);

    expect(coach.onFormCorrection('shoulder_hike', 'Let your shoulder drop', 20000)).toBe(true);
    expect(coach.onFormCorrection('torso_lean', 'Stand tall', 22000)).toBe(false); // global 5s cooldown
    expect(coach.onFormCorrection('shoulder_hike', 'Let your shoulder drop', 26000)).toBe(false); // per-type 8s cooldown
    expect(coach.onFormCorrection('torso_lean', 'Stand tall', 26000)).toBe(true);
    expect(spoken.at(-1)?.priority).toBe('form_correction');
  });

  it('speaks rest transitions and lets safety_pause preempt and suppress lower-priority cues', () => {
    const { sink, spoken } = createSink();
    const coach = new WorkoutVoiceCoach(sink, { verbosity: 'full' });

    expect(coach.speakRestStarted(45)).toBe(true);
    expect(spoken.at(-1)?.text).toBe('Rest for 45 seconds.');
    expect(coach.speakRestTenSecondsLeft(2)).toBe(true);
    expect(spoken.at(-1)?.text).toContain('Ten seconds left');

    expect(coach.speakSafetyPause('Paused for comfort.')).toBe(true);
    expect(spoken.at(-1)?.priority).toBe('safety_pause');
    expect(spoken.at(-1)?.interrupt).toBe(true);

    // Lower-priority cues suppressed until cleared
    expect(coach.onPhaseChange('ascending', 0, PHASE_CUES)).toBe(false);
    expect(coach.onFormCorrection('shoulder_hike', 'Relax shoulder', 99000)).toBe(false);

    coach.clearSafetyPause();
    expect(coach.onPhaseChange('ascending', 0, PHASE_CUES)).toBe(true);
  });
});
