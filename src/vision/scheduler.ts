import type { ScheduleDecision, VisionModality } from './types';

export const SECONDARY_MODALITY_HZ = 8;
export const SECONDARY_INTERVAL_MS = 1000 / SECONDARY_MODALITY_HZ;
const ADAPTIVE_MID_EMA_MS = 20;
const ADAPTIVE_HEAVY_EMA_MS = 34;
const ADAPTIVE_COMPLETE_SLICE_EMA_MS = 24;
const MID_SECONDARY_INTERVAL_MS = 250; // 4 Hz on integrated GPUs
const HEAVY_SECONDARY_INTERVAL_MS = 300; // Capped at 300 ms to avoid stale-reset snapping
const RATE_WINDOW_MS = 1000;
const EPSILON_MS = 1e-6;

export interface ModalityRates {
  poseHz: number;
  handsHz: number;
}

function isSecondaryDue(
  lastTsMs: number | null,
  tsMs: number,
  intervalMs: number = SECONDARY_INTERVAL_MS,
): boolean {
  if (lastTsMs === null) return true;
  if (!Number.isFinite(tsMs)) return false;
  // Treat backward timestamp jumps (seek/loop/restart) as due so secondary tracks never starve.
  if (tsMs < lastTsMs) return true;
  return tsMs - lastTsMs >= intervalMs - EPSILON_MS;
}

function resolveSecondaryIntervalMs(budgetEmaMs?: number): number {
  if (budgetEmaMs === undefined || !Number.isFinite(budgetEmaMs) || budgetEmaMs <= ADAPTIVE_MID_EMA_MS) {
    return SECONDARY_INTERVAL_MS;
  }
  if (budgetEmaMs > ADAPTIVE_HEAVY_EMA_MS) {
    return HEAVY_SECONDARY_INTERVAL_MS;
  }
  return MID_SECONDARY_INTERVAL_MS;
}

function pruneWindow(samples: number[], nowTsMs: number): void {
  const cutoff = nowTsMs - RATE_WINDOW_MS;
  let dropCount = 0;
  while (dropCount < samples.length) {
    const val = samples[dropCount];
    if (val === undefined || val <= cutoff) {
      dropCount += 1;
    } else {
      break;
    }
  }
  if (dropCount > 0) {
    samples.splice(0, dropCount);
  }
}

function countInWindow(samples: readonly number[], refTsMs: number): number {
  const cutoff = refTsMs - RATE_WINDOW_MS;
  let count = 0;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const t = samples[i];
    if (t === undefined) continue;
    if (t <= cutoff) break;
    if (t <= refTsMs) count += 1;
  }
  return count;
}

/**
 * Mode-aware CV model scheduler (Pose + Hands only):
 * - `full_body` / `balance` / `posture`: Pose every frame; Hands paused (0 Hz) unless opt-in `enableGestures` is true (<= 8 Hz)
 * - `fine_motor`: Hands every frame; Pose paused (0 Hz)
 * - `complete`: Pose every frame + Hands every other frame (or time-sliced on heavy GPUs)
 */
export class ModeAwareScheduler {
  private lastHandsTs: number | null = null;
  private lastObservedTs: number | null = null;
  private completeToggle = false;
  private completeSliceStep = 0;

  private poseTimes: number[] = [];
  private handsTimes: number[] = [];

  decide(
    modality: VisionModality,
    tsMs: number,
    budgetEmaMs?: number,
    enableGestures: boolean = false,
  ): ScheduleDecision {
    const intervalMs = resolveSecondaryIntervalMs(budgetEmaMs);

    switch (modality) {
      case 'full_body':
      case 'balance':
      case 'posture':
        return {
          runPose: true,
          runHands: enableGestures ? isSecondaryDue(this.lastHandsTs, tsMs, intervalMs) : false,
        };
      case 'fine_motor':
        return {
          runPose: false,
          runHands: true,
        };
      case 'complete': {
        if (
          budgetEmaMs !== undefined &&
          Number.isFinite(budgetEmaMs) &&
          budgetEmaMs > ADAPTIVE_COMPLETE_SLICE_EMA_MS
        ) {
          const slot = this.completeSliceStep % 3;
          if (slot === 2) {
            return { runPose: false, runHands: true };
          }
          return { runPose: true, runHands: false };
        }
        return {
          runPose: true,
          runHands: this.completeToggle,
        };
      }
    }
  }

  recordExecution(decision: ScheduleDecision, tsMs: number): void {
    if (!Number.isFinite(tsMs)) return;

    if (this.lastObservedTs !== null && tsMs < this.lastObservedTs) {
      this.poseTimes = [];
      this.handsTimes = [];
      this.lastHandsTs = null;
    }
    this.lastObservedTs = tsMs;

    this.completeToggle = !this.completeToggle;
    this.completeSliceStep = (this.completeSliceStep + 1) % 3;

    if (decision.runPose) {
      this.poseTimes.push(tsMs);
      pruneWindow(this.poseTimes, tsMs);
    }
    if (decision.runHands) {
      this.lastHandsTs = tsMs;
      this.handsTimes.push(tsMs);
      pruneWindow(this.handsTimes, tsMs);
    }
  }

  getRates(nowTsMs: number): ModalityRates {
    const refTs =
      Number.isFinite(nowTsMs) && (this.lastObservedTs === null || nowTsMs >= this.lastObservedTs)
        ? nowTsMs
        : this.lastObservedTs;
    if (refTs === null) {
      return { poseHz: 0, handsHz: 0 };
    }
    pruneWindow(this.poseTimes, refTs);
    pruneWindow(this.handsTimes, refTs);
    return {
      poseHz: countInWindow(this.poseTimes, refTs),
      handsHz: countInWindow(this.handsTimes, refTs),
    };
  }

  reset(): void {
    this.lastHandsTs = null;
    this.lastObservedTs = null;
    this.completeToggle = false;
    this.completeSliceStep = 0;
    this.poseTimes = [];
    this.handsTimes = [];
  }
}
