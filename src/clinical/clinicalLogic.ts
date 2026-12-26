/**
 * KINESIS v3 Clinical Logic & Vault Bridge
 * Exact numeric parity with `crates/kinesis-rx/src/proms.rs`, `silbernagel.rs`,
 * and `crates/kinesis-core/src/analytics.rs`.
 * Seamlessly dispatches to Tauri v2 typed IPC (`src/bindings.ts`) when running
 * natively, or persists to local browser storage for offline preview mode.
 */

import { commands } from '../bindings';
import { getExerciseGuide } from '../demo/exerciseGuides';
import { findProtocol } from '../demo/protocols';
import type { RepSummary } from '../demo/types';

/* -------------------------------------------------------------------------- */
/* PROM Constants & Exact Scorers                                             */
/* -------------------------------------------------------------------------- */

export const MCID_PSFS = 2.0;
export const MCID_QUICKDASH = 15.9;
export const MCID_KOOS_JR = 14.0;
export const MCID_NDI_PCT = 15.0;

export function isMcidImproved(
  baseline: number,
  latest: number,
  mcid: number,
  higherIsBetter: boolean,
): boolean {
  if (!Number.isFinite(baseline) || !Number.isFinite(latest) || !Number.isFinite(mcid)) {
    return false;
  }
  return higherIsBetter ? latest - baseline >= mcid : baseline - latest >= mcid;
}

export interface PsfsResult {
  meanScore: number;
  itemCount: number;
}

export function scorePsfs(activities: ReadonlyArray<{ label: string; score: number }>): PsfsResult {
  if (activities.length < 1 || activities.length > 5) {
    throw new Error(`PSFS requires between 1 and 5 activities, got ${activities.length}`);
  }
  let sum = 0;
  for (const a of activities) {
    if (!Number.isFinite(a.score) || a.score < 0 || a.score > 10) {
      throw new Error(`PSFS score ${a.score} out of range 0..=10`);
    }
    sum += a.score;
  }
  return { meanScore: sum / activities.length, itemCount: activities.length };
}

export interface QuickDashResult {
  disabilityScore: number;
  answeredCount: number;
}

export function scoreQuickDash(responses: ReadonlyArray<number | null>): QuickDashResult {
  if (responses.length !== 11) {
    throw new Error(`QuickDASH expects 11 items, got ${responses.length}`);
  }
  let sum = 0;
  let n = 0;
  for (const v of responses) {
    if (v === null || v === undefined) continue;
    if (!Number.isInteger(v) || v < 1 || v > 5) {
      throw new Error(`QuickDASH item value ${v} out of range 1..=5`);
    }
    sum += v;
    n += 1;
  }
  if (n < 10) {
    throw new Error(`QuickDASH requires at least 10 answered items out of 11, got ${n}`);
  }
  return {
    disabilityScore: (sum / n - 1.0) * 25.0,
    answeredCount: n,
  };
}

/** Exact HSS KOOS-JR interval table matching `crates/kinesis-rx/src/proms.rs`. */
export const KOOS_JR_INTERVAL_TABLE: readonly number[] = [
  100.0, 91.975, 84.6, 79.914, 76.332, 73.342, 70.704, 68.284, 65.994, 63.776, 61.583,
  59.381, 57.14, 54.84, 52.465, 50.012, 47.487, 44.905, 42.281, 39.625, 36.931, 34.174,
  31.307, 28.251, 24.875, 20.941, 15.939, 8.291, 0.0,
];

export interface KoosJrResult {
  rawSum: number;
  intervalScore: number;
}

export function scoreKoosJr(responses: ReadonlyArray<number>): KoosJrResult {
  if (responses.length !== 7) {
    throw new Error(`KOOS-JR expects 7 items, got ${responses.length}`);
  }
  let raw = 0;
  for (const v of responses) {
    if (!Number.isInteger(v) || v < 0 || v > 4) {
      throw new Error(`KOOS-JR item value ${v} out of range 0..=4`);
    }
    raw += v;
  }
  return { rawSum: raw, intervalScore: KOOS_JR_INTERVAL_TABLE[raw] ?? 0 };
}

export interface NdiResult {
  rawSum: number;
  disabilityPct: number;
}

export function scoreNdi(responses: ReadonlyArray<number>): NdiResult {
  if (responses.length !== 10) {
    throw new Error(`NDI expects 10 items, got ${responses.length}`);
  }
  let raw = 0;
  for (const v of responses) {
    if (!Number.isInteger(v) || v < 0 || v > 5) {
      throw new Error(`NDI item value ${v} out of range 0..=5`);
    }
    raw += v;
  }
  return { rawSum: raw, disabilityPct: raw * 2.0 };
}

/* -------------------------------------------------------------------------- */
/* Silbernagel Traffic-Light v2                                               */
/* -------------------------------------------------------------------------- */

export type SilbernagelZone = 'green' | 'amber' | 'red';

export interface DailyDose {
  protocolId: string;
  targetRomDeg: number;
  sets: number;
  repsPerSet: number;
  holdMs: number;
  restBetweenSetsS: number;
  consecutiveFlares: number;
  consecutiveGreen: number;
}

export interface DoseDecision {
  zone: SilbernagelZone;
  nextDose: DailyDose;
  activeAssistedFallback: boolean;
  notifyClinician: boolean;
  rationale: string;
}

export function adaptSilbernagelDose(
  current: DailyDose,
  postPain010: number,
  nextDayFlare: boolean,
  restingPainTrendRising: boolean,
  avgRomDeg: number,
  clinicianCeilingDeg: number,
): DoseDecision {
  const painInvalid = !Number.isFinite(postPain010);
  const pain = painInvalid ? 10 : Math.max(0, Math.min(10, Math.round(postPain010)));
  const ceiling = Number.isFinite(clinicianCeilingDeg) ? Math.max(0, clinicianCeilingDeg) : 0;
  const safeTargetRom = Number.isFinite(current.targetRomDeg) ? Math.max(0, current.targetRomDeg) : 0;
  const next: DailyDose = { ...current, targetRomDeg: safeTargetRom };

  if (painInvalid || pain >= 6 || nextDayFlare || restingPainTrendRising) {
    next.consecutiveFlares = current.consecutiveFlares + 1;
    next.consecutiveGreen = 0;
    const deloadedReps = Math.floor(current.repsPerSet * 0.75);
    next.repsPerSet = Math.min(Math.max(1, current.repsPerSet), Math.max(1, deloadedReps));
    next.sets = Math.max(1, current.sets);
    next.restBetweenSetsS = Math.min(180, current.restBetweenSetsS + 30);
    const romFloor = Math.max(15, safeTargetRom * 0.85);
    const safeRef =
      Number.isFinite(avgRomDeg) && avgRomDeg > 0
        ? Math.min(avgRomDeg, safeTargetRom)
        : safeTargetRom;
    next.targetRomDeg = Math.max(0, Math.min(ceiling, Math.round(Math.max(romFloor, safeRef * 0.9) * 10) / 10));

    const notify = pain >= 8 || next.consecutiveFlares >= 2 || restingPainTrendRising;
    const rationale = painInvalid
      ? 'Invalid discomfort reading detected — pausing progression and deloading safely.'
      : restingPainTrendRising
        ? 'Silbernagel Rule #3 triggered: week-over-week resting pain/stiffness rose. Deloading ~25% and flagging clinician review.'
        : nextDayFlare
          ? '24-hour symptom flare reported: volume reduced by ~25% with active-assisted option.'
          : `Discomfort (${pain}/10) exceeded safe amber threshold: deloading volume by ~25% and extending rest.`;

    return {
      zone: 'red',
      nextDose: next,
      activeAssistedFallback: true,
      notifyClinician: notify,
      rationale,
    };
  }

  if (pain >= 3) {
    // Preserve consecutiveFlares across Amber so Red -> Amber -> Red still alerts clinician.
    next.consecutiveGreen = 0;
    next.targetRomDeg = Math.max(0, Math.min(ceiling, safeTargetRom));
    next.restBetweenSetsS = Math.min(180, current.restBetweenSetsS + 15);
    return {
      zone: 'amber',
      nextDose: next,
      activeAssistedFallback: false,
      notifyClinician: false,
      rationale: `Manageable symptom level (${pain}/10) cleared within 24h: holding dose steady with extra recovery rest.`,
    };
  }

  next.consecutiveFlares = 0;
  next.consecutiveGreen = current.consecutiveGreen + 1;
  const achievedEnoughRom = !Number.isFinite(avgRomDeg) || avgRomDeg >= safeTargetRom * 0.75;
  if (achievedEnoughRom) {
    const romStep =
      Number.isFinite(avgRomDeg) && avgRomDeg >= safeTargetRom * 0.92 ? 3.0 : 1.5;
    next.targetRomDeg = Math.max(0, Math.min(ceiling, Math.round((safeTargetRom + romStep) * 10) / 10));

    const maxRepDelta = Math.floor(current.repsPerSet * 0.1);
    if (maxRepDelta > 0 && current.repsPerSet < 20) {
      next.repsPerSet = current.repsPerSet + maxRepDelta;
    } else if (current.repsPerSet < 10 && next.consecutiveGreen >= 2) {
      next.repsPerSet = current.repsPerSet + 1;
      next.consecutiveGreen = 0;
    }
  } else {
    next.targetRomDeg = Math.max(0, Math.min(ceiling, safeTargetRom));
  }
  if (current.restBetweenSetsS > 45 && next.consecutiveGreen >= 1) {
    next.restBetweenSetsS = Math.max(45, current.restBetweenSetsS - 15);
  }

  return {
    zone: 'green',
    nextDose: next,
    activeAssistedFallback: false,
    notifyClinician: false,
    rationale: `Comfortable pain level (${pain}/10) with no flare: progressing smoothly within clinician ceiling.`,
  };
}

/* -------------------------------------------------------------------------- */
/* Dual-Task Cost, Kind Streaks & Robust Theil-Sen Slope                      */
/* -------------------------------------------------------------------------- */

export interface DualTaskCostResult {
  costPct: number;
  interpretation: 'minimal' | 'moderate' | 'elevated';
}

export function computeDualTaskCost(
  singleTaskValue: number,
  dualTaskValue: number,
  higherIsBetter = true,
): DualTaskCostResult | null {
  if (!Number.isFinite(singleTaskValue) || singleTaskValue <= 0 || !Number.isFinite(dualTaskValue)) {
    return null;
  }
  const raw = higherIsBetter
    ? ((singleTaskValue - dualTaskValue) / singleTaskValue) * 100
    : ((dualTaskValue - singleTaskValue) / singleTaskValue) * 100;
  const costPct = Math.round(raw * 10) / 10;
  const interpretation = costPct >= 20 ? 'elevated' : costPct >= 10 ? 'moderate' : 'minimal';
  return { costPct, interpretation };
}

export type RhythmDayKind = 'completed' | 'deload' | 'rest' | 'upcoming';

export interface RhythmDayEntry {
  dateIso: string;
  label: string;
  kind: RhythmDayKind;
  note: string;
}

/**
 * Kind Streak: counts consecutive days honoring both active exercise sessions
 * AND compassionate pain-pause / recovery rest days — never punishing rest.
 */
export function computeKindStreak(days: ReadonlyArray<RhythmDayEntry>): {
  streakDays: number;
  completedDays: number;
  protectedRestDays: number;
} {
  let streakDays = 0;
  let completedDays = 0;
  let protectedRestDays = 0;

  for (const d of days) {
    if (d.kind === 'completed' || d.kind === 'deload') completedDays += 1;
    else if (d.kind === 'rest') protectedRestDays += 1;
  }

  for (let i = days.length - 1; i >= 0; i -= 1) {
    const kind = days[i]!.kind;
    if (kind === 'upcoming') continue;
    if (kind === 'completed' || kind === 'deload' || kind === 'rest') {
      streakDays += 1;
    } else {
      break;
    }
  }

  return { streakDays, completedDays, protectedRestDays };
}

export function computeTheilSenSlope(
  points: ReadonlyArray<{ x: number; y: number }>,
): number | null {
  if (points.length < 2) return null;
  const slopes: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const dx = points[j]!.x - points[i]!.x;
      if (Math.abs(dx) > 1e-6) {
        slopes.push((points[j]!.y - points[i]!.y) / dx);
      }
    }
  }
  if (slopes.length === 0) return null;
  slopes.sort((a, b) => a - b);
  const mid = Math.floor(slopes.length / 2);
  return slopes.length % 2 === 0
    ? (slopes[mid - 1]! + slopes[mid]!) * 0.5
    : slopes[mid]!;
}

/* -------------------------------------------------------------------------- */
/* Local Clinical Store & Tauri Vault IPC Adapter                             */
/* -------------------------------------------------------------------------- */

export interface StoredSession {
  id: string;
  dateIso: string;
  protocolId: string;
  protocolName: string;
  meanRomDeg: number;
  peakRomDeg: number;
  repCount: number;
  meanLdlj: number | null;
  meanLsiPct: number | null;
  meanConfidence?: number | null;
  estimatedErrorDeg?: number | null;
  postPain010: number;
  postRpe110: number;
  zone: SilbernagelZone;
  nextDayFlare: boolean;
  restingPainTrendRising: boolean;
}

export interface StoredPromRecord {
  id: string;
  kind: 'PSFS' | 'QuickDASH' | 'KOOS-JR' | 'NDI';
  dateIso: string;
  score: number;
  summary: string;
}

export type CareMode = 'self_guided' | 'between_visits';

export type DailyRecommendation = 'full_session' | 'gentle_pace' | 'rest_day' | 'seek_care';

export interface DailyCheckInRecord {
  id: string;
  dateIso: string;
  pain010: number;
  stiffnessOrFlare: boolean;
  redFlagWarning: boolean;
  recommendation: DailyRecommendation;
  tookRestDay: boolean;
  note: string;
}

export type VisitNoteKind = 'symptom' | 'question' | 'win';

export interface VisitNoteEntry {
  id: string;
  dateIso: string;
  kind: VisitNoteKind;
  text: string;
}

export interface AppointmentPlan {
  nextVisitDateIso: string | null;
  clinicianName: string;
  notes: VisitNoteEntry[];
}

export interface DailyCheckInEvaluation {
  recommendation: DailyRecommendation;
  zone: SilbernagelZone;
  headline: string;
  guidance: string;
}

export interface DailyDoseAdjustment {
  dateIso: string;
  zone: SilbernagelZone;
  rationale: string;
}

export interface ClinicalStoreState {
  currentDose: DailyDose;
  sessions: StoredSession[];
  proms: StoredPromRecord[];
  rhythm: RhythmDayEntry[];
  biometricConsentOptIn: boolean;
  careMode: CareMode;
  dailyCheckIns: DailyCheckInRecord[];
  appointment: AppointmentPlan;
  onboardingCompleted: boolean;
  usingSampleData: boolean;
  profileDisplayName: string;
  preferredPosture: 'auto' | 'standing' | 'seated_desk';
  activeProfileId: string | null;
  vaultProfileId?: string | null;
  lastDailyDoseAdjustment: DailyDoseAdjustment | null;
}

export interface AdherenceMetrics {
  activeDaysLast30: number;
  sessionDaysLast30: number;
  sessionsLast14: number;
  habitGoalTarget: number;
  habitGoalMet: boolean;
}

const CLINICAL_STORE_KEY = 'kinesis-clinical-store-v4';
export const CLINICAL_STORE_CHANGED_EVENT = 'kinesis-clinical-store-changed';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function buildSeedStore(): ClinicalStoreState {
  const now = Date.now();
  const dayMs = 86_400_000;
  const isoDay = (offset: number) => new Date(now + offset * dayMs).toISOString().slice(0, 10);
  const shortDay = (offset: number) =>
    new Date(now + offset * dayMs).toLocaleDateString('en-US', { weekday: 'short' });

  return {
    currentDose: {
      protocolId: 'ortho_shoulder_abduction',
      targetRomDeg: 112,
      sets: 3,
      repsPerSet: 10,
      holdMs: 1500,
      restBetweenSetsS: 45,
      consecutiveFlares: 0,
      consecutiveGreen: 2,
    },
    sessions: [
      {
        id: 'seed-1',
        dateIso: isoDay(-12),
        protocolId: 'ortho_shoulder_abduction',
        protocolName: 'Shoulder Abduction (Coronal)',
        meanRomDeg: 86,
        peakRomDeg: 94,
        repCount: 8,
        meanLdlj: -9.8,
        meanLsiPct: 76.4,
        postPain010: 4,
        postRpe110: 6,
        zone: 'amber',
        nextDayFlare: false,
        restingPainTrendRising: false,
      },
      {
        id: 'seed-2',
        dateIso: isoDay(-9),
        protocolId: 'ortho_shoulder_abduction',
        protocolName: 'Shoulder Abduction (Coronal)',
        meanRomDeg: 92,
        peakRomDeg: 101,
        repCount: 10,
        meanLdlj: -8.9,
        meanLsiPct: 80.2,
        postPain010: 2,
        postRpe110: 5,
        zone: 'green',
        nextDayFlare: false,
        restingPainTrendRising: false,
      },
      {
        id: 'seed-3',
        dateIso: isoDay(-6),
        protocolId: 'ortho_shoulder_abduction',
        protocolName: 'Shoulder Abduction (Coronal)',
        meanRomDeg: 99,
        peakRomDeg: 107,
        repCount: 10,
        meanLdlj: -8.1,
        meanLsiPct: 83.5,
        postPain010: 2,
        postRpe110: 5,
        zone: 'green',
        nextDayFlare: false,
        restingPainTrendRising: false,
      },
      {
        id: 'seed-4',
        dateIso: isoDay(-4),
        protocolId: 'ortho_shoulder_abduction',
        protocolName: 'Shoulder Abduction (Coronal)',
        meanRomDeg: 101,
        peakRomDeg: 109,
        repCount: 9,
        meanLdlj: -7.7,
        meanLsiPct: 85.1,
        postPain010: 3,
        postRpe110: 6,
        zone: 'amber',
        nextDayFlare: false,
        restingPainTrendRising: false,
      },
      {
        id: 'seed-5',
        dateIso: isoDay(-2),
        protocolId: 'ortho_shoulder_abduction',
        protocolName: 'Shoulder Abduction (Coronal)',
        meanRomDeg: 106,
        peakRomDeg: 114,
        repCount: 10,
        meanLdlj: -7.1,
        meanLsiPct: 88.0,
        postPain010: 1,
        postRpe110: 4,
        zone: 'green',
        nextDayFlare: false,
        restingPainTrendRising: false,
      },
      {
        id: 'seed-6',
        dateIso: isoDay(-1),
        protocolId: 'ortho_shoulder_abduction',
        protocolName: 'Shoulder Abduction (Coronal)',
        meanRomDeg: 110,
        peakRomDeg: 118,
        repCount: 10,
        meanLdlj: -6.8,
        meanLsiPct: 90.4,
        postPain010: 1,
        postRpe110: 4,
        zone: 'green',
        nextDayFlare: false,
        restingPainTrendRising: false,
      },
    ],
    proms: [
      {
        id: 'prom-psfs-0',
        kind: 'PSFS',
        dateIso: isoDay(-14),
        score: 4.5,
        summary: 'Starting check-in',
      },
      {
        id: 'prom-psfs-1',
        kind: 'PSFS',
        dateIso: isoDay(-1),
        score: 7.0,
        summary: 'Daily tasks feel much easier',
      },
      {
        id: 'prom-qd-0',
        kind: 'QuickDASH',
        dateIso: isoDay(-14),
        score: 43.2,
        summary: 'Starting arm & shoulder check-in',
      },
    ],
    rhythm: [
      { dateIso: isoDay(-6), label: shortDay(-6), kind: 'completed', note: '10 reps · Green zone' },
      { dateIso: isoDay(-5), label: shortDay(-5), kind: 'rest', note: 'Recovery day honored' },
      { dateIso: isoDay(-4), label: shortDay(-4), kind: 'deload', note: '9 reps · Amber steady' },
      { dateIso: isoDay(-3), label: shortDay(-3), kind: 'rest', note: 'Gentle rest honored' },
      { dateIso: isoDay(-2), label: shortDay(-2), kind: 'completed', note: '10 reps · Green zone' },
      { dateIso: isoDay(-1), label: shortDay(-1), kind: 'completed', note: '10 reps · Green zone' },
      { dateIso: isoDay(0), label: 'Today', kind: 'upcoming', note: 'Ready when you are' },
    ],
    biometricConsentOptIn: false,
    careMode: 'self_guided',
    dailyCheckIns: [],
    appointment: {
      nextVisitDateIso: null,
      clinicianName: '',
      notes: [],
    },
    onboardingCompleted: false,
    usingSampleData: true,
    profileDisplayName: 'My Profile',
    preferredPosture: 'auto',
    activeProfileId: null,
    lastDailyDoseAdjustment: null,
  };
}

function buildDefaultRhythm(todayIso: string): RhythmDayEntry[] {
  const baseMs = parseUtcDateOnly(todayIso) ?? Date.now();
  const dayMs = 86_400_000;
  const entries: RhythmDayEntry[] = [];
  for (let offset = -6; offset <= 0; offset += 1) {
    const d = new Date(baseMs + offset * dayMs);
    const iso = d.toISOString().slice(0, 10);
    const label =
      offset === 0
        ? 'Today'
        : d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    entries.push({
      dateIso: iso,
      label,
      kind: 'upcoming',
      note: offset === 0 ? 'Ready when you are' : 'No entry yet',
    });
  }
  return entries;
}

/**
 * Computes Silbernagel Rule #3 (`restingPainTrendRising`) automatically from daily check-ins:
 * - True when the latest 2 consecutive check-ins both report stiffness/flare, OR
 * - True when >= 4 check-ins span >= 6 days and the recent half's mean discomfort exceeds
 *   the earlier half's mean discomfort by >= 1.5 points on NPRS 0–10.
 */
export function computeRestingPainTrendRising(
  checkIns: ReadonlyArray<DailyCheckInRecord>,
): boolean {
  if (checkIns.length < 2) return false;
  const sorted = [...checkIns].sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  const last = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];
  if (last?.stiffnessOrFlare && prev?.stiffnessOrFlare) {
    return true;
  }

  if (sorted.length < 4) return false;
  const firstMs = parseUtcDateOnly(sorted[0]!.dateIso);
  const lastMs = parseUtcDateOnly(sorted[sorted.length - 1]!.dateIso);
  if (firstMs === null || lastMs === null || (lastMs - firstMs) / 86_400_000 < 6) {
    return false;
  }

  const mid = Math.floor(sorted.length / 2);
  const early = sorted.slice(0, mid);
  const recent = sorted.slice(mid);
  const earlyMean = early.reduce((acc, c) => acc + c.pain010, 0) / early.length;
  const recentMean = recent.reduce((acc, c) => acc + c.pain010, 0) / recent.length;
  return recentMean - earlyMean >= 1.5;
}

/**
 * Computes 30-day active days and the evidence-backed early Habit Point milestone
 * (6 exercise sessions completed within the first/rolling 14 days).
 */
export function computeAdherenceMetrics(
  sessions: ReadonlyArray<StoredSession>,
  checkIns: ReadonlyArray<DailyCheckInRecord>,
  todayIso?: string,
): AdherenceMetrics {
  const refIso = todayIso ?? new Date().toISOString().slice(0, 10);
  const refMs = parseUtcDateOnly(refIso) ?? Date.now();
  const dayMs = 86_400_000;
  const activeDates30 = new Set<string>();
  const sessionDates30 = new Set<string>();
  let sessionsLast14 = 0;

  for (const s of sessions) {
    const ms = parseUtcDateOnly(s.dateIso);
    if (ms === null) continue;
    const ageDays = Math.round((refMs - ms) / dayMs);
    if (ageDays >= 0 && ageDays < 30) {
      activeDates30.add(s.dateIso);
      sessionDates30.add(s.dateIso);
    }
    if (ageDays >= 0 && ageDays < 14) {
      sessionsLast14 += 1;
    }
  }

  for (const c of checkIns) {
    const ms = parseUtcDateOnly(c.dateIso);
    if (ms === null) continue;
    const ageDays = Math.round((refMs - ms) / dayMs);
    if (ageDays >= 0 && ageDays < 30) {
      activeDates30.add(c.dateIso);
    }
  }

  const habitGoalTarget = 6;
  return {
    activeDaysLast30: activeDates30.size,
    sessionDaysLast30: sessionDates30.size,
    sessionsLast14,
    habitGoalTarget,
    habitGoalMet: sessionsLast14 >= habitGoalTarget,
  };
}

/**
 * Builds a clean, zero-sample-data store tailored from the 60-second First-Run Onboarding.
 */
export function createFreshUserStore(opts: {
  displayName?: string;
  focusProtocolId: string;
  careMode: CareMode;
  preferredPosture: 'auto' | 'standing' | 'seated_desk';
  baselinePain?: number;
  psfsActivity?: string;
  psfsScore?: number;
  todayIso?: string;
}): ClinicalStoreState {
  const todayIso = opts.todayIso ?? new Date().toISOString().slice(0, 10);
  const proto = findProtocol(opts.focusProtocolId);
  const guide = getExerciseGuide(proto.id);
  const defaultTargetRom = proto.meta.fsm.target_deg > 0 ? proto.meta.fsm.target_deg : 90;

  const base: ClinicalStoreState = {
    currentDose: {
      protocolId: proto.id,
      targetRomDeg: defaultTargetRom,
      sets: guide.defaultSets,
      repsPerSet: guide.defaultRepsPerSet,
      holdMs: proto.meta.fsm.hold_ms,
      restBetweenSetsS: guide.defaultRestS,
      consecutiveFlares: 0,
      consecutiveGreen: 0,
    },
    sessions: [],
    proms: [],
    rhythm: buildDefaultRhythm(todayIso),
    biometricConsentOptIn: false,
    careMode: opts.careMode,
    dailyCheckIns: [],
    appointment: {
      nextVisitDateIso: null,
      clinicianName: '',
      notes: [],
    },
    onboardingCompleted: true,
    usingSampleData: false,
    profileDisplayName: (opts.displayName ?? '').trim().slice(0, 48) || 'My Profile',
    preferredPosture: opts.preferredPosture,
    activeProfileId: null,
    lastDailyDoseAdjustment: null,
  };

  if (opts.psfsActivity && opts.psfsActivity.trim() && opts.psfsScore !== undefined) {
    const clampedScore = Math.max(0, Math.min(10, Math.round(opts.psfsScore)));
    const label = opts.psfsActivity.trim().slice(0, 64);
    base.proms.push({
      id: `prom-psfs-init-${todayIso}`,
      kind: 'PSFS',
      dateIso: todayIso,
      score: clampedScore,
      summary: `Goal: ${label}`,
    });
  }

  if (opts.baselinePain !== undefined && Number.isFinite(opts.baselinePain)) {
    return recordDailyCheckIn(base, {
      pain010: opts.baselinePain,
      stiffnessOrFlare: false,
      redFlagWarning: false,
      tookRestDay: opts.baselinePain >= 6,
      note: 'Baseline check-in during onboarding',
      dateIso: todayIso,
    });
  }

  return base;
}

const COMP_KR_HINTS: Readonly<Record<string, string>> = {
  shoulder_hike: 'keep your shoulder soft on later reps',
  torso_lateral_lean: 'keep your chest tall and centered',
  torso_forward_lean: 'keep your ribcage stacked quietly',
  knee_valgus: 'keep both knees tracking over your toes',
  cervical_protraction: 'glide the back of your head softly back',
};

/**
 * Generates a calm, concise Knowledge of Results (KR) summary after a set to counter
 * screen dependency (guidance hypothesis) and reinforce intrinsic proprioception.
 */
export function buildPostSetKrSummary(
  reps: ReadonlyArray<RepSummary>,
  targetReps: number,
  targetRomDeg: number,
): string | null {
  if (reps.length === 0) return null;
  const hitTarget = reps.filter(
    (r) => targetRomDeg <= 0 || r.peak_rom_deg >= targetRomDeg - 8,
  ).length;
  const meanPeak = reps.reduce((acc, r) => acc + r.peak_rom_deg, 0) / reps.length;
  const compCounts = new Map<string, number>();
  for (const r of reps) {
    for (const c of r.compensations) {
      const key = String(c).toLowerCase().replace(/[^a-z0-9]+/g, '_');
      compCounts.set(key, (compCounts.get(key) ?? 0) + 1);
    }
  }
  let topComp: string | null = null;
  let topCount = 0;
  for (const [k, cnt] of compCounts.entries()) {
    if (cnt > topCount) {
      topComp = k;
      topCount = cnt;
    }
  }
  const denom = Math.max(targetReps, reps.length);
  const romPart = targetRomDeg > 0 ? ` (avg peak ${Math.round(meanPeak)}°)` : '';
  const hint = topComp ? COMP_KR_HINTS[topComp] : null;
  if (hint) {
    return `${hitTarget} of ${denom} reps reached target smoothly${romPart} — next set, ${hint}.`;
  }
  return `${hitTarget} of ${denom} reps reached target smoothly${romPart} — steady control.`;
}

export function evaluateDailyCheckIn(
  pain010: number,
  stiffnessOrFlare: boolean,
  redFlagWarning: boolean,
): DailyCheckInEvaluation {
  const pain = Math.max(0, Math.min(10, Math.round(Number.isFinite(pain010) ? pain010 : 0)));
  if (redFlagWarning) {
    return {
      recommendation: 'seek_care',
      zone: 'red',
      headline: 'Pause movement and check with a clinician',
      guidance:
        'Sharp radiating pain, numbness, sudden swelling, or dizziness deserve a quick medical check before exercising again.',
    };
  }
  if (pain >= 6 || stiffnessOrFlare) {
    return {
      recommendation: 'rest_day',
      zone: 'red',
      headline: 'Take a protected rest day today',
      guidance:
        'Higher discomfort or a flare-up is a signal to dial back. Resting today protects your recovery and still keeps your rhythm alive.',
    };
  }
  if (pain >= 3) {
    return {
      recommendation: 'gentle_pace',
      zone: 'amber',
      headline: 'Go gently with extra rest',
      guidance:
        'Mild discomfort is okay if it settles down within a day. Move smoothly in a comfortable range and stop if anything feels sharp.',
    };
  }
  return {
    recommendation: 'full_session',
    zone: 'green',
    headline: 'Ready for a calm, paced session',
    guidance:
      'Your body feels settled today. Take a few minutes for smooth, unhurried movement whenever you feel ready.',
  };
}

export function recordDailyCheckIn(
  store: ClinicalStoreState,
  input: {
    pain010: number;
    stiffnessOrFlare: boolean;
    redFlagWarning: boolean;
    tookRestDay: boolean;
    note: string;
    dateIso?: string;
  },
): ClinicalStoreState {
  const dateIso = input.dateIso ?? new Date().toISOString().slice(0, 10);
  const pain = Math.max(0, Math.min(10, Math.round(Number.isFinite(input.pain010) ? input.pain010 : 0)));
  const evaluation = evaluateDailyCheckIn(pain, input.stiffnessOrFlare, input.redFlagWarning);
  const entry: DailyCheckInRecord = {
    id: `chk-${dateIso}`,
    dateIso,
    pain010: pain,
    stiffnessOrFlare: input.stiffnessOrFlare,
    redFlagWarning: input.redFlagWarning,
    recommendation: evaluation.recommendation,
    tookRestDay: input.tookRestDay,
    note: input.note.trim().slice(0, 240),
  };

  const remaining = store.dailyCheckIns.filter((c) => c.dateIso !== dateIso);
  const nextCheckIns = [...remaining, entry].sort((a, b) => a.dateIso.localeCompare(b.dateIso));

  const nextRhythm = store.rhythm.map((day) => {
    const isToday = day.dateIso === dateIso || day.label === 'Today';
    if (!isToday) return day;
    if (day.kind === 'completed') return day;
    if (input.tookRestDay) {
      return {
        ...day,
        kind: 'rest' as const,
        note: input.redFlagWarning
          ? 'Paused to check in with a clinician'
          : `Protected rest day · Discomfort ${pain}/10`,
      };
    }
    if (input.stiffnessOrFlare && day.kind === 'upcoming') {
      return {
        ...day,
        kind: 'deload' as const,
        note: `Gentle pace · Flare noted (${pain}/10)`,
      };
    }
    return day;
  });

  const restingTrendRising = computeRestingPainTrendRising(nextCheckIns);
  let nextDose = store.currentDose;
  let nextAdjustment = store.lastDailyDoseAdjustment;

  // Close the 24-hour Silbernagel loop: auto-adapt dose once per day when a morning flare,
  // red-flag warning, high pain (>= 6), or rising resting-pain trend (Rule #3) is reported.
  if (
    (input.stiffnessOrFlare || input.redFlagWarning || pain >= 6 || restingTrendRising) &&
    store.lastDailyDoseAdjustment?.dateIso !== dateIso
  ) {
    const decision = adaptSilbernagelDose(
      store.currentDose,
      input.redFlagWarning ? Math.max(pain, 8) : pain,
      input.stiffnessOrFlare,
      restingTrendRising,
      store.currentDose.targetRomDeg,
      store.currentDose.targetRomDeg,
    );
    nextDose = decision.nextDose;
    nextAdjustment = {
      dateIso,
      zone: decision.zone,
      rationale: decision.rationale,
    };
  }

  return {
    ...store,
    currentDose: nextDose,
    lastDailyDoseAdjustment: nextAdjustment,
    dailyCheckIns: nextCheckIns,
    rhythm: nextRhythm,
  };
}

function parseUtcDateOnly(iso: string | null | undefined): number | null {
  if (!iso || typeof iso !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, mo - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return ms;
}

export function daysUntilDate(targetIso: string | null, todayIso?: string): number | null {
  const targetMs = parseUtcDateOnly(targetIso);
  if (targetMs === null) return null;
  const todayStr = todayIso ?? new Date().toISOString().slice(0, 10);
  const todayMs = parseUtcDateOnly(todayStr);
  if (todayMs === null) return null;
  return Math.round((targetMs - todayMs) / 86_400_000);
}

export function loadClinicalStore(): ClinicalStoreState {
  if (typeof window === 'undefined') return buildSeedStore();
  try {
    const raw = window.localStorage.getItem(CLINICAL_STORE_KEY);
    if (!raw) {
      const seed = buildSeedStore();
      window.localStorage.setItem(CLINICAL_STORE_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw) as Partial<ClinicalStoreState>;
    const seed = buildSeedStore();
    const looksLikeSeedData =
      Array.isArray(parsed.sessions) &&
      parsed.sessions.some((s) => typeof s?.id === 'string' && s.id.startsWith('seed-'));
    const finiteNum = (v: unknown, fb: number): number => {
      const n = typeof v === 'number' ? v : Number(v);
      return Number.isFinite(n) ? n : fb;
    };
    const safeSessions: StoredSession[] = Array.isArray(parsed.sessions)
      ? parsed.sessions
          .filter((s): s is StoredSession => Boolean(s && typeof s === 'object' && typeof s.id === 'string'))
          .map((s) => ({
            ...s,
            dateIso: typeof s.dateIso === 'string' ? s.dateIso : '',
            protocolId: typeof s.protocolId === 'string' ? s.protocolId : 'ortho_shoulder_abduction',
            protocolName: typeof s.protocolName === 'string' ? s.protocolName : 'Exercise',
            meanRomDeg: finiteNum(s.meanRomDeg, 0),
            peakRomDeg: finiteNum(s.peakRomDeg, 0),
            repCount: Math.max(0, Math.round(finiteNum(s.repCount, 0))),
            meanLdlj: typeof s.meanLdlj === 'number' && Number.isFinite(s.meanLdlj) ? s.meanLdlj : null,
            meanLsiPct: typeof s.meanLsiPct === 'number' && Number.isFinite(s.meanLsiPct) ? s.meanLsiPct : null,
            postPain010: Math.max(0, Math.min(10, Math.round(finiteNum(s.postPain010, 0)))),
            postRpe110: Math.max(1, Math.min(10, Math.round(finiteNum(s.postRpe110, 1)))),
            zone: s.zone === 'red' || s.zone === 'amber' ? s.zone : 'green',
            nextDayFlare: Boolean(s.nextDayFlare),
            restingPainTrendRising: Boolean(s.restingPainTrendRising),
          }))
      : seed.sessions;
    const safeCheckIns: DailyCheckInRecord[] = Array.isArray(parsed.dailyCheckIns)
      ? parsed.dailyCheckIns
          .filter((c): c is DailyCheckInRecord => Boolean(c && typeof c === 'object' && typeof c.dateIso === 'string'))
          .map((c) => ({
            ...c,
            pain010: Math.max(0, Math.min(10, Math.round(finiteNum(c.pain010, 0)))),
            stiffnessOrFlare: Boolean(c.stiffnessOrFlare),
            redFlagWarning: Boolean(c.redFlagWarning),
            tookRestDay: Boolean(c.tookRestDay),
            note: typeof c.note === 'string' ? c.note : '',
          }))
      : [];
    return {
      ...seed,
      ...parsed,
      sessions: safeSessions,
      careMode:
        parsed.careMode === 'between_visits' || parsed.careMode === 'self_guided'
          ? parsed.careMode
          : 'self_guided',
      dailyCheckIns: safeCheckIns,
      appointment: {
        nextVisitDateIso:
          parsed.appointment && typeof parsed.appointment.nextVisitDateIso === 'string'
            ? parsed.appointment.nextVisitDateIso
            : null,
        clinicianName:
          parsed.appointment && typeof parsed.appointment.clinicianName === 'string'
            ? parsed.appointment.clinicianName
            : '',
        notes:
          parsed.appointment && Array.isArray(parsed.appointment.notes)
            ? parsed.appointment.notes
            : [],
      },
      onboardingCompleted:
        typeof parsed.onboardingCompleted === 'boolean' ? parsed.onboardingCompleted : true,
      usingSampleData:
        typeof parsed.usingSampleData === 'boolean' ? parsed.usingSampleData : looksLikeSeedData,
      profileDisplayName:
        typeof parsed.profileDisplayName === 'string' && parsed.profileDisplayName.trim()
          ? parsed.profileDisplayName
          : 'My Profile',
      preferredPosture:
        parsed.preferredPosture === 'standing' ||
        parsed.preferredPosture === 'seated_desk' ||
        parsed.preferredPosture === 'auto'
          ? parsed.preferredPosture
          : 'auto',
      activeProfileId:
        typeof parsed.activeProfileId === 'string' ? parsed.activeProfileId : null,
      vaultProfileId:
        typeof parsed.vaultProfileId === 'string' ? parsed.vaultProfileId : null,
      lastDailyDoseAdjustment:
        parsed.lastDailyDoseAdjustment &&
        typeof parsed.lastDailyDoseAdjustment.dateIso === 'string'
          ? parsed.lastDailyDoseAdjustment
          : null,
    };
  } catch {
    return buildSeedStore();
  }
}

export function saveClinicalStore(state: ClinicalStoreState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CLINICAL_STORE_KEY, JSON.stringify(state));
    window.dispatchEvent(new CustomEvent<ClinicalStoreState>(CLINICAL_STORE_CHANGED_EVENT, { detail: state }));
  } catch {
    // Ignore storage quota / privacy restriction
  }
}

export function clearClinicalStore(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CLINICAL_STORE_KEY);
  } catch {
    // Ignore storage restriction
  }
}

export async function getVaultSummary(): Promise<{
  runtime: 'tauri' | 'browser';
  encryption: string;
  auditEntries: number | null;
}> {
  if (isTauriRuntime()) {
    try {
      const [status, auditCount] = await Promise.all([
        commands.vaultStatus(),
        commands.verifyAuditChain(),
      ]);
      return {
        runtime: 'tauri',
        encryption: status.encryption || 'XChaCha20-Poly1305 (KVLT v2)',
        auditEntries: auditCount,
      };
    } catch {
      return {
        runtime: 'tauri',
        encryption: 'XChaCha20-Poly1305 (Vault locked)',
        auditEntries: null,
      };
    }
  }
  return {
    runtime: 'browser',
    encryption: 'Local Preview Storage (Zero Network)',
    auditEntries: null,
  };
}

/* -------------------------------------------------------------------------- */
/* XSS-Safe Browser Preview SOAP HTML & HL7 FHIR R4 Bundle Generators         */
/* -------------------------------------------------------------------------- */

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildSoapReportHtmlPreview(
  store: ClinicalStoreState,
  protocolName: string,
  mdc95: number,
  notes: string,
): string {
  const safeName = escapeHtml(protocolName);
  const safeNotes = escapeHtml(notes || 'No clinician notes added.');
  const rows = store.sessions
    .map((s) => {
      const confStr =
        s.meanConfidence !== null && s.meanConfidence !== undefined && Number.isFinite(s.meanConfidence)
          ? `${Math.round(Math.max(0, Math.min(1, s.meanConfidence)) * 100)}%`
          : '—';
      const errStr =
        s.estimatedErrorDeg !== null &&
        s.estimatedErrorDeg !== undefined &&
        Number.isFinite(s.estimatedErrorDeg)
          ? ` (±${s.estimatedErrorDeg.toFixed(1)}°)`
          : '';
      const safeMean = Number.isFinite(s.meanRomDeg) ? s.meanRomDeg : 0;
      const safePeak = Number.isFinite(s.peakRomDeg) ? s.peakRomDeg : 0;
      const safeReps = Number.isFinite(s.repCount) ? Math.max(0, Math.round(s.repCount)) : 0;
      const safePain = Number.isFinite(s.postPain010) ? Math.max(0, Math.min(10, Math.round(s.postPain010))) : 0;
      return `
      <tr>
        <td>${escapeHtml(s.dateIso)}</td>
        <td>${escapeHtml(safeMean.toFixed(1))}°</td>
        <td>${escapeHtml(safePeak.toFixed(1))}°</td>
        <td>${escapeHtml(String(safeReps))}</td>
        <td>${escapeHtml(String(safePain))}/10</td>
        <td>${escapeHtml(`${confStr}${errStr}`)}</td>
        <td>${escapeHtml(s.zone.toUpperCase())}</td>
      </tr>`;
    })
    .join('');

  const points = store.sessions.map((s, i) => ({ x: i, y: s.meanRomDeg }));
  const slope = computeTheilSenSlope(points);
  const baseline = store.sessions[0]?.meanRomDeg ?? 0;
  const latest = store.sessions[store.sessions.length - 1]?.meanRomDeg ?? 0;
  const delta = latest - baseline;

  const w = 640;
  const h = 180;
  const pad = 28;
  const maxY = Math.max(130, ...store.sessions.map((s) => s.peakRomDeg + 15));
  const minY = Math.max(0, Math.min(40, ...store.sessions.map((s) => s.meanRomDeg - 15)));
  const xStep = store.sessions.length > 1 ? (w - pad * 2) / (store.sessions.length - 1) : 0;
  const mapY = (v: number) => h - pad - ((v - minY) / Math.max(1, maxY - minY)) * (h - pad * 2);

  const polyline = store.sessions
    .map((s, i) => `${(pad + i * xStep).toFixed(1)},${mapY(s.meanRomDeg).toFixed(1)}`)
    .join(' ');
  const bandUpper = store.sessions
    .map((s, i) => `${(pad + i * xStep).toFixed(1)},${mapY(s.meanRomDeg + mdc95).toFixed(1)}`)
    .join(' ');
  const bandLower = [...store.sessions]
    .reverse()
    .map((s, ri) => {
      const i = store.sessions.length - 1 - ri;
      return `${(pad + i * xStep).toFixed(1)},${mapY(s.meanRomDeg - mdc95).toFixed(1)}`;
    })
    .join(' ');

  const hasBetweenVisitsData =
    store.dailyCheckIns.length > 0 ||
    store.appointment.notes.length > 0 ||
    Boolean(store.appointment.nextVisitDateIso);

  const safeMdc = Number.isFinite(mdc95) ? mdc95 : 5;
  const singleDot =
    store.sessions.length === 1
      ? `<circle cx="${(pad + 0.5 * (w - pad * 2)).toFixed(1)}" cy="${mapY(Number.isFinite(store.sessions[0]!.meanRomDeg) ? store.sessions[0]!.meanRomDeg : 0).toFixed(1)}" r="4.5" fill="#086962" />`
      : '';
  const checkInRows = store.dailyCheckIns
    .slice(-10)
    .map(
      (c) => `
      <tr>
        <td>${escapeHtml(c.dateIso)}</td>
        <td>${escapeHtml(String(Number.isFinite(c.pain010) ? c.pain010 : 0))}/10</td>
        <td>${escapeHtml(c.recommendation.replaceAll('_', ' '))}</td>
        <td>${c.tookRestDay ? 'Rest day' : c.stiffnessOrFlare ? 'Flare noted' : 'Active'}</td>
        <td>${escapeHtml(c.note || '—')}</td>
      </tr>`,
    )
    .join('');

  const noteItems = store.appointment.notes
    .map(
      (n) =>
        `<li><strong>[${escapeHtml(n.kind.toUpperCase())}]</strong> ${escapeHtml(n.dateIso)}: ${escapeHtml(n.text)}</li>`,
    )
    .join('');

  const visitMetaLine =
    store.appointment.nextVisitDateIso || store.appointment.clinicianName
      ? `<p class="meta">Next visit: ${escapeHtml(store.appointment.nextVisitDateIso || 'Not scheduled')}${
          store.appointment.clinicianName ? ` · Clinician: ${escapeHtml(store.appointment.clinicianName)}` : ''
        }</p>`
      : '';

  const betweenVisitsHtml = hasBetweenVisitsData
    ? `
  <h2 style="font-size:15px;margin-top:24px;margin-bottom:6px;">Between-Visit Check-Ins &amp; Patient Notes</h2>
  ${visitMetaLine}
  ${
    store.dailyCheckIns.length > 0
      ? `<table>
    <thead><tr><th>Date</th><th>Discomfort</th><th>Guidance</th><th>Day Type</th><th>Note</th></tr></thead>
    <tbody>${checkInRows}</tbody>
  </table>`
      : ''
  }
  ${
    store.appointment.notes.length > 0
      ? `<div class="note"><strong>Notes &amp; Questions for Next Visit:</strong><ul style="margin:6px 0 0 18px;padding:0;">${noteItems}</ul></div>`
      : ''
  }`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<title>KINESIS SOAP Report — ${safeName}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #0d161e; max-width: 780px; margin: 24px auto; padding: 0 20px; line-height: 1.5; }
  h1 { font-size: 20px; margin-bottom: 4px; }
  .meta { color: #425263; font-size: 12px; margin-bottom: 20px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 20px; }
  .kpi { border: 1px solid #cfd8d6; border-radius: 10px; padding: 12px; }
  .kpi-val { font-size: 22px; font-weight: 700; font-family: monospace; }
  .kpi-lbl { font-size: 11px; color: #425263; text-transform: uppercase; letter-spacing: 0.05em; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 13px; }
  th, td { border-bottom: 1px solid #e2e8e6; padding: 8px 10px; text-align: left; }
  th { background: #f5f6f4; font-weight: 600; }
  .note { background: #f5f6f4; border-left: 3px solid #086962; padding: 10px 14px; font-size: 13px; margin-top: 18px; }
</style>
</head>
<body>
  <h1>KINESIS Progress Summary (SOAP Adjunct)</h1>
  <div class="meta">Protocol: ${safeName} · Generated ${escapeHtml(new Date().toISOString().slice(0, 10))} · Non-diagnostic home tracking summary</div>
  <div class="grid">
    <div class="kpi"><div class="kpi-lbl">Baseline → Latest ROM</div><div class="kpi-val">${baseline.toFixed(0)}° → ${latest.toFixed(0)}°</div></div>
    <div class="kpi"><div class="kpi-lbl">Change (MDC95 ±${escapeHtml(String(safeMdc))}°)</div><div class="kpi-val">${delta >= 0 ? '+' : ''}${escapeHtml(delta.toFixed(1))}°</div></div>
    <div class="kpi"><div class="kpi-lbl">Theil-Sen Trend</div><div class="kpi-val">${slope !== null ? `${slope >= 0 ? '+' : ''}${escapeHtml(slope.toFixed(1))}°/sess` : '—'}</div></div>
  </div>
  <svg viewBox="0 0 ${w} ${h}" style="width:100%;border:1px solid #cfd8d6;border-radius:10px;background:#fbfcfb">
    <polygon points="${bandUpper} ${bandLower}" fill="rgba(8,105,98,0.12)" />
    ${store.sessions.length > 1 ? `<polyline points="${polyline}" fill="none" stroke="#086962" stroke-width="2.5" stroke-linejoin="round" />` : singleDot}
  </svg>
  <table>
    <thead><tr><th>Date</th><th>Mean ROM</th><th>Peak ROM</th><th>Reps</th><th>NPRS Pain</th><th>Reliability</th><th>Zone</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="note"><strong>Clinician / Patient Notes:</strong> ${safeNotes}</div>${betweenVisitsHtml}
</body>
</html>`;
}

export function buildFhirBundlePreview(
  store: ClinicalStoreState,
  protocolId: string,
  protocolName: string,
  loincCode: string,
): string {
  const mkUuid = (): string => {
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
      return `urn:uuid:${globalThis.crypto.randomUUID()}`;
    }
    return `urn:uuid:${Date.now().toString(16).padStart(12, '0')}-${Math.random().toString(16).slice(2, 14).padStart(12, '0')}`;
  };
  const patientRef = mkUuid();
  const patientEntry = {
    fullUrl: patientRef,
    resource: {
      resourceType: 'Patient',
      id: 'kinesis-patient',
      name: [{ text: store.profileDisplayName || 'Local Profile' }],
    },
  };
  const obsEntries = store.sessions.map((s, idx) => {
    const safeMean = Number.isFinite(s.meanRomDeg) ? Number(s.meanRomDeg.toFixed(1)) : 0;
    const safePain = Number.isFinite(s.postPain010)
      ? Math.max(0, Math.min(10, Math.round(s.postPain010)))
      : 0;
    return {
      fullUrl: mkUuid(),
      resource: {
        resourceType: 'Observation',
        id: `obs-session-${idx + 1}`,
        status: 'final',
        category: [
          {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                code: 'exam',
                display: 'Exam',
              },
            ],
          },
        ],
        code: {
          coding: [
            {
              system: 'http://loinc.org',
              code: loincCode,
              display: protocolName,
            },
          ],
          text: protocolName,
        },
        subject: { reference: patientRef },
        effectiveDateTime: `${s.dateIso}T12:00:00Z`,
        valueQuantity: {
          value: safeMean,
          unit: 'deg',
          system: 'http://unitsofmeasure.org',
          code: 'deg',
        },
        component: [
          {
            code: { coding: [{ system: 'http://loinc.org', code: '72514-3', display: 'Pain severity NPRS' }] },
            valueQuantity: {
              value: safePain,
              unit: '{score}',
              system: 'http://unitsofmeasure.org',
              code: '{score}',
            },
          },
        ],
        note: [
          {
            text:
              `Protocol ${protocolId} · ${s.repCount} reps · Zone ${s.zone.toUpperCase()}` +
              (s.meanConfidence !== null &&
              s.meanConfidence !== undefined &&
              Number.isFinite(s.meanConfidence)
                ? ` · Confidence ${Math.round(Math.max(0, Math.min(1, s.meanConfidence)) * 100)}%`
                : '') +
              (s.estimatedErrorDeg !== null &&
              s.estimatedErrorDeg !== undefined &&
              Number.isFinite(s.estimatedErrorDeg)
                ? ` · Est. error ±${s.estimatedErrorDeg.toFixed(1)} deg`
                : ''),
          },
        ],
      },
    };
  });

  return JSON.stringify(
    {
      resourceType: 'Bundle',
      type: 'collection',
      timestamp: new Date().toISOString(),
      entry: [patientEntry, ...obsEntries],
    },
    null,
    2,
  );
}
