import { useMemo, useState } from 'react';
import {
  adaptSilbernagelDose,
  type DailyDose,
} from '../clinical/clinicalLogic';
import type { RedFlagResult, RedFlagScreen } from './types';
import type { KinesisWasmModule } from './wasm';

interface PainSafetyLabProps {
  wasm: KinesisWasmModule;
}

const DEFAULT_DOSE: DailyDose = {
  protocolId: 'ortho_shoulder_abduction',
  targetRomDeg: 100,
  sets: 3,
  repsPerSet: 10,
  holdMs: 2000,
  restBetweenSetsS: 60,
  consecutiveFlares: 0,
  consecutiveGreen: 1,
};

export function PainSafetyLab({ wasm }: PainSafetyLabProps) {
  const [redFlags, setRedFlags] = useState<RedFlagScreen>({
    chest_pain_or_shortness_of_breath: false,
    severe_dizziness_or_vertigo: false,
    sharp_radiating_pain_or_new_numbness: false,
    acute_swelling_or_joint_locking: false,
  });

  const [painNrs, setPainNrs] = useState(2);
  const [nextDayFlare, setNextDayFlare] = useState(false);
  const [restingTrendRising, setRestingTrendRising] = useState(false);
  const [avgRomDeg, setAvgRomDeg] = useState(98);
  const [ceilingDeg, setCeilingDeg] = useState(125);

  const redFlagResult = useMemo(
    () => wasm.check_red_flags(redFlags) as RedFlagResult,
    [wasm, redFlags],
  );

  const decision = useMemo(
    () =>
      adaptSilbernagelDose(
        DEFAULT_DOSE,
        painNrs,
        nextDayFlare,
        restingTrendRising,
        avgRomDeg,
        ceilingDeg,
      ),
    [painNrs, nextDayFlare, restingTrendRising, avgRomDeg, ceilingDeg],
  );

  const zoneColors =
    decision.zone === 'green'
      ? 'border-teal-500/45 bg-teal-950/35 text-teal-200'
      : decision.zone === 'amber'
        ? 'border-amber-500/45 bg-amber-950/35 text-amber-200'
        : 'border-rose-500/50 bg-rose-950/40 text-rose-200';

  const isHeld =
    typeof redFlagResult === 'object' && 'HoldAndConsultClinician' in redFlagResult;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {/* Left: Pre-Session Red-Flag Safety Screen */}
      <div className="space-y-4 rounded-2xl border border-[#243033] bg-[#12181a] p-5">
        <div>
          <h2 className="text-sm font-semibold text-stone-100">
            Pre-Session Red-Flag Screen (Rust/WASM)
          </h2>
          <p className="text-xs text-stone-400">
            Screens acute symptoms before a home session begins. Any flagged item pauses exercise
            and recommends checking with a clinician.
          </p>
        </div>

        <div className="space-y-2 text-xs">
          {(
            [
              ['chest_pain_or_shortness_of_breath', 'Chest pain or shortness of breath'],
              ['severe_dizziness_or_vertigo', 'Severe dizziness or spinning vertigo'],
              ['sharp_radiating_pain_or_new_numbness', 'Sharp radiating pain or new numbness'],
              ['acute_swelling_or_joint_locking', 'Acute joint swelling or locking'],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              className="flex cursor-pointer items-center gap-3 rounded-xl border border-[#243033] bg-[#0b0f10] px-3.5 py-2.5 text-stone-200 hover:border-teal-500/40"
            >
              <input
                type="checkbox"
                checked={redFlags[key]}
                onChange={(e) =>
                  setRedFlags((prev) => ({ ...prev, [key]: e.target.checked }))
                }
                className="h-4 w-4 accent-rose-500"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        <div
          className={`rounded-xl border p-3.5 text-xs ${
            isHeld
              ? 'border-rose-500/50 bg-rose-950/40 text-rose-200'
              : 'border-teal-500/40 bg-teal-950/30 text-teal-200'
          }`}
        >
          <div className="font-mono text-[11px] font-bold tracking-wider uppercase">
            {isHeld ? 'Hold & Consult Clinician' : 'Clear to Begin'}
          </div>
          <p className="mt-1 opacity-90">
            {isHeld
              ? `Flagged: ${redFlagResult.HoldAndConsultClinician.reasons.join(', ')}.`
              : 'No acute red flags reported. Proceed with paced, symptom-guided movement.'}
          </p>
        </div>
      </div>

      {/* Right: Silbernagel Traffic-Light v2 Adaptive Dosing */}
      <div className="space-y-4 rounded-2xl border border-[#243033] bg-[#12181a] p-5">
        <div>
          <h2 className="text-sm font-semibold text-stone-100">
            Silbernagel Traffic-Light v2 Dosing
          </h2>
          <p className="text-xs text-stone-400">
            Uses self-reported pain (0–10 NRS), 24-hour flare-up status, and week-over-week resting
            pain trend — no automated facial pain inference.
          </p>
        </div>

        <div className="space-y-3 text-xs">
          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-stone-300">Post-session pain (NRS 0–10)</span>
              <span className="font-mono text-teal-300 tabular-nums">{painNrs} / 10</span>
            </div>
            <input
              type="range"
              min={0}
              max={10}
              value={painNrs}
              onChange={(e) => setPainNrs(Number(e.target.value))}
              className="w-full"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-stone-300">Average achieved ROM</span>
              <span className="font-mono text-teal-300 tabular-nums">{avgRomDeg}°</span>
            </div>
            <input
              type="range"
              min={30}
              max={160}
              value={avgRomDeg}
              onChange={(e) => setAvgRomDeg(Number(e.target.value))}
              className="w-full"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-stone-300">Clinician ceiling</span>
              <span className="font-mono text-stone-300 tabular-nums">{ceilingDeg}°</span>
            </div>
            <input
              type="range"
              min={60}
              max={180}
              value={ceilingDeg}
              onChange={(e) => setCeilingDeg(Number(e.target.value))}
              className="w-full"
            />
          </label>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[#243033] bg-[#0b0f10] px-3 py-2 text-stone-200">
              <input
                type="checkbox"
                checked={nextDayFlare}
                onChange={(e) => setNextDayFlare(e.target.checked)}
                className="h-4 w-4 accent-amber-500"
              />
              <span>24h flare-up</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[#243033] bg-[#0b0f10] px-3 py-2 text-stone-200">
              <input
                type="checkbox"
                checked={restingTrendRising}
                onChange={(e) => setRestingTrendRising(e.target.checked)}
                className="h-4 w-4 accent-rose-500"
              />
              <span>Resting pain rising</span>
            </label>
          </div>
        </div>

        <div className={`rounded-xl border p-3.5 text-xs ${zoneColors}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-bold tracking-wider uppercase">
              {decision.zone} zone
            </span>
            {decision.notifyClinician && (
              <span className="rounded-full bg-rose-500/25 px-2.5 py-0.5 text-[10px] font-bold uppercase">
                Flag Clinician
              </span>
            )}
          </div>
          <p className="mt-1.5 leading-relaxed opacity-95">{decision.rationale}</p>
          <div className="mt-3 grid grid-cols-3 gap-2 border-t border-white/10 pt-2.5 font-mono text-[11px]">
            <div>
              <div className="opacity-70">Target</div>
              <div className="font-bold">{decision.nextDose.targetRomDeg.toFixed(1)}°</div>
            </div>
            <div>
              <div className="opacity-70">Volume</div>
              <div className="font-bold">
                {decision.nextDose.sets} × {decision.nextDose.repsPerSet}
              </div>
            </div>
            <div>
              <div className="opacity-70">Rest</div>
              <div className="font-bold">{decision.nextDose.restBetweenSetsS}s</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
