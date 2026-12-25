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

/**
 * Fetches the authenticated user's synced profile, workout sessions, daily check-ins,
 * and PROM records from Supabase Postgres. Returns `null` if no profile row exists yet.
 */
export async function fetchCloudAccountState(
  client: SupabaseClient,
  userId: string,
  fallbackDisplayName = 'My Profile',
): Promise<HydratedCloudState | null> {
  const [profileRes, sessionsRes, checkInsRes, promsRes] = await Promise.all([
    client
      .from('user_profiles')
      .select(
        'user_id, display_name, care_mode, focus_protocol_id, preferred_posture, onboarding_completed, current_dose, appointment, rhythm, last_daily_dose_adjustment, app_preferences',
      )
      .eq('user_id', userId)
      .maybeSingle<UserProfileRow>(),
    client
      .from('workout_sessions')
      .select(
        'client_id, date_iso, protocol_id, protocol_name, mean_rom_deg, peak_rom_deg, rep_count, mean_ldlj, mean_lsi_pct, mean_confidence, estimated_error_deg, post_pain_0_10, post_rpe_1_10, zone, next_day_flare, resting_pain_trend_rising',
      )
      .eq('user_id', userId)
      .order('date_iso', { ascending: true }),
    client
      .from('daily_check_ins')
      .select(
        'date_iso, pain_0_10, stiffness_or_flare, red_flag_warning, recommendation, took_rest_day, note',
      )
      .eq('user_id', userId)
      .order('date_iso', { ascending: true }),
    client
      .from('prom_records')
      .select('client_id, kind, date_iso, score, summary')
      .eq('user_id', userId)
      .order('date_iso', { ascending: true }),
  ]);

  if (profileRes.error) throw profileRes.error;
  if (sessionsRes.error) throw sessionsRes.error;
  if (checkInsRes.error) throw checkInsRes.error;
  if (promsRes.error) throw promsRes.error;

  const profile = profileRes.data;
  if (!profile) return null;

  const todayIso = new Date().toISOString().slice(0, 10);
  const rawDose = profile.current_dose ?? {};
  const currentDose: DailyDose = {
    protocolId:
      typeof rawDose.protocolId === 'string' && rawDose.protocolId
        ? rawDose.protocolId
        : profile.focus_protocol_id || 'ortho_shoulder_abduction',
    targetRomDeg:
      typeof rawDose.targetRomDeg === 'number' && Number.isFinite(rawDose.targetRomDeg)
        ? rawDose.targetRomDeg
        : 112,
    sets:
      typeof rawDose.sets === 'number' && Number.isFinite(rawDose.sets) ? rawDose.sets : 3,
    repsPerSet:
      typeof rawDose.repsPerSet === 'number' && Number.isFinite(rawDose.repsPerSet)
        ? rawDose.repsPerSet
        : 10,
    holdMs:
      typeof rawDose.holdMs === 'number' && Number.isFinite(rawDose.holdMs)
        ? rawDose.holdMs
        : 1500,
    restBetweenSetsS:
      typeof rawDose.restBetweenSetsS === 'number' && Number.isFinite(rawDose.restBetweenSetsS)
        ? rawDose.restBetweenSetsS
        : 45,
    consecutiveFlares:
      typeof rawDose.consecutiveFlares === 'number' ? rawDose.consecutiveFlares : 0,
    consecutiveGreen:
      typeof rawDose.consecutiveGreen === 'number' ? rawDose.consecutiveGreen : 0,
  };

  const sessions: StoredSession[] = ((sessionsRes.data ?? []) as WorkoutSessionRow[]).map(
    (row) => ({
      id: row.client_id,
      dateIso: String(row.date_iso).slice(0, 10),
      protocolId: row.protocol_id,
      protocolName: row.protocol_name,
      meanRomDeg: Number(row.mean_rom_deg) || 0,
      peakRomDeg: Number(row.peak_rom_deg) || 0,
      repCount: Number(row.rep_count) || 0,
      meanLdlj: row.mean_ldlj ?? null,
      meanLsiPct: row.mean_lsi_pct ?? null,
      meanConfidence: row.mean_confidence ?? null,
      estimatedErrorDeg: row.estimated_error_deg ?? null,
      postPain010: Number(row.post_pain_0_10) || 0,
      postRpe110: Number(row.post_rpe_1_10) || 1,
      zone: row.zone,
      nextDayFlare: Boolean(row.next_day_flare),
      restingPainTrendRising: Boolean(row.resting_pain_trend_rising),
    }),
  );

  const dailyCheckIns: DailyCheckInRecord[] = (
    (checkInsRes.data ?? []) as DailyCheckInRow[]
  ).map((row) => ({
    id: `chk-${String(row.date_iso).slice(0, 10)}`,
    dateIso: String(row.date_iso).slice(0, 10),
    pain010: Number(row.pain_0_10) || 0,
    stiffnessOrFlare: Boolean(row.stiffness_or_flare),
    redFlagWarning: Boolean(row.red_flag_warning),
    recommendation: row.recommendation,
    tookRestDay: Boolean(row.took_rest_day),
    note: row.note ?? '',
  }));

  const proms: StoredPromRecord[] = ((promsRes.data ?? []) as PromRecordRow[]).map((row) => ({
    id: row.client_id,
    kind: row.kind,
    dateIso: String(row.date_iso).slice(0, 10),
    score: Number(row.score) || 0,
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
    biometricConsentOptIn: false,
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
 * Idempotently upserts the authenticated user's structured clinical state to Supabase Postgres.
 * Never transmits camera frames, audio, or raw pose landmarks.
 */
export async function pushCloudAccountState(
  client: SupabaseClient,
  userId: string,
  store: ClinicalStoreState,
  appPreferences?: Partial<AppSettings>,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const profilePayload = {
      user_id: userId,
      display_name: store.profileDisplayName.trim() || 'My Profile',
      care_mode: store.careMode,
      focus_protocol_id: store.currentDose.protocolId,
      preferred_posture: store.preferredPosture,
      onboarding_completed: store.onboardingCompleted,
      current_dose: store.currentDose,
      appointment: store.appointment,
      rhythm: store.rhythm,
      last_daily_dose_adjustment: store.lastDailyDoseAdjustment,
      ...(appPreferences ? { app_preferences: appPreferences } : {}),
    };

    const profilePromise = client
      .from('user_profiles')
      .upsert(profilePayload, { onConflict: 'user_id' });

    const ops: Array<PromiseLike<{ error: { message: string } | null }>> = [profilePromise];

    if (store.sessions.length > 0) {
      const rows = store.sessions.map((s) => ({
        client_id: s.id,
        user_id: userId,
        date_iso: s.dateIso,
        protocol_id: s.protocolId,
        protocol_name: s.protocolName,
        mean_rom_deg: s.meanRomDeg,
        peak_rom_deg: s.peakRomDeg,
        rep_count: Math.max(0, Math.round(s.repCount)),
        mean_ldlj: s.meanLdlj,
        mean_lsi_pct: s.meanLsiPct,
        mean_confidence: s.meanConfidence ?? null,
        estimated_error_deg: s.estimatedErrorDeg ?? null,
        post_pain_0_10: Math.max(0, Math.min(10, Math.round(s.postPain010))),
        post_rpe_1_10: Math.max(1, Math.min(10, Math.round(s.postRpe110))),
        zone: s.zone,
        next_day_flare: Boolean(s.nextDayFlare),
        resting_pain_trend_rising: Boolean(s.restingPainTrendRising),
      }));
      ops.push(
        client
          .from('workout_sessions')
          .upsert(rows, { onConflict: 'user_id,client_id' }),
      );
    }

    if (store.dailyCheckIns.length > 0) {
      const rows = store.dailyCheckIns.map((c) => ({
        user_id: userId,
        date_iso: c.dateIso,
        pain_0_10: Math.max(0, Math.min(10, Math.round(c.pain010))),
        stiffness_or_flare: Boolean(c.stiffnessOrFlare),
        red_flag_warning: Boolean(c.redFlagWarning),
        recommendation: c.recommendation,
        took_rest_day: Boolean(c.tookRestDay),
        note: c.note ?? '',
      }));
      ops.push(
        client
          .from('daily_check_ins')
          .upsert(rows, { onConflict: 'user_id,date_iso' }),
      );
    }

    if (store.proms.length > 0) {
      const rows = store.proms.map((p) => ({
        client_id: p.id,
        user_id: userId,
        kind: p.kind,
        date_iso: p.dateIso,
        score: p.score,
        summary: p.summary ?? '',
      }));
      ops.push(
        client
          .from('prom_records')
          .upsert(rows, { onConflict: 'user_id,client_id' }),
      );
    }

    const results = await Promise.all(ops);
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
