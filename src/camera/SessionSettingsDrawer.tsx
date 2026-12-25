import { memo, useEffect, useId, useRef, useState } from 'react';
import { CustomSelect } from '../components/CustomSelect';
import {
  NEURAL_VOICE_PRESETS,
  type CloudTtsSettings,
  type NeuralVoiceId,
  type VoiceEngineMode,
} from '../audio/cloudTtsClient';
import type { VoiceProviderStatus } from '../audio/speechBridge';
import type {
  SonificationConfig,
  SonificationMode,
  SpeechStatus,
  VoiceCommand,
} from '../audio/types';
import type { VoiceCoachVerbosity } from '../audio/workoutVoiceCoach';
import type { DemoPersona } from '../demo/poseSynth';
import type { LoadedProtocol } from '../demo/protocols';
import type { RepSummary } from '../demo/types';
import type { WorkoutRoutine } from '../demo/workoutRoutines';
import type { CameraDeviceInfo } from '../vision/camera';
import type {
  ActiveSide,
  VisionDelegate,
  VisionTier,
  VisionWorkerMetrics,
} from '../vision/types';
import type { PostureSupportMode } from './smartTracking';
import {
  getStudioMode,
  STUDIO_MODES,
  type OverlayStyle,
  type StudioModeId,
} from './studioModes';
import type { CalibrationProgressState, RomPoint } from './TelemetryRail';

export interface SessionSettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  side: 'left' | 'right';
  stageActive: boolean;
  studioMode: StudioModeId;
  onSelectStudioMode: (mode: StudioModeId) => void;
  modeProtocols: readonly LoadedProtocol[];
  allProtocols: readonly LoadedProtocol[];
  protocol: LoadedProtocol;
  onSelectProtocol: (protocolId: string) => void;
  routines: readonly WorkoutRoutine[];
  activeRoutineId: string | null;
  onSelectRoutine: (routineId: string) => void;
  activeSide: ActiveSide;
  onChangeSide: (side: ActiveSide) => void;
  autoSideDetect: boolean;
  onToggleAutoSideDetect: () => void;
  postureMode: PostureSupportMode;
  onChangePostureMode: (mode: PostureSupportMode) => void;
  reactivePacer: boolean;
  onToggleReactivePacer: () => void;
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
  enableGestures: boolean;
  onToggleEnableGestures: () => void;
  voiceVerbosity: VoiceCoachVerbosity;
  onChangeVoiceVerbosity: (v: VoiceCoachVerbosity) => void;
  cloudTtsSettings: CloudTtsSettings;
  voiceProviderStatus: VoiceProviderStatus;
  onChangeVoiceEngineMode: (mode: VoiceEngineMode) => void;
  onChangeNeuralVoiceId: (voiceId: NeuralVoiceId) => void;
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
  virtualPersona: DemoPersona;
  onChangeVirtualPersona: (persona: DemoPersona) => void;
  onLaunchVirtualPreview: () => void;
  devices: readonly CameraDeviceInfo[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  preferredTier: VisionTier;
  onChangeTier: (tier: VisionTier) => void;
  preferredDelegate: VisionDelegate;
  onChangeDelegate: (delegate: VisionDelegate) => void;
  onSimulateContextLost: () => void;
  onStopSession: () => void;
}

const OVERLAY_STYLES: ReadonlyArray<{ id: OverlayStyle; label: string }> = [
  { id: 'guided', label: 'Guided' },
  { id: 'precision', label: 'Precision' },
  { id: 'clinical', label: 'Clinical' },
  { id: 'minimal', label: 'Minimal' },
];

const VIRTUAL_PERSONAS: ReadonlyArray<{ id: DemoPersona; label: string }> = [
  { id: 'healthy', label: 'Smooth' },
  { id: 'frozen_shoulder', label: 'Hike' },
  { id: 'post_stroke', label: 'Lean' },
  { id: 'rushed', label: 'Rushed' },
];

const QUICK_COMMANDS: ReadonlyArray<{ cmd: VoiceCommand; label: string }> = [
  { cmd: 'pause', label: 'Pause' },
  { cmd: 'resume', label: 'Resume' },
  { cmd: 'pain', label: 'Pain' },
  { cmd: 'calibrate', label: 'Calibrate' },
];

const VOICE_ENGINE_OPTIONS: ReadonlyArray<{ id: VoiceEngineMode; label: string }> = [
  { id: 'cloud_neural', label: 'Cloud Neural (Chirp 3)' },
  { id: 'local_os', label: 'Device Voice' },
  { id: 'chimes_only', label: 'Chimes Only' },
];

const POSTURE_MODE_OPTIONS: ReadonlyArray<{ id: PostureSupportMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'standing', label: 'Standing' },
  { id: 'seated_desk', label: 'Seated / Desk' },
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
 * Slide-over Settings & Clinician Drawer (native modal `<dialog>` with
 * backdrop light-dismiss, Escape close, and full 4-theme accessibility).
 */
export function SessionSettingsDrawer(props: SessionSettingsDrawerProps) {
  const {
    open,
    onClose,
    side,
    stageActive,
    studioMode,
    onSelectStudioMode,
    modeProtocols,
    allProtocols,
    protocol,
    onSelectProtocol,
    routines,
    activeRoutineId,
    onSelectRoutine,
    activeSide,
    onChangeSide,
    autoSideDetect,
    onToggleAutoSideDetect,
    postureMode,
    onChangePostureMode,
    reactivePacer,
    onToggleReactivePacer,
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
    enableGestures,
    onToggleEnableGestures,
    voiceVerbosity,
    onChangeVoiceVerbosity,
    cloudTtsSettings,
    voiceProviderStatus,
    onChangeVoiceEngineMode,
    onChangeNeuralVoiceId,
    sonificationConfig,
    onChangeSonificationMode,
    onChangeSonificationVolume,
    speechStatus,
    onToggleSpeechListening,
    onTestVoiceCommand,
    ikCal,
    onCalibrateIk,
    onCalibrateNeutralPosture,
    onOpenSafetyCheck,
    romHistory,
    reps,
    metrics,
    primaryAngleDeg,
    virtualPersona,
    onChangeVirtualPersona,
    onLaunchVirtualPreview,
    devices,
    selectedDeviceId,
    onSelectDevice,
    preferredTier,
    onChangeTier,
    preferredDelegate,
    onChangeDelegate,
    onSimulateContextLost,
    onStopSession,
  } = props;

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const romSliderId = useId();
  const allProtoId = useId();
  const camSelectId = useId();
  const volSliderId = useId();
  const gesturesId = useId();
  const autoSideId = useId();
  const reactivePacerId = useId();
  const [settingsTab, setSettingsTab] = useState<'exercise' | 'coach' | 'camera'>('exercise');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  // Progressive fallback for browsers without <dialog closedby="any">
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

  const modeDef = getStudioMode(studioMode);
  const isPoseDriven = studioMode !== 'fine_motor';
  const showSideToggle = protocol.meta.bilateral;
  const hasRomTarget = isPoseDriven && protocol.meta.fsm.target_deg > 0;
  const supportsOptInGestures =
    studioMode === 'full_body' || studioMode === 'balance' || studioMode === 'posture';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      data-side={side}
      onClose={onClose}
      className="kinesis-drawer studio-card text-[var(--ink-primary)]"
    >
      <div className="flex h-full flex-col">
        {/* Header + 3 crisp segmented tabs (zero endless scrolling!) */}
        <div className="shrink-0 border-b border-[var(--border-hairline)] px-5 pb-3 pt-2.5 sm:pt-4">
          <div aria-hidden="true" className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-[var(--border-strong)] sm:hidden" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 id={titleId} className="text-base font-bold tracking-[-0.02em]">
                Settings &amp; Clinician Tools
              </h2>
              <p className="text-xs text-[var(--ink-secondary)]">
                {modeDef.label} · On-device only
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              autoFocus
              className="btn-tactile min-h-10 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
            >
              Done
            </button>
          </div>

          <div
            role="tablist"
            aria-label="Session settings sections"
            className="mt-3 grid grid-cols-3 gap-1 rounded-2xl bg-[var(--surface-well)] p-1"
          >
            {([
              { id: 'exercise', label: 'Exercise' },
              { id: 'coach', label: 'Coach & View' },
              { id: 'camera', label: 'Camera & Lab' },
            ] as const).map((t) => {
              const active = settingsTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSettingsTab(t.id)}
                  className={`btn-tactile min-h-10 rounded-xl px-2 text-xs font-bold transition ${
                    active
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Tabbed Scrollable Body (each tab fits cleanly) */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 pb-[max(env(safe-area-inset-bottom,0px),16px)]">
          {settingsTab === 'exercise' && (
          <>
          {/* 1. Mode & Exercise Switcher */}
          <section className="space-y-3">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              Exercise &amp; Mode
            </h3>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tracking mode">
              {STUDIO_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={studioMode === m.id}
                  onClick={() => onSelectStudioMode(m.id)}
                  className={`btn-tactile min-h-10 rounded-xl border px-3 text-xs font-semibold ${
                    studioMode === m.id
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                  }`}
                >
                  {m.shortLabel}
                </button>
              ))}
            </div>

            <div className="space-y-1.5">
              {modeProtocols.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={p.id === protocol.id}
                  onClick={() => onSelectProtocol(p.id)}
                  className={`btn-tactile flex min-h-11 w-full items-center justify-between rounded-xl border px-3.5 text-left text-xs font-semibold ${
                    p.id === protocol.id
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="truncate pr-2">{p.meta.name}</span>
                  {p.id === protocol.id && <span aria-hidden="true">✓</span>}
                </button>
              ))}
            </div>

            <div>
              <label htmlFor={allProtoId} className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                All 10 bundled protocols
              </label>
              <CustomSelect
                id={allProtoId}
                sheetTitle="All 10 exercises"
                value={protocol.id}
                options={allProtocols.map((p) => ({ value: p.id, label: p.meta.name }))}
                onChange={onSelectProtocol}
              />
            </div>

            {routines.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-semibold text-[var(--ink-secondary)]">
                  Guided Routines (Multi-Exercise)
                </div>
                {routines.map((rt) => {
                  const selected = activeRoutineId === rt.id;
                  return (
                    <button
                      key={rt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        onSelectRoutine(rt.id);
                        onClose();
                      }}
                      className={`btn-tactile flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{rt.title}</div>
                        <div className="mt-0.5 text-[10.5px] text-[var(--ink-muted)]">
                          {rt.items.length} exercises · ~{rt.estimatedMinutes} min
                          {rt.seatedFriendly ? ' · Seated-friendly' : ''}
                        </div>
                      </div>
                      {selected && <span aria-hidden="true" className="shrink-0 font-bold">✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 1b. Smart Tracking */}
          <section className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              Smart Tracking
            </h3>

            <label
              htmlFor={autoSideId}
              className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2.5"
            >
              <div>
                <div className="text-xs font-semibold text-[var(--ink-primary)]">
                  Auto-Detect Side
                </div>
                <div className="text-[11px] text-[var(--ink-muted)]">
                  Automatically switches Left/Right when you lift the other limb.
                </div>
              </div>
              <input
                id={autoSideId}
                type="checkbox"
                checked={autoSideDetect}
                onChange={onToggleAutoSideDetect}
                className="h-5 w-5 shrink-0 accent-[var(--accent)]"
              />
            </label>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">Posture Mode</div>
              <div
                className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-well)] p-1"
                role="group"
                aria-label="Posture support mode"
              >
                {POSTURE_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={postureMode === opt.id}
                    onClick={() => onChangePostureMode(opt.id)}
                    className={`min-h-10 rounded-lg px-2 text-xs font-semibold ${
                      postureMode === opt.id
                        ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                        : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <label
              htmlFor={reactivePacerId}
              className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2.5"
            >
              <div>
                <div className="text-xs font-semibold text-[var(--ink-primary)]">
                  Reactive Pacer
                </div>
                <div className="text-[11px] text-[var(--ink-muted)]">
                  Ghost guide waits patiently at rest until you begin each rep.
                </div>
              </div>
              <input
                id={reactivePacerId}
                type="checkbox"
                checked={reactivePacer}
                onChange={onToggleReactivePacer}
                className="h-5 w-5 shrink-0 accent-[var(--accent)]"
              />
            </label>
          </section>

          {/* 2. Active Side, Target ROM & Calibration */}
          {(showSideToggle || hasRomTarget || isPoseDriven) && (
            <section className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
              <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
                Body &amp; Target
              </h3>

              {showSideToggle && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--ink-secondary)]">Active side</span>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-well)] p-1" role="group" aria-label="Tracked side">
                    {(['left', 'right', 'bilateral'] as const).map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={activeSide === s}
                        onClick={() => onChangeSide(s)}
                        className={`min-h-9 rounded-lg px-2.5 text-xs font-semibold ${
                          activeSide === s
                            ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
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
                    <label htmlFor={romSliderId} className="font-medium text-[var(--ink-secondary)]">
                      Target ROM override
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

              <div className="flex flex-wrap gap-2">
                {isPoseDriven && (
                  <button
                    type="button"
                    onClick={studioMode === 'posture' ? onCalibrateNeutralPosture : onCalibrateIk}
                    aria-disabled={!stageActive || ikCal.status === 'collecting'}
                    className="btn-tactile min-h-11 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 text-xs font-semibold text-[var(--accent-ink)]"
                  >
                    {ikCal.status === 'collecting'
                      ? `Calibrating ${ikCal.collected}/${ikCal.target}`
                      : studioMode === 'posture'
                        ? 'Set Neutral Posture'
                        : 'Calibrate Body'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenSafetyCheck}
                  className="btn-tactile min-h-11 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-xs font-semibold text-[var(--ink-primary)]"
                >
                  Safety Check
                </button>
              </div>
            </section>
          )}
          </>
          )}

          {settingsTab === 'coach' && (
          <>
          {/* 3. Overlay Style & View Toggles */}
          <section className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              On-Body Visuals
            </h3>
            <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--surface-well)] p-1" role="group" aria-label="Overlay style">
              {OVERLAY_STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  aria-pressed={overlayStyle === st.id}
                  onClick={() => onChangeOverlayStyle(st.id)}
                  className={`min-h-10 rounded-lg px-2 text-xs font-semibold ${
                    overlayStyle === st.id
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={mirrored}
                onClick={onToggleMirrored}
                className={`btn-tactile min-h-11 rounded-xl border px-3 text-xs font-semibold ${
                  mirrored
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                Mirror Camera
              </button>
              <button
                type="button"
                aria-pressed={showOverlay}
                onClick={onToggleShowOverlay}
                className={`btn-tactile min-h-11 rounded-xl border px-3 text-xs font-semibold ${
                  showOverlay
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                Body Lines
              </button>
              <button
                type="button"
                aria-pressed={tenFootMode}
                onClick={onToggleTenFootMode}
                className={`btn-tactile min-h-11 rounded-xl border px-3 text-xs font-semibold ${
                  tenFootMode
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                10-Ft HUD (H)
              </button>
              <button
                type="button"
                aria-pressed={pacerEnabled}
                onClick={onTogglePacerEnabled}
                className={`btn-tactile min-h-11 rounded-xl border px-3 text-xs font-semibold ${
                  pacerEnabled
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                Velocity Pacer (G)
              </button>
              <button
                type="button"
                aria-pressed={dualTaskOpen}
                onClick={onToggleDualTaskOpen}
                className={`btn-tactile min-h-11 rounded-xl border px-3 text-xs font-semibold ${
                  dualTaskOpen
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                Dual-Task Game (D)
              </button>
              <button
                type="button"
                onClick={onToggleFullscreen}
                className="btn-tactile min-h-11 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs font-semibold text-[var(--ink-primary)]"
              >
                {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              </button>
            </div>

            {supportsOptInGestures && (
              <label
                htmlFor={gesturesId}
                className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2.5"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--ink-primary)]">
                    Hand Gestures (Opt-In)
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    Runs a second hand model during body drills. Off by default for smooth GPU frame rates.
                  </div>
                </div>
                <input
                  id={gesturesId}
                  type="checkbox"
                  checked={enableGestures}
                  onChange={onToggleEnableGestures}
                  className="h-5 w-5 shrink-0 accent-[var(--accent)]"
                />
              </label>
            )}
          </section>

          {/* 4. Voice Engine & Neural Voice + Audio */}
          <section className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
                Voice Engine &amp; Neural Voice
              </h3>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold ${
                  cloudTtsSettings.engineMode === 'chimes_only'
                    ? 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                    : voiceProviderStatus.providerStatus === 'fallback_local' &&
                        cloudTtsSettings.engineMode === 'cloud_neural'
                      ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                      : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    cloudTtsSettings.engineMode === 'chimes_only'
                      ? 'bg-[var(--ink-muted)]'
                      : voiceProviderStatus.providerStatus === 'fallback_local' &&
                          cloudTtsSettings.engineMode === 'cloud_neural'
                        ? 'bg-[var(--amber)]'
                        : 'bg-[var(--accent-bright)]'
                  }`}
                />
                {cloudTtsSettings.engineMode === 'chimes_only'
                  ? 'Chimes Only'
                  : cloudTtsSettings.engineMode === 'local_os'
                    ? 'Device Voice (Local)'
                    : voiceProviderStatus.providerStatus === 'fallback_local'
                      ? 'Local Fallback'
                      : 'Cloud Ready'}
              </span>
            </div>

            <div
              className="grid grid-cols-1 gap-1 rounded-xl bg-[var(--surface-well)] p-1 sm:grid-cols-3"
              role="group"
              aria-label="Voice synthesis engine"
            >
              {VOICE_ENGINE_OPTIONS.map((eng) => (
                <button
                  key={eng.id}
                  type="button"
                  aria-pressed={cloudTtsSettings.engineMode === eng.id}
                  onClick={() => onChangeVoiceEngineMode(eng.id)}
                  className={`min-h-10 rounded-lg px-2 text-[11.5px] font-semibold ${
                    cloudTtsSettings.engineMode === eng.id
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {eng.label}
                </button>
              ))}
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                Google Chirp 3 HD Voice Preset
              </div>
              <div
                className="grid grid-cols-2 gap-1.5"
                role="group"
                aria-label="Google Chirp 3 HD voice preset"
              >
                {NEURAL_VOICE_PRESETS.map((preset) => {
                  const selected = cloudTtsSettings.voiceId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onChangeNeuralVoiceId(preset.id)}
                      className={`btn-tactile flex min-h-12 flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="text-xs font-bold leading-tight">{preset.label}</span>
                      <span className="mt-0.5 line-clamp-1 text-[10px] text-[var(--ink-muted)]">
                        {preset.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-well)] p-1" role="group" aria-label="Voice coaching verbosity">
              {(['full', 'minimal', 'muted'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={voiceVerbosity === v}
                  onClick={() => onChangeVoiceVerbosity(v)}
                  className={`min-h-10 rounded-lg px-2 text-xs font-semibold capitalize ${
                    voiceVerbosity === v
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-well)] p-1" role="group" aria-label="Sonification chimes">
              {(
                [
                  { id: 'off', label: 'Chimes Off' },
                  { id: 'minimal', label: 'Chimes' },
                  { id: 'harmonic', label: 'Harmonic' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={sonificationConfig.mode === m.id}
                  onClick={() => onChangeSonificationMode(m.id)}
                  className={`min-h-10 rounded-lg px-2 text-xs font-semibold ${
                    sonificationConfig.mode === m.id
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {sonificationConfig.mode !== 'off' && (
              <div className="flex items-center gap-3">
                <label htmlFor={volSliderId} className="text-xs font-medium text-[var(--ink-secondary)]">
                  Volume
                </label>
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
                <span className="tabular-nums w-9 text-right font-mono text-xs text-[var(--ink-muted)]">
                  {Math.round(sonificationConfig.volume * 100)}%
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onToggleSpeechListening}
                className={`btn-tactile min-h-11 flex-1 rounded-xl border px-3 text-xs font-semibold ${
                  speechStatus.listening
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
                }`}
              >
                {speechStatus.listening ? 'Stop Voice Mic' : 'Start Voice Mic'}
              </button>
              {QUICK_COMMANDS.map((q) => (
                <button
                  key={q.cmd}
                  type="button"
                  onClick={() => onTestVoiceCommand(q.cmd)}
                  className="btn-tactile min-h-10 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-well)] px-2.5 text-[11px] font-medium text-[var(--ink-secondary)]"
                >
                  “{q.label}”
                </button>
              ))}
            </div>
          </section>
          </>
          )}

          {settingsTab === 'camera' && (
          <>
          {/* 5. Live ROM Sparkline & Recent Reps (only rendered when drawer is open!) */}
          <section className="space-y-2.5 border-t border-[var(--border-hairline)] pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
                Live ROM Trace
              </h3>
              <span className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                {Math.round(primaryAngleDeg)}° / {Math.round(targetRomDeg)}°
              </span>
            </div>
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3">
              <DrawerRomSparkline samples={romHistory} targetDeg={targetRomDeg} />
            </div>
            {reps.length > 0 && (
              <div className="space-y-1">
                {reps.slice(-4).reverse().map((r) => (
                  <div
                    key={r.rep_index}
                    className="flex items-center justify-between rounded-lg bg-[var(--surface-well)] px-3 py-1.5 font-mono text-xs"
                  >
                    <span className="text-[var(--ink-muted)]">Rep #{r.rep_index}</span>
                    <span className="tabular-nums font-semibold">{Math.round(r.peak_rom_deg)}°</span>
                    <span className="tabular-nums text-[var(--ink-secondary)]">
                      {(r.hold_ms / 1000).toFixed(1)}s
                    </span>
                    <span className="tabular-nums font-semibold text-[var(--accent-ink)]">
                      {Math.round(r.trajectory_quality.quality_score_0_100)}%
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 6. Virtual Mirror Preview */}
          <section className="space-y-2.5 border-t border-[var(--border-hairline)] pt-4">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              Virtual Mirror
            </h3>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Virtual preview motion pattern">
              {VIRTUAL_PERSONAS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={virtualPersona === p.id}
                  onClick={() => onChangeVirtualPersona(p.id)}
                  className={`min-h-10 rounded-xl border px-2 text-xs font-semibold ${
                    virtualPersona === p.id
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                onLaunchVirtualPreview();
                onClose();
              }}
              className="btn-tactile min-h-11 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
            >
              Launch Virtual Preview
            </button>
          </section>

          {/* 7. Vision Diagnostics */}
          <section className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
            <h3 className="text-[11px] font-bold tracking-wider text-[var(--ink-muted)] uppercase">
              Vision Diagnostics
            </h3>

            {devices.length > 0 && (
              <div>
                <label htmlFor={camSelectId} className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                  Camera device
                </label>
                <CustomSelect
                  id={camSelectId}
                  sheetTitle="Select camera"
                  value={selectedDeviceId}
                  options={devices.map((d) => ({ value: d.deviceId, label: d.label }))}
                  onChange={onSelectDevice}
                />
              </div>
            )}

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3 font-mono text-[11px]">
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">FPS</span>
                  <span className="tabular-nums">{metrics ? metrics.fps.toFixed(0) : '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">Infer</span>
                  <span className="tabular-nums">
                    {metrics ? `${metrics.inferenceMs.toFixed(1)}ms` : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">WASM</span>
                  <span className="tabular-nums">
                    {metrics ? `${metrics.wasmMs.toFixed(2)}ms` : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">EMA</span>
                  <span className="tabular-nums">
                    {metrics ? `${metrics.thermal.emaLatencyMs.toFixed(1)}ms` : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">Pose/Hand</span>
                  <span className="tabular-nums">
                    {metrics ? `${metrics.poseHz}/${metrics.handsHz}Hz` : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">Freed</span>
                  <span className="tabular-nums">
                    {metrics ? `${metrics.bitmapsClosed}/${metrics.masksClosed}` : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">Dropped</span>
                  <span className="tabular-nums">{metrics ? metrics.droppedFrames : 0}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">SHA-256</span>
                  <span className="text-[var(--accent-ink)]">
                    {metrics?.modelsVerified ? 'Verified' : '—'}
                  </span>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5">
                <div className="inline-flex rounded-lg bg-[var(--surface-card)] p-0.5">
                  {(['lite', 'full'] as const).map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      aria-pressed={preferredTier === tier}
                      onClick={() => onChangeTier(tier)}
                      className={`min-h-8 rounded px-2.5 text-[11px] font-semibold ${
                        preferredTier === tier
                          ? 'bg-[var(--accent)] text-white'
                          : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {tier === 'lite' ? 'Fast (Lite)' : 'High (Full)'}
                    </button>
                  ))}
                </div>
                <div className="inline-flex rounded-lg bg-[var(--surface-card)] p-0.5">
                  {(['GPU', 'CPU'] as const).map((del) => (
                    <button
                      key={del}
                      type="button"
                      aria-pressed={preferredDelegate === del}
                      onClick={() => onChangeDelegate(del)}
                      className={`min-h-8 rounded px-2.5 text-[11px] font-semibold ${
                        preferredDelegate === del
                          ? 'bg-[var(--accent)] text-white'
                          : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {del}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={onSimulateContextLost}
                  aria-disabled={!stageActive}
                  className="ml-auto min-h-8 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2.5 text-[11px] font-semibold text-[var(--ink-secondary)]"
                >
                  Test Fallback
                </button>
              </div>
            </div>
          </section>
          </>
          )}
        </div>

        {/* Footer */}
        {stageActive && (
          <div className="shrink-0 border-t border-[var(--border-hairline)] px-5 py-3.5">
            <button
              type="button"
              onClick={() => {
                onStopSession();
                onClose();
              }}
              className="btn-tactile min-h-11 w-full rounded-xl border border-[var(--rose-border)] bg-[var(--rose-soft)] text-xs font-bold text-[var(--rose-ink)] hover:brightness-95"
            >
              Stop &amp; Return to Preview
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}
