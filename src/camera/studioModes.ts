import type { LoadedProtocol } from '../demo/protocols';
import type { VisionModality } from '../vision/types';

export type StudioModeId = VisionModality;
export type OverlayStyle = 'guided' | 'precision' | 'clinical' | 'minimal';
export type StudioTheme = 'light' | 'dark' | 'photophobia' | 'high_contrast';

export interface StudioModeDef {
  id: StudioModeId;
  label: string;
  shortLabel: string;
  tagline: string;
  defaultProtocolId: string;
  protocolIds: readonly string[];
  calibrationKind: 'ik' | 'none';
  calibrationLabel: string;
}

export const STUDIO_MODES: readonly StudioModeDef[] = [
  {
    id: 'full_body',
    label: 'Full Body',
    shortLabel: 'Full Body',
    tagline: '33-point whole-body skeleton, live joint angles, and rep tracking',
    defaultProtocolId: 'ortho_shoulder_abduction',
    protocolIds: [
      'ortho_shoulder_abduction',
      'ortho_shoulder_flexion',
      'neuro_bilateral_arm_raise',
      'neuro_reaching_smoothness',
    ],
    calibrationKind: 'ik',
    calibrationLabel: 'Calibrate Body',
  },
  {
    id: 'posture',
    label: 'Posture & Neck',
    shortLabel: 'Posture',
    tagline: 'Shoulder level horizon, spinal plumb line, and cervical alignment',
    defaultProtocolId: 'posture_cervical_reset',
    protocolIds: [
      'posture_cervical_reset',
      'ortho_shoulder_abduction',
      'neuro_bilateral_arm_raise',
    ],
    calibrationKind: 'ik',
    calibrationLabel: 'Calibrate Posture',
  },
  {
    id: 'fine_motor',
    label: 'Hands & Fingers',
    shortLabel: 'Hands',
    tagline: 'High-FPS 21-point dual-hand tracking, finger curl, taps, and gestures',
    defaultProtocolId: 'hand_thumb_opposition',
    protocolIds: ['hand_thumb_opposition', 'hand_grip_extension'],
    calibrationKind: 'none',
    calibrationLabel: '',
  },
  {
    id: 'balance',
    label: 'Lower Body',
    shortLabel: 'Lower Body',
    tagline: 'Hip, knee, and ankle alignment lasers with sit-to-stand and leg ROM',
    defaultProtocolId: 'balance_sit_to_stand',
    protocolIds: [
      'balance_sit_to_stand',
      'ortho_seated_knee_extension',
      'ortho_hip_abduction',
    ],
    calibrationKind: 'ik',
    calibrationLabel: 'Calibrate Body',
  },
  {
    id: 'complete',
    label: 'Track All',
    shortLabel: 'Track All',
    tagline: 'Simultaneous full body and dual-hand motion capture',
    defaultProtocolId: 'neuro_bilateral_arm_raise',
    protocolIds: [
      'neuro_bilateral_arm_raise',
      'ortho_shoulder_abduction',
      'ortho_shoulder_flexion',
      'balance_sit_to_stand',
      'posture_cervical_reset',
      'ortho_hip_abduction',
    ],
    calibrationKind: 'ik',
    calibrationLabel: 'Calibrate All',
  },
] as const;

export function getStudioMode(id: StudioModeId): StudioModeDef {
  return STUDIO_MODES.find((m) => m.id === id) ?? STUDIO_MODES[0]!;
}

export function getProtocolsForMode(
  modeId: StudioModeId,
  allProtocols: readonly LoadedProtocol[],
): LoadedProtocol[] {
  const def = getStudioMode(modeId);
  const byId = new Map(allProtocols.map((p) => [p.id, p]));
  const ordered: LoadedProtocol[] = [];
  for (const pid of def.protocolIds) {
    const found = byId.get(pid);
    if (found) ordered.push(found);
  }
  return ordered.length > 0 ? ordered : [...allProtocols];
}

export function inferModeForProtocol(protocol: LoadedProtocol): StudioModeId {
  if (protocol.id === 'posture_cervical_reset') return 'posture';
  switch (protocol.meta.modality) {
    case 'fine_motor':
      return 'fine_motor';
    case 'balance':
      return 'balance';
    default:
      if (
        protocol.id === 'ortho_seated_knee_extension' ||
        protocol.id === 'ortho_hip_abduction'
      ) {
        return 'balance';
      }
      return 'full_body';
  }
}
