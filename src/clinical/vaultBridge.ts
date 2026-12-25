/**
 * Runtime-aware Tauri v2 encrypted vault bridge (`crates/kinesis-vault` / `kinesis-rx` / `kinesis-fhir`).
 * Dispatches directly to typed `tauri-specta` IPC commands inside Tauri desktop/mobile,
 * and falls back cleanly to exact-parity browser helpers when running in standalone web preview.
 */

import { commands, type ProfileDto, type VaultStatusDto } from '../bindings';
import type { RepSummary } from '../demo/types';
import {
  adaptSilbernagelDose,
  buildFhirBundlePreview,
  buildSoapReportHtmlPreview,
  isTauriRuntime,
  type ClinicalStoreState,
  type DailyDose,
  type DoseDecision,
  type SilbernagelZone,
  type StoredPromRecord,
  type StoredSession,
} from './clinicalLogic';

export interface VaultBootstrapState {
  runtime: 'tauri' | 'browser';
  status: VaultStatusDto | null;
  profiles: ProfileDto[];
  locked: boolean;
  error: string | null;
}

export interface PinUnlockResult {
  authenticated: boolean;
  lockedRetryAfterS: number | null;
  error: string | null;
}

function normalizeZone(raw: string): SilbernagelZone {
  const lower = raw.toLowerCase();
  if (lower === 'red') return 'red';
  if (lower === 'amber') return 'amber';
  return 'green';
}

export async function getVaultBootstrapState(): Promise<VaultBootstrapState> {
  if (!isTauriRuntime()) {
    return {
      runtime: 'browser',
      status: null,
      profiles: [],
      locked: false,
      error: null,
    };
  }

  try {
    const [status, profiles] = await Promise.all([
      commands.vaultStatus(),
      commands.listProfiles(),
    ]);
    const needsPin = profiles.some((p) => p.has_pin);
    return {
      runtime: 'tauri',
      status,
      profiles,
      locked: needsPin,
      error: null,
    };
  } catch (err) {
    return {
      runtime: 'tauri',
      status: null,
      profiles: [],
      locked: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function createVaultProfile(params: {
  displayName: string;
  pin?: string | null;
  accessibilityPreset?: string;
}): Promise<ProfileDto | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await commands.createProfile({
      display_name: params.displayName.trim() || 'My Profile',
      pin: params.pin && params.pin.trim() ? params.pin.trim() : null,
      accessibility_preset: params.accessibilityPreset ?? 'light',
      consent_flags_json: JSON.stringify({ biometricOptIn: false }),
      created_at: new Date().toISOString(),
    });
  } catch {
    return null;
  }
}

export async function unlockVaultProfile(
  profileId: string,
  pin: string | null,
): Promise<PinUnlockResult> {
  if (!isTauriRuntime()) {
    return { authenticated: true, lockedRetryAfterS: null, error: null };
  }
  try {
    const res = await commands.authenticatePin(profileId, pin);
    return {
      authenticated: res.authenticated,
      lockedRetryAfterS: res.locked_retry_after_s ?? null,
      error: null,
    };
  } catch (err) {
    return {
      authenticated: false,
      lockedRetryAfterS: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function syncSessionToVault(
  profileId: string | null,
  session: StoredSession,
  reps: ReadonlyArray<RepSummary> = [],
): Promise<string | null> {
  if (!isTauriRuntime() || !profileId) return null;
  try {
    const startedAt = `${session.dateIso}T12:00:00Z`;
    return await commands.recordSession({
      profile_id: profileId,
      protocol_id: session.protocolId,
      started_at: startedAt,
      ended_at: startedAt,
      day_index: null,
      mean_rom_deg: session.meanRomDeg,
      peak_rom_deg: session.peakRomDeg,
      rep_count: session.repCount,
      mean_ldlj: session.meanLdlj,
      mean_lsi_pct: session.meanLsiPct,
      mean_dtw_score: null,
      mean_confidence: session.meanConfidence ?? null,
      pre_screen_json: JSON.stringify({ cleared: true }),
      post_nprs: session.postPain010,
      post_rpe: session.postRpe110,
      device_tier: 'lite',
      reps: reps.map((r) => ({
        rep_index: r.rep_index,
        peak_rom_deg: r.peak_rom_deg,
        hold_ms: Math.round(r.hold_ms),
        hold_sd_deg: r.hold_sd_deg,
        ldlj_smoothness: r.ldlj_smoothness,
        lsi_pct: r.lsi_pct,
        dtw_score: r.trajectory_quality.quality_score_0_100,
        compensations: r.compensations.map(String),
        target_rom_used_deg: r.target_rom_used_deg,
        hold_met: r.hold_met,
        ldlj_concentric: r.ldlj_concentric,
        ldlj_eccentric: r.ldlj_eccentric,
        tempo_score: r.trajectory_quality.tempo_score_0_100,
      })),
      safety_events: [],
      fine_motor_metrics: [],
    });
  } catch {
    return null;
  }
}

export async function syncPromToVault(
  profileId: string | null,
  prom: StoredPromRecord,
): Promise<string | null> {
  if (!isTauriRuntime() || !profileId) return null;
  try {
    return await commands.recordProm({
      profile_id: profileId,
      prom_kind: prom.kind,
      recorded_at: `${prom.dateIso}T12:00:00Z`,
      score: prom.score,
      payload_json: JSON.stringify({ summary: prom.summary }),
    });
  } catch {
    return null;
  }
}

export async function adaptDoseNativeOrLocal(
  current: DailyDose,
  postPain010: number,
  nextDayFlare: boolean,
  restingPainTrendRising: boolean,
  avgRomDeg: number,
  clinicianCeilingDeg: number,
): Promise<DoseDecision> {
  if (!isTauriRuntime()) {
    return adaptSilbernagelDose(
      current,
      postPain010,
      nextDayFlare,
      restingPainTrendRising,
      avgRomDeg,
      clinicianCeilingDeg,
    );
  }
  try {
    const res = await commands.adaptSilbernagelDose({
      protocol_id: current.protocolId,
      target_rom_deg: current.targetRomDeg,
      sets: current.sets,
      reps_per_set: current.repsPerSet,
      hold_ms: current.holdMs,
      rest_between_sets_s: current.restBetweenSetsS,
      consecutive_flares: current.consecutiveFlares,
      consecutive_green: current.consecutiveGreen,
      post_pain_0_10: postPain010,
      next_day_flare: nextDayFlare,
      resting_pain_trend_rising: restingPainTrendRising,
      avg_rom_deg: avgRomDeg,
      clinician_ceiling_deg: clinicianCeilingDeg,
    });
    return {
      zone: normalizeZone(res.zone),
      nextDose: {
        ...current,
        targetRomDeg: res.next_target_rom_deg ?? current.targetRomDeg,
        sets: res.next_sets,
        repsPerSet: res.next_reps_per_set,
        restBetweenSetsS: res.next_rest_between_sets_s,
        consecutiveFlares: res.next_consecutive_flares,
        consecutiveGreen: res.next_consecutive_green,
      },
      activeAssistedFallback: res.active_assisted_fallback,
      notifyClinician: res.notify_clinician,
      rationale: res.rationale,
    };
  } catch {
    return adaptSilbernagelDose(
      current,
      postPain010,
      nextDayFlare,
      restingPainTrendRising,
      avgRomDeg,
      clinicianCeilingDeg,
    );
  }
}

export async function generateClinicalSoapHtml(
  store: ClinicalStoreState,
  protocolId: string,
  protocolName: string,
  mdc95: number,
  notes: string,
): Promise<string> {
  if (isTauriRuntime() && store.activeProfileId) {
    try {
      return await commands.generateSoapReportHtml({
        profile_id: store.activeProfileId,
        protocol_id: protocolId,
        generated_at_iso: new Date().toISOString().slice(0, 10),
        clinician_notes: notes,
      });
    } catch {
      // Fallback to XSS-escaped local preview renderer
    }
  }
  return buildSoapReportHtmlPreview(store, protocolName, mdc95, notes);
}

export async function generateClinicalFhirBundle(
  store: ClinicalStoreState,
  protocolId: string,
  protocolName: string,
  loincCode: string,
): Promise<string> {
  if (isTauriRuntime() && store.activeProfileId) {
    try {
      return await commands.generateFhirBundle({
        profile_id: store.activeProfileId,
        protocol_id: protocolId,
        generated_at_iso: new Date().toISOString().slice(0, 10),
        clinician_notes: '',
      });
    } catch {
      // Fallback to local FHIR R4 bundle generator
    }
  }
  return buildFhirBundlePreview(store, protocolId, protocolName, loincCode);
}

export async function verifyVaultAuditChain(): Promise<number | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await commands.verifyAuditChain();
  } catch {
    return null;
  }
}
