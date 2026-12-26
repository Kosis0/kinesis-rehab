import type { SonificationConfig, SonificationFrame, SonificationMode } from './types';

const DEFAULT_BASE_FREQ_HZ = 220;
const MIN_BASE_FREQ_HZ = 55;
const MAX_BASE_FREQ_HZ = 1760;
const MIN_SPAN_DEG = 1e-3;
const MAX_PROGRESS = 1.15;

const MASTER_GAIN_SCALE = 0.22;
const FIFTH_RATIO = 1.5;
const FIFTH_HARMONIC_GAIN = 0.18;

const FILTER_BASE_HZ = 900;
const FILTER_HOLD_MAX_HZ = 1400;
const FILTER_COMPENSATION_HZ = 480;
const FILTER_Q = 0.7;

const VOICE_GAIN_ACTIVE = 0.28;
const VOICE_GAIN_HOLD_MAX = 0.42;

const COMPENSATION_THROTTLE_MS = 2500;
const SAFETY_PAUSE_THROTTLE_MS = 2000;

const OPPOSITION_PENTATONIC_HZ = [523.25, 587.33, 659.25, 783.99] as const;

const ACTIVE_FSM_STATES = new Set(['ascending', 'descending', 'holding']);
const VALID_MODES = new Set<SonificationMode>(['harmonic', 'minimal', 'off']);

const DEFAULT_CONFIG: SonificationConfig = {
  enabled: true,
  volume: 0.7,
  mode: 'harmonic',
  baseFreqHz: DEFAULT_BASE_FREQ_HZ,
};

interface AudioGraph {
  ctx: AudioContext;
  masterGain: GainNode;
  limiter: DynamicsCompressorNode | null;
  voiceGain: GainNode;
  voiceFilter: BiquadFilterNode;
  primaryOsc: OscillatorNode | null;
  fifthOsc: OscillatorNode | null;
  fifthGain: GainNode;
}

interface ActiveOneShot {
  stopAndDisconnect: () => void;
}

interface ToneOptions {
  freqHz: number;
  startOffsetS: number;
  durationS: number;
  peakGain: number;
  type?: OscillatorType;
  attackS?: number;
  filterHz?: number;
}

interface AudioContextGlobal {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
  window?: {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function resolveAudioContextCtor(): (typeof AudioContext) | null {
  const g = globalThis as unknown as AudioContextGlobal;
  const ctor =
    g.AudioContext ??
    g.webkitAudioContext ??
    g.window?.AudioContext ??
    g.window?.webkitAudioContext;
  return typeof ctor === 'function' ? ctor : null;
}

function setSmoothTarget(param: AudioParam, target: number, now: number, timeConstant: number): void {
  if (typeof param.setTargetAtTime === 'function') {
    param.setTargetAtTime(target, now, timeConstant);
  } else if (typeof param.linearRampToValueAtTime === 'function') {
    param.linearRampToValueAtTime(target, now + timeConstant);
  } else {
    param.value = target;
  }
}

function safeDisconnect(node: { disconnect: () => void } | null | undefined): void {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // Ignore already-disconnected audio node errors during teardown.
  }
}

/**
 * Maps a joint angle smoothly across normalized progress `[0, 1.15]` to a
 * one-octave musical pitch ratio (`baseFreqHz * 2^t`, default `220 -> 440 Hz`).
 * Supports descending ranges (`targetDeg < restDeg`) and returns `baseFreqHz`
 * for non-finite inputs or degenerate spans.
 */
export function mapAngleToFrequencyHz(
  angleDeg: number,
  restDeg: number,
  targetDeg: number,
  baseFreqHz: number = DEFAULT_BASE_FREQ_HZ,
): number {
  const safeBase =
    Number.isFinite(baseFreqHz) && baseFreqHz > 0 ? baseFreqHz : DEFAULT_BASE_FREQ_HZ;
  if (!Number.isFinite(angleDeg) || !Number.isFinite(restDeg) || !Number.isFinite(targetDeg)) {
    return safeBase;
  }
  const span = targetDeg - restDeg;
  if (Math.abs(span) < MIN_SPAN_DEG) {
    return safeBase;
  }
  const t = clamp((angleDeg - restDeg) / span, 0, MAX_PROGRESS);
  return safeBase * Math.pow(2, (t * 12) / 12);
}

/**
 * Zero-network Web Audio harmonic sonification engine for continuous ROM
 * proprioceptive feedback and gentle one-shot clinical cues.
 */
export class SonificationEngine {
  private config: SonificationConfig;
  private graph: AudioGraph | null = null;
  private readonly activeOneShots = new Set<ActiveOneShot>();
  private lastCompensationCueMs = -Infinity;
  private lastSafetyPauseMs = -Infinity;
  private disposed = false;

  constructor(initial?: Partial<SonificationConfig>) {
    this.config = { ...DEFAULT_CONFIG };
    if (initial) {
      this.applyConfigPatch(initial);
    }
  }

  getConfig(): SonificationConfig {
    return { ...this.config };
  }

  configure(partial: Partial<SonificationConfig>): void {
    this.applyConfigPatch(partial);
    if (this.disposed || !this.graph || this.graph.ctx.state === 'closed') {
      return;
    }
    const now = this.graph.ctx.currentTime;
    setSmoothTarget(this.graph.masterGain.gain, this.targetMasterGain(), now, 0.03);
    if (!this.config.enabled || this.config.mode !== 'harmonic') {
      this.silence();
      this.stopHarmonicOscillators();
    } else {
      this.ensureHarmonicOscillators();
    }
  }

  unlock(): void {
    if (this.disposed) return;

    if (this.graph) {
      if (this.graph.ctx.state === 'suspended') {
        try {
          void Promise.resolve(this.graph.ctx.resume()).catch(() => {});
        } catch {
          // Ignore resume rejections outside a user gesture.
        }
      }
      return;
    }

    const AudioCtx = resolveAudioContextCtor();
    if (!AudioCtx) return;

    let ctx: AudioContext;
    try {
      ctx = new AudioCtx();
    } catch {
      return;
    }

    try {
      const now = ctx.currentTime;
      const masterGain = ctx.createGain();
      const voiceGain = ctx.createGain();
      const voiceFilter = ctx.createBiquadFilter();
      const fifthGain = ctx.createGain();

      masterGain.gain.setValueAtTime(0, now);
      setSmoothTarget(masterGain.gain, this.targetMasterGain(), now, 0.015);

      voiceGain.gain.setValueAtTime(0, now);

      voiceFilter.type = 'lowpass';
      voiceFilter.frequency.setValueAtTime(FILTER_BASE_HZ, now);
      voiceFilter.Q.setValueAtTime(FILTER_Q, now);

      fifthGain.gain.setValueAtTime(FIFTH_HARMONIC_GAIN, now);

      fifthGain.connect(voiceFilter);
      voiceFilter.connect(voiceGain);
      voiceGain.connect(masterGain);

      let limiter: DynamicsCompressorNode | null = null;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        limiter = ctx.createDynamicsCompressor();
        limiter.threshold.setValueAtTime(-10, now);
        limiter.knee.setValueAtTime(6, now);
        limiter.ratio.setValueAtTime(12, now);
        limiter.attack.setValueAtTime(0.003, now);
        limiter.release.setValueAtTime(0.15, now);
        masterGain.connect(limiter);
        limiter.connect(ctx.destination);
      } else {
        masterGain.connect(ctx.destination);
      }

      this.graph = {
        ctx,
        masterGain,
        limiter,
        voiceGain,
        voiceFilter,
        primaryOsc: null,
        fifthOsc: null,
        fifthGain,
      };

      if (this.config.enabled && this.config.mode === 'harmonic') {
        this.ensureHarmonicOscillators();
      }

      if (ctx.state === 'suspended') {
        void Promise.resolve(ctx.resume()).catch(() => {});
      }
    } catch {
      try {
        void Promise.resolve(ctx.close()).catch(() => {});
      } catch {
        // Ignore cleanup errors on partial graph construction.
      }
    }
  }

  update(frame: SonificationFrame): void {
    if (this.disposed || !this.graph || this.graph.ctx.state === 'closed') {
      return;
    }

    const { ctx, voiceGain, voiceFilter } = this.graph;
    const now = ctx.currentTime;
    const state = frame.fsmState.toLowerCase();

    if (
      !this.config.enabled ||
      this.config.mode !== 'harmonic' ||
      frame.suggestPause ||
      !ACTIVE_FSM_STATES.has(state)
    ) {
      setSmoothTarget(voiceGain.gain, 0, now, 0.08);
      return;
    }

    this.ensureHarmonicOscillators();
    if (!this.graph.primaryOsc || !this.graph.fifthOsc) {
      return;
    }

    const freqHz = mapAngleToFrequencyHz(
      frame.angleDeg,
      frame.restDeg,
      frame.targetDeg,
      this.config.baseFreqHz,
    );
    const hold =
      state === 'holding' && Number.isFinite(frame.holdProgress)
        ? clamp(frame.holdProgress, 0, 1)
        : 0;

    const targetGain = VOICE_GAIN_ACTIVE + hold * (VOICE_GAIN_HOLD_MAX - VOICE_GAIN_ACTIVE);
    const openCutoff = FILTER_BASE_HZ + hold * (FILTER_HOLD_MAX_HZ - FILTER_BASE_HZ);
    const targetCutoff = frame.hasCompensation ? FILTER_COMPENSATION_HZ : openCutoff;

    setSmoothTarget(this.graph.primaryOsc.frequency, freqHz, now, 0.05);
    setSmoothTarget(this.graph.fifthOsc.frequency, freqHz * FIFTH_RATIO, now, 0.05);
    setSmoothTarget(voiceGain.gain, targetGain, now, 0.06);
    setSmoothTarget(voiceFilter.frequency, targetCutoff, now, 0.08);
  }

  silence(): void {
    if (this.disposed || !this.graph || this.graph.ctx.state === 'closed') {
      return;
    }
    setSmoothTarget(this.graph.voiceGain.gain, 0, this.graph.ctx.currentTime, 0.04);
  }

  playRepComplete(): void {
    if (!this.canPlayChime()) return;
    this.playTone({ freqHz: 440, startOffsetS: 0, durationS: 0.22, peakGain: 0.5, type: 'sine' });
    this.playTone({
      freqHz: 659.25,
      startOffsetS: 0.11,
      durationS: 0.34,
      peakGain: 0.55,
      type: 'sine',
    });
  }

  playOppositionTap(fingerIndex: number): void {
    if (!this.canPlayChime()) return;
    const len = OPPOSITION_PENTATONIC_HZ.length;
    const idx = Number.isFinite(fingerIndex) ? ((Math.trunc(fingerIndex) % len) + len) % len : 0;
    const freqHz = OPPOSITION_PENTATONIC_HZ[idx] ?? 523.25;
    this.playTone({
      freqHz,
      startOffsetS: 0,
      durationS: 0.12,
      peakGain: 0.45,
      type: 'sine',
      attackS: 0.008,
    });
  }

  playCompensationCue(): void {
    if (!this.canPlayChime()) return;
    const nowMs = Date.now();
    if (nowMs >= this.lastCompensationCueMs && nowMs - this.lastCompensationCueMs < COMPENSATION_THROTTLE_MS) {
      return;
    }
    this.lastCompensationCueMs = nowMs;
    this.playTone({
      freqHz: 196,
      startOffsetS: 0,
      durationS: 0.11,
      peakGain: 0.35,
      type: 'triangle',
      filterHz: 520,
    });
    this.playTone({
      freqHz: 196,
      startOffsetS: 0.15,
      durationS: 0.12,
      peakGain: 0.3,
      type: 'triangle',
      filterHz: 520,
    });
  }

  playSafetyPause(): void {
    if (!this.canPlayChime()) return;
    const nowMs = Date.now();
    if (nowMs >= this.lastSafetyPauseMs && nowMs - this.lastSafetyPauseMs < SAFETY_PAUSE_THROTTLE_MS) {
      return;
    }
    this.lastSafetyPauseMs = nowMs;
    this.playTone({ freqHz: 392, startOffsetS: 0, durationS: 0.24, peakGain: 0.48, type: 'sine' });
    this.playTone({
      freqHz: 293.66,
      startOffsetS: 0.16,
      durationS: 0.38,
      peakGain: 0.45,
      type: 'sine',
    });
  }

  playCalibrationTick(): void {
    if (!this.canPlayChime()) return;
    this.playTone({
      freqHz: 587.33,
      startOffsetS: 0,
      durationS: 0.045,
      peakGain: 0.35,
      type: 'sine',
      attackS: 0.005,
    });
  }

  playCalibrationDone(): void {
    if (!this.canPlayChime()) return;
    this.playTone({ freqHz: 440, startOffsetS: 0, durationS: 0.2, peakGain: 0.42, type: 'sine' });
    this.playTone({
      freqHz: 554.37,
      startOffsetS: 0.09,
      durationS: 0.22,
      peakGain: 0.45,
      type: 'sine',
    });
    this.playTone({
      freqHz: 659.25,
      startOffsetS: 0.18,
      durationS: 0.36,
      peakGain: 0.48,
      type: 'sine',
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const entry of Array.from(this.activeOneShots)) {
      entry.stopAndDisconnect();
    }
    this.activeOneShots.clear();

    const graph = this.graph;
    this.graph = null;
    if (!graph) return;

    this.stopHarmonicOscillators(graph);
    safeDisconnect(graph.fifthGain);
    safeDisconnect(graph.voiceFilter);
    safeDisconnect(graph.voiceGain);
    safeDisconnect(graph.masterGain);
    safeDisconnect(graph.limiter);

    if (graph.ctx.state !== 'closed') {
      try {
        void Promise.resolve(graph.ctx.close()).catch(() => {});
      } catch {
        // Ignore already-closed AudioContext errors.
      }
    }
  }

  private applyConfigPatch(partial: Partial<SonificationConfig>): void {
    if (typeof partial.enabled === 'boolean') {
      this.config.enabled = partial.enabled;
    }
    if (typeof partial.volume === 'number' && Number.isFinite(partial.volume)) {
      this.config.volume = clamp(partial.volume, 0, 1);
    }
    if (partial.mode !== undefined && VALID_MODES.has(partial.mode)) {
      this.config.mode = partial.mode;
    }
    if (typeof partial.baseFreqHz === 'number' && Number.isFinite(partial.baseFreqHz) && partial.baseFreqHz > 0) {
      this.config.baseFreqHz = clamp(partial.baseFreqHz, MIN_BASE_FREQ_HZ, MAX_BASE_FREQ_HZ);
    }
  }

  private targetMasterGain(): number {
    if (!this.config.enabled || this.config.mode === 'off') {
      return 0;
    }
    return clamp(this.config.volume, 0, 1) * MASTER_GAIN_SCALE;
  }

  private ensureHarmonicOscillators(): void {
    const graph = this.graph;
    if (!graph || graph.ctx.state === 'closed' || (graph.primaryOsc && graph.fifthOsc)) {
      return;
    }
    const { ctx, voiceFilter, fifthGain } = graph;
    const now = ctx.currentTime;
    const primaryOsc = ctx.createOscillator();
    const fifthOsc = ctx.createOscillator();

    primaryOsc.type = 'sine';
    primaryOsc.frequency.setValueAtTime(this.config.baseFreqHz, now);

    fifthOsc.type = 'triangle';
    fifthOsc.frequency.setValueAtTime(this.config.baseFreqHz * FIFTH_RATIO, now);

    primaryOsc.connect(voiceFilter);
    fifthOsc.connect(fifthGain);
    primaryOsc.start(now);
    fifthOsc.start(now);
    graph.primaryOsc = primaryOsc;
    graph.fifthOsc = fifthOsc;
  }

  private stopHarmonicOscillators(targetGraph?: AudioGraph): void {
    const graph = targetGraph ?? this.graph;
    if (!graph) return;
    for (const key of ['primaryOsc', 'fifthOsc'] as const) {
      const osc = graph[key];
      graph[key] = null;
      if (!osc) continue;
      try {
        osc.stop();
      } catch {
        // Ignore already-stopped oscillator errors.
      }
      safeDisconnect(osc);
    }
  }

  private canPlayChime(): boolean {
    return (
      !this.disposed &&
      this.graph !== null &&
      this.graph.ctx.state === 'running' &&
      this.config.enabled &&
      this.config.mode !== 'off'
    );
  }

  private playTone(opts: ToneOptions): void {
    if (!this.graph) return;
    const { ctx, masterGain } = this.graph;
    const t0 = ctx.currentTime + Math.max(0, opts.startOffsetS);
    const duration = Math.max(0.01, opts.durationS);
    const attack = Math.min(opts.attackS ?? 0.012, duration * 0.4);
    const end = t0 + duration;
    const peak = Math.max(0.0005, opts.peakGain);

    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    let filter: BiquadFilterNode | null = null;

    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(opts.freqHz, t0);

    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peak, t0 + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, end);

    if (opts.filterHz !== undefined) {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(opts.filterHz, t0);
      osc.connect(filter);
      filter.connect(env);
    } else {
      osc.connect(env);
    }
    env.connect(masterGain);

    const entry: ActiveOneShot = {
      stopAndDisconnect: () => {
        try {
          osc.stop();
        } catch {
          // Ignore already-stopped oscillator errors.
        }
        safeDisconnect(osc);
        safeDisconnect(filter);
        safeDisconnect(env);
      },
    };
    this.activeOneShots.add(entry);

    osc.onended = () => {
      this.activeOneShots.delete(entry);
      safeDisconnect(osc);
      safeDisconnect(filter);
      safeDisconnect(env);
    };

    osc.start(t0);
    osc.stop(end + 0.02);
  }
}
