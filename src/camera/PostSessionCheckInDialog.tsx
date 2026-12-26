import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  adaptSilbernagelDose,
  computeRestingPainTrendRising,
  loadClinicalStore,
  saveClinicalStore,
  type DoseDecision,
  type StoredSession,
} from '../clinical/clinicalLogic';
import { syncSessionToVault } from '../clinical/vaultBridge';
import type { LoadedProtocol } from '../demo/protocols';
import type { RepSummary } from '../demo/types';

export interface PostSessionCheckInDialogProps {
  open: boolean;
  protocol: LoadedProtocol;
  repCount: number;
  meanRomDeg: number;
  peakRomDeg: number;
  meanLdlj: number | null;
  meanLsiPct: number | null;
  meanConfidence?: number | null;
  estimatedErrorDeg?: number | null;
  reps?: readonly RepSummary[];
  onClose: () => void;
  onSaved: (decision: DoseDecision) => void;
}

const PAIN_LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
const RPE_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

function localDateIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function PostSessionCheckInDialog({
  open,
  protocol,
  repCount,
  meanRomDeg,
  peakRomDeg,
  meanLdlj,
  meanLsiPct,
  meanConfidence = null,
  estimatedErrorDeg = null,
  reps = [],
  onClose,
  onSaved,
}: PostSessionCheckInDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [pain, setPain] = useState(2);
  const [rpe, setRpe] = useState(5);
  const [restingTrendRising, setRestingTrendRising] = useState(false);

  const store = useMemo(() => loadClinicalStore(), [open]);
  const autoRestingTrendRising = useMemo(
    () => computeRestingPainTrendRising(store.dailyCheckIns),
    [store.dailyCheckIns],
  );
  const effectiveRestingTrendRising = restingTrendRising || autoRestingTrendRising;
  const ceilingDeg = Math.max(protocol.meta.fsm.target_deg + 20, store.currentDose.targetRomDeg + 15, 130);

  const decision = useMemo(
    () =>
      adaptSilbernagelDose(
        store.currentDose,
        pain,
        false,
        effectiveRestingTrendRising,
        meanRomDeg > 0 ? meanRomDeg : store.currentDose.targetRomDeg,
        ceilingDeg,
      ),
    [ceilingDeg, effectiveRestingTrendRising, meanRomDeg, pain, store.currentDose],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleSave = () => {
    const latestStore = loadClinicalStore();
    const todayIso = localDateIso();
    const session: StoredSession = {
      id: `sess-${Date.now()}`,
      dateIso: todayIso,
      protocolId: protocol.id,
      protocolName: protocol.meta.name,
      meanRomDeg: Math.round((meanRomDeg > 0 ? meanRomDeg : decision.nextDose.targetRomDeg) * 10) / 10,
      peakRomDeg: Math.round((peakRomDeg > 0 ? peakRomDeg : meanRomDeg) * 10) / 10,
      repCount: Math.max(1, repCount),
      meanLdlj,
      meanLsiPct,
      meanConfidence,
      estimatedErrorDeg,
      postPain010: pain,
      postRpe110: rpe,
      zone: decision.zone,
      nextDayFlare: false,
      restingPainTrendRising: effectiveRestingTrendRising,
    };

    const nextRhythm = latestStore.rhythm.map((day) =>
      day.dateIso === todayIso || day.label === 'Today'
        ? {
            ...day,
            kind: decision.zone === 'red' ? ('deload' as const) : ('completed' as const),
            note: `${session.repCount} reps · ${decision.zone.toUpperCase()} zone`,
          }
        : day,
    );

    saveClinicalStore({
      ...latestStore,
      currentDose: { ...decision.nextDose, protocolId: protocol.id },
      sessions: [...latestStore.sessions, session],
      rhythm: nextRhythm,
      usingSampleData: false,
    });

    void syncSessionToVault(latestStore.vaultProfileId ?? latestStore.activeProfileId, session, reps);

    onSaved(decision);
    onClose();
  };

  const zoneStyle =
    decision.zone === 'green'
      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
      : decision.zone === 'amber'
        ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
        : 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]';

  const zoneIcon = decision.zone === 'green' ? '●' : decision.zone === 'amber' ? '▲' : '■';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={(e) => {
        if (e.target !== dialogRef.current) return;
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="kinesis-dialog studio-card m-auto w-[min(95vw,560px)] max-h-[90vh] overflow-y-auto rounded-2xl p-6 text-[var(--ink-primary)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5">
        <div>
          <h2 id={titleId} className="text-lg font-semibold tracking-[-0.02em]">
            Post-Session Symptom Check-In
          </h2>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            {protocol.meta.name} · {repCount} reps logged · Silbernagel adaptive dosing
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="btn-tactile min-h-10 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs font-semibold"
        >
          Cancel
        </button>
      </div>

      {/* NPRS Pain 0-10 */}
      <fieldset className="mt-4">
        <legend className="mb-2 text-xs font-semibold text-[var(--ink-secondary)]">
          Pain level right now (NPRS 0–10)
        </legend>
        <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-11">
          {PAIN_LEVELS.map((n) => {
            const active = pain === n;
            return (
              <button
                key={n}
                type="button"
                aria-pressed={active}
                onClick={() => setPain(n)}
                className={`btn-tactile tabular-nums flex min-h-11 items-center justify-center rounded-xl border font-mono text-sm font-bold ${
                  active
                    ? n >= 6
                      ? 'border-[var(--rose)] bg-[var(--rose)] text-white'
                      : n >= 3
                        ? 'border-[var(--amber)] bg-[var(--amber)] text-white'
                        : 'border-[var(--accent)] bg-[var(--accent)] text-white'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
                }`}
              >
                {n}
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* RPE 1-10 */}
      <fieldset className="mt-4">
        <legend className="mb-2 text-xs font-semibold text-[var(--ink-secondary)]">
          Perceived effort (RPE 1–10)
        </legend>
        <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
          {RPE_LEVELS.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={rpe === n}
              onClick={() => setRpe(n)}
              className={`btn-tactile tabular-nums flex min-h-10 items-center justify-center rounded-xl border font-mono text-xs font-bold ${
                rpe === n
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
              }`}
            >
              {n}
            </button>
          ))}
        </div>
      </fieldset>

      {/* Silbernagel Rule #2 (24h deferred to next morning) & Rule #3 (auto-tracked trend) */}
      <div className="mt-4 space-y-2">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]">
          <strong className="font-semibold text-[var(--ink-primary)]">24-hour check-in:</strong>{' '}
          Tomorrow&apos;s 15-second morning check-in on <strong>Today</strong> automatically
          watches for next-morning soreness or stiffness and adjusts your dose safely.
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2 text-xs">
          <input
            type="checkbox"
            checked={effectiveRestingTrendRising}
            disabled={autoRestingTrendRising}
            onChange={(e) => setRestingTrendRising(e.target.checked)}
            className="h-4.5 w-4.5 accent-[var(--accent)]"
          />
          <span>
            {autoRestingTrendRising
              ? 'Rising resting discomfort detected from your recent check-ins (Rule #3)'
              : 'Week-over-week resting pain or morning stiffness is rising (Rule #3)'}
          </span>
        </label>
      </div>

      {/* Live Silbernagel Traffic-Light Output */}
      <div className={`mt-4 rounded-2xl border p-4 ${zoneStyle}`}>
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 font-mono text-xs font-bold tracking-wider uppercase">
            <span aria-hidden="true">{zoneIcon}</span>
            {decision.zone.toUpperCase()} ZONE
          </span>
          <span className="tabular-nums font-mono text-xs font-bold">
            Next: {decision.nextDose.sets} × {decision.nextDose.repsPerSet} ·{' '}
            {Math.round(decision.nextDose.targetRomDeg)}°
          </span>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed">{decision.rationale}</p>
      </div>

      <div className="mt-5 flex justify-end gap-2.5">
        <button
          type="button"
          onClick={handleSave}
          className="btn-tactile min-h-11 rounded-xl bg-[var(--accent)] px-6 text-sm font-semibold text-white hover:bg-[var(--accent-hover)]"
        >
          Save Session &amp; Adapt Plan
        </button>
      </div>
    </dialog>
  );
}
