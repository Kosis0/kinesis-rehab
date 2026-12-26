export interface InsightMetricCardProps {
  label: string;
  value: string;
  delta?: string;
  deltaTone?: 'accent' | 'amber' | 'neutral';
  /** Normalized 0..1 bar heights for inline sparkline; final bar highlights. */
  bars?: readonly number[];
  footnote?: string;
  className?: string;
}

/**
 * Compact Swiss clinical KPI card inspired by 21st.dev `Insight Cards` (id 29167).
 * Pairs a tabular monospace headline readout with crisp SVG spark bars and AAA tokens.
 */
export function InsightMetricCard({
  label,
  value,
  delta,
  deltaTone = 'accent',
  bars,
  footnote,
  className = '',
}: InsightMetricCardProps) {
  const deltaClass =
    deltaTone === 'accent'
      ? 'text-[var(--accent-ink)]'
      : deltaTone === 'amber'
        ? 'text-[var(--amber-ink)]'
        : 'text-[var(--ink-secondary)]';

  const normalized = bars && bars.length > 0 ? bars.slice(-7) : null;

  return (
    <div
      className={`flex flex-col justify-between gap-2 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5 sm:p-4 ${className}`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-bold text-[var(--ink-muted)]">
          {label}
        </span>
        {normalized && (
          <svg
            viewBox={`0 0 ${normalized.length * 7 - 2} 22`}
            width={normalized.length * 7 - 2}
            height={22}
            aria-hidden="true"
            className="shrink-0"
          >
            {normalized.map((raw, idx) => {
              const clamped = Math.max(0.18, Math.min(1, raw));
              const h = Math.round(clamped * 20);
              const isLast = idx === normalized.length - 1;
              return (
                <rect
                  key={idx}
                  x={idx * 7}
                  y={22 - h}
                  width={4.5}
                  height={h}
                  rx={2}
                  style={{
                    fill: isLast ? 'var(--accent-bright)' : 'var(--border-strong)',
                    opacity: isLast ? 1 : 0.45,
                  }}
                />
              );
            })}
          </svg>
        )}
      </div>

      <div>
        <div className="tabular-nums font-mono text-2xl leading-none font-bold tracking-tight text-[var(--ink-primary)]">
          {value}
        </div>
        {delta && (
          <div className={`mt-1.5 text-xs font-bold leading-snug ${deltaClass}`}>
            {delta}
          </div>
        )}
        {footnote && (
          <div className="mt-1 text-xs font-medium text-[var(--ink-secondary)]">
            {footnote}
          </div>
        )}
      </div>
    </div>
  );
}
