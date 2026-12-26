import { lazy, Suspense, useState } from 'react';
import { ExercisePreviewCard } from '../camera/ExercisePreviewCard';
import type { StudioModeId } from '../camera/studioModes';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { getExerciseGuide } from '../demo/exerciseGuides';
import { findProtocol } from '../demo/protocols';
import type { DemoPersona } from '../demo/poseSynth';
import { useKinesisWasm } from '../demo/useKinesisWasm';
import type { KinesisWasmModule } from '../demo/wasm';

const MovementLab = lazy(() =>
  import('../demo/MovementLab').then((m) => ({ default: m.MovementLab })),
);
const PainSafetyLab = lazy(() =>
  import('../demo/PainSafetyLab').then((m) => ({ default: m.PainSafetyLab })),
);
const SmoothnessProtocolsLab = lazy(() =>
  import('../demo/SmoothnessProtocolsLab').then((m) => ({ default: m.SmoothnessProtocolsLab })),
);

type SandboxTabId = 'movement' | 'pain' | 'smoothness';

const SANDBOX_TABS: ReadonlyArray<{ id: SandboxTabId; label: string }> = [
  { id: 'movement', label: 'Movement & IK' },
  { id: 'pain', label: 'Safety & Dosing' },
  { id: 'smoothness', label: 'Smoothness & Protocols' },
];

const DEMO_CARDS: ReadonlyArray<{
  id: DemoPersona;
  title: string;
  bodyArea: string;
  mode: StudioModeId;
  protocolId: string;
  summary: string;
  watchFor: readonly string[];
}> = [
  {
    id: 'healthy',
    title: 'Smooth Arm Raise',
    bodyArea: 'Shoulders',
    mode: 'full_body',
    protocolId: 'ortho_shoulder_abduction',
    summary: 'See a calm, steady arm lift with even lowering and smooth tempo.',
    watchFor: [
      'No posture warnings appear',
      'Clean target ring lights up at the top',
      'Steady lowering rhythm from start to finish',
    ],
  },
  {
    id: 'frozen_shoulder',
    title: 'Stiff Shoulder (Shrug Demo)',
    bodyArea: 'Shoulders',
    mode: 'full_body',
    protocolId: 'ortho_shoulder_abduction',
    summary: 'Shows how KINESIS gently notices a shoulder shrug when reach feels tight.',
    watchFor: [
      'Soft amber guide appears near the shoulder',
      'Calm spoken reminder to relax your shoulder',
      'Lower comfortable target recorded automatically',
    ],
  },
  {
    id: 'post_stroke',
    title: 'One-Sided Recovery',
    bodyArea: 'Full Body',
    mode: 'full_body',
    protocolId: 'neuro_bilateral_arm_raise',
    summary: 'Demonstrates lifting both arms together when one side moves more slowly.',
    watchFor: [
      'Side-by-side balance cue stays easy to read',
      'Gentle prompt if the torso starts leaning',
      'Calm pacing encourages controlled effort',
    ],
  },
  {
    id: 'arthritis_hand',
    title: 'Gentle Finger Taps',
    bodyArea: 'Hands & Fingers',
    mode: 'fine_motor',
    protocolId: 'hand_thumb_opposition',
    summary: 'Shows slow thumb-to-finger taps with close-up hand tracking guides.',
    watchFor: [
      'Clear fingertip guide markers',
      'Relaxed tap counting without rushing',
      'Smooth tracking even with mild tremor',
    ],
  },
  {
    id: 'acute_pain_onset',
    title: 'Comfort Guard Demo',
    bodyArea: 'Shoulders',
    mode: 'full_body',
    protocolId: 'ortho_shoulder_abduction',
    summary: 'Shows how the app steps in gently if a movement feels guarded or too sore.',
    watchFor: [
      'Guarded motion triggers a calm pause option',
      'One-tap pain pause button stays within reach',
      'Suggests an easier session next time',
    ],
  },
];

export interface VirtualPatientStudioProps {
  wasm?: KinesisWasmModule | null;
  wasmError?: string | null;
  onLaunchPersona: (opts: {
    persona: DemoPersona;
    mode: StudioModeId;
    protocolId: string;
  }) => void;
  onOpenSettings?: () => void;
}

export function VirtualPatientStudio({
  wasm: wasmProp,
  wasmError: wasmErrorProp,
  onLaunchPersona,
  onOpenSettings,
}: VirtualPatientStudioProps) {
  const [expandedId, setExpandedId] = useState<DemoPersona | null>('healthy');
  const [sandboxTab, setSandboxTab] = useState<SandboxTabId>('movement');
  const [labProtocolId, setLabProtocolId] = useState('ortho_shoulder_abduction');
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const lazyWasm = useKinesisWasm(sandboxOpen && wasmProp === undefined);
  const wasm = wasmProp ?? lazyWasm.wasm;
  const wasmError = wasmErrorProp ?? lazyWasm.error;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-extrabold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-3xl">
            Practice
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            Watch guided examples of how KINESIS coaches real movements — no camera needed.
          </p>
        </div>
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open display and comfort settings"
            className="btn-tactile flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:border-[var(--border-strong)] lg:hidden"
          >
            <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" aria-hidden="true">
              <path
                d="M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              <path
                d="M16.2 10a6.2 6.2 0 0 0-.1-1l1.5-1.2-1.4-2.4-1.8.6a6 6 0 0 0-1.7-1L12.3 3H9.7l-.4 2a6 6 0 0 0-1.7 1l-1.8-.6-1.4 2.4L5.9 9a6.2 6.2 0 0 0 0 2l-1.5 1.2 1.4 2.4 1.8-.6a6 6 0 0 0 1.7 1l.4 2h2.6l.4-2a6 6 0 0 0 1.7-1l1.8.6 1.4-2.4-1.5-1.2a6.2 6.2 0 0 0 .1-1Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>

      {/* Self-contained Swiss Demo Cards with inline expand & instant Watch Demo CTA */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {DEMO_CARDS.map((card) => {
          const isOpen = expandedId === card.id;
          return (
            <article
              key={card.id}
              className={`surface-card card-interactive flex flex-col justify-between gap-4 rounded-[20px] p-4 sm:p-5 transition ${
                isOpen ? 'border-[var(--accent)]' : ''
              }`}
            >
              <div>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setExpandedId(isOpen ? null : card.id)}
                  className="w-full text-left"
                >
                  <span className="inline-flex rounded-[7px] bg-[var(--accent-soft)] px-2 py-1 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--accent-ink)] uppercase">
                    {card.bodyArea}
                  </span>
                  <div className="mt-1.5 flex items-start justify-between gap-2">
                    <h2 className="text-base font-extrabold tracking-[-0.02em] text-[var(--ink-primary)]">
                      {card.title}
                    </h2>
                    <svg
                      viewBox="0 0 16 16"
                      className={`mt-1 h-4 w-4 shrink-0 text-[var(--ink-secondary)] transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M3.5 6l4.5 4.5L12.5 6"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {card.summary}
                  </p>
                </button>

                {isOpen && (() => {
                  const proto = findProtocol(card.protocolId);
                  const guide = getExerciseGuide(card.protocolId);
                  return (
                    <div className="mt-4 space-y-3 border-t border-[var(--border-hairline)] pt-3.5">
                      <ExercisePreviewCard
                        motionKind={guide.motionKind}
                        title={card.title}
                        concentricS={proto.meta.fsm.target_concentric_s}
                        holdMs={proto.meta.fsm.hold_ms}
                        eccentricS={proto.meta.fsm.target_eccentric_s}
                        demoImageUrl={guide.demoImageUrl}
                        videoUrl={guide.demoVideoUrl}
                        compact
                      />
                      <div>
                        <div className="mb-2 text-xs font-bold text-[var(--ink-primary)]">
                          What you&apos;ll notice
                        </div>
                        <ul className="space-y-1.5">
                          {card.watchFor.map((item) => (
                            <li
                              key={item}
                              className="flex items-start gap-2 text-xs leading-snug text-[var(--ink-secondary)]"
                            >
                              <svg
                                viewBox="0 0 16 16"
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-ink)]"
                                fill="none"
                                aria-hidden="true"
                              >
                                <path
                                  d="M3.2 8.4l3 3 6.6-6.8"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  );
                })()}
              </div>

              <button
                type="button"
                onClick={() =>
                  onLaunchPersona({
                    persona: card.id,
                    mode: card.mode,
                    protocolId: card.protocolId,
                  })
                }
                className="btn-tactile btn-primary-swiss inline-flex min-h-11 w-full items-center justify-center rounded-[12px] px-5 text-xs font-bold"
              >
                Watch Demo →
              </button>
            </article>
          );
        })}
      </div>

      {/* Collapsible Developer & Clinician Biomechanics Sandbox */}
      <details
        className="surface-card rounded-[20px] p-4 sm:p-5"
        onToggle={(e) => setSandboxOpen(e.currentTarget.open)}
      >
        <summary className="cursor-pointer list-none">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-extrabold text-[var(--ink-primary)]">
                Developer &amp; Biomechanics Sandbox
              </div>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Advanced live testing tools for developers and clinicians
              </p>
            </div>
            <span className="text-xs font-bold text-[var(--accent-ink)]">Show / Hide</span>
          </div>
        </summary>

        <div className="mt-4 space-y-4 border-t border-[var(--border-hairline)] pt-4">
          <SegmentedControl<SandboxTabId>
            mode="tablist"
            ariaLabel="KINESIS Engine Labs"
            value={sandboxTab}
            onChange={setSandboxTab}
            options={SANDBOX_TABS.map((t) => ({ value: t.id, label: t.label }))}
            className="w-full overflow-x-auto sm:w-auto sm:inline-flex"
          />

          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[#0b0f12] p-4 text-stone-100 sm:p-5">
            {wasmError ? (
              <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-6 text-sm text-rose-200">
                Failed to initialize Rust/WASM engine: {wasmError}
              </div>
            ) : !wasm ? (
              <div className="rounded-xl border border-[#233138] bg-[#10171a] p-10 text-center text-sm text-stone-300">
                Loading compiled Rust/WASM engine…
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="rounded-xl border border-[#233138] bg-[#10171a] p-10 text-center text-sm text-stone-300">
                    Loading sandbox lab…
                  </div>
                }
              >
                {sandboxTab === 'movement' ? (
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
              </Suspense>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
