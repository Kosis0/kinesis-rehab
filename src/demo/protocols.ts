import type { ProtocolMeta } from './types';

export interface LoadedProtocol {
  id: string;
  raw: string;
  meta: ProtocolMeta;
}

const rawModules = import.meta.glob('../../protocols/*.json', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export const ALL_PROTOCOLS: LoadedProtocol[] = Object.values(rawModules)
  .map((raw) => {
    const meta = JSON.parse(raw) as ProtocolMeta;
    return { id: meta.id, raw, meta };
  })
  .sort((a, b) => a.meta.pack.localeCompare(b.meta.pack) || a.meta.name.localeCompare(b.meta.name));

export const LAB_PROTOCOL_IDS = [
  'ortho_shoulder_abduction',
  'neuro_bilateral_arm_raise',
  'ortho_shoulder_flexion',
  'ortho_seated_knee_extension',
  'ortho_hip_abduction',
] as const;

export function findProtocolOrNull(id: string): LoadedProtocol | null {
  return ALL_PROTOCOLS.find((p) => p.id === id) ?? null;
}

export function findProtocol(id: string): LoadedProtocol {
  const found = findProtocolOrNull(id);
  if (found) return found;
  const fallback = ALL_PROTOCOLS[0];
  if (!fallback) {
    throw new Error('No bundled clinical protocols found.');
  }
  return fallback;
}
