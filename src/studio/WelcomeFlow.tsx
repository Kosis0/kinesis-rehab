import { useId, useState } from 'react';
import {
  createFreshUserStore,
  saveClinicalStore,
  type CareMode,
  type ClinicalStoreState,
} from '../clinical/clinicalLogic';
import { createVaultProfile } from '../clinical/vaultBridge';

export interface WelcomeFlowProps {
  initialDisplayName?: string;
  onComplete: (nextStore: ClinicalStoreState) => void | Promise<void>;
}

const FOCUS_CHOICES: ReadonlyArray<{
  protocolId: string;
  label: string;
  hint: string;
}> = [
  { protocolId: 'ortho_shoulder_abduction', label: 'Shoulders', hint: 'Overhead reach & ease' },
  { protocolId: 'posture_cervical_reset', label: 'Neck & Posture', hint: 'Gentle relief & alignment' },
  { protocolId: 'hand_thumb_opposition', label: 'Hands & Fingers', hint: 'Dexterity & easy grip' },
  { protocolId: 'balance_sit_to_stand', label: 'Knees & Hips', hint: 'Standing & balance' },
  { protocolId: 'neuro_bilateral_arm_raise', label: 'Full Body', hint: 'Balanced symmetry' },
];

function WelcomeBrandMark() {
  return (
    <div className="flex h-16 w-16 items-center justify-center rounded-[20px] bg-[var(--accent)] text-white shadow-sm">
      <svg viewBox="0 0 24 24" className="h-9 w-9" fill="none" aria-hidden="true">
        <path d="M6.5 18.5V5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M6.5 12.2L16.2 6.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M6.5 12.2L17.4 17.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <circle cx="6.5" cy="12.2" r="2.3" fill="#ffffff" />
      </svg>
    </div>
  );
}

function comfortWord(pain: number): string {
  if (pain <= 2) return 'Comfortable';
  if (pain <= 5) return 'A bit sore';
  return 'Too sore';
}

/**
 * Calm, full-page welcome and 3-step setup flow rendered directly on first run
 * (instead of blocking the dashboard with a modal popup).
 */
export function WelcomeFlow({ initialDisplayName = '', onComplete }: WelcomeFlowProps) {
  const aliasId = useId();
  const painRangeId = useId();
  const goalId = useId();
  const goalEaseId = useId();

  const [step, setStep] = useState<1 | 2>(1);
  const [careMode, setCareMode] = useState<CareMode>('self_guided');
  const [focusProtocolId, setFocusProtocolId] = useState('ortho_shoulder_abduction');
  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [baselinePain, setBaselinePain] = useState(2);
  const [psfsActivity, setPsfsActivity] = useState('');
  const [psfsScore, setPsfsScore] = useState(5);
  const [saving, setSaving] = useState(false);

  const handleFinishClean = async () => {
    setSaving(true);
    try {
      const cleanName = displayName.trim() || initialDisplayName.trim() || 'My Profile';
      const created = await createVaultProfile({ displayName: cleanName });
      const fresh = createFreshUserStore({
        displayName: cleanName,
        focusProtocolId,
        careMode,
        preferredPosture: 'auto',
        baselinePain,
        psfsActivity: psfsActivity.trim() || undefined,
        psfsScore: psfsActivity.trim() ? psfsScore : undefined,
      });
      const nextStore: ClinicalStoreState = {
        ...fresh,
        activeProfileId: created?.id ?? fresh.activeProfileId,
      };
      saveClinicalStore(nextStore);
      await onComplete(nextStore);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[var(--surface-canvas)] px-5 pb-[max(env(safe-area-inset-bottom,0px),24px)] pt-[max(env(safe-area-inset-top,0px),24px)] text-[var(--ink-primary)]">
      <main className="mx-auto flex w-full max-w-[540px] flex-1 flex-col justify-center">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <WelcomeBrandMark />
            <div>
              <div className="font-mono text-[11px] font-bold tracking-[0.14em] text-[var(--accent-ink)] uppercase">
                Personalize Your Plan
              </div>
              <div className="text-xs text-[var(--ink-secondary)]">
                Step {step} of 2 · Saved to your account
              </div>
            </div>
          </div>
          <div aria-hidden="true" className="flex items-center gap-1.5">
            <span className="h-1.5 w-8 rounded-full bg-[var(--accent-bright)]" />
            <span className={`h-1.5 w-8 rounded-full ${step === 2 ? 'bg-[var(--accent-bright)]' : 'bg-[var(--border-strong)] opacity-35'}`} />
          </div>
        </div>

        {step === 1 && (
          <div className="view-enter space-y-6">
            <div>
              <div className="text-xs font-bold tracking-wider text-[var(--accent-ink)] uppercase">
                Step 1 of 2
              </div>
              <h1 className="mt-1.5 text-2xl leading-tight font-extrabold tracking-[-0.03em] sm:text-3xl">
                Choose your focus
              </h1>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                You can change either of these anytime inside the app.
              </p>
            </div>

            <fieldset className="space-y-2.5">
              <legend className="text-sm font-bold text-[var(--ink-primary)]">
                How are you using KINESIS?
              </legend>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  aria-pressed={careMode === 'self_guided'}
                  onClick={() => setCareMode('self_guided')}
                  className={`btn-tactile flex min-h-16 flex-col items-start justify-center rounded-2xl border px-4 py-3 text-left ${
                    careMode === 'self_guided'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="text-sm font-bold">Self-Guided</span>
                  <span className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                    Simple everyday comfort at home
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={careMode === 'between_visits'}
                  onClick={() => setCareMode('between_visits')}
                  className={`btn-tactile flex min-h-16 flex-col items-start justify-center rounded-2xl border px-4 py-3 text-left ${
                    careMode === 'between_visits'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="text-sm font-bold">Between Visits</span>
                  <span className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                    Track notes &amp; summaries for your clinician
                  </span>
                </button>
              </div>
            </fieldset>

            <fieldset className="space-y-2.5">
              <legend className="text-sm font-bold text-[var(--ink-primary)]">
                What area would you like to start with?
              </legend>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {FOCUS_CHOICES.map((c) => {
                  const selected = focusProtocolId === c.protocolId;
                  return (
                    <button
                      key={c.protocolId}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setFocusProtocolId(c.protocolId)}
                      className={`btn-tactile flex min-h-16 flex-col items-start justify-center rounded-2xl border px-3.5 py-2.5 text-left ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)]'
                      }`}
                    >
                      <span className="text-sm font-bold">{c.label}</span>
                      <span className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">{c.hint}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="btn-tactile min-h-13 flex-1 rounded-full bg-[var(--accent)] px-6 text-base font-bold text-white hover:bg-[var(--accent-hover)]"
              >
                Continue
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="view-enter space-y-6">
            <div>
              <div className="text-xs font-bold tracking-wider text-[var(--accent-ink)] uppercase">
                Step 2 of 2 · Optional
              </div>
              <h1 className="mt-1.5 text-2xl leading-tight font-extrabold tracking-[-0.03em] sm:text-3xl">
                A few quick details
              </h1>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                Camera video stays on your device. Preferences sync to your account. Skip anything you like.
              </p>
            </div>

            <div className="space-y-4">
              <div className="surface-card rounded-2xl p-4">
                <label htmlFor={aliasId} className="mb-1.5 block text-sm font-bold text-[var(--ink-primary)]">
                  Your first name or nickname
                </label>
                <input
                  id={aliasId}
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g., Alex"
                  className="min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </div>

              <div className="surface-card rounded-2xl p-4">
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <label htmlFor={painRangeId} className="text-sm font-bold text-[var(--ink-primary)]">
                    How comfortable do you feel today?
                  </label>
                  <span className="shrink-0 text-xs font-bold text-[var(--accent-ink)]">
                    {comfortWord(baselinePain)} · {baselinePain}/10
                  </span>
                </div>
                <input
                  id={painRangeId}
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={baselinePain}
                  onChange={(e) => setBaselinePain(Number(e.target.value))}
                  className="w-full"
                />
                <div className="mt-1.5 flex justify-between text-xs text-[var(--ink-muted)]">
                  <span>Comfortable</span>
                  <span>Too sore</span>
                </div>
              </div>

              <div className="surface-card rounded-2xl p-4">
                <label htmlFor={goalId} className="mb-1.5 block text-sm font-bold text-[var(--ink-primary)]">
                  One everyday activity you&apos;d like to feel easier
                </label>
                <input
                  id={goalId}
                  type="text"
                  value={psfsActivity}
                  onChange={(e) => setPsfsActivity(e.target.value)}
                  placeholder="e.g., Reach a top shelf comfortably"
                  className="min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
                {psfsActivity.trim() && (
                  <div className="mt-3">
                    <div className="flex justify-between text-xs font-semibold text-[var(--ink-secondary)]">
                      <label htmlFor={goalEaseId}>How easy does it feel today?</label>
                      <span className="tabular-nums font-mono font-bold text-[var(--accent-ink)]">
                        {psfsScore} / 10
                      </span>
                    </div>
                    <input
                      id={goalEaseId}
                      type="range"
                      min={0}
                      max={10}
                      step={1}
                      value={psfsScore}
                      onChange={(e) => setPsfsScore(Number(e.target.value))}
                      className="mt-1.5 w-full"
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="btn-tactile min-h-13 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-6 text-sm font-semibold text-[var(--ink-primary)]"
              >
                Back
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleFinishClean()}
                className="btn-tactile min-h-13 flex-1 rounded-full bg-[var(--accent)] px-6 text-base font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {saving ? 'Setting up…' : 'Start My Plan'}
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
