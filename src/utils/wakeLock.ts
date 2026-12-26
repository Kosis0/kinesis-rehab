import { useEffect, useRef } from 'react';

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * Manages the Screen Wake Lock API during active workouts so phones and laptops
 * stay lit while the user stands back from the screen.
 */
export class WorkoutWakeLock {
  private sentinel: WakeLockSentinelLike | null = null;
  private wanted = false;
  private listening = false;
  private requestGen = 0;

  private readonly onVisibilityChange = () => {
    if (!this.wanted || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible' && (!this.sentinel || this.sentinel.released)) {
      void this.requestSentinel();
    }
  };

  private async requestSentinel(): Promise<boolean> {
    if (typeof navigator === 'undefined') return false;
    const api = (navigator as NavigatorWithWakeLock).wakeLock;
    if (!api || typeof api.request !== 'function') return false;
    const gen = ++this.requestGen;
    try {
      const next = await api.request('screen');
      if (!this.wanted || gen !== this.requestGen) {
        await next.release().catch(() => {});
        return false;
      }
      this.sentinel = next;
      next.addEventListener?.('release', () => {
        if (this.sentinel === next) this.sentinel = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  async acquire(): Promise<boolean> {
    this.wanted = true;
    if (!this.listening && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.listening = true;
    }
    if (this.sentinel && !this.sentinel.released) return true;
    return this.requestSentinel();
  }

  async release(): Promise<void> {
    this.wanted = false;
    this.requestGen += 1;
    if (this.listening && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      this.listening = false;
    }
    const current = this.sentinel;
    this.sentinel = null;
    if (current) {
      try {
        await current.release();
      } catch {
        // Ignore browser rejection if already released.
      }
    }
  }
}

/**
 * Keeps the screen awake whenever `active` is true, releasing on pause/stop/unmount.
 */
export function useWorkoutWakeLock(active: boolean): void {
  const lockRef = useRef<WorkoutWakeLock | null>(null);

  useEffect(() => {
    if (!lockRef.current) {
      lockRef.current = new WorkoutWakeLock();
    }
    const lock = lockRef.current;
    if (active) {
      void lock.acquire();
    } else {
      void lock.release();
    }
    return () => {
      void lock.release();
    };
  }, [active]);
}
