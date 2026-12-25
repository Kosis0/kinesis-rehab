import { memo, useCallback, useId, useState } from 'react';
import type {
  SonificationConfig,
  SonificationMode,
  SpeechStatus,
  VoiceCommand,
} from '../audio/types';
import type { DemoPersona } from '../demo/poseSynth';
import type { LoadedProtocol } from '../demo/protocols';
import type { RepSummary } from '../demo/types';
import type { CameraDeviceInfo } from '../vision/camera';
import type {
  ActiveSide,
  VisionDelegate,
  VisionFrameOutput,
  VisionTier,
  VisionWorkerMetrics,
} from '../vision/types';
import {
  OPPOSITION_TARGETS,
  type LowerBodyMetricsLike,
  type PostureMetricsLike,
} from './overlayRenderer';
import { getStudioMode, type StudioModeId } from './studioModes';

type VisionFrameOutputExtended = VisionFrameOutput & {
  postureMetrics?: PostureMetricsLike | null;
  lowerBodyMetrics?: LowerBodyMetricsLike | null;
};

export interface RomPoint {
  primary: number;
  secondary: number | null;
}

export interface CalibrationProgressState {
  status: 'idle' | 'collecting' | 'done' | 'error';
  collected: number;
  target: number;
  message?: string;
}

export interface TelemetryRailProps {
  stageMode: 'standby' | 'camera' | 'virtual';
  studioMode: StudioModeId;
  modeProtocols: readonly LoadedProtocol[];
  allProtocols: readonly LoadedProtocol[];
  protocol: LoadedProtocol;
  onSelectProtocol: (protocolId: string) => void;
  activeSide: ActiveSide;
  onChangeSide: (side: ActiveSide) => void;
  targetRomDeg: number;
  defaultTargetRomDeg: number;
  onChangeTargetRom: (deg: number) => void;
  onResetTargetRom: () => void;
  devices: readonly CameraDeviceInfo[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  virtualPersona: DemoPersona;
  onChangeVirtualPersona: (persona: DemoPersona) => void;
  output: VisionFrameOutput | null;
  romHistory: readonly RomPoint[];
  reps: readonly RepSummary[];
  ikCal: CalibrationProgressState;
  onCalibrateIk: () => void;
  onCalibrateNeutralPosture?: () => void;
  onOpenSafetyCheck: () => void;
  sonificationConfig: SonificationConfig;
  onChangeSonificationMode: (mode: SonificationMode) => void;
  onChangeSonificationVolume: (volume: number) => void;
  speechStatus: SpeechStatus;
  onToggleSpeechListening: () => void;
  onToggleSpeechMuted: () => void;
  onTestVoiceCommand: (cmd: VoiceCommand) => void;
  preferredTier: VisionTier;
  onChangeTier: (tier: VisionTier) => void;
  preferredDelegate: VisionDelegate;
  onChangeDelegate: (delegate: VisionDelegate) => void;
  onSimulateContextLost: () => void;
}

const FINGER_LABELS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'] as const;

const VIRTUAL_PERSONAS: ReadonlyArray<{ id: DemoPersona; label: string }> = [
  { id: 'healthy', label: 'Smooth' },
  { id: 'frozen_shoulder', label: 'Hike' },
  { id: 'post_stroke', label: 'Lean' },
  { id: 'rushed', label: 'Rushed' },
];

const QUICK_TEST_COMMANDS: ReadonlyArray<{ cmd: VoiceCommand; label: string }> = [
  { cmd: 'start', label: 'Start' },
  { cmd: 'pause', label: 'Pause' },
  { cmd: 'pain', label: 'Pain' },
  { cmd: 'calibrate', label: 'Calibrate' },
];

const RomSparkline = memo(function RomSparkline({
  samples,
  targetDeg,
}: {
  samples: readonly RomPoint[];
  targetDeg: number;
}) {
  const w = 280;
  const h = 68;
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

  const targetY = mapY(targetDeg);
  let primaryPath = '';
  let secondaryPath = '';
  for (let i = 0; i < n; i += 1) {
    const pt = samples[i]!;
    const x = padX + i * invN;
    const xs = x.toFixed(1);
    primaryPath += `${i === 0 ? 'M' : 'L'}${xs},${mapY(pt.primary).toFixed(1)}`;
    if (pt.secondary !== null) {
      secondaryPath += `${secondaryPath.length === 0 ? 'M' : 'L'}${xs},${mapY(pt.secondary).toFixed(1)}`;
    }
  }
  const last = n > 0 ? samples[n - 1] : undefined;

  return (
    <svg
      role="img"
      aria-label={`Live range of motion trace against ${Math.round(targetDeg)} degree target`}
      viewBox={`0 0 ${w} ${h}`}
      className="h-[68px] w-full overflow-visible"
    >
      <line
        x1={padX}
        y1={targetY}
        x2={w - padX}
        y2={targetY}
        stroke="var(--accent)"
        strokeOpacity="0.45"
        strokeWidth="1"
        strokeDasharray="4 4"
      />
      {secondaryPath && (
        <path
          d={secondaryPath}
          fill="none"
          stroke="#0ea5e9"
          strokeWidth="1.4"
          strokeOpacity="0.7"
          strokeLinejoin="round"
        />
      )}
      {primaryPath && (
        <path
          d={primaryPath}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {last && (
        <circle
          cx={padX + (n - 1) * invN}
          cy={mapY(last.primary)}
          r="3.2"
          fill="var(--accent)"
          stroke="var(--surface-card)"
          strokeWidth="1.5"
        />
      )}
    </svg>
  );
});

const ExerciseControlsCard = memo(function ExerciseControlsCard({
  stageMode,
  studioMode,
  modeProtocols,
  protocol,
  onSelectProtocol,
  activeSide,
  onChangeSide,
  targetRomDeg,
  defaultTargetRomDeg,
  onChangeTargetRom,
  onResetTargetRom,
  virtualPersona,
  onChangeVirtualPersona,
  ikCal,
  onCalibrateIk,
}: {
  stageMode: 'standby' | 'camera' | 'virtual';
  studioMode: StudioModeId;
  modeProtocols: readonly LoadedProtocol[];
  protocol: LoadedProtocol;
  onSelectProtocol: (protocolId: string) => void;
  activeSide: ActiveSide;
  onChangeSide: (side: ActiveSide) => void;
  targetRomDeg: number;
  defaultTargetRomDeg: number;
  onChangeTargetRom: (deg: number) => void;
  onResetTargetRom: () => void;
  virtualPersona: DemoPersona;
  onChangeVirtualPersona: (persona: DemoPersona) => void;
  ikCal: CalibrationProgressState;
  onCalibrateIk: () => void;
}) {
  const romSliderId = useId();
  const modeDef = getStudioMode(studioMode);
  const isPoseDriven =
    studioMode === 'full_body' ||
    studioMode === 'posture' ||
    studioMode === 'balance' ||
    studioMode === 'complete';
  const hasRomTarget = isPoseDriven && protocol.meta.fsm.target_deg > 0;
  const showSideToggle = (isPoseDriven || studioMode === 'fine_motor') && protocol.meta.bilateral;
  const activeSession = stageMode !== 'standby';

  const currentCal = modeDef.calibrationKind === 'ik' ? ikCal : null;
  const isCalibrating = currentCal?.status === 'collecting';

  const handlePrimaryCalibrate = () => {
    onCalibrateIk();
  };

  return (
    <section className="studio-card rounded-2xl p-4">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-[var(--ink-secondary)] uppercase">
          {modeDef.label}
        </h2>
        <button
          type="button"
          onClick={handlePrimaryCalibrate}
          aria-disabled={!activeSession || isCalibrating}
          className="inline-flex min-h-7 items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-ink)] transition hover:brightness-95"
        >
          {isCalibrating && currentCal
            ? `Calibrating ${currentCal.collected}/${currentCal.target}`
            : modeDef.calibrationLabel}
        </button>
      </div>

      {/* Mode-scoped drill picker pills */}
      <div className="flex flex-col gap-1.5" role="group" aria-label="Exercises for this mode">
        {modeProtocols.map((p) => {
          const selected = p.id === protocol.id;
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelectProtocol(p.id)}
              className={`flex min-h-9 items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-medium transition ${
                selected
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
              }`}
            >
              <span className="truncate pr-2">{p.meta.name}</span>
              {selected && (
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Side & Target ROM */}
      {(showSideToggle || hasRomTarget) && (
        <div className="mt-3 space-y-2.5 border-t border-[var(--border-hairline)] pt-3">
          {showSideToggle && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--ink-secondary)]">Side</span>
              <div
                role="group"
                aria-label="Tracked side"
                className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--surface-well)] p-0.5"
              >
                {(
                  [
                    { id: 'left', label: 'Left' },
                    { id: 'right', label: 'Right' },
                    { id: 'bilateral', label: 'Both' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={activeSide === s.id}
                    onClick={() => onChangeSide(s.id)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                      activeSide === s.id
                        ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {hasRomTarget && (
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <label htmlFor={romSliderId} className="font-medium text-[var(--ink-secondary)]">
                  Target Angle
                </label>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums font-mono font-semibold text-[var(--ink-primary)]">
                    {Math.round(targetRomDeg)}°
                  </span>
                  {Math.round(targetRomDeg) !== Math.round(defaultTargetRomDeg) && (
                    <button
                      type="button"
                      onClick={onResetTargetRom}
                      className="text-[10.5px] font-medium text-[var(--accent-ink)] hover:underline"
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
        </div>
      )}

      {/* Virtual Preview subject selector (only shown during virtual preview) */}
      {stageMode === 'virtual' && isPoseDriven && (
        <div className="mt-3 border-t border-[var(--border-hairline)] pt-2.5">
          <div className="mb-1.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
            Preview motion pattern
          </div>
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="Virtual preview pattern">
            {VIRTUAL_PERSONAS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={virtualPersona === p.id}
                onClick={() => onChangeVirtualPersona(p.id)}
                className={`rounded-lg border px-1.5 py-1 text-[11px] font-medium transition ${
                  virtualPersona === p.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
});

const AudioSettingsCard = memo(function AudioSettingsCard({
  stageMode,
  allProtocols,
  protocolId,
  onSelectProtocol,
  devices,
  selectedDeviceId,
  onSelectDevice,
  onOpenSafetyCheck,
  sonificationConfig,
  onChangeSonificationMode,
  onChangeSonificationVolume,
  speechStatus,
  onToggleSpeechListening,
  onToggleSpeechMuted,
  onTestVoiceCommand,
  preferredTier,
  onChangeTier,
  preferredDelegate,
  onChangeDelegate,
  onSimulateContextLost,
  moreOpen,
  onToggleMore,
  metrics,
}: {
  stageMode: 'standby' | 'camera' | 'virtual';
  allProtocols: readonly LoadedProtocol[];
  protocolId: string;
  onSelectProtocol: (protocolId: string) => void;
  devices: readonly CameraDeviceInfo[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  onOpenSafetyCheck: () => void;
  sonificationConfig: SonificationConfig;
  onChangeSonificationMode: (mode: SonificationMode) => void;
  onChangeSonificationVolume: (volume: number) => void;
  speechStatus: SpeechStatus;
  onToggleSpeechListening: () => void;
  onToggleSpeechMuted: () => void;
  onTestVoiceCommand: (cmd: VoiceCommand) => void;
  preferredTier: VisionTier;
  onChangeTier: (tier: VisionTier) => void;
  preferredDelegate: VisionDelegate;
  onChangeDelegate: (delegate: VisionDelegate) => void;
  onSimulateContextLost: () => void;
  moreOpen: boolean;
  onToggleMore: () => void;
  metrics: VisionWorkerMetrics | null;
}) {
  const morePanelId = useId();
  const camSelectId = useId();
  const allProtoSelectId = useId();
  const volSliderId = useId();
  const activeSession = stageMode !== 'standby';

  return (
    <section className="studio-card rounded-2xl p-4">
      <div className="space-y-3">
        {/* Audio mode */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--ink-secondary)]">Audio</span>
          <div
            role="group"
            aria-label="Audio feedback mode"
            className="grid grid-cols-3 gap-0.5 rounded-lg bg-[var(--surface-well)] p-0.5"
          >
            {(
              [
                { id: 'off', label: 'Off' },
                { id: 'minimal', label: 'Chimes' },
                { id: 'harmonic', label: 'Harmonic' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={sonificationConfig.mode === m.id}
                onClick={() => onChangeSonificationMode(m.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  sonificationConfig.mode === m.id
                    ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {sonificationConfig.mode !== 'off' && (
          <div className="flex items-center gap-2.5">
            <label htmlFor={volSliderId} className="text-[11px] text-[var(--ink-muted)]">
              Vol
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
            <span className="tabular-nums w-8 text-right font-mono text-[10.5px] text-[var(--ink-muted)]">
              {Math.round(sonificationConfig.volume * 100)}%
            </span>
          </div>
        )}

        {/* Voice / TTS compact row */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleSpeechListening}
            className={`flex-1 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              speechStatus.listening
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
            }`}
          >
            {speechStatus.listening ? 'Stop Mic' : 'Voice Mic'}
          </button>
          <button
            type="button"
            aria-pressed={speechStatus.muted}
            onClick={onToggleSpeechMuted}
            className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              speechStatus.muted
                ? 'border-[var(--amber)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {speechStatus.muted ? 'TTS Muted' : 'TTS On'}
          </button>
        </div>

        {speechStatus.listening && (
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-well)]">
              <div
                className="h-full rounded-full bg-[var(--accent)]"
                style={{ width: `${Math.min(100, Math.round(speechStatus.micLevel01 * 100))}%` }}
              />
            </div>
            <span className="font-mono text-[10px] text-[var(--ink-muted)]">
              {speechStatus.echoSuppressed ? 'ECHO' : speechStatus.vadActive ? 'VOICE' : 'READY'}
            </span>
          </div>
        )}

        {/* Collapsible Settings, Safety & Engine Diagnostics */}
        <div className="border-t border-[var(--border-hairline)] pt-2.5">
          <h3 className="m-0">
            <button
              type="button"
              aria-expanded={moreOpen}
              aria-controls={morePanelId}
              onClick={onToggleMore}
              className="flex w-full items-center justify-between rounded-lg py-1 text-left text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <span>Technical &amp; Safety</span>
              <span aria-hidden="true" className="font-mono text-[11px]">
                {moreOpen ? '−' : '+'}
              </span>
            </button>
          </h3>

          {moreOpen && (
            <div id={morePanelId} className="mt-3 space-y-3 text-[11px]">
              {/* Camera picker */}
              {devices.length > 0 && (
                <div>
                  <label
                    htmlFor={camSelectId}
                    className="mb-1 block font-medium text-[var(--ink-secondary)]"
                  >
                    Camera device
                  </label>
                  <select
                    id={camSelectId}
                    value={selectedDeviceId}
                    onChange={(e) => onSelectDevice(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-well)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                  >
                    {devices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* All 13 protocols shortcut */}
              <div>
                <label
                  htmlFor={allProtoSelectId}
                  className="mb-1 block font-medium text-[var(--ink-secondary)]"
                >
                  All 13 clinical protocols
                </label>
                <select
                  id={allProtoSelectId}
                  value={protocolId}
                  onChange={(e) => onSelectProtocol(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-well)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                >
                  {allProtocols.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.meta.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Safety check */}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={onOpenSafetyCheck}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-well)] px-2.5 py-1 font-semibold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                >
                  Safety Check
                </button>
              </div>

              {/* Quick command triggers & hotkeys */}
              <div>
                <div className="mb-1 font-medium text-[var(--ink-secondary)]">
                  Voice &amp; hotkey test
                </div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_TEST_COMMANDS.map((q) => (
                    <button
                      key={q.cmd}
                      type="button"
                      onClick={() => onTestVoiceCommand(q.cmd)}
                      className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-well)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    >
                      “{q.label}”
                    </button>
                  ))}
                </div>
                <div className="mt-1.5 font-mono text-[10px] text-[var(--ink-muted)]">
                  Space Pause · P Pain · S Stop · C Calibrate · R Reset
                </div>
              </div>

              {/* Engine performance telemetry */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2.5 font-mono text-[10.5px]">
                <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">FPS</span>
                    <span className="tabular-nums text-[var(--ink-primary)]">
                      {metrics ? metrics.fps.toFixed(0) : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">Infer</span>
                    <span className="tabular-nums text-[var(--ink-primary)]">
                      {metrics ? `${metrics.inferenceMs.toFixed(1)}ms` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">WASM</span>
                    <span className="tabular-nums text-[var(--ink-primary)]">
                      {metrics ? `${metrics.wasmMs.toFixed(2)}ms` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">EMA</span>
                    <span className="tabular-nums text-[var(--ink-primary)]">
                      {metrics ? `${metrics.thermal.emaLatencyMs.toFixed(1)}ms` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">P/H/F Hz</span>
                    <span className="tabular-nums text-[var(--ink-primary)]">
                      {metrics ? `${metrics.poseHz}/${metrics.handsHz}` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">Freed</span>
                    <span className="tabular-nums text-[var(--ink-primary)]">
                      {metrics ? `${metrics.bitmapsClosed}/${metrics.masksClosed}` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">Dropped</span>
                    <span className="tabular-nums text-[var(--ink-primary)]">
                      {metrics ? metrics.droppedFrames : 0}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">SHA-256</span>
                    <span className="text-[var(--accent-ink)]">
                      {metrics?.modelsVerified ? 'Verified' : stageMode === 'virtual' ? 'Synthetic' : '—'}
                    </span>
                  </div>
                </div>

                {/* Precision tier & Delegate toggles */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-hairline)] pt-2">
                  <div className="inline-flex rounded-md bg-[var(--surface-card)] p-0.5">
                    {(['full', 'lite'] as const).map((tier) => (
                      <button
                        key={tier}
                        type="button"
                        aria-pressed={preferredTier === tier}
                        onClick={() => onChangeTier(tier)}
                        className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                          preferredTier === tier
                            ? 'bg-[var(--accent)] text-white'
                            : 'text-[var(--ink-muted)]'
                        }`}
                      >
                        {tier === 'full' ? 'High' : 'Fast'}
                      </button>
                    ))}
                  </div>
                  <div className="inline-flex rounded-md bg-[var(--surface-card)] p-0.5">
                    {(['GPU', 'CPU'] as const).map((del) => (
                      <button
                        key={del}
                        type="button"
                        aria-pressed={preferredDelegate === del}
                        onClick={() => onChangeDelegate(del)}
                        className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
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
                    aria-disabled={!activeSession}
                    className="ml-auto rounded border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]"
                  >
                    Test Fallback
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
});

export const TelemetryRail = memo(function TelemetryRail(props: TelemetryRailProps) {
  const {
    stageMode,
    studioMode,
    modeProtocols,
    allProtocols,
    protocol,
    onSelectProtocol,
    activeSide,
    onChangeSide,
    targetRomDeg,
    defaultTargetRomDeg,
    onChangeTargetRom,
    onResetTargetRom,
    devices,
    selectedDeviceId,
    onSelectDevice,
    virtualPersona,
    onChangeVirtualPersona,
    output,
    romHistory,
    reps,
    ikCal,
    onCalibrateIk,
    onCalibrateNeutralPosture,
    onOpenSafetyCheck,
    sonificationConfig,
    onChangeSonificationMode,
    onChangeSonificationVolume,
    speechStatus,
    onToggleSpeechListening,
    onToggleSpeechMuted,
    onTestVoiceCommand,
    preferredTier,
    onChangeTier,
    preferredDelegate,
    onChangeDelegate,
    onSimulateContextLost,
  } = props;

  const [moreOpen, setMoreOpen] = useState(false);
  const handleToggleMore = useCallback(() => setMoreOpen((v) => !v), []);

  const isPoseDriven =
    studioMode === 'full_body' ||
    studioMode === 'posture' ||
    studioMode === 'balance' ||
    studioMode === 'complete';

  const telemetry = output?.poseResult?.telemetry ?? null;
  const readiness = output?.readiness ?? null;
  const primaryHand = output?.hands[0]?.result ?? null;
  const metrics = output?.metrics ?? null;

  const activeComps = telemetry?.active_compensations ?? [];
  const lastGesture = output?.gestureEvent ?? primaryHand?.gesture ?? null;

  const outExt = output as VisionFrameOutputExtended | null;
  const posture = outExt?.postureMetrics ?? null;
  const lowerBody = outExt?.lowerBodyMetrics ?? null;
  const seatedFallback =
    output?.overlay.pose !== null &&
    output !== null &&
    ((output.overlay.pose.imageLandmarks[23]?.visibility ?? 1) < 0.45 ||
      (output.overlay.pose.imageLandmarks[24]?.visibility ?? 1) < 0.45);

  return (
    <aside aria-label="Exercise controls and live metrics" className="flex min-w-0 flex-col gap-3">
      {/* CARD 1: Exercise & Controls (memoized: 0 reconciliations during live telemetry ticks) */}
      <ExerciseControlsCard
        stageMode={stageMode}
        studioMode={studioMode}
        modeProtocols={modeProtocols}
        protocol={protocol}
        onSelectProtocol={onSelectProtocol}
        activeSide={activeSide}
        onChangeSide={onChangeSide}
        targetRomDeg={targetRomDeg}
        defaultTargetRomDeg={defaultTargetRomDeg}
        onChangeTargetRom={onChangeTargetRom}
        onResetTargetRom={onResetTargetRom}
        virtualPersona={virtualPersona}
        onChangeVirtualPersona={onChangeVirtualPersona}
        ikCal={ikCal}
        onCalibrateIk={onCalibrateIk}
      />

      {/* CARD 2: Live Metrics & Readiness */}
      <section className="studio-card rounded-2xl p-4">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-semibold tracking-wide text-[var(--ink-secondary)] uppercase">
            Live Metrics
          </h2>
          {readiness && (
            <span className="tabular-nums font-mono text-[10.5px] text-[var(--ink-muted)]">
              ±{readiness.estimated_error_deg.toFixed(1)}° est.
            </span>
          )}
        </div>

        {/* Track All unified multi-sensor matrix */}
        {studioMode === 'complete' && (
          <div className="mb-3 grid grid-cols-2 gap-1.5">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
              <div className="text-[10px] font-medium text-[var(--ink-muted)]">Body ROM</div>
              <div className="tabular-nums font-mono text-sm font-semibold text-[var(--ink-primary)]">
                {telemetry ? `${Math.round(telemetry.primary_angle_deg)}°` : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
              <div className="text-[10px] font-medium text-[var(--ink-muted)]">Hands / Taps</div>
              <div className="tabular-nums font-mono text-sm font-semibold text-[var(--ink-primary)]">
                {output?.overlay.hands.length ?? 0} live · {primaryHand?.opposition_summary.tap_count ?? 0}
              </div>
            </div>
          </div>
        )}

        {/* Dedicated Posture & Neck clinical panel */}
        {studioMode === 'posture' && (
          <div className="mb-3 space-y-2.5">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2.5">
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <span className="font-medium text-[var(--ink-secondary)]">Posture score</span>
                <span
                  className={`tabular-nums font-mono font-semibold ${
                    posture?.status === 'correct_now'
                      ? 'text-[var(--rose)]'
                      : posture?.status === 'mild_drift'
                        ? 'text-[var(--amber)]'
                        : 'text-[var(--accent-ink)]'
                  }`}
                >
                  {posture?.postureScore0To100 !== undefined
                    ? `${Math.round(posture.postureScore0To100)}%`
                    : '—'}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-card)]">
                <div
                  className="h-full rounded-full transition-[width]"
                  style={{
                    width: `${Math.min(100, Math.max(0, posture?.postureScore0To100 ?? 0))}%`,
                    backgroundColor:
                      posture?.status === 'correct_now'
                        ? 'var(--rose)'
                        : posture?.status === 'mild_drift'
                          ? 'var(--amber)'
                          : 'var(--accent)',
                  }}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Shoulders</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {posture?.shoulderTiltDeg !== undefined
                    ? `${posture.shoulderTiltDeg >= 0 ? '+' : ''}${posture.shoulderTiltDeg.toFixed(1)}°`
                    : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Head Roll</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {posture?.headRollDeg !== undefined
                    ? `${posture.headRollDeg >= 0 ? '+' : ''}${posture.headRollDeg.toFixed(1)}°`
                    : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Head Pitch</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {posture?.headPitchDeg !== undefined
                    ? `${posture.headPitchDeg >= 0 ? '+' : ''}${posture.headPitchDeg.toFixed(1)}°`
                    : '—'}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-[var(--ink-secondary)]">Forward head</span>
              <span className="font-mono font-semibold text-[var(--ink-primary)]">
                {posture?.forwardHeadDelta !== undefined
                  ? Math.abs(posture.forwardHeadDelta) > 0.08
                    ? `Drift ${posture.forwardHeadDelta.toFixed(2)}`
                    : 'Neutral'
                  : 'Waiting…'}
              </span>
            </div>

            {onCalibrateNeutralPosture && (
              <button
                type="button"
                onClick={onCalibrateNeutralPosture}
                aria-disabled={stageMode === 'standby'}
                className="w-full rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-ink)] transition hover:brightness-95"
              >
                {posture?.calibratedBaseline ? 'Reset Neutral Posture' : 'Set Neutral Posture'}
              </button>
            )}
          </div>
        )}

        {/* Dedicated Balance & Lower Body clinical panel */}
        {studioMode === 'balance' && (
          <div className="mb-3 space-y-2">
            <div className="grid grid-cols-2 gap-1.5">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Knee Flex (L / R)</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {lowerBody?.leftKneeFlexDeg !== undefined ? `${Math.round(lowerBody.leftKneeFlexDeg)}°` : '—'} /{' '}
                  {lowerBody?.rightKneeFlexDeg !== undefined ? `${Math.round(lowerBody.rightKneeFlexDeg)}°` : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Valgus (L / R)</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {lowerBody?.leftValgusDeg !== undefined ? `${lowerBody.leftValgusDeg.toFixed(1)}°` : '—'} /{' '}
                  {lowerBody?.rightValgusDeg !== undefined ? `${lowerBody.rightValgusDeg.toFixed(1)}°` : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Hip Level</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {lowerBody?.hipLevelDeg !== undefined
                    ? `${lowerBody.hipLevelDeg >= 0 ? '+' : ''}${lowerBody.hipLevelDeg.toFixed(1)}°`
                    : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Symmetry</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--accent-ink)]">
                  {lowerBody?.stanceSymmetryPct !== undefined
                    ? `${Math.round(lowerBody.stanceSymmetryPct)}%`
                    : '—'}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Sit-to-Stand phase</span>
              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--accent-ink)] uppercase">
                {lowerBody?.phase ?? 'waiting'}
              </span>
            </div>
          </div>
        )}

        {/* Full Body quick clinical stats row */}
        {studioMode === 'full_body' && (
          <div className="mb-3 space-y-2">
            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">ROM</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {telemetry ? `${Math.round(telemetry.primary_angle_deg)}°` : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">LDLJ</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-primary)]">
                  {telemetry?.last_rep_ldlj != null ? telemetry.last_rep_ldlj.toFixed(1) : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">LSI</div>
                <div className="tabular-nums font-mono text-xs font-semibold text-[var(--accent-ink)]">
                  {telemetry?.last_rep_lsi_pct != null ? `${Math.round(telemetry.last_rep_lsi_pct)}%` : '—'}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Hold / View</span>
              <span className="font-mono text-[10.5px] font-medium text-[var(--ink-primary)]">
                {Math.round((telemetry?.hold_progress ?? 0) * 100)}% ·{' '}
                {seatedFallback ? 'Seated desk' : 'Full body'}
              </span>
            </div>
          </div>
        )}

        {/* Pose / Posture / Lower Body / Track All kinematics */}
        {isPoseDriven && (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-2.5">
              <div className="mb-1 flex items-center justify-between text-[10.5px] text-[var(--ink-muted)]">
                <span>Angle trace</span>
                <span className="tabular-nums font-mono">
                  {telemetry ? `${telemetry.primary_angle_deg.toFixed(0)}°` : '0°'} /{' '}
                  {Math.round(targetRomDeg)}°
                </span>
              </div>
              <RomSparkline samples={romHistory} targetDeg={targetRomDeg} />
            </div>

            {/* Alignment / Compensation pill */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
              <span className="text-[var(--ink-secondary)]">Form &amp; alignment</span>
              {activeComps.length === 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-medium text-[var(--accent-ink)]">
                  Clean alignment
                </span>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {activeComps.map((c) => (
                    <span
                      key={c}
                      className="rounded-full bg-[var(--amber-soft)] px-2 py-0.5 font-medium text-[var(--amber-ink)]"
                    >
                      {c.replace(/_/g, ' ')}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Compact recent reps */}
            {reps.length > 0 && (
              <div className="border-t border-[var(--border-hairline)] pt-2">
                <div className="mb-1 text-[10.5px] font-medium text-[var(--ink-muted)]">
                  Recent reps
                </div>
                <div className="space-y-1">
                  {reps.slice(-3).reverse().map((r) => (
                    <div
                      key={r.rep_index}
                      className="flex items-center justify-between rounded-lg bg-[var(--surface-well)] px-2.5 py-1 font-mono text-[11px]"
                    >
                      <span className="text-[var(--ink-muted)]">#{r.rep_index}</span>
                      <span className="tabular-nums font-semibold text-[var(--ink-primary)]">
                        {Math.round(r.peak_rom_deg)}°
                      </span>
                      <span className="tabular-nums text-[var(--ink-secondary)]">
                        {(r.hold_ms / 1000).toFixed(1)}s
                      </span>
                      <span className="tabular-nums font-semibold text-[var(--accent-ink)]">
                        {Math.round(r.trajectory_quality.quality_score_0_100)}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Hands & Fine-Motor metrics */}
        {studioMode === 'fine_motor' && (
          <div className="space-y-2.5">
            <div className="space-y-1.5">
              {FINGER_LABELS.map((label, idx) => {
                const curl = primaryHand?.curls[idx];
                const total = curl ? curl.mcp_deg + curl.pip_deg + curl.dip_deg : 0;
                const pct = Math.max(0, Math.min(100, (total / 255) * 100));
                return (
                  <div key={label} className="grid grid-cols-[50px_1fr_36px] items-center gap-2 text-[11px]">
                    <span className="text-[var(--ink-secondary)]">{label}</span>
                    <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-well)]">
                      <div
                        className="h-full rounded-full bg-[var(--accent)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="tabular-nums text-right font-mono text-[var(--ink-primary)]">
                      {Math.round(total)}°
                    </span>
                  </div>
                );
              })}
            </div>

            {protocol.id === 'hand_thumb_opposition' && (
              <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--surface-well)] p-2 text-center">
                <div>
                  <div className="text-[10px] text-[var(--ink-muted)]">Taps</div>
                  <div className="tabular-nums font-mono text-sm font-semibold text-[var(--ink-primary)]">
                    {primaryHand?.opposition_summary.tap_count ?? 0}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--ink-muted)]">Accuracy</div>
                  <div className="tabular-nums font-mono text-sm font-semibold text-[var(--accent-ink)]">
                    {Math.round(primaryHand?.opposition_summary.accuracy_pct ?? 100)}%
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--ink-muted)]">Mean ITI</div>
                  <div className="tabular-nums font-mono text-sm font-semibold text-[var(--ink-primary)]">
                    {Math.round(primaryHand?.opposition_summary.iti_mean_ms ?? 0)}ms
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Sequence / Gesture</span>
              <div className="flex items-center gap-1">
                {OPPOSITION_TARGETS.map((t, idx) => {
                  const nextIdx = (primaryHand?.opposition_summary.correct_sequence_taps ?? 0) % 4;
                  const active = idx === nextIdx;
                  return (
                    <span
                      key={t.code}
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] font-bold ${
                        active
                          ? 'bg-[var(--accent)] text-white'
                          : 'bg-[var(--surface-well)] text-[var(--ink-muted)]'
                      }`}
                    >
                      {t.code}
                    </span>
                  );
                })}
                {lastGesture && (
                  <span className="ml-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-ink)]">
                    {lastGesture.name.replace(/_/g, ' ')}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Slim 1-row Readiness Bar */}
        <div className="mt-3 border-t border-[var(--border-hairline)] pt-2.5">
          <div className="grid grid-cols-4 gap-1 text-center">
            {(
              [
                { label: 'Frame', ok: readiness?.framing_ok ?? null },
                { label: 'Dist', ok: readiness?.distance_ok ?? null },
                { label: 'Angle', ok: readiness?.plane_ok ?? null },
                { label: 'Light', ok: readiness?.lighting_ok ?? null },
              ] as const
            ).map((item) => (
              <div
                key={item.label}
                className={`rounded-lg px-1.5 py-1 text-[10.5px] font-medium ${
                  item.ok === true
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : item.ok === false
                      ? 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                      : 'bg-[var(--surface-well)] text-[var(--ink-muted)]'
                }`}
              >
                {item.ok === true ? '✓ ' : item.ok === false ? '! ' : ''}
                {item.label}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CARD 3: Audio, Voice & Collapsible Settings / Diagnostics (memoized: 0 reconciliations when collapsed) */}
      <AudioSettingsCard
        stageMode={stageMode}
        allProtocols={allProtocols}
        protocolId={protocol.id}
        onSelectProtocol={onSelectProtocol}
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelectDevice={onSelectDevice}
        onOpenSafetyCheck={onOpenSafetyCheck}
        sonificationConfig={sonificationConfig}
        onChangeSonificationMode={onChangeSonificationMode}
        onChangeSonificationVolume={onChangeSonificationVolume}
        speechStatus={speechStatus}
        onToggleSpeechListening={onToggleSpeechListening}
        onToggleSpeechMuted={onToggleSpeechMuted}
        onTestVoiceCommand={onTestVoiceCommand}
        preferredTier={preferredTier}
        onChangeTier={onChangeTier}
        preferredDelegate={preferredDelegate}
        onChangeDelegate={onChangeDelegate}
        onSimulateContextLost={onSimulateContextLost}
        moreOpen={moreOpen}
        onToggleMore={handleToggleMore}
        metrics={moreOpen ? metrics : null}
      />
    </aside>
  );
});
