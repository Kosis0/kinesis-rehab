import { useMemo } from 'react';

export type RadialTickGaugeSize = 'sm' | 'md' | 'lg';
export type RadialTickGaugeVariant = 'semi' | 'ring';

export interface RadialTickGaugeProps {
  /** Current value rendered along the tick scale. */
  value: number;
  /** Maximum scale value (default 180 for ROM degrees). */
  max?: number;
  /** Optional secondary marker (e.g. previous session ROM degree). */
  markerValue?: number;
  /** Size preset. */
  size?: RadialTickGaugeSize;
  /** `'semi'` = 180° goniometer arc; `'ring'` = 300° radial instrument ring. */
  variant?: RadialTickGaugeVariant;
  /** Number of discrete graduation ticks along the arc. */
  tickCount?: number;
  /** Center primary readout text (e.g. `"135°"` or `"18s"`). */
  valueText: string;
  /** Optional micro label directly beneath `valueText`. */
  label?: string;
  /** Optional caption rendered below the gauge. */
  sublabel?: string;
  /** Accessible description for screen readers. */
  ariaLabel: string;
  /** Disable tick transitions when calm/reduced motion is active. */
  calmMotion?: boolean;
  className?: string;
}

const SEMI_DIMS: Readonly<
  Record<RadialTickGaugeSize, { w: number; h: number; vbW: number; vbH: number; cy: number; rIn: number; rMaj: number; rOut: number; valPx: number; lblPx: number }>
> = {
  sm: { w: 96, h: 62, vbW: 112, vbH: 72, cy: 56, rIn: 35, rMaj: 32, rOut: 47, valPx: 22, lblPx: 8.5 },
  md: { w: 168, h: 106, vbW: 184, vbH: 116, cy: 92, rIn: 57, rMaj: 52, rOut: 74, valPx: 32, lblPx: 9.5 },
  lg: { w: 228, h: 146, vbW: 240, vbH: 152, cy: 122, rIn: 78, rMaj: 72, rOut: 98, valPx: 40, lblPx: 10.5 },
};

const RING_DIMS: Readonly<
  Record<RadialTickGaugeSize, { w: number; h: number; vb: number; rIn: number; rMaj: number; rOut: number; valPx: number; lblPx: number }>
> = {
  sm: { w: 92, h: 92, vb: 120, rIn: 39, rMaj: 36, rOut: 50, valPx: 24, lblPx: 9 },
  md: { w: 128, h: 128, vb: 148, rIn: 48, rMaj: 44, rOut: 62, valPx: 32, lblPx: 10 },
  lg: { w: 164, h: 164, vb: 184, rIn: 60, rMaj: 55, rOut: 78, valPx: 40, lblPx: 11 },
};

/**
 * Machined Swiss radial tick-gauge indicator adapted from 21st.dev `Radial Progress`
 * (id 43625) for KINESIS ROM goniometers and rest countdown rings.
 * Uses pure CSS theme tokens so all 4 WCAG 2.2 AAA themes stay crisp and zero-network.
 */
export function RadialTickGauge({
  value,
  max = 180,
  markerValue,
  size = 'lg',
  variant = 'semi',
  tickCount,
  valueText,
  label,
  sublabel,
  ariaLabel,
  calmMotion = false,
  className = '',
}: RadialTickGaugeProps) {
  const safeMax = max > 0 ? max : 1;
  const frac = Math.max(0, Math.min(1, value / safeMax));
  const resolvedTicks =
    tickCount ?? (variant === 'ring' ? 36 : size === 'sm' ? 25 : size === 'md' ? 31 : 37);

  const geometry = useMemo(() => {
    const count = Math.max(2, Math.floor(resolvedTicks));
    const activeCount = Math.round(frac * count);
    const items: Array<{
      i: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      active: boolean;
      major: boolean;
    }> = [];

    if (variant === 'semi') {
      const d = SEMI_DIMS[size];
      const cx = d.vbW / 2;
      const cy = d.cy;
      for (let i = 0; i < count; i += 1) {
        const u = i / (count - 1);
        const deg = 180 - u * 180;
        const rad = (deg * Math.PI) / 180;
        const major = i % 6 === 0;
        const r1 = major ? d.rMaj : d.rIn;
        const r2 = d.rOut;
        items.push({
          i,
          x1: cx + Math.cos(rad) * r1,
          y1: cy - Math.sin(rad) * r1,
          x2: cx + Math.cos(rad) * r2,
          y2: cy - Math.sin(rad) * r2,
          active: i < activeCount,
          major,
        });
      }

      const pointerRad = ((180 - frac * 180) * Math.PI) / 180;
      const pointer = {
        cx: cx + Math.cos(pointerRad) * (d.rOut + 4),
        cy: cy - Math.sin(pointerRad) * (d.rOut + 4),
      };

      let marker: { cx: number; cy: number } | null = null;
      if (markerValue !== undefined && Number.isFinite(markerValue)) {
        const mf = Math.max(0, Math.min(1, markerValue / safeMax));
        const mRad = ((180 - mf * 180) * Math.PI) / 180;
        marker = {
          cx: cx + Math.cos(mRad) * (d.rMaj - 5),
          cy: cy - Math.sin(mRad) * (d.rMaj - 5),
        };
      }

      return { items, cx, cy, pointer, marker, vbW: d.vbW, vbH: d.vbH, w: d.w, h: d.h, valPx: d.valPx, lblPx: d.lblPx };
    }

    const d = RING_DIMS[size];
    const cx = d.vb / 2;
    const cy = d.vb / 2;
    const startDeg = 135;
    const sweepDeg = 270;
    for (let i = 0; i < count; i += 1) {
      const u = i / (count - 1);
      const deg = startDeg + u * sweepDeg;
      const rad = (deg * Math.PI) / 180;
      const major = i % 6 === 0;
      const r1 = major ? d.rMaj : d.rIn;
      const r2 = d.rOut;
      items.push({
        i,
        x1: cx + Math.cos(rad) * r1,
        y1: cy + Math.sin(rad) * r1,
        x2: cx + Math.cos(rad) * r2,
        y2: cy + Math.sin(rad) * r2,
        active: i < activeCount,
        major,
      });
    }

    return { items, cx, cy, pointer: null, marker: null, vbW: d.vb, vbH: d.vb, w: d.w, h: d.h, valPx: d.valPx, lblPx: d.lblPx };
  }, [frac, markerValue, resolvedTicks, safeMax, size, variant]);

  const majorWidth = size === 'sm' ? 2.4 : size === 'md' ? 2.8 : 3.2;
  const minorWidth = size === 'sm' ? 1.6 : size === 'md' ? 1.9 : 2.1;

  return (
    <div className={`inline-flex flex-col items-center justify-center ${className}`}>
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${geometry.vbW} ${geometry.vbH}`}
        width={geometry.w}
        height={geometry.h}
        className="block max-w-full shrink-0"
      >
        {geometry.items.map((t) => (
          <line
            key={t.i}
            x1={t.x1.toFixed(1)}
            y1={t.y1.toFixed(1)}
            x2={t.x2.toFixed(1)}
            y2={t.y2.toFixed(1)}
            strokeLinecap="round"
            strokeWidth={t.major ? majorWidth : minorWidth}
            style={{
              stroke: t.active ? 'var(--accent-bright)' : 'var(--border-strong)',
              opacity: t.active ? 1 : 0.42,
              transition: calmMotion ? 'none' : 'stroke 180ms ease, opacity 180ms ease',
            }}
          />
        ))}

        {geometry.marker && (
          <circle
            cx={geometry.marker.cx.toFixed(1)}
            cy={geometry.marker.cy.toFixed(1)}
            r={size === 'sm' ? 2.4 : 3.2}
            style={{
              fill: 'var(--ink-secondary)',
              opacity: 0.72,
            }}
          />
        )}

        {geometry.pointer && (
          <circle
            cx={geometry.pointer.cx.toFixed(1)}
            cy={geometry.pointer.cy.toFixed(1)}
            r={size === 'sm' ? 2.8 : 3.8}
            style={{
              fill: 'var(--surface-card)',
              stroke: 'var(--accent-bright)',
              strokeWidth: size === 'sm' ? 1.8 : 2.4,
              transition: calmMotion ? 'none' : 'cx 220ms var(--ease-out-quint), cy 220ms var(--ease-out-quint)',
            }}
          />
        )}

        <text
          x={geometry.cx}
          y={variant === 'semi' ? geometry.cy - (size === 'sm' ? 8 : size === 'md' ? 14 : 18) : geometry.cy + (label ? 2 : geometry.valPx * 0.34)}
          textAnchor="middle"
          className="tabular-nums font-mono"
          style={{
            fill: 'var(--ink-primary)',
            fontSize: `${geometry.valPx}px`,
            fontWeight: 700,
            letterSpacing: '-0.04em',
          }}
        >
          {valueText}
        </text>

        {label && (
          <text
            x={geometry.cx}
            y={variant === 'semi' ? geometry.cy + (size === 'sm' ? 7 : size === 'md' ? 6 : 8) : geometry.cy + (size === 'sm' ? 18 : 22)}
            textAnchor="middle"
            style={{
              fill: 'var(--accent-ink)',
              fontSize: `${geometry.lblPx}px`,
              fontWeight: 800,
              letterSpacing: '0.1em',
            }}
          >
            {label}
          </text>
        )}
      </svg>

      {sublabel && (
        <div className="mt-1 text-center text-xs font-semibold text-[var(--ink-secondary)]">
          {sublabel}
        </div>
      )}
    </div>
  );
}
