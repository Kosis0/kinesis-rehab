import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useSheetSwipeDismiss } from '../hooks/useSheetSwipeDismiss';

export interface CustomSelectOption {
  value: string;
  label: string;
  hint?: string;
  disabled?: boolean;
}

export interface CustomSelectProps {
  id?: string;
  label?: string;
  ariaLabel?: string;
  value: string;
  options: readonly CustomSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  sheetTitle?: string;
}

function useIsCompactViewport(): boolean {
  const [compact, setCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia('(max-width: 639px)').matches ||
      window.matchMedia('(pointer: coarse)').matches
    );
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mqWidth = window.matchMedia('(max-width: 639px)');
    const mqCoarse = window.matchMedia('(pointer: coarse)');
    const update = () => setCompact(mqWidth.matches || mqCoarse.matches);
    update();
    mqWidth.addEventListener?.('change', update);
    mqCoarse.addEventListener?.('change', update);
    return () => {
      mqWidth.removeEventListener?.('change', update);
      mqCoarse.removeEventListener?.('change', update);
    };
  }, []);

  return compact;
}

export function moveActiveOptionIndex(
  options: readonly CustomSelectOption[],
  currentIndex: number,
  delta: number,
): number {
  if (options.length === 0) return 0;
  let next = currentIndex;
  for (let i = 0; i < options.length; i += 1) {
    next = (next + delta + options.length) % options.length;
    if (!options[next]?.disabled) {
      return next;
    }
  }
  return currentIndex;
}

export function findTypeaheadOptionIndex(
  options: readonly CustomSelectOption[],
  currentIndex: number,
  query: string,
): number {
  const needle = query.trim().toLowerCase();
  if (!needle || options.length === 0) return -1;
  const start = needle.length === 1 ? (currentIndex + 1) % options.length : 0;
  for (let offset = 0; offset < options.length; offset += 1) {
    const idx = (start + offset) % options.length;
    const opt = options[idx];
    if (opt && !opt.disabled && opt.label.toLowerCase().startsWith(needle)) {
      return idx;
    }
  }
  return -1;
}

/**
 * Bespoke, WCAG 2.2 AAA custom dropdown picker replacing native OS `<select>` spinners:
 * - Mobile / touch: smooth native `<dialog>` bottom sheet with large `min-h-12` rows and checkmark
 * - Desktop: viewport-aware anchored listbox popover with full keyboard navigation
 */
export function CustomSelect({
  id,
  label,
  ariaLabel,
  value,
  options,
  onChange,
  placeholder = 'Select an option',
  disabled = false,
  className = '',
  sheetTitle,
}: CustomSelectProps) {
  const autoId = useId();
  const triggerId = id ?? `${autoId}-trigger`;
  const listboxId = `${autoId}-listbox`;
  const sheetTitleId = `${autoId}-sheet-title`;

  const isCompact = useIsCompactViewport();
  const [open, setOpen] = useState(false);
  const [openAbove, setOpenAbove] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    Math.max(0, options.findIndex((o) => o.value === value)),
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const wasOpenRef = useRef(false);
  const typeaheadRef = useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | null }>({
    buffer: '',
    timer: null,
  });
  const { handleProps } = useSheetSwipeDismiss(dialogRef, () => setOpen(false), open && isCompact);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );

  useEffect(() => {
    const idx = options.findIndex((o) => o.value === value);
    if (idx >= 0) setActiveIndex(idx);
  }, [options, value]);

  useEffect(() => {
    return () => {
      if (typeaheadRef.current.timer !== null) {
        clearTimeout(typeaheadRef.current.timer);
      }
    };
  }, []);

  // Sync mobile bottom-sheet dialog open state and restore trigger focus on close
  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && isCompact && dialog && !dialog.open) {
      dialog.showModal();
    } else if ((!open || !isCompact) && dialog?.open) {
      dialog.close();
    }
    if (wasOpenRef.current && !open) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
    wasOpenRef.current = open;
  }, [open, isCompact]);

  // Desktop viewport flip + outside click + Escape handling
  useEffect(() => {
    if (!open || isCompact) return;
    const trigger = triggerRef.current;
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const estimatedHeight = Math.min(280, options.length * 46 + 16);
      setOpenAbove(spaceBelow < estimatedHeight && rect.top > spaceBelow);
    }

    const onPointerDown = (e: PointerEvent) => {
      const root = containerRef.current;
      if (root && !root.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onDocKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onDocKeyDown);
    };
  }, [open, isCompact, options.length]);

  useEffect(() => {
    if (!open) return;
    const target = optionRefs.current[activeIndex];
    if (target) {
      target.focus({ preventScroll: false });
    }
  }, [open, activeIndex]);

  const moveIndex = (delta: number) => {
    setActiveIndex((prev) => moveActiveOptionIndex(options, prev, delta));
  };

  const handleSelect = (opt: CustomSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      const idx = options.findIndex((o) => o.value === value);
      setActiveIndex(idx >= 0 ? idx : 0);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setOpen((prev) => !prev);
    }
  };

  const handleListKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveIndex(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveIndex(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setActiveIndex(first);
    } else if (e.key === 'End') {
      e.preventDefault();
      for (let i = options.length - 1; i >= 0; i -= 1) {
        if (!options[i]?.disabled) {
          setActiveIndex(i);
          break;
        }
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ta = typeaheadRef.current;
      ta.buffer += e.key;
      if (ta.timer !== null) clearTimeout(ta.timer);
      ta.timer = setTimeout(() => {
        ta.buffer = '';
        ta.timer = null;
      }, 600);
      const match = findTypeaheadOptionIndex(options, activeIndex, ta.buffer);
      if (match >= 0) {
        setActiveIndex(match);
      }
    }
  };

  const resolvedTitle = sheetTitle ?? label ?? ariaLabel ?? 'Choose an option';

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
        className="btn-tactile flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2 text-left text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--border-strong)] disabled:opacity-50"
      >
        <span className="min-w-0 flex-1 truncate">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-[var(--ink-secondary)] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
          fill="none"
        >
          <path
            d="M4 6l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {/* Desktop floating anchored listbox */}
      {open && !isCompact && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={resolvedTitle}
          onKeyDown={handleListKeyDown}
          className={`studio-card absolute left-0 right-0 z-50 max-h-68 overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-1.5 shadow-xl ${
            openAbove ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {options.map((opt, idx) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                tabIndex={idx === activeIndex ? 0 : -1}
                aria-selected={selected}
                disabled={opt.disabled}
                onClick={() => handleSelect(opt)}
                className={`btn-tactile flex min-h-10 w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs disabled:opacity-45 ${
                  selected
                    ? 'bg-[var(--accent-soft)] font-bold text-[var(--accent-ink)]'
                    : 'font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-well)]'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{opt.label}</span>
                  {opt.hint && (
                    <span className="mt-0.5 block truncate text-[11px] font-normal text-[var(--ink-secondary)]">
                      {opt.hint}
                    </span>
                  )}
                </span>
                {selected && (
                  <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0" fill="none" aria-hidden="true">
                    <path
                      d="M3.5 8.5l3 3 6-6.5"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Mobile native <dialog> bottom sheet — mounted ONLY when compact & open so it never overwrites desktop optionRefs */}
      {open &&
        isCompact &&
        typeof document !== 'undefined' &&
        createPortal(
          <dialog
            ref={dialogRef}
            aria-labelledby={sheetTitleId}
            onCancel={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (e.target === dialogRef.current) setOpen(false);
            }}
            onClose={(e) => {
              e.stopPropagation();
              if (e.target !== dialogRef.current) return;
              setOpen(false);
            }}
            className="kinesis-sheet studio-card m-0 w-full max-w-full rounded-t-[28px] border-x-0 border-b-0 bg-[var(--surface-card)] p-0 text-[var(--ink-primary)]"
          >
            <div className="flex max-h-[78dvh] flex-col">
              <div
                {...handleProps}
                className="flex shrink-0 flex-col items-center border-b border-[var(--border-hairline)] px-5 pb-3 pt-2.5"
              >
                <span
                  aria-hidden="true"
                  className="mb-2.5 h-1.5 w-10 rounded-full bg-[var(--border-strong)]"
                />
                <div className="flex w-full items-center justify-between gap-3">
                  <h2 id={sheetTitleId} className="text-base font-bold tracking-[-0.02em]">
                    {resolvedTitle}
                  </h2>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpen(false);
                    }}
                    className="btn-tactile min-h-10 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-bold text-[var(--ink-primary)]"
                  >
                    Done
                  </button>
                </div>
              </div>

              <div
                role="listbox"
                aria-label={resolvedTitle}
                onKeyDown={handleListKeyDown}
                className="flex-1 space-y-1 overflow-y-auto px-4 py-3 pb-[max(env(safe-area-inset-bottom,0px),16px)]"
              >
                {options.map((opt, idx) => {
                  const selected = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        optionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      tabIndex={idx === activeIndex ? 0 : -1}
                      aria-selected={selected}
                      disabled={opt.disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelect(opt);
                      }}
                      className={`btn-tactile flex min-h-13 w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left disabled:opacity-45 ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-bold text-[var(--accent-ink)]'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-well)] font-semibold text-[var(--ink-primary)]'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm leading-tight">{opt.label}</span>
                        {opt.hint && (
                          <span className="mt-0.5 block text-xs font-normal text-[var(--ink-secondary)]">
                            {opt.hint}
                          </span>
                        )}
                      </span>
                      {selected && (
                        <span
                          aria-hidden="true"
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white"
                        >
                          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none">
                            <path
                              d="M3.5 8.5l3 3 6-6.5"
                              stroke="currentColor"
                              strokeWidth="2.1"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </dialog>,
          document.body,
        )}
    </div>
  );
}
