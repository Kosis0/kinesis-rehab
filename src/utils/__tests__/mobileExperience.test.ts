import { afterEach, describe, expect, it, vi } from 'vitest';
import { triggerHaptic } from '../haptics';
import { WorkoutWakeLock } from '../wakeLock';

describe('mobile utilities', () => {
  const originalNavigator = globalThis.navigator;
  const originalDocument = globalThis.document;

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'document', {
      value: originalDocument,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it('invokes navigator.vibrate for supported devices and respects disabled/calmMotion', () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(globalThis, 'navigator', {
      value: { vibrate },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'document', {
      value: { documentElement: { dataset: { calmMotion: 'false' } } },
      configurable: true,
    });

    expect(triggerHaptic('rep')).toBe(true);
    expect(vibrate).toHaveBeenCalledWith([18, 38, 28]);

    expect(triggerHaptic('tap', { disabled: true })).toBe(false);
    expect(vibrate).toHaveBeenCalledTimes(1);

    Object.defineProperty(globalThis, 'document', {
      value: { documentElement: { dataset: { calmMotion: 'true' } } },
      configurable: true,
    });
    expect(triggerHaptic('safety')).toBe(false);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('returns false gracefully when vibrate is unsupported', () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
    });
    expect(triggerHaptic('tap')).toBe(false);
  });

  it('acquires, re-acquires on visibilitychange, and releases Screen Wake Lock', async () => {
    const listeners = new Map<string, () => void>();
    const release = vi.fn(async () => {});
    const sentinel = {
      released: false,
      release: async () => {
        sentinel.released = true;
        await release();
      },
      addEventListener: vi.fn(),
    };
    const request = vi.fn(async () => ({ ...sentinel, released: false }));

    Object.defineProperty(globalThis, 'navigator', {
      value: { wakeLock: { request } },
      configurable: true,
    });
    const docMock = {
      visibilityState: 'visible',
      addEventListener: vi.fn((ev: string, fn: () => void) => listeners.set(ev, fn)),
      removeEventListener: vi.fn((ev: string) => listeners.delete(ev)),
    };
    Object.defineProperty(globalThis, 'document', {
      value: docMock,
      configurable: true,
    });

    const lock = new WorkoutWakeLock();
    expect(await lock.acquire()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(listeners.has('visibilitychange')).toBe(true);

    await lock.release();
    expect(release).toHaveBeenCalledTimes(1);
    expect(listeners.has('visibilitychange')).toBe(false);
  });

  it('handles missing Screen Wake Lock gracefully', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
    });
    const lock = new WorkoutWakeLock();
    expect(await lock.acquire()).toBe(false);
    await expect(lock.release()).resolves.toBeUndefined();
  });
});
