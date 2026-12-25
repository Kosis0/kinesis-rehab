import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
}));

import { loadClinicalStore } from '../clinicalLogic';
import {
  adaptDoseNativeOrLocal,
  createVaultProfile,
  generateClinicalFhirBundle,
  generateClinicalSoapHtml,
  getVaultBootstrapState,
  syncPromToVault,
  syncSessionToVault,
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
});
