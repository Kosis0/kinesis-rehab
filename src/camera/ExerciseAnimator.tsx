import { useEffect, useRef, useState } from 'react';
import type { PreviewMotionKind } from '../demo/exerciseGuides';
import {
  minJerk,
  renderExerciseScene,
  sampleAnimationCycle,
  type AnimationTheme,
  type PreviewPhase,
} from './exerciseAnimationScenes';

function readDocumentTheme(): AnimationTheme {
  if (typeof document === 'undefined') return 'light';
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark' || attr === 'photophobia' || attr === 'high_contrast') return attr;
  return 'light';
}

function useDocumentAnimationTheme(): AnimationTheme {
  const [theme, setTheme] = useState<AnimationTheme>(() => readDocumentTheme());

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const sync = () => setTheme(readDocumentTheme());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => obs.disconnect();
  }, []);

  return theme;
}

export interface ExerciseAnimatorProps {
  motionKind: PreviewMotionKind;
  title: string;
  concentricS: number;
  holdMs: number;
  eccentricS: number;
  paused?: boolean;
  calmMotion?: boolean;
  forcedPhase?: PreviewPhase;
  forcedProgress?: number;
  onPhaseChange?: (phase: PreviewPhase) => void;
  /** Optional DOM progress bar ref updated directly inside rAF (zero React re-renders). */
  progressBarRef?: React.RefObject<HTMLDivElement | null>;
  className?: string;
}

/**
 * 60fps HiDPI Canvas2D studio exercise animation engine inspired by 30 Day Workout.
 * Keeps animation math completely outside React state so mobile/PC stays silky smooth,
 * pauses automatically when off-screen, and adapts live to all 4 WCAG 2.2 AAA themes.
 */
export function ExerciseAnimator({
  motionKind,
  title,
  concentricS,
  holdMs,
  eccentricS,
  paused = false,
  calmMotion = false,
  forcedPhase,
  forcedProgress,
  onPhaseChange,
  progressBarRef,
  className = '',
}: ExerciseAnimatorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 360,
    height: 260,
    dpr: 1,
  });
  const visibleRef = useRef(true);
  const lastPhaseRef = useRef<PreviewPhase | null>(null);
  const elapsedRef = useRef(0);
  const theme = useDocumentAnimationTheme();
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setPrefersReducedMotion(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const effectiveCalm = calmMotion || prefersReducedMotion;
  const holdS = Math.max(0.3, holdMs / 1000);
  const isControlled = forcedPhase !== undefined && forcedProgress !== undefined;

  const paintFrame = useRef<
    (frac: number, phase: PreviewPhase, cycleIndex: number, barProgress: number) => void
  >(() => {});

  paintFrame.current = (frac, phase, cycleIndex, barProgress) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height, dpr } = sizeRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderExerciseScene(ctx, {
      kind: motionKind,
      frac,
      phase,
      cycleIndex,
      theme,
      width,
      height,
      showGuides: true,
    });

    if (progressBarRef?.current) {
      const clamped = Math.max(0.04, Math.min(1, barProgress));
      progressBarRef.current.style.transform = `scaleX(${clamped.toFixed(3)})`;
    }

    if (onPhaseChange && lastPhaseRef.current !== phase) {
      lastPhaseRef.current = phase;
      onPhaseChange(phase);
    }
  };

  const syncStaticOrCurrentRef = useRef<() => void>(() => {});
  syncStaticOrCurrentRef.current = () => {
    if (isControlled) {
      const fp = Math.max(0, Math.min(1, forcedProgress ?? 0));
      const frac =
        forcedPhase === 'ascending'
          ? minJerk(fp)
          : forcedPhase === 'holding'
            ? 1
            : forcedPhase === 'descending'
              ? 1 - minJerk(fp)
              : 0;
      paintFrame.current(frac, forcedPhase!, 0, fp);
    } else if (paused || effectiveCalm) {
      paintFrame.current(0.76, 'holding', 0, 0.76);
    } else {
      const sample = sampleAnimationCycle(elapsedRef.current, concentricS, holdS, eccentricS);
      paintFrame.current(sample.frac, sample.phase, sample.cycleIndex, sample.phaseProgress);
    }
  };

  // Observe container size for crisp HiDPI rendering (stable observer — no churn per prop change)
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const syncSize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width || 360));
      const h = Math.max(90, Math.round(rect.height || 260));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { width: w, height: h, dpr };
      const targetW = Math.round(w * dpr);
      const targetH = Math.round(h * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      syncStaticOrCurrentRef.current();
    };

    syncSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncSize) : null;
    ro?.observe(container);
    return () => ro?.disconnect();
  }, []);

  // Pause animation automatically when scrolled offscreen
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        visibleRef.current = entries.some((entry) => entry.isIntersecting);
      },
      { threshold: 0.05 },
    );
    io.observe(container);
    return () => io.disconnect();
  }, []);

  // Controlled frame rendering (No-Camera Paced Timer)
  useEffect(() => {
    if (!isControlled) return;
    const fp = Math.max(0, Math.min(1, forcedProgress ?? 0));
    const frac =
      forcedPhase === 'ascending'
        ? minJerk(fp)
        : forcedPhase === 'holding'
          ? 1
          : forcedPhase === 'descending'
            ? 1 - minJerk(fp)
            : 0;
    paintFrame.current(frac, forcedPhase!, 0, fp);
  }, [forcedPhase, forcedProgress, isControlled, motionKind, theme]);

  // Self-running rAF animation loop (pauses when offscreen, tab hidden, paused, or calmMotion)
  useEffect(() => {
    if (isControlled) return;
    if (paused || effectiveCalm) {
      paintFrame.current(0.76, 'holding', 0, 0.76);
      return;
    }

    let rafId = 0;
    let lastMs = performance.now();

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const tick = (nowMs: number) => {
      rafId = 0;
      if (document.hidden || !visibleRef.current) return;
      const dtS = Math.min(0.1, Math.max(0, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      elapsedRef.current += dtS;
      const sample = sampleAnimationCycle(elapsedRef.current, concentricS, holdS, eccentricS);
      paintFrame.current(sample.frac, sample.phase, sample.cycleIndex, sample.phaseProgress);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId === 0 && !document.hidden && visibleRef.current) {
        lastMs = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    document.addEventListener('visibilitychange', onVisibility);
    startLoop();
    return () => {
      stopLoop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [effectiveCalm, concentricS, eccentricS, holdS, isControlled, motionKind, paused, theme]);

  return (
    <div ref={containerRef} className={`relative h-full w-full ${className}`}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Animated exercise demonstration of ${title}`}
        className="block h-full w-full"
      />
    </div>
  );
}

export interface ExerciseAnimatorThumbnailProps {
  motionKind: PreviewMotionKind;
  className?: string;
}

/**
 * Crisp single-frame static peak-pose thumbnail for `ExercisePickerSheet` cards.
 * Zero rAF loops, zero external images, instant theme sync.
 */
export function ExerciseAnimatorThumbnail({
  motionKind,
  className = '',
}: ExerciseAnimatorThumbnailProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const theme = useDocumentAnimationTheme();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = 132;
    const h = 96;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderExerciseScene(ctx, {
      kind: motionKind,
      frac: 0.72,
      phase: 'ascending',
      cycleIndex: 0,
      theme,
      width: w,
      height: h,
      showGuides: true,
    });
  }, [motionKind, theme]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`block h-full w-full ${className}`}
    />
  );
}
