export type HapticKind = 'tap' | 'tick' | 'rep' | 'set_complete' | 'safety';

const HAPTIC_PATTERNS: Readonly<Record<HapticKind, number | number[]>> = {
  tap: 10,
  tick: 14,
  rep: [18, 38, 28],
  set_complete: [24, 42, 24, 42, 48],
  safety: [45, 32, 45],
};

export interface TriggerHapticOptions {
  disabled?: boolean;
}

/**
 * Fires a subtle tactile vibration pulse on supported mobile devices.
 * Respects `calmMotion` accessibility setting and degrades silently everywhere else.
 */
export function triggerHaptic(kind: HapticKind, opts?: TriggerHapticOptions): boolean {
  if (opts?.disabled) return false;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  if (
    typeof document !== 'undefined' &&
    document.documentElement?.dataset?.calmMotion === 'true'
  ) {
    return false;
  }
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    return false;
  }
  try {
    navigator.vibrate(HAPTIC_PATTERNS[kind]);
    return true;
  } catch {
    return false;
  }
}
