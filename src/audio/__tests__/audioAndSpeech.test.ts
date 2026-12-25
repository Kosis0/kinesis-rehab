import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockTauriInvoke, mockTauriListen } = vi.hoisted(() => ({
  mockTauriInvoke: vi.fn(),
  mockTauriListen: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockTauriInvoke,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: mockTauriListen,
}));

import { CueSpeechQueue } from '../cueQueue';
import { SonificationEngine, mapAngleToFrequencyHz } from '../sonification';
import { SpeechBridge, isTauriRuntime, selectPreferredLocalVoice } from '../speechBridge';
import type { SonificationFrame, SpeechStatus, VoiceCommandEvent } from '../types';

interface MockAudioParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
}

function createMockAudioParam(initial = 0): MockAudioParam {
  const param: MockAudioParam = {
    value: initial,
    setValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    exponentialRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
  };
  return param;
}

class MockOscillatorNode {
  type: OscillatorType = 'sine';
  frequency = createMockAudioParam(440);
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class MockGainNode {
  gain = createMockAudioParam(1);
  connect = vi.fn();
  disconnect = vi.fn();
}

class MockBiquadFilterNode {
  type: BiquadFilterType = 'lowpass';
  frequency = createMockAudioParam(350);
  Q = createMockAudioParam(1);
  connect = vi.fn();
  disconnect = vi.fn();
}

class MockAnalyserNode {
  fftSize = 2048;
  sampleValue = 0;
  connect = vi.fn();
  disconnect = vi.fn();
  getFloatTimeDomainData = vi.fn((buf: Float32Array) => {
    buf.fill(this.sampleValue);
  });
}

class MockMediaStreamSourceNode {
  connect = vi.fn();
  disconnect = vi.fn();
}

class MockAudioContext {
  static instances: MockAudioContext[] = [];
  state: AudioContextState = 'running';
  currentTime = 1.0;
  destination = { kind: 'destination' };
  oscillators: MockOscillatorNode[] = [];
  gains: MockGainNode[] = [];
  filters: MockBiquadFilterNode[] = [];
  analysers: MockAnalyserNode[] = [];
  sources: MockMediaStreamSourceNode[] = [];
  closeShouldReject = false;

  constructor() {
    MockAudioContext.instances.push(this);
  }

  createOscillator = vi.fn(() => {
    const osc = new MockOscillatorNode();
    this.oscillators.push(osc);
    return osc;
  });

  createGain = vi.fn(() => {
    const gain = new MockGainNode();
    this.gains.push(gain);
    return gain;
  });

  createBiquadFilter = vi.fn(() => {
    const filter = new MockBiquadFilterNode();
    this.filters.push(filter);
    return filter;
  });

  createAnalyser = vi.fn(() => {
    const analyser = new MockAnalyserNode();
    this.analysers.push(analyser);
    return analyser;
  });

  createMediaStreamSource = vi.fn(() => {
    const source = new MockMediaStreamSourceNode();
    this.sources.push(source);
    return source;
  });

  resume = vi.fn(async () => {
    this.state = 'running';
  });

  close = vi.fn(async () => {
    if (this.closeShouldReject) {
      throw new Error('InvalidStateError: already closed');
    }
    this.state = 'closed';
  });
}

class MockUtterance {
  text: string;
  rate = 1;
  pitch = 1;
  lang = '';
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<(ev: Event) => void>>();

  addEventListener(type: string, listener: (ev: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, ev: Omit<Partial<KeyboardEvent>, 'target'> & { target?: unknown }): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(ev as unknown as Event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeFrame(overrides: Partial<SonificationFrame> = {}): SonificationFrame {
  return {
    angleDeg: 0,
    restDeg: 0,
    targetDeg: 100,
    fsmState: 'ascending',
    holdProgress: 0,
    suggestPause: false,
    hasCompensation: false,
    ...overrides,
  };
}

function setGlobal(key: string, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
}

function deleteGlobal(key: string): void {
  Reflect.deleteProperty(globalThis, key);
}

describe('mapAngleToFrequencyHz', () => {
  it('maps rest to baseFreqHz and target to one octave above by default', () => {
    expect(mapAngleToFrequencyHz(0, 0, 90)).toBeCloseTo(220, 6);
    expect(mapAngleToFrequencyHz(45, 0, 90)).toBeCloseTo(220 * Math.SQRT2, 6);
    expect(mapAngleToFrequencyHz(90, 0, 90)).toBeCloseTo(440, 6);
  });

  it('clamps below rest to 0 and overshoot to 1.15', () => {
    expect(mapAngleToFrequencyHz(-30, 0, 90, 220)).toBeCloseTo(220, 6);
    expect(mapAngleToFrequencyHz(150, 0, 90, 220)).toBeCloseTo(220 * Math.pow(2, 1.15), 6);
  });

  it('supports inverted ranges where targetDeg < restDeg', () => {
    expect(mapAngleToFrequencyHz(180, 180, 90, 200)).toBeCloseTo(200, 6);
    expect(mapAngleToFrequencyHz(90, 180, 90, 200)).toBeCloseTo(400, 6);
  });

  it('returns baseFreqHz for non-finite inputs and degenerate spans', () => {
    expect(mapAngleToFrequencyHz(Number.NaN, 0, 90, 261.63)).toBe(261.63);
    expect(mapAngleToFrequencyHz(Number.POSITIVE_INFINITY, 0, 90, 261.63)).toBe(261.63);
    expect(mapAngleToFrequencyHz(45, Number.NaN, 90, 261.63)).toBe(261.63);
    expect(mapAngleToFrequencyHz(45, 0, Number.NEGATIVE_INFINITY, 261.63)).toBe(261.63);
    expect(mapAngleToFrequencyHz(45, 50, 50.0005, 261.63)).toBe(261.63);
    expect(mapAngleToFrequencyHz(0, 0, 90, Number.NaN)).toBe(220);
    expect(mapAngleToFrequencyHz(45, 0, 90, Number.NaN)).toBeCloseTo(220 * Math.SQRT2, 6);
  });
});

describe('SonificationEngine', () => {
  beforeEach(() => {
    MockAudioContext.instances = [];
    deleteGlobal('AudioContext');
    deleteGlobal('webkitAudioContext');
    deleteGlobal('window');
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    deleteGlobal('AudioContext');
    deleteGlobal('webkitAudioContext');
    deleteGlobal('window');
  });

  it('is a safe no-op when Web Audio API is unavailable', () => {
    const engine = new SonificationEngine({ volume: 1.5, baseFreqHz: 240 });
    expect(engine.getConfig()).toEqual({
      enabled: true,
      volume: 1,
      mode: 'harmonic',
      baseFreqHz: 240,
    });

    expect(() => {
      engine.unlock();
      engine.update(makeFrame({ angleDeg: 50 }));
      engine.playRepComplete();
      engine.playOppositionTap(2);
      engine.playCompensationCue();
      engine.playSafetyPause();
      engine.playCalibrationTick();
      engine.playCalibrationDone();
      engine.silence();
      engine.configure({ enabled: false });
      engine.dispose();
      engine.dispose();
    }).not.toThrow();
  });

  it('lazily constructs the harmonic voice graph on unlock and updates smoothly', () => {
    setGlobal('AudioContext', MockAudioContext);
    const engine = new SonificationEngine({ volume: 1, mode: 'harmonic', baseFreqHz: 220 });

    expect(MockAudioContext.instances).toHaveLength(0);
    engine.unlock();
    expect(MockAudioContext.instances).toHaveLength(1);

    const ctx = MockAudioContext.instances[0]!;
    // masterGain, voiceGain, fifthGain
    expect(ctx.gains).toHaveLength(3);
    const [masterGain, voiceGain, fifthGain] = ctx.gains;
    expect(masterGain!.gain.setTargetAtTime).toHaveBeenCalledWith(0.22, 1.0, 0.015);
    expect(voiceGain!.gain.value).toBe(0);
    expect(fifthGain!.gain.value).toBeCloseTo(0.18, 6);

    // primaryOsc (sine) + fifthOsc (triangle)
    expect(ctx.oscillators).toHaveLength(2);
    const [primaryOsc, fifthOsc] = ctx.oscillators;
    expect(primaryOsc!.type).toBe('sine');
    expect(primaryOsc!.frequency.value).toBe(220);
    expect(fifthOsc!.type).toBe('triangle');
    expect(fifthOsc!.frequency.value).toBe(330);
    expect(primaryOsc!.start).toHaveBeenCalledTimes(1);
    expect(fifthOsc!.start).toHaveBeenCalledTimes(1);

    // lowpass filter
    expect(ctx.filters).toHaveLength(1);
    const filter = ctx.filters[0]!;
    expect(filter.type).toBe('lowpass');
    expect(filter.frequency.value).toBe(900);

    // Calling unlock again when suspended resumes without creating a second AudioContext
    ctx.state = 'suspended';
    engine.unlock();
    expect(MockAudioContext.instances).toHaveLength(1);
    expect(ctx.resume).toHaveBeenCalledTimes(1);

    // Ascending at full target -> 440 Hz primary, 660 Hz fifth, gain 0.28, filter 900 Hz
    engine.update(makeFrame({ angleDeg: 100, fsmState: 'ascending' }));
    expect(primaryOsc!.frequency.value).toBeCloseTo(440, 5);
    expect(fifthOsc!.frequency.value).toBeCloseTo(660, 5);
    expect(voiceGain!.gain.value).toBeCloseTo(0.28, 5);
    expect(filter.frequency.value).toBeCloseTo(900, 5);

    // Holding at 100% progress -> gain 0.42, filter opens to 1400 Hz
    engine.update(makeFrame({ angleDeg: 100, fsmState: 'holding', holdProgress: 1 }));
    expect(voiceGain!.gain.value).toBeCloseTo(0.42, 5);
    expect(filter.frequency.value).toBeCloseTo(1400, 5);

    // Compensation darkens filter to 480 Hz
    engine.update(
      makeFrame({ angleDeg: 100, fsmState: 'holding', holdProgress: 1, hasCompensation: true }),
    );
    expect(filter.frequency.value).toBeCloseTo(480, 5);

    // Idle fades continuous gain to 0 with timeConstant = 0.08
    voiceGain!.gain.setTargetAtTime.mockClear();
    engine.update(makeFrame({ angleDeg: 10, fsmState: 'idle' }));
    expect(voiceGain!.gain.setTargetAtTime).toHaveBeenCalledWith(0, 1.0, 0.08);

    // suggestPause fades continuous gain to 0
    engine.update(makeFrame({ angleDeg: 80, fsmState: 'ascending' }));
    voiceGain!.gain.setTargetAtTime.mockClear();
    engine.update(makeFrame({ angleDeg: 80, fsmState: 'ascending', suggestPause: true }));
    expect(voiceGain!.gain.setTargetAtTime).toHaveBeenCalledWith(0, 1.0, 0.08);

    // silence() smoothly ramps continuous gain to 0
    engine.update(makeFrame({ angleDeg: 80, fsmState: 'descending' }));
    expect(voiceGain!.gain.value).toBeCloseTo(0.28, 5);
    engine.silence();
    expect(voiceGain!.gain.value).toBe(0);

    engine.dispose();
  });

  it('plays chimes in harmonic and minimal modes, mutes in off/disabled, and throttles cues', () => {
    setGlobal('AudioContext', MockAudioContext);
    const engine = new SonificationEngine({ mode: 'harmonic', volume: 0.5 });
    engine.unlock();
    const ctx = MockAudioContext.instances[0]!;
    const initialOscCount = ctx.oscillators.length; // 2 drone oscillators

    // Rep complete: 440 -> 659.25 Hz
    engine.playRepComplete();
    expect(ctx.oscillators).toHaveLength(initialOscCount + 2);
    expect(ctx.oscillators[initialOscCount]!.frequency.value).toBeCloseTo(440, 2);
    expect(ctx.oscillators[initialOscCount + 1]!.frequency.value).toBeCloseTo(659.25, 2);

    // Opposition taps across pentatonic C5, D5, E5, G5 (including wrap & negative)
    const tapStart = ctx.oscillators.length;
    [0, 1, 2, 3, 4, -1].forEach((idx) => engine.playOppositionTap(idx));
    expect(ctx.oscillators.slice(tapStart).map((o) => o.frequency.value)).toEqual([
      523.25, 587.33, 659.25, 783.99, 523.25, 783.99,
    ]);

    // Calibration tick (587.33) and done triad (440, 554.37, 659.25)
    const calStart = ctx.oscillators.length;
    engine.playCalibrationTick();
    engine.playCalibrationDone();
    expect(ctx.oscillators.slice(calStart).map((o) => o.frequency.value)).toEqual([
      587.33, 440, 554.37, 659.25,
    ]);

    // Compensation cue double pulse (196 Hz), throttled >= 2500 ms
    const compStart = ctx.oscillators.length;
    engine.playCompensationCue();
    expect(ctx.oscillators).toHaveLength(compStart + 2);
    expect(ctx.oscillators[compStart]!.frequency.value).toBe(196);
    expect(ctx.oscillators[compStart + 1]!.frequency.value).toBe(196);

    vi.advanceTimersByTime(2499);
    engine.playCompensationCue();
    expect(ctx.oscillators).toHaveLength(compStart + 2);

    vi.advanceTimersByTime(1);
    engine.playCompensationCue();
    expect(ctx.oscillators).toHaveLength(compStart + 4);

    // Safety pause descending two-note (392 -> 293.66 Hz), throttled >= 2000 ms
    const safeStart = ctx.oscillators.length;
    engine.playSafetyPause();
    expect(ctx.oscillators).toHaveLength(safeStart + 2);
    expect(ctx.oscillators[safeStart]!.frequency.value).toBeCloseTo(392, 2);
    expect(ctx.oscillators[safeStart + 1]!.frequency.value).toBeCloseTo(293.66, 2);

    vi.advanceTimersByTime(1999);
    engine.playSafetyPause();
    expect(ctx.oscillators).toHaveLength(safeStart + 2);

    vi.advanceTimersByTime(1);
    engine.playSafetyPause();
    expect(ctx.oscillators).toHaveLength(safeStart + 4);

    // Minimal mode: silences drone but keeps chimes active
    const voiceGain = ctx.gains[1]!;
    engine.update(makeFrame({ angleDeg: 60, fsmState: 'ascending' }));
    expect(voiceGain.gain.value).toBeCloseTo(0.28, 5);
    engine.configure({ mode: 'minimal' });
    expect(voiceGain.gain.value).toBe(0);
    engine.update(makeFrame({ angleDeg: 80, fsmState: 'ascending' }));
    expect(voiceGain.gain.value).toBe(0);

    const minimalCount = ctx.oscillators.length;
    engine.playCalibrationTick();
    expect(ctx.oscillators).toHaveLength(minimalCount + 1);

    // Off mode and enabled=false silence chimes and master gain
    engine.configure({ mode: 'off' });
    expect(ctx.gains[0]!.gain.value).toBe(0);
    const offCount = ctx.oscillators.length;
    engine.playRepComplete();
    engine.playCalibrationTick();
    expect(ctx.oscillators).toHaveLength(offCount);

    engine.configure({ mode: 'harmonic', enabled: false });
    expect(ctx.gains[0]!.gain.value).toBe(0);
    engine.playRepComplete();
    expect(ctx.oscillators).toHaveLength(offCount);

    engine.dispose();
  });

  it('stops and disconnects oscillators and closes AudioContext safely on dispose', () => {
    setGlobal('AudioContext', MockAudioContext);
    const engine = new SonificationEngine();
    engine.unlock();
    engine.playRepComplete();

    const ctx = MockAudioContext.instances[0]!;
    ctx.closeShouldReject = true;
    const [primaryOsc, fifthOsc, chime1, chime2] = ctx.oscillators;

    expect(() => engine.dispose()).not.toThrow();
    expect(primaryOsc!.stop).toHaveBeenCalled();
    expect(primaryOsc!.disconnect).toHaveBeenCalled();
    expect(fifthOsc!.stop).toHaveBeenCalled();
    expect(fifthOsc!.disconnect).toHaveBeenCalled();
    expect(chime1!.stop).toHaveBeenCalled();
    expect(chime2!.stop).toHaveBeenCalled();
    expect(ctx.close).toHaveBeenCalledTimes(1);

    // Post-dispose operations are safe no-ops
    const countAfterDispose = ctx.oscillators.length;
    engine.unlock();
    engine.update(makeFrame({ angleDeg: 50 }));
    engine.playRepComplete();
    expect(ctx.oscillators).toHaveLength(countAfterDispose);
  });
});

describe('CueSpeechQueue', () => {
  it('speaks when idle, preempts on strictly higher priority or interrupt with >= priority', () => {
    const q = new CueSpeechQueue();
    expect(q.getActive()).toBeNull();
    expect(q.getPendingCount()).toBe(0);

    const r1 = q.enqueue({ code: 'c_info', text: 'Lift slowly', priority: 'info' }, 1000);
    expect(r1.action).toBe('speak');
    expect(q.getActive()?.code).toBe('c_info');

    // Equal priority without interrupt queues
    const r2 = q.enqueue({ code: 'c_info_2', text: 'Keep breathing', priority: 'info' }, 1100);
    expect(r2.action).toBe('queued');
    expect(q.getPendingCount()).toBe(1);

    // Strictly higher priority preempts
    const r3 = q.enqueue(
      { code: 'c_form', text: 'Relax your shoulder', priority: 'form_correction' },
      1200,
    );
    expect(r3.action).toBe('preempt');
    expect(q.getActive()?.code).toBe('c_form');

    // Lower priority WITH interrupt does NOT preempt
    const r4 = q.enqueue(
      { code: 'c_info_3', text: 'Nice pace', priority: 'info', interrupt: true },
      1250,
    );
    expect(r4.action).toBe('queued');
    expect(q.getActive()?.code).toBe('c_form');

    // Equal priority WITH interrupt preempts
    const r5 = q.enqueue(
      { code: 'c_form_2', text: 'Keep torso upright', priority: 'form_correction', interrupt: true },
      1300,
    );
    expect(r5.action).toBe('preempt');
    expect(q.getActive()?.code).toBe('c_form_2');
  });

  it('enforces per-code cooldowns and zero cooldown for safety_pause', () => {
    const q = new CueSpeechQueue();

    expect(q.enqueue({ code: 'info_a', text: 'One', priority: 'info' }, 1000).action).toBe('speak');
    q.onSpeechEnded(1100);
    expect(q.enqueue({ code: 'info_a', text: 'Two', priority: 'info' }, 2999)).toEqual({
      action: 'dropped',
      reason: 'cooldown',
    });
    expect(q.enqueue({ code: 'info_a', text: 'Three', priority: 'info' }, 3000).action).toBe('speak');
    q.onSpeechEnded(3100);

    // form_correction cooldown: 3500 ms
    expect(q.enqueue({ code: 'fc', text: 'Posture', priority: 'form_correction' }, 4000).action).toBe('speak');
    q.onSpeechEnded(4100);
    expect(q.enqueue({ code: 'fc', text: 'Posture', priority: 'form_correction' }, 7499)).toEqual({
      action: 'dropped',
      reason: 'cooldown',
    });
    expect(q.enqueue({ code: 'fc', text: 'Posture', priority: 'form_correction' }, 7500).action).toBe('speak');
    q.onSpeechEnded(7600);

    // fatigue_warning cooldown: 4000 ms
    expect(q.enqueue({ code: 'fw', text: 'Rest soon', priority: 'fatigue_warning' }, 10_000).action).toBe('speak');
    q.onSpeechEnded(10_100);
    expect(q.enqueue({ code: 'fw', text: 'Rest soon', priority: 'fatigue_warning' }, 13_999)).toEqual({
      action: 'dropped',
      reason: 'cooldown',
    });
    expect(q.enqueue({ code: 'fw', text: 'Rest soon', priority: 'fatigue_warning' }, 14_000).action).toBe('speak');
    q.onSpeechEnded(14_100);

    // safety_pause cooldown: 0 ms (never dropped even at identical timestamp)
    expect(q.enqueue({ code: 'sp', text: 'Pause now', priority: 'safety_pause' }, 20_000).action).toBe('speak');
    q.onSpeechEnded(20_000);
    expect(q.enqueue({ code: 'sp', text: 'Pause now', priority: 'safety_pause' }, 20_000).action).toBe('speak');
  });

  it('caps pending depth at 2 by evicting lowest-priority / oldest and pops highest-priority next', () => {
    const q = new CueSpeechQueue();
    q.enqueue({ code: 'active', text: 'Hold steady', priority: 'fatigue_warning' }, 0);

    expect(q.enqueue({ code: 'i1', text: 'Info 1', priority: 'info' }, 10).action).toBe('queued');
    expect(q.enqueue({ code: 'i2', text: 'Info 2', priority: 'info' }, 20).action).toBe('queued');
    expect(q.getPendingCount()).toBe(2);

    // Equal priority evicts oldest (i1) -> [i2, i3]
    expect(q.enqueue({ code: 'i3', text: 'Info 3', priority: 'info' }, 30).action).toBe('queued');
    expect(q.getPendingCount()).toBe(2);

    // Higher priority form_correction evicts oldest lowest-priority (i2) -> [i3, f1]
    expect(q.enqueue({ code: 'f1', text: 'Form 1', priority: 'form_correction' }, 40).action).toBe('queued');
    expect(q.getPendingCount()).toBe(2);

    // Another form_correction evicts remaining info (i3) -> [f1, f2]
    expect(q.enqueue({ code: 'f2', text: 'Form 2', priority: 'form_correction' }, 50).action).toBe('queued');
    expect(q.getPendingCount()).toBe(2);

    // Lower priority info dropped when both slots hold higher priority
    expect(q.enqueue({ code: 'i4', text: 'Info 4', priority: 'info' }, 60)).toEqual({
      action: 'dropped',
      reason: 'queue_full',
    });

    // Pops highest-priority oldest first: f1, then f2, then null
    expect(q.onSpeechEnded(100)?.code).toBe('f1');
    expect(q.onSpeechEnded(200)?.code).toBe('f2');
    expect(q.onSpeechEnded(300)).toBeNull();
  });

  it('tracks echo suppression during active speech and 250 ms hangover, and clears cleanly', () => {
    const q = new CueSpeechQueue();
    expect(q.isEchoSuppressed(1000)).toBe(false);

    q.enqueue({ code: 'hello', text: 'Begin session', priority: 'info' }, 1000);
    expect(q.isEchoSuppressed(1000)).toBe(true);
    expect(q.isEchoSuppressed(1500)).toBe(true);

    q.onSpeechEnded(2000);
    expect(q.getActive()).toBeNull();
    expect(q.isEchoSuppressed(2000)).toBe(true);
    expect(q.isEchoSuppressed(2249)).toBe(true);
    expect(q.isEchoSuppressed(2250)).toBe(false);

    q.enqueue({ code: 'x', text: 'Active', priority: 'info' }, 3000);
    q.enqueue({ code: 'y', text: 'Queued', priority: 'info' }, 3010);
    q.clear();
    expect(q.getActive()).toBeNull();
    expect(q.getPendingCount()).toBe(0);
    expect(q.isEchoSuppressed(3020)).toBe(false);
  });

  it('drops empty or whitespace-only cues', () => {
    const q = new CueSpeechQueue();
    expect(q.enqueue({ code: 'blank', text: '   ', priority: 'safety_pause' }, 0)).toEqual({
      action: 'dropped',
      reason: 'empty',
    });
  });
});

describe('SpeechBridge', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');

  beforeEach(() => {
    MockAudioContext.instances = [];
    mockTauriInvoke.mockReset();
    mockTauriListen.mockReset();
    deleteGlobal('window');
    deleteGlobal('AudioContext');
    deleteGlobal('webkitAudioContext');
    deleteGlobal('SpeechSynthesisUtterance');
    deleteGlobal('navigator');
    deleteGlobal('fetch');
    vi.useFakeTimers();
    vi.setSystemTime(50_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    deleteGlobal('window');
    deleteGlobal('AudioContext');
    deleteGlobal('webkitAudioContext');
    deleteGlobal('SpeechSynthesisUtterance');
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    } else {
      deleteGlobal('navigator');
    }
    if (originalFetch) {
      Object.defineProperty(globalThis, 'fetch', originalFetch);
    } else {
      deleteGlobal('fetch');
    }
  });

  it('selectPreferredLocalVoice favors natural/neural local voices over robotic legacy ones', () => {
    const voices = [
      { name: 'Microsoft David Desktop', lang: 'en-US', localService: true, default: true },
      { name: 'Microsoft Aria Online (Natural)', lang: 'en-US', localService: false, default: false },
      { name: 'Samantha', lang: 'en-US', localService: true, default: false },
      { name: 'eSpeak en', lang: 'en-GB', localService: true, default: false },
    ] as unknown as SpeechSynthesisVoice[];

    const chosen = selectPreferredLocalVoice(voices);
    expect(chosen?.name).toBe('Microsoft Aria Online (Natural)');

    expect(selectPreferredLocalVoice([])).toBeNull();
  });

  it('detects Tauri runtime cleanly and initializes browser fallback when absent', async () => {
    expect(isTauriRuntime()).toBe(false);

    const bridge = new SpeechBridge();
    expect(bridge.getStatus().backend).toBe('browser_fallback');
    expect(bridge.getStatus().ttsAvailable).toBe(false);

    const models = await bridge.verifyModels();
    expect(models.map((m) => m.id)).toEqual(['silero-vad', 'sherpa-onnx-kws-zipformer-en']);
    expect(models.every((m) => m.message.includes('Native KWS runs inside the Tauri desktop app'))).toBe(
      true,
    );

    // Also verifies manifest parsing when fetch returns /models/manifest.json
    setGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          models: [
            { id: 'silero-vad', filename: 'silero_vad.onnx', sha256: 'a'.repeat(64) },
          ],
        }),
      })),
    );
    const parsedModels = await bridge.verifyModels();
    expect(parsedModels[0]?.message).toContain('SHA-256');
    expect(parsedModels[1]?.message).toContain('missing');

    bridge.dispose();
    expect(mockTauriInvoke).not.toHaveBeenCalled();
    expect(mockTauriListen).not.toHaveBeenCalled();

    setGlobal('window', { __TAURI_INTERNALS__: {} });
    expect(isTauriRuntime()).toBe(true);
  });

  it('speaks cues via local speechSynthesis with queue preemption, mute, and echo hangover', async () => {
    const spoken: MockUtterance[] = [];
    const synth = {
      speak: vi.fn((u: MockUtterance) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
    };
    setGlobal('window', { speechSynthesis: synth, SpeechSynthesisUtterance: MockUtterance });
    setGlobal('SpeechSynthesisUtterance', MockUtterance);

    const statuses: SpeechStatus[] = [];
    const bridge = new SpeechBridge({ onStatus: (s) => statuses.push(s) });
    expect(bridge.getStatus().ttsAvailable).toBe(true);

    await bridge.speakCue({ code: 'c1', text: 'Raise slowly', priority: 'info' });
    expect(synth.speak).toHaveBeenCalledTimes(1);
    expect(spoken[0]?.rate).toBe(0.94);
    expect(spoken[0]?.pitch).toBe(1.0);
    expect(spoken[0]?.lang).toBe('en-US');
    expect(bridge.getStatus().speaking).toBe(true);
    expect(bridge.getStatus().echoSuppressed).toBe(true);

    // Queue same priority
    await bridge.speakCue({ code: 'c2', text: 'Good posture', priority: 'info' });
    expect(synth.speak).toHaveBeenCalledTimes(1);

    // Preempt with higher priority; simulate stale onerror firing for cancelled utterance
    await bridge.speakCue({ code: 'c3', text: 'Pause right away', priority: 'safety_pause' });
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(synth.speak).toHaveBeenCalledTimes(2);
    expect(spoken[1]?.text).toBe('Pause right away');

    spoken[0]?.onerror?.();
    expect(bridge.getStatus().speaking).toBe(true); // stale callback ignored

    // Finish safety cue -> drains queued c2
    spoken[1]?.onend?.();
    expect(synth.speak).toHaveBeenCalledTimes(3);
    expect(spoken[2]?.text).toBe('Good posture');

    // Finish c2 -> speaking false, echoSuppressed true for 250 ms hangover
    spoken[2]?.onend?.();
    expect(bridge.getStatus().speaking).toBe(false);
    expect(bridge.getStatus().echoSuppressed).toBe(true);

    vi.advanceTimersByTime(249);
    expect(bridge.getStatus().echoSuppressed).toBe(true);
    vi.advanceTimersByTime(1);
    expect(bridge.getStatus().echoSuppressed).toBe(false);

    // Muting suppresses new cues
    await bridge.setMuted(true);
    await bridge.speakCue({ code: 'c4', text: 'Muted cue', priority: 'info' });
    expect(synth.speak).toHaveBeenCalledTimes(3);
    expect(statuses.at(-1)?.muted).toBe(true);

    bridge.dispose();
  });

  it('monitors local browser mic RMS/VAD, suppresses VAD during TTS, and handles denied mic', async () => {
    const trackStop = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: trackStop }],
      getAudioTracks: () => [{ label: 'USB Studio Mic', stop: trackStop }],
    };
    const synth = { speak: vi.fn(), cancel: vi.fn() };

    setGlobal('AudioContext', MockAudioContext);
    setGlobal('SpeechSynthesisUtterance', MockUtterance);
    setGlobal('window', { AudioContext: MockAudioContext, speechSynthesis: synth });
    setGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => fakeStream),
        enumerateDevices: vi.fn(async () => [
          { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
          { kind: 'audioinput', deviceId: 'mic1', label: 'USB Studio Mic' },
        ]),
      },
    });

    const bridge = new SpeechBridge();
    const devices = await bridge.listDevices();
    expect(devices).toHaveLength(1);
    expect(devices[0]?.id).toBe('mic1');

    const started = await bridge.startListening('mic1');
    expect(started.listening).toBe(true);
    expect(started.state).toBe('listening');
    expect(started.inputDevice).toBe('USB Studio Mic');

    const ctx = MockAudioContext.instances[0]!;
    const analyser = ctx.analysers[0]!;
    expect(analyser.fftSize).toBe(512);
    expect(analyser.connect).not.toHaveBeenCalled(); // never loop mic back to speakers

    // Below VAD threshold (0.035)
    analyser.sampleValue = 0.01;
    vi.advanceTimersByTime(100);
    expect(bridge.getStatus().micLevel01).toBeCloseTo(0.01, 3);
    expect(bridge.getStatus().vadActive).toBe(false);

    // Above VAD threshold
    analyser.sampleValue = 0.12;
    vi.advanceTimersByTime(100);
    expect(bridge.getStatus().micLevel01).toBeCloseTo(0.12, 3);
    expect(bridge.getStatus().vadActive).toBe(true);

    // Echo suppression during TTS suppresses VAD
    await bridge.speakCue({ code: 'tts', text: 'Hold', priority: 'info' });
    vi.advanceTimersByTime(100);
    expect(bridge.getStatus().echoSuppressed).toBe(true);
    expect(bridge.getStatus().vadActive).toBe(false);
    await bridge.cancelSpeech();

    // Stop listening cleans up interval, tracks, and AudioContext
    const stopped = await bridge.stopListening();
    expect(stopped.listening).toBe(false);
    expect(stopped.state).toBe('idle');
    expect(stopped.micLevel01).toBe(0);
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(ctx.close).toHaveBeenCalledTimes(1);

    // Denied mic transitions to error gracefully while hotkeys/commands remain usable
    const deniedErr = new Error('Permission denied');
    deniedErr.name = 'NotAllowedError';
    setGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          throw deniedErr;
        }),
      },
    });
    const failed = await bridge.startListening();
    expect(failed.state).toBe('error');
    expect(failed.listening).toBe(false);
    expect(failed.error).toContain('permission denied');

    bridge.dispose();
  });

  it('handles hotkeys, ignores repeat/modifiers/editable inputs, and detaches on cleanup or dispose', () => {
    const events: VoiceCommandEvent[] = [];
    const bridge = new SpeechBridge({ onCommand: (e) => events.push(e) });
    const target = new FakeEventTarget();

    const detach = bridge.attachHotkeys(target as unknown as HTMLElement);
    expect(target.listenerCount('keydown')).toBe(1);

    const preventDefault = vi.fn();
    target.dispatch('keydown', { code: 'Space', key: ' ', preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(events.at(-1)?.command).toBe('pause');
    expect(events.at(-1)?.source).toBe('hotkey');

    target.dispatch('keydown', { key: 'Escape' });
    target.dispatch('keydown', { key: 's' });
    target.dispatch('keydown', { key: 'S' });
    target.dispatch('keydown', { key: 'p' });
    target.dispatch('keydown', { key: 'P' });
    target.dispatch('keydown', { key: 'c' });
    target.dispatch('keydown', { key: 'R' });
    target.dispatch('keydown', { key: 'n' });
    expect(events.map((e) => e.command)).toEqual([
      'pause',
      'stop',
      'stop',
      'stop',
      'pain',
      'pain',
      'calibrate',
      'reset',
      'next',
    ]);

    const countBeforeIgnored = events.length;
    const ignoredPrevent = vi.fn();
    target.dispatch('keydown', { code: 'Space', repeat: true, preventDefault: ignoredPrevent });
    target.dispatch('keydown', { key: 'p', ctrlKey: true });
    target.dispatch('keydown', { key: 'p', metaKey: true });
    target.dispatch('keydown', { key: 'p', altKey: true });
    target.dispatch('keydown', { key: 'p', target: { tagName: 'INPUT' } });
    target.dispatch('keydown', { key: 'p', target: { tagName: 'textarea' } });
    target.dispatch('keydown', { key: 's', target: { tagName: 'SELECT' } });
    target.dispatch('keydown', { key: 'c', target: { tagName: 'DIV', isContentEditable: true } });
    target.dispatch('keydown', { key: 'x' });
    expect(events).toHaveLength(countBeforeIgnored);
    expect(ignoredPrevent).not.toHaveBeenCalled();

    detach();
    expect(target.listenerCount('keydown')).toBe(0);
    target.dispatch('keydown', { key: 'p' });
    expect(events).toHaveLength(countBeforeIgnored);

    // Dispose cleans up still-attached hotkey targets
    bridge.attachHotkeys(target as unknown as HTMLElement);
    expect(target.listenerCount('keydown')).toBe(1);
    bridge.dispose();
    expect(target.listenerCount('keydown')).toBe(0);
  });

  it('maps gestures with 1500 ms dedup and simulateCommand', async () => {
    const events: VoiceCommandEvent[] = [];
    const bridge = new SpeechBridge({ onCommand: (e) => events.push(e) });

    // Gestures
    expect(bridge.dispatchGesture({ name: 'open_palm', confidence: 0.92, ts_ms: 1000 })?.command).toBe(
      'pause',
    );
    expect(bridge.dispatchGesture({ name: 'open_palm', confidence: 0.95, ts_ms: 2499 })).toBeNull();
    expect(bridge.dispatchGesture({ name: 'open_palm', confidence: 0.95, ts_ms: 2500 })?.command).toBe(
      'pause',
    );
    expect(bridge.dispatchGesture({ name: 'thumbs_up', confidence: 0.9, ts_ms: 1200 })?.command).toBe(
      'start',
    );
    expect(bridge.dispatchGesture({ name: 'fist', confidence: 0.9, ts_ms: 1300 })?.command).toBe('stop');
    expect(bridge.dispatchGesture({ name: 'peace', confidence: 0.9, ts_ms: 1400 })?.command).toBe('next');
    expect(bridge.dispatchGesture({ name: 'unknown_gesture', confidence: 1, ts_ms: 1500 })).toBeNull();
    expect(events[0]?.source).toBe('gesture');

    // Simulated command
    await bridge.simulateCommand('calibrate');
    expect(events.at(-1)?.command).toBe('calibrate');
    expect(events.at(-1)?.source).toBe('simulated');
    expect(bridge.getStatus().lastCommand?.command).toBe('calibrate');

    // Dispose stops further emissions
    const finalCount = events.length;
    bridge.dispose();
    expect(bridge.dispatchGesture({ name: 'fist', confidence: 1, ts_ms: 99_999 })).toBeNull();
    await bridge.simulateCommand('stop');
    expect(events).toHaveLength(finalCount);
  });

  it('stops mic stream if dispose is called while getUserMedia is pending', async () => {
    const trackStop = vi.fn();
    let resolveStream!: (stream: unknown) => void;
    setGlobal('AudioContext', MockAudioContext);
    setGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveStream = resolve;
            }),
        ),
      },
    });

    const bridge = new SpeechBridge();
    const startPromise = bridge.startListening();
    bridge.dispose();
    resolveStream({ getTracks: () => [{ stop: trackStop }] });
    await startPromise;

    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(MockAudioContext.instances).toHaveLength(0);
  });

  it('routes commands to Tauri IPC, forwards events, captures invoke errors, and unlistens on dispose', async () => {
    const unlistenCmd = vi.fn();
    const unlistenStatus = vi.fn();
    const handlers = new Map<string, (ev: { payload: unknown }) => void>();

    mockTauriListen.mockImplementation(async (eventName: string, cb: (ev: { payload: unknown }) => void) => {
      handlers.set(eventName, cb);
      return eventName === 'kinesis://voice-command' ? unlistenCmd : unlistenStatus;
    });

    const nativeStatus: SpeechStatus = {
      state: 'listening',
      backend: 'native_sherpa_kws',
      listening: true,
      muted: false,
      speaking: false,
      vadActive: false,
      echoSuppressed: false,
      micLevel01: 0,
      inputDevice: 'Built-in Mic',
      modelsVerified: true,
      ttsAvailable: true,
      lastCommand: null,
      error: null,
    };

    mockTauriInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'speech_status') return { ...nativeStatus, listening: false, state: 'idle' };
      if (cmd === 'speech_start') return nativeStatus;
      if (cmd === 'speech_stop') return { ...nativeStatus, listening: false, state: 'idle' };
      if (cmd === 'speech_set_muted') return { ...nativeStatus, muted: true };
      if (cmd === 'speech_list_devices') return [];
      if (cmd === 'speech_verify_models') return [];
      if (cmd === 'speech_speak_cue') return undefined;
      if (cmd === 'speech_cancel_speech') return undefined;
      if (cmd === 'speech_simulate_command') {
        const ev: VoiceCommandEvent = {
          command: 'pain',
          rawPhrase: 'pain',
          confidence: 1,
          latencyMs: 0,
          source: 'simulated',
          tsMs: 50_000,
        };
        handlers.get('kinesis://voice-command')?.({ payload: ev });
        return ev;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    setGlobal('window', { __TAURI_INTERNALS__: {} });
    const commands: VoiceCommandEvent[] = [];
    const bridge = new SpeechBridge({ onCommand: (e) => commands.push(e) });

    await bridge.refreshStatus();
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_status', undefined);
    expect(bridge.getStatus().backend).toBe('native_sherpa_kws');

    await bridge.startListening();
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_start', { deviceId: null });

    await bridge.startListening('dev-2');
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_start', { deviceId: 'dev-2' });

    await bridge.setMuted(true);
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_set_muted', { muted: true });

    const cue = { code: 'sp', text: 'Pause now', priority: 'safety_pause' as const };
    await bridge.speakCue(cue);
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_speak_cue', { req: cue });

    await bridge.cancelSpeech();
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_cancel_speech', undefined);

    await bridge.listDevices();
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_list_devices', undefined);

    await bridge.verifyModels();
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_verify_models', undefined);

    // Event delivered once (not double-emitted)
    await bridge.simulateCommand('pain');
    expect(mockTauriInvoke).toHaveBeenCalledWith('speech_simulate_command', { command: 'pain' });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.command).toBe('pain');

    // Status push event updates bridge status
    handlers.get('kinesis://speech-status')?.({ payload: { ...nativeStatus, vadActive: true } });
    expect(bridge.getStatus().vadActive).toBe(true);

    // Invoke failure captured into status.error without throwing
    mockTauriInvoke.mockRejectedValueOnce(new Error('audio backend busy'));
    const afterErr = await bridge.stopListening();
    expect(afterErr.error).toBe('audio backend busy');

    bridge.dispose();
    expect(unlistenCmd).toHaveBeenCalledTimes(1);
    expect(unlistenStatus).toHaveBeenCalledTimes(1);
  });
});
