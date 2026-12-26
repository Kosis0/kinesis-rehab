import {
  CloudTtsClient,
  saveCloudTtsSettings,
  type CloudTtsProviderStatus,
  type CloudTtsSettings,
  type VoiceEngineMode,
} from './cloudTtsClient';
import { CueSpeechQueue } from './cueQueue';
import type {
  SpeechCueRequest,
  SpeechDeviceInfo,
  SpeechModelCheck,
  SpeechStatus,
  VoiceCommand,
  VoiceCommandEvent,
} from './types';

const TAURI_EVENT_VOICE_COMMAND = 'kinesis://voice-command';
const TAURI_EVENT_SPEECH_STATUS = 'kinesis://speech-status';

const MIC_FFT_SIZE = 512;
const MIC_POLL_INTERVAL_MS = Math.round(1000 / 12);
const MIC_VAD_RMS_THRESHOLD = 0.035;
const GESTURE_DEDUP_WINDOW_MS = 1500;

const BROWSER_KWS_NOTE =
  'Native KWS runs inside the Tauri desktop app; browser uses local OS TTS + hotkeys.';

const EXPECTED_SPEECH_MODELS = [
  { id: 'silero-vad', defaultFilename: 'silero_vad.onnx' },
  {
    id: 'sherpa-onnx-kws-zipformer-en',
    defaultFilename: 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2',
  },
] as const;

const GESTURE_COMMAND_MAP: Readonly<Record<string, VoiceCommand>> = {
  open_palm: 'pause',
  thumbs_up: 'start',
  fist: 'stop',
  peace: 'next',
};

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

interface BrowserMicSession {
  stream: MediaStream;
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  buffer: Float32Array<ArrayBuffer>;
  timer: ReturnType<typeof setInterval>;
}

interface ManifestModelEntry {
  id: string;
  filename: string;
  sha256?: string;
}

interface AudioGlobals {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
  SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
  window?: {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
    SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
    speechSynthesis?: SpeechSynthesis;
  };
}

interface EditableTargetLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => Element | null;
}

export interface SpeechBridgeCallbacks {
  onCommand?: (event: VoiceCommandEvent) => void;
  onStatus?: (status: SpeechStatus) => void;
}

export interface VoiceProviderStatus {
  engineMode: VoiceEngineMode;
  providerStatus: CloudTtsProviderStatus;
  memoryEntries: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const PREFERRED_VOICE_PATTERNS: ReadonlyArray<readonly [RegExp, number]> = [
  [/\bnatural\b/i, 40],
  [/\bneural\b/i, 36],
  [/\baria\b|\bjenny\b|\bguy\b|\bsamantha\b|\bava\b|\ballison\b|\bserena\b/i, 28],
  [/\bdaniel\b|\bmoira\b|\bkaren\b|\bsusan\b|\bmartha\b|\bvictoria\b|\boliver\b/i, 18],
  [/google us english/i, 24],
  [/enhanced|premium/i, 20],
];

const DEPRIORITIZED_VOICE_RE = /\bespeak\b|\bdavid\b|\bzira\b|\bfred\b|\bzarvox\b|\bboing\b/i;

/**
 * Selects the warmest, most natural installed local OS voice (zero network).
 * Prefers natural/neural local voices with calm en-US / English prosody.
 */
export function selectPreferredLocalVoice(
  voices: readonly SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;
  const english = voices.filter((v) => /^en\b/i.test(v.lang));
  const candidates = english.length > 0 ? english : voices;

  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;

  for (const voice of candidates) {
    let score = 0;
    const name = voice.name ?? '';
    for (const [pattern, weight] of PREFERRED_VOICE_PATTERNS) {
      if (pattern.test(name)) score += weight;
    }
    if (voice.localService) score += 16;
    if (/^en-US$/i.test(voice.lang)) score += 8;
    else if (/^en-(GB|CA|AU)$/i.test(voice.lang)) score += 4;
    if (voice.default) score += 2;
    if (DEPRIORITIZED_VOICE_RE.test(name)) score -= 24;

    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }

  return best;
}

function hasBrowserSpeechSynthesis(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    window.speechSynthesis !== undefined &&
    window.speechSynthesis !== null
  );
}

function resolveAudioContextCtor(): (typeof AudioContext) | null {
  const g = globalThis as unknown as AudioGlobals;
  const ctor =
    g.AudioContext ??
    g.webkitAudioContext ??
    g.window?.AudioContext ??
    g.window?.webkitAudioContext;
  return typeof ctor === 'function' ? ctor : null;
}

function resolveUtteranceCtor(): (typeof SpeechSynthesisUtterance) | null {
  const g = globalThis as unknown as AudioGlobals;
  const ctor = g.SpeechSynthesisUtterance ?? g.window?.SpeechSynthesisUtterance;
  return typeof ctor === 'function' ? ctor : null;
}

function cloneStatus(status: SpeechStatus): SpeechStatus {
  return {
    ...status,
    lastCommand: status.lastCommand ? { ...status.lastCommand } : null,
  };
}

function statusEquals(a: SpeechStatus, b: SpeechStatus): boolean {
  if (
    a.state !== b.state ||
    a.backend !== b.backend ||
    a.listening !== b.listening ||
    a.muted !== b.muted ||
    a.speaking !== b.speaking ||
    a.vadActive !== b.vadActive ||
    a.echoSuppressed !== b.echoSuppressed ||
    a.micLevel01 !== b.micLevel01 ||
    a.inputDevice !== b.inputDevice ||
    a.modelsVerified !== b.modelsVerified ||
    a.ttsAvailable !== b.ttsAvailable ||
    a.error !== b.error
  ) {
    return false;
  }
  if (a.lastCommand === b.lastCommand) return true;
  if (!a.lastCommand || !b.lastCommand) return false;
  return (
    a.lastCommand.command === b.lastCommand.command &&
    a.lastCommand.rawPhrase === b.lastCommand.rawPhrase &&
    a.lastCommand.confidence === b.lastCommand.confidence &&
    a.lastCommand.latencyMs === b.lastCommand.latencyMs &&
    a.lastCommand.source === b.lastCommand.source &&
    a.lastCommand.tsMs === b.lastCommand.tsMs
  );
}

function classifyMicError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission denied. Hotkeys and gestures remain active.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found. Hotkeys and gestures remain active.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is in use by another application. Hotkeys and gestures remain active.';
  }
  return `Microphone unavailable: ${errorMessage(err)}. Hotkeys and gestures remain active.`;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as EditableTargetLike;
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
  }
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role')?.toLowerCase();
    if (role === 'button' || role === 'tab' || role === 'option') return true;
  }
  if (typeof el.closest === 'function') {
    if (el.closest('button, a, summary, [role="button"], [role="tab"], [role="option"]')) {
      return true;
    }
  }
  return false;
}

function isModalDialogOpen(): boolean {
  return typeof document !== 'undefined' && typeof document.querySelector === 'function'
    ? document.querySelector('dialog[open]') !== null
    : false;
}

function parseManifestModels(raw: unknown): ManifestModelEntry[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { models?: unknown };
  if (!Array.isArray(record.models)) return null;
  const entries: ManifestModelEntry[] = [];
  for (const item of record.models) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { id?: unknown; filename?: unknown; sha256?: unknown };
    if (typeof obj.id === 'string' && typeof obj.filename === 'string') {
      entries.push({
        id: obj.id,
        filename: obj.filename,
        sha256: typeof obj.sha256 === 'string' ? obj.sha256 : undefined,
      });
    }
  }
  return entries;
}

function stopMediaStreamTracks(stream: MediaStream): void {
  try {
    const tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : [];
    for (const track of tracks) {
      try {
        track.stop();
      } catch {
        // Ignore track stop errors.
      }
    }
  } catch {
    // Ignore stream teardown errors.
  }
}

/**
 * Unified zero-network voice, TTS cue, hotkey, and gesture bridge.
 * Routes to the native offline `kinesis-speech` Tauri backend when running inside
 * Tauri, and uses local OS `speechSynthesis` + local Web Audio mic VAD preview
 * (never cloud `webkitSpeechRecognition`) in standard browsers.
 */
export class SpeechBridge {
  private readonly callbacks: SpeechBridgeCallbacks;
  private readonly tauri: boolean;
  private readonly cueQueue = new CueSpeechQueue();
  private readonly cloudTts = new CloudTtsClient();
  private status: SpeechStatus;
  private micSession: BrowserMicSession | null = null;
  private micSessionSeq = 0;
  private utteranceSeq = 0;
  private echoTimer: ReturnType<typeof setTimeout> | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private ttsKeepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private ttsWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private speakAfterCancelTimer: ReturnType<typeof setTimeout> | null = null;
  private preferredVoice: SpeechSynthesisVoice | null = null;
  private voicesChangedCleanup: (() => void) | null = null;
  private readonly lastGestureTsByName = new Map<string, number>();
  private readonly hotkeyCleanups = new Set<() => void>();
  private readonly tauriUnlisteners: Array<() => void> = [];
  private tauriListenersPromise: Promise<void> | null = null;
  private tauriListenersAttached = false;
  private disposed = false;

  constructor(callbacks?: SpeechBridgeCallbacks) {
    this.callbacks = callbacks ?? {};
    this.tauri = isTauriRuntime();
    this.status = {
      state: 'idle',
      backend: this.tauri ? 'unavailable' : 'browser_fallback',
      listening: false,
      muted: false,
      speaking: false,
      vadActive: false,
      echoSuppressed: false,
      micLevel01: 0,
      inputDevice: null,
      modelsVerified: false,
      ttsAvailable: this.tauri ? false : this.computeBrowserTtsAvailable(),
      lastCommand: null,
      error: null,
    };

    if (this.tauri) {
      void this.ensureTauriListeners();
    } else {
      this.refreshPreferredVoice();
      if (hasBrowserSpeechSynthesis()) {
        const synth = window.speechSynthesis;
        if (typeof synth.addEventListener === 'function') {
          const onVoicesChanged = () => this.refreshPreferredVoice();
          synth.addEventListener('voiceschanged', onVoicesChanged);
          this.voicesChangedCleanup = () => {
            synth.removeEventListener('voiceschanged', onVoicesChanged);
          };
        }
      }
    }
  }

  private refreshPreferredVoice(): void {
    if (!hasBrowserSpeechSynthesis()) return;
    const synth = window.speechSynthesis;
    if (typeof synth.getVoices !== 'function') return;
    try {
      this.preferredVoice = selectPreferredLocalVoice(synth.getVoices());
    } catch {
      this.preferredVoice = null;
    }
  }

  getStatus(): SpeechStatus {
    return cloneStatus(this.status);
  }

  getCloudTtsSettings(): CloudTtsSettings {
    return this.cloudTts.getSettings();
  }

  updateCloudTtsSettings(patch: Partial<CloudTtsSettings>): CloudTtsSettings {
    const updated = this.cloudTts.configure(patch);
    saveCloudTtsSettings(updated);
    if (!this.disposed && !this.tauri) {
      if (updated.engineMode === 'chimes_only') {
        this.cancelBrowserSpeech();
      } else if (updated.engineMode === 'local_os') {
        this.cloudTts.cancel();
      }
      this.patchStatus({ ttsAvailable: this.computeBrowserTtsAvailable() });
    }
    return updated;
  }

  async prewarmPhrases(phrases: readonly string[]): Promise<void> {
    if (this.disposed) return;
    if (this.cloudTts.getSettings().engineMode !== 'cloud_neural') return;
    await this.cloudTts.prewarm(phrases);
  }

  getVoiceProviderStatus(): VoiceProviderStatus {
    const settings = this.cloudTts.getSettings();
    const stats = this.cloudTts.getCacheStats();
    return {
      engineMode: settings.engineMode,
      providerStatus: stats.lastProviderStatus,
      memoryEntries: stats.memoryEntries,
    };
  }

  async refreshStatus(): Promise<SpeechStatus> {
    if (this.disposed) return this.getStatus();

    if (this.tauri) {
      await this.ensureTauriListeners();
      const res = await this.invokeTauri<SpeechStatus>('speech_status');
      if (res.ok && !this.disposed) {
        this.replaceStatus(res.value, true);
      }
      return this.getStatus();
    }

    const nowMs = Date.now();
    const echoSuppressed = this.cueQueue.isEchoSuppressed(nowMs);
    this.patchStatus(
      {
        backend: 'browser_fallback',
        ttsAvailable: this.computeBrowserTtsAvailable(),
        echoSuppressed,
        speaking: this.status.speaking && this.cueQueue.getActive() !== null,
      },
      true,
    );
    return this.getStatus();
  }

  async listDevices(): Promise<SpeechDeviceInfo[]> {
    if (this.disposed) return [];

    if (this.tauri) {
      const res = await this.invokeTauri<SpeechDeviceInfo[]>('speech_list_devices');
      return res.ok ? res.value : [];
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      return [];
    }

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          id: d.deviceId,
          name: d.label || (idx === 0 ? 'Default Microphone' : `Microphone ${idx + 1}`),
          isDefault: d.deviceId === 'default' || idx === 0,
          sampleRateHz: 16000,
          channels: 1,
        }));
    } catch {
      return [];
    }
  }

  async verifyModels(): Promise<SpeechModelCheck[]> {
    if (this.disposed) return [];

    if (this.tauri) {
      const res = await this.invokeTauri<SpeechModelCheck[]>('speech_verify_models');
      if (res.ok && !this.disposed) {
        const allVerified = res.value.length > 0 && res.value.every((m) => m.verified);
        this.patchStatus({ modelsVerified: allVerified });
        return res.value;
      }
      return [];
    }

    let manifestEntries: ManifestModelEntry[] | null = null;
    if (typeof fetch === 'function') {
      try {
        const response = await fetch('/models/manifest.json');
        if (response.ok) {
          const json: unknown = await response.json();
          manifestEntries = parseManifestModels(json);
        }
      } catch {
        manifestEntries = null;
      }
    }

    return EXPECTED_SPEECH_MODELS.map((spec) => {
      const entry = manifestEntries?.find((m) => m.id === spec.id);
      if (!manifestEntries) {
        return {
          id: spec.id,
          filename: spec.defaultFilename,
          present: false,
          verified: false,
          extractedDirPresent: false,
          message: BROWSER_KWS_NOTE,
        };
      }
      if (!entry) {
        return {
          id: spec.id,
          filename: spec.defaultFilename,
          present: false,
          verified: false,
          extractedDirPresent: false,
          message: `Entry missing from /models/manifest.json. ${BROWSER_KWS_NOTE}`,
        };
      }
      const pinned = entry.sha256 !== undefined && SHA256_HEX_RE.test(entry.sha256);
      return {
        id: spec.id,
        filename: entry.filename,
        present: false,
        verified: false,
        extractedDirPresent: false,
        message: pinned
          ? `Pinned in manifest (SHA-256). ${BROWSER_KWS_NOTE}`
          : `Listed in manifest (checksum unpinned). ${BROWSER_KWS_NOTE}`,
      };
    });
  }

  async startListening(deviceId?: string): Promise<SpeechStatus> {
    if (this.disposed) return this.getStatus();

    if (this.tauri) {
      await this.ensureTauriListeners();
      const res = await this.invokeTauri<SpeechStatus>('speech_start', {
        deviceId: deviceId ?? null,
      });
      if (res.ok && !this.disposed) {
        this.replaceStatus(res.value, true);
      }
      return this.getStatus();
    }

    const mySeq = ++this.micSessionSeq;
    this.teardownBrowserMic(false);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      this.patchStatus(
        {
          state: 'error',
          listening: false,
          vadActive: false,
          micLevel01: 0,
          error:
            'Microphone capture is unavailable in this browser. Hotkeys and gestures remain active.',
        },
        true,
      );
      return this.getStatus();
    }

    this.patchStatus({ state: 'starting', error: null });

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
    };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    } catch (err) {
      if (!this.disposed && mySeq === this.micSessionSeq) {
        this.patchStatus(
          {
            state: 'error',
            listening: false,
            vadActive: false,
            micLevel01: 0,
            error: classifyMicError(err),
          },
          true,
        );
      }
      return this.getStatus();
    }

    if (this.disposed || mySeq !== this.micSessionSeq) {
      stopMediaStreamTracks(stream);
      return this.getStatus();
    }

    const AudioCtx = resolveAudioContextCtor();
    if (!AudioCtx) {
      stopMediaStreamTracks(stream);
      this.patchStatus(
        {
          state: 'error',
          listening: false,
          vadActive: false,
          micLevel01: 0,
          error:
            'Web Audio API is unavailable for microphone preview. Hotkeys and gestures remain active.',
        },
        true,
      );
      return this.getStatus();
    }

    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = MIC_FFT_SIZE;
      source.connect(analyser);

      if (ctx.state === 'suspended') {
        void Promise.resolve(ctx.resume()).catch(() => {});
      }

      const buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      const timer = globalThis.setInterval(() => {
        if (this.disposed || mySeq !== this.micSessionSeq || !this.micSession) return;
        this.pollBrowserMic(this.micSession);
      }, MIC_POLL_INTERVAL_MS);

      this.micSession = { stream, ctx, source, analyser, buffer, timer };

      const audioTracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
      const firstTrack = audioTracks[0];
      const inputDevice = firstTrack?.label || deviceId || 'Default Microphone';
      const echoSuppressed = this.cueQueue.isEchoSuppressed(Date.now());

      this.patchStatus(
        {
          state: this.status.speaking ? 'speaking' : 'listening',
          listening: true,
          vadActive: false,
          echoSuppressed,
          micLevel01: 0,
          inputDevice,
          error: null,
        },
        true,
      );
    } catch (err) {
      stopMediaStreamTracks(stream);
      if (ctx && ctx.state !== 'closed') {
        try {
          void Promise.resolve(ctx.close()).catch(() => {});
        } catch {
          // Ignore close errors.
        }
      }
      this.patchStatus(
        {
          state: 'error',
          listening: false,
          vadActive: false,
          micLevel01: 0,
          error: classifyMicError(err),
        },
        true,
      );
    }

    return this.getStatus();
  }

  async stopListening(): Promise<SpeechStatus> {
    if (this.disposed) return this.getStatus();

    if (this.tauri) {
      const res = await this.invokeTauri<SpeechStatus>('speech_stop');
      if (res.ok && !this.disposed) {
        this.replaceStatus(res.value, true);
      }
      return this.getStatus();
    }

    this.micSessionSeq++;
    this.teardownBrowserMic(true);
    return this.getStatus();
  }

  async setMuted(muted: boolean): Promise<SpeechStatus> {
    if (this.disposed) return this.getStatus();

    if (this.tauri) {
      const res = await this.invokeTauri<SpeechStatus>('speech_set_muted', { muted });
      if (res.ok && !this.disposed) {
        this.replaceStatus(res.value, true);
      }
      return this.getStatus();
    }

    if (muted && (this.status.speaking || this.cueQueue.getPendingCount() > 0)) {
      this.cancelBrowserSpeech();
    }
    this.patchStatus({ muted }, true);
    return this.getStatus();
  }

  async speakCue(cue: SpeechCueRequest): Promise<void> {
    if (this.disposed) return;

    const mode = this.cloudTts.getSettings().engineMode;

    if (this.tauri) {
      if (
        mode === 'cloud_neural' &&
        !this.status.muted &&
        this.cloudTts.canAttempt(cue.text) &&
        (cue.priority !== 'safety_pause' || this.cloudTts.hasMemoryCached(cue.text))
      ) {
        const decision = this.cueQueue.enqueue(cue, Date.now());
        if (decision.action === 'speak' || decision.action === 'preempt') {
          await this.speakBrowserCue(decision.cue, decision.action === 'preempt');
        }
        return;
      }
      await this.invokeTauri<void>('speech_speak_cue', { req: cue });
      return;
    }

    if (this.status.muted) return;

    if (mode === 'chimes_only') {
      this.cancelBrowserSpeech();
      return;
    }

    const decision = this.cueQueue.enqueue(cue, Date.now());
    if (decision.action === 'speak' || decision.action === 'preempt') {
      await this.speakBrowserCue(decision.cue, decision.action === 'preempt');
    }
  }

  async cancelSpeech(): Promise<void> {
    if (this.disposed) return;

    if (this.tauri) {
      await this.invokeTauri<void>('speech_cancel_speech');
      return;
    }

    this.cancelBrowserSpeech();
  }

  async simulateCommand(command: VoiceCommand): Promise<void> {
    if (this.disposed) return;

    if (this.tauri) {
      await this.ensureTauriListeners();
      const res = await this.invokeTauri<VoiceCommandEvent>('speech_simulate_command', { command });
      if (res.ok && !this.disposed && !this.tauriListenersAttached && res.value) {
        this.emitCommand(res.value);
      }
      return;
    }

    this.emitCommand({
      command,
      rawPhrase: command,
      confidence: 1,
      latencyMs: 0,
      source: 'simulated',
      tsMs: Date.now(),
    });
  }

  dispatchGesture(gesture: {
    name: string;
    confidence: number;
    ts_ms: number;
  }): VoiceCommandEvent | null {
    if (this.disposed) return null;

    const key = gesture.name.trim().toLowerCase();
    const command = GESTURE_COMMAND_MAP[key];
    if (!command) return null;

    const tsMs = Number.isFinite(gesture.ts_ms) ? gesture.ts_ms : Date.now();
    const lastTs = this.lastGestureTsByName.get(key);
    if (lastTs !== undefined && tsMs >= lastTs && tsMs - lastTs < GESTURE_DEDUP_WINDOW_MS) {
      return null;
    }
    this.lastGestureTsByName.set(key, tsMs);

    const event: VoiceCommandEvent = {
      command,
      rawPhrase: gesture.name,
      confidence: Number.isFinite(gesture.confidence) ? clamp(gesture.confidence, 0, 1) : 1,
      latencyMs: 0,
      source: 'gesture',
      tsMs,
    };
    this.emitCommand(event);
    return { ...event };
  }

  attachHotkeys(target?: Window | HTMLElement): () => void {
    if (this.disposed) return () => {};

    const resolved = target ?? (typeof window !== 'undefined' ? window : undefined);
    if (!resolved || typeof resolved.addEventListener !== 'function') {
      return () => {};
    }

    const onKeyDown = (rawEvent: Event): void => {
      if (this.disposed) return;
      const e = rawEvent as KeyboardEvent;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isModalDialogOpen()) return;
      if (isEditableEventTarget(e.target)) return;

      let command: VoiceCommand | null = null;
      let rawPhrase = e.key ?? '';

      if (e.code === 'Space' || e.key === ' ') {
        command = 'pause';
        rawPhrase = 'Space';
        if (typeof e.preventDefault === 'function') {
          e.preventDefault();
        }
      } else if (e.key === 'Escape' || e.key === 's' || e.key === 'S') {
        command = 'stop';
      } else if (e.key === 'p' || e.key === 'P') {
        command = 'pain';
      } else if (e.key === 'c' || e.key === 'C') {
        command = 'calibrate';
      } else if (e.key === 'r' || e.key === 'R') {
        command = 'reset';
      } else if (e.key === 'n' || e.key === 'N') {
        command = 'next';
      }

      if (!command) return;

      this.emitCommand({
        command,
        rawPhrase,
        confidence: 1,
        latencyMs: 0,
        source: 'hotkey',
        tsMs: Date.now(),
      });
    };

    resolved.addEventListener('keydown', onKeyDown);

    let removed = false;
    const cleanup = (): void => {
      if (removed) return;
      removed = true;
      resolved.removeEventListener('keydown', onKeyDown);
      this.hotkeyCleanups.delete(cleanup);
    };

    this.hotkeyCleanups.add(cleanup);
    return cleanup;
  }

  dispose(): void {
    if (this.disposed) return;
    const wasListening = this.status.listening;
    const wasSpeaking = this.status.speaking;
    this.disposed = true;

    this.micSessionSeq++;
    this.teardownBrowserMic(false);
    this.cancelBrowserSpeech();
    this.cloudTts.dispose();
    if (this.voicesChangedCleanup) {
      this.voicesChangedCleanup();
      this.voicesChangedCleanup = null;
    }

    for (const cleanup of Array.from(this.hotkeyCleanups)) {
      cleanup();
    }
    this.hotkeyCleanups.clear();

    while (this.tauriUnlisteners.length > 0) {
      const unlisten = this.tauriUnlisteners.pop();
      if (!unlisten) continue;
      try {
        unlisten();
      } catch {
        // Ignore event unlisten errors during disposal.
      }
    }
    this.tauriListenersAttached = false;

    if (this.tauri && (wasListening || wasSpeaking)) {
      void import('@tauri-apps/api/core')
        .then(async ({ invoke }) => {
          if (wasSpeaking) {
            await invoke('speech_cancel_speech').catch(() => {});
          }
          if (wasListening) {
            await invoke('speech_stop').catch(() => {});
          }
        })
        .catch(() => {});
    }
  }

  private async ensureTauriListeners(): Promise<void> {
    if (!this.tauri || this.disposed || this.tauriListenersAttached) return;
    if (this.tauriListenersPromise) {
      return this.tauriListenersPromise;
    }

    this.tauriListenersPromise = (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        if (this.disposed) return;
        const unlistenCmd = await listen<VoiceCommandEvent>(TAURI_EVENT_VOICE_COMMAND, (event) => {
          if (this.disposed) return;
          this.emitCommand(event.payload);
        });
        if (this.disposed) {
          unlistenCmd();
          return;
        }
        this.tauriUnlisteners.push(unlistenCmd);

        const unlistenStatus = await listen<SpeechStatus>(TAURI_EVENT_SPEECH_STATUS, (event) => {
          if (this.disposed) return;
          this.replaceStatus(event.payload, false);
        });
        if (this.disposed) {
          unlistenStatus();
          return;
        }
        this.tauriUnlisteners.push(unlistenStatus);
        this.tauriListenersAttached = true;
      } catch (err) {
        this.tauriListenersPromise = null;
        if (!this.disposed) {
          this.patchStatus({ error: `Failed to subscribe to speech events: ${errorMessage(err)}` });
        }
      }
    })();

    return this.tauriListenersPromise;
  }

  private async invokeTauri<T>(
    command: string,
    args?: Record<string, unknown>,
  ): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const value = await invoke<T>(command, args);
      return { ok: true, value };
    } catch (err) {
      const message = errorMessage(err);
      if (!this.disposed) {
        this.patchStatus({ error: message }, true);
      }
      return { ok: false, error: message };
    }
  }

  private pollBrowserMic(session: BrowserMicSession): void {
    session.analyser.getFloatTimeDomainData(session.buffer);
    let sumSq = 0;
    const len = session.buffer.length;
    for (let i = 0; i < len; i++) {
      const sample = session.buffer[i] ?? 0;
      sumSq += sample * sample;
    }
    const rms = len > 0 ? Math.sqrt(sumSq / len) : 0;
    const micLevel01 = Number.isFinite(rms) ? clamp(rms, 0, 1) : 0;
    const echoSuppressed = this.cueQueue.isEchoSuppressed(Date.now());
    const vadActive = !echoSuppressed && rms > MIC_VAD_RMS_THRESHOLD;

    this.patchStatus({
      micLevel01,
      vadActive,
      echoSuppressed,
      listening: true,
      state: this.status.speaking ? 'speaking' : 'listening',
    });
  }

  private teardownBrowserMic(emitStatus: boolean): void {
    const session = this.micSession;
    this.micSession = null;

    if (session) {
      globalThis.clearInterval(session.timer);
      try {
        session.source.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      try {
        session.analyser.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      stopMediaStreamTracks(session.stream);
      if (session.ctx.state !== 'closed') {
        try {
          void Promise.resolve(session.ctx.close()).catch(() => {});
        } catch {
          // Ignore close errors.
        }
      }
    }

    if (emitStatus && !this.disposed) {
      this.patchStatus(
        {
          listening: false,
          vadActive: false,
          micLevel01: 0,
          state: this.status.speaking ? 'speaking' : 'idle',
          error: this.status.state === 'error' ? null : this.status.error,
        },
        true,
      );
    }
  }

  private computeBrowserTtsAvailable(): boolean {
    const mode = this.cloudTts.getSettings().engineMode;
    if (mode === 'chimes_only') return false;
    if (hasBrowserSpeechSynthesis()) return true;
    return mode === 'cloud_neural' && this.cloudTts.canPlaybackAudio() && typeof fetch === 'function';
  }

  private async speakBrowserCue(cue: SpeechCueRequest, cancelCurrent: boolean): Promise<void> {
    const mode = this.cloudTts.getSettings().engineMode;
    if (mode === 'chimes_only') {
      this.cancelBrowserSpeech();
      return;
    }

    if (mode !== 'cloud_neural' || !this.cloudTts.canAttempt(cue.text)) {
      this.speakBrowserUtterance(cue, cancelCurrent);
      return;
    }

    // Never block safety_pause on an uncached cloud network fetch: play instantly if memory-cached,
    // otherwise abort in-flight cloud speech and fall back immediately to local OS TTS.
    if (cue.priority === 'safety_pause' && !this.cloudTts.hasMemoryCached(cue.text)) {
      this.cloudTts.cancel();
      this.speakBrowserUtterance(cue, cancelCurrent);
      return;
    }

    const mySeq = ++this.utteranceSeq;
    this.clearEchoTimer();

    if (cancelCurrent) {
      this.cloudTts.cancel();
      if (hasBrowserSpeechSynthesis()) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore cancel errors from browser speech synthesis.
        }
      }
    }

    let settled = false;
    const handleFinished = (): void => {
      if (settled || this.disposed || mySeq !== this.utteranceSeq) return;
      settled = true;
      this.finishBrowserCueAndDrain();
    };

    this.patchStatus(
      {
        speaking: true,
        echoSuppressed: true,
        vadActive: false,
        state: 'speaking',
      },
      true,
    );

    const played = await this.cloudTts.speak(cue.text, {
      onEnded: handleFinished,
      onError: handleFinished,
    });

    if (this.disposed || mySeq !== this.utteranceSeq) {
      return;
    }

    if (!played) {
      this.speakBrowserUtterance(cue, false);
    }
  }

  private finishBrowserCueAndDrain(): void {
    const nowMs = Date.now();
    const next = this.cueQueue.onSpeechEnded(nowMs);
    const mode = this.cloudTts.getSettings().engineMode;
    if (next && !this.status.muted && mode !== 'chimes_only') {
      if (mode === 'cloud_neural' && this.cloudTts.canAttempt(next.text)) {
        void this.speakBrowserCue(next, false);
      } else {
        this.speakBrowserUtterance(next, false);
      }
      return;
    }
    if (next) {
      this.cueQueue.clear();
    }
    const echoSuppressed = this.cueQueue.isEchoSuppressed(nowMs);
    this.patchStatus(
      {
        speaking: false,
        echoSuppressed,
        state: this.status.listening ? 'listening' : 'idle',
      },
      true,
    );
    if (echoSuppressed) {
      this.scheduleEchoSuppressClear();
    }
  }

  private speakBrowserUtterance(cue: SpeechCueRequest, cancelCurrent: boolean): void {
    const synth = hasBrowserSpeechSynthesis() ? window.speechSynthesis : null;
    const UtteranceCtor = resolveUtteranceCtor();

    if (!synth || typeof synth.speak !== 'function' || !UtteranceCtor) {
      this.cueQueue.clear();
      this.patchStatus({
        ttsAvailable: this.computeBrowserTtsAvailable(),
        speaking: false,
        echoSuppressed: false,
        state: this.status.listening ? 'listening' : 'idle',
      });
      return;
    }

    const mySeq = ++this.utteranceSeq;
    this.clearEchoTimer();
    this.clearTtsTimers();
    const hadActiveSpeech = Boolean(synth.speaking || synth.pending);

    if (cancelCurrent) {
      this.cloudTts.cancel();
      try {
        synth.cancel();
      } catch {
        // Ignore cancel errors from browser speech synthesis.
      }
    }

    if (!this.preferredVoice) {
      this.refreshPreferredVoice();
    }
    const utterance = new UtteranceCtor(cue.text);
    this.activeUtterance = utterance;
    if (this.preferredVoice) {
      utterance.voice = this.preferredVoice;
    }
    utterance.rate = 0.94;
    utterance.pitch = 1.0;
    utterance.lang = this.preferredVoice?.lang || 'en-US';

    let settled = false;
    const handleFinished = (): void => {
      if (settled || this.disposed || mySeq !== this.utteranceSeq) return;
      settled = true;
      this.clearTtsTimers();
      this.activeUtterance = null;
      this.finishBrowserCueAndDrain();
    };

    utterance.onend = handleFinished;
    utterance.onerror = handleFinished;

    this.patchStatus(
      {
        speaking: true,
        echoSuppressed: true,
        vadActive: false,
        state: 'speaking',
      },
      true,
    );

    const watchdogMs = Math.max(4000, cue.text.length * 140);
    this.ttsWatchdogTimer = globalThis.setTimeout(handleFinished, watchdogMs);

    if (typeof synth.pause === 'function' && typeof synth.resume === 'function') {
      this.ttsKeepaliveTimer = globalThis.setInterval(() => {
        if (this.disposed || mySeq !== this.utteranceSeq || !this.activeUtterance) {
          this.clearTtsTimers();
          return;
        }
        try {
          if (synth.speaking) {
            synth.pause();
            synth.resume();
          }
        } catch {
          // Ignore browser keepalive errors.
        }
      }, 10_000);
    }

    const startSpeak = (): void => {
      if (settled || this.disposed || mySeq !== this.utteranceSeq) return;
      try {
        synth.speak(utterance);
      } catch {
        handleFinished();
      }
    };

    if (cancelCurrent && hadActiveSpeech) {
      this.speakAfterCancelTimer = globalThis.setTimeout(() => {
        this.speakAfterCancelTimer = null;
        startSpeak();
      }, 30);
    } else {
      startSpeak();
    }
  }

  private cancelBrowserSpeech(): void {
    this.utteranceSeq++;
    this.clearEchoTimer();
    this.clearTtsTimers();
    this.activeUtterance = null;
    this.cueQueue.clear();
    this.cloudTts.cancel();

    if (hasBrowserSpeechSynthesis()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore cancel errors.
      }
    }

    if (
      !this.disposed &&
      (this.status.speaking || this.status.echoSuppressed || this.status.state === 'speaking')
    ) {
      this.patchStatus(
        {
          speaking: false,
          echoSuppressed: false,
          state: this.status.listening ? 'listening' : 'idle',
        },
        true,
      );
    }
  }

  private clearTtsTimers(): void {
    if (this.ttsKeepaliveTimer !== null) {
      globalThis.clearInterval(this.ttsKeepaliveTimer);
      this.ttsKeepaliveTimer = null;
    }
    if (this.ttsWatchdogTimer !== null) {
      globalThis.clearTimeout(this.ttsWatchdogTimer);
      this.ttsWatchdogTimer = null;
    }
    if (this.speakAfterCancelTimer !== null) {
      globalThis.clearTimeout(this.speakAfterCancelTimer);
      this.speakAfterCancelTimer = null;
    }
  }

  private clearEchoTimer(): void {
    if (this.echoTimer !== null) {
      globalThis.clearTimeout(this.echoTimer);
      this.echoTimer = null;
    }
  }

  private scheduleEchoSuppressClear(): void {
    this.clearEchoTimer();
    const remaining = this.cueQueue.getEchoSuppressUntilMs() - Date.now();
    if (remaining <= 0) {
      if (!this.disposed && this.status.echoSuppressed) {
        this.patchStatus({ echoSuppressed: this.cueQueue.isEchoSuppressed(Date.now()) });
      }
      return;
    }
    this.echoTimer = globalThis.setTimeout(() => {
      this.echoTimer = null;
      if (this.disposed) return;
      const suppressed = this.cueQueue.isEchoSuppressed(Date.now());
      this.patchStatus({ echoSuppressed: suppressed });
    }, remaining);
  }

  private replaceStatus(next: SpeechStatus, forceEmit: boolean): void {
    const cloned = cloneStatus(next);
    const changed = !statusEquals(this.status, cloned);
    this.status = cloned;
    if (!this.disposed && (forceEmit || changed)) {
      this.callbacks.onStatus?.(cloneStatus(this.status));
    }
  }

  private patchStatus(patch: Partial<SpeechStatus>, forceEmit = false): void {
    const next: SpeechStatus = {
      ...this.status,
      ...patch,
      lastCommand:
        patch.lastCommand !== undefined
          ? patch.lastCommand
            ? { ...patch.lastCommand }
            : null
          : this.status.lastCommand
            ? { ...this.status.lastCommand }
            : null,
    };
    const changed = !statusEquals(this.status, next);
    this.status = next;
    if (!this.disposed && (forceEmit || changed)) {
      this.callbacks.onStatus?.(cloneStatus(this.status));
    }
  }

  private emitCommand(event: VoiceCommandEvent): void {
    if (this.disposed) return;
    const copy = { ...event };
    this.status = { ...this.status, lastCommand: copy };
    this.callbacks.onStatus?.(cloneStatus(this.status));
    this.callbacks.onCommand?.({ ...copy });
  }
}
