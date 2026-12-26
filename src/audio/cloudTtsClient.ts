export type VoiceEngineMode = 'cloud_neural' | 'local_os' | 'chimes_only';

export type NeuralVoiceId =
  | 'en-US-Chirp3-HD-Aoede'
  | 'en-US-Chirp3-HD-Leda'
  | 'en-US-Chirp3-HD-Orus'
  | 'en-US-Chirp3-HD-Puck';

export const NEURAL_VOICE_PRESETS: ReadonlyArray<{
  id: NeuralVoiceId;
  label: string;
  description: string;
}> = [
  {
    id: 'en-US-Chirp3-HD-Aoede',
    label: 'Aoede (Warm Coach)',
    description: 'Warm, calm female studio voice — default clinical coach',
  },
  {
    id: 'en-US-Chirp3-HD-Leda',
    label: 'Leda (Gentle Guide)',
    description: 'Soft, reassuring female voice for mindful pacing',
  },
  {
    id: 'en-US-Chirp3-HD-Orus',
    label: 'Orus (Steady Baritone)',
    description: 'Grounded, calm male voice with clear articulation',
  },
  {
    id: 'en-US-Chirp3-HD-Puck',
    label: 'Puck (Upbeat Coach)',
    description: 'Friendly, encouraging voice for energetic sessions',
  },
] as const;

export interface CloudTtsSettings {
  engineMode: VoiceEngineMode;
  voiceId: NeuralVoiceId;
  speakingRate: number;
  endpointUrl: string;
}

export type CloudTtsProviderStatus = 'idle' | 'cloud_ready' | 'fallback_local';

export interface CloudTtsCacheStats {
  memoryEntries: number;
  lastProviderStatus: CloudTtsProviderStatus;
}

export interface CloudTtsSpeakOptions {
  onEnded?: () => void;
  onError?: () => void;
  signal?: AbortSignal;
}

export const CLOUD_TTS_STORAGE_KEY = 'kinesis-cloud-tts-v1';

const IDB_NAME = 'kinesis-tts-cache-v1';
const IDB_STORE = 'audio';
const IDB_VERSION = 1;

const MAX_MEMORY_ENTRIES = 128;
const MAX_IDB_ENTRIES = 150;
const MAX_TEXT_LENGTH = 400;
const MIN_SPEAKING_RATE = 0.5;
const MAX_SPEAKING_RATE = 2.0;
const DEFAULT_SPEAKING_RATE = 0.96;
const DEFAULT_VOICE_ID: NeuralVoiceId = 'en-US-Chirp3-HD-Aoede';
const SPEAK_FETCH_TIMEOUT_MS = 4500;
const PREWARM_FETCH_TIMEOUT_MS = 8000;
const PREWARM_CONCURRENCY = 2;
const UNCONFIGURED_BACKOFF_MS = 5 * 60 * 1000;
const AUTH_ERROR_BACKOFF_MS = 60 * 1000;

const VALID_ENGINE_MODES = new Set<VoiceEngineMode>(['cloud_neural', 'local_os', 'chimes_only']);
const VALID_VOICE_IDS = new Set<NeuralVoiceId>(NEURAL_VOICE_PRESETS.map((p) => p.id));

interface ViteEnvRecord {
  VITE_TTS_ENDPOINT?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

interface PlaybackGlobals {
  Audio?: typeof Audio;
  URL?: typeof URL;
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
  localStorage?: Storage;
  indexedDB?: IDBFactory;
  window?: {
    Audio?: typeof Audio;
    URL?: typeof URL;
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
    localStorage?: Storage;
    indexedDB?: IDBFactory;
  };
}

function getViteEnv(): ViteEnvRecord {
  try {
    const meta = import.meta as unknown as { env?: ViteEnvRecord };
    return meta.env ?? {};
  } catch {
    return {};
  }
}

export function resolveDefaultTtsEndpointUrl(): string {
  const env = getViteEnv();
  const explicit = env.VITE_TTS_ENDPOINT?.trim();
  if (explicit) return explicit;
  const supabaseUrl = env.VITE_SUPABASE_URL?.trim();
  if (supabaseUrl) {
    return `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/tts-synthesize`;
  }
  return '/api/tts';
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function resolveStorage(): Storage | null {
  try {
    const g = globalThis as unknown as PlaybackGlobals;
    const storage = g.window?.localStorage ?? g.localStorage;
    if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') {
      return storage;
    }
  } catch {
    // Ignore restricted storage access (e.g., private browsing).
  }
  return null;
}

function resolveIndexedDB(): IDBFactory | null {
  try {
    const g = globalThis as unknown as PlaybackGlobals;
    const idb = g.window?.indexedDB ?? g.indexedDB;
    if (idb && typeof idb.open === 'function') {
      return idb;
    }
  } catch {
    // Ignore restricted IndexedDB access.
  }
  return null;
}

function resolveAudioCtor(): (typeof Audio) | null {
  const g = globalThis as unknown as PlaybackGlobals;
  const ctor = g.Audio ?? g.window?.Audio;
  return typeof ctor === 'function' ? ctor : null;
}

function resolveUrlApi(): (typeof URL) | null {
  const g = globalThis as unknown as PlaybackGlobals;
  const urlApi = g.URL ?? g.window?.URL;
  if (
    urlApi &&
    typeof urlApi.createObjectURL === 'function' &&
    typeof urlApi.revokeObjectURL === 'function'
  ) {
    return urlApi;
  }
  return null;
}

function resolveAudioContextCtor(): (typeof AudioContext) | null {
  const g = globalThis as unknown as PlaybackGlobals;
  const ctor =
    g.AudioContext ??
    g.webkitAudioContext ??
    g.window?.AudioContext ??
    g.window?.webkitAudioContext;
  return typeof ctor === 'function' ? ctor : null;
}

function getDefaultSettings(): CloudTtsSettings {
  return {
    engineMode: 'local_os',
    voiceId: DEFAULT_VOICE_ID,
    speakingRate: DEFAULT_SPEAKING_RATE,
    endpointUrl: resolveDefaultTtsEndpointUrl(),
  };
}

function isAllowedEndpointUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed === '/api/tts') return true;
  if (trimmed.startsWith('/')) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const env = getViteEnv();
  const candidates = [env.VITE_TTS_ENDPOINT?.trim(), env.VITE_SUPABASE_URL?.trim()].filter(
    (c): c is string => Boolean(c),
  );
  for (const candidate of candidates) {
    try {
      if (new URL(candidate).origin === parsed.origin) return true;
    } catch {
      // Ignore malformed env url
    }
  }
  // Allow explicit non-Supabase test endpoints only if configured programmatically via configure()
  return false;
}

function normalizeSettings(
  base: CloudTtsSettings,
  patch?: Partial<CloudTtsSettings> | null,
  enforceOriginAllowlist = false,
): CloudTtsSettings {
  if (!patch || typeof patch !== 'object') {
    return { ...base };
  }

  const engineMode: VoiceEngineMode =
    typeof patch.engineMode === 'string' &&
    VALID_ENGINE_MODES.has(patch.engineMode as VoiceEngineMode)
      ? (patch.engineMode as VoiceEngineMode)
      : base.engineMode;

  const voiceId: NeuralVoiceId =
    typeof patch.voiceId === 'string' && VALID_VOICE_IDS.has(patch.voiceId as NeuralVoiceId)
      ? (patch.voiceId as NeuralVoiceId)
      : base.voiceId;

  const speakingRate =
    typeof patch.speakingRate === 'number' && Number.isFinite(patch.speakingRate)
      ? clamp(patch.speakingRate, MIN_SPEAKING_RATE, MAX_SPEAKING_RATE)
      : base.speakingRate;

  const rawEndpoint =
    typeof patch.endpointUrl === 'string' ? patch.endpointUrl.trim() : '';
  const endpointUrl =
    rawEndpoint.length > 0 && (!enforceOriginAllowlist || isAllowedEndpointUrl(rawEndpoint))
      ? rawEndpoint
      : base.endpointUrl;

  return { engineMode, voiceId, speakingRate, endpointUrl };
}

export function loadCloudTtsSettings(): CloudTtsSettings {
  const defaults = getDefaultSettings();
  const storage = resolveStorage();
  if (!storage) return defaults;

  try {
    const raw = storage.getItem(CLOUD_TTS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    return normalizeSettings(defaults, parsed as Partial<CloudTtsSettings>, true);
  } catch {
    return defaults;
  }
}

export function saveCloudTtsSettings(settings: CloudTtsSettings): void {
  const storage = resolveStorage();
  if (!storage) return;

  const normalized = normalizeSettings(getDefaultSettings(), settings);
  try {
    storage.setItem(CLOUD_TTS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or privacy restrictions.
  }
}

function buildCacheKey(voiceId: NeuralVoiceId, speakingRate: number, text: string): string {
  return `${voiceId}|${speakingRate.toFixed(2)}|${text}`;
}

function shouldAttachSupabaseAuth(endpointUrl: string): boolean {
  const env = getViteEnv();
  const supaUrl = env.VITE_SUPABASE_URL?.trim();
  if (!supaUrl) return false;
  try {
    return new URL(endpointUrl, 'http://localhost').origin === new URL(supaUrl).origin;
  } catch {
    return false;
  }
}

async function resolveSupabaseAccessToken(): Promise<string | null> {
  try {
    const mod = await import('../backend/supabaseClient');
    const sb = mod.getSupabaseClient();
    if (!sb) return null;
    const { data } = await sb.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function buildRequestHeaders(
  endpointUrl: string,
  getAccessToken?: () => Promise<string | null>,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'audio/mpeg',
  };
  if (shouldAttachSupabaseAuth(endpointUrl)) {
    const env = getViteEnv();
    const apiKey = (
      env.VITE_SUPABASE_PUBLISHABLE_KEY ??
      env.VITE_SUPABASE_ANON_KEY ??
      ''
    ).trim();
    if (apiKey) {
      headers.apikey = apiKey;
    }
    const token = getAccessToken
      ? await getAccessToken()
      : await resolveSupabaseAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }
  return headers;
}

export interface CloudTtsClientOptions {
  getAccessToken?: () => Promise<string | null>;
}

/**
 * Cloud Neural TTS client (Google Cloud Chirp 3 HD via Supabase Edge Function or Vite dev proxy)
 * with 2-tier audio caching (in-memory LRU + IndexedDB), request deduplication, prewarming,
 * instant preemption/cancellation, and graceful offline/503 fallback signaling.
 */
export class CloudTtsClient {
  private settings: CloudTtsSettings;
  private readonly memoryCache = new Map<string, ArrayBuffer>();
  private readonly inFlightFetches = new Map<
    string,
    { promise: Promise<ArrayBuffer | null>; controller: AbortController; refs: number }
  >();
  private readonly prewarmControllers = new Set<AbortController>();
  private readonly unconfiguredBackoffUntil = new Map<string, number>();
  private readonly getAccessToken?: () => Promise<string | null>;
  private prewarmProbePromise: Promise<boolean> | null = null;
  private lastProviderStatus: CloudTtsProviderStatus = 'idle';

  private activeFetchController: AbortController | null = null;
  private stopActivePlayback: (() => void) | null = null;
  private playSeq = 0;

  private audioCtx: AudioContext | null = null;
  private idbPromise: Promise<IDBDatabase | null> | null = null;
  private idbInstance: IDBDatabase | null = null;
  private disposed = false;

  constructor(initialSettings?: Partial<CloudTtsSettings>, options?: CloudTtsClientOptions) {
    this.settings = normalizeSettings(loadCloudTtsSettings(), initialSettings);
    this.getAccessToken = options?.getAccessToken;
  }

  getSettings(): CloudTtsSettings {
    return { ...this.settings };
  }

  configure(partial: Partial<CloudTtsSettings>): CloudTtsSettings {
    const prev = this.settings;
    const next = normalizeSettings(prev, partial);
    this.settings = next;

    if (next.engineMode !== 'cloud_neural') {
      this.cancel();
    }
    if (next.endpointUrl !== prev.endpointUrl) {
      this.unconfiguredBackoffUntil.delete(prev.endpointUrl);
      this.unconfiguredBackoffUntil.delete(next.endpointUrl);
      this.lastProviderStatus = 'idle';
    }
    return { ...this.settings };
  }

  getCacheStats(): CloudTtsCacheStats {
    return {
      memoryEntries: this.memoryCache.size,
      lastProviderStatus: this.lastProviderStatus,
    };
  }

  /**
   * Returns true only when `text` is already warm in the synchronous in-memory LRU cache
   * (zero network latency). Used to keep `safety_pause` cues instant.
   */
  hasMemoryCached(text: string): boolean {
    if (this.disposed || this.settings.engineMode !== 'cloud_neural') return false;
    const trimmed = text.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TEXT_LENGTH) return false;
    const key = buildCacheKey(this.settings.voiceId, this.settings.speakingRate, trimmed);
    return this.memoryCache.has(key);
  }

  /**
   * Synchronous fast-path check indicating whether cloud/cached audio playback can be attempted.
   * Returns false immediately in environments lacking both audio playback APIs or fetch (when uncached).
   */
  canAttempt(text: string): boolean {
    if (this.disposed) return false;
    if (this.settings.engineMode !== 'cloud_neural') return false;
    const trimmed = text.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TEXT_LENGTH) return false;
    if (!this.canPlaybackAudio()) return false;

    const key = buildCacheKey(this.settings.voiceId, this.settings.speakingRate, trimmed);
    if (this.memoryCache.has(key)) return true;
    if (this.isEndpointBackedOff(this.settings.endpointUrl)) return false;
    if (resolveIndexedDB() !== null) return true;
    return typeof fetch === 'function' && this.settings.endpointUrl.length > 0;
  }

  canPlaybackAudio(): boolean {
    if (resolveAudioCtor() !== null && resolveUrlApi() !== null) {
      return true;
    }
    return resolveAudioContextCtor() !== null;
  }

  /**
   * Synthesizes (or loads from 2-tier cache) and begins playing MP3 audio for `text`.
   * Resolves `true` once playback has started (calling `opts.onEnded` / `opts.onError` later),
   * or resolves `false` immediately if offline, unconfigured (503), cancelled, or unplayable
   * so callers can seamlessly fall back to local OS speech.
   */
  async speak(text: string, opts?: CloudTtsSpeakOptions): Promise<boolean> {
    if (this.disposed) return false;
    if (this.settings.engineMode !== 'cloud_neural') return false;

    const trimmed = text.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TEXT_LENGTH) return false;
    if (opts?.signal?.aborted) return false;

    // Cancel any currently active fetch or playback before starting the new cue.
    this.cancel();
    const mySeq = ++this.playSeq;

    const controller = new AbortController();
    this.activeFetchController = controller;

    const onExternalAbort = (): void => {
      controller.abort();
      if (mySeq === this.playSeq) {
        this.cancel();
      }
    };
    if (opts?.signal) {
      if (opts.signal.aborted) {
        this.activeFetchController = null;
        return false;
      }
      opts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const buffer = await this.resolveAudioBuffer(
        trimmed,
        this.settings.voiceId,
        this.settings.speakingRate,
        this.settings.endpointUrl,
        controller.signal,
        SPEAK_FETCH_TIMEOUT_MS,
      );

      if (this.disposed || mySeq !== this.playSeq || controller.signal.aborted) {
        return false;
      }
      if (!buffer || buffer.byteLength === 0) {
        return false;
      }

      return await this.playAudioBuffer(buffer, mySeq, controller.signal, opts);
    } catch {
      return false;
    } finally {
      if (this.activeFetchController === controller) {
        this.activeFetchController = null;
      }
      if (opts?.signal) {
        opts.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  /**
   * Aborts any in-flight synthesis request and immediately stops active MP3 playback.
   * Critical for zero-lag `safety_pause` preemption.
   */
  cancel(): void {
    this.playSeq++;

    if (this.activeFetchController) {
      const ctrl = this.activeFetchController;
      this.activeFetchController = null;
      try {
        ctrl.abort();
      } catch {
        // Ignore abort errors.
      }
    }

    if (this.stopActivePlayback) {
      const stop = this.stopActivePlayback;
      this.stopActivePlayback = null;
      try {
        stop();
      } catch {
        // Ignore playback stop errors.
      }
    }
  }

  /**
   * Quietly fetches and caches core phrases with deduplication and a concurrency cap of 2.
   * Fails silently if offline or endpoint is unconfigured (503).
   */
  async prewarm(phrases: readonly string[]): Promise<void> {
    if (this.disposed) return;
    if (this.settings.engineMode !== 'cloud_neural') return;
    if (typeof fetch !== 'function' || !this.settings.endpointUrl) return;

    const { voiceId, speakingRate, endpointUrl } = this.settings;
    if (this.isEndpointBackedOff(endpointUrl)) {
      this.lastProviderStatus = 'fallback_local';
      return;
    }

    const seen = new Set<string>();
    const queue: string[] = [];

    for (const raw of phrases) {
      const trimmed = raw.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_TEXT_LENGTH) continue;
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);

      const key = buildCacheKey(voiceId, speakingRate, trimmed);
      if (this.memoryCache.has(key)) continue;
      queue.push(trimmed);
    }

    if (queue.length === 0) return;

    let cursor = 0;

    // While provider readiness is unknown ('idle'), probe a single phrase first
    // before fanning out to concurrency 2 so an unconfigured 503 endpoint only logs 1 probe.
    if (this.lastProviderStatus === 'idle') {
      if (this.prewarmProbePromise) {
        const probeOk = await this.prewarmProbePromise;
        if (!probeOk || this.disposed || this.isEndpointBackedOff(endpointUrl)) {
          return;
        }
      } else {
        const probePhrase = queue[cursor++];
        if (!probePhrase) return;
        const probeCtrl = new AbortController();
        this.prewarmControllers.add(probeCtrl);
        const probePromise = (async (): Promise<boolean> => {
          try {
            const buf = await this.resolveAudioBuffer(
              probePhrase,
              voiceId,
              speakingRate,
              endpointUrl,
              probeCtrl.signal,
              PREWARM_FETCH_TIMEOUT_MS,
            );
            return buf !== null && buf.byteLength > 0;
          } catch {
            return false;
          } finally {
            this.prewarmControllers.delete(probeCtrl);
          }
        })();
        this.prewarmProbePromise = probePromise;
        let probeOk = false;
        try {
          probeOk = await probePromise;
        } finally {
          if (this.prewarmProbePromise === probePromise) {
            this.prewarmProbePromise = null;
          }
        }
        if (!probeOk || this.disposed || this.isEndpointBackedOff(endpointUrl)) {
          return;
        }
      }
    }

    const remaining = queue.length - cursor;
    if (remaining <= 0) return;

    let providerFailed = false;

    const worker = async (): Promise<void> => {
      while (!this.disposed && !providerFailed && !this.isEndpointBackedOff(endpointUrl)) {
        const idx = cursor++;
        if (idx >= queue.length) return;
        const phrase = queue[idx];
        if (!phrase) return;

        const ctrl = new AbortController();
        this.prewarmControllers.add(ctrl);
        try {
          const buf = await this.resolveAudioBuffer(
            phrase,
            voiceId,
            speakingRate,
            endpointUrl,
            ctrl.signal,
            PREWARM_FETCH_TIMEOUT_MS,
          );
          if (!buf) {
            providerFailed = true;
            return;
          }
        } catch {
          providerFailed = true;
          return;
        } finally {
          this.prewarmControllers.delete(ctrl);
        }
      }
    };

    const workerCount = Math.min(PREWARM_CONCURRENCY, remaining);
    const workers: Promise<void>[] = [];
    for (let i = 0; i < workerCount; i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();

    for (const ctrl of Array.from(this.prewarmControllers)) {
      try {
        ctrl.abort();
      } catch {
        // Ignore abort errors.
      }
    }
    this.prewarmControllers.clear();
    this.prewarmProbePromise = null;
    this.unconfiguredBackoffUntil.clear();
    this.inFlightFetches.clear();
    this.memoryCache.clear();

    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      if (ctx.state !== 'closed') {
        try {
          void Promise.resolve(ctx.close()).catch(() => {});
        } catch {
          // Ignore close errors.
        }
      }
    }

    if (this.idbInstance) {
      try {
        this.idbInstance.close();
      } catch {
        // Ignore close errors.
      }
      this.idbInstance = null;
    }
    this.idbPromise = null;
  }

  private async resolveAudioBuffer(
    text: string,
    voiceId: NeuralVoiceId,
    speakingRate: number,
    endpointUrl: string,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<ArrayBuffer | null> {
    const key = buildCacheKey(voiceId, speakingRate, text);

    // Tier 1: In-memory cache (LRU refresh on hit)
    const memHit = this.memoryCache.get(key);
    if (memHit) {
      this.memoryCache.delete(key);
      this.memoryCache.set(key, memHit);
      this.lastProviderStatus = 'cloud_ready';
      return memHit;
    }

    // Tier 2: IndexedDB cache (only await when IndexedDB is available)
    if (resolveIndexedDB() !== null) {
      const idbHit = await this.readFromIdb(key);
      if (signal.aborted || this.disposed) return null;
      if (idbHit && idbHit.byteLength > 0) {
        this.setMemoryCache(key, idbHit);
        this.lastProviderStatus = 'cloud_ready';
        return idbHit;
      }
    }

    // Tier 3: Network synthesis via endpoint
    if (typeof fetch !== 'function' || !endpointUrl) {
      this.lastProviderStatus = 'fallback_local';
      return null;
    }

    // Reuse an identical in-flight fetch with ref-counted abort so cancelling one caller
    // does not abort another caller waiting for the same phrase.
    let entry = this.inFlightFetches.get(key);
    if (!entry) {
      const sharedController = new AbortController();
      const promise = this.fetchAudioFromEndpoint(
        key,
        text,
        voiceId,
        speakingRate,
        endpointUrl,
        sharedController.signal,
        timeoutMs,
      );
      entry = { promise, controller: sharedController, refs: 0 };
      this.inFlightFetches.set(key, entry);
      const created = entry;
      void promise.finally(() => {
        if (this.inFlightFetches.get(key) === created) {
          this.inFlightFetches.delete(key);
        }
      });
    }

    const activeEntry = entry;
    activeEntry.refs += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      activeEntry.refs -= 1;
      if (activeEntry.refs <= 0) {
        activeEntry.controller.abort();
        if (this.inFlightFetches.get(key) === activeEntry) {
          this.inFlightFetches.delete(key);
        }
      }
    };
    const onCallerAbort = (): void => release();
    signal.addEventListener('abort', onCallerAbort, { once: true });
    try {
      return await this.raceWithAbort(activeEntry.promise, signal);
    } finally {
      signal.removeEventListener('abort', onCallerAbort);
      release();
    }
  }

  private raceWithAbort<T>(promise: Promise<T | null>, signal: AbortSignal): Promise<T | null> {
    if (signal.aborted) return Promise.resolve(null);
    return new Promise<T | null>((resolve) => {
      const onAbort = (): void => {
        resolve(null);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise
        .then((result) => {
          signal.removeEventListener('abort', onAbort);
          resolve(signal.aborted ? null : result);
        })
        .catch(() => {
          signal.removeEventListener('abort', onAbort);
          resolve(null);
        });
    });
  }

  private isEndpointBackedOff(endpointUrl: string): boolean {
    const until = this.unconfiguredBackoffUntil.get(endpointUrl);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.unconfiguredBackoffUntil.delete(endpointUrl);
    return false;
  }

  private async fetchAudioFromEndpoint(
    cacheKey: string,
    text: string,
    voiceId: NeuralVoiceId,
    speakingRate: number,
    endpointUrl: string,
    callerSignal: AbortSignal,
    timeoutMs: number,
  ): Promise<ArrayBuffer | null> {
    if (this.isEndpointBackedOff(endpointUrl)) {
      this.lastProviderStatus = 'fallback_local';
      return null;
    }

    const reqController = new AbortController();
    const onCallerAbort = (): void => {
      reqController.abort();
    };
    if (callerSignal.aborted) {
      return null;
    }
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });

    let timedOut = false;
    const timer = globalThis.setTimeout(() => {
      timedOut = true;
      reqController.abort();
    }, timeoutMs);

    try {
      const headers: Record<string, string> = shouldAttachSupabaseAuth(endpointUrl)
        ? await buildRequestHeaders(endpointUrl, this.getAccessToken)
        : {
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          };
      if (reqController.signal.aborted) {
        return null;
      }
      const response = await fetch(endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text,
          voice: voiceId,
          speakingRate,
        }),
        signal: reqController.signal,
      });

      if (!response.ok) {
        if (response.status === 503) {
          this.unconfiguredBackoffUntil.set(endpointUrl, Date.now() + UNCONFIGURED_BACKOFF_MS);
        } else if (
          response.status === 401 ||
          response.status === 403 ||
          response.status === 404 ||
          response.status === 429
        ) {
          const retryAfterRaw = response.headers?.get?.('retry-after');
          const retryAfterS = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : NaN;
          const waitMs =
            Number.isFinite(retryAfterS) && retryAfterS > 0
              ? Math.min(UNCONFIGURED_BACKOFF_MS, retryAfterS * 1000)
              : response.status === 404
                ? UNCONFIGURED_BACKOFF_MS
                : AUTH_ERROR_BACKOFF_MS;
          this.unconfiguredBackoffUntil.set(endpointUrl, Date.now() + waitMs);
        }
        this.lastProviderStatus = 'fallback_local';
        return null;
      }

      const contentType = response.headers?.get?.('content-type') ?? '';
      if (
        contentType &&
        !contentType.toLowerCase().includes('audio/') &&
        !contentType.toLowerCase().includes('application/octet-stream')
      ) {
        this.lastProviderStatus = 'fallback_local';
        return null;
      }

      const buffer = await response.arrayBuffer();
      if (!buffer || buffer.byteLength === 0) {
        this.lastProviderStatus = 'fallback_local';
        return null;
      }

      this.setMemoryCache(cacheKey, buffer);
      this.lastProviderStatus = 'cloud_ready';
      void this.writeToIdb(cacheKey, buffer);
      return buffer;
    } catch {
      if (timedOut || !callerSignal.aborted) {
        this.lastProviderStatus = 'fallback_local';
      }
      return null;
    } finally {
      globalThis.clearTimeout(timer);
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }

  private async playAudioBuffer(
    buffer: ArrayBuffer,
    mySeq: number,
    signal: AbortSignal,
    opts?: CloudTtsSpeakOptions,
  ): Promise<boolean> {
    const AudioCtor = resolveAudioCtor();
    const urlApi = resolveUrlApi();

    if (AudioCtor && urlApi) {
      const playedViaHtmlAudio = await this.playViaHtmlAudio(
        buffer,
        mySeq,
        signal,
        AudioCtor,
        urlApi,
        opts,
      );
      if (playedViaHtmlAudio) return true;
      if (this.disposed || mySeq !== this.playSeq || signal.aborted) return false;
    }

    const AudioCtxCtor = resolveAudioContextCtor();
    if (AudioCtxCtor) {
      return this.playViaWebAudio(buffer, mySeq, signal, AudioCtxCtor, opts);
    }

    return false;
  }

  private async playViaHtmlAudio(
    buffer: ArrayBuffer,
    mySeq: number,
    signal: AbortSignal,
    AudioCtor: typeof Audio,
    urlApi: typeof URL,
    opts?: CloudTtsSpeakOptions,
  ): Promise<boolean> {
    let objectUrl: string;
    try {
      const blob = new Blob([buffer], { type: 'audio/mpeg' });
      objectUrl = urlApi.createObjectURL(blob);
    } catch {
      return false;
    }

    let audio: HTMLAudioElement;
    try {
      audio = new AudioCtor(objectUrl);
    } catch {
      try {
        urlApi.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors.
      }
      return false;
    }

    let cleaned = false;
    let started = false;
    let cancelled = false;

    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      audio.onended = null;
      audio.onerror = null;
      try {
        urlApi.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors.
      }
      if (this.stopActivePlayback === stopPlayback) {
        this.stopActivePlayback = null;
      }
    };

    const stopPlayback = (): void => {
      cancelled = true;
      try {
        audio.pause();
      } catch {
        // Ignore pause errors.
      }
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore seek errors on unloaded media.
      }
      try {
        audio.src = '';
      } catch {
        // Ignore src reset errors.
      }
      cleanup();
    };

    audio.onended = () => {
      const wasActive = started && !cancelled && !this.disposed && mySeq === this.playSeq;
      cleanup();
      if (wasActive) {
        opts?.onEnded?.();
      }
    };

    audio.onerror = () => {
      const wasActive = started && !cancelled && !this.disposed && mySeq === this.playSeq;
      cleanup();
      if (wasActive) {
        opts?.onError?.();
      }
    };

    this.stopActivePlayback = stopPlayback;
    started = true;

    try {
      const playResult = audio.play();
      if (playResult && typeof playResult.then === 'function') {
        await playResult;
      }
    } catch {
      started = false;
      stopPlayback();
      return false;
    }

    if (this.disposed || mySeq !== this.playSeq || signal.aborted || cancelled) {
      started = false;
      stopPlayback();
      return false;
    }

    return true;
  }

  private async playViaWebAudio(
    buffer: ArrayBuffer,
    mySeq: number,
    signal: AbortSignal,
    AudioCtxCtor: typeof AudioContext,
    opts?: CloudTtsSpeakOptions,
  ): Promise<boolean> {
    try {
      if (!this.audioCtx || this.audioCtx.state === 'closed') {
        this.audioCtx = new AudioCtxCtor();
      }
      const ctx = this.audioCtx;
      if (
        typeof ctx.decodeAudioData !== 'function' ||
        typeof ctx.createBufferSource !== 'function'
      ) {
        return false;
      }

      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        await ctx.resume();
      }
      if (this.disposed || mySeq !== this.playSeq || signal.aborted) {
        return false;
      }

      // Clone buffer so decodeAudioData does not detach our cached ArrayBuffer.
      const decoded = await ctx.decodeAudioData(buffer.slice(0));
      if (this.disposed || mySeq !== this.playSeq || signal.aborted) {
        return false;
      }

      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(ctx.destination);

      let cancelled = false;
      let cleaned = false;

      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        source.onended = null;
        try {
          source.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        if (this.stopActivePlayback === stopPlayback) {
          this.stopActivePlayback = null;
        }
      };

      const stopPlayback = (): void => {
        cancelled = true;
        try {
          source.stop();
        } catch {
          // Ignore stop errors if already stopped.
        }
        cleanup();
      };

      source.onended = () => {
        const wasActive = !cancelled && !this.disposed && mySeq === this.playSeq;
        cleanup();
        if (wasActive) {
          opts?.onEnded?.();
        }
      };

      this.stopActivePlayback = stopPlayback;
      source.start(0);
      return true;
    } catch {
      return false;
    }
  }

  private setMemoryCache(key: string, buffer: ArrayBuffer): void {
    if (this.memoryCache.has(key)) {
      this.memoryCache.delete(key);
    } else if (this.memoryCache.size >= MAX_MEMORY_ENTRIES) {
      const oldestKey = this.memoryCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.memoryCache.delete(oldestKey);
      }
    }
    this.memoryCache.set(key, buffer);
  }

  private openIdb(): Promise<IDBDatabase | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.idbPromise) return this.idbPromise;

    const idb = resolveIndexedDB();
    if (!idb) return Promise.resolve(null);

    this.idbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = idb.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          try {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
              db.createObjectStore(IDB_STORE);
            }
          } catch {
            // Ignore upgrade errors.
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          if (this.disposed) {
            try {
              db.close();
            } catch {
              // Ignore close errors.
            }
            resolve(null);
            return;
          }
          this.idbInstance = db;
          resolve(db);
        };
        req.onerror = () => {
          this.idbPromise = null;
          resolve(null);
        };
      } catch {
        this.idbPromise = null;
        resolve(null);
      }
    });

    return this.idbPromise;
  }

  private async readFromIdb(key: string): Promise<ArrayBuffer | null> {
    const db = await this.openIdb();
    if (!db || this.disposed) return null;

    return new Promise<ArrayBuffer | null>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(key);
        req.onsuccess = () => {
          const result: unknown = req.result;
          if (result instanceof ArrayBuffer) {
            resolve(result);
          } else if (ArrayBuffer.isView(result)) {
            const view = new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
            resolve(view.slice().buffer);
          } else if (
            result &&
            typeof result === 'object' &&
            'buffer' in result &&
            (result as { buffer?: unknown }).buffer instanceof ArrayBuffer
          ) {
            resolve((result as { buffer: ArrayBuffer }).buffer);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async writeToIdb(key: string, buffer: ArrayBuffer): Promise<void> {
    const db = await this.openIdb();
    if (!db || this.disposed) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const req = store.put({ buffer, lastUsedAt: Date.now() }, key);
        req.onsuccess = () => {
          if (typeof store.getAllKeys === 'function' && typeof store.delete === 'function') {
            try {
              const keysReq = store.getAllKeys();
              keysReq.onsuccess = () => {
                const keys = Array.isArray(keysReq.result) ? keysReq.result : [];
                if (keys.length > MAX_IDB_ENTRIES) {
                  const overflow = keys.length - MAX_IDB_ENTRIES;
                  for (let i = 0; i < overflow; i += 1) {
                    const k = keys[i];
                    if (k !== undefined && k !== key) {
                      store.delete(k);
                    }
                  }
                }
                resolve();
              };
              keysReq.onerror = () => resolve();
              return;
            } catch {
              // Ignore pruning failure
            }
          }
          resolve();
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
