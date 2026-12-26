import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  /** `'group'` uses `aria-pressed`; `'tablist'` uses `role="tab"` + Arrow/Home/End keyboard nav. */
  mode?: 'group' | 'tablist';
  fullWidth?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

interface ThumbRect {
  left: number;
  width: number;
}

/**
 * Sliding-thumb segmented control adapted from 21st.dev `Segmented Tabs` (id 26923).
 * Zero runtime dependencies: measures the active item via ResizeObserver and moves
 * a hardware-accelerated thumb with CSS transitions that honor calm/reduced motion.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  mode = 'tablist',
  fullWidth = false,
  size = 'md',
  className = '',
}: SegmentedControlProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [thumb, setThumb] = useState<ThumbRect | null>(null);

  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );

  const measure = useCallback(() => {
    const track = trackRef.current;
    const btn = itemRefs.current[activeIdx];
    if (!track || !btn) return;
    setThumb({
      left: btn.offsetLeft,
      width: btn.offsetWidth,
    });
  }, [activeIdx]);

  useLayoutEffect(() => {
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    for (const btn of itemRefs.current) {
      if (btn) ro.observe(btn);
    }
    return () => ro.disconnect();
  }, [measure, options.length]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (mode !== 'tablist' || options.length === 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (activeIdx + 1) % options.length;
    else if (e.key === 'ArrowLeft') nextIdx = (activeIdx - 1 + options.length) % options.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = options.length - 1;
    else return;

    e.preventDefault();
    const nextOption = options[nextIdx];
    if (!nextOption) return;
    onChange(nextOption.value);
    itemRefs.current[nextIdx]?.focus();
  };

  const heightCls = size === 'sm' ? 'min-h-9 px-2.5 text-xs' : 'min-h-10 px-3.5 text-xs';

  return (
    <div
      ref={trackRef}
      role={mode}
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={`swiss-seg-track relative items-center gap-0.5 rounded-[13px] p-[3px] ${
        fullWidth ? 'grid w-full' : 'inline-flex'
      } ${className}`}
      style={
        fullWidth
          ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }
          : undefined
      }
    >
      {thumb && (
        <span
          aria-hidden="true"
          className="swiss-seg-thumb pointer-events-none absolute top-[3px] bottom-[3px] rounded-[10px]"
          style={{
            left: 0,
            width: `${thumb.width}px`,
            transform: `translateX(${thumb.left}px)`,
          }}
        />
      )}

      {options.map((opt, idx) => {
        const selected = opt.value === value;
        const baseProps =
          mode === 'tablist'
            ? {
                role: 'tab' as const,
                'aria-selected': selected,
                tabIndex: selected ? 0 : -1,
              }
            : {
                'aria-pressed': selected,
              };

        return (
          <button
            key={opt.value}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            onClick={() => onChange(opt.value)}
            {...baseProps}
            className={`relative z-10 inline-flex items-center justify-center whitespace-nowrap rounded-[10px] font-bold transition-colors duration-150 ${heightCls} ${
              selected
                ? mode === 'tablist'
                  ? 'text-[var(--accent-ink)]'
                  : 'text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
