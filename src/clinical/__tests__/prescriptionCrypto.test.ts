import { describe, expect, it } from 'vitest';
import {
  canonicalUnsignedPrescriptionBytes,
  computeKeyFingerprint,
  generateClinicianKeypair,
  parsePrescriptionPayload,
  signPrescription,
  verifyPrescription,
  type UnsignedPrescription,
} from '../prescriptionCrypto';

function makeSampleUnsigned(): UnsignedPrescription {
  return {
    schema_version: 1,
    clinician_label: 'Dr. Example, PT',
    issued_at_iso: '2026-12-25T10:00:00.000Z',
    expires_at_iso: '2027-01-24T10:00:00.000Z',
    patient_alias: 'Alex',
    items: [
      {
        protocol_id: 'ortho_shoulder_abduction',
        target_rom_deg: 95,
        clinician_ceiling_deg: 115,
        sets: 3,
        reps_per_set: 10,
        hold_ms: 1500,
        days_per_week: 4,
        notes: 'Keep shoulder relaxed away from ear.',
      },
    ],
  };
}

describe('prescriptionCrypto (Ed25519 offline signing)', () => {
  it('prefixes canonical unsigned bytes with KINESIS-RX-V1 domain tag', () => {
    const bytes = canonicalUnsignedPrescriptionBytes(makeSampleUnsigned());
    const text = new TextDecoder().decode(bytes);
    expect(text.startsWith('KINESIS-RX-V1\n{')).toBe(true);
    expect(text).toContain('"schema_version":1');
    expect(text).toContain('"ortho_shoulder_abduction"');
  });

  it('produces deterministic SHA-256 hex fingerprints', async () => {
    const kp = await generateClinicianKeypair();
    const fp1 = await computeKeyFingerprint(kp.publicKeyB64);
    const fp2 = await computeKeyFingerprint(kp.publicKeyB64);
    expect(fp1).toMatch(/^[0-9a-f]{64}$/);
    expect(fp1).toBe(fp2);
  });

  it('round-trips sign -> parse -> verify cleanly', async () => {
    const kp = await generateClinicianKeypair();
    const signed = await signPrescription(makeSampleUnsigned(), kp);
    const raw = JSON.stringify(signed);
    const parsed = parsePrescriptionPayload(raw);
    expect(parsed).not.toBeNull();

    const result = await verifyPrescription(parsed!, '2026-12-26T00:00:00.000Z');
    expect(result.valid).toBe(true);
    expect(result.expired).toBe(false);
    expect(result.fingerprint).toBe(await computeKeyFingerprint(kp.publicKeyB64));
  });

  it('rejects tampered payloads and wrong public keys', async () => {
    const kp = await generateClinicianKeypair();
    const other = await generateClinicianKeypair();
    const signed = await signPrescription(makeSampleUnsigned(), kp);

    const tampered = {
      ...signed,
      items: [{ ...signed.items[0]!, target_rom_deg: 110 }],
    };
    const tamperedResult = await verifyPrescription(tampered, '2026-12-26T00:00:00.000Z');
    expect(tamperedResult.valid).toBe(false);
    expect(tamperedResult.reason).toMatch(/Signature verification failed/i);

    const wrongKey = { ...signed, ed25519_public_key_b64: other.publicKeyB64 };
    const wrongKeyResult = await verifyPrescription(wrongKey, '2026-12-26T00:00:00.000Z');
    expect(wrongKeyResult.valid).toBe(false);
  });

  it('rejects expired prescriptions and malformed JSON', async () => {
    const kp = await generateClinicianKeypair();
    const signed = await signPrescription(makeSampleUnsigned(), kp);
    const expiredResult = await verifyPrescription(signed, '2027-02-01T00:00:00.000Z');
    expect(expiredResult.valid).toBe(false);
    expect(expiredResult.expired).toBe(true);
    expect(parsePrescriptionPayload('{"not":"rx"}')).toBeNull();
  });
});
