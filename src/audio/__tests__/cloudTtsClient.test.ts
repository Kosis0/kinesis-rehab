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

import {
  CLOUD_TTS_STORAGE_KEY,
  CloudTtsClient,
  NEURAL_VOICE_PRESETS,
  loadCloudTtsSettings,
  saveCloudTtsSettings,
} from '../cloudTtsClient';
import { SpeechBridge } from '../speechBridge';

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

function makeFakeStorage(): Storage & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get length() {
      return store.size;
    },
    clear: vi.fn(() => store.clear()),
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    key: vi.fn((index: number) => Array.from(store.keys())[index] ?? null),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
  };
}

class MockHtmlAudio {
  static instances: MockHtmlAudio[] = [];
  static shouldRejectPlay = false;

  src: string;
  currentTime = 0;
  paused = true;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async () => {
    if (MockHtmlAudio.shouldRejectPlay) {
      throw new Error('NotAllowedError: autoplay blocked');
    }
    this.paused = false;
  });
  pause = vi.fn(() => {
    this.paused = true;
  });

  constructor(src: string) {
    this.src = src;
    MockHtmlAudio.instances.push(this);
  }

  triggerEnded(): void {
    this.paused = true;
    this.onended?.();
  }

  triggerError(): void {
    this.paused = true;
    this.onerror?.();
  }
}

class MockUtterance {
  text: string;
  rate = 1;
  pitch = 1;
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

function makeMp3Buffer(seed = 1): ArrayBuffer {
  const bytes = new Uint8Array([0x49, 0x44, 0x33, seed & 0xff, 0x00, 0x01, 0x02, 0x03]);
  return bytes.buffer;
}

function makeAudioResponse(buffer: ArrayBuffer = makeMp3Buffer()): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'Content-Type': 'audio/mpeg' }),
    arrayBuffer: async () => buffer.slice(0),
  } as unknown as Response;
}

function makeErrorResponse(status: number, body: Record<string, unknown> = { error: 'TTS_NOT_CONFIGURED' }): Response {
  return {
    ok: false,
    status,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response;
}

function createMockIndexedDB(initialEntries: Record<string, ArrayBuffer> = {}): {
  factory: IDBFactory;
  store: Map<string, ArrayBuffer>;
} {
  const store = new Map<string, ArrayBuffer>(Object.entries(initialEntries));
  const objectStoreNames = {
    contains: (name: string) => name === 'audio',
  };

  const fakeDb = {
    objectStoreNames,
    createObjectStore: vi.fn(),
    close: vi.fn(),
    transaction: vi.fn(() => ({
      objectStore: () => ({
        get: (key: string) => {
          const req: Record<string, unknown> = { result: undefined };
          queueMicrotask(() => {
            req.result = store.get(key);
            if (typeof req.onsuccess === 'function') {
              (req.onsuccess as () => void)();
            }
          });
          return req;
        },
        put: (value: ArrayBuffer, key: string) => {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            store.set(key, value);
            if (typeof req.onsuccess === 'function') {
              (req.onsuccess as () => void)();
            }
          });
          return req;
        },
      }),
    })),
  };

  const factory = {
    open: vi.fn(() => {
      const req: Record<string, unknown> = { result: fakeDb };
      queueMicrotask(() => {
        if (typeof req.onupgradeneeded === 'function') {
          (req.onupgradeneeded as () => void)();
        }
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as () => void)();
        }
      });
      return req;
    }),
  } as unknown as IDBFactory;

  return { factory, store };
}

describe('CloudTtsSettings persistence', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_TTS_ENDPOINT', '');
    deleteGlobal('window');
    deleteGlobal('localStorage');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    deleteGlobal('window');
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      deleteGlobal('localStorage');
    }
  });

  it('exposes the 4 Chirp 3 HD neural voice presets and sensible defaults', () => {
    expect(NEURAL_VOICE_PRESETS.map((p) => p.id)).toEqual([
      'en-US-Chirp3-HD-Aoede',
      'en-US-Chirp3-HD-Leda',
      'en-US-Chirp3-HD-Orus',
      'en-US-Chirp3-HD-Puck',
    ]);

    const defaults = loadCloudTtsSettings();
    expect(defaults).toEqual({
      engineMode: 'local_os',
      voiceId: 'en-US-Chirp3-HD-Aoede',
      speakingRate: 0.96,
      endpointUrl: '/api/tts',
    });
  });

  it('persists settings to localStorage under kinesis-cloud-tts-v1 and sanitizes invalid values', () => {
    const storage = makeFakeStorage();
    setGlobal('window', { localStorage: storage });

    saveCloudTtsSettings({
      engineMode: 'local_os',
      voiceId: 'en-US-Chirp3-HD-Orus',
      speakingRate: 1.15,
      endpointUrl: '/api/tts',
    });

    expect(storage.setItem).toHaveBeenCalledWith(CLOUD_TTS_STORAGE_KEY, expect.any(String));
    expect(loadCloudTtsSettings()).toEqual({
      engineMode: 'local_os',
      voiceId: 'en-US-Chirp3-HD-Orus',
      speakingRate: 1.15,
      endpointUrl: '/api/tts',
    });

    // Rejects untrusted external endpointUrl from localStorage
    storage.store.set(
      CLOUD_TTS_STORAGE_KEY,
      JSON.stringify({
        engineMode: 'cloud_neural',
        voiceId: 'en-US-Chirp3-HD-Orus',
        speakingRate: 1.0,
        endpointUrl: 'https://evil.example.com/functions/v1/steal',
      }),
    );
    expect(loadCloudTtsSettings().endpointUrl).toBe('/api/tts');

    // Clamps out-of-range rate & falls back on invalid voice/mode
    storage.store.set(
      CLOUD_TTS_STORAGE_KEY,
      JSON.stringify({
        engineMode: 'invalid_mode',
        voiceId: 'not-allowed-voice',
        speakingRate: 9.9,
        endpointUrl: '   ',
      }),
    );
    expect(loadCloudTtsSettings()).toEqual({
      engineMode: 'local_os',
      voiceId: 'en-US-Chirp3-HD-Aoede',
      speakingRate: 2.0,
      endpointUrl: '/api/tts',
    });

    // Handles corrupt JSON safely
    storage.store.set(CLOUD_TTS_STORAGE_KEY, '{corrupt json');
    expect(loadCloudTtsSettings().voiceId).toBe('en-US-Chirp3-HD-Aoede');
  });
});

describe('CloudTtsClient', () => {
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const originalURL = Object.getOwnPropertyDescriptor(globalThis, 'URL');
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let createObjectURL: ReturnType<typeof vi.fn>;
  let urlCounter = 0;

  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_TTS_ENDPOINT', '');
    MockHtmlAudio.instances = [];
    MockHtmlAudio.shouldRejectPlay = false;
    urlCounter = 0;
    createObjectURL = vi.fn(() => `blob:kinesis-tts-${++urlCounter}`);
    revokeObjectURL = vi.fn();

    deleteGlobal('window');
    deleteGlobal('indexedDB');
    deleteGlobal('AudioContext');
    deleteGlobal('webkitAudioContext');
    deleteGlobal('localStorage');

    setGlobal('Audio', MockHtmlAudio);
    setGlobal('URL', {
      createObjectURL,
      revokeObjectURL,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    deleteGlobal('window');
    deleteGlobal('Audio');
    deleteGlobal('indexedDB');
    deleteGlobal('AudioContext');
    deleteGlobal('webkitAudioContext');
    if (originalURL) {
      Object.defineProperty(globalThis, 'URL', originalURL);
    } else {
      deleteGlobal('URL');
    }
    if (originalFetch) {
      Object.defineProperty(globalThis, 'fetch', originalFetch);
    } else {
      deleteGlobal('fetch');
    }
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      deleteGlobal('localStorage');
    }
  });

  it('fetches MP3 on cache miss, hits in-memory cache on repeat, and keys by voice + rate', async () => {
    const fetchMock = vi.fn(async () => makeAudioResponse(makeMp3Buffer(42)));
    setGlobal('fetch', fetchMock);

    const client = new CloudTtsClient({ engineMode: 'cloud_neural' });
    expect(client.getCacheStats()).toEqual({ memoryEntries: 0, lastProviderStatus: 'idle' });

    const onEnded1 = vi.fn();
    const played1 = await client.speak('Raise slowly', { onEnded: onEnded1 });
    expect(played1).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          text: 'Raise slowly',
          voice: 'en-US-Chirp3-HD-Aoede',
          speakingRate: 0.96,
        }),
      }),
    );
    expect(client.getCacheStats()).toEqual({
      memoryEntries: 1,
      lastProviderStatus: 'cloud_ready',
    });
    expect(MockHtmlAudio.instances).toHaveLength(1);
    MockHtmlAudio.instances[0]!.triggerEnded();
    expect(onEnded1).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:kinesis-tts-1');

    // Second speak for same phrase + voice + rate -> memory cache hit, 0 extra fetch calls
    const onEnded2 = vi.fn();
    const played2 = await client.speak('Raise slowly', { onEnded: onEnded2 });
    expect(played2).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    MockHtmlAudio.instances[1]!.triggerEnded();
    expect(onEnded2).toHaveBeenCalledTimes(1);

    // Switching voice triggers a new cache entry & fetch
    client.configure({ voiceId: 'en-US-Chirp3-HD-Orus' });
    const played3 = await client.speak('Raise slowly');
    expect(played3).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(client.getCacheStats().memoryEntries).toBe(2);

    client.dispose();
  });

  it('uses IndexedDB tier-2 cache when available and promotes hits to memory without fetching', async () => {
    const cacheKey = 'en-US-Chirp3-HD-Aoede|0.96|Hold steady';
    const { factory, store } = createMockIndexedDB({
      [cacheKey]: makeMp3Buffer(7),
    });
    setGlobal('indexedDB', factory);

    const fetchMock = vi.fn(async () => makeAudioResponse(makeMp3Buffer(9)));
    setGlobal('fetch', fetchMock);

    const client = new CloudTtsClient({ engineMode: 'cloud_neural' });
    const played = await client.speak('Hold steady');
    expect(played).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.getCacheStats()).toEqual({
      memoryEntries: 1,
      lastProviderStatus: 'cloud_ready',
    });

    // Miss writes back to IDB
    const played2 = await client.speak('Lower slowly');
    expect(played2).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(store.has('en-US-Chirp3-HD-Aoede|0.96|Lower slowly')).toBe(true);

    client.dispose();
  });

  it('falls back to Web Audio API playback when HTMLAudioElement is unavailable without detaching cached buffer', async () => {
    deleteGlobal('Audio');
    const decodedBuffers: ArrayBuffer[] = [];
    const createdSources: Array<{
      buffer: unknown;
      onended: (() => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    }> = [];

    class MockPlaybackAudioContext {
      state = 'running';
      destination = { kind: 'dest' };
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        this.state = 'closed';
      });
      decodeAudioData = vi.fn(async (buf: ArrayBuffer) => {
        decodedBuffers.push(buf);
        return { duration: 1.2 };
      });
      createBufferSource = vi.fn(() => {
        const src = {
          buffer: null as unknown,
          onended: null as (() => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        createdSources.push(src);
        return src;
      });
    }

    setGlobal('AudioContext', MockPlaybackAudioContext);
    const cachedRef = makeMp3Buffer(11);
    setGlobal('fetch', vi.fn(async () => makeAudioResponse(cachedRef)));

    const client = new CloudTtsClient({ engineMode: 'cloud_neural' });
    const onEnded = vi.fn();
    const played = await client.speak('One more', { onEnded });
    expect(played).toBe(true);
    expect(createdSources).toHaveLength(1);
    expect(createdSources[0]!.start).toHaveBeenCalledWith(0);

    // Repeat plays from cache with a fresh sliced ArrayBuffer
    const playedAgain = await client.speak('One more');
    expect(playedAgain).toBe(true);
    expect(createdSources[0]!.stop).toHaveBeenCalled(); // previous cancelled
    expect(decodedBuffers).toHaveLength(2);
    expect(decodedBuffers[0]).not.toBe(decodedBuffers[1]);

    client.dispose();
  });

  it('deduplicates prewarm phrases, enforces concurrency cap of 2, and fails silently on 503', async () => {
    let active = 0;
    let maxActive = 0;
    const requestedTexts: string[] = [];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as { text: string };
      requestedTexts.push(parsed.text);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return makeAudioResponse(makeMp3Buffer(requestedTexts.length));
    });
    setGlobal('fetch', fetchMock);

    const client = new CloudTtsClient({ engineMode: 'cloud_neural' });
    await client.prewarm(['One', 'Two', 'One', 'Three', 'Four', '  ', 'Two']);

    expect(requestedTexts).toEqual(['One', 'Two', 'Three', 'Four']);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(client.getCacheStats().memoryEntries).toBe(4);

    // Re-prewarming already cached phrases triggers zero fetches
    await client.prewarm(['One', 'Two', 'Three', 'Four']);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // 503 fails silently with a single probe (not 2 concurrent) and latches backoff
    const fetch503 = vi.fn(async () => makeErrorResponse(503));
    setGlobal('fetch', fetch503);
    const client2 = new CloudTtsClient({ engineMode: 'cloud_neural' });
    await expect(
      client2.prewarm(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']),
    ).resolves.toBeUndefined();
    expect(fetch503).toHaveBeenCalledTimes(1);
    expect(client2.getCacheStats().lastProviderStatus).toBe('fallback_local');

    // Subsequent prewarm and speak calls hit the 503 backoff without issuing more requests
    await client2.prewarm(['Zeta', 'Eta']);
    expect(await client2.speak('Theta')).toBe(false);
    expect(fetch503).toHaveBeenCalledTimes(1);

    // Changing endpointUrl resets the backoff so the new endpoint is probed
    const fetchOk = vi.fn(async () => makeAudioResponse(makeMp3Buffer(55)));
    setGlobal('fetch', fetchOk);
    client2.configure({ endpointUrl: 'https://tts.example.com/v1/synthesize' });
    expect(client2.getCacheStats().lastProviderStatus).toBe('idle');
    expect(await client2.speak('Theta')).toBe(true);
    expect(fetchOk).toHaveBeenCalledTimes(1);

    client.dispose();
    client2.dispose();
  });

  it('cancels in-flight fetch and active audio immediately for preemption without firing stale callbacks', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveFetch!: (res: Response) => void;

    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          capturedSignal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
          resolveFetch = resolve;
        }),
    );
    setGlobal('fetch', fetchMock);

    const client = new CloudTtsClient({ engineMode: 'cloud_neural' });
    const onEnded = vi.fn();
    const onError = vi.fn();
    const speakPromise = client.speak('Lift smoothly', { onEnded, onError });

    // Cancel while fetch is still pending
    client.cancel();
    expect(capturedSignal?.aborted).toBe(true);
    expect(await speakPromise).toBe(false);
    expect(onEnded).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    // Now test cancel during active HTMLAudioElement playback
    setGlobal('fetch', vi.fn(async () => makeAudioResponse()));
    const onEndedActive = vi.fn();
    const onErrorActive = vi.fn();
    const played = await client.speak('Hold steady', {
      onEnded: onEndedActive,
      onError: onErrorActive,
    });
    expect(played).toBe(true);

    const audio = MockHtmlAudio.instances.at(-1)!;
    client.cancel();
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalled();

    // Late audio callbacks after cancel must be ignored
    audio.triggerEnded();
    audio.triggerError();
    expect(onEndedActive).not.toHaveBeenCalled();
    expect(onErrorActive).not.toHaveBeenCalled();

    // Keep resolveFetch referenced cleanly
    expect(typeof resolveFetch).toBe('function');
    client.dispose();
  });

  it('returns false gracefully on 503, offline errors, invalid content-type, or autoplay rejection', async () => {
    // 503 latches backoff for that endpointUrl
    const fetch503 = vi.fn(async () => makeErrorResponse(503));
    setGlobal('fetch', fetch503);
    const client503 = new CloudTtsClient({ engineMode: 'cloud_neural' });
    expect(await client503.speak('Start')).toBe(false);
    expect(client503.getCacheStats().lastProviderStatus).toBe('fallback_local');
    expect(await client503.speak('Next cue')).toBe(false);
    expect(fetch503).toHaveBeenCalledTimes(1);
    client503.dispose();

    // 401 and 429 also latch backoff instead of hammering the endpoint
    const fetch401 = vi.fn(async () => makeErrorResponse(401, { error: 'UNAUTHORIZED' }));
    setGlobal('fetch', fetch401);
    const client401 = new CloudTtsClient({ engineMode: 'cloud_neural' });
    expect(await client401.speak('Start')).toBe(false);
    expect(await client401.speak('Next')).toBe(false);
    expect(fetch401).toHaveBeenCalledTimes(1);
    client401.dispose();

    // Network rejection (offline)
    const client = new CloudTtsClient({ engineMode: 'cloud_neural' });
    setGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    expect(await client.speak('Start')).toBe(false);
    expect(client.getCacheStats().lastProviderStatus).toBe('fallback_local');

    // Non-audio response body
    setGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      arrayBuffer: async () => makeMp3Buffer(),
    })));
    expect(await client.speak('Start')).toBe(false);

    // Autoplay blocked by browser policy
    setGlobal('fetch', vi.fn(async () => makeAudioResponse()));
    MockHtmlAudio.shouldRejectPlay = true;
    expect(await client.speak('Start')).toBe(false);

    client.dispose();
  });
});

describe('SpeechBridge + CloudTtsClient integration', () => {
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const originalURL = Object.getOwnPropertyDescriptor(globalThis, 'URL');
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  let spokenUtterances: MockUtterance[];
  let synth: {
    speak: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    getVoices: ReturnType<typeof vi.fn>;
  };
  let storage: Storage & { store: Map<string, string> };

  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_TTS_ENDPOINT', '');
    MockHtmlAudio.instances = [];
    MockHtmlAudio.shouldRejectPlay = false;
    spokenUtterances = [];
    storage = makeFakeStorage();
    synth = {
      speak: vi.fn((u: MockUtterance) => {
        spokenUtterances.push(u);
      }),
      cancel: vi.fn(),
      getVoices: vi.fn(() => [
        { name: 'Microsoft Aria Online (Natural)', lang: 'en-US', localService: false, default: false },
      ]),
    };

    deleteGlobal('indexedDB');
    deleteGlobal('AudioContext');
    deleteGlobal('webkitAudioContext');

    setGlobal('Audio', MockHtmlAudio);
    setGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:bridge-audio'),
      revokeObjectURL: vi.fn(),
    });
    setGlobal('SpeechSynthesisUtterance', MockUtterance);
    setGlobal('window', {
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      localStorage: storage,
    });
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    deleteGlobal('window');
    deleteGlobal('Audio');
    deleteGlobal('SpeechSynthesisUtterance');
    deleteGlobal('indexedDB');
    if (originalURL) {
      Object.defineProperty(globalThis, 'URL', originalURL);
    } else {
      deleteGlobal('URL');
    }
    if (originalFetch) {
      Object.defineProperty(globalThis, 'fetch', originalFetch);
    } else {
      deleteGlobal('fetch');
    }
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      deleteGlobal('localStorage');
    }
  });

  it('defaults SpeechBridge to local_os with zero network fetch calls', async () => {
    const fetchMock = vi.fn(async () => makeAudioResponse());
    setGlobal('fetch', fetchMock);

    const bridge = new SpeechBridge();
    expect(bridge.getCloudTtsSettings().engineMode).toBe('local_os');

    await bridge.prewarmPhrases(['One', 'Two']);
    await bridge.speakCue({ code: 'zero1', text: 'Lift gently', priority: 'info' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(synth.speak).toHaveBeenCalledTimes(1);
    expect(spokenUtterances[0]?.text).toBe('Lift gently');

    bridge.dispose();
  });

  it('speaks via cloud MP3 in cloud_neural mode, drains queued cues, and applies 250ms echo hangover', async () => {
    const fetchMock = vi.fn(async () => makeAudioResponse());
    setGlobal('fetch', fetchMock);

    const bridge = new SpeechBridge();
    expect(bridge.getCloudTtsSettings().engineMode).toBe('local_os');
    bridge.updateCloudTtsSettings({ engineMode: 'cloud_neural' });

    await bridge.speakCue({ code: 'c1', text: 'Lift arm gently', priority: 'info' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(MockHtmlAudio.instances).toHaveLength(1);
    expect(synth.speak).not.toHaveBeenCalled();
    expect(bridge.getStatus().speaking).toBe(true);
    expect(bridge.getStatus().echoSuppressed).toBe(true);
    expect(bridge.getVoiceProviderStatus()).toEqual({
      engineMode: 'cloud_neural',
      providerStatus: 'cloud_ready',
      memoryEntries: 1,
    });

    // Queue a second cue while cloud MP3 is playing
    await bridge.speakCue({ code: 'c2', text: 'Lower slowly', priority: 'info' });
    expect(MockHtmlAudio.instances).toHaveLength(1);

    // First cloud cue finishes -> automatically drains c2 via cloud
    MockHtmlAudio.instances[0]!.triggerEnded();
    await vi.advanceTimersByTimeAsync(0);
    expect(MockHtmlAudio.instances).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second cloud cue finishes -> 250 ms echo suppression hangover
    MockHtmlAudio.instances[1]!.triggerEnded();
    expect(bridge.getStatus().speaking).toBe(false);
    expect(bridge.getStatus().echoSuppressed).toBe(true);

    vi.advanceTimersByTime(249);
    expect(bridge.getStatus().echoSuppressed).toBe(true);
    vi.advanceTimersByTime(1);
    expect(bridge.getStatus().echoSuppressed).toBe(false);

    bridge.dispose();
  });

  it('seamlessly falls back to local OS speech when /api/tts returns 503 without repeating 503 requests', async () => {
    const fetchMock = vi.fn(async () => makeErrorResponse(503));
    setGlobal('fetch', fetchMock);

    const bridge = new SpeechBridge();
    bridge.updateCloudTtsSettings({ engineMode: 'cloud_neural' });
    await bridge.speakCue({ code: 'c1', text: 'Breathe calmly', priority: 'info' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(synth.speak).toHaveBeenCalledTimes(1);
    expect(spokenUtterances[0]?.text).toBe('Breathe calmly');
    expect(spokenUtterances[0]?.voice?.name).toBe('Microsoft Aria Online (Natural)');
    expect(bridge.getStatus().speaking).toBe(true);
    expect(bridge.getVoiceProviderStatus().providerStatus).toBe('fallback_local');

    spokenUtterances[0]?.onend?.();
    expect(bridge.getStatus().speaking).toBe(false);

    // Subsequent cues and prewarm skip /api/tts during 503 backoff and go straight to local OS speech
    await bridge.prewarmPhrases(['One', 'Two']);
    await bridge.speakCue({ code: 'c2', text: 'Hold steady', priority: 'info' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(synth.speak).toHaveBeenCalledTimes(2);
    expect(spokenUtterances[1]?.text).toBe('Hold steady');

    bridge.dispose();
  });

  it('preempts an in-flight cloud fetch on safety_pause and uses instant local fallback when uncached', async () => {
    let firstFetchReject!: (err: unknown) => void;
    let callCount = 0;

    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        return new Promise<Response>((_resolve, reject) => {
          firstFetchReject = reject;
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      return Promise.resolve(makeAudioResponse(makeMp3Buffer(99)));
    });
    setGlobal('fetch', fetchMock);

    const bridge = new SpeechBridge();
    bridge.updateCloudTtsSettings({ engineMode: 'cloud_neural' });
    const pendingInfo = bridge.speakCue({ code: 'info1', text: 'Keep going', priority: 'info' });

    // Uncached safety_pause preempts the in-flight cloud fetch and plays immediately via local OS TTS
    await bridge.speakCue({
      code: 'safety',
      text: 'Pause right away',
      priority: 'safety_pause',
      interrupt: true,
    });
    await pendingInfo;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(synth.speak).toHaveBeenCalledTimes(1);
    expect(spokenUtterances[0]?.text).toBe('Pause right away');
    expect(bridge.getStatus().speaking).toBe(true);
    expect(typeof firstFetchReject).toBe('function');

    bridge.dispose();
  });

  it('plays a memory-cached safety_pause cue immediately via cloud MP3 without fetching', async () => {
    const fetchMock = vi.fn(async () => makeAudioResponse(makeMp3Buffer(77)));
    setGlobal('fetch', fetchMock);

    const bridge = new SpeechBridge();
    bridge.updateCloudTtsSettings({ engineMode: 'cloud_neural' });
    await bridge.prewarmPhrases(['Pause right away']);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await bridge.speakCue({
      code: 'safety',
      text: 'Pause right away',
      priority: 'safety_pause',
      interrupt: true,
    });

    // Zero additional network requests; played directly from memory cache
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(synth.speak).not.toHaveBeenCalled();
    expect(MockHtmlAudio.instances).toHaveLength(1);
    expect(bridge.getStatus().speaking).toBe(true);

    bridge.dispose();
  });

  it('supports local_os and chimes_only engine modes, updateCloudTtsSettings persistence, and prewarmPhrases', async () => {
    const fetchMock = vi.fn(async () => makeAudioResponse());
    setGlobal('fetch', fetchMock);

    const bridge = new SpeechBridge();
    bridge.updateCloudTtsSettings({ engineMode: 'cloud_neural' });

    // Prewarm populates cache
    await bridge.prewarmPhrases(['One', 'Two', 'One']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bridge.getVoiceProviderStatus().memoryEntries).toBe(2);

    // Switch to local_os -> persists and skips cloud fetch
    const localSettings = bridge.updateCloudTtsSettings({
      engineMode: 'local_os',
      voiceId: 'en-US-Chirp3-HD-Leda',
    });
    expect(localSettings.engineMode).toBe('local_os');
    expect(loadCloudTtsSettings().voiceId).toBe('en-US-Chirp3-HD-Leda');

    await bridge.speakCue({ code: 'os1', text: 'Steady pace', priority: 'info' });
    expect(fetchMock).toHaveBeenCalledTimes(2); // unchanged
    expect(synth.speak).toHaveBeenCalledTimes(1);

    // Switch to chimes_only -> cancels active speech and skips all TTS
    bridge.updateCloudTtsSettings({ engineMode: 'chimes_only' });
    expect(synth.cancel).toHaveBeenCalled();
    expect(bridge.getStatus().speaking).toBe(false);
    expect(bridge.getStatus().ttsAvailable).toBe(false);

    await bridge.speakCue({ code: 'chime1', text: 'Should not speak', priority: 'safety_pause' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(synth.speak).toHaveBeenCalledTimes(1);

    bridge.dispose();
  });
});
