/**
 * Plain-English clinical questionnaire prompts and answer labels for the
 * 4 validated PROM instruments (PSFS, QuickDASH, KOOS-JR, NDI).
 * Keeps internal item numbering out of patient-facing copy.
 */

export const PACK_LABELS: Record<string, string> = {
  ortho_msk: 'Orthopedic',
  neuro_stroke: 'Neuro & Stroke',
  hand_fine_motor: 'Hand & Wrist',
  balance_gait: 'Balance & Gait',
  ergonomics_posture: 'Posture & Neck',
};

export function formatPackName(pack: string): string {
  return PACK_LABELS[pack] ?? pack.replace(/_/g, ' ');
}

export const QUICKDASH_QUESTIONS: readonly string[] = [
  'Open a tight or new jar',
  'Do heavy household chores (washing walls or floors)',
  'Carry a shopping bag or briefcase',
  'Wash your back',
  'Use a knife to cut food',
  'Recreational activities taking force through your arm or hand',
  'Did your arm or hand interfere with normal social activities?',
  'Were you limited in your work or regular daily activities?',
  'Arm, shoulder, or hand pain severity',
  'Tingling (pins and needles) in your arm, shoulder, or hand',
  'Difficulty sleeping because of arm, shoulder, or hand pain',
];

export const QUICKDASH_OPTIONS: readonly string[] = ['None', 'Mild', 'Moderate', 'Severe', 'Unable'];

export const KOOS_JR_QUESTIONS: readonly string[] = [
  'How severe is your knee stiffness after first waking in the morning?',
  'Pain when twisting or pivoting on your knee',
  'Pain when straightening your knee fully',
  'Pain when going up or down stairs',
  'Pain when standing upright',
  'Difficulty rising from sitting',
  'Difficulty bending to the floor or picking up an object',
];

export const KOOS_JR_OPTIONS: readonly string[] = ['None', 'Mild', 'Moderate', 'Severe', 'Extreme'];

export const NDI_QUESTIONS: readonly string[] = [
  'Neck pain intensity',
  'Personal care (washing, dressing)',
  'Lifting objects',
  'Reading',
  'Headaches',
  'Concentration',
  'Work or daily tasks',
  'Driving',
  'Sleeping',
  'Recreation & hobbies',
];

export const NDI_OPTIONS: readonly string[] = ['0 · None', '1 · Mild', '2 · Mod', '3 · Fair', '4 · High', '5 · Severe'];
