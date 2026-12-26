export interface ModelManifestEntry {
  id: string;
  phase: number;
  filename: string;
  url: string;
  approxSizeMb: number;
  optional: boolean;
  license: string;
  sha256: string;
}

export interface ModelManifest {
  manifestVersion: number;
  note?: string;
  models: ModelManifestEntry[];
}

export type ModelAssetErrorCode =
  | 'HTTP_ERROR'
  | 'MISSING_MANIFEST_ENTRY'
  | 'CHECKSUM_MISMATCH'
  | 'INVALID_MANIFEST';

export class ModelAssetFetchError extends Error {
  readonly code: ModelAssetErrorCode;
  readonly filename: string;
  readonly status?: number;

  constructor(
    code: ModelAssetErrorCode,
    filename: string,
    message: string,
    status?: number,
  ) {
    super(message);
    this.name = 'ModelAssetFetchError';
    this.code = code;
    this.filename = filename;
    this.status = status;
  }
}

export interface FetchVerifiedAssetOptions {
  modelsBaseUrl: string;
  manifest: ModelManifest;
  verifyChecksums: boolean;
  fetchImpl?: typeof fetch;
}

export interface VerifiedAssetResult {
  bytes: Uint8Array;
  verified: boolean;
  entry: ModelManifestEntry;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

// Minimal finalized WebAssembly SIMD128 module (`() -> v128` via `i8x16.splat` + `i8x16.popcnt`).
const WASM_SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d,
  0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x0a, 0x01, 0x08, 0x00,
  0x41, 0x00,
  0xfd, 0x0f,
  0xfd, 0x62,
  0x0b,
]);

export function normalizeModelsBaseUrl(modelsBaseUrl: string): string {
  return modelsBaseUrl.replace(/\/+$/, '');
}

export function isPinnedSha256(digest: string): boolean {
  return SHA256_HEX_RE.test(digest.trim());
}

export function detectWasmSimd(): boolean {
  try {
    return typeof WebAssembly !== 'undefined' && WebAssembly.validate(WASM_SIMD_PROBE);
  } catch {
    return false;
  }
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export async function loadModelManifest(
  modelsBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelManifest> {
  const url = `${normalizeModelsBaseUrl(modelsBaseUrl)}/manifest.json`;
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new ModelAssetFetchError(
      'HTTP_ERROR',
      'manifest.json',
      `Failed to fetch model manifest from ${url} (HTTP ${response.status}).`,
      response.status,
    );
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch (err) {
    throw new ModelAssetFetchError(
      'INVALID_MANIFEST',
      'manifest.json',
      `Invalid JSON in model manifest at ${url}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { models?: unknown }).models)
  ) {
    throw new ModelAssetFetchError(
      'INVALID_MANIFEST',
      'manifest.json',
      `Model manifest at ${url} is missing a valid "models" array.`,
    );
  }
  return parsed as ModelManifest;
}

export async function fetchVerifiedAsset(
  filename: string,
  options: FetchVerifiedAssetOptions,
): Promise<VerifiedAssetResult> {
  const entry = options.manifest.models.find((m) => m.filename === filename);
  if (!entry) {
    throw new ModelAssetFetchError(
      'MISSING_MANIFEST_ENTRY',
      filename,
      `Model asset "${filename}" is not listed in models/manifest.json.`,
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${normalizeModelsBaseUrl(options.modelsBaseUrl)}/${filename}`;
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new ModelAssetFetchError(
      'HTTP_ERROR',
      filename,
      `Failed to fetch model asset "${filename}" from ${url} (HTTP ${response.status}).`,
      response.status,
    );
  }

  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (!options.verifyChecksums) {
    return { bytes, verified: false, entry };
  }

  if (!isPinnedSha256(entry.sha256)) {
    throw new ModelAssetFetchError(
      'INVALID_MANIFEST',
      filename,
      `Model asset "${filename}" (${entry.id}) is missing a pinned SHA-256 digest while checksum verification is required.`,
    );
  }

  const actual = await sha256Hex(buffer);
  if (actual === null) {
    throw new ModelAssetFetchError(
      'CHECKSUM_MISMATCH',
      filename,
      `WebCrypto SHA-256 is unavailable; refusing to load unverified model asset "${filename}".`,
    );
  }

  const expected = entry.sha256.trim().toLowerCase();
  if (actual !== expected) {
    throw new ModelAssetFetchError(
      'CHECKSUM_MISMATCH',
      filename,
      `SHA-256 mismatch for "${filename}" (${entry.id}): expected ${expected}, got ${actual}.`,
    );
  }

  return { bytes, verified: true, entry };
}
