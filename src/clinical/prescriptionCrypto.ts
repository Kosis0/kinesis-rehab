/**
 * Zero-network offline Ed25519 prescription signing & verification using Web Crypto.
 * Wire format matches `crates/kinesis-rx/src/prescription.rs` (`SignedPrescription`)
 * field-for-field, including the `KINESIS-RX-V1\n` domain-separation prefix.
 */

const PRESCRIPTION_DOMAIN_TAG = 'KINESIS-RX-V1\n';

/** ASN.1 SPKI DER prefix for raw 32-byte Ed25519 public keys (RFC 8410). */
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

export interface PrescriptionItem {
  protocol_id: string;
  target_rom_deg: number;
  clinician_ceiling_deg: number;
  sets: number;
  reps_per_set: number;
  hold_ms: number;
  days_per_week: number;
  notes: string;
}

export interface UnsignedPrescription {
  schema_version: 1;
  clinician_label: string;
  issued_at_iso: string;
  expires_at_iso: string | null;
  patient_alias: string;
  items: PrescriptionItem[];
}

export interface SignedPrescription extends UnsignedPrescription {
  ed25519_public_key_b64: string;
  signature_b64: string;
}

export interface ClinicianKeypair {
  publicKeyB64: string;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

export interface PrescriptionVerifyResult {
  valid: boolean;
  expired: boolean;
  fingerprint: string;
  reason?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.trim();
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function formatFingerprint(bytes: Uint8Array): string {
  // Matches Rust `compute_key_fingerprint`: first 8 bytes of SHA-256 as uppercase XXXX-XXXX-XXXX-XXXX.
  let hex = '';
  for (let i = 0; i < Math.min(8, bytes.length); i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0').toUpperCase();
  }
  return hex.match(/.{1,4}/g)?.join('-') ?? hex;
}

function parseRfc3339Ms(iso: string): number | null {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(iso)) {
    return null;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function canonicalDeg(val: number): number {
  const rounded = Math.round(val * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function hasWebCryptoEd25519(): boolean {
  return typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.subtle !== 'undefined';
}

export function validatePrescriptionStructure(rx: UnsignedPrescription): string | null {
  if (rx.schema_version !== 1) {
    return `Unsupported prescription schema version: ${String(rx.schema_version)}`;
  }
  if (!rx.clinician_label.trim() || !rx.patient_alias.trim()) {
    return 'Prescription must include clinician label and patient alias.';
  }
  if (!Array.isArray(rx.items) || rx.items.length === 0) {
    return 'Prescription contains no exercise items.';
  }
  const issuedMs = parseRfc3339Ms(rx.issued_at_iso);
  if (issuedMs === null) {
    return 'Invalid issued_at_iso timestamp (RFC 3339 UTC required).';
  }
  if (rx.expires_at_iso !== null) {
    const expMs = parseRfc3339Ms(rx.expires_at_iso);
    if (expMs === null || expMs < issuedMs) {
      return 'Invalid expiry timestamp (must be valid RFC 3339 and >= issued_at_iso).';
    }
  }
  for (const item of rx.items) {
    if (
      !item.protocol_id ||
      !Number.isFinite(item.target_rom_deg) ||
      !Number.isFinite(item.clinician_ceiling_deg) ||
      item.target_rom_deg < 0 ||
      item.clinician_ceiling_deg > 180 ||
      item.clinician_ceiling_deg < item.target_rom_deg ||
      !Number.isInteger(item.sets) ||
      item.sets <= 0 ||
      item.sets > 20 ||
      !Number.isInteger(item.reps_per_set) ||
      item.reps_per_set <= 0 ||
      item.reps_per_set > 100 ||
      !Number.isInteger(item.hold_ms) ||
      item.hold_ms < 0 ||
      item.hold_ms > 0xffffffff ||
      !Number.isInteger(item.days_per_week) ||
      item.days_per_week < 1 ||
      item.days_per_week > 7
    ) {
      return `Invalid prescription item: ${item.protocol_id || '(unnamed)'}`;
    }
  }
  return null;
}

export function canonicalUnsignedPrescriptionBytes(rx: UnsignedPrescription): Uint8Array {
  const ordered = {
    schema_version: rx.schema_version,
    clinician_label: rx.clinician_label,
    issued_at_iso: rx.issued_at_iso,
    expires_at_iso: rx.expires_at_iso,
    patient_alias: rx.patient_alias,
    items: rx.items.map((item) => ({
      protocol_id: item.protocol_id,
      target_rom_deg: canonicalDeg(item.target_rom_deg),
      clinician_ceiling_deg: canonicalDeg(item.clinician_ceiling_deg),
      sets: item.sets,
      reps_per_set: item.reps_per_set,
      hold_ms: item.hold_ms,
      days_per_week: item.days_per_week,
      notes: item.notes,
    })),
  };
  return new TextEncoder().encode(PRESCRIPTION_DOMAIN_TAG + JSON.stringify(ordered));
}

export async function generateClinicianKeypair(): Promise<ClinicianKeypair> {
  if (!hasWebCryptoEd25519()) {
    throw new Error('Web Crypto SubtleCrypto is unavailable in this runtime.');
  }
  const generated = (await globalThis.crypto.subtle.generateKey(
    { name: 'Ed25519' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey('spki', generated.publicKey));
  if (spki.length < 32) {
    throw new Error('Unexpected Ed25519 SPKI key length.');
  }
  const rawPub = spki.slice(spki.length - 32);
  return {
    publicKeyB64: bytesToBase64(rawPub),
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
  };
}

/**
 * Deterministic SHA-256 hex fingerprint of a base64-encoded 32-byte Ed25519 public key,
 * matching Rust `compute_key_fingerprint`.
 */
export async function computeKeyFingerprint(publicKeyB64: string): Promise<string> {
  if (!hasWebCryptoEd25519()) {
    throw new Error('Web Crypto SubtleCrypto is unavailable in this runtime.');
  }
  const rawPub = base64ToBytes(publicKeyB64);
  if (rawPub.length !== 32) {
    throw new Error('Invalid Ed25519 public key byte length.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(rawPub));
  return formatFingerprint(new Uint8Array(digest));
}

export async function signPrescription(
  unsigned: UnsignedPrescription,
  keypair: ClinicianKeypair,
): Promise<SignedPrescription> {
  const err = validatePrescriptionStructure(unsigned);
  if (err) {
    throw new Error(err);
  }
  const message = canonicalUnsignedPrescriptionBytes(unsigned);
  const signature = await globalThis.crypto.subtle.sign(
    { name: 'Ed25519' },
    keypair.privateKey,
    toArrayBuffer(message),
  );
  return {
    ...unsigned,
    ed25519_public_key_b64: keypair.publicKeyB64,
    signature_b64: bytesToBase64(new Uint8Array(signature)),
  };
}

export async function verifyPrescription(
  rx: SignedPrescription,
  nowIso: string = new Date().toISOString(),
): Promise<PrescriptionVerifyResult> {
  const structError = validatePrescriptionStructure(rx);
  if (structError) {
    return { valid: false, expired: false, fingerprint: '', reason: structError };
  }

  const nowMs = parseRfc3339Ms(nowIso);
  const expMs = rx.expires_at_iso !== null ? parseRfc3339Ms(rx.expires_at_iso) : null;
  const expired = rx.expires_at_iso !== null && (expMs === null || nowMs === null || expMs <= nowMs);
  if (!rx.ed25519_public_key_b64 || !rx.signature_b64) {
    return {
      valid: false,
      expired,
      fingerprint: '',
      reason: 'Missing Ed25519 public key or signature.',
    };
  }

  try {
    const rawPub = base64ToBytes(rx.ed25519_public_key_b64);
    const sig = base64ToBytes(rx.signature_b64);
    if (rawPub.length !== 32 || sig.length !== 64) {
      return {
        valid: false,
        expired,
        fingerprint: '',
        reason: 'Invalid Ed25519 key or signature byte length.',
      };
    }

    const spki = new Uint8Array(ED25519_SPKI_PREFIX.length + rawPub.length);
    spki.set(ED25519_SPKI_PREFIX, 0);
    spki.set(rawPub, ED25519_SPKI_PREFIX.length);

    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'spki',
      toArrayBuffer(spki),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const message = canonicalUnsignedPrescriptionBytes(rx);
    const sigOk = await globalThis.crypto.subtle.verify(
      { name: 'Ed25519' },
      cryptoKey,
      toArrayBuffer(sig),
      toArrayBuffer(message),
    );
    const fingerprint = await computeKeyFingerprint(rx.ed25519_public_key_b64);
    if (!sigOk) {
      return {
        valid: false,
        expired,
        fingerprint,
        reason: 'Signature verification failed — payload may have been modified.',
      };
    }
    if (expired) {
      return {
        valid: false,
        expired: true,
        fingerprint,
        reason: `Prescription expired on ${rx.expires_at_iso?.slice(0, 10) ?? ''}.`,
      };
    }
    return { valid: true, expired: false, fingerprint };
  } catch (err) {
    return {
      valid: false,
      expired,
      fingerprint: '',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export function parsePrescriptionPayload(rawJson: string): SignedPrescription | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (
      obj.schema_version !== 1 ||
      typeof obj.clinician_label !== 'string' ||
      typeof obj.issued_at_iso !== 'string' ||
      !(obj.expires_at_iso === null || obj.expires_at_iso === undefined || typeof obj.expires_at_iso === 'string') ||
      typeof obj.patient_alias !== 'string' ||
      !Array.isArray(obj.items) ||
      typeof obj.ed25519_public_key_b64 !== 'string' ||
      typeof obj.signature_b64 !== 'string'
    ) {
      return null;
    }

    const items: PrescriptionItem[] = [];
    for (const rawItem of obj.items) {
      if (!rawItem || typeof rawItem !== 'object') return null;
      const item = rawItem as Record<string, unknown>;
      if (
        typeof item.protocol_id !== 'string' ||
        typeof item.target_rom_deg !== 'number' ||
        typeof item.clinician_ceiling_deg !== 'number' ||
        typeof item.sets !== 'number' ||
        typeof item.reps_per_set !== 'number' ||
        typeof item.hold_ms !== 'number' ||
        typeof item.days_per_week !== 'number' ||
        typeof item.notes !== 'string'
      ) {
        return null;
      }
      items.push({
        protocol_id: item.protocol_id,
        target_rom_deg: item.target_rom_deg,
        clinician_ceiling_deg: item.clinician_ceiling_deg,
        sets: item.sets,
        reps_per_set: item.reps_per_set,
        hold_ms: item.hold_ms,
        days_per_week: item.days_per_week,
        notes: item.notes,
      });
    }

    const rx: SignedPrescription = {
      schema_version: 1,
      clinician_label: obj.clinician_label,
      issued_at_iso: obj.issued_at_iso,
      expires_at_iso: typeof obj.expires_at_iso === 'string' ? obj.expires_at_iso : null,
      patient_alias: obj.patient_alias,
      items,
      ed25519_public_key_b64: obj.ed25519_public_key_b64,
      signature_b64: obj.signature_b64,
    };
    return validatePrescriptionStructure(rx) === null ? rx : null;
  } catch {
    return null;
  }
}
