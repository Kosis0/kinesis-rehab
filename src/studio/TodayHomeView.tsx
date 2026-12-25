import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { inferModeForProtocol, type StudioModeId } from '../camera/studioModes';
import {
  computeAdherenceMetrics,
  computeKindStreak,
  daysUntilDate,
  evaluateDailyCheckIn,
  loadClinicalStore,
  recordDailyCheckIn,
  saveClinicalStore,
  type CareMode,
  type ClinicalStoreState,
  type RhythmDayKind,
  type VisitNoteKind,
} from '../clinical/clinicalLogic';
import { getExerciseGuide } from '../demo/exerciseGuides';
import { ALL_PROTOCOLS, findProtocol } from '../demo/protocols';
import { WORKOUT_ROUTINES } from '../demo/workoutRoutines';

export interface TodayHomeViewProps {
  onLaunchSession: (opts: {
    protocolId: string;
    mode: StudioModeId;
    routineId?: string;
    launch: 'camera' | 'virtual' | 'paced_timer';
  }) => void;
  onOpenClinical: (subTab?: 'progress' | 'proms' | 'protocols' | 'reports') => void;
  onOpenOnboarding?: () => void;
  storeRevision?: number;
}

const FOCUS_ZONES: ReadonlyArray<{
  mode: StudioModeId;
  protocolId: string;
  label: string;
}> = [
  { mode: 'full_body', protocolId: 'ortho_shoulder_abduction', label: 'Shoulders' },
  { mode: 'posture', protocolId: 'posture_cervical_reset', label: 'Neck & Posture' },
  { mode: 'fine_motor', protocolId: 'hand_thumb_opposition', label: 'Hands & Fingers' },
  { mode: 'balance', protocolId: 'balance_sit_to_stand', label: 'Knees & Hips' },
  { mode: 'complete', protocolId: 'neuro_bilateral_arm_raise', label: 'Full Body' },
];

const COMFORT_BANDS: ReadonlyArray<{
  id: 'good' | 'mild' | 'high';
  pain: number;
  label: string;
  hint: string;
  cls: string;
}> = [
  {
    id: 'good',
    pain: 1,
    label: 'Comfortable',
    hint: '0–2 · Ready to move',
    cls: 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]',
  },
  {
    id: 'mild',
    pain: 4,
    label: 'A Bit Sore',
    hint: '3–5 · Go gently',
    cls: 'border-[var(--amber)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
  },
  {
    id: 'high',
    pain: 7,
    label: 'Too Sore',
    hint: '6–10 · Rest day',
    cls: 'border-[var(--rose)] bg-[var(--rose-soft)] text-[var(--rose-ink)]',
  },
];

function FocusIcon({ mode }: { mode: StudioModeId }) {
  switch (mode) {
    case 'full_body':
      return (
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0" fill="none" aria-hidden="true">
          <circle cx="12" cy="5.5" r="2.2" stroke="currentColor" strokeWidth="1.7" />
          <path d="M5.5 11.5L12 9.5l6.5-2.5M12 9.5v6m0 0-3.2 5m3.2-5 3.2 5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'posture':
      return (
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0" fill="none" aria-hidden="true">
          <path d="M12 4v16" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.5 2.5" strokeLinecap="round" />
          <circle cx="12" cy="6.2" r="2" stroke="currentColor" strokeWidth="1.7" />
          <path d="M6.5 12h11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'fine_motor':
      return (
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0" fill="none" aria-hidden="true">
          <path d="M8 12.5V6.5m3 5.5V4.8m3 7.2V5.6m3 6.8V8M8 12.5l-2.3 2a1.6 1.6 0 0 0 0 2.3l2.6 2.5c.8.8 1.9 1.2 3 1.2h2c2.4 0 4.2-1.8 4.2-4.2v-3.9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'balance':
      return (
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0" fill="none" aria-hidden="true">
          <path d="M7.5 5l1.2 6.5L7 19.5M16.5 5l1.2 6.5L17 19.5M7.5 5.5h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="8.7" cy="11.5" r="1.4" fill="currentColor" />
          <circle cx="15.3" cy="11.5" r="1.4" fill="currentColor" />
        </svg>
      );
    case 'complete':
      return (
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 3" />
          <path d="M12 8.2v4.3m0 0-3.5 2m3.5-2 3.5 2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
  }
}

/** Compact radial dial shown on tablet/desktop (md+). */
function TargetRomDial({ targetDeg, latestDeg }: { targetDeg: number; latestDeg: number }) {
  const clampedTarget = Math.max(0, Math.min(180, targetDeg));
  const clampedLatest = Math.max(0, Math.min(180, latestDeg));
  const cx = 120;
  const cy = 114;
  const r = 80;
  const polar = (deg: number, radius: number) => {
    const rad = Math.PI - (deg * Math.PI) / 180;
    return { x: cx + Math.cos(rad) * radius, y: cy - Math.sin(rad) * radius };
  };
  const arcPath = (toDeg: number) => {
    const start = polar(0, r);
    const end = polar(toDeg, r);
    return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} A ${r} ${r} 0 0 1 ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
  };
  const targetPt = polar(clampedTarget, r);

  return (
    <div className="hidden flex-col items-center justify-center rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-canvas)]/75 p-4 md:flex">
      <svg
        viewBox="0 0 240 146"
        className="w-full max-w-[230px]"
        role="img"
        aria-label={`Today's target range is ${Math.round(clampedTarget)} degrees, latest session was ${Math.round(clampedLatest)} degrees`}
      >
        <path
          d={arcPath(180)}
          fill="none"
          stroke="var(--surface-well)"
          strokeWidth="12"
          strokeLinecap="round"
        />
        <path
          d={arcPath(clampedTarget)}
          fill="none"
          stroke="var(--accent-bright)"
          strokeWidth="12"
          strokeLinecap="round"
        />
        <circle cx={targetPt.x} cy={targetPt.y} r="11" fill="var(--accent)" fillOpacity="0.18" />
        <circle cx={targetPt.x} cy={targetPt.y} r="5.5" fill="var(--surface-card)" stroke="var(--accent-bright)" strokeWidth="3" />
        <text
          x={cx}
          y={cy - 18}
          textAnchor="middle"
          className="tabular-nums font-mono"
          style={{ fill: 'var(--ink-primary)', fontSize: '40px', fontWeight: 700, letterSpacing: '-0.04em' }}
        >
          {Math.round(clampedTarget)}°
        </text>
        <text
          x={cx}
          y={cy + 4}
          textAnchor="middle"
          style={{ fill: 'var(--ink-muted)', fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em' }}
        >
          TARGET GOAL
        </text>
      </svg>
      <div className="text-xs font-medium text-[var(--ink-secondary)]">
        Last session: {Math.round(clampedLatest)}°
      </div>
    </div>
  );
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function rhythmAppearance(kind: RhythmDayKind): { cls: string; dot: string; label: string } {
  switch (kind) {
    case 'completed':
      return {
        cls: 'bg-[var(--accent-soft)] text-[var(--accent-ink)] border-[var(--accent-border)]',
        dot: 'bg-[var(--accent-bright)]',
        label: 'Done',
      };
    case 'deload':
      return {
        cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
        dot: 'bg-[var(--amber)]',
        label: 'Easy',
      };
    case 'rest':
      return {
        cls: 'bg-[var(--surface-sand)] text-[var(--ink-secondary)] border-[var(--border-hairline)]',
        dot: 'bg-[var(--border-strong)]',
        label: 'Rest',
      };
    default:
      return {
        cls: 'bg-[var(--surface-card)] text-[var(--ink-primary)] border-dashed border-[var(--border-strong)]',
        dot: 'bg-transparent ring-2 ring-[var(--accent-bright)]',
        label: 'Now',
      };
  }
}

const PAIN_SCALE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

const NOTE_KIND_META: Record<VisitNoteKind, { label: string; cls: string }> = {
  symptom: {
    label: 'Symptom',
    cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
  },
  question: {
    label: 'Question',
    cls: 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]',
  },
  win: {
    label: 'Win',
    cls: 'border-[var(--accent-border)] bg-[var(--surface-well)] text-[var(--accent-ink)]',
  },
};

function formatCountdown(days: number | null): string | null {
  if (days === null) return null;
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1) return `In ${days} days`;
  return 'Past visit — update date';
}

export function TodayHomeView({
  onLaunchSession,
  onOpenClinical,
  onOpenOnboarding,
  storeRevision = 0,
}: TodayHomeViewProps) {
  const [store, setStore] = useState<ClinicalStoreState>(() => loadClinicalStore());
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);

  useEffect(() => {
    setStore(loadClinicalStore());
  }, [storeRevision]);

  const updateStore = (updater: (prev: ClinicalStoreState) => ClinicalStoreState) => {
    setStore((prev) => {
      const next = updater(prev);
      saveClinicalStore(next);
      return next;
    });
  };

  const todayCheckIn = useMemo(
    () => store.dailyCheckIns.find((c) => c.dateIso === todayIso) ?? null,
    [store.dailyCheckIns, todayIso],
  );

  // Clean bottom-sheet dialog for the 15-second camera-free check-in
  const checkInDialogRef = useRef<HTMLDialogElement | null>(null);
  const checkInTitleId = useId();
  const checkInNoteId = useId();
  const [checkInOpen, setCheckInOpen] = useState(false);
  const [pain, setPain] = useState(() => todayCheckIn?.pain010 ?? 2);
  const [stiffnessOrFlare, setStiffnessOrFlare] = useState(
    () => todayCheckIn?.stiffnessOrFlare ?? false,
  );
  const [redFlagWarning, setRedFlagWarning] = useState(
    () => todayCheckIn?.redFlagWarning ?? false,
  );
  const [checkInNote, setCheckInNote] = useState(() => todayCheckIn?.note ?? '');

  useEffect(() => {
    const dialog = checkInDialogRef.current;
    if (!dialog) return;
    if (checkInOpen && !dialog.open) dialog.showModal();
    else if (!checkInOpen && dialog.open) dialog.close();
  }, [checkInOpen]);

  // Between-visits note form state
  const [visitExpanded, setVisitExpanded] = useState(false);
  const [noteKind, setNoteKind] = useState<VisitNoteKind>('question');
  const [noteText, setNoteText] = useState('');
  const visitDateId = useId();
  const clinicianId = useId();
  const visitNoteId = useId();

  const prescribed = useMemo(
    () => findProtocol(store.currentDose.protocolId),
    [store.currentDose.protocolId],
  );
  const prescribedGuide = useMemo(() => getExerciseGuide(prescribed.id), [prescribed.id]);
  const prescribedMode = useMemo(() => inferModeForProtocol(prescribed), [prescribed]);
  const streak = useMemo(() => computeKindStreak(store.rhythm), [store.rhythm]);
  const adherence = useMemo(
    () => computeAdherenceMetrics(store.sessions, store.dailyCheckIns, todayIso),
    [store.sessions, store.dailyCheckIns, todayIso],
  );
  const latestSession = store.sessions[store.sessions.length - 1] ?? null;

  const liveEval = useMemo(
    () => evaluateDailyCheckIn(pain, stiffnessOrFlare, redFlagWarning),
    [pain, stiffnessOrFlare, redFlagWarning],
  );

  const daysUntilVisit = useMemo(
    () => daysUntilDate(store.appointment.nextVisitDateIso, todayIso),
    [store.appointment.nextVisitDateIso, todayIso],
  );
  const countdownLabel = formatCountdown(daysUntilVisit);

  const handleSetCareMode = (mode: CareMode) => {
    updateStore((prev) => ({ ...prev, careMode: mode }));
  };

  const openCheckInSheet = () => {
    setPain(todayCheckIn?.pain010 ?? 2);
    setStiffnessOrFlare(todayCheckIn?.stiffnessOrFlare ?? false);
    setRedFlagWarning(todayCheckIn?.redFlagWarning ?? false);
    setCheckInNote(todayCheckIn?.note ?? '');
    setCheckInOpen(true);
  };

  const handleSaveCheckIn = (opts: { tookRestDay: boolean; startCamera?: boolean }) => {
    updateStore((prev) =>
      recordDailyCheckIn(prev, {
        pain010: pain,
        stiffnessOrFlare,
        redFlagWarning,
        tookRestDay: opts.tookRestDay,
        note: checkInNote,
        dateIso: todayIso,
      }),
    );
    setCheckInOpen(false);
    if (opts.startCamera) {
      onLaunchSession({
        protocolId: prescribed.id,
        mode: prescribedMode,
        launch: 'camera',
      });
    }
  };

  const handleAddVisitNote = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = noteText.trim();
    if (!trimmed) return;
    updateStore((prev) => ({
      ...prev,
      appointment: {
        ...prev.appointment,
        notes: [
          {
            id: `vnote-${Date.now()}`,
            dateIso: todayIso,
            kind: noteKind,
            text: trimmed.slice(0, 240),
          },
          ...prev.appointment.notes,
        ],
      },
    }));
    setNoteText('');
  };

  const handleRemoveVisitNote = (id: string) => {
    updateStore((prev) => ({
      ...prev,
      appointment: {
        ...prev.appointment,
        notes: prev.appointment.notes.filter((n) => n.id !== id),
      },
    }));
  };

  const readiness = todayCheckIn
    ? todayCheckIn.recommendation === 'seek_care'
      ? {
          icon: '■',
          text: 'Check with clinician',
          cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]',
        }
      : todayCheckIn.recommendation === 'rest_day'
        ? {
            icon: '●',
            text: todayCheckIn.tookRestDay ? 'Rest day logged' : 'Rest recommended',
            cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
          }
        : todayCheckIn.recommendation === 'gentle_pace'
          ? {
              icon: '▲',
              text: 'Gentle pace today',
              cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
            }
          : {
              icon: '●',
              text: 'Ready to move',
              cls: 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]',
            }
    : {
        icon: '●',
        text: 'Ready to move',
        cls: 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]',
      };

  const isBetweenVisits = store.careMode === 'between_visits';

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Compact Greeting + Mode Toggle (fits cleanly above the fold) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h1 className="text-[1.6rem] leading-tight font-extrabold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-3xl">
            {getGreeting()}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${readiness.cls}`}
            >
              <span aria-hidden="true" className="text-[9px]">{readiness.icon}</span>
              {readiness.text}
            </span>
            {store.usingSampleData && onOpenOnboarding && (
              <button
                type="button"
                onClick={onOpenOnboarding}
                className="text-xs font-bold text-[var(--accent-ink)] underline underline-offset-2"
              >
                Viewing sample progress · Personalize
              </button>
            )}
          </div>
        </div>

        <div
          role="group"
          aria-label="How you're using KINESIS"
          className="inline-flex rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] p-1"
        >
          <button
            type="button"
            aria-pressed={!isBetweenVisits}
            onClick={() => handleSetCareMode('self_guided')}
            className={`btn-tactile min-h-10 rounded-full px-3.5 text-xs font-bold ${
              !isBetweenVisits
                ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            Self-Guided
          </button>
          <button
            type="button"
            aria-pressed={isBetweenVisits}
            onClick={() => handleSetCareMode('between_visits')}
            className={`btn-tactile min-h-10 rounded-full px-3.5 text-xs font-bold ${
              isBetweenVisits
                ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            Between Visits
          </button>
        </div>
      </div>

      {/* Morning 24-hour Silbernagel Flare Adjustment Notice */}
      {store.lastDailyDoseAdjustment && store.lastDailyDoseAdjustment.dateIso === todayIso && (
        <div
          role="status"
          className="rounded-2xl border border-[var(--amber-border)] bg-[var(--amber-soft)] px-4 py-2.5 text-xs font-medium text-[var(--amber-ink)]"
        >
          <strong>Today&apos;s plan gently adjusted:</strong>{' '}
          {store.lastDailyDoseAdjustment.rationale}
        </div>
      )}

      {/* ONE UNMISTAKABLE HERO CARD (primary CTA visible immediately above the fold on mobile!) */}
      <section className="hero-stage-card rounded-[26px] p-5 sm:p-7">
        <div className="grid grid-cols-1 items-center gap-6 md:grid-cols-[minmax(0,1fr)_250px]">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--accent-ink)]">
                Today&apos;s Plan
              </span>
              <span className="tabular-nums font-mono text-xs font-semibold text-[var(--ink-secondary)]">
                {store.currentDose.sets} × {store.currentDose.repsPerSet} · ~4 min
              </span>
              <span className="tabular-nums rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2.5 py-0.5 font-mono text-[11px] font-bold text-[var(--ink-primary)] md:hidden">
                Goal {Math.round(store.currentDose.targetRomDeg)}°
              </span>
            </div>

            <h2 className="mt-2.5 text-[1.65rem] leading-[1.1] font-extrabold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-[2.2rem]">
              {prescribedGuide.plainTitle}
            </h2>
            <p className="mt-2 max-w-lg text-sm leading-relaxed text-[var(--ink-secondary)]">
              {prescribedGuide.tagline}
            </p>

            {/* Oversized senior-friendly action buttons */}
            <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
              <button
                type="button"
                onClick={() =>
                  onLaunchSession({
                    protocolId: prescribed.id,
                    mode: prescribedMode,
                    launch: 'camera',
                  })
                }
                className="btn-tactile inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-full bg-[var(--accent)] px-8 text-base font-bold text-white shadow-sm hover:bg-[var(--accent-hover)] sm:w-auto"
              >
                <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" aria-hidden="true">
                  <path d="M6.5 4.8l9 5.2-9 5.2V4.8Z" fill="currentColor" />
                </svg>
                Start Session
              </button>

              <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    onLaunchSession({
                      protocolId: prescribed.id,
                      mode: prescribedMode,
                      launch: 'paced_timer',
                    })
                  }
                  className="btn-tactile inline-flex min-h-12 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)] sm:min-h-14 sm:text-sm"
                >
                  No-Camera Timer
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onLaunchSession({
                      protocolId: prescribed.id,
                      mode: prescribedMode,
                      launch: 'virtual',
                    })
                  }
                  className="btn-tactile inline-flex min-h-12 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-5 text-xs font-bold text-[var(--ink-primary)] hover:border-[var(--border-strong)] sm:min-h-14 sm:text-sm"
                >
                  Practice Guide
                </button>
              </div>
            </div>
          </div>

          <TargetRomDial
            targetDeg={store.currentDose.targetRomDeg}
            latestDeg={latestSession?.meanRomDeg ?? store.currentDose.targetRomDeg}
          />
        </div>
      </section>

      {/* Compact 1-tap Daily Check-In Bar (opens dedicated bottom sheet — zero home-page clutter!) */}
      <button
        type="button"
        onClick={openCheckInSheet}
        className="surface-card card-interactive btn-tactile flex min-h-16 w-full items-center justify-between gap-3 rounded-[22px] px-5 py-3.5 text-left"
      >
        <div className="min-w-0">
          <div className="text-sm font-bold text-[var(--ink-primary)]">
            {todayCheckIn
              ? `Daily check-in saved · Comfort ${todayCheckIn.pain010}/10`
              : 'How does your body feel today?'}
          </div>
          <div className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            {todayCheckIn
              ? todayCheckIn.tookRestDay
                ? 'Protected rest day logged — tap to update'
                : 'Tap to update discomfort or log a rest day'
              : 'Quick 15-second check-in · No camera needed'}
          </div>
        </div>
        <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-3.5 py-2 text-xs font-bold text-[var(--accent-ink)]">
          {todayCheckIn ? 'Update' : 'Check in'}
        </span>
      </button>

      {/* Between Appointments (only shown in Between Visits mode, clean & expandable) */}
      {isBetweenVisits && (
        <section className="surface-card rounded-[22px] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">Between Appointments</h2>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                {countdownLabel
                  ? `Next visit: ${countdownLabel}`
                  : 'Save questions or flare notes for your clinician'}
                {store.appointment.notes.length > 0
                  ? ` · ${store.appointment.notes.length} note${store.appointment.notes.length === 1 ? '' : 's'}`
                  : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setVisitExpanded((v) => !v)}
                className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-bold text-[var(--ink-primary)]"
              >
                {visitExpanded ? 'Hide Notes' : 'Add Note'}
              </button>
              <button
                type="button"
                onClick={() => onOpenClinical('reports')}
                className="btn-tactile min-h-10 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 text-xs font-bold text-[var(--accent-ink)]"
              >
                Visit Summary →
              </button>
            </div>
          </div>

          {visitExpanded && (
            <div className="mt-4 space-y-3 border-t border-[var(--border-hairline)] pt-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[190px_minmax(0,1fr)]">
                <div>
                  <label htmlFor={visitDateId} className="mb-1 block text-[11px] font-semibold text-[var(--ink-secondary)]">
                    Next appointment
                  </label>
                  <input
                    id={visitDateId}
                    type="date"
                    value={store.appointment.nextVisitDateIso ?? ''}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        appointment: { ...prev.appointment, nextVisitDateIso: e.target.value || null },
                      }))
                    }
                    className="min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs text-[var(--ink-primary)]"
                  />
                </div>
                <div>
                  <label htmlFor={clinicianId} className="mb-1 block text-[11px] font-semibold text-[var(--ink-secondary)]">
                    Physio or clinic (optional)
                  </label>
                  <input
                    id={clinicianId}
                    type="text"
                    value={store.appointment.clinicianName}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        appointment: { ...prev.appointment, clinicianName: e.target.value },
                      }))
                    }
                    placeholder="e.g., Northside Physio"
                    className="min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                  />
                </div>
              </div>

              <form onSubmit={handleAddVisitNote} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="inline-flex shrink-0 gap-1 rounded-xl bg-[var(--surface-well)] p-1" role="group" aria-label="Note category">
                  {(['symptom', 'question', 'win'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={noteKind === k}
                      onClick={() => setNoteKind(k)}
                      className={`btn-tactile min-h-9 rounded-lg px-2.5 text-xs font-bold ${
                        noteKind === k
                          ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      {NOTE_KIND_META[k].label}
                    </button>
                  ))}
                </div>
                <label htmlFor={visitNoteId} className="sr-only">
                  Add a visit note
                </label>
                <input
                  id={visitNoteId}
                  type="text"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="e.g., Felt stiff on stairs Tuesday"
                  className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
                <button
                  type="submit"
                  disabled={!noteText.trim()}
                  className="btn-tactile min-h-11 shrink-0 rounded-full bg-[var(--accent)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-45"
                >
                  Add
                </button>
              </form>

              {store.appointment.notes.length > 0 && (
                <ul className="space-y-2">
                  {store.appointment.notes.map((n) => (
                    <li
                      key={n.id}
                      className="flex items-start justify-between gap-3 rounded-2xl bg-[var(--surface-well)] px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${NOTE_KIND_META[n.kind].cls}`}>
                          {NOTE_KIND_META[n.kind].label}
                        </span>
                        <span className="ml-2 font-mono text-[10.5px] text-[var(--ink-muted)]">{n.dateIso}</span>
                        <p className="mt-1 text-[var(--ink-primary)]">{n.text}</p>
                      </div>
                      <button
                        type="button"
                        aria-label="Remove note"
                        onClick={() => handleRemoveVisitNote(n.id)}
                        className="btn-tactile min-h-9 min-w-9 shrink-0 rounded-lg text-sm font-bold text-[var(--ink-secondary)] hover:bg-[var(--surface-card)]"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {/* Horizontal Swipeable Quick Body-Area Strip (zero vertical wall!) */}
      <section aria-label="Quick pick by body area" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[var(--ink-primary)]">Quick pick</h2>
          <button
            type="button"
            onClick={() => onOpenClinical('protocols')}
            className="text-xs font-bold text-[var(--accent-ink)] hover:underline"
          >
            All {ALL_PROTOCOLS.length} exercises →
          </button>
        </div>

        <div className="no-scrollbar flex snap-x gap-2 overflow-x-auto pb-1">
          {FOCUS_ZONES.map((zone) => (
            <button
              key={zone.protocolId}
              type="button"
              onClick={() =>
                onLaunchSession({
                  protocolId: zone.protocolId,
                  mode: zone.mode,
                  launch: 'virtual',
                })
              }
              className="surface-card btn-tactile inline-flex min-h-12 shrink-0 snap-start items-center gap-2 rounded-full px-4 text-xs font-bold text-[var(--ink-primary)] hover:border-[var(--accent)]"
            >
              <span className="text-[var(--accent-ink)]">
                <FocusIcon mode={zone.mode} />
              </span>
              {zone.label}
            </button>
          ))}
        </div>
      </section>

      {/* Compact Weekly Rhythm + 14-Day Habit Milestone */}
      <section className="surface-card rounded-[22px] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              Weekly rhythm · {streak.streakDays} days
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              {adherence.habitGoalMet
                ? '14-day habit milestone reached'
                : 'First 2 weeks habit milestone'}
              {' · '}
              <span className="tabular-nums font-mono font-bold text-[var(--accent-ink)]">
                {Math.min(adherence.sessionsLast14, adherence.habitGoalTarget)} / {adherence.habitGoalTarget} sessions
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => onOpenClinical('progress')}
            className="text-xs font-bold text-[var(--accent-ink)] hover:underline"
          >
            Full progress →
          </button>
        </div>

        <div className="mt-3.5 grid grid-cols-7 gap-1.5 sm:gap-2">
          {store.rhythm.map((day) => {
            const look = rhythmAppearance(day.kind);
            return (
              <div
                key={day.dateIso}
                title={`${day.label}: ${day.note}`}
                className={`flex flex-col items-center justify-center rounded-2xl border px-1 py-2.5 text-center ${look.cls}`}
              >
                <span className="text-[11px] font-bold">{day.label}</span>
                <span aria-hidden="true" className={`my-1.5 h-2.5 w-2.5 rounded-full ${look.dot}`} />
                <span className="text-[10px] font-bold">{look.label}</span>
              </div>
            );
          })}
        </div>

        <div className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
          <div
            className="h-full rounded-full bg-[var(--accent-bright)] transition-[width] duration-300"
            style={{
              width: `${Math.min(100, Math.round((adherence.sessionsLast14 / adherence.habitGoalTarget) * 100))}%`,
            }}
          />
        </div>
      </section>

      {/* Swipeable Guided Routines Carousel on mobile, 2x2 grid on desktop */}
      <section aria-labelledby="guided-routines-heading" className="space-y-2.5">
        <h2 id="guided-routines-heading" className="text-sm font-bold text-[var(--ink-primary)]">
          Guided routines
        </h2>

        <div className="no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1 md:grid md:grid-cols-2 md:overflow-visible">
          {WORKOUT_ROUTINES.map((routine) => {
            const firstItem = routine.items[0];
            const firstProto = firstItem ? findProtocol(firstItem.protocolId) : prescribed;
            const firstMode = inferModeForProtocol(firstProto);

            return (
              <article
                key={routine.id}
                className="surface-card flex w-[82vw] max-w-[320px] shrink-0 snap-start flex-col justify-between gap-3.5 rounded-[22px] p-4.5 md:w-auto md:max-w-none"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--accent-ink)]">
                      {routine.badge}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-[var(--ink-secondary)]">
                      {routine.items.length} moves · ~{routine.estimatedMinutes} min
                    </span>
                  </div>
                  <h3 className="mt-2 text-base font-bold tracking-[-0.02em] text-[var(--ink-primary)]">
                    {routine.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {routine.subtitle}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onLaunchSession({
                        protocolId: firstProto.id,
                        mode: firstMode,
                        routineId: routine.id,
                        launch: 'camera',
                      })
                    }
                    className="btn-tactile inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
                  >
                    Start
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onLaunchSession({
                        protocolId: firstProto.id,
                        mode: firstMode,
                        routineId: routine.id,
                        launch: 'paced_timer',
                      })
                    }
                    className="btn-tactile inline-flex min-h-11 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
                  >
                    Timer
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Native <dialog> 15-Second Daily Check-In Bottom Sheet */}
      <dialog
        ref={checkInDialogRef}
        aria-labelledby={checkInTitleId}
        onCancel={(e) => {
          e.preventDefault();
          setCheckInOpen(false);
        }}
        onClick={(e) => {
          if (e.target === checkInDialogRef.current) setCheckInOpen(false);
        }}
        onClose={() => setCheckInOpen(false)}
        className="kinesis-sheet studio-card w-full max-w-full rounded-t-[28px] border-x-0 border-b-0 bg-[var(--surface-card)] p-0 text-[var(--ink-primary)] sm:inset-auto sm:m-auto sm:max-w-[520px] sm:rounded-[28px] sm:border"
      >
        <div className="flex max-h-[86dvh] flex-col">
          <div className="shrink-0 border-b border-[var(--border-hairline)] px-5 pb-3 pt-2.5 sm:pt-5">
            <div aria-hidden="true" className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-[var(--border-strong)] sm:hidden" />
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 id={checkInTitleId} className="text-lg font-bold tracking-[-0.025em]">
                  How does your body feel?
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  15-second check-in · No camera needed
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCheckInOpen(false)}
                className="btn-tactile min-h-10 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-bold"
              >
                Close
              </button>
            </div>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 pb-[max(env(safe-area-inset-bottom,0px),18px)]">
            {/* Big Senior-Friendly 3-Choice Comfort Cards */}
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Quick comfort level">
              {COMFORT_BANDS.map((band) => {
                const active =
                  (band.id === 'good' && pain <= 2) ||
                  (band.id === 'mild' && pain >= 3 && pain <= 5) ||
                  (band.id === 'high' && pain >= 6);
                return (
                  <button
                    key={band.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPain(band.pain)}
                    className={`btn-tactile flex min-h-16 flex-col items-center justify-center rounded-2xl border p-2.5 text-center ${
                      active
                        ? band.cls
                        : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="text-xs font-extrabold">{band.label}</span>
                    <span className="mt-0.5 text-[10.5px] font-medium">{band.hint}</span>
                  </button>
                );
              })}
            </div>

            {/* Optional Exact 0–10 Picker */}
            <details className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3">
              <summary className="cursor-pointer text-xs font-bold text-[var(--ink-primary)]">
                Exact score: {pain} / 10
              </summary>
              <div className="mt-3 grid grid-cols-6 gap-1.5 sm:grid-cols-11">
                {PAIN_SCALE.map((n) => {
                  const active = pain === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPain(n)}
                      className={`btn-tactile tabular-nums flex min-h-11 items-center justify-center rounded-xl border font-mono text-sm font-bold ${
                        active
                          ? n >= 6
                            ? 'border-[var(--rose)] bg-[var(--rose)] text-white'
                            : n >= 3
                              ? 'border-[var(--amber)] bg-[var(--amber)] text-white'
                              : 'border-[var(--accent)] bg-[var(--accent)] text-white'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)]'
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            </details>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex min-h-12 cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={stiffnessOrFlare}
                  onChange={(e) => setStiffnessOrFlare(e.target.checked)}
                  className="h-5 w-5 accent-[var(--amber)]"
                />
                <span>Extra stiffness or flare-up today</span>
              </label>
              <label className="flex min-h-12 cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={redFlagWarning}
                  onChange={(e) => setRedFlagWarning(e.target.checked)}
                  className="h-5 w-5 accent-[var(--rose)]"
                />
                <span>Sharp numbness or dizziness</span>
              </label>
            </div>

            <div>
              <label htmlFor={checkInNoteId} className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                Optional note
              </label>
              <input
                id={checkInNoteId}
                type="text"
                value={checkInNote}
                onChange={(e) => setCheckInNote(e.target.value)}
                placeholder="e.g., Slept poorly, shoulders feel tight"
                className="min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />
            </div>

            {/* Live Recommendation Banner */}
            <div
              className={`rounded-2xl border p-3.5 text-xs ${
                liveEval.recommendation === 'seek_care'
                  ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]'
                  : liveEval.recommendation === 'rest_day' || liveEval.recommendation === 'gentle_pace'
                    ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                    : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
              }`}
            >
              <div className="font-bold">{liveEval.headline}</div>
              <p className="mt-0.5 leading-relaxed">{liveEval.guidance}</p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              {liveEval.recommendation === 'rest_day' || liveEval.recommendation === 'seek_care' ? (
                <>
                  <button
                    type="button"
                    onClick={() => handleSaveCheckIn({ tookRestDay: true })}
                    className="btn-tactile min-h-12 flex-1 rounded-full bg-[var(--accent)] px-5 text-sm font-bold text-white hover:bg-[var(--accent-hover)]"
                  >
                    Log Protected Rest Day
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveCheckIn({ tookRestDay: false })}
                    className="btn-tactile min-h-12 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-xs font-bold text-[var(--ink-primary)]"
                  >
                    Save Only
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handleSaveCheckIn({ tookRestDay: false, startCamera: true })}
                    className="btn-tactile min-h-12 flex-1 rounded-full bg-[var(--accent)] px-5 text-sm font-bold text-white hover:bg-[var(--accent-hover)]"
                  >
                    Save &amp; Start Session
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveCheckIn({ tookRestDay: false })}
                    className="btn-tactile min-h-12 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-xs font-bold text-[var(--ink-primary)]"
                  >
                    Save Only
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </dialog>
    </div>
  );
}
