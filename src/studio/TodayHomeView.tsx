import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { useAccessibility } from '../accessibility/AccessibilityContext';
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
  subtitle: string;
}> = [
  { mode: 'full_body', protocolId: 'ortho_shoulder_abduction', label: 'Shoulders', subtitle: 'Mobility & reach' },
  { mode: 'posture', protocolId: 'posture_cervical_reset', label: 'Neck & Posture', subtitle: 'Alignment reset' },
  { mode: 'fine_motor', protocolId: 'hand_thumb_opposition', label: 'Hands & Fingers', subtitle: 'Grip & dexterity' },
  { mode: 'balance', protocolId: 'balance_sit_to_stand', label: 'Knees & Hips', subtitle: 'Strength & control' },
  { mode: 'complete', protocolId: 'neuro_bilateral_arm_raise', label: 'Full Body', subtitle: 'Symmetry & flow' },
];

function FocusIcon({ mode }: { mode: StudioModeId }) {
  switch (mode) {
    case 'full_body':
      return (
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
          <circle cx="12" cy="5.5" r="2.2" stroke="currentColor" strokeWidth="1.6" />
          <path d="M5.5 11.5L12 9.5l6.5-2.5M12 9.5v6m0 0-3.2 5m3.2-5 3.2 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'posture':
      return (
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
          <path d="M12 4v16" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.5 2.5" strokeLinecap="round" />
          <circle cx="12" cy="6.2" r="2" stroke="currentColor" strokeWidth="1.6" />
          <path d="M6.5 12h11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'fine_motor':
      return (
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
          <path d="M8 12.5V6.5m3 5.5V4.8m3 7.2V5.6m3 6.8V8M8 12.5l-2.3 2a1.6 1.6 0 0 0 0 2.3l2.6 2.5c.8.8 1.9 1.2 3 1.2h2c2.4 0 4.2-1.8 4.2-4.2v-3.9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'balance':
      return (
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
          <path d="M7.5 5l1.2 6.5L7 19.5M16.5 5l-1.2 6.5L17 19.5M7.5 5.5h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="8.7" cy="11.5" r="1.4" fill="currentColor" />
          <circle cx="15.3" cy="11.5" r="1.4" fill="currentColor" />
        </svg>
      );
    case 'complete':
      return (
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" />
          <circle cx="12" cy="4" r="1.5" fill="currentColor" />
          <circle cx="5.2" cy="16" r="1.5" fill="currentColor" />
          <circle cx="18.8" cy="16" r="1.5" fill="currentColor" />
          <path d="M12 8.2v4.3m0 0-3.5 2m3.5-2 3.5 2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
  }
}

/** Architectural Radial Goniometer Dial visualizing today's target range of motion. */
function TargetRomDial({ targetDeg, latestDeg }: { targetDeg: number; latestDeg: number }) {
  const clampedTarget = Math.max(0, Math.min(180, targetDeg));
  const clampedLatest = Math.max(0, Math.min(180, latestDeg));
  const cx = 120;
  const cy = 122;
  const r = 84;
  // Semi-circular arc from 180° (left) to 0° (right)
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
  const ticks = [0, 30, 60, 90, 120, 150, 180];

  return (
    <div className="flex flex-col items-center justify-center rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-canvas)]/70 p-5">
      <svg viewBox="0 0 240 162" className="w-full max-w-[260px]" role="img" aria-label={`Today's target range is ${Math.round(clampedTarget)} degrees, latest session was ${Math.round(clampedLatest)} degrees`}>
        {/* Subtle tick marks */}
        {ticks.map((deg) => {
          const inner = polar(deg, r + 6);
          const outer = polar(deg, r + 13);
          return (
            <line
              key={deg}
              x1={inner.x}
              y1={inner.y}
              x2={outer.x}
              y2={outer.y}
              stroke="var(--border-strong)"
              strokeWidth={deg % 90 === 0 ? '2' : '1.25'}
              strokeLinecap="round"
            />
          );
        })}

        {/* Track */}
        <path
          d={arcPath(180)}
          fill="none"
          stroke="var(--surface-well)"
          strokeWidth="12"
          strokeLinecap="round"
        />

        {/* Target ROM arc */}
        <path
          d={arcPath(clampedTarget)}
          fill="none"
          stroke="var(--accent-bright)"
          strokeWidth="12"
          strokeLinecap="round"
        />

        {/* Target indicator halo + orb */}
        <circle cx={targetPt.x} cy={targetPt.y} r="12" fill="var(--accent)" fillOpacity="0.18" />
        <circle cx={targetPt.x} cy={targetPt.y} r="5.5" fill="var(--surface-card)" stroke="var(--accent-bright)" strokeWidth="3" />

        {/* Center Readout */}
        <text
          x={cx}
          y={cy - 18}
          textAnchor="middle"
          className="tabular-nums font-mono"
          style={{ fill: 'var(--ink-primary)', fontSize: '42px', fontWeight: 700, letterSpacing: '-0.04em' }}
        >
          {Math.round(clampedTarget)}°
        </text>
        <text
          x={cx}
          y={cy + 4}
          textAnchor="middle"
          style={{ fill: 'var(--ink-muted)', fontSize: '11px', fontWeight: 600, letterSpacing: '0.06em' }}
        >
          TARGET RANGE
        </text>

        {/* Scale labels */}
        <text x={cx - r} y={cy + 26} textAnchor="middle" style={{ fill: 'var(--ink-muted)', fontSize: '10px', fontFamily: 'var(--font-mono)' }}>0°</text>
        <text x={cx + r} y={cy + 26} textAnchor="middle" style={{ fill: 'var(--ink-muted)', fontSize: '10px', fontFamily: 'var(--font-mono)' }}>180°</text>
      </svg>

      <div className="mt-1 flex items-center gap-2 text-[11.5px] font-medium text-[var(--ink-secondary)]">
        <span className="h-2 w-2 rounded-full bg-[var(--accent-bright)]" aria-hidden="true" />
        <span>Last session: {Math.round(clampedLatest)}° achieved</span>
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
        label: 'Gentle',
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
        label: 'Ready',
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
  const { applyLowGlarePreset, applyHemineglectPreset, settings, setDrawerOpen } =
    useAccessibility();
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

  // Camera-free daily check-in form state
  const [checkInExpanded, setCheckInExpanded] = useState(() => todayCheckIn === null);
  const [pain, setPain] = useState(() => todayCheckIn?.pain010 ?? 2);
  const [stiffnessOrFlare, setStiffnessOrFlare] = useState(
    () => todayCheckIn?.stiffnessOrFlare ?? false,
  );
  const [redFlagWarning, setRedFlagWarning] = useState(
    () => todayCheckIn?.redFlagWarning ?? false,
  );
  const [checkInNote, setCheckInNote] = useState(() => todayCheckIn?.note ?? '');
  const checkInNoteId = useId();

  // Between-visits note form state
  const [noteKind, setNoteKind] = useState<VisitNoteKind>('question');
  const [noteText, setNoteText] = useState('');
  const visitDateId = useId();
  const clinicianId = useId();
  const visitNoteId = useId();

  const prescribed = useMemo(
    () => findProtocol(store.currentDose.protocolId),
    [store.currentDose.protocolId],
  );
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
    setCheckInExpanded(false);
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
          text: 'Check with a clinician first',
          cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]',
        }
      : todayCheckIn.recommendation === 'rest_day'
        ? {
            icon: '●',
            text: todayCheckIn.tookRestDay
              ? 'Protected rest day honored'
              : 'Gentle recovery day recommended',
            cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
          }
        : todayCheckIn.recommendation === 'gentle_pace'
          ? {
              icon: '▲',
              text: 'Gentle pace recommended today',
              cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
            }
          : {
              icon: '●',
              text: 'Feeling good — ready to move',
              cls: 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]',
            }
    : latestSession?.zone === 'red'
      ? {
          icon: '■',
          text: 'Gentle recovery day recommended',
          cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]',
        }
      : latestSession?.zone === 'amber'
        ? {
            icon: '▲',
            text: 'Steady pace recommended today',
            cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
          }
        : {
            icon: '●',
            text: 'Ready for today’s session',
            cls: 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]',
          };

  const isBetweenVisits = store.careMode === 'between_visits';

  return (
    <div className="space-y-6">
      {/* Warm Human Greeting Header + Care Mode Toggle */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-wider text-[var(--ink-muted)] uppercase">
            {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-3xl">
            {getGreeting()}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="group"
            aria-label="How you're using KINESIS"
            className="inline-flex rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] p-1"
          >
            <button
              type="button"
              aria-pressed={!isBetweenVisits}
              onClick={() => handleSetCareMode('self_guided')}
              className={`btn-tactile min-h-9 rounded-full px-3.5 text-xs font-semibold ${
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
              className={`btn-tactile min-h-9 rounded-full px-3.5 text-xs font-semibold ${
                isBetweenVisits
                  ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Between Visits
            </button>
          </div>

          <span className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold ${readiness.cls}`}>
            <span aria-hidden="true" className="text-[10px]">{readiness.icon}</span>
            {readiness.text}
          </span>
        </div>
      </div>

      {/* Sample Data / Personalize Banner */}
      {(store.usingSampleData || onOpenOnboarding) && store.usingSampleData && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-2.5 text-xs text-[var(--accent-ink)]">
          <span>
            <strong>Viewing sample progress</strong> — explore freely, or start your own clean plan anytime.
          </span>
          {onOpenOnboarding && (
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="btn-tactile min-h-9 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
            >
              Start my own plan
            </button>
          )}
        </div>
      )}

      {/* Morning 24-hour Silbernagel Flare Adjustment Notice */}
      {store.lastDailyDoseAdjustment && store.lastDailyDoseAdjustment.dateIso === todayIso && (
        <div
          role="status"
          className="rounded-2xl border border-[var(--amber-border)] bg-[var(--amber-soft)] px-4 py-3 text-xs text-[var(--amber-ink)]"
        >
          <strong>Today&apos;s plan was gently adjusted:</strong>{' '}
          {store.lastDailyDoseAdjustment.rationale}
        </div>
      )}

      {/* Sculptural Hero Session Card — "One Big Thing" */}
      <section className="hero-stage-card rounded-[28px] p-6 sm:p-8">
        <div className="grid grid-cols-1 items-center gap-7 lg:grid-cols-[minmax(0,1fr)_310px]">
          <div className="flex flex-col">
            <span className="text-xs font-semibold tracking-wide text-[var(--accent-ink)]">
              {isBetweenVisits ? 'Between-Visits Plan · ~4 min' : 'Everyday Mobility · ~4 min'}
            </span>
            <h2 className="mt-2 text-3xl leading-[1.08] font-bold tracking-[-0.035em] text-[var(--ink-primary)] sm:text-[2.45rem]">
              {prescribed.meta.name}
            </h2>
            <p className="mt-3 max-w-xl text-[14.5px] leading-relaxed text-[var(--ink-secondary)]">
              {isBetweenVisits
                ? 'Calm home pacing between clinic appointments. Check in below first if you’re having a stiffer or sore day—resting still counts.'
                : 'A short, guided mobility session at your own pace—no doctor needed. Move smoothly and stop anytime something feels sharp.'}
            </p>

            {/* Serene inline specs */}
            <div className="mt-6 flex flex-wrap items-center gap-x-7 gap-y-3 border-y border-[var(--border-hairline)] py-4">
              <div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)]">Volume</div>
                <div className="tabular-nums mt-0.5 text-base font-bold text-[var(--ink-primary)]">
                  {store.currentDose.sets} sets × {store.currentDose.repsPerSet} reps
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)]">Top hold</div>
                <div className="tabular-nums mt-0.5 text-base font-bold text-[var(--ink-primary)]">
                  {(store.currentDose.holdMs / 1000).toFixed(1)} sec
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)]">Rest between</div>
                <div className="tabular-nums mt-0.5 text-base font-bold text-[var(--ink-primary)]">
                  {store.currentDose.restBetweenSetsS} sec
                </div>
              </div>
            </div>

            {/* Effortless Primary CTA */}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  onLaunchSession({
                    protocolId: prescribed.id,
                    mode: prescribedMode,
                    launch: 'camera',
                  })
                }
                className="btn-tactile inline-flex min-h-13 items-center gap-2.5 rounded-full bg-[var(--accent)] px-8 text-[14.5px] font-bold text-white shadow-sm hover:bg-[var(--accent-hover)]"
              >
                <svg viewBox="0 0 20 20" className="h-4.5 w-4.5" fill="none" aria-hidden="true">
                  <path d="M6.5 4.8l9 5.2-9 5.2V4.8Z" fill="currentColor" />
                </svg>
                Start Session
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
                className="btn-tactile inline-flex min-h-13 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-6 text-sm font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
              >
                Try Virtual Guide
              </button>
            </div>
          </div>

          <TargetRomDial
            targetDeg={store.currentDose.targetRomDeg}
            latestDeg={latestSession?.meanRomDeg ?? store.currentDose.targetRomDeg}
          />
        </div>
      </section>

      {/* 15-Second Camera-Free Daily Check-In */}
      <section className="surface-card rounded-[24px] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              {todayCheckIn && !checkInExpanded
                ? 'Today’s check-in saved'
                : 'How does your body feel today?'}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              {todayCheckIn && !checkInExpanded
                ? `Discomfort ${todayCheckIn.pain010}/10 · ${
                    todayCheckIn.tookRestDay
                      ? 'Protected rest day logged'
                      : todayCheckIn.stiffnessOrFlare
                        ? 'Flare noted'
                        : 'Saved without camera'
                  }${todayCheckIn.note ? ` · “${todayCheckIn.note}”` : ''}`
                : 'Takes 15 seconds — no camera needed. Helps you decide whether to move, go gently, or rest.'}
            </p>
          </div>

          {todayCheckIn && !checkInExpanded && (
            <button
              type="button"
              onClick={() => {
                setPain(todayCheckIn.pain010);
                setStiffnessOrFlare(todayCheckIn.stiffnessOrFlare);
                setRedFlagWarning(todayCheckIn.redFlagWarning);
                setCheckInNote(todayCheckIn.note);
                setCheckInExpanded(true);
              }}
              className="btn-tactile min-h-9 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
            >
              Update
            </button>
          )}
        </div>

        {checkInExpanded && (
          <div className="mt-4 space-y-4">
            <fieldset>
              <legend className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[var(--ink-secondary)]">
                <span>Current discomfort (0 = none, 10 = worst)</span>
                <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                  0–2 Comfortable · 3–5 Mild · 6–10 High
                </span>
              </legend>
              <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-11">
                {PAIN_SCALE.map((n) => {
                  const active = pain === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPain(n)}
                      className={`btn-tactile tabular-nums flex min-h-10 items-center justify-center rounded-xl border font-mono text-sm font-bold ${
                        active
                          ? n >= 6
                            ? 'border-[var(--rose)] bg-[var(--rose)] text-white'
                            : n >= 3
                              ? 'border-[var(--amber)] bg-[var(--amber)] text-white'
                              : 'border-[var(--accent)] bg-[var(--accent)] text-white'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2 text-xs text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={stiffnessOrFlare}
                  onChange={(e) => setStiffnessOrFlare(e.target.checked)}
                  className="h-4 w-4 accent-[var(--amber)]"
                />
                <span>Stiff or flared up since yesterday</span>
              </label>

              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 py-2 text-xs text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={redFlagWarning}
                  onChange={(e) => setRedFlagWarning(e.target.checked)}
                  className="h-4 w-4 accent-[var(--rose)]"
                />
                <span>Sharp radiating pain, numbness, sudden swelling, or dizziness</span>
              </label>
            </div>

            <div>
              <label htmlFor={checkInNoteId} className="sr-only">
                Optional note about how your body feels today
              </label>
              <input
                id={checkInNoteId}
                type="text"
                value={checkInNote}
                onChange={(e) => setCheckInNote(e.target.value)}
                placeholder="Optional note (e.g., stiff after sitting, tight overhead)"
                className="min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />
            </div>

            {/* Live Recommendation Strip */}
            <div
              className={`flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                liveEval.zone === 'red'
                  ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]'
                  : liveEval.zone === 'amber'
                    ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                    : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-bold">{liveEval.headline}</div>
                <p className="mt-0.5 text-[11.5px] leading-relaxed">
                  {liveEval.guidance}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {liveEval.recommendation === 'seek_care' ? (
                  <button
                    type="button"
                    onClick={() => handleSaveCheckIn({ tookRestDay: true })}
                    className="btn-tactile min-h-10 rounded-full bg-[var(--rose)] px-5 text-xs font-bold text-white hover:opacity-95"
                  >
                    Log Rest Day
                  </button>
                ) : liveEval.recommendation === 'rest_day' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => handleSaveCheckIn({ tookRestDay: true })}
                      className="btn-tactile min-h-10 rounded-full bg-[var(--accent)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
                    >
                      Log Protected Rest Day
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveCheckIn({ tookRestDay: false })}
                      className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)]"
                    >
                      Save Check-In Only
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleSaveCheckIn({ tookRestDay: false, startCamera: true })}
                      className="btn-tactile min-h-10 rounded-full bg-[var(--accent)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
                    >
                      Save &amp; Start Session
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveCheckIn({ tookRestDay: false })}
                      className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)]"
                    >
                      Save Without Camera
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Between Appointments Companion Card */}
      {isBetweenVisits && (
        <section className="surface-card rounded-[24px] p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                Between Appointments
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Jot down flare-ups, wins, or questions as they happen so you never blank out at your next visit.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenClinical('reports')}
              className="btn-tactile inline-flex min-h-9 items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 text-xs font-semibold text-[var(--accent-ink)] hover:opacity-90"
            >
              Prep Visit Summary →
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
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
                    appointment: {
                      ...prev.appointment,
                      nextVisitDateIso: e.target.value || null,
                    },
                  }))
                }
                className="min-h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs text-[var(--ink-primary)]"
              />
              {countdownLabel && (
                <div className="mt-1.5 inline-flex rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-ink)]">
                  {countdownLabel}
                </div>
              )}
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
                    appointment: {
                      ...prev.appointment,
                      clinicianName: e.target.value,
                    },
                  }))
                }
                placeholder="e.g., Samira Patel · Northside Physio"
                className="min-h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />
            </div>
          </div>

          <form onSubmit={handleAddVisitNote} className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="inline-flex shrink-0 gap-1 rounded-xl bg-[var(--surface-well)] p-1" role="group" aria-label="Note category">
              {(['symptom', 'question', 'win'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={noteKind === k}
                  onClick={() => setNoteKind(k)}
                  className={`btn-tactile min-h-8 rounded-lg px-2.5 text-[11px] font-semibold ${
                    noteKind === k
                      ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {NOTE_KIND_META[k].label}
                </button>
              ))}
            </div>

            <label htmlFor={visitNoteId} className="sr-only">
              Add a symptom, question, or win for your next appointment
            </label>
            <input
              id={visitNoteId}
              type="text"
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="e.g., Knee felt puffy after stairs on Tuesday"
              className="min-h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
            />
            <button
              type="submit"
              disabled={!noteText.trim()}
              className="btn-tactile min-h-10 shrink-0 rounded-full bg-[var(--accent)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-45"
            >
              Add
            </button>
          </form>

          {store.appointment.notes.length > 0 && (
            <ul className="mt-4 space-y-2">
              {store.appointment.notes.map((n) => (
                <li
                  key={n.id}
                  className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/65 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${NOTE_KIND_META[n.kind].cls}`}
                      >
                        {NOTE_KIND_META[n.kind].label}
                      </span>
                      <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">
                        {n.dateIso}
                      </span>
                    </div>
                    <p className="mt-1 text-[var(--ink-primary)]">{n.text}</p>
                  </div>

                  <button
                    type="button"
                    aria-label="Remove note"
                    onClick={() => handleRemoveVisitNote(n.id)}
                    className="btn-tactile shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--rose)]"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Guided Multi-Exercise Routines */}
      <section aria-labelledby="guided-routines-heading" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 id="guided-routines-heading" className="text-sm font-bold text-[var(--ink-primary)]">
              Guided Multi-Exercise Routines
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Curated flows that seamlessly transition from one movement to the next with clear voice coaching.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {WORKOUT_ROUTINES.map((routine) => {
            const firstItem = routine.items[0];
            const firstProto = firstItem ? findProtocol(firstItem.protocolId) : prescribed;
            const firstMode = inferModeForProtocol(firstProto);
            const exerciseNames = routine.items
              .map((it) => getExerciseGuide(it.protocolId).plainTitle)
              .join(' → ');

            return (
              <article
                key={routine.id}
                className="surface-card flex flex-col justify-between gap-4 rounded-[22px] p-5"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-ink)]">
                      {routine.badge}
                    </span>
                    <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-secondary)]">
                      {routine.items.length} exercises · ~{routine.estimatedMinutes} min
                    </span>
                    {routine.seatedFriendly && (
                      <span className="rounded-full border border-[var(--accent-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[10.5px] font-semibold text-[var(--accent-ink)]">
                        Seated-friendly
                      </span>
                    )}
                  </div>

                  <h3 className="mt-2.5 text-base font-bold tracking-[-0.02em] text-[var(--ink-primary)]">
                    {routine.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {routine.subtitle}
                  </p>
                  <p className="mt-2 text-[11px] font-medium text-[var(--ink-muted)]">
                    {exerciseNames}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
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
                    className="btn-tactile inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white shadow-xs hover:bg-[var(--accent-hover)]"
                  >
                    <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" aria-hidden="true">
                      <path d="M6.5 4.8l9 5.2-9 5.2V4.8Z" fill="currentColor" />
                    </svg>
                    Start Routine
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
                    className="btn-tactile inline-flex min-h-10 items-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
                  >
                    No-Camera Timer
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Serene 7-Day Kind Rhythm */}
      <section className="surface-card rounded-[22px] p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              Your weekly rhythm
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              <strong className="font-semibold text-[var(--accent-ink)]">
                {streak.streakDays} days in rhythm
              </strong>{' '}
              — rest days protect your recovery and always count.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onOpenClinical('progress')}
            className="text-xs font-semibold text-[var(--accent-ink)] hover:underline"
          >
            View full progress →
          </button>
        </div>

        <div className="mt-4 grid grid-cols-7 gap-2">
          {store.rhythm.map((day) => {
            const look = rhythmAppearance(day.kind);
            return (
              <div
                key={day.dateIso}
                title={`${day.label}: ${day.note}`}
                className={`flex flex-col items-center justify-center rounded-2xl border px-1 py-3 text-center ${look.cls}`}
              >
                <span className="text-[11px] font-semibold">{day.label}</span>
                <span aria-hidden="true" className={`my-2 h-2.5 w-2.5 rounded-full ${look.dot}`} />
                <span className="text-[10.5px] font-semibold">{look.label}</span>
              </div>
            );
          })}
        </div>

        {/* Evidence-based Early Habit Point (6 sessions in 14 days) */}
        <div className="mt-5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/65 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[var(--ink-primary)]">
              {adherence.habitGoalMet
                ? '14-day habit milestone reached'
                : 'First 2 weeks habit milestone'}
            </span>
            <span className="tabular-nums font-mono font-bold text-[var(--accent-ink)]">
              {Math.min(adherence.sessionsLast14, adherence.habitGoalTarget)} / {adherence.habitGoalTarget} sessions
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-card)]">
            <div
              className="h-full rounded-full bg-[var(--accent-bright)] transition-[width] duration-300"
              style={{
                width: `${Math.min(100, Math.round((adherence.sessionsLast14 / adherence.habitGoalTarget) * 100))}%`,
              }}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-[var(--ink-secondary)]">
            {adherence.habitGoalMet
              ? `${adherence.sessionsLast14} sessions in the last 14 days — consistency builds lasting ease.`
              : 'Completing 6 short sessions over 14 days helps anchor a calm, lasting routine.'}
          </p>
        </div>
      </section>

      {/* Effortless Body-Zone Picker */}
      <section>
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-bold text-[var(--ink-primary)]">
            Explore by focus area
          </h2>
          <button
            type="button"
            onClick={() => onOpenClinical('protocols')}
            className="text-xs font-semibold text-[var(--accent-ink)] hover:underline"
          >
            All {ALL_PROTOCOLS.length} exercises →
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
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
              className="surface-card card-interactive btn-tactile flex min-h-28 flex-col items-start justify-between rounded-2xl p-4 text-left"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                <FocusIcon mode={zone.mode} />
              </div>
              <div className="mt-3">
                <div className="text-[13px] font-semibold leading-tight text-[var(--ink-primary)]">
                  {zone.label}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                  {zone.subtitle}
                </div>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Quiet Comfort & Check-In Pills */}
      <section className="flex flex-wrap items-center gap-2.5 pt-1">
        <button
          type="button"
          onClick={() => onOpenClinical('proms')}
          className="surface-card btn-tactile inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--accent)]"
        >
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--accent-bright)]" />
          Weekly symptom check-in
        </button>

        <button
          type="button"
          onClick={applyLowGlarePreset}
          className={`surface-card btn-tactile inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-xs font-semibold hover:border-[var(--accent)] ${
            settings.theme === 'photophobia'
              ? 'border-[var(--amber)] text-[var(--amber-ink)]'
              : 'text-[var(--ink-secondary)]'
          }`}
        >
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[#d9933b]" />
          {settings.theme === 'photophobia' ? 'Warm Amber Comfort: On' : 'Light-sensitivity mode'}
        </button>

        <button
          type="button"
          onClick={() => applyHemineglectPreset('left')}
          className={`surface-card btn-tactile inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-xs font-semibold hover:border-[var(--accent)] ${
            settings.hemineglect === 'left'
              ? 'border-[var(--amber)] text-[var(--amber-ink)]'
              : 'text-[var(--ink-secondary)]'
          }`}
        >
          {settings.hemineglect === 'left' ? 'Left Visual Anchor: On' : 'Left-side visual cue'}
        </button>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="btn-tactile inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-[var(--ink-muted)] hover:bg-[var(--surface-well)] hover:text-[var(--ink-primary)]"
        >
          More display options →
        </button>

        {onOpenOnboarding && (
          <button
            type="button"
            onClick={onOpenOnboarding}
            className="btn-tactile inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-[var(--ink-muted)] hover:bg-[var(--surface-well)] hover:text-[var(--ink-primary)]"
          >
            Personalize plan →
          </button>
        )}
      </section>
    </div>
  );
}
