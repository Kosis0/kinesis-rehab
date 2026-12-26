import type { CuePriority, SpeechCueRequest } from './types';

export const CUE_PRIORITY_RANK: Readonly<Record<CuePriority, number>> = {
  info: 0,
  form_correction: 1,
  fatigue_warning: 2,
  safety_pause: 3,
};

export const DEFAULT_CUE_COOLDOWNS_MS: Readonly<Record<CuePriority, number>> = {
  info: 2000,
  form_correction: 3500,
  fatigue_warning: 4000,
  safety_pause: 0,
};

export const DEFAULT_MAX_PENDING_CUES = 2;
export const DEFAULT_ECHO_HANGOVER_MS = 250;

export interface CueQueueOptions {
  cooldownsMs?: Partial<Record<CuePriority, number>>;
  maxPending?: number;
  hangoverMs?: number;
}

export type CueDropReason = 'empty' | 'cooldown' | 'queue_full';

export type CueEnqueueResult =
  | { action: 'speak'; cue: SpeechCueRequest }
  | { action: 'preempt'; cue: SpeechCueRequest }
  | { action: 'queued'; cue: SpeechCueRequest }
  | { action: 'dropped'; reason: CueDropReason };

interface PendingEntry {
  cue: SpeechCueRequest;
  seq: number;
}

function cloneCue(cue: SpeechCueRequest): SpeechCueRequest {
  return cue.interrupt === undefined
    ? { code: cue.code, text: cue.text, priority: cue.priority }
    : { code: cue.code, text: cue.text, priority: cue.priority, interrupt: cue.interrupt };
}

/**
 * Priority TTS cue queue mirroring `kinesis-speech::queue::CueSpeechQueue` for
 * browser fallback playback and acoustic echo-suppression hangover tracking.
 */
export class CueSpeechQueue {
  private readonly cooldownsMs: Record<CuePriority, number>;
  private readonly maxPending: number;
  private readonly hangoverMs: number;
  private active: SpeechCueRequest | null = null;
  private pending: PendingEntry[] = [];
  private readonly lastAcceptedByCode = new Map<string, number>();
  private echoSuppressUntilMs = 0;
  private nextSeq = 0;

  constructor(options?: CueQueueOptions) {
    this.cooldownsMs = {
      ...DEFAULT_CUE_COOLDOWNS_MS,
      ...options?.cooldownsMs,
    };
    const maxPending = options?.maxPending ?? DEFAULT_MAX_PENDING_CUES;
    this.maxPending = Number.isFinite(maxPending) ? Math.max(0, Math.floor(maxPending)) : DEFAULT_MAX_PENDING_CUES;
    const hangoverMs = options?.hangoverMs ?? DEFAULT_ECHO_HANGOVER_MS;
    this.hangoverMs = Number.isFinite(hangoverMs) ? Math.max(0, hangoverMs) : DEFAULT_ECHO_HANGOVER_MS;
  }

  enqueue(cue: SpeechCueRequest, nowMs: number = Date.now()): CueEnqueueResult {
    if (cue.text.trim().length === 0) {
      return { action: 'dropped', reason: 'empty' };
    }

    const cooldown = Math.max(0, this.cooldownsMs[cue.priority]);
    if (cooldown > 0) {
      const lastMs = this.lastAcceptedByCode.get(cue.code);
      if (lastMs !== undefined && nowMs >= lastMs && nowMs - lastMs < cooldown) {
        return { action: 'dropped', reason: 'cooldown' };
      }
    }

    const normalized = cloneCue(cue);

    if (this.active === null) {
      this.active = normalized;
      this.lastAcceptedByCode.set(normalized.code, nowMs);
      return { action: 'speak', cue: cloneCue(normalized) };
    }

    const newRank = CUE_PRIORITY_RANK[normalized.priority];
    const activeRank = CUE_PRIORITY_RANK[this.active.priority];
    if (newRank > activeRank || (normalized.interrupt === true && newRank >= activeRank)) {
      if (normalized.priority === 'safety_pause') {
        this.pending = [];
      }
      this.active = normalized;
      this.lastAcceptedByCode.set(normalized.code, nowMs);
      return { action: 'preempt', cue: cloneCue(normalized) };
    }

    if (this.maxPending === 0) {
      return { action: 'dropped', reason: 'queue_full' };
    }

    if (this.pending.length >= this.maxPending) {
      const victimIndex = this.findEvictionIndex();
      const victim = victimIndex >= 0 ? this.pending[victimIndex] : undefined;
      if (!victim || newRank < CUE_PRIORITY_RANK[victim.cue.priority]) {
        return { action: 'dropped', reason: 'queue_full' };
      }
      this.pending.splice(victimIndex, 1);
    }

    this.pending.push({ cue: normalized, seq: this.nextSeq++ });
    this.lastAcceptedByCode.set(normalized.code, nowMs);
    return { action: 'queued', cue: cloneCue(normalized) };
  }

  onSpeechEnded(nowMs: number = Date.now()): SpeechCueRequest | null {
    this.echoSuppressUntilMs = nowMs + this.hangoverMs;
    this.active = null;

    if (this.pending.length === 0) {
      return null;
    }

    const nextIndex = this.findNextIndex();
    const [next] = this.pending.splice(nextIndex, 1);
    if (!next) {
      return null;
    }

    this.active = next.cue;
    return cloneCue(next.cue);
  }

  isEchoSuppressed(nowMs: number = Date.now()): boolean {
    return this.active !== null || nowMs < this.echoSuppressUntilMs;
  }

  getEchoSuppressUntilMs(): number {
    return this.echoSuppressUntilMs;
  }

  clear(): void {
    this.active = null;
    this.pending = [];
    this.echoSuppressUntilMs = 0;
  }

  getActive(): SpeechCueRequest | null {
    return this.active ? cloneCue(this.active) : null;
  }

  getPendingCount(): number {
    return this.pending.length;
  }

  private findEvictionIndex(): number {
    let victimIndex = -1;
    let victimRank = Infinity;
    let victimSeq = Infinity;

    for (let i = 0; i < this.pending.length; i++) {
      const entry = this.pending[i];
      if (!entry) continue;
      const rank = CUE_PRIORITY_RANK[entry.cue.priority];
      if (rank < victimRank || (rank === victimRank && entry.seq < victimSeq)) {
        victimRank = rank;
        victimSeq = entry.seq;
        victimIndex = i;
      }
    }
    return victimIndex;
  }

  private findNextIndex(): number {
    let bestIndex = 0;
    let bestRank = -Infinity;
    let bestSeq = Infinity;

    for (let i = 0; i < this.pending.length; i++) {
      const entry = this.pending[i];
      if (!entry) continue;
      const rank = CUE_PRIORITY_RANK[entry.cue.priority];
      if (rank > bestRank || (rank === bestRank && entry.seq < bestSeq)) {
        bestRank = rank;
        bestSeq = entry.seq;
        bestIndex = i;
      }
    }
    return bestIndex;
  }
}
