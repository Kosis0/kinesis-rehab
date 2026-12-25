import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  AccessibilityProvider,
  THEME_LABELS,
  useAccessibility,
} from './accessibility/AccessibilityContext';
import { AccessibilityDrawer } from './accessibility/AccessibilityDrawer';
import { HemineglectAnchor } from './accessibility/HemineglectAnchor';
import type { ProfileDto } from './bindings';
import type { StudioModeId } from './camera/studioModes';
import { loadClinicalStore, saveClinicalStore } from './clinical/clinicalLogic';
import { getVaultBootstrapState, hydrateStoreFromVault } from './clinical/vaultBridge';
import type { DemoPersona } from './demo/poseSynth';
import { loadKinesisWasm, type KinesisWasmModule } from './demo/wasm';
import type { ClinicalSubTab } from './studio/ClinicalRxView';
import { OnboardingDialog } from './studio/OnboardingDialog';
import { TodayHomeView } from './studio/TodayHomeView';
import { VaultLockDialog } from './studio/VaultLockDialog';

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
  launch: 'camera' | 'virtual' | 'paced_timer';
  nonce: number;
}

const ALL_NAV: ReadonlyArray<{ id: WorkspaceId; label: string; shortLabel: string; hint: string }> = [
  { id: 'today', label: 'Today', shortLabel: 'Today', hint: 'Daily plan' },
  { id: 'live', label: 'Exercise', shortLabel: 'Exercise', hint: 'Live camera' },
  { id: 'clinical', label: 'Progress', shortLabel: 'Progress', hint: 'Trends & Rx' },
  { id: 'virtual', label: 'Practice Lab', shortLabel: 'Lab', hint: 'Virtual guide' },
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
    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-[var(--accent)] text-white shadow-sm">
      <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="none" aria-hidden="true">
        <path d="M6.5 18.5V5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M6.5 12.2L16.2 6.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M6.5 12.2L17.4 17.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <circle cx="6.5" cy="12.2" r="2.3" fill="#ffffff" />
      </svg>
    </div>
  );
}

function KinesisShell() {
  const { settings, setDrawerOpen } = useAccessibility();
  const [workspace, setWorkspace] = useState<WorkspaceId>('today');
  const [clinicalSubTab, setClinicalSubTab] = useState<ClinicalSubTab>('progress');
  const [launchIntent, setLaunchIntent] = useState<LaunchIntent | null>(null);
  const [wasm, setWasm] = useState<KinesisWasmModule | null>(null);
  const [wasmError, setWasmError] = useState<string | null>(null);
  const [storeRevision, setStoreRevision] = useState(0);
  const [onboardingOpen, setOnboardingOpen] = useState(() => {
    try {
      return !loadClinicalStore().onboardingCompleted;
    } catch {
      return false;
    }
  });
  const [vaultProfiles, setVaultProfiles] = useState<ProfileDto[]>([]);
  const [vaultLocked, setVaultLocked] = useState(false);

  useEffect(() => {
    let active = true;
    void getVaultBootstrapState().then(async (boot) => {
      if (!active || boot.runtime !== 'tauri') return;
      setVaultProfiles(boot.profiles);
      setVaultLocked(boot.locked);
      if (!boot.locked && boot.profiles.length > 0) {
        const cur = loadClinicalStore();
        const selected =
          boot.profiles.find((p) => p.id === cur.activeProfileId) ?? boot.profiles[0]!;
        const hydrated = await hydrateStoreFromVault(selected.id, {
          ...cur,
          activeProfileId: selected.id,
          profileDisplayName: selected.display_name,
        });
        if (!active) return;
        saveClinicalStore(hydrated);
        setStoreRevision((n) => n + 1);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    loadKinesisWasm()
      .then((mod) => {
        if (active) setWasm(mod);
      })
      .catch((err: unknown) => {
        if (active) setWasmError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const titles: Record<WorkspaceId, string> = {
      today: 'Today | KINESIS',
      live: 'Exercise Studio | KINESIS',
      clinical: 'Progress & Care | KINESIS',
      virtual: 'Practice Lab | KINESIS',
    };
    document.title = titles[workspace];
  }, [workspace]);

  const handleLaunchSession = useCallback(
    (opts: {
      protocolId: string;
      mode: StudioModeId;
      persona?: DemoPersona;
      routineId?: string;
      launch: 'camera' | 'virtual' | 'paced_timer';
    }) => {
      setLaunchIntent({ ...opts, nonce: Date.now() });
      setWorkspace('live');
    },
    [],
  );

  const handleOpenClinical = useCallback((subTab: ClinicalSubTab = 'progress') => {
    setClinicalSubTab(subTab);
    setWorkspace('clinical');
  }, []);

  const anchorPad =
    settings.hemineglect === 'left'
      ? 'pl-6'
      : settings.hemineglect === 'right'
        ? 'pr-6'
        : '';

  return (
    <div className={`flex min-h-screen flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)] lg:flex-row ${anchorPad}`}>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <HemineglectAnchor />
      <AccessibilityDrawer />
      <OnboardingDialog
        open={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        onComplete={() => {
          setOnboardingOpen(false);
          setStoreRevision((n) => n + 1);
        }}
      />
      <VaultLockDialog
        open={vaultLocked && vaultProfiles.length > 0}
        profiles={vaultProfiles}
        onUnlocked={(profile) => {
          void (async () => {
            const cur = loadClinicalStore();
            const hydrated = await hydrateStoreFromVault(profile.id, {
              ...cur,
              activeProfileId: profile.id,
              profileDisplayName: profile.display_name,
            });
            saveClinicalStore(hydrated);
            setVaultLocked(false);
            setStoreRevision((n) => n + 1);
          })();
        }}
      />

      {/* Mobile Compact Sticky Top Header (Logo unmistakably clear + Comfort pill) */}
      <header className="mobile-top-header sticky top-0 z-30 flex items-center justify-between gap-3 px-4 pb-2.5 pt-[max(env(safe-area-inset-top,0px),10px)] lg:hidden">
        <button
          type="button"
          onClick={() => setWorkspace('today')}
          className="btn-tactile flex min-h-11 items-center gap-2.5 rounded-xl px-1 text-left"
        >
          <BrandMark />
          <div>
            <div className="text-[16px] leading-none font-extrabold tracking-[-0.03em] text-[var(--ink-primary)]">
              KINESIS
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
              Movement Studio
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label="Open display and comfort settings"
          className="btn-tactile inline-flex min-h-11 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-3.5 text-xs font-bold text-[var(--ink-primary)]"
        >
          <ThemeDot theme={settings.theme} />
          <span>Display</span>
        </button>
      </header>

      {/* Single Responsive Navigation Shell:
          - Mobile (<1024px): Fixed native Bottom Tab Bar with 4 big thumb-friendly tabs
          - Desktop (>=1024px): Calm, airy Left Sidebar Rail */}
      <aside className="mobile-tab-bar fixed inset-x-0 bottom-0 z-40 px-2 pb-[max(env(safe-area-inset-bottom,0px),8px)] pt-1.5 lg:sticky lg:inset-auto lg:top-0 lg:flex lg:h-screen lg:w-[232px] lg:shrink-0 lg:flex-col lg:justify-between lg:border-r lg:border-t-0 lg:border-[var(--border-hairline)] lg:px-4 lg:py-6 lg:shadow-none">
        <div className="lg:flex lg:flex-col lg:gap-7">
          {/* Desktop Brand Identity */}
          <button
            type="button"
            onClick={() => setWorkspace('today')}
            className="hidden items-center gap-3 rounded-xl px-1.5 py-1 text-left transition hover:opacity-90 lg:flex"
          >
            <BrandMark />
            <div>
              <div className="text-[16px] leading-none font-extrabold tracking-[-0.03em] text-[var(--ink-primary)]">
                KINESIS
              </div>
              <div className="mt-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                Movement Studio
              </div>
            </div>
          </button>

          {/* Single semantic navigation landmark across mobile & desktop */}
          <nav
            aria-label="Main navigation"
            className="grid grid-cols-4 gap-1 lg:flex lg:flex-col lg:gap-1.5"
          >
            {ALL_NAV.map((item) => {
              const active = workspace === item.id;
              const isLab = item.id === 'virtual';
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  aria-label={item.label}
                  onClick={() => setWorkspace(item.id)}
                  className={`btn-tactile flex min-h-14 flex-col items-center justify-center gap-1 rounded-2xl px-1 py-1.5 text-center transition lg:min-h-11 lg:w-full lg:flex-row lg:justify-start lg:gap-3 lg:rounded-xl lg:px-3 lg:py-2 lg:text-left ${
                    isLab
                      ? 'lg:mt-4 lg:border-t lg:border-[var(--border-hairline)] lg:pt-4 lg:rounded-t-none'
                      : ''
                  } ${
                    active
                      ? 'bg-[var(--accent-soft)] font-bold text-[var(--accent-ink)] lg:rounded-xl lg:border-t-transparent lg:pt-2'
                      : 'font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-well)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <NavIcon id={item.id} />
                  <span className="text-[11px] leading-none lg:hidden">{item.shortLabel}</span>
                  <span className="hidden truncate text-[13.5px] lg:inline">{item.label}</span>
                  {active && (
                    <span
                      aria-hidden="true"
                      className="ml-auto hidden h-1.5 w-1.5 rounded-full bg-[var(--accent-bright)] lg:block"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Quiet Utility Footer (Desktop) */}
        <div className="hidden flex-col gap-2.5 border-t border-[var(--border-hairline)] pt-4 lg:flex">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="btn-tactile flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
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
            className="flex items-center gap-2 px-1.5 text-[11px] font-medium text-[var(--ink-muted)]"
            title="All camera frames, audio, and progress stay strictly on your device with zero network egress."
          >
            <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-[var(--accent-ink)]" fill="none" aria-hidden="true">
              <path
                d="M8 1.8l5 2v4c0 3.2-2.1 5.6-5 6.4-2.9-.8-5-3.2-5-6.4v-4l5-2Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
              <path d="M5.8 8l1.5 1.5 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>Private · On-Device</span>
          </div>
        </div>
      </aside>

      {/* Main Content Canvas */}
      <div className="flex min-w-0 flex-1 flex-col">
        <main
          id="main-content"
          key={workspace}
          className={`view-enter mx-auto w-full flex-1 px-4 pb-24 pt-4 sm:px-7 sm:py-6 lg:pb-6 ${
            workspace === 'live' ? 'max-w-[1440px]' : 'max-w-[1120px]'
          }`}
        >
          {workspace === 'today' ? (
            <TodayHomeView
              onLaunchSession={handleLaunchSession}
              onOpenClinical={handleOpenClinical}
              onOpenOnboarding={() => setOnboardingOpen(true)}
              storeRevision={storeRevision}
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
                  wasm={wasm}
                  theme={settings.theme}
                  initialProtocolId={launchIntent?.protocolId}
                  initialMode={launchIntent?.mode}
                  initialPersona={launchIntent?.persona}
                  initialRoutineId={launchIntent?.routineId}
                  autoLaunch={launchIntent?.launch ?? null}
                  onAutoLaunchHandled={() => setLaunchIntent(null)}
                />
              ) : workspace === 'clinical' ? (
                <ClinicalRxView
                  initialSubTab={clinicalSubTab}
                  onOpenOnboarding={() => setOnboardingOpen(true)}
                  onOpenVaultLock={() => setVaultLocked(true)}
                />
              ) : (
                <VirtualPatientStudio
                  wasm={wasm}
                  wasmError={wasmError}
                  onLaunchPersona={({ persona, mode, protocolId }) =>
                    handleLaunchSession({ persona, mode, protocolId, launch: 'virtual' })
                  }
                />
              )}
            </Suspense>
          )}
        </main>

        <footer className="hidden px-6 pb-5 pt-2 text-center text-[11px] text-[var(--ink-muted)] lg:block">
          Non-diagnostic home movement companion. Everything stays privately on your device.
        </footer>
      </div>
    </div>
  );
}

export function App() {
  return (
    <AccessibilityProvider>
      <KinesisShell />
    </AccessibilityProvider>
  );
}
