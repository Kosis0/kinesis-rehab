import { useEffect, useId, useRef, useState } from 'react';
import {
  createFreshUserStore,
  loadClinicalStore,
  saveClinicalStore,
  type CareMode,
  type ClinicalStoreState,
} from '../clinical/clinicalLogic';
import { createVaultProfile } from '../clinical/vaultBridge';

export interface OnboardingDialogProps {
  open: boolean;
  onComplete: (nextStore: ClinicalStoreState) => void;
  onClose?: () => void;
}

const FOCUS_CHOICES: ReadonlyArray<{
  protocolId: string;
  label: string;
  hint: string;
}> = [
  { protocolId: 'ortho_shoulder_abduction', label: 'Shoulders', hint: 'Overhead reach & ease' },
  { protocolId: 'posture_cervical_reset', label: 'Neck & Posture', hint: 'Desk relief & alignment' },
  { protocolId: 'hand_thumb_opposition', label: 'Hands & Fingers', hint: 'Dexterity & gentle grip' },
  { protocolId: 'balance_sit_to_stand', label: 'Knees & Hips', hint: 'Standing & balance' },
  { protocolId: 'neuro_bilateral_arm_raise', label: 'Full Body', hint: 'Balanced symmetry' },
];

const POSTURE_CHOICES: ReadonlyArray<{
  id: 'auto' | 'standing' | 'seated_desk';
  label: string;
}> = [
  { id: 'auto', label: 'Auto' },
  { id: 'standing', label: 'Standing' },
  { id: 'seated_desk', label: 'Seated / Desk' },
];

/**
 * 60-second First-Run Onboarding dialog using native `<dialog>` modal semantics.
 * Lets users start with a clean personalized plan (zero fake sample history) or
 * opt in to exploring with sample preview data.
 */
export function OnboardingDialog({ open, onComplete, onClose }: OnboardingDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const aliasId = useId();
  const psfsLabelId = useId();
  const psfsRangeId = useId();
  const painRangeId = useId();

  const [displayName, setDisplayName] = useState('');
  const [careMode, setCareMode] = useState<CareMode>('self_guided');
  const [focusProtocolId, setFocusProtocolId] = useState('ortho_shoulder_abduction');
  const [preferredPosture, setPreferredPosture] = useState<'auto' | 'standing' | 'seated_desk'>('auto');
  const [baselinePain, setBaselinePain] = useState(2);
  const [psfsActivity, setPsfsActivity] = useState('');
  const [psfsScore, setPsfsScore] = useState(5);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleStartClean = async () => {
    setSaving(true);
    try {
      const created = await createVaultProfile({
        displayName: displayName.trim() || 'My Profile',
      });
      const fresh = createFreshUserStore({
        displayName: displayName.trim() || 'My Profile',
        focusProtocolId,
        careMode,
        preferredPosture,
        baselinePain,
        psfsActivity: psfsActivity.trim() || undefined,
        psfsScore: psfsActivity.trim() ? psfsScore : undefined,
      });
      const nextStore: ClinicalStoreState = {
        ...fresh,
        activeProfileId: created?.id ?? null,
      };
      saveClinicalStore(nextStore);
      onComplete(nextStore);
    } finally {
      setSaving(false);
    }
  };

  const handleExploreSample = () => {
    const current = loadClinicalStore();
    const nextStore: ClinicalStoreState = {
      ...current,
      careMode,
      preferredPosture,
      profileDisplayName: displayName.trim() || current.profileDisplayName,
      onboardingCompleted: true,
    };
    saveClinicalStore(nextStore);
    onComplete(nextStore);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        if (!onClose) {
          e.preventDefault();
          return;
        }
        e.preventDefault();
        onClose();
      }}
      onClose={(e) => {
        if (e.target !== dialogRef.current) return;
        onClose?.();
      }}
      className="kinesis-dialog studio-card m-auto max-h-[92vh] w-[min(95vw,640px)] overflow-y-auto rounded-[28px] p-6 text-[var(--ink-primary)] sm:p-7"
    >
      <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div>
          <span className="inline-flex items-center rounded-full bg-[var(--accent-soft)] px-3 py-0.5 text-[11px] font-bold tracking-wider text-[var(--accent-ink)] uppercase">
            Welcome · 100% On-Device
          </span>
          <h1
            id={titleId}
            className="mt-2 text-2xl leading-tight font-bold tracking-[-0.03em] text-[var(--ink-primary)]"
          >
            Personalize your movement plan
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
            Takes under 60 seconds. Nothing leaves your device — no account, no cloud video.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="btn-tactile min-h-11 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-semibold text-[var(--ink-primary)]"
          >
            Close
          </button>
        )}
      </div>

      <div className="mt-5 space-y-5">
        {/* 1. Care mode */}
        <fieldset>
          <legend className="mb-2 text-xs font-bold text-[var(--ink-primary)]">
            How are you using KINESIS?
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              aria-pressed={careMode === 'self_guided'}
              onClick={() => setCareMode('self_guided')}
              className={`btn-tactile flex min-h-14 flex-col items-start justify-center rounded-2xl border px-4 py-2.5 text-left ${
                careMode === 'self_guided'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
              }`}
            >
              <span className="text-xs font-bold">Self-Guided</span>
              <span className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                Everyday comfort &amp; gentle mobility at home
              </span>
            </button>
            <button
              type="button"
              aria-pressed={careMode === 'between_visits'}
              onClick={() => setCareMode('between_visits')}
              className={`btn-tactile flex min-h-14 flex-col items-start justify-center rounded-2xl border px-4 py-2.5 text-left ${
                careMode === 'between_visits'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
              }`}
            >
              <span className="text-xs font-bold">Between Visits</span>
              <span className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                Calm check-ins &amp; visit notes for your clinician
              </span>
            </button>
          </div>
        </fieldset>

        {/* 2. Primary focus area */}
        <fieldset>
          <legend className="mb-2 text-xs font-bold text-[var(--ink-primary)]">
            What area would you like to start with?
          </legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {FOCUS_CHOICES.map((c) => {
              const selected = focusProtocolId === c.protocolId;
              return (
                <button
                  key={c.protocolId}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setFocusProtocolId(c.protocolId)}
                  className={`btn-tactile flex min-h-14 flex-col items-start justify-center rounded-2xl border px-3.5 py-2 text-left ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="text-xs font-bold">{c.label}</span>
                  <span className="mt-0.5 text-[10.5px] text-[var(--ink-secondary)]">{c.hint}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {/* 3. Posture preference & alias */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-2 text-xs font-bold text-[var(--ink-primary)]">
              Preferred workout setup
            </div>
            <div
              className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-well)] p-1"
              role="group"
              aria-label="Preferred posture"
            >
              {POSTURE_CHOICES.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={preferredPosture === opt.id}
                  onClick={() => setPreferredPosture(opt.id)}
                  className={`min-h-11 rounded-lg px-2 text-xs font-semibold ${
                    preferredPosture === opt.id
                      ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor={aliasId} className="mb-2 block text-xs font-bold text-[var(--ink-primary)]">
              Local profile name (optional)
            </label>
            <input
              id={aliasId}
              type="text"
              autoFocus
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g., Alex"
              className="min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
            />
          </div>
        </div>

        {/* 4. Today's discomfort baseline + optional starter PSFS goal */}
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/70 p-4 sm:grid-cols-2">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-semibold">
              <label htmlFor={painRangeId} className="text-[var(--ink-primary)]">
                Today&apos;s comfort baseline
              </label>
              <span className="tabular-nums font-mono font-bold text-[var(--accent-ink)]">
                {baselinePain} / 10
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
            <div className="mt-1 flex justify-between text-[11px] text-[var(--ink-muted)]">
              <span>0 · Comfortable</span>
              <span>10 · Worst</span>
            </div>
          </div>

          <div>
            <label
              htmlFor={psfsLabelId}
              className="mb-1.5 block text-xs font-semibold text-[var(--ink-primary)]"
            >
              One everyday goal (optional)
            </label>
            <input
              id={psfsLabelId}
              type="text"
              value={psfsActivity}
              onChange={(e) => setPsfsActivity(e.target.value)}
              placeholder="e.g., Reach a top shelf comfortably"
              className="min-h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
            />
            {psfsActivity.trim() && (
              <div className="mt-2">
                <div className="flex justify-between text-[11px] font-medium text-[var(--ink-secondary)]">
                  <label htmlFor={psfsRangeId}>Current ease (0–10)</label>
                  <span className="tabular-nums font-mono font-bold text-[var(--accent-ink)]">
                    {psfsScore}/10
                  </span>
                </div>
                <input
                  id={psfsRangeId}
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={psfsScore}
                  onChange={(e) => setPsfsScore(Number(e.target.value))}
                  className="mt-1 w-full"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hairline)] pt-4">
        <button
          type="button"
          onClick={handleExploreSample}
          className="btn-tactile min-h-12 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
        >
          Explore with Sample Data
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleStartClean()}
          className="btn-tactile min-h-12 rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
        >
          {saving ? 'Setting up…' : 'Start My Clean Plan'}
        </button>
      </div>
    </dialog>
  );
}
