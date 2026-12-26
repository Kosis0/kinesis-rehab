import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  AccessibilityProvider,
  THEME_LABELS,
  useAccessibility,
} from './accessibility/AccessibilityContext';
import { HemineglectAnchor } from './accessibility/HemineglectAnchor';
import { AuthProvider, useAuth } from './auth/AuthContext';
import type { ProfileDto } from './bindings';
import type { StudioModeId } from './camera/studioModes';
import { loadClinicalStore, saveClinicalStore } from './clinical/clinicalLogic';
import { getVaultBootstrapState, hydrateStoreFromVault } from './clinical/vaultBridge';
import type { DemoPersona } from './demo/poseSynth';
import type { ClinicalSubTab } from './studio/ClinicalRxView';
import { TodayHomeView } from './studio/TodayHomeView';
import { VaultLockDialog } from './studio/VaultLockDialog';
import { triggerHaptic } from './utils/haptics';

const AuthIntroFlow = lazy(() =>
  import('./auth/AuthIntroFlow').then((m) => ({ default: m.AuthIntroFlow })),
);
const WelcomeFlow = lazy(() =>
  import('./studio/WelcomeFlow').then((m) => ({ default: m.WelcomeFlow })),
);
const AccessibilityDrawer = lazy(() =>
  import('./accessibility/AccessibilityDrawer').then((m) => ({ default: m.AccessibilityDrawer })),
);
const LiveCameraStudio = lazy(() =>
  import('./camera/LiveCameraStudio').then((m) => ({ default: m.LiveCameraStudio })),
);
const ClinicalRxView = lazy(() =>
  import('./studio/ClinicalRxView').then((m) => ({ default: m.ClinicalRxView })),
);
const VirtualPatientStudio = lazy(() =>
  import('./studio/VirtualPatientStudio').then((m) => ({ default: m.VirtualPatientStudio })),
);

type WorkspaceId = 'today' | 'live' | 'clinical' | 'virtual';

interface LaunchIntent {
  protocolId: string;
  mode: StudioModeId;
  persona?: DemoPersona;
  routineId?: string;
  launch: 'camera' | 'virtual' | 'paced_timer' | 'preview';
  nonce: number;
}

const ALL_NAV: ReadonlyArray<{ id: WorkspaceId; label: string; shortLabel: string; hint: string; kbd: string; group: 'workspace' | 'sandbox' }> = [
  { id: 'today', label: 'Today', shortLabel: 'Today', hint: 'Daily plan', kbd: '1', group: 'workspace' },
  { id: 'live', label: 'Exercise', shortLabel: 'Exercise', hint: 'Live camera', kbd: '2', group: 'workspace' },
  { id: 'clinical', label: 'Progress', shortLabel: 'Progress', hint: 'Trends & care', kbd: '3', group: 'workspace' },
  { id: 'virtual', label: 'Practice', shortLabel: 'Practice', hint: 'Guided demos', kbd: '4', group: 'sandbox' },
];

function NavIcon({ id }: { id: WorkspaceId }) {
  switch (id) {
    case 'today':
      return (
        <svg viewBox="0 0 20 20" className="h-[18px] w-[18px] shrink-0" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="3.6" stroke="currentColor" strokeWidth="1.65" />
          <path
            d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'live':
      return (
        <svg viewBox="0 0 20 20" className="h-[18px] w-[18px] shrink-0" fill="none" aria-hidden="true">
          <rect x="2.25" y="4.75" width="11" height="10.5" rx="2.5" stroke="currentColor" strokeWidth="1.65" />
          <path
            d="M13.5 8.6 17.5 6.1v7.8l-4-2.5"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'clinical':
      return (
        <svg viewBox="0 0 20 20" className="h-[18px] w-[18px] shrink-0" fill="none" aria-hidden="true">
          <path
            d="M3 13.5l4.2-4.2 3.2 2.8L17 5.5"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M13.2 5.5H17v3.8"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'virtual':
      return (
        <svg viewBox="0 0 20 20" className="h-[18px] w-[18px] shrink-0" fill="none" aria-hidden="true">
          <circle cx="10" cy="5.5" r="2.2" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M5 16.5c0-2.8 2.2-4.8 5-4.8s5 2 5 4.8"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

function ThemeDot({ theme }: { theme: string }) {
  const color =
    theme === 'dark'
      ? '#2dd4bf'
      : theme === 'photophobia'
        ? '#d9933b'
        : theme === 'high_contrast'
          ? '#ffe600'
          : '#065a52';
  return (
    <span
      aria-hidden="true"
      className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-[var(--border-hairline)]"
      style={{ backgroundColor: color }}
    />
  );
}

function BrandMark() {
  return (
    <div
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--accent)] text-white lg:h-9 lg:w-9 lg:rounded-[11px]"
      style={{ boxShadow: 'var(--btn-primary-shadow)' }}
    >
      <svg viewBox="0 0 24 24" className="h-[17px] w-[17px] lg:h-[19px] lg:w-[19px]" fill="none" aria-hidden="true">
        <path d="M6.5 18.5V5.5" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
        <path d="M6.5 12.2L16.2 6.2" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
        <path d="M6.5 12.2L17.4 17.6" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
        <circle cx="6.5" cy="12.2" r="2.3" fill="#ffffff" />
      </svg>
    </div>
  );
}

function KinesisShell() {
  const { settings, drawerOpen, setDrawerOpen } = useAccessibility();
  const auth = useAuth();
  const [workspace, setWorkspace] = useState<WorkspaceId>('today');
  const [clinicalSubTab, setClinicalSubTab] = useState<ClinicalSubTab>('progress');
  const [launchIntent, setLaunchIntent] = useState<LaunchIntent | null>(null);
  const [storeRevision, setStoreRevision] = useState(0);
  const [rerunSetupOpen, setRerunSetupOpen] = useState(false);
  const [splashState, setSplashState] = useState<'visible' | 'leaving' | 'gone'>(() => {
    try {
      if (
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        return 'gone';
      }
      if (settings.calmMotion) return 'gone';
      return 'visible';
    } catch {
      return 'gone';
    }
  });
  const [vaultProfiles, setVaultProfiles] = useState<ProfileDto[]>([]);
  const [vaultLocked, setVaultLocked] = useState(false);

  useEffect(() => {
    if (splashState === 'gone') return;
    const leaveTimer =
      splashState === 'visible'
        ? window.setTimeout(() => setSplashState('leaving'), 380)
        : null;
    const doneTimer =
      splashState === 'leaving'
        ? window.setTimeout(() => setSplashState('gone'), 280)
        : null;
    return () => {
      if (leaveTimer !== null) window.clearTimeout(leaveTimer);
      if (doneTimer !== null) window.clearTimeout(doneTimer);
    };
  }, [splashState]);

  useEffect(() => {
    if (auth.status !== 'signed_in') return;
    let active = true;
    void getVaultBootstrapState().then(async (boot) => {
      if (!active || boot.runtime !== 'tauri') return;
      setVaultProfiles(boot.profiles);
      setVaultLocked(boot.locked);
      if (!boot.locked && boot.profiles.length > 0) {
        const cur = loadClinicalStore();
        const selected =
          boot.profiles.find((p) => p.id === cur.vaultProfileId) ?? boot.profiles[0]!;
        const hydrated = await hydrateStoreFromVault(selected.id, {
          ...cur,
          vaultProfileId: selected.id,
          profileDisplayName: cur.profileDisplayName || selected.display_name,
        });
        if (!active) return;
        saveClinicalStore(hydrated);
        setStoreRevision((n) => n + 1);
      }
    });
    return () => {
      active = false;
    };
  }, [auth.status]);

  useEffect(() => {
    const titles: Record<WorkspaceId, string> = {
      today: 'Today | KINESIS',
      live: 'Exercise | KINESIS',
      clinical: 'Progress | KINESIS',
      virtual: 'Practice | KINESIS',
    };
    document.title = titles[workspace];
  }, [workspace]);

  const navigateWorkspace = useCallback((next: WorkspaceId, pushHistory = true) => {
    setWorkspace((prev) => {
      if (prev === next) return prev;
      if (pushHistory && typeof window !== 'undefined') {
        try {
          window.history.pushState({ kinesisWorkspace: next }, '');
        } catch {
          // Ignore restricted history contexts.
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.history.replaceState({ kinesisWorkspace: 'today' }, '');
    } catch {
      // Ignore.
    }
    const onPopState = (e: PopStateEvent) => {
      const target = (e.state as { kinesisWorkspace?: WorkspaceId } | null)?.kinesisWorkspace;
      if (
        target === 'today' ||
        target === 'live' ||
        target === 'clinical' ||
        target === 'virtual'
      ) {
        setWorkspace(target);
      } else {
        setWorkspace('today');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleLaunchSession = useCallback(
    (opts: {
      protocolId: string;
      mode: StudioModeId;
      persona?: DemoPersona;
      routineId?: string;
      launch: 'camera' | 'virtual' | 'paced_timer' | 'preview';
    }) => {
      triggerHaptic('tap', { disabled: settings.calmMotion });
      setLaunchIntent({ ...opts, nonce: Date.now() });
      navigateWorkspace('live');
    },
    [navigateWorkspace, settings.calmMotion],
  );

  const handleOpenClinical = useCallback(
    (subTab: ClinicalSubTab = 'progress') => {
      triggerHaptic('tap', { disabled: settings.calmMotion });
      setClinicalSubTab(subTab);
      navigateWorkspace('clinical');
    },
    [navigateWorkspace, settings.calmMotion],
  );

  const anchorPad =
    settings.hemineglect === 'left'
      ? 'pl-6'
      : settings.hemineglect === 'right'
        ? 'pr-6'
        : '';

  const mobileBarInset =
    settings.hemineglect === 'left'
      ? 'left-6 right-0'
      : settings.hemineglect === 'right'
        ? 'left-0 right-6'
        : 'inset-x-0';

  const splashOverlay =
    splashState !== 'gone' ? (
      <div
        data-leaving={splashState === 'leaving' ? 'true' : undefined}
        aria-hidden="true"
        className="splash-overlay fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[var(--surface-canvas)] text-[var(--ink-primary)]"
      >
        <div className="flex h-16 w-16 items-center justify-center rounded-[20px] bg-[var(--accent)] text-white shadow-sm">
          <svg viewBox="0 0 24 24" className="h-9 w-9" fill="none">
            <path d="M6.5 18.5V5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            <path d="M6.5 12.2L16.2 6.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            <path d="M6.5 12.2L17.4 17.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="6.5" cy="12.2" r="2.3" fill="#ffffff" />
          </svg>
        </div>
        <div className="mt-4 text-sm font-extrabold tracking-[0.22em] text-[var(--ink-primary)]">
          KINESIS
        </div>
      </div>
    ) : null;

  if (auth.status === 'loading') {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
        {splashOverlay}
        <div className="flex h-16 w-16 items-center justify-center rounded-[20px] bg-[var(--accent)] text-white shadow-sm">
          <svg viewBox="0 0 24 24" className="h-9 w-9" fill="none" aria-hidden="true">
            <path d="M6.5 18.5V5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            <path d="M6.5 12.2L16.2 6.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            <path d="M6.5 12.2L17.4 17.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="6.5" cy="12.2" r="2.3" fill="#ffffff" />
          </svg>
        </div>
        <div className="mt-4 text-sm font-extrabold tracking-[0.22em] text-[var(--ink-primary)]">
          KINESIS
        </div>
      </div>
    );
  }

  if (auth.status === 'signed_out') {
    return (
      <>
        {splashOverlay}
        <Suspense
          fallback={
            <div role="status" className="flex min-h-[100dvh] items-center justify-center bg-[var(--surface-canvas)] text-sm text-[var(--ink-secondary)]">
              Loading sign-in…
            </div>
          }
        >
          <AuthIntroFlow />
        </Suspense>
      </>
    );
  }

  if (auth.needsOnboarding || rerunSetupOpen) {
    return (
      <>
        {splashOverlay}
        <Suspense
          fallback={
            <div role="status" className="flex min-h-[100dvh] items-center justify-center bg-[var(--surface-canvas)] text-sm text-[var(--ink-secondary)]">
              Loading setup…
            </div>
          }
        >
          <WelcomeFlow
            initialDisplayName={auth.user?.displayName ?? ''}
            onComplete={async (nextStore) => {
              if (auth.needsOnboarding) {
                await auth.completeOnboarding(nextStore);
              } else {
                saveClinicalStore(nextStore);
                setRerunSetupOpen(false);
              }
              setStoreRevision((n) => n + 1);
            }}
          />
        </Suspense>
      </>
    );
  }

  return (
    <div className={`flex min-h-screen flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)] lg:flex-row ${anchorPad}`}>
      {splashOverlay}
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <HemineglectAnchor />
      {drawerOpen && (
        <Suspense fallback={null}>
          <AccessibilityDrawer />
        </Suspense>
      )}
      <VaultLockDialog
        open={vaultLocked && vaultProfiles.length > 0}
        profiles={vaultProfiles}
        onUnlocked={(profile) => {
          void (async () => {
            const cur = loadClinicalStore();
            const hydrated = await hydrateStoreFromVault(profile.id, {
              ...cur,
              vaultProfileId: profile.id,
              profileDisplayName: cur.profileDisplayName || profile.display_name,
            });
            saveClinicalStore(hydrated);
            setVaultLocked(false);
            setStoreRevision((n) => n + 1);
          })();
        }}
      />

      {/* Single Responsive Navigation Shell:
          - Mobile (<1024px): Docked Swiss Bottom Tab Bar with crisp active pill & thumb-first targets
          - Desktop (>=1024px): Machined 236px Left Sidebar Rail with left accent rail */}
      <aside className={`mobile-tab-bar fixed bottom-0 z-40 px-2 pb-[max(env(safe-area-inset-bottom,0px),8px)] pt-1.5 lg:sticky lg:inset-auto lg:top-0 lg:flex lg:h-screen lg:w-[236px] lg:shrink-0 lg:flex-col lg:justify-between lg:border-r lg:border-t-0 lg:border-[var(--border-hairline)] lg:px-4 lg:py-6 lg:shadow-none ${mobileBarInset}`}>
        <div className="lg:flex lg:flex-col lg:gap-7">
          {/* Desktop Brand Identity */}
          <button
            type="button"
            onClick={() => navigateWorkspace('today')}
            className="hidden items-center gap-3 rounded-xl px-1.5 py-1 text-left transition hover:opacity-90 lg:flex"
          >
            <BrandMark />
            <div>
              <div className="text-[15.5px] leading-none font-extrabold tracking-[-0.03em] text-[var(--ink-primary)]">
                KINESIS
              </div>
              <div className="mt-1 text-[11px] font-medium text-[var(--ink-muted)]">
                Movement Studio
              </div>
            </div>
          </button>

          {/* Single semantic navigation landmark across mobile & desktop */}
          <nav
            aria-label="Main navigation"
            className="grid grid-cols-4 gap-1 lg:flex lg:flex-col lg:gap-1"
          >
            <div
              aria-hidden="true"
              className="hidden px-3 pb-1 font-mono text-[10px] font-bold tracking-[0.12em] text-[var(--ink-muted)] uppercase lg:block"
            >
              Workspace
            </div>
            {ALL_NAV.map((item) => {
              const active = workspace === item.id;
              const isLab = item.group === 'sandbox';
              return (
                <div key={item.id} className={isLab ? 'lg:mt-4' : undefined}>
                  {isLab && (
                    <div
                      aria-hidden="true"
                      className="hidden border-t border-[var(--border-hairline)] px-3 pb-1.5 pt-4 font-mono text-[10px] font-bold tracking-[0.12em] text-[var(--ink-muted)] uppercase lg:block"
                    >
                      Sandbox
                    </div>
                  )}
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    aria-label={item.label}
                    onClick={() => {
                      triggerHaptic('tap', { disabled: settings.calmMotion });
                      navigateWorkspace(item.id);
                    }}
                    className={`btn-tactile flex min-h-14 w-full flex-col items-center justify-center gap-1 rounded-[14px] border px-1 py-1.5 text-center transition lg:min-h-10 lg:flex-row lg:justify-between lg:rounded-[10px] lg:px-3 lg:py-2 lg:text-left ${
                      active
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] font-bold text-[var(--accent-ink)] swiss-nav-active lg:border-[var(--border-hairline)]'
                        : 'border-transparent font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-well)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="flex flex-col items-center gap-1 lg:flex-row lg:gap-2.5">
                      <NavIcon id={item.id} />
                      <span className="text-[10.5px] leading-none lg:hidden">{item.shortLabel}</span>
                      <span className="hidden truncate text-[13.5px] lg:inline">{item.label}</span>
                    </span>
                    <span
                      aria-hidden="true"
                      className="hidden rounded bg-[var(--surface-well)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink-muted)] lg:inline-block"
                    >
                      {item.kbd}
                    </span>
                  </button>
                </div>
              );
            })}
          </nav>
        </div>

        {/* Quiet Utility Footer (Desktop) */}
        <div className="hidden flex-col gap-2.5 border-t border-[var(--border-hairline)] pt-4 lg:flex">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="btn-tactile flex min-h-11 w-full items-center gap-2.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2.5 text-left text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent)] text-[11px] font-extrabold text-white">
              {(auth.user?.displayName?.trim()[0] ?? 'K').toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-bold text-[var(--ink-primary)]">
                {auth.user?.displayName || 'Account'}
              </span>
              <span className="block truncate text-[10.5px] font-medium text-[var(--ink-muted)]">
                {auth.syncStatus === 'syncing'
                  ? 'Syncing…'
                  : auth.syncStatus === 'offline'
                    ? 'Offline · queued'
                    : auth.syncStatus === 'synced'
                      ? 'Synced'
                      : 'Account'}
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="btn-tactile flex min-h-10 w-full items-center justify-between gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
          >
            <span className="flex items-center gap-2 truncate">
              <ThemeDot theme={settings.theme} />
              <span className="truncate">{THEME_LABELS[settings.theme]}</span>
            </span>
            {settings.hemineglect !== 'off' ? (
              <span className="rounded bg-[var(--amber-soft)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--amber-ink)] uppercase">
                {settings.hemineglect[0]}
              </span>
            ) : (
              <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" fill="none" aria-hidden="true">
                <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>

          <div
            className="flex items-center gap-2 px-1.5 text-[11px] font-semibold text-[var(--ink-muted)]"
            title="Camera video and pose tracking stay on your device. Structured progress syncs to KINESIS Cloud."
          >
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent-bright)]" />
            <span>Camera On-Device · Cloud Sync</span>
          </div>
        </div>
      </aside>

      {/* Main Content Canvas */}
      <div className="flex min-w-0 flex-1 flex-col">
        <main
          id="main-content"
          tabIndex={-1}
          key={workspace}
          className={`view-enter mx-auto w-full flex-1 px-4 pb-24 pt-[max(env(safe-area-inset-top,0px),14px)] sm:px-7 sm:pb-24 lg:py-6 ${
            workspace === 'live' ? 'max-w-[1440px]' : 'max-w-[1120px]'
          }`}
        >
          {workspace === 'today' && (
            <div className="mb-3 flex items-center justify-between gap-3 lg:hidden">
              <div className="flex items-center gap-2.5">
                <BrandMark />
                <div className="text-[16px] leading-none font-extrabold tracking-[-0.03em] text-[var(--ink-primary)]">
                  KINESIS
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label="Open display and comfort settings"
                className="btn-tactile flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] border border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
              >
                <svg viewBox="0 0 20 20" className="h-[19px] w-[19px]" fill="none" aria-hidden="true">
                  <path
                    d="M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"
                    stroke="currentColor"
                    strokeWidth="1.65"
                  />
                  <path
                    d="M16.2 10a6.2 6.2 0 0 0-.1-1l1.5-1.2-1.4-2.4-1.8.6a6 6 0 0 0-1.7-1L12.3 3H9.7l-.4 2a6 6 0 0 0-1.7 1l-1.8-.6-1.4 2.4L5.9 9a6.2 6.2 0 0 0 0 2l-1.5 1.2 1.4 2.4 1.8-.6a6 6 0 0 0 1.7 1l.4 2h2.6l.4-2a6 6 0 0 0 1.7-1l1.8.6 1.4-2.4-1.5-1.2a6.2 6.2 0 0 0 .1-1Z"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
          )}

          {workspace === 'today' ? (
            <TodayHomeView
              onLaunchSession={handleLaunchSession}
              onOpenClinical={handleOpenClinical}
              onOpenOnboarding={() => setRerunSetupOpen(true)}
              storeRevision={storeRevision + auth.storeRevision}
            />
          ) : (
            <Suspense
              fallback={
                <div
                  role="status"
                  className="surface-card flex min-h-60 items-center justify-center rounded-[24px] p-8 text-sm font-medium text-[var(--ink-secondary)]"
                >
                  Loading view…
                </div>
              }
            >
              {workspace === 'live' ? (
                <LiveCameraStudio
                  theme={settings.theme}
                  initialProtocolId={launchIntent?.protocolId}
                  initialMode={launchIntent?.mode}
                  initialPersona={launchIntent?.persona}
                  initialRoutineId={launchIntent?.routineId}
                  autoLaunch={launchIntent?.launch ?? null}
                  onAutoLaunchHandled={() => setLaunchIntent(null)}
                  onOpenGlobalSettings={() => setDrawerOpen(true)}
                />
              ) : workspace === 'clinical' ? (
                <ClinicalRxView
                  initialSubTab={clinicalSubTab}
                  onOpenOnboarding={() => setRerunSetupOpen(true)}
                  onOpenVaultLock={() => setVaultLocked(true)}
                  onOpenSettings={() => setDrawerOpen(true)}
                />
              ) : (
                <VirtualPatientStudio
                  onLaunchPersona={({ persona, mode, protocolId }) =>
                    handleLaunchSession({ persona, mode, protocolId, launch: 'virtual' })
                  }
                  onOpenSettings={() => setDrawerOpen(true)}
                />
              )}
            </Suspense>
          )}
        </main>

        <footer className="hidden px-6 pb-5 pt-2 text-center text-[11px] text-[var(--ink-muted)] lg:block">
          Non-diagnostic home movement companion. Camera video stays on-device; structured progress syncs to KINESIS Cloud.
        </footer>
      </div>
    </div>
  );
}

export function App() {
  return (
    <AccessibilityProvider>
      <AuthProvider>
        <KinesisShell />
      </AuthProvider>
    </AccessibilityProvider>
  );
}
