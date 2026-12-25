import { memo } from 'react';
import type { VoiceCoachVerbosity } from '../audio/workoutVoiceCoach';
import type { PreviewMotionKind } from '../demo/exerciseGuides';
import { ExercisePreviewCard } from './ExercisePreviewCard';

export const VOICE_VERBOSITY_LABELS: Readonly<Record<VoiceCoachVerbosity, string>> = {
  full: 'Full',
  minimal: 'Minimal',
  muted: 'Muted',
};

export interface WorkoutTopBarProps {
  title: string;
  routineBreadcrumb?: string | null;
  routineTitle?: string | null;
  currentSet: number;
  totalSets: number;
  repInSet: number;
  repsPerSet: number;
  voiceVerbosity: VoiceCoachVerbosity;
  micListening?: boolean;
  vadActive?: boolean;
  paused: boolean;
  safetyPaused: boolean;
  statusLabel: string;
  statusDot?: string;
  onCycleVoiceVerbosity: () => void;
  onToggleMic?: () => void;
  onTogglePause: () => void;
  onPainPause: () => void;
  onOpenSettings: () => void;
}

/**
 * Minimal, distraction-free workout top bar (memoized so continuous 4 Hz angle
 * updates never reconcile it).
 */
export const WorkoutTopBar = memo(function WorkoutTopBar({
  title,
  routineBreadcrumb,
  routineTitle,
  currentSet,
  totalSets,
  repInSet,
  repsPerSet,
  voiceVerbosity,
  micListening = false,
  vadActive = false,
  paused,
  safetyPaused,
  statusLabel,
  onCycleVoiceVerbosity,
  onToggleMic,
  onTogglePause,
  onPainPause,
  onOpenSettings,
}: WorkoutTopBarProps) {
  return (
    <div className="pointer-events-none absolute inset-x-3 top-[max(env(safe-area-inset-top,0px),12px)] z-20 flex flex-wrap items-center justify-between gap-2">
      {/* Left: status + optional routine breadcrumb + title + set/rep counter */}
      <div className="stage-glass pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded-full px-3.5 py-2 sm:gap-2.5">
        <span className="shrink-0 font-mono text-[10.5px] font-bold tracking-wider text-teal-200 uppercase">
          {statusLabel === 'PACED TIMER' ? 'PACED' : statusLabel}
        </span>
        <span aria-hidden="true" className="h-3.5 w-px bg-white/20" />
        {routineBreadcrumb && (
          <>
            <span
              title={routineTitle ?? undefined}
              className="shrink-0 rounded-full bg-teal-400/20 px-2 py-0.5 text-[10.5px] font-bold tracking-wide text-teal-200"
            >
              {routineBreadcrumb}
            </span>
            <span aria-hidden="true" className="hidden h-3.5 w-px bg-white/20 sm:inline-block" />
          </>
        )}
        <span className="truncate text-xs font-bold text-white sm:text-sm">{title}</span>
        <span aria-hidden="true" className="h-3.5 w-px bg-white/20" />
        <span className="tabular-nums shrink-0 font-mono text-[11px] font-semibold text-teal-200 sm:text-xs">
          S{currentSet}/{totalSets} · R{repInSet}/{repsPerSet}
        </span>
      </div>

      {/* Right: Voice Coach 1-tap pill · Mic (desktop) · Pause · I Feel Pain · Settings */}
      <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onCycleVoiceVerbosity}
          aria-label={`Voice coach mode: ${VOICE_VERBOSITY_LABELS[voiceVerbosity]}. Tap to change.`}
          className={`btn-tactile stage-glass inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold transition sm:px-3.5 ${
            voiceVerbosity === 'muted' ? 'text-amber-200' : 'text-teal-200'
          }`}
        >
          <span aria-hidden="true">{voiceVerbosity === 'muted' ? '✕' : '♪'}</span>
          <span className="hidden sm:inline">Voice: {VOICE_VERBOSITY_LABELS[voiceVerbosity]}</span>
        </button>

        {onToggleMic && (
          <button
            type="button"
            onClick={onToggleMic}
            aria-pressed={micListening}
            aria-label="Toggle hands-free microphone listening"
            className={`btn-tactile stage-glass hidden min-h-11 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition sm:inline-flex ${
              micListening ? 'text-emerald-200' : 'text-white'
            }`}
          >
            <svg
              viewBox="0 0 20 20"
              className={`h-3.5 w-3.5 shrink-0 ${
                vadActive
                  ? 'text-emerald-300'
                  : micListening
                    ? 'text-teal-300'
                    : 'text-white/75'
              }`}
              fill="none"
              aria-hidden="true"
            >
              <rect x="7" y="2.8" width="6" height="9.2" rx="3" stroke="currentColor" strokeWidth="1.6" />
              <path d="M4.5 9.8a5.5 5.5 0 0 0 11 0M10 15.3v2.2M7.5 17.5h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <span>{micListening ? 'Mic On' : 'Mic'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onTogglePause}
          className="btn-tactile stage-glass inline-flex min-h-11 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-white hover:brightness-110"
        >
          {paused || safetyPaused ? 'Resume' : 'Pause'}
        </button>

        <button
          type="button"
          onClick={onPainPause}
          className="btn-tactile inline-flex min-h-11 items-center gap-1.5 rounded-full border border-rose-300/80 bg-[#960f2e] px-3.5 text-xs font-bold text-white shadow-sm hover:bg-[#ad1437]"
        >
          <span aria-hidden="true">■</span>
          <span>I Feel Pain</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Open session settings and clinician tools"
          className="btn-tactile stage-glass inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold text-white hover:brightness-110 sm:px-3.5"
        >
          <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" aria-hidden="true">
            <path
              d="M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              d="M16.2 10a6.2 6.2 0 0 0-.1-1l1.5-1.2-1.4-2.4-1.8.6a6 6 0 0 0-1.7-1L12.3 3H9.7l-.4 2a6 6 0 0 0-1.7 1l-1.8-.6-1.4 2.4L5.9 9a6.2 6.2 0 0 0 0 2l-1.5 1.2 1.4 2.4 1.8-.6a6 6 0 0 0 1.7 1l.4 2h2.6l.4-2a6 6 0 0 0 1.7-1l1.8.6 1.4-2.4-1.5-1.2a6.2 6.2 0 0 0 .1-1Z"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
          <span className="hidden sm:inline">Settings</span>
        </button>
      </div>
    </div>
  );
});

export interface PhaseFeedbackBadge {
  text: string;
  tone?: 'teal' | 'amber' | 'neutral';
}

export interface BottomPhaseGuidePillProps {
  instruction: string;
  phaseLabel: string;
  progress01: number;
  tone: 'neutral' | 'teal' | 'amber' | 'rose';
  isPoseDriven: boolean;
  angleDeg: number;
  targetDeg: number;
  tapsCount: number;
  isFineMotor: boolean;
  feedbackBadge?: PhaseFeedbackBadge | null;
}

/**
 * Large, 8-foot-readable bottom phase instruction pill with smooth tempo/hold
 * progress bar, optional non-intrusive smart-tracking feedback badge, and compact
 * numeric readout.
 */
export const BottomPhaseGuidePill = memo(function BottomPhaseGuidePill({
  instruction,
  phaseLabel,
  progress01,
  tone,
  isPoseDriven,
  angleDeg,
  targetDeg,
  tapsCount,
  isFineMotor,
  feedbackBadge,
}: BottomPhaseGuidePillProps) {
  const clamped = Math.max(0, Math.min(1, progress01));
  const toneBorder =
    tone === 'rose'
      ? 'border-rose-400/70'
      : tone === 'amber'
        ? 'border-amber-400/70'
        : tone === 'teal'
          ? 'border-emerald-400/60'
          : 'border-white/20';

  const barColor =
    tone === 'rose'
      ? 'bg-rose-400'
      : tone === 'amber'
        ? 'bg-amber-400'
        : 'bg-emerald-400';

  const badgeToneClass =
    feedbackBadge?.tone === 'amber'
      ? 'border-amber-300/50 bg-amber-400/20 text-amber-100'
      : feedbackBadge?.tone === 'teal'
        ? 'border-teal-300/50 bg-teal-400/20 text-teal-100'
        : 'border-white/25 bg-white/10 text-slate-100';

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-[max(env(safe-area-inset-bottom,0px),12px)] z-20 flex justify-center">
      <div
        role="status"
        className={`stage-glass pointer-events-auto flex w-full max-w-2xl flex-col gap-2 rounded-3xl border px-5 py-3.5 sm:px-6 ${toneBorder}`}
      >
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-[10.5px] font-bold tracking-wider text-teal-300 uppercase">
                {phaseLabel}
              </div>
              {feedbackBadge && (
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${badgeToneClass}`}
                >
                  {feedbackBadge.text}
                </span>
              )}
            </div>
            <div className="truncate text-base font-bold text-white sm:text-lg">
              {instruction}
            </div>
          </div>

          {isPoseDriven ? (
            <div className="tabular-nums shrink-0 font-mono text-2xl leading-none font-bold text-white sm:text-3xl">
              {Math.round(angleDeg)}°
              {targetDeg > 0 && (
                <span className="ml-1 text-xs font-medium text-slate-300">
                  / {Math.round(targetDeg)}°
                </span>
              )}
            </div>
          ) : isFineMotor ? (
            <div className="tabular-nums shrink-0 font-mono text-2xl leading-none font-bold text-white sm:text-3xl">
              {tapsCount}
              <span className="ml-1 text-xs font-medium text-slate-300 uppercase">taps</span>
            </div>
          ) : null}
        </div>

        <div className="h-2 w-full overflow-hidden rounded-full bg-white/15">
          <div
            className={`h-full rounded-full transition-[width] duration-150 ${barColor}`}
            style={{ width: `${Math.round(clamped * 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
});

export interface BetweenSetRestOverlayProps {
  completedSet: number;
  nextSet: number;
  totalSets: number;
  restRemainingS: number;
  restDurationS: number;
  krSummary?: string | null;
  onSkipRest: () => void;
  onFinishEarly: () => void;
}

/**
 * Calm between-set rest countdown overlay with radial progress ring and optional
 * Knowledge of Results (KR) summary to reinforce intrinsic motor learning.
 */
export const BetweenSetRestOverlay = memo(function BetweenSetRestOverlay({
  completedSet,
  nextSet,
  totalSets,
  restRemainingS,
  restDurationS,
  krSummary = null,
  onSkipRest,
  onFinishEarly,
}: BetweenSetRestOverlayProps) {
  const secs = Math.max(0, Math.ceil(restRemainingS));
  const frac = restDurationS > 0 ? Math.max(0, Math.min(1, restRemainingS / restDurationS)) : 0;
  const r = 52;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - frac);

  return (
    <div
      role="region"
      aria-label="Rest between sets"
      className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/76 p-6"
    >
      <div className="surface-card w-full max-w-sm rounded-[28px] p-7 text-center">
        <div className="text-[11px] font-bold tracking-wider text-[var(--accent-ink)] uppercase">
          Set {completedSet} of {totalSets} Complete
        </div>
        <h2 className="mt-1.5 text-2xl font-bold tracking-[-0.03em] text-[var(--ink-primary)]">
          Take a Calm Breath
        </h2>

        <div className="relative mx-auto my-5 flex h-32 w-32 items-center justify-center">
          <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden="true">
            <circle
              cx="60"
              cy="60"
              r={r}
              fill="none"
              stroke="var(--surface-well)"
              strokeWidth="8"
            />
            <circle
              cx="60"
              cy="60"
              r={r}
              fill="none"
              stroke="var(--accent-bright)"
              strokeWidth="8"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <span className="tabular-nums absolute font-mono text-4xl font-bold text-[var(--ink-primary)]">
            {secs}s
          </span>
        </div>

        {krSummary && (
          <p className="mb-3 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-2.5 text-xs font-medium leading-relaxed text-[var(--accent-ink)]">
            {krSummary}
          </p>
        )}

        <p className="text-xs text-[var(--ink-secondary)]">
          Up next: Set {nextSet} of {totalSets}
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onSkipRest}
            className="btn-tactile inline-flex min-h-12 items-center justify-center rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white hover:bg-[var(--accent-hover)]"
          >
            Skip Rest
          </button>
          <button
            type="button"
            onClick={onFinishEarly}
            className="btn-tactile inline-flex min-h-12 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-sm font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
          >
            Finish Early
          </button>
        </div>
      </div>
    </div>
  );
});

export interface BetweenExerciseTransitionOverlayProps {
  routineTitle: string;
  completedExerciseTitle: string;
  completedExerciseIndex: number;
  totalExercises: number;
  nextExerciseTitle: string;
  nextSets: number;
  nextRepsPerSet: number;
  transitionCue: string;
  nextMotionKind: PreviewMotionKind;
  nextConcentricS: number;
  nextHoldMs: number;
  nextEccentricS: number;
  calmMotion?: boolean;
  countdownSec?: number | null;
  onStartNextExercise: () => void;
  onFinishRoutine: () => void;
}

/**
 * Calm transition card between exercises in a multi-exercise guided routine.
 */
export const BetweenExerciseTransitionOverlay = memo(function BetweenExerciseTransitionOverlay({
  routineTitle,
  completedExerciseTitle,
  completedExerciseIndex,
  totalExercises,
  nextExerciseTitle,
  nextSets,
  nextRepsPerSet,
  transitionCue,
  nextMotionKind,
  nextConcentricS,
  nextHoldMs,
  nextEccentricS,
  calmMotion = false,
  countdownSec = null,
  onStartNextExercise,
  onFinishRoutine,
}: BetweenExerciseTransitionOverlayProps) {
  return (
    <div
      role="region"
      aria-label="Next exercise in routine"
      className="absolute inset-0 z-30 flex items-center justify-center overflow-y-auto bg-slate-950/80 p-4 sm:p-6"
    >
      <div className="surface-card my-auto w-full max-w-2xl rounded-[28px] p-5 sm:p-7">
        {/* Completed badge */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1 text-xs font-bold text-[var(--accent-ink)]">
            <span aria-hidden="true">✓</span>
            <span>{completedExerciseTitle} complete</span>
          </span>
          <span className="font-mono text-xs font-semibold text-[var(--ink-muted)]">
            {routineTitle} · Exercise {completedExerciseIndex + 1} of {totalExercises}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 items-center gap-5 sm:grid-cols-[minmax(0,1fr)_220px]">
          <div className="space-y-3">
            <div>
              <div className="text-[11px] font-bold tracking-wider text-[var(--accent-ink)] uppercase">
                Up Next
              </div>
              <h2 className="mt-1 text-2xl font-bold tracking-[-0.03em] text-[var(--ink-primary)]">
                {nextExerciseTitle}
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--ink-secondary)]">
                {transitionCue}
              </p>
            </div>

            <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-primary)]">
              <span className="tabular-nums font-mono text-[var(--accent-ink)]">
                {nextSets} sets × {nextRepsPerSet} reps
              </span>
              {countdownSec !== null && countdownSec > 0 && (
                <>
                  <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                  <span className="tabular-nums font-mono text-[var(--ink-secondary)]">
                    Starting in {countdownSec}s
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={onStartNextExercise}
                className="btn-tactile inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white shadow-sm hover:bg-[var(--accent-hover)]"
              >
                <span>Start Next Exercise</span>
                {countdownSec !== null && countdownSec > 0 && (
                  <span className="tabular-nums rounded-full bg-white/20 px-2 py-0.5 font-mono text-xs">
                    {countdownSec}s
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={onFinishRoutine}
                className="btn-tactile inline-flex min-h-12 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-sm font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
              >
                Finish Routine
              </button>
            </div>
          </div>

          <ExercisePreviewCard
            motionKind={nextMotionKind}
            title={nextExerciseTitle}
            concentricS={nextConcentricS}
            holdMs={nextHoldMs}
            eccentricS={nextEccentricS}
            calmMotion={calmMotion}
            compact
          />
        </div>
      </div>
    </div>
  );
});

export interface RoutineCompletedExerciseSummary {
  protocolId: string;
  title: string;
  repsCompleted: number;
  peakRomDeg: number;
}

export interface RoutineCompleteSummaryOverlayProps {
  routineTitle: string;
  completedItems: readonly RoutineCompletedExerciseSummary[];
  totalReps: number;
  onLogCheckIn: () => void;
  onReturnToPreview: () => void;
}

/**
 * Celebratory routine completion overlay summarizing every completed exercise
 * with combined reps and a direct CTA into the Post-Session Check-In.
 */
export const RoutineCompleteSummaryOverlay = memo(function RoutineCompleteSummaryOverlay({
  routineTitle,
  completedItems,
  totalReps,
  onLogCheckIn,
  onReturnToPreview,
}: RoutineCompleteSummaryOverlayProps) {
  return (
    <div
      role="region"
      aria-label="Routine complete summary"
      className="absolute inset-0 z-30 flex items-center justify-center overflow-y-auto bg-slate-950/80 p-4 sm:p-6"
    >
      <div className="surface-card my-auto w-full max-w-lg rounded-[28px] p-6 sm:p-7">
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xl font-bold text-[var(--accent-ink)]">
            ✓
          </div>
          <div className="mt-3 text-[11px] font-bold tracking-wider text-[var(--accent-ink)] uppercase">
            Routine Complete
          </div>
          <h2 className="mt-1 text-2xl font-bold tracking-[-0.03em] text-[var(--ink-primary)]">
            {routineTitle}
          </h2>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            <strong className="tabular-nums font-mono font-bold text-[var(--ink-primary)]">
              {totalReps}
            </strong>{' '}
            total reps across {completedItems.length}{' '}
            {completedItems.length === 1 ? 'exercise' : 'exercises'} — calm, steady work today.
          </p>
        </div>

        {completedItems.length > 0 && (
          <ul className="mt-5 space-y-2">
            {completedItems.map((item, idx) => (
              <li
                key={`${item.protocolId}-${idx}`}
                className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 py-2.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-white"
                  >
                    ✓
                  </span>
                  <span className="truncate font-semibold text-[var(--ink-primary)]">
                    {item.title}
                  </span>
                </div>
                <div className="tabular-nums shrink-0 font-mono text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                  {item.repsCompleted} reps
                  {item.peakRomDeg > 0 ? ` · ${Math.round(item.peakRomDeg)}°` : ''}
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onLogCheckIn}
            className="btn-tactile inline-flex min-h-12 items-center justify-center rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white shadow-sm hover:bg-[var(--accent-hover)]"
          >
            Log Session Check-In
          </button>
          <button
            type="button"
            onClick={onReturnToPreview}
            className="btn-tactile inline-flex min-h-12 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-sm font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
});
