import { memo, useEffect, useId, useRef } from 'react';
import type {
  SonificationConfig,
  SonificationMode,
  SpeechStatus,
  VoiceCommand,
} from '../audio/types';
import type { VoiceCoachVerbosity } from '../audio/workoutVoiceCoach';
import { getExerciseGuide } from '../demo/exerciseGuides';
import type { LoadedProtocol } from '../demo/protocols';
import type { RepSummary } from '../demo/types';
import { useSheetSwipeDismiss } from '../hooks/useSheetSwipeDismiss';
import type { ActiveSide, VisionWorkerMetrics } from '../vision/types';
import type { PostureSupportMode } from './smartTracking';
import type { OverlayStyle, StudioModeId } from './studioModes';
import type { CalibrationProgressState, RomPoint } from './telemetryTypes';

export interface SessionSettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  side: 'left' | 'right';
  stageActive: boolean;
  studioMode: StudioModeId;
  protocol: LoadedProtocol;
  onOpenExercisePicker: () => void;
  activeSide: ActiveSide;
  onChangeSide: (side: ActiveSide) => void;
  postureMode: PostureSupportMode;
  onChangePostureMode: (mode: PostureSupportMode) => void;
  targetRomDeg: number;
  defaultTargetRomDeg: number;
  onChangeTargetRom: (deg: number) => void;
  onResetTargetRom: () => void;
  overlayStyle: OverlayStyle;
  onChangeOverlayStyle: (style: OverlayStyle) => void;
  mirrored: boolean;
  onToggleMirrored: () => void;
  showOverlay: boolean;
  onToggleShowOverlay: () => void;
  tenFootMode: boolean;
  onToggleTenFootMode: () => void;
  pacerEnabled: boolean;
  onTogglePacerEnabled: () => void;
  dualTaskOpen: boolean;
  onToggleDualTaskOpen: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  voiceVerbosity: VoiceCoachVerbosity;
  onChangeVoiceVerbosity: (v: VoiceCoachVerbosity) => void;
  sonificationConfig: SonificationConfig;
  onChangeSonificationMode: (mode: SonificationMode) => void;
  onChangeSonificationVolume: (volume: number) => void;
  speechStatus: SpeechStatus;
  onToggleSpeechListening: () => void;
  onTestVoiceCommand: (cmd: VoiceCommand) => void;
  ikCal: CalibrationProgressState;
  onCalibrateIk: () => void;
  onCalibrateNeutralPosture: () => void;
  onOpenSafetyCheck: () => void;
  romHistory: readonly RomPoint[];
  reps: readonly RepSummary[];
  metrics: VisionWorkerMetrics | null;
  primaryAngleDeg: number;
  onStopSession: () => void;
}

const POSTURE_OPTIONS: ReadonlyArray<{ id: PostureSupportMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'standing', label: 'Standing' },
  { id: 'seated_desk', label: 'Seated / Desk' },
];

const VERBOSITY_OPTIONS: ReadonlyArray<{ id: VoiceCoachVerbosity; label: string }> = [
  { id: 'full', label: 'Full' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'muted', label: 'Muted' },
];

const DrawerRomSparkline = memo(function DrawerRomSparkline({
  samples,
  targetDeg,
}: {
  samples: readonly RomPoint[];
  targetDeg: number;
}) {
  const w = 300;
  const h = 64;
  const padX = 4;
  const padY = 6;
  const maxDeg = Math.max(145, targetDeg + 20);
  const n = samples.length;
  const xSpan = w - padX * 2;
  const ySpan = h - padY * 2;
  const invN = n > 1 ? xSpan / (n - 1) : 0;

  const mapY = (deg: number) => {
    const frac = deg <= 0 ? 0 : deg >= maxDeg ? 1 : deg / maxDeg;
    return h - padY - frac * ySpan;
  };

  let path = '';
  for (let i = 0; i < n; i += 1) {
    const pt = samples[i]!;
    path += `${i === 0 ? 'M' : 'L'}${(padX + i * invN).toFixed(1)},${mapY(pt.primary).toFixed(1)}`;
  }

  return (
    <svg
      role="img"
      aria-label={`Live range of motion sparkline against ${Math.round(targetDeg)} degree target`}
      viewBox={`0 0 ${w} ${h}`}
      className="h-16 w-full overflow-visible"
    >
      <line
        x1={padX}
        y1={mapY(targetDeg)}
        x2={w - padX}
        y2={mapY(targetDeg)}
        stroke="var(--accent)"
        strokeOpacity="0.45"
        strokeWidth="1"
        strokeDasharray="4 4"
      />
      {path && (
        <path
          d={path}
          fill="none"
          stroke="var(--accent-bright)"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
});

/**
 * Calm, streamlined mid-workout options sheet (native modal `<dialog>`).
 * Global preferences (Voice Engine, Camera Device, Tracking Speed, GPU/CPU)
 * live in the main app Settings sheet instead of cluttering active workouts.
 */
export function SessionSettingsDrawer(props: SessionSettingsDrawerProps) {
  const {
    open,
    onClose,
    side,
    stageActive,
    studioMode,
    protocol,
    onOpenExercisePicker,
    activeSide,
    onChangeSide,
    postureMode,
    onChangePostureMode,
    targetRomDeg,
    defaultTargetRomDeg,
    onChangeTargetRom,
    onResetTargetRom,
    overlayStyle,
    onChangeOverlayStyle,
    mirrored,
    onToggleMirrored,
    showOverlay,
    onToggleShowOverlay,
    tenFootMode,
    onToggleTenFootMode,
    pacerEnabled,
    onTogglePacerEnabled,
    dualTaskOpen,
    onToggleDualTaskOpen,
    isFullscreen,
    onToggleFullscreen,
    voiceVerbosity,
    onChangeVoiceVerbosity,
    sonificationConfig,
    onChangeSonificationMode,
    onChangeSonificationVolume,
    ikCal,
    onCalibrateIk,
    onCalibrateNeutralPosture,
    onOpenSafetyCheck,
    romHistory,
    reps,
    metrics,
    primaryAngleDeg,
    onStopSession,
  } = props;

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const romSliderId = useId();
  const volSliderId = useId();
  const { handleProps } = useSheetSwipeDismiss(dialogRef, onClose, open);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const guide = getExerciseGuide(protocol.id);
  const isPoseDriven = studioMode !== 'fine_motor';
  const showSideToggle = protocol.meta.bilateral;
  const hasRomTarget = isPoseDriven && protocol.meta.fsm.target_deg > 0;
  const guideChoice: 'guided' | 'minimal' | 'off' = !showOverlay
    ? 'off'
    : overlayStyle === 'minimal'
      ? 'minimal'
      : 'guided';

  const setGuideChoice = (choice: 'guided' | 'minimal' | 'off') => {
    if (choice === 'off') {
      if (showOverlay) onToggleShowOverlay();
    } else {
      if (!showOverlay) onToggleShowOverlay();
      onChangeOverlayStyle(choice);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      data-side={side}
      onClose={(e) => {
        if (e.target !== dialogRef.current) return;
        onClose();
      }}
      className="kinesis-drawer studio-card text-[var(--ink-primary)]"
    >
      <div className="flex h-full flex-col">
        {/* Header */}
        <div
          {...handleProps}
          className="shrink-0 border-b border-[var(--border-hairline)] px-5 pb-3.5 pt-2.5 sm:pt-4"
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-[var(--border-strong)] sm:hidden"
          />
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-extrabold tracking-[-0.02em]">
                Workout Options
              </h2>
              <p className="truncate text-xs text-[var(--ink-secondary)]">{guide.plainTitle}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              autoFocus
              className="btn-tactile min-h-10 shrink-0 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
            >
              Done
            </button>
          </div>
        </div>

        {/* Clean Single-Screen Essential Controls */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 pb-[max(env(safe-area-inset-bottom,0px),18px)]">
          {/* Voice Coach */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              Voice Coach
            </h3>
            <div
              className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--surface-well)] p-1"
              role="group"
              aria-label="Voice coach verbosity"
            >
              {VERBOSITY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={voiceVerbosity === opt.id}
                  onClick={() => onChangeVoiceVerbosity(opt.id)}
                  className={`btn-tactile min-h-11 rounded-xl text-xs font-bold ${
                    voiceVerbosity === opt.id
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>

          {/* Sound Chimes */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
                Sound Chimes
              </h3>
              <div className="inline-flex rounded-xl bg-[var(--surface-well)] p-1" role="group" aria-label="Sound chimes">
                <button
                  type="button"
                  aria-pressed={sonificationConfig.mode !== 'off'}
                  onClick={() => onChangeSonificationMode('minimal')}
                  className={`min-h-9 rounded-lg px-3 text-xs font-bold ${
                    sonificationConfig.mode !== 'off'
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  On
                </button>
                <button
                  type="button"
                  aria-pressed={sonificationConfig.mode === 'off'}
                  onClick={() => onChangeSonificationMode('off')}
                  className={`min-h-9 rounded-lg px-3 text-xs font-bold ${
                    sonificationConfig.mode === 'off'
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  Off
                </button>
              </div>
            </div>
            {sonificationConfig.mode !== 'off' && (
              <div>
                <div className="mb-1 flex justify-between text-xs text-[var(--ink-secondary)]">
                  <label htmlFor={volSliderId}>Volume</label>
                  <span className="tabular-nums font-mono font-bold text-[var(--ink-primary)]">
                    {Math.round(sonificationConfig.volume * 100)}%
                  </span>
                </div>
                <input
                  id={volSliderId}
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={sonificationConfig.volume}
                  onChange={(e) => onChangeSonificationVolume(Number(e.target.value))}
                  className="w-full"
                />
              </div>
            )}
          </section>

          {/* Posture Setup */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              Posture Setup
            </h3>
            <div
              className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--surface-well)] p-1"
              role="group"
              aria-label="Posture setup"
            >
              {POSTURE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={postureMode === opt.id}
                  onClick={() => onChangePostureMode(opt.id)}
                  className={`btn-tactile min-h-11 rounded-xl px-2 text-xs font-bold ${
                    postureMode === opt.id
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>

          {/* On-Screen Guide & Quick Toggles */}
          <section className="space-y-3">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              On-Screen Guide
            </h3>
            <div
              className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--surface-well)] p-1"
              role="group"
              aria-label="On-screen guide style"
            >
              {([
                { id: 'guided', label: 'Guided' },
                { id: 'minimal', label: 'Minimal' },
                { id: 'off', label: 'Off' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={guideChoice === opt.id}
                  onClick={() => setGuideChoice(opt.id)}
                  className={`btn-tactile min-h-11 rounded-xl text-xs font-bold ${
                    guideChoice === opt.id
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={mirrored}
                onClick={onToggleMirrored}
                className={`btn-tactile min-h-11 rounded-xl border px-3 text-xs font-bold ${
                  mirrored
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                Mirror Camera
              </button>
              <button
                type="button"
                aria-pressed={tenFootMode}
                onClick={onToggleTenFootMode}
                className={`btn-tactile min-h-11 rounded-xl border px-3 text-xs font-bold ${
                  tenFootMode
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                Large 10-Ft View
              </button>
            </div>
          </section>

          {/* Actions */}
          <section className="space-y-2 border-t border-[var(--border-hairline)] pt-4">
            <button
              type="button"
              onClick={onOpenExercisePicker}
              className="btn-tactile flex min-h-12 w-full items-center justify-between rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
            >
              <span>Switch Exercise</span>
              <span aria-hidden="true">→</span>
            </button>
            <button
              type="button"
              onClick={onOpenSafetyCheck}
              className="btn-tactile flex min-h-12 w-full items-center justify-between rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-bold text-[var(--ink-primary)]"
            >
              <span>Pre-Session Safety Check</span>
              <span aria-hidden="true">→</span>
            </button>
            {stageActive && (
              <button
                type="button"
                onClick={() => {
                  onStopSession();
                  onClose();
                }}
                className="btn-tactile min-h-12 w-full rounded-2xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 text-xs font-bold text-[var(--rose-ink)]"
              >
                End Session
              </button>
            )}
          </section>

          {/* Collapsed Clinician & Advanced Tools */}
          <details className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/70 p-3.5">
            <summary className="cursor-pointer list-none text-xs font-bold text-[var(--ink-primary)]">
              Clinician &amp; Advanced Options
            </summary>
            <div className="mt-4 space-y-4">
              {showSideToggle && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ink-secondary)]">
                    Tracked Side
                  </span>
                  <div
                    className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-card)] p-1"
                    role="group"
                    aria-label="Tracked side"
                  >
                    {(['left', 'right', 'bilateral'] as const).map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={activeSide === s}
                        onClick={() => onChangeSide(s)}
                        className={`min-h-9 rounded-lg px-2.5 text-xs font-semibold ${
                          activeSide === s
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                            : 'text-[var(--ink-secondary)]'
                        }`}
                      >
                        {s === 'bilateral' ? 'Both' : s === 'left' ? 'Left' : 'Right'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {hasRomTarget && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <label htmlFor={romSliderId} className="font-semibold text-[var(--ink-secondary)]">
                      Target Angle Override
                    </label>
                    <div className="flex items-center gap-2">
                      <span className="tabular-nums font-mono font-bold text-[var(--ink-primary)]">
                        {Math.round(targetRomDeg)}°
                      </span>
                      {Math.round(targetRomDeg) !== Math.round(defaultTargetRomDeg) && (
                        <button
                          type="button"
                          onClick={onResetTargetRom}
                          className="text-xs font-semibold text-[var(--accent-ink)] hover:underline"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    id={romSliderId}
                    type="range"
                    min={30}
                    max={165}
                    step={5}
                    value={targetRomDeg}
                    onChange={(e) => onChangeTargetRom(Number(e.target.value))}
                    className="w-full"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={overlayStyle === 'precision'}
                  onClick={() => {
                    if (!showOverlay) onToggleShowOverlay();
                    onChangeOverlayStyle(overlayStyle === 'precision' ? 'guided' : 'precision');
                  }}
                  className={`btn-tactile min-h-10 rounded-xl border px-3 text-xs font-semibold ${
                    overlayStyle === 'precision'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                  }`}
                >
                  Precision Overlay
                </button>
                <button
                  type="button"
                  aria-pressed={overlayStyle === 'clinical'}
                  onClick={() => {
                    if (!showOverlay) onToggleShowOverlay();
                    onChangeOverlayStyle(overlayStyle === 'clinical' ? 'guided' : 'clinical');
                  }}
                  className={`btn-tactile min-h-10 rounded-xl border px-3 text-xs font-semibold ${
                    overlayStyle === 'clinical'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                  }`}
                >
                  Clinical Overlay
                </button>
                <button
                  type="button"
                  aria-pressed={pacerEnabled}
                  onClick={onTogglePacerEnabled}
                  className={`btn-tactile min-h-10 rounded-xl border px-3 text-xs font-semibold ${
                    pacerEnabled
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                  }`}
                >
                  Tempo Pacer
                </button>
                <button
                  type="button"
                  aria-pressed={dualTaskOpen}
                  onClick={onToggleDualTaskOpen}
                  className={`btn-tactile min-h-10 rounded-xl border px-3 text-xs font-semibold ${
                    dualTaskOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                  }`}
                >
                  Dual-Task Game
                </button>
                <button
                  type="button"
                  onClick={onToggleFullscreen}
                  className="btn-tactile min-h-10 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--ink-primary)]"
                >
                  {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                </button>
                {isPoseDriven && (
                  <button
                    type="button"
                    onClick={studioMode === 'posture' ? onCalibrateNeutralPosture : onCalibrateIk}
                    aria-disabled={!stageActive || ikCal.status === 'collecting'}
                    className="btn-tactile min-h-10 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-ink)]"
                  >
                    {ikCal.status === 'collecting'
                      ? `Calibrating ${ikCal.collected}/${ikCal.target}`
                      : studioMode === 'posture'
                        ? 'Set Neutral Posture'
                        : 'Calibrate Body'}
                  </button>
                )}
              </div>

              {(romHistory.length > 0 || metrics) && (
                <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] p-3">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ink-secondary)]">
                    <span>Live ROM Trend</span>
                    <span className="tabular-nums font-mono text-[var(--ink-primary)]">
                      {Math.round(primaryAngleDeg)}° · {reps.length} reps
                    </span>
                  </div>
                  <DrawerRomSparkline samples={romHistory} targetDeg={targetRomDeg} />
                  {metrics && (
                    <div className="flex flex-wrap justify-between gap-2 font-mono text-[10.5px] text-[var(--ink-muted)]">
                      <span>{metrics.thermal.delegate}</span>
                      <span>{metrics.thermal.tier}</span>
                      <span>{metrics.thermal.emaLatencyMs.toFixed(0)} ms</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </details>
        </div>
      </div>
    </dialog>
  );
}
