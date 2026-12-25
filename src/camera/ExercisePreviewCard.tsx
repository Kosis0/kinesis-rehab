import { useEffect, useRef, useState } from 'react';
import type { PreviewMotionKind } from '../demo/exerciseGuides';
import { ExerciseAnimator } from './ExerciseAnimator';
import { MUSCLE_FOCUS_LABELS, type PreviewPhase } from './exerciseAnimationScenes';

export interface ExercisePreviewCardProps {
  motionKind: PreviewMotionKind;
  title: string;
  concentricS: number;
  holdMs: number;
  eccentricS: number;
  calmMotion?: boolean;
  /** When driven by the No-Camera Paced Timer, lock animation to this phase/progress. */
  forcedPhase?: PreviewPhase;
  forcedProgress?: number;
  compact?: boolean;
  className?: string;
  /** Optional looping demonstration video URL; automatically falls back to studio animation if absent or broken. */
  videoUrl?: string;
  /** Legacy unused prop retained for API compatibility. */
  demoImageUrl?: string;
}

function phaseLabel(phase: PreviewPhase): string {
  switch (phase) {
    case 'ascending':
      return 'Lift smoothly';
    case 'holding':
      return 'Hold steady';
    case 'descending':
      return 'Lower slowly';
    case 'rest':
      return 'Breathe & reset';
  }
}

/**
 * Clean, 30-Day-Workout-style animated exercise preview card with muscle-group
 * focus indicator, interactive Play/Pause control, and compositor-driven tempo bar.
 * Zero network assets required and adapts automatically to all 4 WCAG 2.2 AAA themes.
 */
export function ExercisePreviewCard({
  motionKind,
  title,
  concentricS,
  holdMs,
  eccentricS,
  calmMotion = false,
  forcedPhase,
  forcedProgress,
  compact = false,
  className = '',
  videoUrl,
}: ExercisePreviewCardProps) {
  const holdS = Math.max(0.3, holdMs / 1000);
  const isControlled = forcedPhase !== undefined && forcedProgress !== undefined;
  const [livePhase, setLivePhase] = useState<PreviewPhase>(calmMotion ? 'holding' : 'ascending');
  const [isPaused, setIsPaused] = useState<boolean>(calmMotion);
  const [videoFailed, setVideoFailed] = useState(false);
  const progressBarRef = useRef<HTMLDivElement | null>(null);

  const trimmedVideoUrl = videoUrl?.trim() ?? '';
  const showVideo = trimmedVideoUrl.length > 0 && !videoFailed;

  useEffect(() => {
    setVideoFailed(false);
  }, [trimmedVideoUrl]);

  useEffect(() => {
    setIsPaused(calmMotion);
  }, [calmMotion, motionKind]);

  const activePhase: PreviewPhase = isControlled ? forcedPhase! : livePhase;
  const focusLabel = MUSCLE_FOCUS_LABELS[motionKind];

  return (
    <div
      className={`flex flex-col justify-between overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-card)] shadow-[var(--card-shadow)] ${
        compact ? 'p-2.5' : 'p-3.5 sm:p-4'
      } ${className}`}
    >
      <div
        className={`relative w-full overflow-hidden rounded-[18px] border border-[var(--border-hairline)] ${
          compact ? 'h-44' : 'h-56 sm:h-64'
        }`}
      >
        {showVideo ? (
          <video
            key={trimmedVideoUrl}
            src={trimmedVideoUrl}
            playsInline
            autoPlay={!calmMotion && !isPaused}
            loop
            muted
            onError={() => setVideoFailed(true)}
            className="h-full w-full object-cover"
            aria-label={`Video demonstration of ${title}`}
          />
        ) : (
          <ExerciseAnimator
            motionKind={motionKind}
            title={title}
            concentricS={concentricS}
            holdMs={holdMs}
            eccentricS={eccentricS}
            paused={isPaused}
            calmMotion={false}
            forcedPhase={forcedPhase}
            forcedProgress={forcedProgress}
            onPhaseChange={setLivePhase}
            progressBarRef={progressBarRef}
          />
        )}

        {/* Top-left opaque high-contrast Muscle Focus badge */}
        <span className="pointer-events-none absolute left-2.5 top-2.5 inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-bold text-[var(--ink-primary)] shadow-xs">
          Focus: {focusLabel}
        </span>

        {/* Top-right interactive Play/Pause button for inspecting exact form */}
        {!isControlled && !showVideo && (
          <button
            type="button"
            onClick={() => setIsPaused((p) => !p)}
            aria-pressed={isPaused}
            aria-label={isPaused ? `Play ${title} animation` : `Pause ${title} animation`}
            className="btn-tactile absolute right-2.5 top-2.5 flex min-h-10 min-w-10 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs hover:bg-[var(--surface-well)]"
          >
            {isPaused ? (
              <svg viewBox="0 0 20 20" className="h-4 w-4 translate-x-[1px]" fill="none" aria-hidden="true">
                <path d="M6.5 4.8l9 5.2-9 5.2V4.8Z" fill="currentColor" />
              </svg>
            ) : (
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" aria-hidden="true">
                <rect x="6" y="4.5" width="3" height="11" rx="1" fill="currentColor" />
                <rect x="11" y="4.5" width="3" height="11" rx="1" fill="currentColor" />
              </svg>
            )}
          </button>
        )}
      </div>

      {/* Live tempo progress bar & concise phase readout */}
      <div className="mt-2.5 space-y-2 px-1">
        <div
          aria-hidden="true"
          className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-well)]"
        >
          <div
            ref={progressBarRef}
            className="h-full w-full origin-left rounded-full bg-[var(--accent-bright)]"
            style={{
              transform: isControlled
                ? `scaleX(${Math.max(0.04, Math.min(1, forcedProgress ?? 0)).toFixed(3)})`
                : 'scaleX(0.35)',
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-[var(--accent-ink)]">
            {isPaused && !isControlled ? 'Paused pose' : phaseLabel(activePhase)}
          </span>
          <span className="tabular-nums font-mono text-[11px] font-medium text-[var(--ink-secondary)]">
            {concentricS.toFixed(1)}s lift · {holdS.toFixed(1)}s hold · {eccentricS.toFixed(1)}s lower
          </span>
        </div>
      </div>
    </div>
  );
}
