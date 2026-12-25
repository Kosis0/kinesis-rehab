import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BONE_CONNECTIONS,
  buildPoseFrame,
  createRng,
  isSagittalProtocol,
  samplePersona,
  unrotateForStage,
  type DemoPersona,
} from './poseSynth';
import { findProtocol, LAB_PROTOCOL_IDS } from './protocols';
import type {
  CalibrationReadiness,
  Landmark3D,
  ProcessPoseResult,
  RepSummary,
} from './types';
import type { KinesisWasmModule } from './wasm';

interface MovementLabProps {
  wasm: KinesisWasmModule;
  selectedProtocolId: string;
  onSelectProtocolId: (id: string) => void;
}

interface WaveformSample {
  ts: number;
  primary: number;
  secondary: number | null;
}

const PERSONAS: ReadonlyArray<{ id: DemoPersona; label: string; hint: string }> = [
  { id: 'healthy', label: 'Healthy Baseline', hint: 'Smooth minimum-jerk arc' },
  { id: 'frozen_shoulder', label: 'Frozen Shoulder', hint: 'Reduced ROM + shoulder hike' },
  { id: 'post_stroke', label: 'Post-Stroke', hint: 'Asymmetric + tremor + torso lean' },
  { id: 'rushed', label: 'Rushed / Collapse', hint: 'Fast eccentric drop' },
];

const SIDES: ReadonlyArray<{ id: 'left' | 'right' | 'bilateral'; label: string }> = [
  { id: 'left', label: 'Left' },
  { id: 'right', label: 'Right' },
  { id: 'bilateral', label: 'Bilateral' },
];

const MAX_WAVEFORM_POINTS = 240;

function mapStagePoint(p: { x: number; y: number }): { cx: number; cy: number } {
  // World coords span roughly x in [-0.95, 0.95], y in [-1.1, 0.95]
  return { cx: 210 + p.x * 165, cy: 192 + p.y * 145 };
}

function fsmBadgeClasses(state: string): string {
  switch (state) {
    case 'ascending':
      return 'bg-sky-500/20 text-sky-300 border-sky-400/40';
    case 'holding':
      return 'bg-teal-500/20 text-teal-200 border-teal-400/50';
    case 'descending':
      return 'bg-violet-500/20 text-violet-200 border-violet-400/40';
    default:
      return 'bg-stone-800/80 text-stone-300 border-stone-700';
  }
}

export function MovementLab({
  wasm,
  selectedProtocolId,
  onSelectProtocolId,
}: MovementLabProps) {
  const protocol = useMemo(() => findProtocol(selectedProtocolId), [selectedProtocolId]);
  const sagittal = isSagittalProtocol(protocol.id);

  const [activeSide, setActiveSide] = useState<'left' | 'right' | 'bilateral'>('left');
  const [targetOverride, setTargetOverride] = useState<number>(protocol.meta.fsm.target_deg);
  const [mode, setMode] = useState<'auto' | 'manual'>('auto');
  const [persona, setPersona] = useState<DemoPersona>('healthy');
  const [playing, setPlaying] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  // Manual Puppet sliders
  const [manualLeftDeg, setManualLeftDeg] = useState(20);
  const [manualRightDeg, setManualRightDeg] = useState(20);
  const [manualLeanDeg, setManualLeanDeg] = useState(0);
  const [manualHikeM, setManualHikeM] = useState(0);
  const [manualKneeFlexDeg, setManualKneeFlexDeg] = useState(
    protocol.id === 'ortho_seated_knee_extension' ? 82 : 10,
  );

  // Stress test controls
  const [noiseMm, setNoiseMm] = useState(3);
  const [occludeLeftElbow, setOccludeLeftElbow] = useState(false);
  const [showRawGhost, setShowRawGhost] = useState(true);
  const [meanLuma, setMeanLuma] = useState(128);
  const [yawOffsetDeg, setYawOffsetDeg] = useState(0);

  // Live render snapshot (throttled ~15–20 Hz UI state commit while engine runs 30 Hz)
  const [rawLandmarks, setRawLandmarks] = useState<Landmark3D[] | null>(null);
  const [solvedLandmarks, setSolvedLandmarks] = useState<Landmark3D[] | null>(null);
  const [result, setResult] = useState<ProcessPoseResult | null>(null);
  const [readiness, setReadiness] = useState<CalibrationReadiness | null>(null);
  const [reps, setReps] = useState<RepSummary[]>([]);
  const [waveform, setWaveform] = useState<WaveformSample[]>([]);
  const [resetNonce, setResetNonce] = useState(0);

  const sessionRef = useRef<InstanceType<typeof wasm.KinesisSessionWasm> | null>(null);
  const simTimeMsRef = useRef(0);
  const elapsedSRef = useRef(0);
  const rngRef = useRef(createRng(2026));
  const waveBufRef = useRef<WaveformSample[]>([]);
  const controlsRef = useRef({
    protocolId: protocol.id,
    mode,
    persona,
    playing,
    manualLeftDeg,
    manualRightDeg,
    manualLeanDeg,
    manualHikeM,
    manualKneeFlexDeg,
    noiseMm,
    occludeLeftElbow,
    meanLuma,
    yawOffsetDeg,
  });

  controlsRef.current = {
    protocolId: protocol.id,
    mode,
    persona,
    playing,
    manualLeftDeg,
    manualRightDeg,
    manualLeanDeg,
    manualHikeM,
    manualKneeFlexDeg,
    noiseMm,
    occludeLeftElbow,
    meanLuma,
    yawOffsetDeg,
  };

  // Sync target override and neutral knee angle when switching protocol
  useEffect(() => {
    setTargetOverride(protocol.meta.fsm.target_deg);
    setManualKneeFlexDeg(protocol.id === 'ortho_seated_knee_extension' ? 82 : 10);
  }, [protocol]);

  // Create & calibrate WASM session on protocol change or reset
  useEffect(() => {
    const sess = new wasm.KinesisSessionWasm(protocol.raw);
    sess.set_active_side(activeSide);
    sess.set_target_rom_override(protocol.meta.fsm.target_deg);

    // Calibrate IK solver on 5 clean neutral frames
    const neutralFrames = Array.from({ length: 5 }, (_, i) =>
      buildPoseFrame({
        tsMs: i * 33.3,
        protocolId: protocol.id,
        leftDeg: 10,
        rightDeg: 10,
        leanDeg: 0,
        hikeM: 0,
        kneeFlexDeg: protocol.id === 'ortho_seated_knee_extension' ? 90 : 10,
        noiseM: 0,
        occludeLeftElbow: false,
        yawOffsetDeg: 0,
      }).world_landmarks,
    );
    try {
      sess.calibrate_ik(neutralFrames);
    } catch {
      // Safe fallback to anthropometric defaults if a synthetic pose fails neutral checks.
    }

    sessionRef.current = sess;
    simTimeMsRef.current = 0;
    elapsedSRef.current = 0;
    waveBufRef.current = [];
    rngRef.current = createRng(2026);
    setReps([]);
    setWaveform([]);
    setResult(null);
    setReadiness(null);

    return () => {
      sessionRef.current = null;
      sess.free();
    };
  }, [wasm, protocol, resetNonce]);

  useEffect(() => {
    sessionRef.current?.set_active_side(activeSide);
  }, [activeSide]);

  useEffect(() => {
    sessionRef.current?.set_target_rom_override(targetOverride);
  }, [targetOverride]);

  // 30 FPS engine simulation loop
  useEffect(() => {
    let rafId = 0;
    let lastNow = performance.now();
    let accumMs = 0;
    let frameTick = 0;
    const STEP_MS = 1000 / 30;

    const tick = (now: number) => {
      const dtMs = Math.min(100, now - lastNow);
      lastNow = now;
      accumMs += dtMs;

      const sess = sessionRef.current;
      if (sess) {
        let latestRaw: Landmark3D[] | null = null;
        let latestRes: ProcessPoseResult | null = null;
        let latestReady: CalibrationReadiness | null = null;
        let newRep = false;

        while (accumMs >= STEP_MS) {
          accumMs -= STEP_MS;
          const c = controlsRef.current;
          simTimeMsRef.current += STEP_MS;
          if (c.mode === 'auto' && c.playing) {
            elapsedSRef.current += STEP_MS * 0.001;
          }

          const poseState =
            c.mode === 'auto'
              ? samplePersona(c.persona, elapsedSRef.current, c.protocolId)
              : {
                  leftDeg: c.manualLeftDeg,
                  rightDeg: c.manualRightDeg,
                  leanDeg: c.manualLeanDeg,
                  hikeM: c.manualHikeM,
                  kneeFlexDeg: c.manualKneeFlexDeg,
                };

          const frame = buildPoseFrame({
            tsMs: simTimeMsRef.current,
            protocolId: c.protocolId,
            leftDeg: poseState.leftDeg,
            rightDeg: poseState.rightDeg,
            leanDeg: poseState.leanDeg,
            hikeM: poseState.hikeM,
            kneeFlexDeg: poseState.kneeFlexDeg,
            noiseM: c.noiseMm * 0.001,
            occludeLeftElbow: c.occludeLeftElbow,
            yawOffsetDeg: c.yawOffsetDeg,
            rng: rngRef.current,
          });

          const out = sess.process_pose(frame, 0.94) as ProcessPoseResult;
          latestRaw = frame.world_landmarks;
          latestRes = out;
          if (out.completed_rep) {
            newRep = true;
          }

          frameTick += 1;
          if (frameTick % 6 === 1) {
            latestReady = sess.evaluate_camera_readiness(
              frame,
              c.meanLuma,
            ) as CalibrationReadiness;
          }

          waveBufRef.current.push({
            ts: simTimeMsRef.current,
            primary: out.telemetry.primary_angle_deg,
            secondary: out.telemetry.secondary_angle_deg,
          });
          if (waveBufRef.current.length > MAX_WAVEFORM_POINTS) {
            waveBufRef.current.shift();
          }
        }

        if (latestRes && latestRaw) {
          setRawLandmarks(latestRaw);
          setSolvedLandmarks(latestRes.solved_landmarks);
          setResult(latestRes);
          setWaveform(waveBufRef.current.slice());
          if (latestReady) setReadiness(latestReady);
          if (newRep) {
            setReps(sess.get_completed_reps() as RepSummary[]);
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  // SVG stage projections
  const rawPts = useMemo(
    () =>
      rawLandmarks
        ? unrotateForStage(rawLandmarks, protocol.id, yawOffsetDeg).map(mapStagePoint)
        : null,
    [rawLandmarks, protocol.id, yawOffsetDeg],
  );
  const solvedPts = useMemo(
    () =>
      solvedLandmarks
        ? unrotateForStage(solvedLandmarks, protocol.id, yawOffsetDeg).map(mapStagePoint)
        : null,
    [solvedLandmarks, protocol.id, yawOffsetDeg],
  );

  // Active vertex for hold-progress ring
  const activeVertexIdx =
    protocol.id === 'ortho_seated_knee_extension'
      ? activeSide === 'right'
        ? 26
        : 25
      : protocol.id === 'ortho_hip_abduction'
        ? activeSide === 'right'
          ? 24
          : 23
        : activeSide === 'right'
          ? 12
          : 11;
  const activeVertex = solvedPts?.[activeVertexIdx];
  const holdProg = result?.telemetry.hold_progress ?? 0;

  // Waveform geometry
  const waveGeometry = useMemo(() => {
    const w = 520;
    const h = 148;
    const padL = 36;
    const padR = 12;
    const padT = 12;
    const padB = 18;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const maxY = Math.max(180, targetOverride + 20);
    const mapY = (deg: number) =>
      padT + plotH - (Math.max(0, Math.min(maxY, deg)) / maxY) * plotH;

    let primaryPath = '';
    let secondaryPath = '';
    const n = waveform.length;
    for (let i = 0; i < n; i++) {
      const pt = waveform[i]!;
      const x = padL + (n <= 1 ? 0 : (i / (MAX_WAVEFORM_POINTS - 1)) * plotW);
      const y1 = mapY(pt.primary);
      primaryPath += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y1.toFixed(1)} `;
      if (pt.secondary !== null) {
        const y2 = mapY(pt.secondary);
        secondaryPath += `${secondaryPath.length === 0 ? 'M' : 'L'}${x.toFixed(1)},${y2.toFixed(1)} `;
      }
    }
    return {
      w,
      h,
      padL,
      plotW,
      mapY,
      primaryPath,
      secondaryPath,
      entryY: mapY(protocol.meta.fsm.entry_deg),
      exitY: mapY(protocol.meta.fsm.exit_deg),
      targetY: mapY(targetOverride),
    };
  }, [waveform, protocol.meta.fsm.entry_deg, protocol.meta.fsm.exit_deg, targetOverride]);

  const activeCue = result?.telemetry.cues?.[0];
  const clamped = result?.clamped_joints ?? [];
  const activeComps = result?.telemetry.active_compensations ?? [];
  const fsmState = result?.telemetry.fsm_state ?? 'idle';

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.95fr)]">
        {/* Left: Live Skeleton Stage + Angle Waveform */}
        <div className="space-y-4">
          <div className="relative overflow-hidden rounded-2xl border border-[#243033] bg-[#101618] p-3">
            {/* Floating FSM & Rep badges */}
            <div className="pointer-events-none absolute top-4 left-4 flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full border px-3 py-1 font-mono text-xs font-semibold uppercase tracking-wider ${fsmBadgeClasses(fsmState)}`}
              >
                {fsmState}
              </span>
              <span className="rounded-full border border-[#243033] bg-[#0b0f10]/80 px-2.5 py-1 text-[11px] text-stone-300">
                {sagittal ? 'Side Profile (Sagittal)' : 'Front View (Coronal)'}
              </span>
            </div>

            <div className="pointer-events-none absolute top-4 right-4 text-right">
              <div className="font-mono text-3xl font-bold leading-none text-teal-300 tabular-nums">
                {result?.telemetry.rep_count ?? 0}
              </div>
              <div className="mt-0.5 text-[10px] font-medium uppercase tracking-widest text-stone-400">
                Reps
              </div>
            </div>

            <svg
              viewBox="0 0 420 355"
              className="h-[340px] w-full"
              role="img"
              aria-label="Live synthetic skeleton comparing raw noisy input and IK-solved rigid skeleton"
            >
              <defs>
                <pattern id="stage-grid" width="28" height="28" patternUnits="userSpaceOnUse">
                  <path
                    d="M 28 0 L 0 0 0 28"
                    fill="none"
                    stroke="#1c2629"
                    strokeWidth="0.7"
                  />
                </pattern>
              </defs>
              <rect x="0" y="0" width="420" height="355" fill="url(#stage-grid)" rx="12" />
              {/* Subtle ground/chair reference line */}
              <line x1="36" y1="318" x2="384" y2="318" stroke="#243033" strokeWidth="1" />

              {/* Raw noisy ghost skeleton */}
              {showRawGhost && rawPts && (
                <g opacity="0.65">
                  {BONE_CONNECTIONS.map(([a, b]) => {
                    const p1 = rawPts[a];
                    const p2 = rawPts[b];
                    if (!p1 || !p2) return null;
                    return (
                      <line
                        key={`raw-${a}-${b}`}
                        x1={p1.cx}
                        y1={p1.cy}
                        x2={p2.cx}
                        y2={p2.cy}
                        stroke="#f59e0b"
                        strokeWidth="2.2"
                        strokeDasharray="5 4"
                        strokeLinecap="round"
                      />
                    );
                  })}
                  {[0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].map((idx) => {
                    const pt = rawPts[idx];
                    if (!pt) return null;
                    return (
                      <circle
                        key={`raw-j-${idx}`}
                        cx={pt.cx}
                        cy={pt.cy}
                        r="3"
                        fill="#f59e0b"
                        opacity="0.75"
                      />
                    );
                  })}
                </g>
              )}

              {/* Hold-progress ring around active vertex */}
              {activeVertex && holdProg > 0 && (
                <circle
                  cx={activeVertex.cx}
                  cy={activeVertex.cy}
                  r="18"
                  fill="none"
                  stroke="#2dd4bf"
                  strokeWidth="3.5"
                  strokeDasharray={`${(2 * Math.PI * 18 * holdProg).toFixed(1)} 120`}
                  transform={`rotate(-90 ${activeVertex.cx} ${activeVertex.cy})`}
                  opacity="0.9"
                />
              )}

              {/* IK-solved rigid skeleton */}
              {solvedPts && (
                <g>
                  {/* Head circle */}
                  {solvedPts[0] && (
                    <circle
                      cx={solvedPts[0].cx}
                      cy={solvedPts[0].cy}
                      r="14"
                      fill="#12181a"
                      stroke="#2dd4bf"
                      strokeWidth="2.5"
                    />
                  )}
                  {BONE_CONNECTIONS.map(([a, b]) => {
                    const p1 = solvedPts[a];
                    const p2 = solvedPts[b];
                    if (!p1 || !p2) return null;
                    const isLeftArm = (a === 11 && b === 13) || (a === 13 && b === 15);
                    const isKnee = (a === 23 && b === 25) || (a === 25 && b === 27);
                    const highlight =
                      (isLeftArm && occludeLeftElbow) ||
                      (isKnee && clamped.some((c) => c.includes('knee')));
                    return (
                      <line
                        key={`ik-${a}-${b}`}
                        x1={p1.cx}
                        y1={p1.cy}
                        x2={p2.cx}
                        y2={p2.cy}
                        stroke={highlight ? '#f43f5e' : '#2dd4bf'}
                        strokeWidth="4"
                        strokeLinecap="round"
                      />
                    );
                  })}
                  {[11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].map((idx) => {
                    const pt = solvedPts[idx];
                    if (!pt) return null;
                    const isActive = idx === activeVertexIdx;
                    const isClamped =
                      (idx === 13 && clamped.includes('left_elbow')) ||
                      (idx === 14 && clamped.includes('right_elbow')) ||
                      (idx === 25 && clamped.includes('left_knee')) ||
                      (idx === 26 && clamped.includes('right_knee'));
                    return (
                      <circle
                        key={`ik-j-${idx}`}
                        cx={pt.cx}
                        cy={pt.cy}
                        r={isActive || isClamped ? 6 : 4.2}
                        fill={isClamped ? '#f43f5e' : isActive ? '#10b981' : '#0b0f10'}
                        stroke={isClamped ? '#fecdd3' : '#2dd4bf'}
                        strokeWidth="2"
                      />
                    );
                  })}
                </g>
              )}
            </svg>

            {/* Legend & live coaching banner */}
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-stone-400">
              <div className="flex items-center gap-4">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-1 w-4 rounded-full bg-teal-400" />
                  IK-Solved Rigid Skeleton
                </span>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={showRawGhost}
                    onChange={(e) => setShowRawGhost(e.target.checked)}
                    className="accent-amber-400"
                  />
                  <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-amber-400" />
                  Raw Noisy Input
                </label>
              </div>
              <span className="font-mono text-[11px] text-stone-400 tabular-nums">
                Bone Err: {(result?.max_bone_error_m ?? 0).toExponential(2)} m
              </span>
            </div>

            <div
              aria-live="polite"
              className={`mt-2.5 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                clamped.length > 0
                  ? 'border-rose-500/40 bg-rose-950/40 text-rose-200'
                  : activeComps.length > 0 || activeCue
                    ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                    : 'border-[#243033] bg-[#0b0f10]/70 text-stone-300'
              }`}
            >
              <span>
                {clamped.length > 0
                  ? `Anatomical limit clamped: ${clamped.join(', ')}`
                  : activeCue
                    ? activeCue.message
                    : activeComps.length > 0
                      ? `Compensation detected: ${activeComps.join(', ')}`
                      : 'Tracking smoothly. Raise through target arc, hold, and lower slowly.'}
              </span>
              {result?.telemetry.fatigue_warning && (
                <span className="shrink-0 rounded bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                  FATIGUE
                </span>
              )}
            </div>
          </div>

          {/* Rolling Angle Waveform */}
          <div className="rounded-2xl border border-[#243033] bg-[#12181a] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-300">
                Live Joint Angle Trace ({protocol.meta.coding.ucum_unit})
              </h3>
              <div className="flex items-center gap-3 font-mono text-[11px] text-stone-400 tabular-nums">
                <span className="text-teal-300">
                  Primary: {(result?.telemetry.primary_angle_deg ?? 0).toFixed(1)}°
                </span>
                {result?.telemetry.secondary_angle_deg !== null &&
                  result?.telemetry.secondary_angle_deg !== undefined && (
                    <span className="text-sky-300">
                      Opp: {result.telemetry.secondary_angle_deg.toFixed(1)}°
                    </span>
                  )}
              </div>
            </div>
            <svg
              viewBox={`0 0 ${waveGeometry.w} ${waveGeometry.h}`}
              className="h-[140px] w-full"
              role="img"
              aria-label="Rolling joint angle waveform with entry, exit, and target threshold lines"
            >
              <line
                x1={waveGeometry.padL}
                x2={waveGeometry.padL + waveGeometry.plotW}
                y1={waveGeometry.targetY}
                y2={waveGeometry.targetY}
                stroke="#2dd4bf"
                strokeDasharray="4 4"
                strokeWidth="1"
                opacity="0.55"
              />
              <text
                x="2"
                y={waveGeometry.targetY + 3}
                fill="#5eead4"
                fontSize="9"
                className="font-mono"
              >
                {targetOverride.toFixed(0)}°
              </text>

              <line
                x1={waveGeometry.padL}
                x2={waveGeometry.padL + waveGeometry.plotW}
                y1={waveGeometry.entryY}
                y2={waveGeometry.entryY}
                stroke="#78716c"
                strokeDasharray="2 3"
                strokeWidth="1"
                opacity="0.5"
              />
              <text
                x="2"
                y={waveGeometry.entryY + 3}
                fill="#a8a29e"
                fontSize="9"
                className="font-mono"
              >
                {protocol.meta.fsm.entry_deg.toFixed(0)}°
              </text>

              <line
                x1={waveGeometry.padL}
                x2={waveGeometry.padL + waveGeometry.plotW}
                y1={waveGeometry.exitY}
                y2={waveGeometry.exitY}
                stroke="#57534e"
                strokeDasharray="2 4"
                strokeWidth="0.9"
                opacity="0.4"
              />

              {waveGeometry.secondaryPath && (
                <path
                  d={waveGeometry.secondaryPath}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="1.6"
                  strokeDasharray="4 3"
                  opacity="0.7"
                />
              )}
              {waveGeometry.primaryPath && (
                <path
                  d={waveGeometry.primaryPath}
                  fill="none"
                  stroke="#2dd4bf"
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          </div>
        </div>

        {/* Right: Controls & Telemetry */}
        <div className="space-y-4">
          <div className="space-y-4 rounded-2xl border border-[#243033] bg-[#12181a] p-4">
            <div className="space-y-1.5">
              <label
                htmlFor="demo-protocol-select"
                className="text-[11px] font-semibold uppercase tracking-wider text-stone-400"
              >
                Clinical Protocol
              </label>
              <select
                id="demo-protocol-select"
                value={protocol.id}
                onChange={(e) => onSelectProtocolId(e.target.value)}
                className="w-full rounded-xl border border-[#2a383c] bg-[#0b0f10] px-3 py-2 text-sm text-stone-100 outline-none focus:border-teal-400"
              >
                {LAB_PROTOCOL_IDS.map((id) => {
                  const p = findProtocol(id);
                  return (
                    <option key={id} value={id}>
                      {p.meta.name}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-400">
                  Active Side
                </div>
                <div className="grid grid-cols-3 rounded-xl border border-[#2a383c] bg-[#0b0f10] p-0.5 text-xs">
                  {SIDES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setActiveSide(s.id)}
                      className={`rounded-lg py-1.5 font-medium transition ${
                        activeSide === s.id
                          ? 'bg-teal-500/20 text-teal-200'
                          : 'text-stone-400 hover:text-stone-200'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-stone-400">
                  <span>Target ROM</span>
                  <span className="font-mono text-teal-300 tabular-nums">{targetOverride}°</span>
                </div>
                <input
                  type="range"
                  min={Math.max(30, protocol.meta.fsm.entry_deg + 10)}
                  max={175}
                  value={targetOverride}
                  onChange={(e) => setTargetOverride(Number(e.target.value))}
                  className="mt-2 w-full"
                />
              </div>
            </div>

            {/* Mode Switch */}
            <div className="flex items-center justify-between border-t border-[#243033] pt-3">
              <div className="inline-flex rounded-xl border border-[#2a383c] bg-[#0b0f10] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setMode('auto')}
                  className={`rounded-lg px-3 py-1.5 font-medium transition ${
                    mode === 'auto'
                      ? 'bg-teal-500/20 text-teal-200'
                      : 'text-stone-400 hover:text-stone-200'
                  }`}
                >
                  Auto-Play Persona
                </button>
                <button
                  type="button"
                  onClick={() => setMode('manual')}
                  className={`rounded-lg px-3 py-1.5 font-medium transition ${
                    mode === 'manual'
                      ? 'bg-teal-500/20 text-teal-200'
                      : 'text-stone-400 hover:text-stone-200'
                  }`}
                >
                  Manual Puppet
                </button>
              </div>
              <button
                type="button"
                onClick={() => setResetNonce((n) => n + 1)}
                className="rounded-lg border border-[#2a383c] bg-[#0b0f10] px-3 py-1.5 text-xs font-medium text-stone-300 transition hover:border-teal-400/50 hover:text-teal-200"
              >
                Reset
              </button>
            </div>

            {mode === 'auto' ? (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  {PERSONAS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPersona(p.id)}
                      className={`rounded-xl border p-2.5 text-left transition ${
                        persona === p.id
                          ? 'border-teal-400/60 bg-teal-500/10 text-teal-100'
                          : 'border-[#243033] bg-[#0b0f10]/60 text-stone-300 hover:border-stone-600'
                      }`}
                    >
                      <div className="text-xs font-semibold">{p.label}</div>
                      <div className="mt-0.5 text-[10.5px] text-stone-400">{p.hint}</div>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setPlaying((p) => !p)}
                  className="w-full rounded-xl bg-teal-500/20 py-2 text-xs font-semibold text-teal-200 ring-1 ring-teal-400/40 transition hover:bg-teal-500/30"
                >
                  {playing ? 'Pause Simulation' : 'Resume Simulation'}
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 text-xs">
                <SliderRow
                  label="Left Limb Raise"
                  value={manualLeftDeg}
                  unit="°"
                  min={0}
                  max={150}
                  onChange={setManualLeftDeg}
                />
                <SliderRow
                  label="Right Limb Raise"
                  value={manualRightDeg}
                  unit="°"
                  min={0}
                  max={150}
                  onChange={setManualRightDeg}
                />
                <SliderRow
                  label="Torso Lateral Lean"
                  value={manualLeanDeg}
                  unit="°"
                  min={-25}
                  max={25}
                  onChange={setManualLeanDeg}
                />
                <SliderRow
                  label="Shoulder Hike"
                  value={Math.round(manualHikeM * 1000)}
                  unit=" mm"
                  min={0}
                  max={120}
                  onChange={(mm) => setManualHikeM(mm * 0.001)}
                />
                <SliderRow
                  label="Knee Flexion (<0° hyperextends)"
                  value={manualKneeFlexDeg}
                  unit="°"
                  min={-20}
                  max={120}
                  onChange={setManualKneeFlexDeg}
                />
                <button
                  type="button"
                  onClick={() => setManualKneeFlexDeg(-15)}
                  className="w-full rounded-lg border border-rose-500/40 bg-rose-950/30 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-950/60"
                >
                  Test Knee Hyperextension (-15°)
                </button>
              </div>
            )}

            {/* Stress Tests */}
            <div className="space-y-2.5 border-t border-[#243033] pt-3 text-xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-400">
                Sensor &amp; Camera Stress Tests
              </div>
              <SliderRow
                label="Noise Jitter"
                value={noiseMm}
                unit=" mm"
                min={0}
                max={60}
                onChange={setNoiseMm}
              />
              <div className="grid grid-cols-2 gap-3">
                <SliderRow
                  label="Lighting (Luma)"
                  value={meanLuma}
                  unit=""
                  min={20}
                  max={240}
                  onChange={setMeanLuma}
                />
                <SliderRow
                  label="Camera Yaw"
                  value={yawOffsetDeg}
                  unit="°"
                  min={-35}
                  max={35}
                  onChange={setYawOffsetDeg}
                />
              </div>
              <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-[#243033] bg-[#0b0f10]/70 px-3 py-2 text-xs text-stone-200">
                <input
                  type="checkbox"
                  checked={occludeLeftElbow}
                  onChange={(e) => setOccludeLeftElbow(e.target.checked)}
                  className="accent-rose-400"
                />
                Occlude Left Elbow (vis = 0.05 + spike) — watch FABRIK recover
              </label>
            </div>
          </div>

          {/* Telemetry & Readiness Readout */}
          <div className="rounded-2xl border border-[#243033] bg-[#12181a] p-4">
            <div className="grid grid-cols-4 gap-2 text-center">
              <MetricMini
                label="Angle"
                value={`${(result?.telemetry.primary_angle_deg ?? 0).toFixed(1)}°`}
                accent="text-teal-300"
              />
              <MetricMini
                label="Hold"
                value={`${Math.round((result?.telemetry.hold_progress ?? 0) * 100)}%`}
                accent="text-emerald-300"
              />
              <MetricMini
                label="Bone Err"
                value={`${((result?.max_bone_error_m ?? 0) * 1000).toFixed(2)}mm`}
                accent="text-stone-100"
              />
              <MetricMini
                label="Conf."
                value={`${Math.round((result?.telemetry.confidence ?? 0) * 100)}%`}
                accent="text-sky-300"
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <ReadinessPill label="Framing" ok={readiness?.framing_ok ?? true} />
              <ReadinessPill label="Distance" ok={readiness?.distance_ok ?? true} />
              <ReadinessPill label="Plane" ok={readiness?.plane_ok ?? true} />
              <ReadinessPill label="Lighting" ok={readiness?.lighting_ok ?? true} />
              {clamped.length > 0 && (
                <span className="rounded-full border border-rose-400/50 bg-rose-500/20 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-rose-200">
                  Clamped: {clamped.join(', ')}
                </span>
              )}
            </div>
            {readiness && readiness.guidance.length > 0 && (
              <p className="mt-2 text-[11px] text-amber-300">{readiness.guidance[0]}</p>
            )}
          </div>
        </div>
      </div>

      {/* Completed Reps Scorecard */}
      <div className="rounded-2xl border border-[#243033] bg-[#12181a] p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-300">
            Completed Reps Scorecard
          </h3>
          <span className="text-[11px] text-stone-400">
            LDLJ smoothness: less negative = smoother (e.g. -6.0 smoother than -10.5)
          </span>
        </div>
        {reps.length === 0 ? (
          <p className="py-4 text-center text-xs text-stone-500">
            Complete a repetition (wait ~6 s in Auto-Play or raise, hold, and lower in Manual
            Puppet) to inspect full clinical metrics.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#243033] text-[10.5px] uppercase tracking-wider text-stone-400">
                <tr>
                  <th className="py-2 pr-3">#</th>
                  <th className="py-2 pr-3">Peak / Target</th>
                  <th className="py-2 pr-3">Hold</th>
                  <th className="py-2 pr-3">DTW</th>
                  <th className="py-2 pr-3">Tempo</th>
                  <th className="py-2 pr-3">LDLJ</th>
                  <th className="py-2 pr-3">Conc / Ecc</th>
                  <th className="py-2 pr-3">LSI</th>
                  <th className="py-2">Flags</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1b2427] font-mono tabular-nums">
                {reps
                  .slice()
                  .reverse()
                  .map((r) => (
                    <tr key={r.rep_index} className="text-stone-200">
                      <td className="py-2 pr-3 text-teal-300">#{r.rep_index}</td>
                      <td className="py-2 pr-3">
                        {r.peak_rom_deg.toFixed(1)}° / {r.target_rom_used_deg.toFixed(0)}°
                      </td>
                      <td className="py-2 pr-3">
                        {(r.hold_ms * 0.001).toFixed(2)}s{' '}
                        <span className={r.hold_met ? 'text-emerald-400' : 'text-amber-400'}>
                          {r.hold_met ? '✓' : 'short'}
                        </span>
                      </td>
                      <td className="py-2 pr-3">
                        {r.trajectory_quality.quality_score_0_100.toFixed(0)}
                      </td>
                      <td className="py-2 pr-3">
                        {r.trajectory_quality.tempo_score_0_100.toFixed(0)}
                      </td>
                      <td className="py-2 pr-3">
                        {r.ldlj_smoothness !== null ? r.ldlj_smoothness.toFixed(2) : '—'}
                      </td>
                      <td className="py-2 pr-3 text-stone-400">
                        {r.ldlj_concentric !== null ? r.ldlj_concentric.toFixed(1) : '—'} /{' '}
                        {r.ldlj_eccentric !== null ? r.ldlj_eccentric.toFixed(1) : '—'}
                      </td>
                      <td className="py-2 pr-3">
                        {r.lsi_pct !== null ? `${r.lsi_pct.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2 font-sans">
                        {r.trajectory_quality.eccentric_collapse && (
                          <span className="mr-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                            eccentric collapse
                          </span>
                        )}
                        {r.compensations.length > 0 ? (
                          r.compensations.map((c) => (
                            <span
                              key={c}
                              className="mr-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-200"
                            >
                              {c}
                            </span>
                          ))
                        ) : !r.trajectory_quality.eccentric_collapse ? (
                          <span className="text-[11px] text-emerald-400">Clean</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function SliderRow({
  label,
  value,
  unit,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block space-y-1">
      <div className="flex justify-between text-[11px]">
        <span className="text-stone-300">{label}</span>
        <span className="font-mono text-teal-300 tabular-nums">
          {value}
          {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full"
      />
    </label>
  );
}

function MetricMini({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: string;
}) {
  return (
    <div className="rounded-xl border border-[#243033] bg-[#0b0f10]/80 py-2 px-1">
      <div className="text-[10px] uppercase tracking-wider text-stone-400">{label}</div>
      <div className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${accent}`}>
        {value}
      </div>
    </div>
  );
}

function ReadinessPill({ label, ok }: { label: string; ok: boolean }) {
  return (
    <span
      className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${
        ok
          ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
          : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
      }`}
    >
      {ok ? '✓' : '!'} {label}
    </span>
  );
}
