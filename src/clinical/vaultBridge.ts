/**
 * Runtime-aware Tauri v2 encrypted vault bridge (`crates/kinesis-vault` / `kinesis-rx` / `kinesis-fhir`).
 * Dispatches directly to typed `tauri-specta` IPC commands inside Tauri desktop/mobile,
 * and falls back cleanly to exact-parity browser helpers when running in standalone web preview.
 */

import {
  commands,
  type PrescriptionDto_Serialize,
  type ProfileDto,
  type TrustedClinicianDto_Serialize,
  type VaultStatusDto,
} from '../bindings';
import { findProtocol } from '../demo/protocols';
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
import { parsePrescriptionPayload, verifyPrescription } from './prescriptionCrypto';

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
      // Fail closed on vault bootstrap error so locked profiles cannot be bypassed.
      locked: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function lockVault(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await commands.lockVault();
  } catch {
    // Best effort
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
    if (pin === null) {
      await commands.selectUnprotectedProfile(profileId);
      return {
        authenticated: true,
        lockedRetryAfterS: null,
        error: null,
      };
    }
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

export async function selectUnprotectedVaultProfile(
  profileId: string,
): Promise<ProfileDto | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await commands.selectUnprotectedProfile(profileId);
  } catch {
    return null;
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
    const parsedDay = Date.parse(startedAt);
    const dayIndex = Number.isFinite(parsedDay) ? Math.floor(parsedDay / 86_400_000) : 0;
    const meanConfidence =
      typeof session.meanConfidence === 'number' && Number.isFinite(session.meanConfidence)
        ? Math.max(0, Math.min(1, session.meanConfidence))
        : 1.0;
    return await commands.recordSession({
      profile_id: profileId,
      protocol_id: session.protocolId,
      started_at: startedAt,
      ended_at: startedAt,
      day_index: dayIndex,
      mean_rom_deg: Number.isFinite(session.meanRomDeg) ? session.meanRomDeg : 0,
      peak_rom_deg: Number.isFinite(session.peakRomDeg) ? session.peakRomDeg : 0,
      rep_count: Math.max(0, Math.round(session.repCount)),
      mean_ldlj:
        typeof session.meanLdlj === 'number' && Number.isFinite(session.meanLdlj)
          ? session.meanLdlj
          : null,
      mean_lsi_pct:
        typeof session.meanLsiPct === 'number' && Number.isFinite(session.meanLsiPct)
          ? session.meanLsiPct
          : null,
      mean_dtw_score: null,
      mean_confidence: meanConfidence,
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
  } catch (err) {
    console.error('[vaultBridge] syncSessionToVault failed:', err);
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
  const vaultProfileId = store.vaultProfileId ?? store.activeProfileId;
  if (isTauriRuntime() && vaultProfileId) {
    try {
      return await commands.generateSoapReportHtml({
        profile_id: vaultProfileId,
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
  const vaultProfileId = store.vaultProfileId ?? store.activeProfileId;
  if (isTauriRuntime() && vaultProfileId) {
    try {
      return await commands.generateFhirBundle({
        profile_id: vaultProfileId,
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

export async function hydrateStoreFromVault(
  profileId: string,
  baseStore: ClinicalStoreState,
): Promise<ClinicalStoreState> {
  if (!isTauriRuntime() || !profileId) return baseStore;
  try {
    const [sessions, prescriptions, proms] = await Promise.all([
      commands.listSessions(profileId, null),
      commands.listPrescriptions(profileId),
      commands.listProms(profileId),
    ]);

    let nextStore: ClinicalStoreState = {
      ...baseStore,
      vaultProfileId: profileId,
      activeProfileId: baseStore.activeProfileId ?? profileId,
    };

    if (proms.length > 0) {
      const mappedProms: StoredPromRecord[] = proms
        .filter(
          (p) =>
            p.prom_kind === 'PSFS' ||
            p.prom_kind === 'QuickDASH' ||
            p.prom_kind === 'KOOS-JR' ||
            p.prom_kind === 'NDI',
        )
        .map((p) => {
          let summary = '';
          try {
            const parsed = JSON.parse(p.payload_json) as { summary?: unknown };
            if (typeof parsed.summary === 'string') summary = parsed.summary;
          } catch {
            // Keep empty summary if payload is non-JSON
          }
          return {
            id: p.id,
            kind: p.prom_kind as StoredPromRecord['kind'],
            dateIso: p.recorded_at.slice(0, 10),
            score: typeof p.score === 'number' && Number.isFinite(p.score) ? p.score : 0,
            summary,
          };
        });
      if (mappedProms.length > 0) {
        nextStore = {
          ...nextStore,
          proms: mappedProms,
          usingSampleData: false,
        };
      }
    }

    if (sessions.length > 0) {
      const mapped: StoredSession[] = sessions.map((s) => {
        const pain = typeof s.post_nprs === 'number' && Number.isFinite(s.post_nprs) ? s.post_nprs : 0;
        const rpe = typeof s.post_rpe === 'number' && Number.isFinite(s.post_rpe) ? s.post_rpe : 1;
        const zone: SilbernagelZone = pain >= 6 ? 'red' : pain >= 3 ? 'amber' : 'green';
        return {
          id: s.id,
          dateIso: s.started_at.slice(0, 10),
          protocolId: s.protocol_id,
          protocolName: findProtocol(s.protocol_id).meta.name,
          meanRomDeg: s.mean_rom_deg ?? 0,
          peakRomDeg: s.peak_rom_deg ?? 0,
          repCount: s.rep_count,
          meanLdlj: s.mean_ldlj,
          meanLsiPct: s.mean_lsi_pct,
          postPain010: pain,
          postRpe110: rpe,
          zone,
          nextDayFlare: false,
          restingPainTrendRising: false,
          meanConfidence: s.mean_confidence ?? undefined,
        };
      });
      nextStore = {
        ...nextStore,
        sessions: mapped,
        usingSampleData: false,
      };
    }

    const nowIso = new Date().toISOString();
    const activeRx = [...prescriptions]
      .filter((p) => !p.revoked_at && (!p.expires_at_iso || p.expires_at_iso > nowIso))
      .sort((a, b) => b.imported_at.localeCompare(a.imported_at))[0];
    if (activeRx) {
      const parsed = parsePrescriptionPayload(activeRx.payload_json);
      const item = parsed?.items[0];
      if (item) {
        nextStore = {
          ...nextStore,
          usingSampleData: false,
          currentDose: {
            ...nextStore.currentDose,
            protocolId: item.protocol_id,
            targetRomDeg: item.target_rom_deg,
            sets: item.sets,
            repsPerSet: item.reps_per_set,
            holdMs: item.hold_ms,
          },
        };
      }
    }

    return nextStore;
  } catch {
    return baseStore;
  }
}

export async function exportEncryptedVaultBackup(
  passphrase: string,
): Promise<{ ok: boolean; b64?: string; error?: string }> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      error: 'Encrypted vault backups are available in the Tauri desktop/mobile app.',
    };
  }
  if (!passphrase || passphrase.length < 12) {
    return { ok: false, error: 'Use a passphrase of at least 12 characters.' };
  }
  try {
    const b64 = await commands.exportEncryptedBackupB64(passphrase);
    return { ok: true, b64 };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function changeVaultPin(
  profileId: string,
  currentPin: string | null,
  newPin: string | null,
): Promise<{ ok: boolean; error?: string }> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      error: 'PIN management is available in the Tauri desktop/mobile app.',
    };
  }
  try {
    await commands.changePin({
      profile_id: profileId,
      current_pin: currentPin && currentPin.trim() ? currentPin.trim() : null,
      new_pin: newPin && newPin.trim() ? newPin.trim() : null,
      now_iso: new Date().toISOString(),
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function rotateVaultEncryptionKey(): Promise<{ ok: boolean; error?: string }> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      error: 'DEK key rotation is available in the Tauri desktop/mobile app.',
    };
  }
  try {
    await commands.rotateVaultDek(new Date().toISOString());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function trustVaultClinicianKey(
  label: string,
  publicKeyB64: string,
): Promise<{ ok: boolean; fingerprint?: string; error?: string }> {
  if (!isTauriRuntime()) {
    return { ok: true };
  }
  try {
    const fingerprint = await commands.trustClinicianKey(
      label.trim() || 'Trusted Clinician',
      publicKeyB64.trim(),
      new Date().toISOString(),
    );
    return { ok: true, fingerprint };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function listVaultTrustedClinicians(): Promise<TrustedClinicianDto_Serialize[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await commands.listTrustedClinicians();
  } catch {
    return [];
  }
}

export async function importSignedPrescription(
  profileId: string | null,
  prescriptionJson: string,
  strictTrust: boolean = false,
): Promise<{
  ok: boolean;
  id?: string;
  clinicianTrusted?: boolean;
  fingerprint?: string;
  error?: string;
}> {
  if (isTauriRuntime() && profileId) {
    try {
      const res = await commands.importPrescription(
        profileId,
        prescriptionJson,
        new Date().toISOString(),
        strictTrust,
      );
      return {
        ok: true,
        id: res.id,
        clinicianTrusted: res.clinician_trusted,
        fingerprint: res.key_fingerprint,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  const parsed = parsePrescriptionPayload(prescriptionJson);
  if (!parsed) {
    return { ok: false, error: 'Invalid prescription JSON format.' };
  }
  const verified = await verifyPrescription(parsed);
  if (!verified.valid) {
    return {
      ok: false,
      fingerprint: verified.fingerprint,
      error: verified.reason ?? 'Signature verification failed.',
    };
  }
  return {
    ok: true,
    id: `local-rx-${Date.now()}`,
    clinicianTrusted: false,
    fingerprint: verified.fingerprint,
  };
}

export async function listVaultPrescriptions(
  profileId: string | null,
): Promise<PrescriptionDto_Serialize[]> {
  if (!isTauriRuntime() || !profileId) return [];
  try {
    return await commands.listPrescriptions(profileId);
  } catch {
    return [];
  }
}

export async function revokeVaultPrescription(
  profileId: string | null,
  prescriptionId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!isTauriRuntime() || !profileId) return { ok: true };
  try {
    await commands.revokePrescription(profileId, prescriptionId, new Date().toISOString());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
