import {
  CAPTURE_RESOLUTION_LADDER,
  type CaptureResolution,
  type ThermalState,
  type VisionDelegate,
  type VisionTier,
} from './types';

export const THERMAL_EMA_ALPHA = 2 / 31;
export const THERMAL_THRESHOLD_MS = 38;
export const THERMAL_HOLD_DURATION_MS = 4000;
const MAX_CONTINUOUS_GAP_MS = 10_000;
const COLD_START_SPIKE_MS = 500;
const MAX_EMA_SAMPLE_MS = 250;
const STEP_UP_THRESHOLD_MS = 18;
const STEP_UP_HOLD_DURATION_MS = 20_000;

export interface ThermalWatchdogOptions {
  initialTier?: VisionTier;
  initialDelegate?: VisionDelegate;
  initialResolutionIndex?: number;
  thresholdMs?: number;
  holdDurationMs?: number;
  alpha?: number;
}

export interface ThermalStepDown {
  kind: 'resolution' | 'tier';
  state: ThermalState;
  reason: string;
}

const DEFAULT_RESOLUTION: CaptureResolution = CAPTURE_RESOLUTION_LADDER[0] ?? {
  width: 640,
  height: 480,
  label: '640×480',
};

function clampResolutionIndex(index: number): number {
  const maxIdx = Math.max(0, CAPTURE_RESOLUTION_LADDER.length - 1);
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(maxIdx, Math.round(index)));
}

/**
 * 30-frame EMA (`alpha = 2 / 31`) inference latency watchdog.
 * Steps down capture resolution along `CAPTURE_RESOLUTION_LADDER` (`640×480 -> 480×360 -> 320×240`),
 * then model tier (`full -> lite`) whenever EMA latency exceeds `38 ms` continuously for `>= 4000 ms`.
 */
export class ThermalWatchdog {
  private readonly thresholdMs: number;
  private readonly holdDurationMs: number;
  private readonly alpha: number;

  private initialTier: VisionTier;
  private tier: VisionTier;
  private delegate: VisionDelegate;
  private initialResolutionIndex: number;
  private resolutionIndex: number;

  private emaLatencyMs = 0;
  private hasSample = false;
  private seenFirstFrame = false;
  private highLatencyDurationMs = 0;
  private lowLatencyDurationMs = 0;
  private lastTsMs: number | null = null;

  constructor(options: ThermalWatchdogOptions = {}) {
    this.initialTier = options.initialTier ?? 'lite';
    this.tier = this.initialTier;
    this.delegate = options.initialDelegate ?? 'GPU';
    this.initialResolutionIndex = clampResolutionIndex(options.initialResolutionIndex ?? 0);
    this.resolutionIndex = this.initialResolutionIndex;
    this.thresholdMs = options.thresholdMs ?? THERMAL_THRESHOLD_MS;
    this.holdDurationMs = options.holdDurationMs ?? THERMAL_HOLD_DURATION_MS;
    this.alpha = options.alpha ?? THERMAL_EMA_ALPHA;
  }

  record(latencyMs: number, tsMs: number): ThermalStepDown | null {
    const latency = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 0;
    const ts = Number.isFinite(tsMs) ? tsMs : (this.lastTsMs ?? 0);

    let dtMs = 0;
    if (this.lastTsMs !== null) {
      if (ts < this.lastTsMs || ts - this.lastTsMs > MAX_CONTINUOUS_GAP_MS) {
        this.highLatencyDurationMs = 0;
        this.lowLatencyDurationMs = 0;
      } else {
        dtMs = ts - this.lastTsMs;
      }
    }
    this.lastTsMs = ts;

    if (!this.hasSample) {
      // Ignore a one-time cold WebGL shader-compilation spike on frame #1 ONLY
      // so fast GPUs are never falsely throttled, while sustained stalls still trigger.
      if (!this.seenFirstFrame && latency > COLD_START_SPIKE_MS) {
        this.seenFirstFrame = true;
        return null;
      }
      this.seenFirstFrame = true;
      this.emaLatencyMs = Math.min(latency, MAX_EMA_SAMPLE_MS);
      this.hasSample = true;
    } else {
      const clampedLatency = Math.min(latency, MAX_EMA_SAMPLE_MS);
      this.emaLatencyMs = this.alpha * clampedLatency + (1 - this.alpha) * this.emaLatencyMs;
    }

    if (this.emaLatencyMs > this.thresholdMs) {
      this.highLatencyDurationMs += dtMs;
      this.lowLatencyDurationMs = 0;
    } else if (
      this.emaLatencyMs < STEP_UP_THRESHOLD_MS &&
      this.resolutionIndex > this.initialResolutionIndex
    ) {
      this.highLatencyDurationMs = 0;
      this.lowLatencyDurationMs += dtMs;
      if (this.lowLatencyDurationMs >= STEP_UP_HOLD_DURATION_MS) {
        const prev = CAPTURE_RESOLUTION_LADDER[this.resolutionIndex] ?? DEFAULT_RESOLUTION;
        this.resolutionIndex -= 1;
        const next = CAPTURE_RESOLUTION_LADDER[this.resolutionIndex] ?? DEFAULT_RESOLUTION;
        this.lowLatencyDurationMs = 0;
        return {
          kind: 'resolution',
          state: this.getState(),
          reason: `Inference EMA ${this.emaLatencyMs.toFixed(1)} ms stayed below ${STEP_UP_THRESHOLD_MS} ms for ${(STEP_UP_HOLD_DURATION_MS / 1000).toFixed(0)} s; recovering capture resolution ${prev.label} → ${next.label}.`,
        };
      }
      return null;
    } else {
      this.highLatencyDurationMs = 0;
      this.lowLatencyDurationMs = 0;
      return null;
    }

    if (this.highLatencyDurationMs < this.holdDurationMs) {
      return null;
    }

    const maxIdx = Math.max(0, CAPTURE_RESOLUTION_LADDER.length - 1);
    if (this.resolutionIndex < maxIdx) {
      const prev = CAPTURE_RESOLUTION_LADDER[this.resolutionIndex] ?? DEFAULT_RESOLUTION;
      this.resolutionIndex += 1;
      const next = CAPTURE_RESOLUTION_LADDER[this.resolutionIndex] ?? DEFAULT_RESOLUTION;
      this.highLatencyDurationMs = 0;
      return {
        kind: 'resolution',
        state: this.getState(),
        reason: `Inference EMA ${this.emaLatencyMs.toFixed(1)} ms exceeded ${this.thresholdMs} ms for ${(this.holdDurationMs / 1000).toFixed(1)} s; stepping capture resolution ${prev.label} → ${next.label}.`,
      };
    }

    if (this.tier === 'full') {
      this.tier = 'lite';
      this.highLatencyDurationMs = 0;
      return {
        kind: 'tier',
        state: this.getState(),
        reason: `Inference EMA ${this.emaLatencyMs.toFixed(1)} ms remained above ${this.thresholdMs} ms at minimum resolution; stepping pose model full → lite.`,
      };
    }

    this.highLatencyDurationMs = this.holdDurationMs;
    return null;
  }

  setDelegate(delegate: VisionDelegate): void {
    this.delegate = delegate;
  }

  setTier(tier: VisionTier): void {
    this.tier = tier;
    this.highLatencyDurationMs = 0;
  }

  getState(): ThermalState {
    const resolution = CAPTURE_RESOLUTION_LADDER[this.resolutionIndex] ?? DEFAULT_RESOLUTION;
    return {
      emaLatencyMs: this.emaLatencyMs,
      tier: this.tier,
      resolutionIndex: this.resolutionIndex,
      resolution,
      throttled: this.resolutionIndex > 0 || (this.initialTier === 'full' && this.tier === 'lite'),
      highLatencyDurationMs: this.highLatencyDurationMs,
      delegate: this.delegate,
    };
  }

  reset(options?: {
    tier?: VisionTier;
    delegate?: VisionDelegate;
    resolutionIndex?: number;
  }): void {
    if (options?.tier !== undefined) {
      this.initialTier = options.tier;
      this.tier = options.tier;
    } else {
      this.tier = this.initialTier;
    }
    if (options?.delegate !== undefined) {
      this.delegate = options.delegate;
    }
    this.initialResolutionIndex = clampResolutionIndex(options?.resolutionIndex ?? 0);
    this.resolutionIndex = this.initialResolutionIndex;
    this.emaLatencyMs = 0;
    this.hasSample = false;
    this.seenFirstFrame = false;
    this.highLatencyDurationMs = 0;
    this.lowLatencyDurationMs = 0;
    this.lastTsMs = null;
  }
}
