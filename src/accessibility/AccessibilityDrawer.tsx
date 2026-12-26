import { useEffect, useId, useRef, useState } from 'react';
import {
  NEURAL_VOICE_PRESETS,
  type VoiceEngineMode,
} from '../audio/cloudTtsClient';
import type { VoiceCoachVerbosity } from '../audio/workoutVoiceCoach';
import { useAuth } from '../auth/AuthContext';
import { CustomSelect } from '../components/CustomSelect';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { useSheetSwipeDismiss } from '../hooks/useSheetSwipeDismiss';
import { resetAppSettings, useAppSettings } from '../settings/appSettings';
import { listVideoDevices, type CameraDeviceInfo } from '../vision/camera';
import {
  useAccessibility,
  type ClinicalTheme,
  type HemineglectMode,
  type TextScale,
} from './AccessibilityContext';

const THEME_OPTIONS: ReadonlyArray<{
  id: ClinicalTheme;
  name: string;
  desc: string;
  swatches: [string, string, string];
}> = [
  {
    id: 'light',
    name: 'Alabaster Light',
    desc: 'Daylight paper, AAA contrast',
    swatches: ['#f4f3ef', '#065a52', '#11181c'],
  },
  {
    id: 'dark',
    name: 'Obsidian Dark',
    desc: 'Low-glare studio dark',
    swatches: ['#090c0f', '#2dd4bf', '#f2f5f7'],
  },
  {
    id: 'photophobia',
    name: 'Warm Amber',
    desc: 'Soft low-glare amber',
    swatches: ['#16110c', '#d9933b', '#ede0ca'],
  },
  {
    id: 'high_contrast',
    name: 'High Contrast',
    desc: 'Pure black/white AAA',
    swatches: ['#000000', '#00f0d8', '#ffe600'],
  },
];

const HEMINEGLECT_OPTIONS: ReadonlyArray<{ id: HemineglectMode; label: string; desc: string }> = [
  { id: 'off', label: 'Off', desc: 'Centered' },
  { id: 'left', label: 'Left', desc: 'Left anchor' },
  { id: 'right', label: 'Right', desc: 'Right anchor' },
];

const TEXT_SCALES: ReadonlyArray<{ id: TextScale; label: string; desc: string }> = [
  { id: '100', label: '100%', desc: 'Standard' },
  { id: '115', label: '115%', desc: 'Larger' },
  { id: '130', label: '130%', desc: 'Extra large' },
];

const VERBOSITY_OPTIONS: ReadonlyArray<{ id: VoiceCoachVerbosity; label: string; desc: string }> = [
  { id: 'full', label: 'Full', desc: 'Phase cues & counts' },
  { id: 'minimal', label: 'Minimal', desc: 'Milestones only' },
  { id: 'muted', label: 'Muted', desc: 'Silent coach' },
];

const ENGINE_OPTIONS: ReadonlyArray<{ id: VoiceEngineMode; label: string; desc: string }> = [
  { id: 'local_os', label: 'Device Voice', desc: 'Built-in & private' },
  { id: 'chimes_only', label: 'Chimes Only', desc: 'Calm tones' },
  { id: 'cloud_neural', label: 'Cloud Neural', desc: 'Optional online voice' },
];

type SettingsTab = 'account' | 'appearance' | 'voice' | 'camera';

/**
 * Unified App Settings sheet:
 * - Appearance: themes, text size, comfort aids
 * - Voice & Audio: coach verbosity, voice engine, optional neural preset
 * - Camera & Tracking: camera picker, tracking speed, hardware, opt-in hand gestures
 */
export function AccessibilityDrawer() {
  const {
    settings,
    drawerOpen,
    setDrawerOpen,
    setTheme,
    setHemineglect,
    setTextScale,
    setCalmMotion,
    setSolidSurfaces,
    applyLowGlarePreset,
    resetDefaults,
  } = useAccessibility();

  const auth = useAuth();
  const [appSettings, updateAppSettings] = useAppSettings();
  const [devices, setDevices] = useState<CameraDeviceInfo[]>([]);
  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [nameDraft, setNameDraft] = useState(auth.user?.displayName ?? '');
  const [accountMsg, setAccountMsg] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [unsyncedSignOutPrompt, setUnsyncedSignOutPrompt] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteExpanded, setDeleteExpanded] = useState(false);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const calmId = useId();
  const solidId = useId();
  const gesturesId = useId();
  const cameraSelectId = useId();
  const accountNameId = useId();
  const deleteConfirmId = useId();
  const { handleProps } = useSheetSwipeDismiss(dialogRef, () => setDrawerOpen(false), drawerOpen);

  useEffect(() => {
    setNameDraft(auth.user?.displayName ?? '');
  }, [auth.user?.displayName, drawerOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) {
      dialog.showModal();
      void listVideoDevices().then(setDevices);
    } else if (!drawerOpen && dialog.open) {
      dialog.close();
    }
  }, [drawerOpen]);

  // Progressive fallback for browsers lacking <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const cameraOptions = [
    { value: '', label: 'Auto (Front Camera)' },
    ...devices.map((d) => ({ value: d.deviceId, label: d.label })),
  ];

  const handleResetAll = () => {
    resetDefaults();
    updateAppSettings(resetAppSettings());
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={(e) => {
        if (e.target !== dialogRef.current) return;
        setDrawerOpen(false);
      }}
      className="kinesis-sheet studio-card w-full max-w-full rounded-t-[28px] border-x-0 border-b-0 bg-[var(--surface-card)] p-0 text-[var(--ink-primary)] sm:inset-auto sm:m-auto sm:max-w-[540px] sm:rounded-[28px] sm:border"
    >
      <div className="flex max-h-[86dvh] flex-col">
        {/* Sticky Header */}
        <div
          {...handleProps}
          className="shrink-0 border-b border-[var(--border-hairline)] px-5 pb-3 pt-2.5 sm:pt-5"
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-[var(--border-strong)] sm:hidden"
          />
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-lg font-extrabold tracking-[-0.025em]">
              Settings
            </h2>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="btn-tactile min-h-10 shrink-0 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
            >
              Done
            </button>
          </div>

          <SegmentedControl<SettingsTab>
            mode="tablist"
            ariaLabel="Settings sections"
            value={tab}
            onChange={setTab}
            fullWidth
            size="sm"
            className="mt-3"
            options={[
              { value: 'account', label: 'Account' },
              { value: 'appearance', label: 'Display' },
              { value: 'voice', label: 'Voice' },
              { value: 'camera', label: 'Camera' },
            ]}
          />
        </div>

        {/* Tab Panel Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 pb-[max(env(safe-area-inset-bottom,0px),18px)]">
          {tab === 'account' && (
            <div className="space-y-4">
              <div className="flex items-center gap-3.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-base font-extrabold text-white">
                  {(auth.user?.displayName?.trim()[0] ?? 'K').toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-extrabold text-[var(--ink-primary)]">
                    {auth.user?.displayName || 'My Profile'}
                  </div>
                  <div className="truncate text-xs text-[var(--ink-secondary)]">
                    {auth.user?.email || 'Signed in'}
                  </div>
                </div>
              </div>

              {accountMsg && (
                <div
                  role={accountMsg.tone === 'err' ? 'alert' : 'status'}
                  className={`rounded-2xl border px-3.5 py-2.5 text-xs font-semibold ${
                    accountMsg.tone === 'err'
                      ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]'
                      : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  }`}
                >
                  {accountMsg.text}
                </div>
              )}

              <div className="space-y-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/70 p-4">
                <label
                  htmlFor={accountNameId}
                  className="block text-xs font-bold text-[var(--ink-primary)]"
                >
                  Display name
                </label>
                <div className="flex gap-2">
                  <input
                    id={accountNameId}
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-sm text-[var(--ink-primary)]"
                  />
                  <button
                    type="button"
                    disabled={accountBusy || !nameDraft.trim()}
                    onClick={() => {
                      void (async () => {
                        setAccountBusy(true);
                        setAccountMsg(null);
                        try {
                          const res = await auth.updateDisplayName(nameDraft);
                          setAccountMsg(
                            res.ok
                              ? { text: 'Display name saved.', tone: 'ok' }
                              : { text: res.error ?? 'Could not save name.', tone: 'err' },
                          );
                        } finally {
                          setAccountBusy(false);
                        }
                      })();
                    }}
                    className="btn-tactile min-h-11 shrink-0 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-white disabled:opacity-50"
                  >
                    Save
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/70 p-4">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[var(--ink-primary)]">Cloud Sync</div>
                  <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                    {auth.syncStatus === 'syncing'
                      ? 'Syncing your progress…'
                      : auth.syncStatus === 'synced'
                        ? auth.lastSyncedAt
                          ? `Synced · ${new Date(auth.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                          : 'Up to date'
                        : auth.syncStatus === 'offline'
                          ? 'Offline — saved on this device'
                          : auth.syncStatus === 'error'
                            ? auth.syncError || 'Sync paused — tap Retry'
                            : 'Ready to sync'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={auth.syncStatus === 'syncing'}
                  onClick={() => void auth.syncNow()}
                  className="btn-tactile min-h-10 shrink-0 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-bold text-[var(--ink-primary)] disabled:opacity-50"
                >
                  {auth.syncStatus === 'error' ? 'Retry' : 'Sync Now'}
                </button>
              </div>

              <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                Camera video and body tracking stay on your device. Structured progress (plan,
                completed sessions, check-ins, and preferences) syncs to KINESIS Cloud.
              </p>

              {unsyncedSignOutPrompt && (
                <div
                  role="alert"
                  className="space-y-2.5 rounded-2xl border border-[var(--amber-border)] bg-[var(--amber-soft)] p-4 text-xs text-[var(--amber-ink)]"
                >
                  <p className="font-bold">You have changes that haven&apos;t synced yet.</p>
                  <p>
                    Signing out now will clear unsynced local data on this device. You can retry
                    sync first or sign out anyway.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={accountBusy}
                      onClick={() => {
                        void (async () => {
                          setAccountBusy(true);
                          try {
                            await auth.syncNow();
                            const res = await auth.signOut();
                            if (res.ok) {
                              setUnsyncedSignOutPrompt(false);
                              setDrawerOpen(false);
                            }
                          } finally {
                            setAccountBusy(false);
                          }
                        })();
                      }}
                      className="btn-tactile min-h-11 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-white disabled:opacity-50"
                    >
                      Retry Sync &amp; Sign Out
                    </button>
                    <button
                      type="button"
                      disabled={accountBusy}
                      onClick={() => {
                        void (async () => {
                          setAccountBusy(true);
                          try {
                            await auth.signOut({ force: true });
                            setUnsyncedSignOutPrompt(false);
                            setDrawerOpen(false);
                          } finally {
                            setAccountBusy(false);
                          }
                        })();
                      }}
                      className="btn-tactile min-h-11 rounded-xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 text-xs font-bold text-[var(--rose-ink)] disabled:opacity-50"
                    >
                      Sign Out Anyway
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={accountBusy}
                onClick={() => {
                  void (async () => {
                    setAccountBusy(true);
                    setAccountMsg(null);
                    try {
                      const res = await auth.signOut();
                      if (res.ok) {
                        setUnsyncedSignOutPrompt(false);
                        setDrawerOpen(false);
                      } else if (res.hasUnsyncedChanges) {
                        setUnsyncedSignOutPrompt(true);
                      }
                    } finally {
                      setAccountBusy(false);
                    }
                  })();
                }}
                className="btn-tactile min-h-12 w-full rounded-2xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 text-xs font-bold text-[var(--rose-ink)] disabled:opacity-50"
              >
                Sign Out
              </button>

              <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/60 p-4">
                <button
                  type="button"
                  aria-expanded={deleteExpanded}
                  onClick={() => {
                    setDeleteExpanded((v) => !v);
                    setDeleteConfirmText('');
                  }}
                  className="btn-tactile flex min-h-11 w-full items-center justify-between text-left text-xs font-bold text-[var(--rose-ink)]"
                >
                  <span>Delete Account &amp; Cloud Data</span>
                  <span aria-hidden="true">{deleteExpanded ? '−' : '+'}</span>
                </button>
                {deleteExpanded && (
                  <div className="mt-3 space-y-2.5 border-t border-[var(--border-hairline)] pt-3">
                    <p className="text-xs text-[var(--ink-secondary)]">
                      Permanently erases your KINESIS Cloud account, sessions, check-ins, and
                      local cache (GDPR Art. 17). This cannot be undone.
                    </p>
                    <label
                      htmlFor={deleteConfirmId}
                      className="block text-xs font-semibold text-[var(--ink-primary)]"
                    >
                      Type <span className="font-mono font-bold">DELETE</span> to confirm
                    </label>
                    <input
                      id={deleteConfirmId}
                      type="text"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      autoComplete="off"
                      placeholder="DELETE"
                      className="min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-sm text-[var(--ink-primary)]"
                    />
                    <button
                      type="button"
                      disabled={accountBusy || deleteConfirmText.trim() !== 'DELETE'}
                      onClick={() => {
                        void (async () => {
                          setAccountBusy(true);
                          setAccountMsg(null);
                          try {
                            const res = await auth.deleteAccount();
                            if (res.ok) {
                              setDrawerOpen(false);
                            } else {
                              setAccountMsg({
                                text: res.error ?? 'Could not delete account.',
                                tone: 'err',
                              });
                            }
                          } finally {
                            setAccountBusy(false);
                          }
                        })();
                      }}
                      className="btn-tactile min-h-11 w-full rounded-xl bg-[var(--rose)] px-4 text-xs font-bold text-white disabled:opacity-45"
                    >
                      Permanently Delete Account
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'appearance' && (
            <>
              <div className="grid grid-cols-2 gap-2.5" role="group" aria-label="Display theme">
                {THEME_OPTIONS.map((opt) => {
                  const active = settings.theme === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setTheme(opt.id)}
                      className={`btn-tactile flex min-h-16 flex-col items-start justify-between rounded-2xl border p-3.5 text-left ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--ink-primary)]">{opt.name}</span>
                        <span className="flex items-center gap-0.5" aria-hidden="true">
                          {opt.swatches.map((hex) => (
                            <span
                              key={hex}
                              className="h-3 w-3 rounded-full border border-white/40"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </span>
                      </div>
                      <span className="mt-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                        {opt.desc}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div>
                <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">Text Size</div>
                <div className="grid grid-cols-3 gap-2" role="group" aria-label="Typography scale">
                  {TEXT_SCALES.map((opt) => {
                    const active = settings.textScale === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setTextScale(opt.id)}
                        className={`btn-tactile flex min-h-14 flex-col items-center justify-center rounded-2xl border px-2 py-2 ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="tabular-nums font-mono text-sm font-bold text-[var(--ink-primary)]">
                          {opt.label}
                        </span>
                        <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                          {opt.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={applyLowGlarePreset}
                className="btn-tactile flex min-h-12 w-full items-center justify-between rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 text-left"
              >
                <span className="text-xs font-bold text-[var(--accent-ink)]">
                  One-tap Low-Glare Comfort Preset
                </span>
                <span className="text-xs font-bold text-[var(--accent-ink)]">Apply →</span>
              </button>

              <details className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/70 p-3.5">
                <summary className="cursor-pointer list-none text-xs font-bold text-[var(--ink-primary)]">
                  Motion &amp; Visual Attention Aids
                </summary>
                <div className="mt-3 space-y-3">
                  <div>
                    <div className="mb-1.5 text-[11px] font-bold text-[var(--ink-secondary)]">
                      Visual Attention Anchor (Hemineglect)
                    </div>
                    <div
                      className="grid grid-cols-3 gap-2"
                      role="group"
                      aria-label="Hemineglect spatial anchor side"
                    >
                      {HEMINEGLECT_OPTIONS.map((opt) => {
                        const active = settings.hemineglect === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setHemineglect(opt.id)}
                            className={`btn-tactile flex min-h-12 flex-col items-center justify-center rounded-xl border p-2 text-center ${
                              active
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-hairline)] bg-[var(--surface-card)]'
                            }`}
                          >
                            <span className="text-xs font-bold text-[var(--ink-primary)]">{opt.label}</span>
                            <span className="text-[10.5px] text-[var(--ink-secondary)]">{opt.desc}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <label
                    htmlFor={calmId}
                    className="flex min-h-13 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-xs font-bold text-[var(--ink-primary)]">Calm Motion</div>
                      <div className="text-[11px] text-[var(--ink-secondary)]">
                        Turn off slide and entry animations
                      </div>
                    </div>
                    <input
                      id={calmId}
                      type="checkbox"
                      checked={settings.calmMotion}
                      onChange={(e) => setCalmMotion(e.target.checked)}
                      className="h-5 w-5 accent-[var(--accent)]"
                    />
                  </label>

                  <label
                    htmlFor={solidId}
                    className="flex min-h-13 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-xs font-bold text-[var(--ink-primary)]">Solid Surfaces</div>
                      <div className="text-[11px] text-[var(--ink-secondary)]">
                        Use solid cards with maximum clarity
                      </div>
                    </div>
                    <input
                      id={solidId}
                      type="checkbox"
                      checked={settings.solidSurfaces}
                      onChange={(e) => setSolidSurfaces(e.target.checked)}
                      className="h-5 w-5 accent-[var(--accent)]"
                    />
                  </label>
                </div>
              </details>
            </>
          )}

          {tab === 'voice' && (
            <>
              <div>
                <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
                  Voice Coach Guidance
                </div>
                <div className="grid grid-cols-3 gap-2" role="group" aria-label="Voice coach verbosity">
                  {VERBOSITY_OPTIONS.map((opt) => {
                    const active = appSettings.voiceVerbosity === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppSettings({ voiceVerbosity: opt.id })}
                        className={`btn-tactile flex min-h-14 flex-col items-center justify-center rounded-2xl border p-2 text-center ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="text-xs font-bold text-[var(--ink-primary)]">{opt.label}</span>
                        <span className="mt-0.5 text-[10.5px] text-[var(--ink-secondary)]">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
                  Voice Engine
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="group" aria-label="Voice engine">
                  {ENGINE_OPTIONS.map((opt) => {
                    const active = appSettings.voiceEngineMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppSettings({ voiceEngineMode: opt.id })}
                        className={`btn-tactile flex min-h-14 flex-col items-start justify-center rounded-2xl border px-3.5 py-2 text-left sm:items-center sm:text-center ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="text-xs font-bold text-[var(--ink-primary)]">{opt.label}</span>
                        <span className="mt-0.5 text-[10.5px] text-[var(--ink-secondary)]">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {appSettings.voiceEngineMode === 'cloud_neural' && (
                <div>
                  <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
                    Neural Voice Preset
                  </div>
                  <div className="grid grid-cols-2 gap-2" role="group" aria-label="Neural voice preset">
                    {NEURAL_VOICE_PRESETS.map((preset) => {
                      const active = appSettings.neuralVoiceId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => updateAppSettings({ neuralVoiceId: preset.id })}
                          className={`btn-tactile flex min-h-12 flex-col items-start justify-center rounded-xl border px-3 py-2 text-left ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                              : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
                          }`}
                        >
                          <span className="text-xs font-bold">{preset.label}</span>
                          <span className="text-[10.5px] text-[var(--ink-secondary)]">{preset.description}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'camera' && (
            <>
              <div>
                <label
                  htmlFor={cameraSelectId}
                  className="mb-2 block text-xs font-bold text-[var(--ink-secondary)]"
                >
                  Preferred Camera
                </label>
                <CustomSelect
                  id={cameraSelectId}
                  sheetTitle="Preferred Camera"
                  value={appSettings.cameraDeviceId}
                  options={cameraOptions}
                  onChange={(val) => updateAppSettings({ cameraDeviceId: val })}
                />
              </div>

              <div>
                <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
                  Tracking Speed
                </div>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Tracking speed">
                  {([
                    { id: 'lite', label: 'Fast & Smooth', desc: 'Best for phones' },
                    { id: 'full', label: 'High Detail', desc: 'Best for PC' },
                  ] as const).map((opt) => {
                    const active = appSettings.trackingQuality === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppSettings({ trackingQuality: opt.id })}
                        className={`btn-tactile flex min-h-14 flex-col items-start justify-center rounded-2xl border px-4 py-2 text-left ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="text-xs font-bold text-[var(--ink-primary)]">{opt.label}</span>
                        <span className="text-[11px] text-[var(--ink-secondary)]">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
                  Hardware Acceleration
                </div>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Hardware acceleration">
                  {([
                    { id: 'GPU', label: 'GPU Accelerated', desc: 'Recommended' },
                    { id: 'CPU', label: 'CPU Compatibility', desc: 'Fallback mode' },
                  ] as const).map((opt) => {
                    const active = appSettings.trackingHardware === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppSettings({ trackingHardware: opt.id })}
                        className={`btn-tactile flex min-h-14 flex-col items-start justify-center rounded-2xl border px-4 py-2 text-left ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="text-xs font-bold text-[var(--ink-primary)]">{opt.label}</span>
                        <span className="text-[11px] text-[var(--ink-secondary)]">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <label
                htmlFor={gesturesId}
                className="flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 py-3"
              >
                <div>
                  <div className="text-xs font-bold text-[var(--ink-primary)]">
                    Hand Gestures During Body Exercises
                  </div>
                  <div className="text-[11px] text-[var(--ink-secondary)]">
                    Keep off on phones for the smoothest frame rate
                  </div>
                </div>
                <input
                  id={gesturesId}
                  type="checkbox"
                  checked={appSettings.enableGestures}
                  onChange={(e) => updateAppSettings({ enableGestures: e.target.checked })}
                  className="h-5 w-5 shrink-0 accent-[var(--accent)]"
                />
              </label>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={handleResetAll}
                  className="btn-tactile min-h-10 rounded-full border border-[var(--border-hairline)] px-4 text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  Reset defaults
                </button>
                <span className="font-mono text-[11px] text-[var(--ink-muted)]">Saved on device</span>
              </div>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
