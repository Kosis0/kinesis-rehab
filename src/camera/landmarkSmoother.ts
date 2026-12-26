import type { Point2 } from '../demo/types';
import type {
  Handedness,
  OverlayHand,
  OverlayPose,
  OverlayPoseLandmark,
  OverlaySnapshot,
} from '../vision/types';

interface OneEuro1DState {
  x: number;
  dx: number;
  initialized: boolean;
}

export interface LandmarkSmootherConfig {
  /** Cutoff frequency at rest (Hz). Higher = snappier, lower = steadier. */
  minCutoff: number;
  /** Speed responsiveness coefficient. Higher = less lag during rapid motion. */
  beta: number;
  /** Derivative cutoff frequency (Hz). */
  dCutoff: number;
  /** Max velocity lead prediction (ms) to cancel worker round-trip delay. */
  maxLeadMs: number;
  /** Fraction of measured inference latency compensated by velocity lead. */
  leadFactor: number;
}

const DEFAULT_CONFIG: LandmarkSmootherConfig = {
  minCutoff: 1.6,
  beta: 0.04,
  dCutoff: 1.4,
  maxLeadMs: 22,
  leadFactor: 0.45,
};

const HAND_CONFIG: LandmarkSmootherConfig = {
  minCutoff: 3.4,
  beta: 0.32,
  dCutoff: 1.6,
  maxLeadMs: 34,
  leadFactor: 0.62,
};


const MAX_PREDICT_EXTRAPOLATE_S = 0.045;
export const STALE_RESET_MS = 850;
export const COAST_MS = 220;
const VISIBILITY_FADE_ALPHA = 0.35;
const MAX_LEAD_OFFSET = 0.035; // Never extrapolate more than 3.5% of viewport
const TWO_PI = Math.PI * 2;

function alphaFromCutoff(dtS: number, cutoffHz: number): number {
  const tau = 1 / (TWO_PI * (cutoffHz > 0.01 ? cutoffHz : 0.01));
  return 1 / (1 + tau / (dtS > 1e-4 ? dtS : 1e-4));
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function stepOneEuro(
  st: OneEuro1DState,
  raw: number,
  dtS: number,
  minCutoff: number,
  beta: number,
  dCutoff: number,
): number {
  if (!Number.isFinite(raw)) return st.x;
  if (!st.initialized) {
    st.x = raw;
    st.dx = 0;
    st.initialized = true;
    return raw;
  }
  const safeDt = dtS > 1e-4 ? dtS : 1e-4;
  const rawDx = (raw - st.x) / safeDt;
  const aD = alphaFromCutoff(safeDt, dCutoff);
  st.dx = aD * rawDx + (1 - aD) * st.dx;
  const cutoff = minCutoff + beta * Math.abs(st.dx);
  const aX = alphaFromCutoff(safeDt, cutoff);
  st.x = aX * raw + (1 - aX) * st.x;
  return st.x;
}

interface Point2FilterState {
  fx: OneEuro1DState;
  fy: OneEuro1DState;
  vis: number;
}

function makePointFilter(): Point2FilterState {
  return {
    fx: { x: 0, dx: 0, initialized: false },
    fy: { x: 0, dx: 0, initialized: false },
    vis: 1,
  };
}

function updatePointFilter(
  pf: Point2FilterState,
  x: number,
  y: number,
  vis: number,
  dtS: number,
  cfg: LandmarkSmootherConfig,
): void {
  stepOneEuro(pf.fx, x, dtS, cfg.minCutoff, cfg.beta, cfg.dCutoff);
  stepOneEuro(pf.fy, y, dtS, cfg.minCutoff, cfg.beta, cfg.dCutoff);
  if (!Number.isFinite(pf.vis)) {
    pf.vis = vis;
  } else {
    pf.vis = VISIBILITY_FADE_ALPHA * vis + (1 - VISIBILITY_FADE_ALPHA) * pf.vis;
  }
}

function predictPointInto(pf: Point2FilterState, leadS: number, out: Point2): void {
  if (!pf.fx.initialized || leadS <= 0) {
    out.x = pf.fx.x;
    out.y = pf.fy.x;
    return;
  }
  const vx = pf.fx.dx;
  const vy = pf.fy.dx;
  const speed = Math.sqrt(vx * vx + vy * vy);
  const gain = clamp((speed - 0.035) / 0.16, 0, 1);
  if (gain <= 0) {
    out.x = pf.fx.x;
    out.y = pf.fy.x;
    return;
  }
  const dx = clamp(vx * leadS * gain, -MAX_LEAD_OFFSET, MAX_LEAD_OFFSET);
  const dy = clamp(vy * leadS * gain, -MAX_LEAD_OFFSET, MAX_LEAD_OFFSET);
  out.x = clamp(pf.fx.x + dx, -0.05, 1.05);
  out.y = clamp(pf.fy.x + dy, -0.05, 1.05);
}

function predictPoint(pf: Point2FilterState, leadS: number): Point2 {
  const out: Point2 = { x: 0, y: 0 };
  predictPointInto(pf, leadS, out);
  return out;
}

interface TrackedHandState {
  handedness: Handedness;
  points: Point2FilterState[];
  lastUpdateMs: number;
}


function predictRing(filters: readonly Point2FilterState[], leadS: number): Point2[] {
  const out: Point2[] = new Array(filters.length);
  for (let i = 0; i < filters.length; i += 1) {
    out[i] = predictPoint(filters[i]!, leadS);
  }
  return out;
}

function predictRingInto(
  filters: readonly Point2FilterState[],
  leadS: number,
  target: Point2[],
): void {
  const len = filters.length;
  while (target.length < len) target.push({ x: 0, y: 0 });
  if (target.length > len) target.length = len;
  for (let i = 0; i < len; i += 1) {
    predictPointInto(filters[i]!, leadS, target[i]!);
  }
}

/**
 * 60–120 FPS adaptive 2D One-Euro landmark smoother with clamped velocity micro-lead
 * prediction to cancel worker round-trip delay while keeping resting joints rock-steady.
 *
 * Exposes both `sample()` (returns fresh immutable snapshot) and `sampleInto()`
 * (zero-allocation reused buffers for the 60 FPS `requestAnimationFrame` canvas loop).
 */
export class LandmarkSmoother {
  private readonly cfg: LandmarkSmootherConfig;
  private readonly handCfg: LandmarkSmootherConfig;

  private poseFilters: Point2FilterState[] = [];
  private lastPoseMs: number | null = null;
  private posePresent = false;
  private poseDroppedAtMs: number | null = null;

  private handsMap = new Map<string, TrackedHandState>();
  private readonly seenKeys = new Set<string>();
  private lastHandsMs: number | null = null;
  private handsDroppedAtMs: number | null = null;



  private _poseOpacity = 0;
  private _handsOpacity = 0;

  private lastIngestMs = -Infinity;
  private lastInferenceMs = 12;

  // Pre-allocated scratch buffers for zero-GC `sampleInto()` calls in 60 FPS rAF.
  private readonly scratchPoseLandmarks: OverlayPoseLandmark[] = [];
  private readonly scratchPose: OverlayPose = { imageLandmarks: this.scratchPoseLandmarks };
  private readonly scratchHandPool: OverlayHand[] = [];
  private readonly scratchHandsOut: OverlayHand[] = [];
  private readonly scratchSnapshot: OverlaySnapshot = {
    pose: null,
    hands: this.scratchHandsOut,
  };

  constructor(config?: Partial<LandmarkSmootherConfig>) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
    this.handCfg = config
      ? {
          ...HAND_CONFIG,
          ...config,
          minCutoff: config.minCutoff !== undefined ? config.minCutoff * 1.25 : HAND_CONFIG.minCutoff,
          beta: config.beta !== undefined ? config.beta * 1.35 : HAND_CONFIG.beta,
        }
      : { ...HAND_CONFIG };
  }

  get poseOpacity(): number {
    return this._poseOpacity;
  }


  get handsOpacity(): number {
    return this._handsOpacity;
  }

  getOpacity(renderNowMs: number): {
    poseOpacity: number;
    handsOpacity: number;
  } {
    const compute = (
      present: boolean,
      droppedAtMs: number | null,
    ): number => {
      if (!present) return 0;
      if (droppedAtMs === null) return 1;
      const age = renderNowMs - droppedAtMs;
      if (age <= 0) return 1;
      if (age > COAST_MS) return 0;
      return clamp(1 - age / COAST_MS, 0, 1);
    };
    return {
      poseOpacity: compute(this.posePresent && this.poseFilters.length > 0, this.poseDroppedAtMs),
      handsOpacity: compute(this.handsMap.size > 0, this.handsDroppedAtMs),
    };
  }


  /** Returns true when no new worker updates arrived recently and extrapolation has decayed. */
  isSettled(renderNowMs: number): boolean {
    if (!Number.isFinite(this.lastIngestMs)) return true;
    return renderNowMs - this.lastIngestMs > 185;
  }

  /** Ingests a fresh worker overlay snapshot and advances the One-Euro filters. */
  ingest(overlay: OverlaySnapshot, nowMs: number, inferenceMs = 12): void {
    const ts = Number.isFinite(nowMs) ? nowMs : 0;
    this.lastIngestMs = ts;
    if (Number.isFinite(inferenceMs) && inferenceMs >= 0) {
      this.lastInferenceMs = 0.25 * Math.min(inferenceMs, 80) + 0.75 * this.lastInferenceMs;
    }

    // 1. Pose (33 landmarks)
    if (overlay.pose && overlay.pose.imageLandmarks.length > 0) {
      const lm = overlay.pose.imageLandmarks;
      const stale =
        this.lastPoseMs === null || ts < this.lastPoseMs || ts - this.lastPoseMs > STALE_RESET_MS;
      const dtS = stale ? 1 / 30 : clamp((ts - this.lastPoseMs!) / 1000, 0.004, 0.2);

      if (stale || this.poseFilters.length !== lm.length) {
        this.poseFilters = Array.from({ length: lm.length }, () => makePointFilter());
      }
      for (let i = 0; i < lm.length; i += 1) {
        const p = lm[i];
        const f = this.poseFilters[i];
        if (p && f) {
          updatePointFilter(f, p.x, p.y, p.visibility, dtS, this.cfg);
        }
      }
      this.lastPoseMs = ts;
      this.posePresent = true;
      this.poseDroppedAtMs = null;
    } else if (this.posePresent) {
      if (this.poseDroppedAtMs === null) {
        this.poseDroppedAtMs = ts;
      } else if (ts - this.poseDroppedAtMs > COAST_MS) {
        this.posePresent = false;
        this.poseDroppedAtMs = null;
      }
    }

    // 2. Hands (up to 2 × 21 landmarks, keyed by handedness + slot)
    if (overlay.hands.length > 0) {
      this.seenKeys.clear();
      const stale =
        this.lastHandsMs === null ||
        ts < this.lastHandsMs ||
        ts - this.lastHandsMs > STALE_RESET_MS;
      const dtS = stale ? 1 / 30 : clamp((ts - this.lastHandsMs!) / 1000, 0.004, 0.25);

      let leftSlot = 0;
      let rightSlot = 0;
      for (let i = 0; i < overlay.hands.length; i += 1) {
        const hand = overlay.hands[i];
        if (!hand || hand.imageLandmarks.length === 0) continue;
        const slot = hand.handedness === 'left' ? leftSlot++ : rightSlot++;
        const key = hand.handedness === 'left' ? (slot === 0 ? 'L0' : `L${slot}`) : slot === 0 ? 'R0' : `R${slot}`;
        this.seenKeys.add(key);

        let entry = this.handsMap.get(key);
        const handStale =
          !entry ||
          ts - entry.lastUpdateMs > STALE_RESET_MS ||
          entry.points.length !== hand.imageLandmarks.length;
        if (handStale) {
          entry = {
            handedness: hand.handedness,
            points: Array.from({ length: hand.imageLandmarks.length }, () => makePointFilter()),
            lastUpdateMs: ts,
          };
          this.handsMap.set(key, entry);
        }
        for (let j = 0; j < hand.imageLandmarks.length; j += 1) {
          const p = hand.imageLandmarks[j];
          const f = entry!.points[j];
          if (p && f) updatePointFilter(f, p.x, p.y, 1, dtS, this.handCfg);
        }
        entry!.lastUpdateMs = ts;
      }

      if (this.handsMap.size > this.seenKeys.size) {
        for (const existingKey of this.handsMap.keys()) {
          if (!this.seenKeys.has(existingKey)) {
            this.handsMap.delete(existingKey);
          }
        }
      }
      this.lastHandsMs = ts;
      this.handsDroppedAtMs = null;
    } else if (this.handsMap.size > 0) {
      if (this.handsDroppedAtMs === null) {
        this.handsDroppedAtMs = ts;
      } else if (ts - this.handsDroppedAtMs > COAST_MS) {
        this.handsMap.clear();
        this.handsDroppedAtMs = null;
      }
    }

  }

  /**
   * Zero-allocation hot-path sampler for 60–120 FPS `requestAnimationFrame` rendering.
   * Reuses internal buffers — callers must consume the returned snapshot synchronously
   * within the current frame and not retain references across frames.
   */
  sampleInto(renderNowMs: number, disablePrediction = false): OverlaySnapshot {
    const baseLeadS = disablePrediction
      ? 0
      : clamp((this.lastInferenceMs * this.cfg.leadFactor) / 1000, 0, this.cfg.maxLeadMs / 1000);

    const opacities = this.getOpacity(renderNowMs);
    this._poseOpacity = opacities.poseOpacity;
    this._handsOpacity = opacities.handsOpacity;

    if (
      this.posePresent &&
      this.poseFilters.length > 0 &&
      this.lastPoseMs !== null &&
      this._poseOpacity > 0
    ) {
      const ageMs = renderNowMs - this.lastPoseMs;
      const ageS = clamp(ageMs / 1000, 0, MAX_PREDICT_EXTRAPOLATE_S);
      const decay = ageMs > 120 ? 0 : 1;
      const leadS = disablePrediction
        ? 0
        : Math.min(baseLeadS + ageS * 0.55, MAX_PREDICT_EXTRAPOLATE_S) * decay;
      const len = this.poseFilters.length;
      while (this.scratchPoseLandmarks.length < len) {
        this.scratchPoseLandmarks.push({ x: 0, y: 0, visibility: 1 });
      }
      if (this.scratchPoseLandmarks.length > len) {
        this.scratchPoseLandmarks.length = len;
      }
      for (let i = 0; i < len; i += 1) {
        const f = this.poseFilters[i]!;
        const slot = this.scratchPoseLandmarks[i]!;
        predictPointInto(f, leadS, slot);
        slot.visibility = f.vis;
      }
      this.scratchSnapshot.pose = this.scratchPose;
    } else {
      this.scratchSnapshot.pose = null;
    }

    this.scratchHandsOut.length = 0;
    let handIdx = 0;
    if (this._handsOpacity > 0) {
      for (const entry of this.handsMap.values()) {
        const ageMs = renderNowMs - entry.lastUpdateMs;
        const ageS = clamp(ageMs / 1000, 0, MAX_PREDICT_EXTRAPOLATE_S);
        const decay = ageMs > 150 ? 0 : 1;
        const leadS = disablePrediction
          ? 0
          : Math.min(baseLeadS + ageS * 0.5, MAX_PREDICT_EXTRAPOLATE_S) * decay;
        let slot = this.scratchHandPool[handIdx];
        if (!slot) {
          slot = { handedness: entry.handedness, imageLandmarks: [] };
          this.scratchHandPool[handIdx] = slot;
        }
        slot.handedness = entry.handedness;
        predictRingInto(entry.points, leadS, slot.imageLandmarks);
        this.scratchHandsOut.push(slot);
        handIdx += 1;
      }
    }


    return this.scratchSnapshot;
  }

  /**
   * Samples the smoothed + latency-compensated overlay at display timestamp `renderNowMs`
   * returning a fresh snapshot object safe to retain across frames.
   */
  sample(renderNowMs: number, disablePrediction = false): OverlaySnapshot {
    const baseLeadS = disablePrediction
      ? 0
      : clamp((this.lastInferenceMs * this.cfg.leadFactor) / 1000, 0, this.cfg.maxLeadMs / 1000);

    const opacities = this.getOpacity(renderNowMs);
    this._poseOpacity = opacities.poseOpacity;
    this._handsOpacity = opacities.handsOpacity;

    let pose: OverlayPose | null = null;
    if (
      this.posePresent &&
      this.poseFilters.length > 0 &&
      this.lastPoseMs !== null &&
      this._poseOpacity > 0
    ) {
      const ageS = clamp((renderNowMs - this.lastPoseMs) / 1000, 0, MAX_PREDICT_EXTRAPOLATE_S);
      const decay = renderNowMs - this.lastPoseMs > 120 ? 0 : 1;
      const leadS = disablePrediction
        ? 0
        : Math.min(baseLeadS + ageS * 0.55, MAX_PREDICT_EXTRAPOLATE_S) * decay;
      const imageLandmarks: OverlayPoseLandmark[] = new Array(this.poseFilters.length);
      for (let i = 0; i < this.poseFilters.length; i += 1) {
        const f = this.poseFilters[i]!;
        const pt = predictPoint(f, leadS);
        imageLandmarks[i] = { x: pt.x, y: pt.y, visibility: f.vis };
      }
      pose = { imageLandmarks };
    }

    const hands: OverlayHand[] = [];
    if (this._handsOpacity > 0) {
      for (const entry of this.handsMap.values()) {
        const ageS = clamp((renderNowMs - entry.lastUpdateMs) / 1000, 0, MAX_PREDICT_EXTRAPOLATE_S);
        const decay = renderNowMs - entry.lastUpdateMs > 150 ? 0 : 1;
        const leadS = disablePrediction
          ? 0
          : Math.min(baseLeadS + ageS * 0.5, MAX_PREDICT_EXTRAPOLATE_S) * decay;
        hands.push({
          handedness: entry.handedness,
          imageLandmarks: predictRing(entry.points, leadS),
        });
      }
    }

    return { pose, hands };
  }

  reset(): void {
    this.poseFilters = [];
    this.lastPoseMs = null;
    this.posePresent = false;
    this.poseDroppedAtMs = null;
    this.handsMap.clear();
    this.seenKeys.clear();
    this.lastHandsMs = null;
    this.handsDroppedAtMs = null;
    this._poseOpacity = 0;
    this._handsOpacity = 0;
    this.lastIngestMs = -Infinity;
    this.lastInferenceMs = 12;
  }
}
