import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { getExerciseGuide } from '../demo/exerciseGuides';
import type { LoadedProtocol } from '../demo/protocols';
import type { WorkoutRoutine } from '../demo/workoutRoutines';
import { useSheetSwipeDismiss } from '../hooks/useSheetSwipeDismiss';
import { ExerciseAnimatorThumbnail } from './ExerciseAnimator';
import { MUSCLE_FOCUS_LABELS } from './exerciseAnimationScenes';

type PickerCategory = 'all' | 'shoulders' | 'neck' | 'hands' | 'legs' | 'routines';

const CATEGORIES: ReadonlyArray<{ id: PickerCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'shoulders', label: 'Shoulders' },
  { id: 'neck', label: 'Neck' },
  { id: 'hands', label: 'Hands' },
  { id: 'legs', label: 'Knees & Hips' },
  { id: 'routines', label: 'Routines' },
];

function categoryForProtocol(protocolId: string): Exclude<PickerCategory, 'all' | 'routines'> {
  if (protocolId.startsWith('hand_')) return 'hands';
  if (protocolId.startsWith('posture_')) return 'neck';
  if (
    protocolId === 'balance_sit_to_stand' ||
    protocolId === 'ortho_seated_knee_extension' ||
    protocolId === 'ortho_hip_abduction'
  ) {
    return 'legs';
  }
  return 'shoulders';
}

export interface ExercisePickerSheetProps {
  open: boolean;
  onClose: () => void;
  allProtocols: readonly LoadedProtocol[];
  selectedProtocolId: string;
  onSelectProtocol: (protocolId: string) => void;
  routines: readonly WorkoutRoutine[];
  activeRoutineId: string | null;
  onSelectRoutine: (routineId: string) => void;
}

/**
 * Clean, plain-English visual exercise picker sheet (zero jargon, real-person
 * thumbnails, 1-tap category filters, and guided routines).
 */
export function ExercisePickerSheet({
  open,
  onClose,
  allProtocols,
  selectedProtocolId,
  onSelectProtocol,
  routines,
  activeRoutineId,
  onSelectRoutine,
}: ExercisePickerSheetProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [category, setCategory] = useState<PickerCategory>('all');
  const { handleProps } = useSheetSwipeDismiss(dialogRef, onClose, open);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const filteredProtocols = useMemo(() => {
    if (category === 'all') return allProtocols;
    if (category === 'routines') return [];
    return allProtocols.filter((p) => categoryForProtocol(p.id) === category);
  }, [allProtocols, category]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      onClose={(e) => {
        if (e.target !== dialogRef.current) return;
        onClose();
      }}
      className="kinesis-sheet studio-card w-full max-w-full rounded-t-[28px] border-x-0 border-b-0 bg-[var(--surface-card)] p-0 text-[var(--ink-primary)] sm:inset-auto sm:m-auto sm:max-w-[700px] sm:rounded-[28px] sm:border"
    >
      <div className="flex max-h-[86dvh] flex-col">
        {/* Sticky Header + Category Chips */}
        <div
          {...handleProps}
          className="shrink-0 border-b border-[var(--border-hairline)] px-5 pb-3 pt-2.5 sm:pt-5"
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-[var(--border-strong)] sm:hidden"
          />
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 id={titleId} className="text-lg font-extrabold tracking-[-0.025em]">
                Choose Exercise
              </h2>
              <p className="text-xs text-[var(--ink-secondary)]">
                Pick a single movement or a short guided routine
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="btn-tactile min-h-10 shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-bold text-[var(--ink-primary)]"
            >
              Close
            </button>
          </div>

          <div
            role="tablist"
            aria-label="Filter exercises by body area"
            className="no-scrollbar mt-3 flex gap-1.5 overflow-x-auto pb-0.5"
          >
            {CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(cat.id)}
                  className={`btn-tactile min-h-10 shrink-0 rounded-[10px] px-3.5 text-xs font-bold ${
                    active
                      ? 'btn-primary-swiss'
                      : 'border border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean Scrollable Grid */}
        <div className="flex-1 overflow-y-auto px-5 py-4 pb-[max(env(safe-area-inset-bottom,0px),20px)]">
          {category === 'routines' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {routines.map((rt) => {
                const selected = rt.id === activeRoutineId;
                return (
                  <button
                    key={rt.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      onSelectRoutine(rt.id);
                      onClose();
                    }}
                    className={`btn-tactile flex flex-col items-start justify-between gap-2 rounded-2xl border p-4 text-left ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-well)]/70 hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="w-full">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-[var(--accent-ink)] uppercase">
                          {rt.items.length} moves · ~{rt.estimatedMinutes} min
                        </span>
                        {selected && (
                          <span className="text-xs font-bold text-[var(--accent-ink)]">Active</span>
                        )}
                      </div>
                      <div className="mt-1.5 text-sm font-extrabold text-[var(--ink-primary)]">
                        {rt.title}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                        {rt.subtitle}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {filteredProtocols.map((proto) => {
                const g = getExerciseGuide(proto.id);
                const selected = !activeRoutineId && proto.id === selectedProtocolId;
                return (
                  <button
                    key={proto.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      onSelectProtocol(proto.id);
                      onClose();
                    }}
                    className={`btn-tactile flex min-h-20 items-center gap-3.5 rounded-[16px] border p-2.5 text-left ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="h-16 w-22 shrink-0 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)]">
                      {open && <ExerciseAnimatorThumbnail motionKind={g.motionKind} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-extrabold text-[var(--ink-primary)]">
                          {g.plainTitle}
                        </span>
                        {selected && (
                          <span
                            aria-hidden="true"
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white"
                          >
                            <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none">
                              <path
                                d="M3.5 8.5l3 3 6-6.5"
                                stroke="currentColor"
                                strokeWidth="2.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-xs text-[var(--ink-secondary)]">
                        {MUSCLE_FOCUS_LABELS[g.motionKind]} · ~{g.estimatedMinutes} min
                      </p>
                      <div className="mt-1 truncate text-[11px] font-medium text-[var(--ink-muted)]">
                        {g.positionHint}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
