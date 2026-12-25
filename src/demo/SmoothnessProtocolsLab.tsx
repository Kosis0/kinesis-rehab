import { useMemo, useState } from 'react';
import { ALL_PROTOCOLS, LAB_PROTOCOL_IDS } from './protocols';
import type { KinesisWasmModule } from './wasm';

interface SmoothnessProtocolsLabProps {
  wasm: KinesisWasmModule;
  onOpenInLab: (protocolId: string) => void;
}

const PACKS = [
  'all',
  'ortho_msk',
  'neuro_stroke',
  'hand_fine_motor',
  'balance_gait',
  'ergonomics_posture',
] as const;

export function SmoothnessProtocolsLab({ wasm, onOpenInLab }: SmoothnessProtocolsLabProps) {
  const [jitterAmp, setJitterAmp] = useState(18);
  const [jitterHz, setJitterHz] = useState(5.5);
  const [durationS, setDurationS] = useState(2.2);
  const [packFilter, setPackFilter] = useState<string>('all');
  const [expandedId, setExpandedId] = useState<string | null>(ALL_PROTOCOLS[0]?.id ?? null);

  const ldljDemo = useMemo(() => {
    const fps = 30;
    const n = Math.max(20, Math.round(durationS * fps));
    const times = new Float64Array(n);
    const smoothV = new Float64Array(n);
    const jerkyV = new Float64Array(n);
    const dtMs = 1000 / fps;

    for (let i = 0; i < n; i++) {
      const tMs = i * dtMs;
      const u = i / (n - 1);
      // Minimum-jerk bell-shaped angular velocity (deg/s) for a 90 deg reach
      const base = (90 * 30 * u ** 2 * (1 - u) ** 2) / durationS;
      times[i] = tMs;
      smoothV[i] = base;
      jerkyV[i] = base + jitterAmp * Math.sin(2 * Math.PI * jitterHz * (tMs * 0.001));
    }

    const lSmooth = wasm.compute_ldlj_wasm(times, smoothV);
    const lJerky = wasm.compute_ldlj_wasm(times, jerkyV);

    const maxV = Math.max(
      40,
      ...Array.from(smoothV).map(Math.abs),
      ...Array.from(jerkyV).map(Math.abs),
    );
    const w = 480;
    const h = 155;
    const padX = 12;
    const padY = 14;
    const mapY = (v: number) => h - padY - ((v + maxV * 0.25) / (maxV * 1.35)) * (h - padY * 2);

    let sPath = '';
    let jPath = '';
    for (let i = 0; i < n; i++) {
      const x = padX + (i / (n - 1)) * (w - padX * 2);
      sPath += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${mapY(smoothV[i]!).toFixed(1)} `;
      jPath += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${mapY(jerkyV[i]!).toFixed(1)} `;
    }

    return { lSmooth, lJerky, sPath, jPath, w, h };
  }, [wasm, jitterAmp, jitterHz, durationS]);

  const filteredProtocols = useMemo(
    () =>
      packFilter === 'all'
        ? ALL_PROTOCOLS
        : ALL_PROTOCOLS.filter((p) => p.meta.pack === packFilter),
    [packFilter],
  );

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      {/* Left: LDLJ-V Smoothness Lab */}
      <div className="space-y-4 rounded-2xl border border-[#243033] bg-[#12181a] p-5">
        <div>
          <h2 className="text-sm font-semibold text-stone-100">
            LDLJ-V Smoothness Lab (Rust/WASM)
          </h2>
          <p className="text-xs text-stone-400">
            Add oscillation to a minimum-jerk velocity profile and watch the real Log Dimensionless
            Jerk metric respond. Less negative = smoother.
          </p>
        </div>

        <svg
          viewBox={`0 0 ${ldljDemo.w} ${ldljDemo.h}`}
          className="h-[160px] w-full rounded-xl border border-[#243033] bg-[#0b0f10]"
          role="img"
          aria-label="Comparison of smooth minimum-jerk velocity profile and jittered velocity profile"
        >
          <path d={ldljDemo.jPath} fill="none" stroke="#f59e0b" strokeWidth="1.9" opacity="0.85" />
          <path d={ldljDemo.sPath} fill="none" stroke="#2dd4bf" strokeWidth="2.6" />
        </svg>

        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-teal-500/35 bg-teal-950/25 p-3">
            <div className="text-[10.5px] uppercase tracking-wider text-teal-300/80">
              Smooth Baseline
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-teal-300 tabular-nums">
              {ldljDemo.lSmooth !== undefined ? ldljDemo.lSmooth.toFixed(2) : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 p-3">
            <div className="text-[10.5px] uppercase tracking-wider text-amber-300/80">
              Jittered Curve
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-amber-300 tabular-nums">
              {ldljDemo.lJerky !== undefined ? ldljDemo.lJerky.toFixed(2) : '—'}
            </div>
          </div>
        </div>

        <div className="space-y-2.5 text-xs">
          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-stone-300">Jitter Amplitude</span>
              <span className="font-mono text-amber-300 tabular-nums">{jitterAmp} deg/s</span>
            </div>
            <input
              type="range"
              min={0}
              max={40}
              value={jitterAmp}
              onChange={(e) => setJitterAmp(Number(e.target.value))}
              className="w-full"
            />
          </label>
          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-stone-300">Jitter Frequency</span>
              <span className="font-mono text-amber-300 tabular-nums">
                {jitterHz.toFixed(1)} Hz
              </span>
            </div>
            <input
              type="range"
              min={2}
              max={12}
              step={0.5}
              value={jitterHz}
              onChange={(e) => setJitterHz(Number(e.target.value))}
              className="w-full"
            />
          </label>
          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-stone-300">Movement Duration</span>
              <span className="font-mono text-teal-300 tabular-nums">
                {durationS.toFixed(1)} s
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={4}
              step={0.2}
              value={durationS}
              onChange={(e) => setDurationS(Number(e.target.value))}
              className="w-full"
            />
          </label>
        </div>
      </div>

      {/* Right: 13 Protocols Explorer */}
      <div className="space-y-3 rounded-2xl border border-[#243033] bg-[#12181a] p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-stone-100">
            Clinical Protocols ({ALL_PROTOCOLS.length})
          </h2>
          <span className="font-mono text-[11px] text-stone-400">
            Showing {filteredProtocols.length}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {PACKS.map((pk) => (
            <button
              key={pk}
              type="button"
              onClick={() => setPackFilter(pk)}
              className={`rounded-full border px-2.5 py-1 text-[10.5px] font-medium transition ${
                packFilter === pk
                  ? 'border-teal-400/60 bg-teal-500/20 text-teal-200'
                  : 'border-[#243033] bg-[#0b0f10] text-stone-400 hover:text-stone-200'
              }`}
            >
              {pk === 'all' ? 'All Packs' : pk.replaceAll('_', ' ')}
            </button>
          ))}
        </div>

        <div className="max-h-[430px] space-y-2 overflow-y-auto pr-1">
          {filteredProtocols.map(({ id, meta }) => {
            const open = expandedId === id;
            const playable = (LAB_PROTOCOL_IDS as readonly string[]).includes(id);
            return (
              <div
                key={id}
                className="rounded-xl border border-[#243033] bg-[#0b0f10]/80 p-3 transition hover:border-[#344549]"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedId(open ? null : id)}
                    className="flex-1 text-left"
                  >
                    <div className="text-xs font-semibold text-stone-100">{meta.name}</div>
                    <div className="mt-0.5 flex flex-wrap gap-2 font-mono text-[10.5px] text-stone-400">
                      <span className="text-teal-300/90">{meta.pack}</span>
                      <span>LOINC {meta.coding.loinc}</span>
                      <span>MDC95 {meta.mdc95} {meta.coding.ucum_unit}</span>
                    </div>
                  </button>
                  {playable && (
                    <button
                      type="button"
                      onClick={() => onOpenInLab(id)}
                      className="shrink-0 rounded-lg border border-teal-400/40 bg-teal-500/15 px-2.5 py-1 text-[11px] font-medium text-teal-200 transition hover:bg-teal-500/25"
                    >
                      Open in Lab
                    </button>
                  )}
                </div>

                {open && (
                  <div className="mt-2.5 space-y-1.5 border-t border-[#1e282b] pt-2.5 text-[11px] text-stone-300">
                    <p className="text-stone-400">{meta.description}</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10.5px] text-stone-400">
                      <span>SNOMED: {meta.coding.snomed_body_site}</span>
                      <span>Plane: {meta.required_plane}</span>
                      <span>
                        FSM: {meta.fsm.entry_deg}° → {meta.fsm.target_deg}° → {meta.fsm.exit_deg}°
                      </span>
                      <span>Hold: {meta.fsm.hold_ms} ms</span>
                    </div>
                    {meta.compensations.length > 0 && (
                      <div className="pt-1 text-[10.5px] text-amber-200/90">
                        Guards:{' '}
                        {meta.compensations
                          .map((c) => `${c.type} (max ${c.max_value})`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
