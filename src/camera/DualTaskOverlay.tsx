import { useCallback, useEffect, useRef, useState } from 'react';
import { computeDualTaskCost } from '../clinical/clinicalLogic';

type DualTaskKind = 'stroop' | 'math';

interface StroopItem {
  name: string;
  color: string;
  shape: 'circle' | 'triangle' | 'square' | 'diamond';
}

const STROOP_ITEMS: readonly StroopItem[] = [
  { name: 'TEAL', color: '#2dd4bf', shape: 'circle' },
  { name: 'AMBER', color: '#fbbf24', shape: 'triangle' },
  { name: 'CORAL', color: '#fb7185', shape: 'square' },
  { name: 'SKY', color: '#38bdf8', shape: 'diamond' },
];

interface PromptState {
  kind: DualTaskKind;
  promptText: string;
  inkColor: string;
  options: Array<{ label: string; color?: string; shape?: StroopItem['shape'] }>;
  correctIdx: number;
  issuedAtMs: number;
}

function makeStroopPrompt(): PromptState {
  const targetIdx = Math.floor(Math.random() * STROOP_ITEMS.length);
  const wordIdx = (targetIdx + 1 + Math.floor(Math.random() * 3)) % STROOP_ITEMS.length;
  const target = STROOP_ITEMS[targetIdx]!;
  const word = STROOP_ITEMS[wordIdx]!;
  return {
    kind: 'stroop',
    promptText: word.name,
    inkColor: target.color,
    options: STROOP_ITEMS.map((item) => ({
      label: item.name,
      color: item.color,
      shape: item.shape,
    })),
    correctIdx: targetIdx,
    issuedAtMs: performance.now(),
  };
}

function makeMathPrompt(): PromptState {
  const a = 24 + Math.floor(Math.random() * 65);
  const step = Math.random() < 0.5 ? 7 : 6;
  const isSub = Math.random() < 0.65;
  const answer = isSub ? a - step : a + step;
  const candidates = new Set<number>([answer]);
  while (candidates.size < 4) {
    const delta = (Math.floor(Math.random() * 5) - 2) * (Math.random() < 0.5 ? 1 : 2);
    const val = answer + (delta === 0 ? 3 : delta);
    if (val > 0) candidates.add(val);
  }
  const sorted = Array.from(candidates).sort((x, y) => x - y);
  return {
    kind: 'math',
    promptText: `${a} ${isSub ? '−' : '+'} ${step} = ?`,
    inkColor: '#ffffff',
    options: sorted.map((n) => ({ label: String(n) })),
    correctIdx: sorted.indexOf(answer),
    issuedAtMs: performance.now(),
  };
}

function ShapeGlyph({ shape, color }: { shape: StroopItem['shape']; color: string }) {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
      {shape === 'circle' && <circle cx="8" cy="8" r="6" fill={color} />}
      {shape === 'triangle' && <polygon points="8,2 14,14 2,14" fill={color} />}
      {shape === 'square' && <rect x="2.5" y="2.5" width="11" height="11" rx="2" fill={color} />}
      {shape === 'diamond' && <polygon points="8,1.5 14.5,8 8,14.5 1.5,8" fill={color} />}
    </svg>
  );
}

export interface DualTaskOverlayProps {
  active: boolean;
  currentRepCount: number;
  onClose: () => void;
}

/**
 * Cognitive-Motor Dual-Task Neuro Overlay.
 * Provides WCAG color-blind safe Stroop (color + distinct shape) and Serial Math
 * prompts while estimating Dual-Task Cost %.
 */
export function DualTaskOverlay({ active, currentRepCount, onClose }: DualTaskOverlayProps) {
  const [kind, setKind] = useState<DualTaskKind>('stroop');
  const [prompt, setPrompt] = useState<PromptState>(() => makeStroopPrompt());
  const [correct, setCorrect] = useState(0);
  const [total, setTotal] = useState(0);
  const [avgRtMs, setAvgRtMs] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<'ok' | 'miss' | null>(null);
  const [singleTaskBaselineReps, setSingleTaskBaselineReps] = useState(() =>
    Math.max(4, currentRepCount || 6),
  );
  const advanceTimerRef = useRef<number | null>(null);
  const answeringRef = useRef(false);

  const nextPrompt = useCallback((nextKind: DualTaskKind) => {
    setPrompt(nextKind === 'stroop' ? makeStroopPrompt() : makeMathPrompt());
  }, []);

  useEffect(() => {
    return () => {
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!active) {
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }
      answeringRef.current = false;
      return;
    }
    setCorrect(0);
    setTotal(0);
    setAvgRtMs(null);
    setFeedback(null);
    setSingleTaskBaselineReps(Math.max(4, currentRepCount || 6));
    answeringRef.current = false;
    nextPrompt(kind);
    // Reset only when reopened; avoid resetting mid-task on rep count or kind change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const handleAnswer = useCallback(
    (idx: number) => {
      if (answeringRef.current) return;
      answeringRef.current = true;
      const rt = Math.max(120, Math.round(performance.now() - prompt.issuedAtMs));
      const isRight = idx === prompt.correctIdx;
      setTotal((t) => {
        const nextTotal = t + 1;
        setAvgRtMs((prev) =>
          prev === null ? rt : Math.round((prev * t + rt) / nextTotal),
        );
        return nextTotal;
      });
      if (isRight) setCorrect((c) => c + 1);
      setFeedback(isRight ? 'ok' : 'miss');
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
      }
      advanceTimerRef.current = window.setTimeout(() => {
        advanceTimerRef.current = null;
        answeringRef.current = false;
        setFeedback(null);
        nextPrompt(kind);
      }, 280);
    },
    [kind, nextPrompt, prompt],
  );

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const idx = ['1', '2', '3', '4'].indexOf(e.key);
      if (idx >= 0) {
        e.preventDefault();
        handleAnswer(idx);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, handleAnswer]);

  if (!active) return null;

  const accuracy = total > 0 ? Math.round((correct / total) * 100) : null;
  const dtc = computeDualTaskCost(
    singleTaskBaselineReps,
    total > 0 ? Math.max(1, singleTaskBaselineReps * ((accuracy ?? 100) / 100)) : singleTaskBaselineReps,
    true,
  );

  return (
    <aside
      aria-label="Cognitive Dual-Task challenge"
      className="stage-glass pointer-events-auto absolute top-[4.75rem] left-1/2 z-30 w-[min(92%,460px)] -translate-x-1/2 rounded-2xl p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-lg bg-white/10 p-0.5">
          {(['stroop', 'math'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={kind === mode}
              onClick={() => {
                setKind(mode);
                nextPrompt(mode);
              }}
              className={`rounded-md px-2.5 py-1 text-[11px] font-bold uppercase ${
                kind === mode ? 'bg-teal-400 text-slate-950' : 'text-white/80 hover:text-white'
              }`}
            >
              {mode === 'stroop' ? 'Ink Match' : 'Serial Math'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span className="tabular-nums text-teal-200">
            {accuracy !== null ? `${accuracy}%` : '—'}
          </span>
          {avgRtMs !== null && (
            <span className="tabular-nums opacity-80">{avgRtMs}ms</span>
          )}
          <span className="rounded bg-white/15 px-1.5 py-0.5 text-[10px]">
            DTC {dtc ? `${dtc.costPct.toFixed(0)}%` : '—'}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dual-task challenge"
            className="rounded-md px-1.5 py-0.5 text-white/80 hover:bg-white/15 hover:text-white"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="my-2.5 flex items-center justify-center gap-2 rounded-xl bg-black/35 py-2.5">
        <span
          className="font-mono text-2xl font-extrabold tracking-wide"
          style={{ color: prompt.inkColor }}
        >
          {prompt.promptText}
        </span>
        {feedback === 'ok' && (
          <span className="rounded bg-emerald-500/30 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-200">
            ✓
          </span>
        )}
        {feedback === 'miss' && (
          <span className="rounded bg-rose-500/30 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-200">
            !
          </span>
        )}
      </div>

      <div className="grid grid-cols-4 gap-1.5">
        {prompt.options.map((opt, idx) => (
          <button
            key={`${opt.label}-${idx}`}
            type="button"
            onClick={() => handleAnswer(idx)}
            className="btn-tactile flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-2 text-[11px] font-bold text-white hover:bg-white/20"
          >
            {opt.shape && opt.color && <ShapeGlyph shape={opt.shape} color={opt.color} />}
            <span>{opt.label}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}
