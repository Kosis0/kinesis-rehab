import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  buildFhirBundlePreview,
  buildSoapReportHtmlPreview,
  computeAdherenceMetrics,
  computeTheilSenSlope,
  getVaultSummary,
  loadClinicalStore,
  MCID_KOOS_JR,
  MCID_NDI_PCT,
  MCID_PSFS,
  MCID_QUICKDASH,
  saveClinicalStore,
  scoreKoosJr,
  scoreNdi,
  scorePsfs,
  scoreQuickDash,
  type ClinicalStoreState,
  type StoredPromRecord,
} from '../clinical/clinicalLogic';
import {
  generateClinicalFhirBundle,
  generateClinicalSoapHtml,
  syncPromToVault,
} from '../clinical/vaultBridge';
import {
  formatPackName,
  KOOS_JR_OPTIONS,
  KOOS_JR_QUESTIONS,
  NDI_OPTIONS,
  NDI_QUESTIONS,
  QUICKDASH_OPTIONS,
  QUICKDASH_QUESTIONS,
} from '../clinical/promQuestions';
import { encodeQrMatrix, qrMatrixToSvgPath } from '../clinical/qrMatrix';
import { ALL_PROTOCOLS, findProtocol } from '../demo/protocols';

export type ClinicalSubTab = 'progress' | 'proms' | 'protocols' | 'reports';

export interface ClinicalRxViewProps {
  initialSubTab?: ClinicalSubTab;
  onOpenOnboarding?: () => void;
  onOpenVaultLock?: () => void;
}

type DisplaySection = 'progress' | 'checkins' | 'clinician';
type PromKind = 'PSFS' | 'QuickDASH' | 'KOOS-JR' | 'NDI';

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ClinicalRxView({
  initialSubTab = 'progress',
  onOpenOnboarding,
  onOpenVaultLock,
}: ClinicalRxViewProps) {
  const mapSubToSection = (t: ClinicalSubTab): DisplaySection =>
    t === 'proms' ? 'checkins' : t === 'protocols' || t === 'reports' ? 'clinician' : 'progress';

  const [section, setSection] = useState<DisplaySection>(() => mapSubToSection(initialSubTab));
  const [store, setStore] = useState<ClinicalStoreState>(() => loadClinicalStore());
  const [vaultInfo, setVaultInfo] = useState<{
    runtime: 'tauri' | 'browser';
    encryption: string;
    auditEntries: number | null;
  }>({
    runtime: 'browser',
    encryption: 'Local Preview Storage',
    auditEntries: null,
  });
  const [toast, setToast] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const notesId = useId();
  const [soapNotes, setSoapNotes] = useState('Comfortable steady progression with smooth lowering control.');
  const [soapPreviewOpen, setSoapPreviewOpen] = useState(false);

  // Clinician Rx Pass state
  const [rxProtocolId, setRxProtocolId] = useState(store.currentDose.protocolId);
  const [rxCeilingDeg, setRxCeilingDeg] = useState(store.currentDose.targetRomDeg);
  const [rxSets, setRxSets] = useState(store.currentDose.sets);
  const [rxReps, setRxReps] = useState(store.currentDose.repsPerSet);
  const [rxHoldMs, setRxHoldMs] = useState(store.currentDose.holdMs);
  const rxProtocol = useMemo(() => findProtocol(rxProtocolId), [rxProtocolId]);

  // PROM interactive form states
  const [promKind, setPromKind] = useState<PromKind>('PSFS');
  const [psfsScores, setPsfsScores] = useState<[number, number]>([6, 8]);
  const [qdScores, setQdScores] = useState<number[]>(() => Array(11).fill(2));
  const [koosScores, setKoosScores] = useState<number[]>(() => Array(7).fill(1));
  const [ndiScores, setNdiScores] = useState<number[]>(() => Array(10).fill(1));

  useEffect(() => {
    setSection(mapSubToSection(initialSubTab));
    if (initialSubTab === 'reports') {
      setStore(loadClinicalStore());
    }
  }, [initialSubTab]);

  useEffect(() => {
    void getVaultSummary().then(setVaultInfo);
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  };

  const SECTIONS: ReadonlyArray<{ id: DisplaySection; label: string }> = [
    { id: 'progress', label: 'My Progress' },
    { id: 'checkins', label: 'Symptom Check-Ins' },
    { id: 'clinician', label: 'Clinician & Rx' },
  ];

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = SECTIONS.findIndex((t) => t.id === section);
    if (idx < 0) return;
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % SECTIONS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + SECTIONS.length) % SECTIONS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = SECTIONS.length - 1;
    else return;
    e.preventDefault();
    const target = SECTIONS[next];
    if (target) {
      setSection(target.id);
      tabRefs.current[next]?.focus();
    }
  };

  // Progress calculations
  const mdc95 = rxProtocol.meta.mdc95 || 6.0;
  const slope = useMemo(
    () => computeTheilSenSlope(store.sessions.map((s, i) => ({ x: i, y: s.meanRomDeg }))),
    [store.sessions],
  );
  const baselineRom = store.sessions[0]?.meanRomDeg ?? 0;
  const latestRom = store.sessions[store.sessions.length - 1]?.meanRomDeg ?? 0;
  const deltaRom = latestRom - baselineRom;
  const meaningfulGain = deltaRom >= mdc95;
  const adherence = useMemo(
    () => computeAdherenceMetrics(store.sessions, store.dailyCheckIns),
    [store.sessions, store.dailyCheckIns],
  );

  // Offline Prescription QR
  const rxCompactPayload = useMemo(
    () =>
      JSON.stringify({
        v: 3,
        id: rxProtocol.id,
        rom: Math.round(rxCeilingDeg),
        s: rxSets,
        r: rxReps,
        h: rxHoldMs,
      }),
    [rxCeilingDeg, rxHoldMs, rxProtocol.id, rxReps, rxSets],
  );
  const qrMatrix = useMemo(() => encodeQrMatrix(rxCompactPayload), [rxCompactPayload]);
  const qrPath = useMemo(() => qrMatrixToSvgPath(qrMatrix), [qrMatrix]);

  const liveProm = useMemo(() => {
    if (promKind === 'PSFS') {
      const res = scorePsfs([
        { label: 'Reach overhead', score: psfsScores[0] },
        { label: 'Put on coat', score: psfsScores[1] },
      ]);
      return {
        score: res.meanScore,
        text: `${res.meanScore.toFixed(1)} / 10`,
        meaning: 'Higher is better — reflects ease in everyday activities.',
        benchmark: `Meaningful change: +${MCID_PSFS} pts`,
      };
    }
    if (promKind === 'QuickDASH') {
      const res = scoreQuickDash(qdScores);
      return {
        score: res.disabilityScore,
        text: `${res.disabilityScore.toFixed(0)} / 100`,
        meaning: 'Lower is better — measures upper-limb difficulty.',
        benchmark: `Meaningful change: −${MCID_QUICKDASH} pts`,
      };
    }
    if (promKind === 'KOOS-JR') {
      const res = scoreKoosJr(koosScores);
      return {
        score: res.intervalScore,
        text: `${res.intervalScore.toFixed(1)} / 100`,
        meaning: 'Higher is better — tracks knee comfort & stiffness.',
        benchmark: `Meaningful change: +${MCID_KOOS_JR} pts`,
      };
    }
    const res = scoreNdi(ndiScores);
    return {
      score: res.disabilityPct,
      text: `${res.disabilityPct.toFixed(0)}%`,
      meaning: 'Lower is better — tracks neck disability level.',
      benchmark: `Meaningful change: −${MCID_NDI_PCT}%`,
    };
  }, [koosScores, ndiScores, promKind, psfsScores, qdScores]);

  const handleSaveProm = () => {
    const newProm: StoredPromRecord = {
      id: `prom-${Date.now()}`,
      kind: promKind,
      dateIso: new Date().toISOString().slice(0, 10),
      score: Number(liveProm.score.toFixed(1)),
      summary: liveProm.text,
    };
    const nextStore: ClinicalStoreState = {
      ...store,
      proms: [...store.proms, newProm],
      usingSampleData: false,
    };
    saveClinicalStore(nextStore);
    setStore(nextStore);
    void syncPromToVault(store.activeProfileId, newProm);
    showToast(`${promKind} check-in saved.`);
  };

  const soapHtml = useMemo(
    () => buildSoapReportHtmlPreview(store, rxProtocol.meta.name, mdc95, soapNotes),
    [mdc95, rxProtocol.meta.name, soapNotes, store],
  );

  const handleDownloadSoapHtml = async () => {
    const html = await generateClinicalSoapHtml(
      store,
      rxProtocol.id,
      rxProtocol.meta.name,
      mdc95,
      soapNotes,
    );
    downloadTextFile('kinesis-progress-summary.html', html, 'text/html');
    showToast('Progress summary downloaded.');
  };

  const handleDownloadFhir = async () => {
    const json = await generateClinicalFhirBundle(
      store,
      rxProtocol.id,
      rxProtocol.meta.name,
      rxProtocol.meta.coding.loinc,
    );
    downloadTextFile('kinesis-fhir-r4-bundle.json', json, 'application/json');
    showToast('FHIR R4 bundle downloaded.');
  };
  void buildFhirBundlePreview;

  // Smooth SVG chart geometry
  const cw = 720;
  const ch = 230;
  const padX = 44;
  const padY = 30;
  const maxVal = Math.max(130, ...store.sessions.map((s) => s.peakRomDeg + 15));
  const minVal = Math.max(0, Math.min(50, ...store.sessions.map((s) => s.meanRomDeg - 18)));
  const xStep = store.sessions.length > 1 ? (cw - padX * 2) / (store.sessions.length - 1) : 0;
  const mapY = (v: number) => ch - padY - ((v - minVal) / Math.max(1, maxVal - minVal)) * (ch - padY * 2);

  const meanLine = store.sessions
    .map((s, i) => `${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg).toFixed(1)}`)
    .join(' ');
  const areaPath =
    store.sessions.length > 0
      ? `M ${padX},${ch - padY} ` +
        store.sessions
          .map((s, i) => `L ${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg).toFixed(1)}`)
          .join(' ') +
        ` L ${(padX + (store.sessions.length - 1) * xStep).toFixed(1)},${ch - padY} Z`
      : '';
  const upperBand = store.sessions
    .map((s, i) => `${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg + mdc95).toFixed(1)}`)
    .join(' ');
  const lowerBand = [...store.sessions]
    .reverse()
    .map((s, ri) => {
      const i = store.sessions.length - 1 - ri;
      return `${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg - mdc95).toFixed(1)}`;
    })
    .join(' ');
  const gridTicks = [minVal, (minVal + maxVal) / 2, maxVal].map((v) => Math.round(v));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-3xl">
            Progress &amp; Care
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            See how your movement is improving, log comfort check-ins, or share a summary with your clinician.
          </p>
        </div>
        {toast && (
          <div
            role="status"
            className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
          >
            {toast}
          </div>
        )}
      </div>

      {/* Clean 3-Section Switch */}
      <div
        role="tablist"
        aria-label="Progress and care sections"
        onKeyDown={handleTabKeyDown}
        className="inline-flex flex-wrap gap-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-1"
      >
        {SECTIONS.map((t, idx) => {
          const active = section === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              role="tab"
              type="button"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setSection(t.id)}
              className={`btn-tactile min-h-10 rounded-xl px-4.5 text-xs font-semibold ${
                active
                  ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* SECTION 1: MY PROGRESS */}
      {section === 'progress' && (
        <div className="space-y-5">
          {/* Plain-English Insight Banner */}
          <section className="hero-stage-card rounded-[24px] p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-semibold text-[var(--accent-ink)]">
                  {meaningfulGain ? 'Meaningful improvement' : 'Building consistency'}
                </div>
                <h2 className="mt-1 text-xl font-bold tracking-[-0.025em] text-[var(--ink-primary)] sm:text-2xl">
                  Your range grew by{' '}
                  <span className="tabular-nums text-[var(--accent-ink)]">
                    {deltaRom >= 0 ? '+' : ''}
                    {deltaRom.toFixed(0)}°
                  </span>{' '}
                  across {store.sessions.length} sessions.
                </h2>
              </div>

              <div className="flex flex-wrap gap-6">
                <div>
                  <div className="text-[11px] font-medium text-[var(--ink-muted)]">Latest range</div>
                  <div className="tabular-nums font-mono text-2xl font-bold text-[var(--ink-primary)]">
                    {latestRom.toFixed(0)}°
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-[var(--ink-muted)]">Pace per session</div>
                  <div className="tabular-nums font-mono text-2xl font-bold text-[var(--accent-ink)]">
                    {slope !== null ? `${slope >= 0 ? '+' : ''}${slope.toFixed(1)}°` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-[var(--ink-muted)]">30-day active days</div>
                  <div className="tabular-nums font-mono text-2xl font-bold text-[var(--ink-primary)]">
                    {adherence.activeDaysLast30}
                    <span className="ml-1 text-xs font-normal text-[var(--ink-muted)]">/ 30</span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Elevated Gradient Vector ROM Chart */}
          <section className="surface-card rounded-[24px] p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                Range of Motion Over Time
              </h2>
              <span className="text-[11.5px] text-[var(--ink-muted)]">
                {hoveredIdx !== null && store.sessions[hoveredIdx]
                  ? `${store.sessions[hoveredIdx]!.dateIso} · ${store.sessions[hoveredIdx]!.meanRomDeg.toFixed(0)}° avg / ${store.sessions[hoveredIdx]!.peakRomDeg.toFixed(0)}° peak`
                  : `Shaded band shows ±${mdc95}° measurement margin`}
              </span>
            </div>

            <svg
              role="img"
              aria-label={`Range of motion chart from ${baselineRom.toFixed(0)} to ${latestRom.toFixed(0)} degrees across ${store.sessions.length} sessions`}
              viewBox={`0 0 ${cw} ${ch}`}
              className="mt-4 h-[230px] w-full"
            >
              <defs>
                <linearGradient id="kinesisRomFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent-bright)" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="var(--accent-bright)" stopOpacity="0" />
                </linearGradient>
              </defs>

              {gridTicks.map((val) => (
                <g key={val}>
                  <line
                    x1={padX}
                    y1={mapY(val)}
                    x2={cw - padX}
                    y2={mapY(val)}
                    stroke="var(--border-hairline)"
                    strokeDasharray="4 4"
                  />
                  <text
                    x={padX - 10}
                    y={mapY(val) + 4}
                    textAnchor="end"
                    style={{ fill: 'var(--ink-muted)', fontSize: '10.5px', fontFamily: 'var(--font-mono)' }}
                  >
                    {val}°
                  </text>
                </g>
              ))}

              <polygon points={`${upperBand} ${lowerBand}`} fill="var(--accent)" fillOpacity="0.09" />
              {areaPath && <path d={areaPath} fill="url(#kinesisRomFill)" />}
              <polyline
                points={meanLine}
                fill="none"
                stroke="var(--accent-bright)"
                strokeWidth="3"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {store.sessions.map((s, i) => {
                const cx = padX + i * xStep;
                const cy = mapY(s.meanRomDeg);
                const isHover = hoveredIdx === i;
                return (
                  <g
                    key={s.id}
                    onMouseEnter={() => setHoveredIdx(i)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="cursor-pointer"
                  >
                    <circle cx={cx} cy={cy} r={isHover ? 11 : 8} fill="transparent" />
                    {isHover && (
                      <circle cx={cx} cy={cy} r="9" fill="var(--accent)" fillOpacity="0.2" />
                    )}
                    <circle
                      cx={cx}
                      cy={cy}
                      r={isHover ? 5.5 : 4.5}
                      fill="var(--surface-card)"
                      stroke="var(--accent-bright)"
                      strokeWidth="2.8"
                    />
                    <text
                      x={cx}
                      y={ch - 8}
                      textAnchor="middle"
                      style={{ fill: 'var(--ink-muted)', fontSize: '10px', fontFamily: 'var(--font-mono)' }}
                    >
                      {s.dateIso.slice(5)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </section>

          {/* Clean Session History */}
          <section className="surface-card overflow-x-auto rounded-[24px] p-6">
            <table className="w-full min-w-[540px] text-left text-[13px]">
              <caption className="mb-4 text-left text-sm font-bold text-[var(--ink-primary)]">
                Recent Sessions
              </caption>
              <thead className="border-b border-[var(--border-hairline)] text-[11px] font-semibold text-[var(--ink-muted)] uppercase">
                <tr>
                  <th scope="col" className="pb-3 pr-3">Date</th>
                  <th scope="col" className="pb-3 pr-3">Exercise</th>
                  <th scope="col" className="pb-3 pr-3">Range (Avg / Peak)</th>
                  <th scope="col" className="pb-3 pr-3">Reps</th>
                  <th scope="col" className="pb-3 pr-3">Reliability</th>
                  <th scope="col" className="pb-3 pr-3">Comfort</th>
                  <th scope="col" className="pb-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {[...store.sessions].reverse().map((s) => {
                  const confPct =
                    s.meanConfidence !== null &&
                    s.meanConfidence !== undefined &&
                    Number.isFinite(s.meanConfidence)
                      ? Math.round(Math.max(0, Math.min(1, s.meanConfidence)) * 100)
                      : null;
                  const errText =
                    s.estimatedErrorDeg !== null &&
                    s.estimatedErrorDeg !== undefined &&
                    Number.isFinite(s.estimatedErrorDeg)
                      ? ` ±${s.estimatedErrorDeg.toFixed(1)}°`
                      : '';
                  return (
                  <tr key={s.id}>
                    <td className="tabular-nums py-3 pr-3 font-mono text-xs text-[var(--ink-muted)]">{s.dateIso}</td>
                    <td className="py-3 pr-3 font-medium text-[var(--ink-primary)]">{s.protocolName}</td>
                    <td className="tabular-nums py-3 pr-3 font-mono text-xs">
                      {s.meanRomDeg.toFixed(0)}° / {s.peakRomDeg.toFixed(0)}°
                    </td>
                    <td className="tabular-nums py-3 pr-3 font-mono text-xs">{s.repCount}</td>
                    <td className="tabular-nums py-3 pr-3 font-mono text-xs text-[var(--ink-secondary)]">
                      {confPct !== null ? `${confPct}%${errText}` : '—'}
                    </td>
                    <td className="tabular-nums py-3 pr-3 font-mono text-xs">Pain {s.postPain010}/10</td>
                    <td className="py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          s.zone === 'green'
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                            : s.zone === 'amber'
                              ? 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                              : 'bg-[var(--rose-soft)] text-[var(--rose-ink)]'
                        }`}
                      >
                        {s.zone === 'green' ? 'Comfortable' : s.zone === 'amber' ? 'Steady' : 'Deload'}
                      </span>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </div>
      )}

      {/* SECTION 2: AUTHENTIC, PLAIN-ENGLISH SYMPTOM CHECK-INS */}
      {section === 'checkins' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_310px]">
          <section className="surface-card rounded-[24px] p-6">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Choose questionnaire">
              {(['PSFS', 'QuickDASH', 'KOOS-JR', 'NDI'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={promKind === k}
                  onClick={() => setPromKind(k)}
                  className={`btn-tactile min-h-10 rounded-full border px-4 text-xs font-semibold ${
                    promKind === k
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>

            <div className="mt-6 space-y-5">
              {promKind === 'PSFS' && (
                <>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Rate how easily you can perform these everyday activities today (0 = unable, 10 = effortless).
                  </p>
                  {['Reach a top shelf overhead', 'Put on a coat or jacket'].map((label, idx) => (
                    <div key={label} className="space-y-2 rounded-2xl bg-[var(--surface-well)]/70 p-4">
                      <div className="flex items-center justify-between text-sm font-semibold text-[var(--ink-primary)]">
                        <span>{label}</span>
                        <span className="tabular-nums font-mono text-base font-bold text-[var(--accent-ink)]">
                          {psfsScores[idx]} / 10
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={10}
                        step={1}
                        aria-label={`${label} score 0 to 10`}
                        value={psfsScores[idx]}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setPsfsScores((prev) => (idx === 0 ? [val, prev[1]] : [prev[0], val]));
                        }}
                        className="w-full"
                      />
                      <div className="flex justify-between text-[11px] text-[var(--ink-muted)]">
                        <span>0 · Unable</span>
                        <span>10 · No difficulty</span>
                      </div>
                    </div>
                  ))}
                </>
              )}

              {promKind === 'QuickDASH' && (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Over the past week, how much difficulty did you have with each task?
                  </p>
                  {QUICKDASH_QUESTIONS.map((q, i) => (
                    <div key={q} className="rounded-2xl bg-[var(--surface-well)]/65 p-3.5">
                      <div className="mb-2.5 text-[13px] font-medium text-[var(--ink-primary)]">{q}</div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {QUICKDASH_OPTIONS.map((opt, optIdx) => {
                          const val = optIdx + 1;
                          const active = qdScores[i] === val;
                          return (
                            <button
                              key={opt}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setQdScores((prev) => prev.map((x, idx) => (idx === i ? val : x)))
                              }
                              className={`btn-tactile min-h-9 rounded-xl border text-[11px] font-semibold ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                  : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                              }`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {promKind === 'KOOS-JR' && (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Think about how your knee has felt over the last 7 days.
                  </p>
                  {KOOS_JR_QUESTIONS.map((q, i) => (
                    <div key={q} className="rounded-2xl bg-[var(--surface-well)]/65 p-3.5">
                      <div className="mb-2.5 text-[13px] font-medium text-[var(--ink-primary)]">{q}</div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {KOOS_JR_OPTIONS.map((opt, val) => {
                          const active = koosScores[i] === val;
                          return (
                            <button
                              key={opt}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setKoosScores((prev) => prev.map((x, idx) => (idx === i ? val : x)))
                              }
                              className={`btn-tactile min-h-9 rounded-xl border text-[11px] font-semibold ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                  : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                              }`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {promKind === 'NDI' && (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Select how much neck discomfort affects each part of your day (0 = no impact, 5 = severe).
                  </p>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {NDI_QUESTIONS.map((q, i) => (
                      <div key={q} className="rounded-2xl bg-[var(--surface-well)]/65 p-3.5">
                        <div className="mb-2 text-[13px] font-medium text-[var(--ink-primary)]">{q}</div>
                        <div className="grid grid-cols-3 gap-1">
                          {NDI_OPTIONS.map((opt, val) => {
                            const active = ndiScores[i] === val;
                            return (
                              <button
                                key={opt}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                  setNdiScores((prev) => prev.map((x, idx) => (idx === i ? val : x)))
                                }
                                className={`btn-tactile min-h-8 rounded-lg border text-[10.5px] font-semibold ${
                                  active
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                    : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                                }`}
                              >
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-5">
              <div>
                <div className="tabular-nums font-mono text-2xl font-bold text-[var(--accent-ink)]">
                  {liveProm.text}
                </div>
                <div className="mt-0.5 text-xs font-medium text-[var(--ink-primary)]">
                  {liveProm.meaning}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                  {liveProm.benchmark}
                </div>
              </div>
              <button
                type="button"
                onClick={handleSaveProm}
                className="btn-tactile min-h-11 rounded-full bg-[var(--accent)] px-6 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
              >
                Save {promKind} Check-In
              </button>
            </div>
          </section>

          <aside className="surface-card rounded-[24px] p-5">
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">Check-In History</h2>
            <ul className="mt-3.5 space-y-2.5">
              {[...store.proms].reverse().map((p) => (
                <li
                  key={p.id}
                  className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]/70 p-3.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[var(--ink-primary)]">{p.kind}</span>
                    <span className="tabular-nums font-mono text-sm font-bold text-[var(--accent-ink)]">
                      {p.score}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
                    {p.dateIso} · {p.summary}
                  </div>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}

      {/* SECTION 3: CLINICIAN & RX PASS + REPORTS & PRIVACY */}
      {section === 'clinician' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
            <section className="surface-card rounded-[24px] p-6">
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                Choose Exercise Protocol ({ALL_PROTOCOLS.length} Available)
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Select any exercise to adjust its safe range and generate an offline prescription pass.
              </p>
              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {ALL_PROTOCOLS.map((p) => {
                  const selected = p.id === rxProtocolId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setRxProtocolId(p.id);
                        if (p.meta.fsm.target_deg > 0) setRxCeilingDeg(p.meta.fsm.target_deg);
                        setRxHoldMs(p.meta.fsm.hold_ms);
                      }}
                      className={`btn-tactile flex flex-col items-start rounded-2xl border p-3.5 text-left ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)]/60 hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="text-[11px] font-semibold text-[var(--accent-ink)]">
                        {formatPackName(p.meta.pack)}
                      </span>
                      <span className="mt-0.5 text-[13px] font-semibold text-[var(--ink-primary)]">
                        {p.meta.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Wallet-Style Offline Rx Pass */}
            <aside className="surface-card flex flex-col items-center rounded-[24px] p-6 text-center">
              <span className="rounded-full bg-[var(--accent-soft)] px-3 py-1 text-[10.5px] font-bold tracking-wider text-[var(--accent-ink)] uppercase">
                Offline Prescription Pass
              </span>
              <h3 className="mt-2.5 text-base font-bold text-[var(--ink-primary)]">
                {rxProtocol.meta.name}
              </h3>

              <div className="mt-4 rounded-2xl border border-[var(--border-hairline)] bg-white p-3 shadow-xs">
                <svg
                  role="img"
                  aria-label={`QR code for ${rxProtocol.meta.name} prescription`}
                  viewBox={`-2 -2 ${qrMatrix.size + 4} ${qrMatrix.size + 4}`}
                  className="h-44 w-44"
                  shapeRendering="crispEdges"
                >
                  <rect x="-2" y="-2" width={qrMatrix.size + 4} height={qrMatrix.size + 4} fill="#ffffff" />
                  <path d={qrPath} fill="#11181c" />
                </svg>
              </div>

              <div className="mt-5 w-full space-y-3 text-left text-xs">
                <label className="block">
                  <div className="mb-1.5 flex justify-between font-medium">
                    <span className="text-[var(--ink-secondary)]">Safe range limit</span>
                    <span className="tabular-nums font-mono font-bold text-[var(--ink-primary)]">
                      {Math.round(rxCeilingDeg)}°
                    </span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={165}
                    step={1}
                    value={rxCeilingDeg}
                    onChange={(e) => setRxCeilingDeg(Number(e.target.value))}
                    className="w-full"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl bg-[var(--surface-well)] p-2.5">
                    <div className="text-[10.5px] font-medium text-[var(--ink-muted)]">Sets</div>
                    <div className="mt-1 flex items-center justify-between">
                      <button
                        type="button"
                        aria-label="Decrease sets"
                        onClick={() => setRxSets((s) => Math.max(1, s - 1))}
                        className="btn-tactile flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                      >
                        −
                      </button>
                      <span className="tabular-nums font-mono text-sm font-bold">{rxSets}</span>
                      <button
                        type="button"
                        aria-label="Increase sets"
                        onClick={() => setRxSets((s) => Math.min(6, s + 1))}
                        className="btn-tactile flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[var(--surface-well)] p-2.5">
                    <div className="text-[10.5px] font-medium text-[var(--ink-muted)]">Reps / set</div>
                    <div className="mt-1 flex items-center justify-between">
                      <button
                        type="button"
                        aria-label="Decrease reps"
                        onClick={() => setRxReps((r) => Math.max(3, r - 1))}
                        className="btn-tactile flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                      >
                        −
                      </button>
                      <span className="tabular-nums font-mono text-sm font-bold">{rxReps}</span>
                      <button
                        type="button"
                        aria-label="Increase reps"
                        onClick={() => setRxReps((r) => Math.min(25, r + 1))}
                        className="btn-tactile flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  downloadTextFile(`${rxProtocol.id}.kinesis-rx.json`, rxCompactPayload, 'application/json');
                  showToast('Prescription file downloaded.');
                }}
                className="btn-tactile mt-5 min-h-11 w-full rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
              >
                Save Prescription File
              </button>
            </aside>
          </div>

          {/* Reports & Privacy Cards */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <section className="surface-card rounded-[24px] p-6">
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">Share with Your Clinician</h2>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                Export a clean printable progress summary or standard health record bundle (HL7 FHIR R4).
              </p>
              {(store.dailyCheckIns.length > 0 || store.appointment.notes.length > 0) && (
                <div className="mt-2.5 inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-ink)]">
                  <span>
                    Includes {store.dailyCheckIns.length} check-in{store.dailyCheckIns.length === 1 ? '' : 's'}
                    {' · '}
                    {store.appointment.notes.length} visit note{store.appointment.notes.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}

              <label htmlFor={notesId} className="mt-4 block text-xs font-semibold text-[var(--ink-secondary)]">
                Notes to include
              </label>
              <textarea
                id={notesId}
                rows={2}
                value={soapNotes}
                onChange={(e) => setSoapNotes(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3 text-xs text-[var(--ink-primary)]"
              />

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSoapPreviewOpen((v) => !v)}
                  className="btn-tactile min-h-10 rounded-full bg-[var(--accent)] px-5 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
                >
                  {soapPreviewOpen ? 'Hide Preview' : 'Preview Summary'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadSoapHtml()}
                  className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold"
                >
                  Download HTML
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadFhir()}
                  className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold"
                >
                  Export FHIR R4
                </button>
              </div>

              {soapPreviewOpen && (
                <iframe
                  title="Progress Summary Report Preview"
                  sandbox=""
                  srcDoc={soapHtml}
                  className="mt-4 h-72 w-full rounded-2xl border border-[var(--border-hairline)] bg-white"
                />
              )}
            </section>

            <section className="surface-card space-y-4 rounded-[24px] p-6">
              <div>
                <h2 className="text-sm font-bold text-[var(--ink-primary)]">Privacy &amp; Local Vault</h2>
                <div className="mt-3 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 text-xs">
                  <div className="font-semibold text-[var(--accent-ink)]">
                    {vaultInfo.runtime === 'tauri' ? 'Encrypted Local Vault Active' : 'Private Browser Preview Active'}
                  </div>
                  <div className="mt-1 text-[var(--ink-secondary)]">
                    {vaultInfo.encryption}
                    {vaultInfo.auditEntries !== null ? ` · ${vaultInfo.auditEntries} audit entries verified` : ''}
                  </div>
                </div>
              </div>

              <label className="flex cursor-pointer items-start justify-between gap-3 rounded-2xl bg-[var(--surface-well)] p-4">
                <div>
                  <div className="text-xs font-semibold text-[var(--ink-primary)]">
                    Optional Face Sign-In (BIPA / GDPR Art. 9)
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                    Off by default. Strictly local with one-click wipe.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={store.biometricConsentOptIn}
                  onChange={(e) => {
                    const next = { ...store, biometricConsentOptIn: e.target.checked };
                    saveClinicalStore(next);
                    setStore(next);
                    showToast(e.target.checked ? 'Opt-in preference saved locally.' : 'Disabled.');
                  }}
                  className="mt-0.5 h-5 w-5 accent-[var(--accent)]"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3">
                {vaultInfo.runtime === 'tauri' && onOpenVaultLock && (
                  <button
                    type="button"
                    onClick={onOpenVaultLock}
                    className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)]"
                  >
                    Lock / Switch Profile
                  </button>
                )}
                {onOpenOnboarding && (
                  <button
                    type="button"
                    onClick={onOpenOnboarding}
                    className="btn-tactile min-h-10 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-semibold text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                  >
                    Start Fresh / Re-run Setup
                  </button>
                )}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
