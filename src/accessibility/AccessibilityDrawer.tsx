import { useEffect, useId, useRef, useState } from 'react';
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

type DrawerTab = 'display' | 'comfort';

/**
 * Fluid, non-scrolling tabbed Display & Comfort sheet:
 * - Mobile: native bottom sheet anchored above thumb reach
 * - Desktop: compact centered modal dialog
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

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const calmId = useId();
  const solidId = useId();
  const [tab, setTab] = useState<DrawerTab>('display');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) {
      dialog.showModal();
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

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={() => setDrawerOpen(false)}
      className="kinesis-sheet studio-card w-full max-w-full rounded-t-[28px] border-x-0 border-b-0 bg-[var(--surface-card)] p-0 text-[var(--ink-primary)] sm:inset-auto sm:m-auto sm:max-w-[500px] sm:rounded-[28px] sm:border"
    >
      <div className="flex flex-col max-h-[82dvh]">
        {/* Sticky Header */}
        <div className="shrink-0 border-b border-[var(--border-hairline)] px-5 pb-3 pt-2.5 sm:pt-5">
          <div aria-hidden="true" className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-[var(--border-strong)] sm:hidden" />
          <div className="flex items-center justify-between gap-3">
            <h1 id={titleId} className="text-lg font-bold tracking-[-0.025em]">
              Display &amp; Comfort
            </h1>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="btn-tactile min-h-10 shrink-0 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
            >
              Done
            </button>
          </div>

          {/* 2-tab segmented control keeps everything on ONE screen */}
          <div
            role="tablist"
            aria-label="Display settings sections"
            className="mt-3 grid grid-cols-2 gap-1 rounded-2xl bg-[var(--surface-well)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'display'}
              onClick={() => setTab('display')}
              className={`btn-tactile min-h-10 rounded-xl text-xs font-bold transition ${
                tab === 'display'
                  ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Theme &amp; Text
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'comfort'}
              onClick={() => setTab('comfort')}
              className={`btn-tactile min-h-10 rounded-xl text-xs font-bold transition ${
                tab === 'comfort'
                  ? 'bg-[var(--surface-card)] text-[var(--accent-ink)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Motion &amp; Aids
            </button>
          </div>
        </div>

        {/* Tab Panel Content (fits cleanly without endless scrolling) */}
        <div className="flex-1 overflow-y-auto px-5 py-4 pb-[max(env(safe-area-inset-bottom,0px),18px)]">
          {tab === 'display' ? (
            <div className="space-y-4">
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
                <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
                  Text Size
                </div>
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
            </div>
          ) : (
            <div className="space-y-3.5">
              <div>
                <div className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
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
                        className={`btn-tactile flex min-h-13 flex-col items-center justify-center rounded-2xl border p-2.5 text-center ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="text-xs font-bold text-[var(--ink-primary)]">{opt.label}</span>
                        <span className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <label
                htmlFor={calmId}
                className="flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 py-3"
              >
                <div>
                  <div className="text-xs font-bold text-[var(--ink-primary)]">Calm Motion</div>
                  <div className="text-[11px] text-[var(--ink-secondary)]">
                    Turn off pulsing dots and slide animations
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
                className="flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 py-3"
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

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={resetDefaults}
                  className="btn-tactile min-h-10 rounded-full border border-[var(--border-hairline)] px-4 text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  Reset defaults
                </button>
                <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                  Saved on device
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
