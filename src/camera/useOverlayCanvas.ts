import { useEffect, type MutableRefObject } from 'react';
import type { LoadedProtocol } from '../demo/protocols';
import type { ActiveSide, VisionFrameOutput } from '../vision/types';
import type { GuidedWorkoutState } from './guidedWorkoutState';
import type { LandmarkSmoother } from './landmarkSmoother';
import {
  renderCameraOverlay,
  type FramingStageOverlay,
  type LowerBodyMetricsLike,
  type OverlayRendererState,
  type PostureMetricsLike,
} from './overlayRenderer';
import type { ReactivePacerState, ReactiveVelocityPacer } from './smartTracking';
import type { OverlayStyle, StudioModeId, StudioTheme } from './studioModes';
import { evaluateVelocityPacer, type VelocityPacerState } from './velocityPacer';

type VisionFrameOutputExtended = VisionFrameOutput & {
  postureMetrics?: PostureMetricsLike | null;
  lowerBodyMetrics?: LowerBodyMetricsLike | null;
};

export interface UseOverlayCanvasParams {
  stageRef: MutableRefObject<HTMLDivElement | null>;
  videoRef: MutableRefObject<HTMLVideoElement | null>;
  canvasRef: MutableRefObject<HTMLCanvasElement | null>;
  stageSizeRef: MutableRefObject<{ width: number; height: number; dpr: number }>;
  stageVisibleRef: MutableRefObject<boolean>;
  rendererStateRef: MutableRefObject<OverlayRendererState>;
  smootherRef: MutableRefObject<LandmarkSmoother>;
  requestOverlayPaintRef: MutableRefObject<() => void>;
  overlayDirtyRef: MutableRefObject<boolean>;
  latestOutputRef: MutableRefObject<VisionFrameOutput | null>;
  stageModeRef: MutableRefObject<'standby' | 'camera' | 'virtual'>;
  studioModeRef: MutableRefObject<StudioModeId>;
  workoutRef: MutableRefObject<GuidedWorkoutState>;
  protocolRef: MutableRefObject<LoadedProtocol>;
  themeRef: MutableRefObject<StudioTheme>;
  overlayStyleRef: MutableRefObject<OverlayStyle>;
  activeSideRef: MutableRefObject<ActiveSide>;
  targetRomRef: MutableRefObject<number>;
  mirroredRef: MutableRefObject<boolean>;
  showOverlayRef: MutableRefObject<boolean>;
  pausedRef: MutableRefObject<boolean>;
  safetyPausedRef: MutableRefObject<boolean>;
  reducedMotionRef: MutableRefObject<boolean>;
  pacerEnabledRef: MutableRefObject<boolean>;
  reactivePacerRef: MutableRefObject<boolean>;
  reactivePacerEngineRef: MutableRefObject<ReactiveVelocityPacer>;
  reactivePacerScratchRef: MutableRefObject<ReactivePacerState>;
  pacerScratchRef: MutableRefObject<VelocityPacerState>;
  pacerStartMsRef: MutableRefObject<number>;
  hemineglectRef: MutableRefObject<'off' | 'left' | 'right'>;
  framingInfoRef: MutableRefObject<{ ready: boolean; guidanceText: string }>;
  compensationPillMapRef: MutableRefObject<Record<string, string>>;
  calmMotion: boolean;
  repaintDeps: readonly unknown[];
}

/**
 * Manages the Canvas2D overlay rAF loop, ResizeObserver, IntersectionObserver,
 * visibilitychange pausing, adaptive 30/60 Hz pacing, and velocity pacer evaluation.
 */
export function useOverlayCanvas(params: UseOverlayCanvasParams): void {
  const {
    stageRef,
    videoRef,
    canvasRef,
    stageSizeRef,
    stageVisibleRef,
    rendererStateRef,
    smootherRef,
    requestOverlayPaintRef,
    overlayDirtyRef,
    latestOutputRef,
    stageModeRef,
    studioModeRef,
    workoutRef,
    protocolRef,
    themeRef,
    overlayStyleRef,
    activeSideRef,
    targetRomRef,
    mirroredRef,
    showOverlayRef,
    pausedRef,
    safetyPausedRef,
    reducedMotionRef,
    pacerEnabledRef,
    reactivePacerRef,
    reactivePacerEngineRef,
    reactivePacerScratchRef,
    pacerScratchRef,
    pacerStartMsRef,
    hemineglectRef,
    framingInfoRef,
    compensationPillMapRef,
    calmMotion,
    repaintDeps,
  } = params;

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    if (!ctx) return;

    const getIsMobileCanvas = () =>
      typeof window !== 'undefined' &&
      (window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 1024);

    let isMobileCanvas = getIsMobileCanvas();
    let rafId = 0;
    let pausedPainted = false;
    let lastOverlayPaintMs = 0;

    const paintOnce = (nowMs: number) => {
      lastOverlayPaintMs = nowMs;
      overlayDirtyRef.current = false;
      const { width, height, dpr } = stageSizeRef.current;
      const vid = videoRef.current;
      const srcW = vid && vid.videoWidth > 0 ? vid.videoWidth : 1280;
      const srcH = vid && vid.videoHeight > 0 ? vid.videoHeight : 720;

      const smoothedOverlay =
        stageModeRef.current !== 'standby' && latestOutputRef.current
          ? smootherRef.current.sampleInto(nowMs, reducedMotionRef.current || pausedRef.current)
          : null;

      const isPoseActive = studioModeRef.current !== 'fine_motor';
      const curWorkout = workoutRef.current;
      let pacerTargetDeg: number | null = null;
      if (
        pacerEnabledRef.current &&
        isPoseActive &&
        curWorkout.stage === 'active' &&
        stageModeRef.current !== 'standby' &&
        protocolRef.current.meta.fsm.target_deg > 0 &&
        !(reducedMotionRef.current || calmMotion)
      ) {
        const liveTel = latestOutputRef.current?.poseResult?.telemetry;
        if (reactivePacerRef.current) {
          const reactiveOut = reactivePacerEngineRef.current.update(
            nowMs,
            protocolRef.current.meta.fsm,
            targetRomRef.current,
            liveTel?.primary_angle_deg ?? null,
            liveTel?.fsm_state ?? 'idle',
            reactivePacerScratchRef.current,
          );
          pacerTargetDeg = reactiveOut.targetAngleDeg;
        } else {
          if (pacerStartMsRef.current === 0) pacerStartMsRef.current = nowMs;
          const pacerElapsedS = Math.max(0, (nowMs - pacerStartMsRef.current) / 1000);
          const pacerOut = evaluateVelocityPacer(
            pacerElapsedS,
            protocolRef.current.meta.fsm,
            targetRomRef.current,
            liveTel?.primary_angle_deg ?? null,
            liveTel?.fsm_state ?? 'idle',
            pacerScratchRef.current,
          );
          pacerTargetDeg = pacerOut.targetAngleDeg;
        }
      }

      const framingStage: FramingStageOverlay | null =
        curWorkout.stage === 'framing' && stageModeRef.current === 'camera'
          ? {
              active: true,
              ready: framingInfoRef.current.ready,
              countdownSec: curWorkout.framingCountdownSec,
              guidanceText: framingInfoRef.current.guidanceText,
              requiredPlane: protocolRef.current.meta.required_plane,
            }
          : null;

      const outExt = latestOutputRef.current as VisionFrameOutputExtended | null;

      renderCameraOverlay({
        ctx,
        width,
        height,
        dpr,
        nowMs,
        mode: stageModeRef.current,
        theme: themeRef.current,
        overlayStyle: overlayStyleRef.current,
        sourceWidth: srcW,
        sourceHeight: srcH,
        mirrored: mirroredRef.current,
        showOverlay: showOverlayRef.current,
        paused: pausedRef.current,
        safetyPaused: safetyPausedRef.current,
        reducedMotion: reducedMotionRef.current || calmMotion,
        protocol: protocolRef.current,
        modality: studioModeRef.current,
        activeSide: activeSideRef.current,
        targetRomDeg: targetRomRef.current,
        output: latestOutputRef.current,
        smoothedOverlay,
        postureMetrics: outExt?.postureMetrics ?? null,
        lowerBodyMetrics: outExt?.lowerBodyMetrics ?? null,
        pacerTargetDeg,
        hemineglect: hemineglectRef.current,
        framingStage,
        compensationPillText: compensationPillMapRef.current,
        state: rendererStateRef.current,
      });
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const tick = (nowMs: number) => {
      rafId = 0;
      if (document.hidden || !stageVisibleRef.current) return;

      const mode = stageModeRef.current;
      if (mode === 'standby') {
        paintOnce(nowMs);
        return;
      }

      if (pausedRef.current) {
        if (!pausedPainted) {
          paintOnce(nowMs);
          pausedPainted = true;
        }
        return;
      }

      pausedPainted = false;

      const out = latestOutputRef.current;
      const emaMs = out?.metrics.thermal.emaLatencyMs ?? 0;
      const processed = out?.metrics.processedFrames ?? 0;
      // Allow smooth 60 Hz interpolated rendering on mobile (dpr=1) while landmarks are actively moving.
      const allow60Hz =
        mode === 'virtual' ||
        (isMobileCanvas && !smootherRef.current.isSettled(nowMs)) ||
        (!isMobileCanvas && processed >= 10 && emaMs > 0 && emaMs <= 16);

      if (
        allow60Hz ||
        (overlayDirtyRef.current && nowMs - lastOverlayPaintMs >= (isMobileCanvas ? 16 : 16)) ||
        nowMs - lastOverlayPaintMs >= 32
      ) {
        paintOnce(nowMs);
      }

      rafId = requestAnimationFrame(tick);
    };

    const schedulePaint = () => {
      pausedPainted = false;
      overlayDirtyRef.current = true;
      if (document.hidden || !stageVisibleRef.current) {
        stopLoop();
        return;
      }
      if (stageModeRef.current === 'standby') {
        stopLoop();
        paintOnce(performance.now());
        return;
      }
      if (rafId === 0) {
        rafId = requestAnimationFrame(tick);
      }
    };

    requestOverlayPaintRef.current = schedulePaint;

    const syncSize = () => {
      const rect = stage.getBoundingClientRect();
      isMobileCanvas = getIsMobileCanvas();
      // Cap DPR to 1.0 on high-density mobile screens (saves 2.25×-9× Canvas2D fill rate)
      const dpr = isMobileCanvas ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      stageSizeRef.current = { width: w, height: h, dpr };
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      schedulePaint();
    };

    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(stage);

    const onDocVisibility = () => {
      if (document.hidden) stopLoop();
      else schedulePaint();
    };
    document.addEventListener('visibilitychange', onDocVisibility);

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          stageVisibleRef.current = entry.isIntersecting;
          if (entry.isIntersecting) schedulePaint();
          else stopLoop();
        },
        { threshold: 0.01 },
      );
      io.observe(stage);
    }

    return () => {
      stopLoop();
      requestOverlayPaintRef.current = () => {};
      ro.disconnect();
      io?.disconnect();
      document.removeEventListener('visibilitychange', onDocVisibility);
    };
    // Refs are stable identity objects; re-bind only when calmMotion toggles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calmMotion]);

  useEffect(() => {
    requestOverlayPaintRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, repaintDeps);
}
