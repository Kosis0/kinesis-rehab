import { CueSpeechQueue } from './cueQueue';
import type { SpeechCueRequest } from './types';

export type VoiceCoachVerbosity = 'full' | 'minimal' | 'muted';

export const VOICE_COACH_STORAGE_KEY = 'kinesis-voice-coach-verbosity-v1';

export interface SpeechCoachSink {
  speakCue(cue: SpeechCueRequest): Promise<void> | void;
  cancelSpeech?: () => Promise<void> | void;
}

export interface PhaseCueBundle {
  ascent: string;
  hold: string;
  descent: string;
}

export interface RepCompletedParams {
  repInSet: number;
  repsPerSet: number;
  setIndex: number;
  totalSets: number;
  eccentricCollapse?: boolean;
  isFinalExercise?: boolean;
}

export interface WorkoutVoiceCoachOptions {
  verbosity?: VoiceCoachVerbosity;
  queue?: CueSpeechQueue;
  framingCooldownMs?: number;
  framingDedupMs?: number;
  formGlobalCooldownMs?: number;
  formPerTypeCooldownMs?: number;
}

const DEFAULT_FRAMING_COOLDOWN_MS = 4500;
const DEFAULT_FRAMING_DEDUP_MS = 8000;
const DEFAULT_FORM_GLOBAL_COOLDOWN_MS = 5000;
const DEFAULT_FORM_PER_TYPE_COOLDOWN_MS = 8000;

const COUNT_WORDS: readonly string[] = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
];

function countWord(n: number): string {
  const rounded = Math.max(0, Math.round(n));
  return COUNT_WORDS[rounded] ?? String(rounded);
}

function capitalize(word: string): string {
  if (!word) return word;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function loadVoiceCoachVerbosity(): VoiceCoachVerbosity {
  if (typeof window === 'undefined') return 'full';
  try {
    const raw = window.localStorage.getItem(VOICE_COACH_STORAGE_KEY);
    if (raw === 'full' || raw === 'minimal' || raw === 'muted') return raw;
  } catch {
    // Ignore storage access restrictions.
  }
  return 'full';
}

export function saveVoiceCoachVerbosity(verbosity: VoiceCoachVerbosity): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_COACH_STORAGE_KEY, verbosity);
  } catch {
    // Ignore storage access restrictions.
  }
}

/**
 * Evidence-based telerehab voice coach using faded motor-learning feedback:
 * - Setup & framing cues guide positioning without spamming.
 * - Reps 1–2 speak full external-focus phase cues (`ascent`, `hold`, `descent`).
 * - Reps 3+ fade phase chatter to calm rep counts & milestones, automatically
 *   re-voicing a gentle lowering cue if eccentric collapse is detected.
 * - Bandwidth form corrections respect global & per-compensation cooldowns.
 * - Safety pause cues always preempt lower-priority speech.
 */
export class WorkoutVoiceCoach {
  private readonly sink: SpeechCoachSink;
  private readonly framingCooldownMs: number;
  private readonly framingDedupMs: number;
  private readonly formGlobalCooldownMs: number;
  private readonly formPerTypeCooldownMs: number;

  private verbosity: VoiceCoachVerbosity;
  private safetyPaused = false;
  private eccentricCollapsePending = false;

  private lastFramingCueMs = -Infinity;
  private lastFramingText = '';
  private lastFormCueGlobalMs = -Infinity;
  private readonly lastFormCueByType = new Map<string, number>();

  private lastPhaseSpoken: string | null = null;
  private lastPhaseRepIndex = -1;

  constructor(sink: SpeechCoachSink, options: WorkoutVoiceCoachOptions = {}) {
    this.sink = sink;
    this.verbosity = options.verbosity ?? 'full';
    this.framingCooldownMs = options.framingCooldownMs ?? DEFAULT_FRAMING_COOLDOWN_MS;
    this.framingDedupMs = options.framingDedupMs ?? DEFAULT_FRAMING_DEDUP_MS;
    this.formGlobalCooldownMs = options.formGlobalCooldownMs ?? DEFAULT_FORM_GLOBAL_COOLDOWN_MS;
    this.formPerTypeCooldownMs = options.formPerTypeCooldownMs ?? DEFAULT_FORM_PER_TYPE_COOLDOWN_MS;
  }

  getVerbosity(): VoiceCoachVerbosity {
    return this.verbosity;
  }

  setVerbosity(verbosity: VoiceCoachVerbosity): void {
    this.verbosity = verbosity;
    if (verbosity === 'muted') {
      void this.sink.cancelSpeech?.();
    }
  }

  resetSet(): void {
    this.eccentricCollapsePending = false;
    this.lastPhaseSpoken = null;
    this.lastPhaseRepIndex = -1;
  }

  resetSession(): void {
    this.safetyPaused = false;
    this.eccentricCollapsePending = false;
    this.lastFramingCueMs = -Infinity;
    this.lastFramingText = '';
    this.lastFormCueGlobalMs = -Infinity;
    this.lastFormCueByType.clear();
    this.lastPhaseSpoken = null;
    this.lastPhaseRepIndex = -1;
  }

  clearSafetyPause(): void {
    this.safetyPaused = false;
  }

  speakSetup(setupCue: string, nowMs: number = Date.now()): boolean {
    if (!this.canSpeakNormal() || !setupCue.trim()) return false;
    this.emit({
      code: 'setup',
      text: setupCue.trim(),
      priority: 'info',
    });
    this.lastFramingCueMs = nowMs;
    this.lastFramingText = setupCue.trim();
    return true;
  }

  speakFramingNudge(nudgeText: string, nowMs: number = Date.now()): boolean {
    if (!this.canSpeakNormal() || this.verbosity !== 'full') return false;
    const text = nudgeText.trim();
    if (!text) return false;
    if (nowMs - this.lastFramingCueMs < this.framingCooldownMs) return false;
    if (text === this.lastFramingText && nowMs - this.lastFramingCueMs < this.framingDedupMs) {
      return false;
    }
    this.lastFramingCueMs = nowMs;
    this.lastFramingText = text;
    this.emit({
      code: 'framing_nudge',
      text,
      priority: 'info',
    });
    return true;
  }

  speakCountdownStart(): boolean {
    if (!this.canSpeakNormal()) return false;
    this.emit({
      code: 'countdown_start',
      text: 'Great — starting in 3, 2, 1.',
      priority: 'info',
      interrupt: true,
    });
    return true;
  }

  onPhaseChange(
    phase: 'ascending' | 'holding' | 'descending' | 'idle' | string,
    completedRepsInSet: number,
    cues: PhaseCueBundle,
  ): boolean {
    if (!this.canSpeakNormal()) return false;
    if (phase !== 'ascending' && phase !== 'holding' && phase !== 'descending') {
      if (phase === 'idle') {
        this.lastPhaseSpoken = null;
      }
      return false;
    }

    const repNumber = completedRepsInSet + 1;
    if (this.lastPhaseRepIndex === repNumber && this.lastPhaseSpoken === phase) {
      return false;
    }

    // Re-voice gentle lowering cue on reps 3+ if eccentric collapse happened on the previous rep.
    if (repNumber >= 3 && phase === 'descending' && this.eccentricCollapsePending) {
      this.eccentricCollapsePending = false;
      this.lastPhaseRepIndex = repNumber;
      this.lastPhaseSpoken = phase;
      this.emit({
        code: 'eccentric_recue',
        text: 'Lower slowly with smooth control.',
        priority: 'form_correction',
      });
      return true;
    }

    // Faded motor learning: speak full phase cues only on Reps 1–2 in 'full' mode.
    if (this.verbosity !== 'full' || repNumber > 2) {
      return false;
    }

    const text =
      phase === 'ascending'
        ? cues.ascent
        : phase === 'holding'
          ? cues.hold
          : cues.descent;
    if (!text.trim()) return false;

    this.lastPhaseRepIndex = repNumber;
    this.lastPhaseSpoken = phase;
    this.emit({
      code: `phase_${phase}_r${repNumber}`,
      text: text.trim(),
      priority: 'info',
    });
    return true;
  }

  onRepCompleted(params: RepCompletedParams): boolean {
    const {
      repInSet,
      repsPerSet,
      setIndex,
      totalSets,
      eccentricCollapse = false,
      isFinalExercise = true,
    } = params;
    if (eccentricCollapse) {
      this.eccentricCollapsePending = true;
    }
    this.lastPhaseSpoken = null;

    if (!this.canSpeakNormal()) return false;

    // End of set (avoid announcing "Workout complete" mid-routine before the final exercise).
    if (repInSet >= repsPerSet) {
      if (setIndex >= totalSets) {
        if (isFinalExercise) {
          return this.speakWorkoutComplete();
        }
        this.emit({
          code: `exercise_complete_${setIndex}`,
          text: 'Exercise complete — nice steady work.',
          priority: 'info',
        });
        return true;
      }
      this.emit({
        code: `set_complete_${setIndex}`,
        text: 'Set complete — nice steady work.',
        priority: 'info',
      });
      return true;
    }

    const halfway = Math.floor(repsPerSet / 2);
    if (repsPerSet >= 4 && repInSet === halfway) {
      this.emit({
        code: `rep_milestone_half_${setIndex}`,
        text: `Halfway there, ${countWord(repInSet)}.`,
        priority: 'info',
      });
      return true;
    }

    if (repsPerSet >= 4 && repInSet === repsPerSet - 2) {
      this.emit({
        code: `rep_milestone_two_left_${setIndex}`,
        text: 'Two more.',
        priority: 'info',
      });
      return true;
    }

    if (repsPerSet >= 4 && repInSet === repsPerSet - 1) {
      if (this.verbosity !== 'full') return false;
      this.emit({
        code: `rep_milestone_last_${setIndex}`,
        text: 'One more — nice and steady.',
        priority: 'info',
      });
      return true;
    }

    if (this.verbosity !== 'full') return false;
    this.emit({
      code: `rep_count_${setIndex}_${repInSet}`,
      text: capitalize(countWord(repInSet)),
      priority: 'info',
    });
    return true;
  }

  onFormCorrection(
    compType: string,
    spokenCue: string,
    nowMs: number = Date.now(),
  ): boolean {
    if (!this.canSpeakNormal()) return false;
    const text = spokenCue.trim();
    if (!text) return false;
    const key = compType.toLowerCase().replace(/[^a-z0-9]+/g, '_');

    if (nowMs - this.lastFormCueGlobalMs < this.formGlobalCooldownMs) return false;
    const prevTypeMs = this.lastFormCueByType.get(key) ?? -Infinity;
    if (nowMs - prevTypeMs < this.formPerTypeCooldownMs) return false;

    this.lastFormCueGlobalMs = nowMs;
    this.lastFormCueByType.set(key, nowMs);
    this.emit({
      code: `form_${key}`,
      text,
      priority: 'form_correction',
    });
    return true;
  }

  speakRestStarted(restSeconds: number): boolean {
    if (!this.canSpeakNormal()) return false;
    const secs = Math.max(5, Math.round(restSeconds));
    this.emit({
      code: 'rest_start',
      text: `Rest for ${secs} seconds.`,
      priority: 'info',
    });
    return true;
  }

  speakRestTenSecondsLeft(nextSetNumber: number): boolean {
    if (!this.canSpeakNormal()) return false;
    this.emit({
      code: `rest_10s_set_${nextSetNumber}`,
      text: `Ten seconds left — get ready for set ${countWord(nextSetNumber)}.`,
      priority: 'info',
    });
    return true;
  }

  speakWorkoutComplete(): boolean {
    if (!this.canSpeakNormal()) return false;
    this.emit({
      code: 'workout_complete',
      text: 'Workout complete — great job today.',
      priority: 'info',
    });
    return true;
  }

  speakSafetyPause(text?: string): boolean {
    this.safetyPaused = true;
    if (this.verbosity === 'muted') return false;
    this.emit({
      code: 'safety_pause',
      text: text?.trim() || 'Session paused for your comfort. Take a calm breath.',
      priority: 'safety_pause',
      interrupt: true,
    });
    return true;
  }

  private canSpeakNormal(): boolean {
    return this.verbosity !== 'muted' && !this.safetyPaused;
  }

  private emit(cue: SpeechCueRequest): void {
    void this.sink.speakCue(cue);
  }
}
