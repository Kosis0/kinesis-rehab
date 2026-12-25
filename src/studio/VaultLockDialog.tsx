import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ProfileDto } from '../bindings';
import { unlockVaultProfile } from '../clinical/vaultBridge';

export interface VaultLockDialogProps {
  open: boolean;
  profiles: readonly ProfileDto[];
  onUnlocked: (profile: ProfileDto) => void;
}

/**
 * Native modal `<dialog>` for unlocking an Argon2id PIN-protected encrypted vault
 * profile when running inside Tauri Desktop / Mobile.
 */
export function VaultLockDialog({ open, profiles, onUnlocked }: VaultLockDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const profileSelectId = useId();
  const pinInputId = useId();
  const errorId = useId();

  const [selectedId, setSelectedId] = useState<string>(() => profiles[0]?.id ?? '');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selectedId && profiles[0]?.id) {
      setSelectedId(profiles[0].id);
    }
  }, [profiles, selectedId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const target = profiles.find((p) => p.id === selectedId) ?? profiles[0];
    if (!target) return;

    setBusy(true);
    setError(null);
    try {
      const res = await unlockVaultProfile(target.id, target.has_pin ? pin : null);
      if (res.authenticated) {
        setPin('');
        onUnlocked(target);
      } else if (res.lockedRetryAfterS !== null) {
        setError(`Too many attempts. Please wait ${res.lockedRetryAfterS}s and try again.`);
      } else {
        setError(res.error ?? 'Incorrect PIN. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const activeProfile = profiles.find((p) => p.id === selectedId) ?? profiles[0];

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'none' } as Record<string, string>)}
      aria-labelledby={titleId}
      onCancel={(e) => e.preventDefault()}
      className="kinesis-dialog studio-card m-auto w-[min(92vw,420px)] rounded-[24px] p-6 text-[var(--ink-primary)]"
    >
      <div className="space-y-1.5">
        <span className="inline-flex rounded-full bg-[var(--accent-soft)] px-3 py-0.5 text-[11px] font-bold text-[var(--accent-ink)] uppercase">
          Encrypted Local Vault
        </span>
        <h1 id={titleId} className="text-xl font-bold tracking-[-0.025em]">
          Unlock your profile
        </h1>
        <p className="text-xs text-[var(--ink-secondary)]">
          Protected on-device with XChaCha20-Poly1305 &amp; Argon2id PIN hashing.
        </p>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
        {profiles.length > 1 && (
          <div>
            <label
              htmlFor={profileSelectId}
              className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
            >
              Profile
            </label>
            <select
              id={profileSelectId}
              value={selectedId}
              onChange={(e) => {
                setSelectedId(e.target.value);
                setError(null);
              }}
              className="min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-sm text-[var(--ink-primary)]"
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          </div>
        )}

        {activeProfile?.has_pin && (
          <div>
            <label
              htmlFor={pinInputId}
              className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
            >
              PIN for {activeProfile.display_name}
            </label>
            <input
              id={pinInputId}
              type="password"
              inputMode="numeric"
              autoFocus
              required
              autoComplete="current-password"
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? errorId : undefined}
              value={pin}
              onChange={(e) => {
                setPin(e.target.value);
                setError(null);
              }}
              placeholder="Enter PIN"
              className="min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
            />
          </div>
        )}

        {error && (
          <p
            id={errorId}
            role="alert"
            className="rounded-xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--rose-ink)]"
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="btn-tactile min-h-12 w-full rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
        >
          {busy ? 'Unlocking…' : 'Unlock Vault'}
        </button>
      </form>
    </dialog>
  );
}
