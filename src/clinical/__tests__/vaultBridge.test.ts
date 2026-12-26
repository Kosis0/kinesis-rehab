import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
}));

import { loadClinicalStore } from '../clinicalLogic';
import {
  generateClinicianKeypair,
  signPrescription,
} from '../prescriptionCrypto';
import {
  adaptDoseNativeOrLocal,
  changeVaultPin,
  createVaultProfile,
  exportEncryptedVaultBackup,
  generateClinicalFhirBundle,
  generateClinicalSoapHtml,
  getVaultBootstrapState,
  hydrateStoreFromVault,
  importSignedPrescription,
  rotateVaultEncryptionKey,
  syncPromToVault,
  syncSessionToVault,
  trustVaultClinicianKey,
  unlockVaultProfile,
  verifyVaultAuditChain,
} from '../vaultBridge';

function setTauriWindow(enabled: boolean): void {
  if (enabled) {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  } else {
    Reflect.deleteProperty(globalThis, 'window');
  }
}

describe('vaultBridge', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    setTauriWindow(false);
  });

  afterEach(() => {
    setTauriWindow(false);
  });

  it('falls back gracefully in browser runtime without calling Tauri IPC', async () => {
    const boot = await getVaultBootstrapState();
    expect(boot.runtime).toBe('browser');
    expect(boot.locked).toBe(false);
    expect(await createVaultProfile({ displayName: 'Alex' })).toBeNull();
    expect((await unlockVaultProfile('p1', '1234')).authenticated).toBe(true);
    expect(await verifyVaultAuditChain()).toBeNull();

    const store = loadClinicalStore();
    expect(await syncSessionToVault('p1', store.sessions[0]!)).toBeNull();
    expect(await syncPromToVault('p1', store.proms[0]!)).toBeNull();

    const dose = await adaptDoseNativeOrLocal(store.currentDose, 1, false, false, 110, 140);
    expect(dose.zone).toBe('green');

    const html = await generateClinicalSoapHtml(store, 'ortho_shoulder_abduction', 'Shoulder', 6, 'ok');
    expect(html).toContain('KINESIS Progress Summary');

    const fhir = JSON.parse(
      await generateClinicalFhirBundle(store, 'ortho_shoulder_abduction', 'Shoulder', '89842-2'),
    );
    expect(fhir.resourceType).toBe('Bundle');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('dispatches all persistence, dosing, auth, and export calls to typed Tauri IPC when inside Tauri', async () => {
    setTauriWindow(true);

    mockInvoke.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'vault_status':
          return { initialized: true, path: 'kinesis.kvault', encryption: 'KVLT v2', profile_count: 1, schema_version: 2, envelope_version: 2, epoch_seq: 1, has_backup: true };
        case 'list_profiles':
          return [{ id: 'prof-1', display_name: 'Alex', has_pin: true, biometric_enrolled: false, accessibility_preset: 'light', consent_flags_json: '{}', created_at: '2026-12-25T00:00:00Z' }];
        case 'create_profile':
          return { id: 'prof-2', display_name: 'Sam', has_pin: false, biometric_enrolled: false, accessibility_preset: 'light', consent_flags_json: '{}', created_at: '2026-12-25T00:00:00Z' };
        case 'authenticate_pin':
          return { authenticated: false, locked_retry_after_s: 30 };
        case 'record_session':
          return 'sess-vault-1';
        case 'record_prom':
          return 'prom-vault-1';
        case 'adapt_silbernagel_dose':
          return {
            zone: 'amber',
            next_target_rom_deg: 112,
            next_sets: 3,
            next_reps_per_set: 10,
            next_rest_between_sets_s: 60,
            next_consecutive_flares: 0,
            next_consecutive_green: 0,
            active_assisted_fallback: false,
            notify_clinician: false,
            rationale: 'Native Amber hold',
          };
        case 'generate_soap_report_html':
          return '<html><body>Native SOAP</body></html>';
        case 'generate_fhir_bundle':
          return '{"resourceType":"Bundle","entry":[]}';
        case 'verify_audit_chain':
          return 42;
        default:
          throw new Error(`Unexpected IPC command: ${cmd}`);
      }
    });

    const boot = await getVaultBootstrapState();
    expect(boot.runtime).toBe('tauri');
    expect(boot.locked).toBe(true);
    expect(boot.profiles[0]?.id).toBe('prof-1');

    const created = await createVaultProfile({ displayName: 'Sam' });
    expect(created?.id).toBe('prof-2');

    const unlock = await unlockVaultProfile('prof-1', '9999');
    expect(unlock.authenticated).toBe(false);
    expect(unlock.lockedRetryAfterS).toBe(30);

    const store = loadClinicalStore();
    store.activeProfileId = 'prof-1';
    expect(await syncSessionToVault('prof-1', store.sessions[0]!)).toBe('sess-vault-1');
    expect(await syncPromToVault('prof-1', store.proms[0]!)).toBe('prom-vault-1');

    const decision = await adaptDoseNativeOrLocal(store.currentDose, 4, false, false, 110, 140);
    expect(decision.zone).toBe('amber');
    expect(decision.rationale).toBe('Native Amber hold');

    expect(
      await generateClinicalSoapHtml(store, 'ortho_shoulder_abduction', 'Shoulder', 6, 'note'),
    ).toContain('Native SOAP');
    expect(
      await generateClinicalFhirBundle(store, 'ortho_shoulder_abduction', 'Shoulder', '89842-2'),
    ).toBe('{"resourceType":"Bundle","entry":[]}');
    expect(await verifyVaultAuditChain()).toBe(42);
  });

  it('hydrates sessions and active signed prescriptions from Tauri vault and verifies offline rx in browser', async () => {
    const kp = await generateClinicianKeypair();
    const signed = await signPrescription(
      {
        schema_version: 1,
        clinician_label: 'Dr. Rivera, PT',
        issued_at_iso: '2026-12-25T09:00:00.000Z',
        expires_at_iso: '2027-02-01T09:00:00.000Z',
        patient_alias: 'Alex',
        items: [
          {
            protocol_id: 'ortho_shoulder_flexion',
            target_rom_deg: 105,
            clinician_ceiling_deg: 120,
            sets: 4,
            reps_per_set: 8,
            hold_ms: 2000,
            days_per_week: 4,
            notes: 'Smooth control.',
          },
        ],
      },
      kp,
    );
    const rxJson = JSON.stringify(signed);

    // Browser verification fallback: never marks untrusted browser Rx as clinician-trusted.
    setTauriWindow(false);
    const browserImport = await importSignedPrescription(null, rxJson, false);
    expect(browserImport.ok).toBe(true);
    expect(browserImport.clinicianTrusted).toBe(false);
    expect(browserImport.fingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect((await exportEncryptedVaultBackup('short11char')).ok).toBe(false);

    // Tauri hydration + security commands
    setTauriWindow(true);
    mockInvoke.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'list_sessions':
          return [
            {
              id: 'vault-s1',
              profile_id: 'prof-1',
              protocol_id: 'ortho_shoulder_flexion',
              started_at: '2026-12-24T12:00:00Z',
              ended_at: '2026-12-24T12:10:00Z',
              day_index: 1,
              mean_rom_deg: 98,
              peak_rom_deg: 104,
              rep_count: 10,
              mean_ldlj: -6.4,
              mean_lsi_pct: 94,
              mean_dtw_score: 88,
              mean_confidence: 0.93,
              post_nprs: 1,
              post_rpe: 4,
              device_tier: 'lite',
            },
          ];
        case 'list_proms':
          return [];
        case 'list_prescriptions':
          return [
            {
              id: 'rx-1',
              profile_id: 'prof-1',
              clinician_label: 'Dr. Rivera, PT',
              issued_at_iso: signed.issued_at_iso,
              verified_public_key_b64: signed.ed25519_public_key_b64,
              payload_json: rxJson,
              imported_at: '2026-12-25T10:00:00Z',
              expires_at_iso: signed.expires_at_iso,
              revoked_at: null,
            },
          ];
        case 'export_encrypted_backup_b64':
          return 'S1ZMVDI=';
        case 'change_pin':
          return null;
        case 'rotate_vault_dek':
          return null;
        case 'trust_clinician_key':
          return 'fp-abc';
        case 'import_prescription':
          return { id: 'rx-new', clinician_trusted: true, key_fingerprint: 'fp-abc' };
        default:
          throw new Error(`Unexpected IPC command: ${cmd}`);
      }
    });

    const hydrated = await hydrateStoreFromVault('prof-1', loadClinicalStore());
    expect(hydrated.usingSampleData).toBe(false);
    expect(hydrated.sessions).toHaveLength(1);
    expect(hydrated.sessions[0]?.id).toBe('vault-s1');
    expect(hydrated.currentDose.protocolId).toBe('ortho_shoulder_flexion');
    expect(hydrated.currentDose.targetRomDeg).toBe(105);
    expect(hydrated.currentDose.sets).toBe(4);

    expect((await exportEncryptedVaultBackup('longpassphrase')).b64).toBe('S1ZMVDI=');
    expect((await changeVaultPin('prof-1', '1234', '5678')).ok).toBe(true);
    expect((await rotateVaultEncryptionKey()).ok).toBe(true);
    expect((await trustVaultClinicianKey('Dr. Rivera, PT', signed.ed25519_public_key_b64)).fingerprint).toBe('fp-abc');
    expect((await importSignedPrescription('prof-1', rxJson, true)).clinicianTrusted).toBe(true);
  });
});
