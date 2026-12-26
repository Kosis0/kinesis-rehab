import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { fetchCloudAccountState, pushCloudAccountState } from '../cloudSync';
import { mapAuthErrorMessage } from '../supabaseClient';
import { createFreshUserStore } from '../../clinical/clinicalLogic';

describe('supabaseClient & cloudSync', () => {
  it('maps raw auth errors into calm plain-English messages', () => {
    expect(mapAuthErrorMessage({ message: 'Invalid login credentials' })).toMatch(/does not match/i);
    expect(mapAuthErrorMessage({ message: 'User already registered' })).toMatch(/unable to create an account/i);
    expect(mapAuthErrorMessage({ message: 'Email not confirmed' })).toMatch(/confirm your email/i);
    expect(mapAuthErrorMessage({ message: 'Failed to fetch' })).toMatch(/internet connection/i);
    expect(mapAuthErrorMessage({ message: 'rate limit exceeded' })).toMatch(/wait a moment/i);
    expect(mapAuthErrorMessage({ message: 'Token has expired' })).toMatch(/expired/i);
  });

  it('returns null when user has no cloud profile row yet', async () => {
    const client = {
      from: (table: string) => {
        if (table === 'user_profiles') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({ data: [], error: null }),
            }),
          }),
        };
      },
    } as unknown as SupabaseClient;

    const result = await fetchCloudAccountState(client, 'user-1', 'Alex');
    expect(result).toBeNull();
  });

  it('hydrates ClinicalStoreState cleanly from Postgres rows', async () => {
    const client = {
      from: (table: string) => {
        if (table === 'user_profiles') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    user_id: 'user-1',
                    display_name: 'Alex',
                    care_mode: 'between_visits',
                    focus_protocol_id: 'ortho_shoulder_abduction',
                    preferred_posture: 'seated_desk',
                    onboarding_completed: true,
                    current_dose: {
                      protocolId: 'ortho_shoulder_abduction',
                      targetRomDeg: 118,
                      sets: 3,
                      repsPerSet: 10,
                      holdMs: 1500,
                      restBetweenSetsS: 45,
                      consecutiveFlares: 0,
                      consecutiveGreen: 3,
                    },
                    appointment: {
                      nextVisitDateIso: '2027-01-05',
                      clinicianName: 'Dr. Rivera',
                      notes: [],
                    },
                    rhythm: [],
                    last_daily_dose_adjustment: null,
                    app_preferences: { voiceVerbosity: 'minimal' },
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'workout_sessions') {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      client_id: 'sess-100',
                      date_iso: '2026-12-24',
                      protocol_id: 'ortho_shoulder_abduction',
                      protocol_name: 'Side Arm Raise',
                      mean_rom_deg: 110,
                      peak_rom_deg: 118,
                      rep_count: 10,
                      mean_ldlj: -7.1,
                      mean_lsi_pct: 91.2,
                      mean_confidence: 0.92,
                      estimated_error_deg: 2.1,
                      post_pain_0_10: 2,
                      post_rpe_1_10: 4,
                      zone: 'green',
                      next_day_flare: false,
                      resting_pain_trend_rising: false,
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'daily_check_ins') {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      date_iso: '2026-12-25',
                      pain_0_10: 1,
                      stiffness_or_flare: false,
                      red_flag_warning: false,
                      recommendation: 'full_session',
                      took_rest_day: false,
                      note: 'Feeling steady',
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [
                  {
                    client_id: 'prom-1',
                    kind: 'PSFS',
                    date_iso: '2026-12-20',
                    score: 6.5,
                    summary: 'Reach shelf',
                  },
                ],
                error: null,
              }),
            }),
          }),
        };
      },
    } as unknown as SupabaseClient;

    const hydrated = await fetchCloudAccountState(client, 'user-1', 'Fallback');
    expect(hydrated).not.toBeNull();
    expect(hydrated!.store.usingSampleData).toBe(false);
    expect(hydrated!.store.profileDisplayName).toBe('Alex');
    expect(hydrated!.store.careMode).toBe('between_visits');
    expect(hydrated!.store.sessions).toHaveLength(1);
    expect(hydrated!.store.sessions[0]!.id).toBe('sess-100');
    expect(hydrated!.store.dailyCheckIns).toHaveLength(1);
    expect(hydrated!.store.proms).toHaveLength(1);
    expect(hydrated!.appPreferences?.voiceVerbosity).toBe('minimal');
  });

  it('idempotently upserts profile, sessions, check-ins, and PROMs', async () => {
    const upserts = new Map<string, { payload: unknown; opts: unknown }>();
    const client = {
      from: (table: string) => ({
        upsert: vi.fn(async (payload: unknown, opts: unknown) => {
          upserts.set(table, { payload, opts });
          return { error: null };
        }),
      }),
    } as unknown as SupabaseClient;

    const store = createFreshUserStore({
      displayName: 'Alex',
      focusProtocolId: 'ortho_shoulder_abduction',
      careMode: 'self_guided',
      preferredPosture: 'auto',
      baselinePain: 2,
      psfsActivity: 'Carry groceries',
      psfsScore: 6,
      todayIso: '2026-12-25',
    });
    store.sessions.push({
      id: 'sess-1',
      dateIso: '2026-12-25',
      protocolId: 'ortho_shoulder_abduction',
      protocolName: 'Side Arm Raise',
      meanRomDeg: 105,
      peakRomDeg: 112,
      repCount: 10,
      meanLdlj: null,
      meanLsiPct: null,
      postPain010: 2,
      postRpe110: 4,
      zone: 'green',
      nextDayFlare: false,
      restingPainTrendRising: false,
    });

    const res = await pushCloudAccountState(client, 'user-1', store);
    expect(res.ok).toBe(true);
    expect(upserts.has('user_profiles')).toBe(true);
    expect(upserts.has('workout_sessions')).toBe(true);
    expect(upserts.has('daily_check_ins')).toBe(true);
    expect(upserts.has('prom_records')).toBe(true);
    expect(upserts.get('user_profiles')?.opts).toEqual({ onConflict: 'user_id' });
    expect(upserts.get('workout_sessions')?.opts).toEqual({ onConflict: 'user_id,client_id' });
    expect(upserts.get('daily_check_ins')?.opts).toEqual({ onConflict: 'user_id,date_iso' });
    expect(upserts.get('prom_records')?.opts).toEqual({ onConflict: 'user_id,client_id' });
  });

  it('merges offline local records with cloud state without wiping unsynced workouts', async () => {
    const { mergeLocalAndCloudState } = await import('../cloudSync');
    const base = createFreshUserStore({
      displayName: 'Alex',
      focusProtocolId: 'ortho_shoulder_abduction',
      careMode: 'self_guided',
      preferredPosture: 'auto',
      baselinePain: 2,
      psfsActivity: 'Reach',
      psfsScore: 6,
      todayIso: '2026-12-25',
    });
    const cloud = {
      ...base,
      sessions: [
        {
          id: 'sess-cloud',
          dateIso: '2026-12-24',
          protocolId: 'ortho_shoulder_abduction',
          protocolName: 'Side Arm Raise',
          meanRomDeg: 100,
          peakRomDeg: 108,
          repCount: 10,
          meanLdlj: -7.0,
          meanLsiPct: null,
          postPain010: 2,
          postRpe110: 4,
          zone: 'green' as const,
          nextDayFlare: false,
          restingPainTrendRising: false,
        },
      ],
    };
    const local = {
      ...base,
      sessions: [
        {
          id: 'sess-offline',
          dateIso: '2026-12-25',
          protocolId: 'ortho_shoulder_abduction',
          protocolName: 'Side Arm Raise',
          meanRomDeg: 106,
          peakRomDeg: 112,
          repCount: 10,
          meanLdlj: -6.8,
          meanLsiPct: null,
          postPain010: 1,
          postRpe110: 3,
          zone: 'green' as const,
          nextDayFlare: false,
          restingPainTrendRising: false,
        },
      ],
    };
    const merged = mergeLocalAndCloudState(local, cloud);
    expect(merged.sessions.map((s) => s.id)).toEqual(['sess-cloud', 'sess-offline']);
  });

  it('sanitizes NaN/Infinity and propagates explicit deletions on push', async () => {
    const deleted: Array<{ table: string; ids: readonly string[] }> = [];
    let pushedSession: Record<string, unknown> | undefined;
    const client = {
      from: (table: string) => ({
        upsert: vi.fn(async (payload: unknown) => {
          if (table === 'workout_sessions' && Array.isArray(payload)) {
            pushedSession = payload[0] as Record<string, unknown>;
          }
          return { error: null };
        }),
        delete: () => ({
          eq: () => ({
            in: async (_col: string, vals: readonly string[]) => {
              deleted.push({ table, ids: vals });
              return { error: null };
            },
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const store = createFreshUserStore({
      displayName: 'Alex',
      focusProtocolId: 'ortho_shoulder_abduction',
      careMode: 'self_guided',
      preferredPosture: 'auto',
      baselinePain: 2,
      psfsActivity: 'Reach',
      psfsScore: 6,
      todayIso: '2026-12-25',
    });
    store.sessions.push({
      id: 'sess-nan',
      dateIso: '2026-12-25',
      protocolId: 'ortho_shoulder_abduction',
      protocolName: 'Side Arm Raise',
      meanRomDeg: Number.NaN,
      peakRomDeg: Number.POSITIVE_INFINITY,
      repCount: 8,
      meanLdlj: Number.NaN,
      meanLsiPct: 90,
      postPain010: 2,
      postRpe110: 4,
      zone: 'green',
      nextDayFlare: false,
      restingPainTrendRising: false,
    });

    const res = await pushCloudAccountState(client, 'user-1', store, undefined, {
      sessionIds: ['sess-removed'],
      promIds: ['prom-removed'],
    });
    expect(res.ok).toBe(true);
    const sessionRow = pushedSession as unknown as Record<string, unknown>;
    expect(sessionRow.mean_rom_deg).toBe(0);
    expect(sessionRow.peak_rom_deg).toBe(0);
    expect(sessionRow.mean_ldlj).toBeNull();
    expect(deleted).toEqual([
      { table: 'workout_sessions', ids: ['sess-removed'] },
      { table: 'prom_records', ids: ['prom-removed'] },
    ]);
  });
});
