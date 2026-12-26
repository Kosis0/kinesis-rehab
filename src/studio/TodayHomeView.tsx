import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useAccessibility } from '../accessibility/AccessibilityContext';
import { inferModeForProtocol, type StudioModeId } from '../camera/studioModes';
import { InsightMetricCard } from '../components/ui/InsightMetricCard';
import { RadialTickGauge } from '../components/ui/RadialTickGauge';
import { SegmentedControl } from '../components/ui/SegmentedControl';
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
import { useSheetSwipeDismiss } from '../hooks/useSheetSwipeDismiss';

export interface TodayHomeViewProps {
  onLaunchSession: (opts: {
    protocolId: string;
    mode: StudioModeId;
    routineId?: string;
    launch: 'camera' | 'virtual' | 'paced_timer' | 'preview';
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

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function rhythmAppearance(kind: RhythmDayKind): { cls: string; label: string } {
  switch (kind) {
    case 'completed':
      return {
        cls: 'bg-[var(--accent-soft)] text-[var(--accent-ink)] border-[var(--accent-border)]',
        label: 'Done',
      };
    case 'deload':
      return {
        cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
        label: 'Easy',
      };
    case 'rest':
      return {
        cls: 'bg-[var(--surface-sand)] text-[var(--ink-secondary)] border-[var(--border-hairline)]',
        label: 'Rest',
      };
    default:
      return {
        cls: 'bg-[var(--surface-card)] text-[var(--ink-primary)] border-dashed border-[var(--border-strong)]',
        label: 'Today',
      };
  }
}

function RhythmBar({ kind }: { kind: RhythmDayKind }) {
  switch (kind) {
    case 'completed':
      return <span aria-hidden="true" className="my-1 block h-5 w-2 rounded-full bg-[var(--accent-bright)]" />;
    case 'deload':
      return <span aria-hidden="true" className="my-1 block h-3.5 w-2 rounded-full bg-[var(--amber)]" />;
    case 'rest':
      return <span aria-hidden="true" className="my-1 block h-1.5 w-2 rounded-full bg-[var(--border-strong)] opacity-55" />;
    default:
      return <span aria-hidden="true" className="my-1 block h-3 w-2 rounded-full border-2 border-[var(--accent-bright)]" />;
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
  const { settings: a11y } = useAccessibility();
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
  const { handleProps: checkInSwipeProps } = useSheetSwipeDismiss(
    checkInDialogRef,
    () => setCheckInOpen(false),
    checkInOpen,
  );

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

  const romSparkBars = useMemo(() => {
    const recent = store.sessions.slice(-6).map((s) => s.meanRomDeg);
    if (recent.length === 0) return [0.35, 0.42, 0.5, 0.58];
    const maxVal = Math.max(1, ...recent);
    return recent.map((v) => v / maxVal);
  }, [store.sessions]);

  const comfortSparkBars = useMemo(() => {
    const recent = store.sessions
      .slice(-6)
      .map((s) => s.postPain010 ?? 2);
    if (recent.length === 0) return [0.6, 0.5, 0.4, 0.35];
    return recent.map((p) => Math.max(0.2, (10 - p) / 10));
  }, [store.sessions]);

  const romDeltaLabel = useMemo(() => {
    if (store.sessions.length < 2) return 'Baseline ready';
    const first = store.sessions[0]!.meanRomDeg;
    const last = store.sessions[store.sessions.length - 1]!.meanRomDeg;
    const diff = Math.round(last - first);
    if (diff > 0) return `↗ +${diff}° vs week 1`;
    if (diff < 0) return `↘ ${diff}° vs week 1`;
    return 'Steady range';
  }, [store.sessions]);

  const latestComfort = latestSession?.postPain010 ?? todayCheckIn?.pain010 ?? null;
  const comfortDeltaLabel =
    latestComfort === null
      ? 'Check in anytime'
      : latestComfort <= 2
        ? 'Green zone · steady'
        : latestComfort <= 5
          ? 'Amber · gentle pace'
          : 'Rest recommended';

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

  const subtitleText = todayCheckIn
    ? todayCheckIn.recommendation === 'seek_care'
      ? 'Check in with your clinician before exercising'
      : todayCheckIn.recommendation === 'rest_day'
        ? todayCheckIn.tookRestDay
          ? 'Rest day logged — take it easy today'
          : 'A gentle rest day is recommended today'
        : todayCheckIn.recommendation === 'gentle_pace'
          ? 'Taking a gentle pace today'
          : 'Your plan is ready when you are'
    : 'Your plan is ready when you are';

  const isBetweenVisits = store.careMode === 'between_visits';

  return (
    <div className="space-y-3.5 sm:space-y-5">
      {/* Compact Mobile-First Greeting + Sliding Care Mode Toggle */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="hidden font-mono text-[10.5px] font-bold tracking-[0.1em] text-[var(--accent-ink)] uppercase sm:block">
            {isBetweenVisits ? 'Between Visits · Clinical View' : 'Daily Movement Plan'}
          </p>
          <h1 className="text-[1.55rem] leading-tight font-extrabold tracking-[-0.035em] text-[var(--ink-primary)] sm:mt-0.5 sm:text-3xl">
            {getGreeting()}
          </h1>
          <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
            {subtitleText}
          </p>
          {store.usingSampleData && onOpenOnboarding && (
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="mt-1 text-xs font-bold text-[var(--accent-ink)] underline underline-offset-2"
            >
              Viewing sample progress · Personalize
            </button>
          )}
        </div>

        <SegmentedControl<CareMode>
          mode="group"
          ariaLabel="How you're using KINESIS"
          value={store.careMode}
          onChange={handleSetCareMode}
          fullWidth
          className="sm:w-auto sm:inline-flex"
          options={[
            { value: 'self_guided', label: 'Self-Guided' },
            { value: 'between_visits', label: 'Between Visits' },
          ]}
        />
      </div>

      {/* Morning 24-hour Silbernagel Flare Adjustment Notice */}
      {store.lastDailyDoseAdjustment && store.lastDailyDoseAdjustment.dateIso === todayIso && (
        <div
          role="status"
          className="rounded-[16px] border border-[var(--amber-border)] bg-[var(--amber-soft)] px-4 py-2.5 text-xs font-medium text-[var(--amber-ink)]"
        >
          <strong>Today&apos;s plan gently adjusted:</strong>{' '}
          {store.lastDailyDoseAdjustment.rationale}
        </div>
      )}

      {/* SWISS PRECISION HERO CARD: Inline radial ROM dial on BOTH mobile (sm) & desktop (lg) */}
      <section className="studio-card overflow-hidden rounded-[22px]">
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_280px]">
          <div className="flex flex-col justify-between p-4 sm:p-6 md:p-7">
            <div className="grid grid-cols-[minmax(0,1fr)_108px] items-center gap-3 md:block">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center rounded-[7px] bg-[var(--accent-soft)] px-2 py-1 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--accent-ink)] uppercase">
                    {store.currentDose.sets}×{store.currentDose.repsPerSet} reps · ~4 min
                  </span>
                  {isBetweenVisits && (
                    <span className="hidden items-center rounded-[7px] bg-[var(--surface-well)] px-2 py-1 font-mono text-[10px] font-bold text-[var(--ink-secondary)] md:inline-flex">
                      Goal {Math.round(store.currentDose.targetRomDeg)}°
                    </span>
                  )}
                </div>

                <h2 className="mt-2 text-[1.35rem] leading-[1.12] font-extrabold tracking-[-0.03em] text-[var(--ink-primary)] sm:mt-3 sm:text-[1.95rem]">
                  {prescribedGuide.plainTitle}
                </h2>
                <p className="mt-1.5 max-w-lg text-[12.5px] leading-snug text-[var(--ink-secondary)] sm:text-sm sm:leading-relaxed">
                  {prescribedGuide.tagline}
                </p>
              </div>

              {/* Compact machined ROM dial visible right on mobile! */}
              <div className="flex flex-col items-center justify-center rounded-[15px] border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-1.5 py-2 md:hidden">
                <RadialTickGauge
                  size="sm"
                  variant="semi"
                  value={store.currentDose.targetRomDeg}
                  markerValue={latestSession?.meanRomDeg}
                  max={180}
                  valueText={`${Math.round(store.currentDose.targetRomDeg)}°`}
                  label="GOAL"
                  ariaLabel={`Today's target range is ${Math.round(store.currentDose.targetRomDeg)} degrees, last session was ${Math.round(latestSession?.meanRomDeg ?? store.currentDose.targetRomDeg)} degrees`}
                  calmMotion={a11y.calmMotion}
                />
                <span className="tabular-nums mt-0.5 font-mono text-[10px] font-semibold text-[var(--ink-muted)]">
                  Last {Math.round(latestSession?.meanRomDeg ?? store.currentDose.targetRomDeg)}°
                </span>
              </div>
            </div>

            {/* Oversized thumb-first primary action buttons */}
            <div className="mt-4 flex flex-col gap-2 sm:mt-5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5">
              <button
                type="button"
                onClick={() =>
                  onLaunchSession({
                    protocolId: prescribed.id,
                    mode: prescribedMode,
                    launch: 'camera',
                  })
                }
                className="btn-tactile btn-primary-swiss inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-[14px] px-7 text-[15.5px] font-extrabold sm:min-h-12 sm:w-auto sm:rounded-[12px] sm:text-sm"
              >
                <svg viewBox="0 0 20 20" className="h-4.5 w-4.5" fill="none" aria-hidden="true">
                  <path d="M6.5 4.8l9 5.2-9 5.2V4.8Z" fill="currentColor" />
                </svg>
                Start Session
              </button>

              <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onLaunchSession({
                      protocolId: prescribed.id,
                      mode: prescribedMode,
                      launch: 'paced_timer',
                    })
                  }
                  className="btn-tactile inline-flex min-h-11 items-center justify-center rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)] sm:min-h-12 sm:px-5 sm:text-[13px]"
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
                  className="btn-tactile inline-flex min-h-11 items-center justify-center rounded-[12px] border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-bold text-[var(--ink-primary)] hover:border-[var(--border-strong)] sm:min-h-12 sm:px-5 sm:text-[13px]"
                >
                  Practice Guide
                </button>
              </div>
            </div>
          </div>

          {/* Desktop machined radial dial pane */}
          <div className="hidden flex-col items-center justify-center border-l border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-6 py-5 md:flex">
            <RadialTickGauge
              size="lg"
              variant="semi"
              value={store.currentDose.targetRomDeg}
              markerValue={latestSession?.meanRomDeg}
              max={180}
              valueText={`${Math.round(store.currentDose.targetRomDeg)}°`}
              label="TARGET ROM GOAL"
              ariaLabel={`Today's target range is ${Math.round(store.currentDose.targetRomDeg)} degrees, last session was ${Math.round(latestSession?.meanRomDeg ?? store.currentDose.targetRomDeg)} degrees`}
              calmMotion={a11y.calmMotion}
            />
            <div className="mt-3 flex w-full items-center justify-between border-t border-[var(--border-hairline)] pt-2.5 text-xs text-[var(--ink-secondary)]">
              <span>
                Last <strong className="tabular-nums font-mono text-[var(--ink-primary)]">{Math.round(latestSession?.meanRomDeg ?? store.currentDose.targetRomDeg)}°</strong>
              </span>
              <span className="font-bold text-[var(--accent-ink)]">{romDeltaLabel}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Compact 1-tap Daily Check-In Bar */}
      <button
        type="button"
        onClick={openCheckInSheet}
        className="surface-card card-interactive btn-tactile flex min-h-15 w-full items-center justify-between gap-3 rounded-[16px] px-4 py-3 text-left sm:px-5"
      >
        <div className="min-w-0">
          <div className="text-[13.5px] font-extrabold text-[var(--ink-primary)]">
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
        <span className="shrink-0 rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-2 text-xs font-extrabold text-[var(--accent-ink)]">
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

      {/* Swiss Bento Row: Weekly Rhythm + Clinical Snapshot (21st.dev Insight Cards) */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-[1.25fr_1fr] lg:gap-4">
        <section className="surface-card rounded-[18px] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[13.5px] font-extrabold tracking-[-0.01em] text-[var(--ink-primary)]">
                Weekly rhythm · {streak.streakDays} days
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                {adherence.habitGoalMet
                  ? '14-day habit milestone reached'
                  : 'First 2 weeks habit milestone'}
                {' · '}
                <span className="tabular-nums font-semibold text-[var(--accent-ink)]">
                  {Math.min(adherence.sessionsLast14, adherence.habitGoalTarget)} of {adherence.habitGoalTarget} sessions toward your 2-week habit
                </span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenClinical('progress')}
              className="text-xs font-bold text-[var(--accent-ink)] hover:underline"
            >
              Progress →
            </button>
          </div>

          <div className="mt-3.5 grid grid-cols-7 gap-1.5 sm:gap-2">
            {store.rhythm.map((day) => {
              const look = rhythmAppearance(day.kind);
              return (
                <div
                  key={day.dateIso}
                  title={`${day.label}: ${day.note}`}
                  className={`flex flex-col items-center justify-center rounded-[12px] border px-1 py-2 text-center ${look.cls}`}
                >
                  <span className="font-mono text-[10px] font-bold uppercase">{day.label}</span>
                  <RhythmBar kind={day.kind} />
                  <span className="text-[10px] font-semibold">{look.label}</span>
                </div>
              );
            })}
          </div>

          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
            <div
              className="h-full rounded-full bg-[var(--accent-bright)] transition-[width] duration-300"
              style={{
                width: `${Math.min(100, Math.round((adherence.sessionsLast14 / adherence.habitGoalTarget) * 100))}%`,
              }}
            />
          </div>
        </section>

        <section className="surface-card flex flex-col justify-between rounded-[18px] p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-[13.5px] font-extrabold tracking-[-0.01em] text-[var(--ink-primary)]">
              Clinical snapshot
            </h2>
            <button
              type="button"
              onClick={() => onOpenClinical('proms')}
              className="text-xs font-bold text-[var(--accent-ink)] hover:underline"
            >
              Check-ins →
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <InsightMetricCard
              label="Peak Reach"
              value={`${Math.round(latestSession?.meanRomDeg ?? store.currentDose.targetRomDeg)}°`}
              delta={romDeltaLabel}
              bars={romSparkBars}
            />
            <InsightMetricCard
              label="Comfort"
              value={latestComfort !== null ? `${latestComfort} / 10` : '—'}
              delta={comfortDeltaLabel}
              deltaTone={latestComfort !== null && latestComfort >= 3 ? 'amber' : 'accent'}
              bars={comfortSparkBars}
            />
          </div>
        </section>
      </div>

      {/* Quick Pick Body-Area Strip */}
      <section aria-label="Quick pick by body area" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[13.5px] font-extrabold text-[var(--ink-primary)]">Quick pick</h2>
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
                  launch: 'preview',
                })
              }
              className="surface-card btn-tactile inline-flex min-h-11 shrink-0 snap-start items-center gap-2 rounded-[12px] px-3.5 text-xs font-bold text-[var(--ink-primary)] hover:border-[var(--accent)]"
            >
              <span className="text-[var(--accent-ink)]">
                <FocusIcon mode={zone.mode} />
              </span>
              {zone.label}
            </button>
          ))}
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
                className="surface-card card-interactive flex w-[82vw] max-w-[320px] shrink-0 snap-start flex-col justify-between gap-4 rounded-[18px] p-4 sm:p-5 md:w-auto md:max-w-none"
              >
                <div>
                  <span className="inline-flex rounded-[7px] bg-[var(--accent-soft)] px-2 py-1 font-mono text-[10.5px] font-bold tracking-[0.04em] text-[var(--accent-ink)] uppercase">
                    {routine.items.length} moves · ~{routine.estimatedMinutes} min
                  </span>
                  <h3 className="mt-2.5 text-base font-extrabold tracking-[-0.02em] text-[var(--ink-primary)]">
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
                    className="btn-tactile btn-primary-swiss inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[12px] px-4 text-xs font-bold"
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
                    className="btn-tactile inline-flex min-h-11 items-center justify-center rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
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
        onClose={(e) => {
          if (e.target !== checkInDialogRef.current) return;
          setCheckInOpen(false);
        }}
        className="kinesis-sheet studio-card w-full max-w-full rounded-t-[28px] border-x-0 border-b-0 bg-[var(--surface-card)] p-0 text-[var(--ink-primary)] sm:inset-auto sm:m-auto sm:max-w-[520px] sm:rounded-[28px] sm:border"
      >
        <div className="flex max-h-[86dvh] flex-col">
          <div
            {...checkInSwipeProps}
            className="shrink-0 border-b border-[var(--border-hairline)] px-5 pb-3 pt-2.5 sm:pt-5"
          >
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
