import type { HemineglectMode } from '../accessibility/AccessibilityContext';
import type { VelocityPacerState } from './velocityPacer';

export interface TenFootHudOverlayProps {
  protocolName: string;
  statusLabel: string;
  statusDot: string;
  isPoseDriven: boolean;
  primaryAngleDeg: number;
  targetRomDeg: number;
  hasTargetRom: boolean;
  repCount: number;
  targetReps: number;
  fsmState: string;
  holdProgress: number;
  tapsCount: number;
  pacerEnabled: boolean;
  pacerState: VelocityPacerState | null;
  paused: boolean;
  safetyPaused: boolean;
  hemineglect: HemineglectMode;
  onTogglePause: () => void;
  onPainPause: () => void;
  onExitTenFoot: () => void;
}

/**
 * 10-Foot Active Rehab HUD (3 m readability).
 * Keeps the central 65% of the live camera clear, uses oversized tabular numerals,
 * >= 56px touch targets, and hemineglect-aware spatial ordering.
 */
export function TenFootHudOverlay({
  protocolName,
  statusLabel,
  statusDot,
  isPoseDriven,
  primaryAngleDeg,
  targetRomDeg,
  hasTargetRom,
  repCount,
  targetReps,
  fsmState,
  holdProgress,
  tapsCount,
  pacerEnabled,
  pacerState,
  paused,
  safetyPaused,
  hemineglect,
  onTogglePause,
  onPainPause,
  onExitTenFoot,
}: TenFootHudOverlayProps) {
  const reverseBottom = hemineglect === 'left';

  const pacerToneClass =
    pacerState?.sync === 'eccentric_rush' || pacerState?.sync === 'too_fast'
      ? 'border-amber-400/70 bg-amber-950/90 text-amber-100'
      : pacerState?.sync === 'hold_steady' || pacerState?.sync === 'on_pace'
        ? 'border-teal-400/70 bg-slate-950/90 text-teal-100'
        : 'stage-glass';

  return (
    <div className="pointer-events-none absolute inset-0 z-25 flex flex-col justify-between p-4 sm:p-5">
      {/* Top Peripheral Zone */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          <span className="stage-glass inline-flex min-h-11 items-center gap-2 rounded-full px-4 font-mono text-xs font-bold tracking-wider uppercase">
            <span aria-hidden="true" className={`status-pulse h-2.5 w-2.5 rounded-full ${statusDot}`} />
            {statusLabel}
          </span>
          <span className="stage-glass hidden min-h-11 items-center rounded-full px-4 text-sm font-semibold sm:inline-flex">
            {protocolName}
          </span>
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          {pacerEnabled && pacerState && (
            <span
              className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 font-mono text-xs font-bold tracking-wide uppercase ${pacerToneClass}`}
            >
              <span aria-hidden="true">
                {pacerState.phase === 'concentric'
                  ? '▲'
                  : pacerState.phase === 'hold'
                    ? '◆'
                    : pacerState.phase === 'eccentric'
                      ? '▼'
                      : '○'}
              </span>
              {pacerState.label}
            </span>
          )}

          <button
            type="button"
            onClick={onExitTenFoot}
            className="btn-tactile stage-glass inline-flex min-h-12 items-center gap-2 rounded-2xl px-4 text-xs font-bold tracking-wide uppercase hover:brightness-110"
          >
            Exit 10-Ft
            <kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[11px]">H</kbd>
          </button>
        </div>
      </div>

      {/* Bottom Peripheral Zone (Hemineglect-aware ordering) */}
      <div
        className={`flex flex-wrap items-end justify-between gap-4 ${
          reverseBottom ? 'flex-row-reverse' : ''
        }`}
      >
        {/* Oversized Angle / Rep / Mode Metrics */}
        <div className="stage-glass pointer-events-auto flex flex-wrap items-center gap-5 rounded-3xl px-6 py-4">
          {isPoseDriven ? (
            <>
              <div className="flex items-baseline gap-2">
                <span className="tabular-nums font-mono text-5xl leading-none font-bold sm:text-6xl">
                  {Math.round(primaryAngleDeg)}°
                </span>
                {hasTargetRom && (
                  <span className="tabular-nums font-mono text-lg font-medium opacity-75">
                    / {Math.round(targetRomDeg)}°
                  </span>
                )}
              </div>

              <div className="h-12 w-px bg-white/20" aria-hidden="true" />

              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline gap-2">
                  <span className="tabular-nums font-mono text-4xl leading-none font-bold text-teal-300 sm:text-5xl">
                    {String(repCount).padStart(2, '0')}
                  </span>
                  <span className="tabular-nums font-mono text-sm opacity-80">
                    / {targetReps} reps
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-bold tracking-wider text-teal-200 uppercase">
                    {fsmState}
                  </span>
                  <div className="h-2 w-28 overflow-hidden rounded-full bg-white/20">
                    <div
                      className="h-full rounded-full bg-teal-300"
                      style={{ width: `${Math.round(holdProgress * 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="flex items-baseline gap-3">
              <span className="tabular-nums font-mono text-5xl leading-none font-bold sm:text-6xl">
                {tapsCount}
              </span>
              <span className="font-mono text-lg opacity-80 uppercase">taps</span>
            </div>
          )}
        </div>

        {/* Oversized >=56px Accessible Safety & Pause Targets */}
        <div className="pointer-events-auto flex items-center gap-3">
          <button
            type="button"
            onClick={onTogglePause}
            className="btn-tactile stage-glass inline-flex min-h-14 min-w-[144px] items-center justify-center gap-2.5 rounded-2xl px-6 text-base font-bold hover:brightness-110"
          >
            <span>{paused || safetyPaused ? 'Resume' : 'Pause'}</span>
            <kbd className="rounded bg-white/15 px-2 py-0.5 font-mono text-xs">Space</kbd>
          </button>

          <button
            type="button"
            onClick={onPainPause}
            className="btn-tactile inline-flex min-h-14 min-w-[172px] items-center justify-center gap-2.5 rounded-2xl border-2 border-rose-300/80 bg-[#ad1437] px-6 text-base font-bold text-white shadow-lg hover:bg-[#c81841]"
          >
            <span aria-hidden="true">■</span>
            <span>I feel pain</span>
            <kbd className="rounded bg-black/25 px-2 py-0.5 font-mono text-xs">P</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
