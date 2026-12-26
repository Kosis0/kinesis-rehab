import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AppointmentPlan,
  CareMode,
  ClinicalStoreState,
  DailyCheckInRecord,
  DailyDose,
  DailyDoseAdjustment,
  DailyRecommendation,
  RhythmDayEntry,
  SilbernagelZone,
  StoredPromRecord,
  StoredSession,
} from '../clinical/clinicalLogic';
import type { AppSettings } from '../settings/appSettings';

const PENDING_SYNC_KEY = 'kinesis-sync-pending-v1';
const PAGE_SIZE = 1000;

interface UserProfileRow {
  user_id: string;
  display_name: string;
  care_mode: CareMode;
  focus_protocol_id: string;
  preferred_posture: 'auto' | 'standing' | 'seated_desk';
  onboarding_completed: boolean;
  current_dose: Partial<DailyDose> | null;
  appointment: Partial<AppointmentPlan> | null;
  rhythm: RhythmDayEntry[] | null;
  last_daily_dose_adjustment: DailyDoseAdjustment | null;
  app_preferences: Partial<AppSettings> | null;
}

interface WorkoutSessionRow {
  client_id: string;
  date_iso: string;
  protocol_id: string;
  protocol_name: string;
  mean_rom_deg: number;
  peak_rom_deg: number;
  rep_count: number;
  mean_ldlj: number | null;
  mean_lsi_pct: number | null;
  mean_confidence: number | null;
  estimated_error_deg: number | null;
  post_pain_0_10: number;
  post_rpe_1_10: number;
  zone: SilbernagelZone;
  next_day_flare: boolean;
  resting_pain_trend_rising: boolean;
}

interface DailyCheckInRow {
  date_iso: string;
  pain_0_10: number;
  stiffness_or_flare: boolean;
  red_flag_warning: boolean;
  recommendation: DailyRecommendation;
  took_rest_day: boolean;
  note: string;
}

interface PromRecordRow {
  client_id: string;
  kind: 'PSFS' | 'QuickDASH' | 'KOOS-JR' | 'NDI';
  date_iso: string;
  score: number;
  summary: string;
}

export interface HydratedCloudState {
  store: ClinicalStoreState;
  appPreferences: Partial<AppSettings> | null;
}

export interface SyncDeletions {
  sessionIds?: readonly string[];
  promIds?: readonly string[];
  checkInDates?: readonly string[];
}

export function markSyncPending(): void {
  try {
    window.localStorage.setItem(PENDING_SYNC_KEY, '1');
  } catch {
    // Ignore storage restriction
  }
}

export function hasPendingSync(): boolean {
  try {
    return window.localStorage.getItem(PENDING_SYNC_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearSyncPending(): void {
  try {
    window.localStorage.removeItem(PENDING_SYNC_KEY);
  } catch {
    // Ignore storage restriction
  }
}

function finiteOr(value: unknown, fallback: number, min?: number, max?: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  let out = n;
  if (min !== undefined) out = Math.max(min, out);
  if (max !== undefined) out = Math.min(max, out);
  return out;
}

function finiteOrNull(value: unknown, min?: number, max?: number): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  let out = n;
  if (min !== undefined) out = Math.max(min, out);
  if (max !== undefined) out = Math.min(max, out);
  return out;
}

function buildEmptyRhythm(todayIso: string): RhythmDayEntry[] {
  const baseMs = Date.parse(`${todayIso}T00:00:00Z`);
  const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now();
  const entries: RhythmDayEntry[] = [];
  for (let offset = -6; offset <= 0; offset += 1) {
    const d = new Date(safeBase + offset * 86_400_000);
    entries.push({
      dateIso: d.toISOString().slice(0, 10),
      label:
        offset === 0
          ? 'Today'
          : d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
      kind: 'upcoming',
      note: offset === 0 ? 'Ready when you are' : 'No entry yet',
    });
  }
  return entries;
}

interface SelectQueryLike {
  range?: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
  is?: (column: string, value: null) => SelectQueryLike;
  then?: PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>['then'];
}

async function selectAllPages<T>(
  buildQuery: () => {
    select: (cols: string) => {
      eq: (col: string, val: string) => {
        order: (col: string, opts: { ascending: boolean }) => SelectQueryLike;
      };
    };
  },
  columns: string,
  userId: string,
  orderCol: string,
): Promise<T[]> {
  const run = async (filterDeleted: boolean): Promise<T[]> => {
    const all: T[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      let query = buildQuery().select(columns).eq('user_id', userId).order(orderCol, { ascending: true });
      if (filterDeleted && typeof query.is === 'function') {
        query = query.is('deleted_at', null);
      }
      const res =
        typeof query.range === 'function'
          ? await query.range(offset, offset + PAGE_SIZE - 1)
          : await (query as unknown as PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>);
      if (res.error) throw res.error;
      const rows = (res.data ?? []) as T[];
      all.push(...rows);
      if (typeof query.range !== 'function' || rows.length < PAGE_SIZE) {
        break;
      }
    }
    return all;
  };

  try {
    return await run(true);
  } catch (err) {
    // Graceful fallback if deployed database hasn't applied the soft-delete migration yet
    const msg =
      err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
        ? err.message
        : '';
    if (msg.toLowerCase().includes('deleted_at')) {
      return run(false);
    }
    throw err;
  }
}

/**
 * Merges offline local records with cloud-hydrated state by unique client ID / date,
 * preserving unsynced local work instead of letting reload overwrite it.
 */
export function mergeLocalAndCloudState(
  local: ClinicalStoreState,
  cloud: ClinicalStoreState,
): ClinicalStoreState {
  const sessionMap = new Map<string, StoredSession>();
  for (const s of cloud.sessions) sessionMap.set(s.id, s);
  for (const s of local.sessions) sessionMap.set(s.id, s);
  const sessions = Array.from(sessionMap.values()).sort((a, b) =>
    a.dateIso.localeCompare(b.dateIso),
  );

  const checkInMap = new Map<string, DailyCheckInRecord>();
  for (const c of cloud.dailyCheckIns) checkInMap.set(c.dateIso, c);
  for (const c of local.dailyCheckIns) checkInMap.set(c.dateIso, c);
  const dailyCheckIns = Array.from(checkInMap.values()).sort((a, b) =>
    a.dateIso.localeCompare(b.dateIso),
  );

  const promMap = new Map<string, StoredPromRecord>();
  for (const p of cloud.proms) promMap.set(p.id, p);
  for (const p of local.proms) promMap.set(p.id, p);
  const proms = Array.from(promMap.values()).sort((a, b) =>
    a.dateIso.localeCompare(b.dateIso),
  );

  const noteMap = new Map<string, AppointmentPlan['notes'][number]>();
  for (const n of cloud.appointment.notes) noteMap.set(n.id, n);
  for (const n of local.appointment.notes) noteMap.set(n.id, n);

  const localAdjDate = local.lastDailyDoseAdjustment?.dateIso ?? '';
  const cloudAdjDate = cloud.lastDailyDoseAdjustment?.dateIso ?? '';
  const lastDailyDoseAdjustment =
    localAdjDate >= cloudAdjDate ? local.lastDailyDoseAdjustment : cloud.lastDailyDoseAdjustment;

  return {
    ...cloud,
    currentDose: local.currentDose ?? cloud.currentDose,
    sessions,
    dailyCheckIns,
    proms,
    rhythm: local.rhythm.length > 0 ? local.rhythm : cloud.rhythm,
    appointment: {
      nextVisitDateIso: local.appointment.nextVisitDateIso ?? cloud.appointment.nextVisitDateIso,
      clinicianName: local.appointment.clinicianName || cloud.appointment.clinicianName,
      notes: Array.from(noteMap.values()).sort((a, b) => a.dateIso.localeCompare(b.dateIso)),
    },
    profileDisplayName: local.profileDisplayName || cloud.profileDisplayName,
    preferredPosture: local.preferredPosture ?? cloud.preferredPosture,
    careMode: local.careMode ?? cloud.careMode,
    vaultProfileId: local.vaultProfileId ?? cloud.vaultProfileId ?? null,
    biometricConsentOptIn: local.biometricConsentOptIn ?? cloud.biometricConsentOptIn,
    lastDailyDoseAdjustment,
  };
}

/**
 * Fetches the authenticated user's synced profile, workout sessions, daily check-ins,
 * and PROM records from Supabase Postgres with pagination (avoiding PostgREST 1,000-row cap).
 * Returns `null` if no profile row exists yet.
 */
export async function fetchCloudAccountState(
  client: SupabaseClient,
  userId: string,
  fallbackDisplayName = 'My Profile',
  localBiometricConsent = false,
): Promise<HydratedCloudState | null> {
  const [profileRes, sessionsRows, checkInsRows, promsRows] = await Promise.all([
    client
      .from('user_profiles')
      .select(
        'user_id, display_name, care_mode, focus_protocol_id, preferred_posture, onboarding_completed, current_dose, appointment, rhythm, last_daily_dose_adjustment, app_preferences',
      )
      .eq('user_id', userId)
      .maybeSingle<UserProfileRow>(),
    selectAllPages<WorkoutSessionRow>(
      () => client.from('workout_sessions') as unknown as ReturnType<Parameters<typeof selectAllPages>[0]>,
      'client_id, date_iso, protocol_id, protocol_name, mean_rom_deg, peak_rom_deg, rep_count, mean_ldlj, mean_lsi_pct, mean_confidence, estimated_error_deg, post_pain_0_10, post_rpe_1_10, zone, next_day_flare, resting_pain_trend_rising',
      userId,
      'date_iso',
    ),
    selectAllPages<DailyCheckInRow>(
      () => client.from('daily_check_ins') as unknown as ReturnType<Parameters<typeof selectAllPages>[0]>,
      'date_iso, pain_0_10, stiffness_or_flare, red_flag_warning, recommendation, took_rest_day, note',
      userId,
      'date_iso',
    ),
    selectAllPages<PromRecordRow>(
      () => client.from('prom_records') as unknown as ReturnType<Parameters<typeof selectAllPages>[0]>,
      'client_id, kind, date_iso, score, summary',
      userId,
      'date_iso',
    ),
  ]);

  if (profileRes.error) throw profileRes.error;

  const profile = profileRes.data;
  if (!profile) return null;

  const todayIso = new Date().toISOString().slice(0, 10);
  const rawDose = profile.current_dose ?? {};
  const currentDose: DailyDose = {
    protocolId:
      typeof rawDose.protocolId === 'string' && rawDose.protocolId
        ? rawDose.protocolId
        : profile.focus_protocol_id || 'ortho_shoulder_abduction',
    targetRomDeg: finiteOr(rawDose.targetRomDeg, 112, 0, 180),
    sets: Math.round(finiteOr(rawDose.sets, 3, 1, 20)),
    repsPerSet: Math.round(finiteOr(rawDose.repsPerSet, 10, 1, 100)),
    holdMs: Math.round(finiteOr(rawDose.holdMs, 1500, 0, 60_000)),
    restBetweenSetsS: Math.round(finiteOr(rawDose.restBetweenSetsS, 45, 0, 600)),
    consecutiveFlares: Math.round(finiteOr(rawDose.consecutiveFlares, 0, 0)),
    consecutiveGreen: Math.round(finiteOr(rawDose.consecutiveGreen, 0, 0)),
  };

  const sessions: StoredSession[] = sessionsRows.map((row) => ({
    id: row.client_id,
    dateIso: String(row.date_iso).slice(0, 10),
    protocolId: row.protocol_id,
    protocolName: row.protocol_name,
    meanRomDeg: finiteOr(row.mean_rom_deg, 0, 0, 360),
    peakRomDeg: finiteOr(row.peak_rom_deg, 0, 0, 360),
    repCount: Math.round(finiteOr(row.rep_count, 0, 0)),
    meanLdlj: finiteOrNull(row.mean_ldlj, -100, 0),
    meanLsiPct: finiteOrNull(row.mean_lsi_pct, 0, 250),
    meanConfidence: finiteOrNull(row.mean_confidence, 0, 1),
    estimatedErrorDeg: finiteOrNull(row.estimated_error_deg, 0, 90),
    postPain010: Math.round(finiteOr(row.post_pain_0_10, 0, 0, 10)),
    postRpe110: Math.round(finiteOr(row.post_rpe_1_10, 1, 1, 10)),
    zone: row.zone,
    nextDayFlare: Boolean(row.next_day_flare),
    restingPainTrendRising: Boolean(row.resting_pain_trend_rising),
  }));

  const dailyCheckIns: DailyCheckInRecord[] = checkInsRows.map((row) => ({
    id: `chk-${String(row.date_iso).slice(0, 10)}`,
    dateIso: String(row.date_iso).slice(0, 10),
    pain010: Math.round(finiteOr(row.pain_0_10, 0, 0, 10)),
    stiffnessOrFlare: Boolean(row.stiffness_or_flare),
    redFlagWarning: Boolean(row.red_flag_warning),
    recommendation: row.recommendation,
    tookRestDay: Boolean(row.took_rest_day),
    note: row.note ?? '',
  }));

  const proms: StoredPromRecord[] = promsRows.map((row) => ({
    id: row.client_id,
    kind: row.kind,
    dateIso: String(row.date_iso).slice(0, 10),
    score: finiteOr(row.score, 0, 0, 100),
    summary: row.summary ?? '',
  }));

  const rawAppt = profile.appointment ?? {};
  const appointment: AppointmentPlan = {
    nextVisitDateIso:
      typeof rawAppt.nextVisitDateIso === 'string' && rawAppt.nextVisitDateIso
        ? rawAppt.nextVisitDateIso
        : null,
    clinicianName: typeof rawAppt.clinicianName === 'string' ? rawAppt.clinicianName : '',
    notes: Array.isArray(rawAppt.notes) ? rawAppt.notes : [],
  };

  const rhythm =
    Array.isArray(profile.rhythm) && profile.rhythm.length > 0
      ? profile.rhythm
      : buildEmptyRhythm(todayIso);

  const store: ClinicalStoreState = {
    currentDose,
    sessions,
    proms,
    rhythm,
    biometricConsentOptIn: localBiometricConsent,
    careMode: profile.care_mode === 'between_visits' ? 'between_visits' : 'self_guided',
    dailyCheckIns,
    appointment,
    onboardingCompleted: Boolean(profile.onboarding_completed),
    usingSampleData: false,
    profileDisplayName: profile.display_name?.trim() || fallbackDisplayName,
    preferredPosture: profile.preferred_posture ?? 'auto',
    activeProfileId: userId,
    lastDailyDoseAdjustment: profile.last_daily_dose_adjustment ?? null,
  };

  return {
    store,
    appPreferences:
      profile.app_preferences && typeof profile.app_preferences === 'object'
        ? profile.app_preferences
        : null,
  };
}

/**
 * Idempotently upserts the authenticated user's structured clinical state to Supabase Postgres,
 * sanitizes numeric values against NaN/Infinity, and propagates explicit deletions.
 * Never transmits camera frames, audio, or raw pose landmarks.
 */
export async function pushCloudAccountState(
  client: SupabaseClient,
  userId: string,
  store: ClinicalStoreState,
  appPreferences?: Partial<AppSettings>,
  deletions?: SyncDeletions,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const profilePayload = {
      user_id: userId,
      display_name: (store.profileDisplayName.trim() || 'My Profile').slice(0, 80),
      care_mode: store.careMode,
      focus_protocol_id: store.currentDose.protocolId.slice(0, 80),
      preferred_posture: store.preferredPosture,
      onboarding_completed: store.onboardingCompleted,
      current_dose: {
        ...store.currentDose,
        targetRomDeg: finiteOr(store.currentDose.targetRomDeg, 112, 0, 180),
        sets: Math.round(finiteOr(store.currentDose.sets, 3, 1, 20)),
        repsPerSet: Math.round(finiteOr(store.currentDose.repsPerSet, 10, 1, 100)),
        holdMs: Math.round(finiteOr(store.currentDose.holdMs, 1500, 0, 60_000)),
        restBetweenSetsS: Math.round(finiteOr(store.currentDose.restBetweenSetsS, 45, 0, 600)),
        consecutiveFlares: Math.round(finiteOr(store.currentDose.consecutiveFlares, 0, 0)),
        consecutiveGreen: Math.round(finiteOr(store.currentDose.consecutiveGreen, 0, 0)),
      },
      appointment: store.appointment,
      rhythm: store.rhythm,
      last_daily_dose_adjustment: store.lastDailyDoseAdjustment,
      ...(appPreferences ? { app_preferences: appPreferences } : {}),
    };

    const profileRes = await client
      .from('user_profiles')
      .upsert(profilePayload, { onConflict: 'user_id' });
    if (profileRes.error) {
      markSyncPending();
      return { ok: false, error: profileRes.error.message };
    }

    const childOps: Array<PromiseLike<{ error: { message: string } | null }>> = [];

    if (store.sessions.length > 0) {
      const rows = store.sessions.map((s) => ({
        client_id: s.id.slice(0, 120),
        user_id: userId,
        date_iso: s.dateIso,
        protocol_id: s.protocolId.slice(0, 80),
        protocol_name: s.protocolName.slice(0, 120),
        mean_rom_deg: finiteOr(s.meanRomDeg, 0, 0, 360),
        peak_rom_deg: finiteOr(s.peakRomDeg, 0, 0, 360),
        rep_count: Math.round(finiteOr(s.repCount, 0, 0)),
        mean_ldlj: finiteOrNull(s.meanLdlj, -100, 0),
        mean_lsi_pct: finiteOrNull(s.meanLsiPct, 0, 250),
        mean_confidence: finiteOrNull(s.meanConfidence, 0, 1),
        estimated_error_deg: finiteOrNull(s.estimatedErrorDeg, 0, 90),
        post_pain_0_10: Math.round(finiteOr(s.postPain010, 0, 0, 10)),
        post_rpe_1_10: Math.round(finiteOr(s.postRpe110, 1, 1, 10)),
        zone: s.zone,
        next_day_flare: Boolean(s.nextDayFlare),
        resting_pain_trend_rising: Boolean(s.restingPainTrendRising),
      }));
      childOps.push(
        client
          .from('workout_sessions')
          .upsert(rows, { onConflict: 'user_id,client_id' }),
      );
    }

    if (store.dailyCheckIns.length > 0) {
      const rows = store.dailyCheckIns.map((c) => ({
        user_id: userId,
        date_iso: c.dateIso,
        pain_0_10: Math.round(finiteOr(c.pain010, 0, 0, 10)),
        stiffness_or_flare: Boolean(c.stiffnessOrFlare),
        red_flag_warning: Boolean(c.redFlagWarning),
        recommendation: c.recommendation,
        took_rest_day: Boolean(c.tookRestDay),
        note: (c.note ?? '').slice(0, 2000),
      }));
      childOps.push(
        client
          .from('daily_check_ins')
          .upsert(rows, { onConflict: 'user_id,date_iso' }),
      );
    }

    if (store.proms.length > 0) {
      const rows = store.proms.map((p) => ({
        client_id: p.id.slice(0, 120),
        user_id: userId,
        kind: p.kind,
        date_iso: p.dateIso,
        score: finiteOr(p.score, 0, 0, 100),
        summary: (p.summary ?? '').slice(0, 500),
      }));
      childOps.push(
        client
          .from('prom_records')
          .upsert(rows, { onConflict: 'user_id,client_id' }),
      );
    }

    const deleteIn = (
      table: 'workout_sessions' | 'prom_records' | 'daily_check_ins',
      col: string,
      vals: readonly string[],
    ): PromiseLike<{ error: { message: string } | null }> | null => {
      const tbl = client.from(table) as unknown as {
        delete?: () => {
          eq: (c: string, v: string) => {
            in: (c2: string, vs: readonly string[]) => PromiseLike<{ error: { message: string } | null }>;
          };
        };
      };
      return typeof tbl.delete === 'function' ? tbl.delete().eq('user_id', userId).in(col, vals) : null;
    };

    if (deletions?.sessionIds && deletions.sessionIds.length > 0) {
      const op = deleteIn('workout_sessions', 'client_id', deletions.sessionIds);
      if (op) childOps.push(op);
    }

    if (deletions?.promIds && deletions.promIds.length > 0) {
      const op = deleteIn('prom_records', 'client_id', deletions.promIds);
      if (op) childOps.push(op);
    }

    if (deletions?.checkInDates && deletions.checkInDates.length > 0) {
      const op = deleteIn('daily_check_ins', 'date_iso', deletions.checkInDates);
      if (op) childOps.push(op);
    }

    const results = await Promise.all(childOps);
    const failed = results.find((r) => r.error !== null);
    if (failed?.error) {
      markSyncPending();
      return { ok: false, error: failed.error.message };
    }
    clearSyncPending();
    return { ok: true };
  } catch (err) {
    markSyncPending();
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Cloud sync failed.',
    };
  }
}
