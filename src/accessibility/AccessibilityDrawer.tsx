import { useEffect, useId, useRef } from 'react';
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
    name: 'Alabaster Studio',
    desc: 'Daylight clinical paper, >15:1 ink',
    swatches: ['#f5f6f4', '#086962', '#0d161e'],
  },
  {
    id: 'dark',
    name: 'Obsidian Clinic',
    desc: 'Low-glare studio dark, >15:1 ink',
    swatches: ['#0b0f13', '#2dd4bf', '#eef3f7'],
  },
  {
    id: 'photophobia',
    name: 'Warm Amber Low-Glare',
    desc: 'Light-sensitivity safe · blue-light attenuated',
    swatches: ['#17120c', '#d9933b', '#ead8be'],
  },
  {
    id: 'high_contrast',
    name: 'High Contrast AAA',
    desc: 'Pure black/white · 21:1 ink & 3px focus',
    swatches: ['#000000', '#00f0d8', '#ffe600'],
  },
];

const HEMINEGLECT_OPTIONS: ReadonlyArray<{ id: HemineglectMode; label: string; desc: string }> = [
  { id: 'off', label: 'Off', desc: 'Centered layout' },
  { id: 'left', label: 'Left Anchor', desc: 'Edge cue & left-weighted controls' },
  { id: 'right', label: 'Right Anchor', desc: 'Edge cue & right-weighted controls' },
];

const TEXT_SCALES: ReadonlyArray<{ id: TextScale; label: string; desc: string }> = [
  { id: '100', label: '100%', desc: 'Desk view' },
  { id: '115', label: '115%', desc: 'Arm’s length' },
  { id: '130', label: '130%', desc: 'Low vision' },
];

/**
 * Native <dialog> accessibility & neurological preset drawer.
 * Uses `closedby="any"` with a pointer-outside fallback for older WebViews.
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
      className="kinesis-dialog studio-card m-auto w-[min(94vw,540px)] max-h-[90vh] overflow-y-auto rounded-2xl p-6 text-[var(--ink-primary)]"
    >
      <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div>
          <h1 id={titleId} className="text-lg font-semibold tracking-[-0.02em]">
            Visual &amp; Neurological Presets
          </h1>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">
            WCAG 2.2 AAA contrast, warm amber low-glare filtering, and hemineglect spatial cues.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          className="btn-tactile min-h-10 shrink-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
        >
          Done
        </button>
      </div>

      {/* One-click Clinical Preset Banner */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--accent-ink)]">
            Low-Glare Comfort Preset
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
            Warm amber palette + calm motion + 115% text scale
          </div>
        </div>
        <button
          type="button"
          onClick={applyLowGlarePreset}
          className="btn-tactile min-h-10 rounded-xl bg-[var(--accent)] px-4 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
        >
          Apply Preset
        </button>
      </div>

      {/* Theme Grid */}
      <section className="mt-5">
        <h2 className="mb-2.5 text-xs font-semibold tracking-wider text-[var(--ink-secondary)] uppercase">
          Display Theme
        </h2>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" role="group" aria-label="Display theme">
          {THEME_OPTIONS.map((opt) => {
            const active = settings.theme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => setTheme(opt.id)}
                className={`btn-tactile flex min-h-14 flex-col items-start rounded-xl border p-3 text-left ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ink-primary)]">{opt.name}</span>
                  <span className="flex items-center gap-1" aria-hidden="true">
                    {opt.swatches.map((hex) => (
                      <span
                        key={hex}
                        className="h-3.5 w-3.5 rounded-full border border-white/40"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                </div>
                <span className="mt-1 text-[11px] text-[var(--ink-muted)]">{opt.desc}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Hemineglect Spatial Anchor */}
      <section className="mt-5">
        <h2 className="mb-2.5 text-xs font-semibold tracking-wider text-[var(--ink-secondary)] uppercase">
          Hemineglect Spatial Cueing
        </h2>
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
                className={`btn-tactile flex min-h-12 flex-col items-start rounded-xl border p-2.5 text-left ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                }`}
              >
                <span className="text-xs font-semibold text-[var(--ink-primary)]">{opt.label}</span>
                <span className="mt-0.5 text-[10.5px] leading-tight text-[var(--ink-muted)]">
                  {opt.desc}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Text Scale */}
      <section className="mt-5">
        <h2 className="mb-2.5 text-xs font-semibold tracking-wider text-[var(--ink-secondary)] uppercase">
          Typography &amp; Reading Scale
        </h2>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Typography scale">
          {TEXT_SCALES.map((opt) => {
            const active = settings.textScale === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => setTextScale(opt.id)}
                className={`btn-tactile flex min-h-12 flex-col items-center justify-center rounded-xl border px-2 py-2 ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-well)] hover:border-[var(--border-strong)]'
                }`}
              >
                <span className="tabular-nums font-mono text-sm font-bold text-[var(--ink-primary)]">
                  {opt.label}
                </span>
                <span className="text-[10.5px] text-[var(--ink-muted)]">{opt.desc}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Motion & Surface Toggles */}
      <section className="mt-5 space-y-2.5 border-t border-[var(--border-hairline)] pt-4">
        <label
          htmlFor={calmId}
          className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2.5"
        >
          <div>
            <div className="text-xs font-semibold text-[var(--ink-primary)]">Calm Motion</div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              Disable decorative pulses and spring presses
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
          className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2.5"
        >
          <div>
            <div className="text-xs font-semibold text-[var(--ink-primary)]">Solid Surfaces</div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              Replace translucent glass overlays with solid high-contrast cards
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
      </section>

      <div className="mt-5 flex items-center justify-between border-t border-[var(--border-hairline)] pt-4">
        <button
          type="button"
          onClick={resetDefaults}
          className="btn-tactile min-h-10 rounded-xl px-3 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-well)] hover:text-[var(--ink-primary)]"
        >
          Reset to defaults
        </button>
        <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">
          Saved locally · Zero telemetry
        </span>
      </div>
    </dialog>
  );
}
