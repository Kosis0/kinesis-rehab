import { useState } from 'react';
import type { StudioModeId } from '../camera/studioModes';
import { MovementLab } from '../demo/MovementLab';
import { PainSafetyLab } from '../demo/PainSafetyLab';
import type { DemoPersona } from '../demo/poseSynth';
import { SmoothnessProtocolsLab } from '../demo/SmoothnessProtocolsLab';
import type { KinesisWasmModule } from '../demo/wasm';

type SandboxTabId = 'movement' | 'pain' | 'smoothness';

const SANDBOX_TABS: ReadonlyArray<{ id: SandboxTabId; label: string }> = [
  { id: 'movement', label: 'Movement & IK' },
  { id: 'pain', label: 'Safety & Dosing' },
  { id: 'smoothness', label: 'Smoothness & Protocols' },
];

const CLINICAL_PERSONAS: ReadonlyArray<{
  id: DemoPersona;
  title: string;
  tag: string;
  mode: StudioModeId;
  modeLabel: string;
  protocolId: string;
  summary: string;
  detail: string;
  watchFor: readonly string[];
}> = [
  {
    id: 'healthy',
    title: 'Healthy Baseline',
    tag: 'Reference',
    mode: 'full_body',
    modeLabel: 'Full Body',
    protocolId: 'ortho_shoulder_abduction',
    summary: 'Smooth, balanced arm elevation to 120°.',
    detail: 'Follows a natural minimum-jerk trajectory with steady trunk alignment and controlled lowering.',
    watchFor: ['No posture alerts triggered', 'High movement-smoothness score', 'Consistent target holds'],
  },
  {
    id: 'frozen_shoulder',
    title: 'Frozen Shoulder',
    tag: 'Orthopedic',
    mode: 'full_body',
    modeLabel: 'Full Body',
    protocolId: 'ortho_shoulder_abduction',
    summary: 'Limited range with compensatory shoulder shrug.',
    detail: 'As the arm elevates past 70°, the upper shoulder hikes upward along the spine axis to borrow range.',
    watchFor: ['Amber shoulder-level guide activates', 'Gentle coaching prompt to relax the trap', 'Lower peak range logged'],
  },
  {
    id: 'post_stroke',
    title: 'Post-Stroke Recovery',
    tag: 'Neuro',
    mode: 'full_body',
    modeLabel: 'Full Body',
    protocolId: 'neuro_bilateral_arm_raise',
    summary: 'One-sided asymmetry with trunk lean and tremor.',
    detail: 'Right side reaches roughly 72% of left elevation while the torso shifts laterally with mild oscillation.',
    watchFor: ['Lower left/right symmetry score', 'Lateral torso lean cue', 'Smoothness metric flags tremor'],
  },
  {
    id: 'arthritis_hand',
    title: 'Arthritis Hand',
    tag: 'Fine Motor',
    mode: 'fine_motor',
    modeLabel: 'Hands & Fingers',
    protocolId: 'hand_thumb_opposition',
    summary: 'Gentle curl pace with mild 6 Hz hand tremor.',
    detail: 'Simulates slower finger-to-thumb opposition rhythm with subtle postural oscillation detected in real time.',
    watchFor: ['Variability between finger taps', 'Active 4–12 Hz stability band', '21-point hand angle overlay'],
  },
  {
    id: 'acute_pain_onset',
    title: 'Acute Pain Guard',
    tag: 'Safety Guard',
    mode: 'full_body',
    modeLabel: 'Full Body',
    protocolId: 'ortho_shoulder_abduction',
    summary: 'Guarded arc with protective shrug and shift.',
    detail: 'Stops short around 78° to demonstrate gentle safety pause handling and automatic volume reduction.',
    watchFor: ['Protective movement pattern flagged', 'Recommended gentle deload day', 'One-tap pain check-in flow'],
  },
];

export interface VirtualPatientStudioProps {
  wasm: KinesisWasmModule | null;
  wasmError: string | null;
  onLaunchPersona: (opts: {
    persona: DemoPersona;
    mode: StudioModeId;
    protocolId: string;
  }) => void;
}

export function VirtualPatientStudio({
  wasm,
  wasmError,
  onLaunchPersona,
}: VirtualPatientStudioProps) {
  const [section, setSection] = useState<'personas' | 'labs'>('personas');
  const [selectedId, setSelectedId] = useState<DemoPersona>('healthy');
  const [sandboxTab, setSandboxTab] = useState<SandboxTabId>('movement');
  const [labProtocolId, setLabProtocolId] = useState('ortho_shoulder_abduction');

  const selected = CLINICAL_PERSONAS.find((p) => p.id === selectedId) ?? CLINICAL_PERSONAS[0]!;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-3xl">
            Practice Lab
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            Preview realistic movement patterns or explore the underlying biomechanics engine without a camera.
          </p>
        </div>

        <div className="inline-flex gap-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-1" role="group" aria-label="Lab section">
          <button
            type="button"
            aria-pressed={section === 'personas'}
            onClick={() => setSection('personas')}
            className={`btn-tactile min-h-9 rounded-xl px-4 text-xs font-semibold ${
              section === 'personas'
                ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            Virtual Patients
          </button>
          <button
            type="button"
            aria-pressed={section === 'labs'}
            onClick={() => setSection('labs')}
            className={`btn-tactile min-h-9 rounded-xl px-4 text-xs font-semibold ${
              section === 'labs'
                ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            Engine Labs
          </button>
        </div>
      </div>

      {section === 'personas' ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          {/* Clean Selectable Persona List */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {CLINICAL_PERSONAS.map((p) => {
              const active = p.id === selected.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedId(p.id)}
                  className={`btn-tactile surface-card card-interactive flex flex-col items-start rounded-[22px] p-5 text-left ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[var(--accent-ink)]">
                      {p.tag}
                    </span>
                    <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                      {p.modeLabel}
                    </span>
                  </div>
                  <h2 className="mt-2 text-base font-bold text-[var(--ink-primary)]">
                    {p.title}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {p.summary}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Focused Detail & Single Primary Launch Card */}
          <aside className="hero-stage-card flex flex-col justify-between rounded-[26px] p-6">
            <div>
              <span className="inline-flex rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-ink)]">
                {selected.tag} · {selected.modeLabel}
              </span>
              <h2 className="mt-3 text-2xl font-bold tracking-[-0.025em] text-[var(--ink-primary)]">
                {selected.title}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[var(--ink-secondary)]">
                {selected.detail}
              </p>

              <div className="mt-5 border-t border-[var(--border-hairline)] pt-4">
                <div className="mb-2.5 text-xs font-semibold text-[var(--ink-primary)]">
                  What you’ll see live
                </div>
                <ul className="space-y-2">
                  {selected.watchFor.map((item) => (
                    <li key={item} className="flex items-start gap-2.5 text-xs text-[var(--ink-secondary)]">
                      <span
                        aria-hidden="true"
                        className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-bright)]"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                onLaunchPersona({
                  persona: selected.id,
                  mode: selected.mode,
                  protocolId: selected.protocolId,
                })
              }
              className="btn-tactile mt-6 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white shadow-sm hover:bg-[var(--accent-hover)]"
            >
              Run in Virtual Guide →
            </button>
          </aside>
        </div>
      ) : (
        <div className="space-y-4 rounded-[24px] bg-[#0b0f12] p-5 text-stone-100">
          <div
            role="tablist"
            aria-label="KINESIS Engine Labs"
            className="flex flex-wrap gap-1.5 rounded-2xl border border-[#233138] bg-[#10171a] p-1.5"
          >
            {SANDBOX_TABS.map((t) => {
              const active = sandboxTab === t.id;
              return (
                <button
                  key={t.id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => setSandboxTab(t.id)}
                  className={`btn-tactile rounded-xl px-3.5 py-1.5 text-xs font-semibold ${
                    active
                      ? 'bg-teal-500/20 text-teal-200 ring-1 ring-teal-400/45'
                      : 'text-stone-300 hover:bg-[#172126] hover:text-stone-100'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {wasmError ? (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-6 text-sm text-rose-200">
              Failed to initialize Rust/WASM engine: {wasmError}
            </div>
          ) : !wasm ? (
            <div className="rounded-xl border border-[#233138] bg-[#10171a] p-10 text-center text-sm text-stone-300">
              Loading compiled Rust/WASM engine…
            </div>
          ) : sandboxTab === 'movement' ? (
            <MovementLab
              wasm={wasm}
              selectedProtocolId={labProtocolId}
              onSelectProtocolId={setLabProtocolId}
            />
          ) : sandboxTab === 'pain' ? (
            <PainSafetyLab wasm={wasm} />
          ) : (
            <SmoothnessProtocolsLab
              wasm={wasm}
              onOpenInLab={(pid) => {
                setLabProtocolId(pid);
                setSandboxTab('movement');
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
