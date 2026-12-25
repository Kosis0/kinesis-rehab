import { useEffect, useId, useState } from 'react';
import type { PreviewMotionKind } from '../demo/exerciseGuides';

export interface ExercisePreviewCardProps {
  motionKind: PreviewMotionKind;
  title: string;
  concentricS: number;
  holdMs: number;
  eccentricS: number;
  calmMotion?: boolean;
  /** When driven by the No-Camera Paced Timer, lock SVG animation to this phase/progress. */
  forcedPhase?: 'ascending' | 'holding' | 'descending' | 'rest';
  forcedProgress?: number;
  compact?: boolean;
  className?: string;
  /** Optional looping demonstration video URL; automatically falls back to anatomical SVG if absent or broken. */
  videoUrl?: string;
}

type PreviewPhase = 'ascending' | 'holding' | 'descending' | 'rest';

function minJerk(u: number): number {
  const t = Math.max(0, Math.min(1, u));
  return t * t * t * (10 + t * (-15 + 6 * t));
}

function sampleMotion(
  elapsedS: number,
  concentricS: number,
  holdS: number,
  eccentricS: number,
): { phase: PreviewPhase; frac: number } {
  const conc = Math.max(0.6, concentricS);
  const hold = Math.max(0.3, holdS);
  const ecc = Math.max(0.6, eccentricS);
  const rest = 0.8;
  const cycle = conc + hold + ecc + rest;
  const t = ((elapsedS % cycle) + cycle) % cycle;

  if (t < conc) {
    return { phase: 'ascending', frac: minJerk(t / conc) };
  }
  if (t < conc + hold) {
    return { phase: 'holding', frac: 1 };
  }
  if (t < conc + hold + ecc) {
    return { phase: 'descending', frac: 1 - minJerk((t - conc - hold) / ecc) };
  }
  return { phase: 'rest', frac: 0 };
}

function phaseLabel(phase: PreviewPhase): string {
  switch (phase) {
    case 'ascending':
      return 'Lift smoothly';
    case 'holding':
      return 'Hold steady';
    case 'descending':
      return 'Lower slowly';
    case 'rest':
      return 'Breathe & reset';
  }
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Generates an exact tapered anatomical capsule SVG path between two circular joint cross-sections.
 */
function capsulePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r1: number,
  r2: number,
): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const d = Math.hypot(dx, dy);
  if (d <= Math.abs(r1 - r2) + 0.05) {
    const r = Math.max(r1, r2);
    return `M ${x1 - r} ${y1} A ${r} ${r} 0 1 0 ${x1 + r} ${y1} A ${r} ${r} 0 1 0 ${x1 - r} ${y1} Z`;
  }
  const ux = dx / d;
  const uy = dy / d;
  const cosA = Math.max(-0.98, Math.min(0.98, (r1 - r2) / d));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  const nx1 = ux * cosA - uy * sinA;
  const ny1 = uy * cosA + ux * sinA;
  const nx2 = ux * cosA + uy * sinA;
  const ny2 = uy * cosA - ux * sinA;

  const p1Lx = x1 + r1 * nx1;
  const p1Ly = y1 + r1 * ny1;
  const p1Rx = x1 + r1 * nx2;
  const p1Ry = y1 + r1 * ny2;

  const p2Lx = x2 + r2 * nx1;
  const p2Ly = y2 + r2 * ny1;
  const p2Rx = x2 + r2 * nx2;
  const p2Ry = y2 + r2 * ny2;

  const largeArc1 = r1 > r2 ? 1 : 0;
  const largeArc2 = r2 > r1 ? 1 : 0;

  return (
    `M ${p1Lx.toFixed(2)} ${p1Ly.toFixed(2)} ` +
    `L ${p2Lx.toFixed(2)} ${p2Ly.toFixed(2)} ` +
    `A ${r2.toFixed(2)} ${r2.toFixed(2)} 0 ${largeArc2} 0 ${p2Rx.toFixed(2)} ${p2Ry.toFixed(2)} ` +
    `L ${p1Rx.toFixed(2)} ${p1Ry.toFixed(2)} ` +
    `A ${r1.toFixed(2)} ${r1.toFixed(2)} 0 ${largeArc1} 0 ${p1Lx.toFixed(2)} ${p1Ly.toFixed(2)} Z`
  );
}

/**
 * Computes a smooth circular SVG arc path between startDeg and endDeg (0° = straight down, +90° = right).
 */
function arcTrackPath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number,
): string {
  const sRad = degToRad(startDeg);
  const eRad = degToRad(endDeg);
  const sx = cx + Math.sin(sRad) * radius;
  const sy = cy + Math.cos(sRad) * radius;
  const ex = cx + Math.sin(eRad) * radius;
  const ey = cy + Math.cos(eRad) * radius;
  const delta = endDeg - startDeg;
  const largeArc = Math.abs(delta) > 180 ? 1 : 0;
  // With (sin a, cos a): increasing a moves counterclockwise in SVG y-down -> sweep = 0.
  const sweep = delta >= 0 ? 0 : 1;
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} ${sweep} ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}

interface TargetOrbProps {
  cx: number;
  cy: number;
  isHold: boolean;
  glowId: string;
  orbGradId: string;
  radius?: number;
}

function TargetOrb({ cx, cy, isHold, glowId, orbGradId, radius = 8.5 }: TargetOrbProps) {
  return (
    <g>
      {/* Expanded luminous emerald-accent halo during hold */}
      <circle
        cx={cx}
        cy={cy}
        r={isHold ? radius * 2.1 : radius * 1.45}
        fill={isHold ? '#10b981' : 'var(--accent-bright)'}
        opacity={isHold ? 0.28 : 0.12}
        filter={`url(#${glowId})`}
      />
      {isHold && (
        <circle
          cx={cx}
          cy={cy}
          r={radius * 1.55}
          fill="none"
          stroke="var(--accent-bright)"
          strokeWidth="1.75"
          opacity="0.72"
        />
      )}
      <circle
        cx={cx}
        cy={cy}
        r={isHold ? radius * 1.06 : radius}
        fill={isHold ? `url(#${orbGradId})` : 'var(--accent-soft)'}
        stroke={isHold ? '#10b981' : 'var(--accent-bright)'}
        strokeWidth={isHold ? 2.6 : 2.2}
      />
      <circle
        cx={cx}
        cy={cy}
        r={isHold ? 3.2 : 2.4}
        fill={isHold ? '#ffffff' : 'var(--accent-bright)'}
        opacity={isHold ? 0.96 : 0.72}
      />
    </g>
  );
}

interface MotionChevronProps {
  x: number;
  y: number;
  angleDeg: number;
  phase: PreviewPhase;
  visible?: boolean;
}

/**
 * Sleek directional double-chevron aligned to movement direction along the track.
 * angleDeg is standard SVG rotation in degrees (0 = pointing right).
 */
function MotionChevron({ x, y, angleDeg, phase, visible = true }: MotionChevronProps) {
  if (!visible || phase === 'rest' || phase === 'holding') return null;
  const dirAngle = phase === 'descending' ? angleDeg + 180 : angleDeg;
  return (
    <g transform={`translate(${x.toFixed(2)}, ${y.toFixed(2)}) rotate(${dirAngle.toFixed(1)})`}>
      <path
        d="M -6 -4.5 L -1 0 L -6 4.5"
        fill="none"
        stroke="var(--accent-bright)"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.52"
      />
      <path
        d="M 0 -4.5 L 5 0 L 0 4.5"
        fill="none"
        stroke="var(--accent-bright)"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.95"
      />
    </g>
  );
}

interface ActiveLimbProps {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  r1: number;
  r2: number;
  activeGradId: string;
  glowId: string;
  isHold: boolean;
}

/**
 * Renders a sculpted anatomical active limb capsule with a glowing muscle highlight ribbon.
 */
function ActiveLimbCapsule({
  x1,
  y1,
  x2,
  y2,
  r1,
  r2,
  activeGradId,
  glowId,
  isHold,
}: ActiveLimbProps) {
  const d = capsulePath(x1, y1, x2, y2, r1, r2);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / len;
  const ny = dx / len;
  // Offset inner muscle highlight ribbon slightly toward the outer light side
  const mx1 = x1 + dx * 0.16 + nx * (r1 * 0.28);
  const my1 = y1 + dy * 0.16 + ny * (r1 * 0.28);
  const mx2 = x1 + dx * 0.82 + nx * (r2 * 0.25);
  const my2 = y1 + dy * 0.82 + ny * (r2 * 0.25);

  return (
    <g>
      {/* Ambient glowing aura ribbon behind active limb */}
      <path
        d={d}
        fill="var(--accent-bright)"
        opacity={isHold ? 0.34 : 0.22}
        filter={`url(#${glowId})`}
      />
      {/* Sculpted tapered capsule */}
      <path
        d={d}
        fill={`url(#${activeGradId})`}
        stroke="var(--accent-bright)"
        strokeWidth="1.2"
      />
      {/* Active muscle/limb highlight specular ribbon */}
      <line
        x1={mx1}
        y1={my1}
        x2={mx2}
        y2={my2}
        stroke="#ffffff"
        strokeWidth={Math.max(1.6, Math.min(r1, r2) * 0.34)}
        strokeLinecap="round"
        opacity={isHold ? 0.42 : 0.28}
      />
    </g>
  );
}

function JointDot({ cx, cy, r = 3.6, active = true }: { cx: number; cy: number; r?: number; active?: boolean }) {
  return (
    <circle
      cx={cx}
      cy={cy}
      r={r}
      fill="var(--surface-card)"
      stroke={active ? 'var(--accent-bright)' : 'var(--ink-muted)'}
      strokeWidth={active ? 2 : 1.5}
      opacity={active ? 0.96 : 0.55}
    />
  );
}

function ChairSide({
  seatLeft,
  seatRight,
  seatY,
  backTopY,
  floorY,
  chairGradId,
  shadowId,
}: {
  seatLeft: number;
  seatRight: number;
  seatY: number;
  backTopY: number;
  floorY: number;
  chairGradId: string;
  shadowId: string;
}) {
  const midX = (seatLeft + seatRight) * 0.5;
  return (
    <g>
      <ellipse
        cx={midX + 6}
        cy={floorY + 2}
        rx={(seatRight - seatLeft) * 0.68}
        ry="5.5"
        fill={`url(#${shadowId})`}
      />
      {/* Back legs & front legs */}
      <path
        d={`M ${seatLeft + 7} ${seatY + 5} L ${seatLeft + 2} ${floorY} M ${seatRight - 8} ${seatY + 5} L ${seatRight - 4} ${floorY}`}
        stroke="var(--ink-muted)"
        strokeWidth="4.4"
        strokeLinecap="round"
        opacity="0.42"
      />
      {/* Subtle cross stretcher */}
      <line
        x1={seatLeft + 5}
        y1={floorY - 14}
        x2={seatRight - 6}
        y2={floorY - 14}
        stroke="var(--ink-muted)"
        strokeWidth="2.4"
        strokeLinecap="round"
        opacity="0.28"
      />
      {/* Contoured backrest */}
      <path
        d={`M ${seatLeft + 6} ${seatY + 2} Q ${seatLeft - 1} ${(seatY + backTopY) * 0.5} ${seatLeft + 2} ${backTopY}`}
        fill="none"
        stroke="var(--ink-muted)"
        strokeWidth="7.5"
        strokeLinecap="round"
        opacity="0.45"
      />
      {/* Cushioned seat pan */}
      <rect
        x={seatLeft}
        y={seatY - 4}
        width={seatRight - seatLeft}
        height="10"
        rx="5"
        fill={`url(#${chairGradId})`}
        stroke="var(--border-strong)"
        strokeWidth="1.1"
      />
    </g>
  );
}

interface MotionSvgProps {
  kind: PreviewMotionKind;
  frac: number;
  phase: PreviewPhase;
  uid: string;
}

function MotionSvg({ kind, frac, phase, uid }: MotionSvgProps) {
  const isHold = phase === 'holding' || frac >= 0.95;

  const bodyGradId = `${uid}-body`;
  const activeGradId = `${uid}-active`;
  const orbGradId = `${uid}-orb`;
  const chairGradId = `${uid}-chair`;
  const shadowId = `${uid}-shadow`;
  const glowId = `${uid}-glow`;

  const renderDefs = () => (
    <defs>
      <linearGradient id={bodyGradId} x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="var(--ink-secondary)" stopOpacity="0.44" />
        <stop offset="100%" stopColor="var(--ink-muted)" stopOpacity="0.24" />
      </linearGradient>
      <linearGradient id={activeGradId} x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="var(--accent-bright)" stopOpacity="0.96" />
        <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.92" />
      </linearGradient>
      <radialGradient id={orbGradId} cx="38%" cy="35%" r="65%">
        <stop offset="0%" stopColor="#6ee7b7" />
        <stop offset="55%" stopColor="#10b981" />
        <stop offset="100%" stopColor="var(--accent)" />
      </radialGradient>
      <linearGradient id={chairGradId} x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stopColor="var(--ink-muted)" stopOpacity="0.34" />
        <stop offset="100%" stopColor="var(--ink-muted)" stopOpacity="0.18" />
      </linearGradient>
      <radialGradient id={shadowId} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="var(--ink-primary)" stopOpacity="0.2" />
        <stop offset="100%" stopColor="var(--ink-primary)" stopOpacity="0" />
      </radialGradient>
      <filter id={glowId} x="-40%" y="-40%" width="180%" height="180%">
        <feGaussianBlur stdDeviation="4.2" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    </defs>
  );

  /** Subtle studio horizon baseline for grounded spatial reference. */
  const renderFloor = (cx: number, y: number, rx = 56) => (
    <g>
      <line
        x1="28"
        y1={y + 2}
        x2="232"
        y2={y + 2}
        stroke="var(--border-hairline)"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <ellipse cx={cx} cy={y + 2} rx={rx} ry="6" fill={`url(#${shadowId})`} />
    </g>
  );

  /** Sculpted front-facing anatomical head, neck, torso, pelvis, and resting legs. */
  const renderFrontTorsoBase = (cx: number, includeLeftArm: boolean, includeRightLeg = true) => (
    <g>
      {/* Resting standing legs (thigh + shin capsules) */}
      <path d={capsulePath(cx - 12, 118, cx - 15, 150, 8.2, 6.2)} fill={`url(#${bodyGradId})`} />
      <path d={capsulePath(cx - 15, 150, cx - 17, 179, 5.8, 4.2)} fill={`url(#${bodyGradId})`} />
      <ellipse cx={cx - 19} cy={182} rx="6.5" ry="3.2" fill={`url(#${bodyGradId})`} />
      {includeRightLeg && (
        <>
          <path d={capsulePath(cx + 12, 118, cx + 15, 150, 8.2, 6.2)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(cx + 15, 150, cx + 17, 179, 5.8, 4.2)} fill={`url(#${bodyGradId})`} />
          <ellipse cx={cx + 19} cy={182} rx="6.5" ry="3.2" fill={`url(#${bodyGradId})`} />
        </>
      )}

      {/* Resting left arm if unilateral */}
      {includeLeftArm && (
        <>
          <path d={capsulePath(cx - 21, 68, cx - 28, 96, 6.4, 5.0)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(cx - 28, 96, cx - 30, 121, 4.8, 3.6)} fill={`url(#${bodyGradId})`} />
        </>
      )}

      {/* Tapered anatomical neck */}
      <path d={capsulePath(cx, 48, cx, 62, 5.4, 6.6)} fill={`url(#${bodyGradId})`} />

      {/* Sculpted rounded torso & pelvis silhouette */}
      <path
        d={`
          M ${cx - 22} 66
          C ${cx - 14} 59, ${cx + 14} 59, ${cx + 22} 66
          C ${cx + 25} 72, ${cx + 21} 92, ${cx + 18} 105
          C ${cx + 20} 114, ${cx + 19} 123, ${cx + 11} 125
          L ${cx - 11} 125
          C ${cx - 19} 123, ${cx - 20} 114, ${cx - 18} 105
          C ${cx - 21} 92, ${cx - 25} 72, ${cx - 22} 66 Z
        `}
        fill={`url(#${bodyGradId})`}
        stroke="var(--border-strong)"
        strokeWidth="0.9"
        strokeOpacity="0.4"
      />

      {/* Tapered anatomical head */}
      <path
        d={`
          M ${cx} 23
          C ${cx + 10.5} 23, ${cx + 12} 33, ${cx + 10} 42
          C ${cx + 8.2} 49, ${cx + 4.5} 53, ${cx} 53
          C ${cx - 4.5} 53, ${cx - 8.2} 49, ${cx - 10} 42
          C ${cx - 12} 33, ${cx - 10.5} 23, ${cx} 23 Z
        `}
        fill={`url(#${bodyGradId})`}
        stroke="var(--border-strong)"
        strokeWidth="0.9"
        strokeOpacity="0.4"
      />
    </g>
  );

  switch (kind) {
    case 'shoulder_abduction': {
      const cx = 104;
      const sx = cx + 21;
      const sy = 68;
      const startDeg = 14;
      const goalDeg = 114;
      const upperDeg = startDeg + frac * (goalDeg - startDeg);
      const forearmDeg = upperDeg + 10 - frac * 6;
      const upperLen = 30;
      const foreLen = 28;
      const ex = sx + Math.sin(degToRad(upperDeg)) * upperLen;
      const ey = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const wx = ex + Math.sin(degToRad(forearmDeg)) * foreLen;
      const wy = ey + Math.cos(degToRad(forearmDeg)) * foreLen;

      const totalReach = upperLen + foreLen;
      const gx = sx + Math.sin(degToRad(goalDeg)) * totalReach;
      const gy = sy + Math.cos(degToRad(goalDeg)) * totalReach;

      const chevDeg = startDeg + (goalDeg - startDeg) * 0.56;
      const chevR = totalReach + 12;
      const chevX = sx + Math.sin(degToRad(chevDeg)) * chevR;
      const chevY = sy + Math.cos(degToRad(chevDeg)) * chevR;
      // Tangent for increasing angle in (sin a, cos a) is (cos a, -sin a) -> atan2(-sin a, cos a) = -a
      const chevRot = -chevDeg;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          {renderFloor(cx, 183, 52)}

          {/* Smooth curved target trajectory track */}
          <path
            d={arcTrackPath(sx, sy, totalReach, startDeg, goalDeg)}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="4 6"
            opacity="0.55"
          />
          {/* Filled progress arc */}
          {frac > 0.03 && (
            <path
              d={arcTrackPath(sx, sy, totalReach, startDeg, startDeg + frac * (goalDeg - startDeg))}
              fill="none"
              stroke="var(--accent-bright)"
              strokeWidth="3.2"
              strokeLinecap="round"
              opacity="0.65"
            />
          )}

          <MotionChevron x={chevX} y={chevY} angleDeg={chevRot} phase={phase} />
          <TargetOrb cx={gx} cy={gy} isHold={isHold} glowId={glowId} orbGradId={orbGradId} />

          {renderFrontTorsoBase(cx, true, true)}

          {/* Active deltoid/arm sculpted upper-arm & forearm capsules */}
          <ActiveLimbCapsule x1={sx} y1={sy} x2={ex} y2={ey} r1={6.8} r2={5.2} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={ex} y1={ey} x2={wx} y2={wy} r1={5.0} r2={3.7} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <circle cx={wx} cy={wy} r="4.2" fill="var(--accent-bright)" />
          <JointDot cx={sx} cy={sy} r={3.8} />
          <JointDot cx={ex} cy={ey} r={3.0} />
        </svg>
      );
    }

    case 'shoulder_flexion': {
      const cx = 96;
      const sx = cx + 4;
      const sy = 69;
      const startDeg = 10;
      const goalDeg = 126;
      const upperDeg = startDeg + frac * (goalDeg - startDeg);
      const foreDeg = upperDeg + 12 - frac * 8;
      const upperLen = 30;
      const foreLen = 28;
      const ex = sx + Math.sin(degToRad(upperDeg)) * upperLen;
      const ey = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const wx = ex + Math.sin(degToRad(foreDeg)) * foreLen;
      const wy = ey + Math.cos(degToRad(foreDeg)) * foreLen;

      const totalReach = upperLen + foreLen;
      const gx = sx + Math.sin(degToRad(goalDeg)) * totalReach;
      const gy = sy + Math.cos(degToRad(goalDeg)) * totalReach;

      const chevDeg = 68;
      const chevR = totalReach + 12;
      const chevX = sx + Math.sin(degToRad(chevDeg)) * chevR;
      const chevY = sy + Math.cos(degToRad(chevDeg)) * chevR;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          {renderFloor(cx + 4, 183, 46)}

          <path
            d={arcTrackPath(sx, sy, totalReach, startDeg, goalDeg)}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="4 6"
            opacity="0.55"
          />
          {frac > 0.03 && (
            <path
              d={arcTrackPath(sx, sy, totalReach, startDeg, startDeg + frac * (goalDeg - startDeg))}
              fill="none"
              stroke="var(--accent-bright)"
              strokeWidth="3.2"
              strokeLinecap="round"
              opacity="0.65"
            />
          )}

          <MotionChevron x={chevX} y={chevY} angleDeg={-chevDeg} phase={phase} />
          <TargetOrb cx={gx} cy={gy} isHold={isHold} glowId={glowId} orbGradId={orbGradId} />

          {/* Standing side-profile silhouette */}
          {/* Back leg (subtle depth) */}
          <path d={capsulePath(cx - 2, 118, cx - 5, 150, 7.6, 5.8)} fill={`url(#${bodyGradId})`} opacity="0.65" />
          <path d={capsulePath(cx - 5, 150, cx - 8, 179, 5.4, 4.0)} fill={`url(#${bodyGradId})`} opacity="0.65" />
          {/* Front leg */}
          <path d={capsulePath(cx + 2, 118, cx + 4, 150, 8.4, 6.2)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(cx + 4, 150, cx + 2, 179, 5.8, 4.2)} fill={`url(#${bodyGradId})`} />
          <ellipse cx={cx + 8} cy={182} rx="8.5" ry="3.4" fill={`url(#${bodyGradId})`} />
          {/* Neck */}
          <path d={capsulePath(cx + 1, 48, cx + 1, 63, 5.2, 6.2)} fill={`url(#${bodyGradId})`} />
          {/* Side torso */}
          <path
            d={`
              M ${cx - 10} 65
              C ${cx - 2} 59, ${cx + 12} 61, ${cx + 14} 70
              C ${cx + 16} 83, ${cx + 12} 97, ${cx + 11} 109
              C ${cx + 13} 118, ${cx + 9} 125, ${cx} 125
              C ${cx - 11} 125, ${cx - 14} 116, ${cx - 12} 105
              C ${cx - 13} 91, ${cx - 15} 74, ${cx - 10} 65 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="0.9"
            strokeOpacity="0.4"
          />
          {/* Side-profile head */}
          <path
            d={`
              M ${cx} 24
              C ${cx + 10} 24, ${cx + 13} 32, ${cx + 12} 40
              C ${cx + 12} 47, ${cx + 8} 52, ${cx + 1} 52
              C ${cx - 7} 52, ${cx - 11} 45, ${cx - 10} 36
              C ${cx - 10} 28, ${cx - 6} 24, ${cx} 24 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="0.9"
            strokeOpacity="0.4"
          />

          {/* Active arm capsules */}
          <ActiveLimbCapsule x1={sx} y1={sy} x2={ex} y2={ey} r1={6.8} r2={5.2} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={ex} y1={ey} x2={wx} y2={wy} r1={5.0} r2={3.7} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <circle cx={wx} cy={wy} r="4.2" fill="var(--accent-bright)" />
          <JointDot cx={sx} cy={sy} r={3.8} />
          <JointDot cx={ex} cy={ey} r={3.0} />
        </svg>
      );
    }

    case 'bilateral_arm_raise': {
      const cx = 130;
      const lsx = cx - 21;
      const rsx = cx + 21;
      const sy = 68;
      const startDeg = 14;
      const goalDeg = 108;
      const upperDeg = startDeg + frac * (goalDeg - startDeg);
      const foreDeg = upperDeg + 8 - frac * 5;
      const upperLen = 28;
      const foreLen = 26;
      const totalReach = upperLen + foreLen;

      const lex = lsx - Math.sin(degToRad(upperDeg)) * upperLen;
      const ley = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const lwx = lex - Math.sin(degToRad(foreDeg)) * foreLen;
      const lwy = ley + Math.cos(degToRad(foreDeg)) * foreLen;

      const rex = rsx + Math.sin(degToRad(upperDeg)) * upperLen;
      const rey = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const rwx = rex + Math.sin(degToRad(foreDeg)) * foreLen;
      const rwy = rey + Math.cos(degToRad(foreDeg)) * foreLen;

      const lgx = lsx - Math.sin(degToRad(goalDeg)) * totalReach;
      const lgy = sy + Math.cos(degToRad(goalDeg)) * totalReach;
      const rgx = rsx + Math.sin(degToRad(goalDeg)) * totalReach;
      const rgy = sy + Math.cos(degToRad(goalDeg)) * totalReach;

      const chevDeg = 60;
      const chevR = totalReach + 11;
      const lChevX = lsx - Math.sin(degToRad(chevDeg)) * chevR;
      const lChevY = sy + Math.cos(degToRad(chevDeg)) * chevR;
      const rChevX = rsx + Math.sin(degToRad(chevDeg)) * chevR;
      const rChevY = sy + Math.cos(degToRad(chevDeg)) * chevR;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          {renderFloor(cx, 183, 56)}

          {/* Symmetry level alignment line between paired targets */}
          <line
            x1={lgx + 12}
            y1={lgy}
            x2={rgx - 12}
            y2={rgy}
            stroke="var(--accent-bright)"
            strokeWidth="1.4"
            strokeDasharray="3 5"
            opacity={isHold ? 0.6 : 0.25}
          />

          {/* Left & Right trajectory tracks */}
          <path d={arcTrackPath(lsx, sy, totalReach, -startDeg, -goalDeg)} fill="none" stroke="var(--border-strong)" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="4 6" opacity="0.52" />
          <path d={arcTrackPath(rsx, sy, totalReach, startDeg, goalDeg)} fill="none" stroke="var(--border-strong)" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="4 6" opacity="0.52" />

          {frac > 0.03 && (
            <>
              <path d={arcTrackPath(lsx, sy, totalReach, -startDeg, -(startDeg + frac * (goalDeg - startDeg)))} fill="none" stroke="var(--accent-bright)" strokeWidth="3" strokeLinecap="round" opacity="0.62" />
              <path d={arcTrackPath(rsx, sy, totalReach, startDeg, startDeg + frac * (goalDeg - startDeg))} fill="none" stroke="var(--accent-bright)" strokeWidth="3" strokeLinecap="round" opacity="0.62" />
            </>
          )}

          <MotionChevron x={lChevX} y={lChevY} angleDeg={180 + chevDeg} phase={phase} />
          <MotionChevron x={rChevX} y={rChevY} angleDeg={-chevDeg} phase={phase} />
          <TargetOrb cx={lgx} cy={lgy} isHold={isHold} glowId={glowId} orbGradId={orbGradId} radius={7.8} />
          <TargetOrb cx={rgx} cy={rgy} isHold={isHold} glowId={glowId} orbGradId={orbGradId} radius={7.8} />

          {renderFrontTorsoBase(cx, false, true)}

          {/* Active left arm */}
          <ActiveLimbCapsule x1={lsx} y1={sy} x2={lex} y2={ley} r1={6.6} r2={5.0} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={lex} y1={ley} x2={lwx} y2={lwy} r1={4.8} r2={3.6} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <circle cx={lwx} cy={lwy} r="4.0" fill="var(--accent-bright)" />
          <JointDot cx={lsx} cy={sy} r={3.5} />
          <JointDot cx={lex} cy={ley} r={2.8} />

          {/* Active right arm */}
          <ActiveLimbCapsule x1={rsx} y1={sy} x2={rex} y2={rey} r1={6.6} r2={5.0} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={rex} y1={rey} x2={rwx} y2={rwy} r1={4.8} r2={3.6} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <circle cx={rwx} cy={rwy} r="4.0" fill="var(--accent-bright)" />
          <JointDot cx={rsx} cy={sy} r={3.5} />
          <JointDot cx={rex} cy={rey} r={2.8} />
        </svg>
      );
    }

    case 'forward_reach': {
      // Seated side-on guided smooth forward reach
      const seatY = 128;
      const floorY = 182;
      const torsoX = 82;
      const sx = torsoX + 7;
      const sy = 76;

      // Start with elbow comfortably bent near waist; glide smoothly forward to full comfortable reach
      const upperDeg = 18 + frac * 68; // 18° -> 86°
      const foreDeg = 82 + frac * 14; // forearm levels horizontally as hand extends
      const upperLen = 30;
      const foreLen = 30;
      const ex = sx + Math.sin(degToRad(upperDeg)) * upperLen;
      const ey = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const wx = ex + Math.sin(degToRad(foreDeg)) * foreLen;
      const wy = ey + Math.cos(degToRad(foreDeg)) * foreLen;

      // Start and goal wrist coordinates for smooth horizontal-arc glide track
      const startEx = sx + Math.sin(degToRad(18)) * upperLen;
      const startEy = sy + Math.cos(degToRad(18)) * upperLen;
      const startWx = startEx + Math.sin(degToRad(82)) * foreLen;
      const startWy = startEy + Math.cos(degToRad(82)) * foreLen;

      const goalEx = sx + Math.sin(degToRad(86)) * upperLen;
      const goalEy = sy + Math.cos(degToRad(86)) * upperLen;
      const goalWx = goalEx + Math.sin(degToRad(96)) * foreLen;
      const goalWy = goalEy + Math.cos(degToRad(96)) * foreLen;

      const trackCtrlX = (startWx + goalWx) * 0.5 + 8;
      const trackCtrlY = Math.min(startWy, goalWy) + 6;
      const chevX = (startWx + goalWx) * 0.5 + 4;
      const chevY = (startWy + goalWy) * 0.5 - 12;
      const chevAngle = (Math.atan2(goalWy - startWy, goalWx - startWx) * 180) / Math.PI;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          <line x1="28" y1={floorY + 2} x2="232" y2={floorY + 2} stroke="var(--border-hairline)" strokeWidth="1.2" />
          <ChairSide seatLeft={54} seatRight={122} seatY={seatY} backTopY={70} floorY={floorY} chairGradId={chairGradId} shadowId={shadowId} />

          {/* Smooth glide track */}
          <path
            d={`M ${startWx.toFixed(1)} ${startWy.toFixed(1)} Q ${trackCtrlX.toFixed(1)} ${trackCtrlY.toFixed(1)} ${goalWx.toFixed(1)} ${goalWy.toFixed(1)}`}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeDasharray="4 6"
            opacity="0.58"
          />
          <MotionChevron x={chevX} y={chevY} angleDeg={chevAngle} phase={phase} />
          <TargetOrb cx={goalWx} cy={goalWy} isHold={isHold} glowId={glowId} orbGradId={orbGradId} />

          {/* Seated side-profile lower body */}
          <path d={capsulePath(torsoX + 4, seatY - 7, 130, seatY - 6, 9.2, 6.8)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(130, seatY - 6, 132, floorY - 4, 6.2, 4.4)} fill={`url(#${bodyGradId})`} />
          <ellipse cx={139} cy={floorY - 1} rx="9" ry="3.6" fill={`url(#${bodyGradId})`} />

          {/* Seated tall torso, neck, head */}
          <path d={capsulePath(torsoX + 2, 54, torsoX + 3, 69, 5.2, 6.2)} fill={`url(#${bodyGradId})`} />
          <path
            d={`
              M ${torsoX - 9} 71
              C ${torsoX - 1} 65, ${torsoX + 13} 67, ${torsoX + 15} 76
              C ${torsoX + 17} 90, ${torsoX + 14} 105, ${torsoX + 14} 118
              C ${torsoX + 14} 127, ${torsoX + 8} 131, ${torsoX - 1} 130
              C ${torsoX - 11} 129, ${torsoX - 13} 120, ${torsoX - 12} 108
              C ${torsoX - 13} 94, ${torsoX - 14} 80, ${torsoX - 9} 71 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="0.9"
            strokeOpacity="0.4"
          />
          <path
            d={`
              M ${torsoX + 2} 31
              C ${torsoX + 12} 31, ${torsoX + 15} 39, ${torsoX + 14} 47
              C ${torsoX + 13} 54, ${torsoX + 9} 58, ${torsoX + 2} 58
              C ${torsoX - 6} 58, ${torsoX - 10} 51, ${torsoX - 9} 43
              C ${torsoX - 9} 35, ${torsoX - 4} 31, ${torsoX + 2} 31 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="0.9"
            strokeOpacity="0.4"
          />

          {/* Active reaching arm */}
          <ActiveLimbCapsule x1={sx} y1={sy} x2={ex} y2={ey} r1={6.8} r2={5.2} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={ex} y1={ey} x2={wx} y2={wy} r1={5.0} r2={3.8} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <circle cx={wx} cy={wy} r="4.4" fill="var(--accent-bright)" />
          <JointDot cx={sx} cy={sy} r={3.8} />
          <JointDot cx={ex} cy={ey} r={3.0} />
        </svg>
      );
    }

    case 'cervical_chin_tuck': {
      // Seated upper-body side close-up with ergonomic chair backrest
      const shiftX = -frac * 22;
      const liftY = -frac * 3.5;
      const headCx = 144 + shiftX;
      const headCy = 70 + liftY;
      const neckBaseX = 116;
      const neckBaseY = 122;
      const targetEarX = 120;
      const targetEarY = 66.5;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          <line x1="28" y1="184" x2="232" y2="184" stroke="var(--border-hairline)" strokeWidth="1.2" />
          <ellipse cx="118" cy="184" rx="58" ry="6" fill={`url(#${shadowId})`} />

          {/* Seated chair upper backrest behind upper torso */}
          <path
            d="M 74 182 L 78 106 C 78.5 96, 86 92, 92 94 L 94 182 Z"
            fill={`url(#${chairGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="1.1"
            opacity="0.72"
          />

          {/* Vertical posture plumb line (ear over shoulder target) */}
          <line
            x1={targetEarX}
            y1="26"
            x2={targetEarX}
            y2="176"
            stroke="var(--accent-bright)"
            strokeWidth="1.5"
            strokeDasharray="3 5"
            opacity={isHold ? 0.65 : 0.32}
          />

          {/* Ghost silhouette of starting forward-head posture */}
          <g opacity="0.26">
            <path
              d="M 144 43 C 160 43, 166 55, 165 69 C 165 73, 169 75, 166 79 C 164 81, 164 88, 158 92 C 151 96, 138 96, 131 91 C 122 84, 120 71, 122 59 C 125 48, 133 43, 144 43 Z"
              fill="none"
              stroke="var(--ink-muted)"
              strokeWidth="2"
              strokeDasharray="4 4"
            />
          </g>

          {/* Horizontal retraction guide track & directional chevron */}
          <line
            x1="196"
            y1="78"
            x2="162"
            y2="78"
            stroke="var(--border-strong)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeDasharray="4 5"
            opacity="0.65"
          />
          <MotionChevron x={184} y={78} angleDeg={180} phase={phase} />

          {/* Seated rounded upper chest & shoulder silhouette */}
          <path
            d="M 94 182 L 94 134 C 95 117, 108 111, 123 113 C 139 115, 151 127, 154 146 L 158 182 Z"
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="1"
            strokeOpacity="0.4"
          />
          {/* Subtle resting shoulder cap */}
          <ellipse cx="120" cy="140" rx="14" ry="18" fill={`url(#${bodyGradId})`} opacity="0.5" />

          {/* Active lengthening cervical neck capsule */}
          <ActiveLimbCapsule
            x1={neckBaseX}
            y1={neckBaseY}
            x2={headCx - 7}
            y2={headCy + 16}
            r1={10.5}
            r2={9.0}
            activeGradId={activeGradId}
            glowId={glowId}
            isHold={isHold}
          />

          {/* Sculpted anatomical side-profile head moving straight back */}
          <g transform={`translate(${shiftX.toFixed(2)}, ${liftY.toFixed(2)})`}>
            <path
              d="M 144 43 C 160 43, 166 55, 165 69 C 165 73, 169 75, 166 79 C 164 81, 164 88, 158 92 C 151 96, 138 96, 131 91 C 122 84, 120 71, 122 59 C 125 48, 133 43, 144 43 Z"
              fill={`url(#${activeGradId})`}
              stroke="var(--accent-bright)"
              strokeWidth="1.5"
              opacity="0.92"
            />
            {/* Specular highlight curve on cranium */}
            <path
              d="M 131 53 C 136 47, 147 46, 154 51"
              fill="none"
              stroke="#ffffff"
              strokeWidth="2.2"
              strokeLinecap="round"
              opacity="0.32"
            />
            {/* Ear alignment landmark */}
            <circle cx="142" cy="70" r="3.4" fill="var(--surface-card)" stroke="var(--accent-bright)" strokeWidth="2" />
          </g>

          {/* Target alignment orb */}
          <TargetOrb cx={targetEarX} cy={targetEarY} isHold={isHold} glowId={glowId} orbGradId={orbGradId} radius={7.5} />
        </svg>
      );
    }

    case 'thumb_opposition': {
      // Sculpted open hand anatomy with articulated thumb + index finger tapping into Target Orb
      const palmCx = 134;
      const palmCy = 132;

      // Index finger MCP -> PIP -> Tip curving smoothly toward thumb tip
      const idxMcpX = 113;
      const idxMcpY = 104;
      const idxPipX = 111 + frac * 1;
      const idxPipY = 74 + frac * 5;
      const idxTipX = 110 + frac * 11;
      const idxTipY = 47 + frac * 39;

      // Thumb CMC -> MCP -> Tip opposing across palm to meet index tip
      const thCmcX = 106;
      const thCmcY = 144;
      const thMcpX = 83 + frac * 16;
      const thMcpY = 123 - frac * 14;
      const thTipX = 72 + frac * 49;
      const thTipY = 98 - frac * 12;

      const meetX = 121;
      const meetY = 86;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          <ellipse cx={palmCx} cy="186" rx="54" ry="5.5" fill={`url(#${shadowId})`} />

          {/* Opposition guide arcs for thumb and index */}
          <path
            d={`M 72 98 Q 92 78 ${meetX} ${meetY}`}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray="3 5"
            opacity="0.58"
          />
          <path
            d={`M 110 47 Q 124 64 ${meetX} ${meetY}`}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray="3 5"
            opacity="0.58"
          />
          <MotionChevron x={91} y={84} angleDeg={-20} phase={phase} />

          {/* Sculpted wrist & forearm base */}
          <path d={capsulePath(palmCx - 2, 158, palmCx - 2, 184, 20, 17.5)} fill={`url(#${bodyGradId})`} />

          {/* Sculpted resting fingers (middle, ring, pinky) */}
          {/* Middle */}
          <path d={capsulePath(129, 102, 130, 68, 6.2, 5.2)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(130, 68, 131, 40, 5.0, 4.1)} fill={`url(#${bodyGradId})`} />
          {/* Ring */}
          <path d={capsulePath(145, 105, 148, 74, 5.8, 4.9)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(148, 74, 151, 49, 4.7, 3.8)} fill={`url(#${bodyGradId})`} />
          {/* Pinky */}
          <path d={capsulePath(159, 114, 165, 89, 5.2, 4.4)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(165, 89, 170, 69, 4.2, 3.4)} fill={`url(#${bodyGradId})`} />

          {/* Contoured anatomical palm */}
          <path
            d={`
              M 105 108
              C 110 98, 148 97, 163 111
              C 170 120, 168 143, 157 158
              C 148 167, 120 168, 108 158
              C 98 149, 98 122, 105 108 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="1"
            strokeOpacity="0.42"
          />
          {/* Subtle thenar eminence shading */}
          <ellipse cx={palmCx - 16} cy={palmCy + 10} rx="14" ry="18" fill="var(--accent-soft)" opacity="0.35" />

          {/* Active Index Finger */}
          <ActiveLimbCapsule x1={idxMcpX} y1={idxMcpY} x2={idxPipX} y2={idxPipY} r1={6.0} r2={5.0} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={idxPipX} y1={idxPipY} x2={idxTipX} y2={idxTipY} r1={4.9} r2={4.0} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />

          {/* Active Thumb */}
          <ActiveLimbCapsule x1={thCmcX} y1={thCmcY} x2={thMcpX} y2={thMcpY} r1={7.4} r2={6.0} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={thMcpX} y1={thMcpY} x2={thTipX} y2={thTipY} r1={5.8} r2={4.6} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />

          <JointDot cx={idxPipX} cy={idxPipY} r={2.5} />
          <JointDot cx={thMcpX} cy={thMcpY} r={2.8} />

          {/* Glowing fingertip contact orb */}
          <TargetOrb cx={meetX} cy={meetY} isHold={isHold} glowId={glowId} orbGradId={orbGradId} radius={9} />
        </svg>
      );
    }

    case 'grip_extension': {
      // Sculpted anatomical hand curling smoothly into a soft fist & spreading wide
      const palmCx = 130;
      const fingers = [
        { baseX: 105, baseY: 105, spreadX: -15, openY: 42, curlX: 4, curlY: 112, r: 5.7 },
        { baseX: 121, baseY: 101, spreadX: -5, openY: 34, curlX: 2, curlY: 112, r: 6.0 },
        { baseX: 138, baseY: 103, spreadX: 6, openY: 38, curlX: -1, curlY: 113, r: 5.8 },
        { baseX: 154, baseY: 111, spreadX: 17, openY: 54, curlX: -5, curlY: 116, r: 5.1 },
      ];

      // Thumb spreading wide -> wrapping gently across front of soft fist
      const thMcpX = 95 - (1 - frac) * 18 + frac * 11;
      const thMcpY = 128 - (1 - frac) * 14 - frac * 2;
      const thTipX = 80 - (1 - frac) * 20 + frac * 42;
      const thTipY = 114 - (1 - frac) * 20 + frac * 4;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          <ellipse cx={palmCx} cy="186" rx="56" ry="5.5" fill={`url(#${shadowId})`} />

          {/* Radial finger spread-to-curl guide envelope */}
          <path
            d="M 86 58 Q 130 22 176 62"
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray="4 6"
            opacity="0.5"
          />
          <MotionChevron x={130} y={24} angleDeg={90} phase={phase} />

          {/* Sculpted wrist & forearm base */}
          <path d={capsulePath(palmCx, 158, palmCx, 184, 21, 18)} fill={`url(#${bodyGradId})`} />

          {/* Contoured anatomical palm */}
          <path
            d={`
              M 97 108
              C 104 97, 148 96, 162 110
              C 170 120, 168 144, 156 158
              C 146 168, 114 168, 102 158
              C 92 148, 91 122, 97 108 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="1"
            strokeOpacity="0.42"
          />

          {/* Center soft-fist target orb */}
          <TargetOrb cx={palmCx} cy={128} isHold={isHold} glowId={glowId} orbGradId={orbGradId} radius={8.5} />

          {/* 4 articulated active fingers */}
          {fingers.map((f, idx) => {
            const openTipX = f.baseX + f.spreadX;
            const openTipY = f.openY;
            const tipX = openTipX + (f.baseX + f.curlX - openTipX) * frac;
            const tipY = openTipY + (f.curlY - openTipY) * frac;
            const midX = f.baseX + (tipX - f.baseX) * 0.52;
            const midY = f.baseY + (tipY - f.baseY) * 0.54 - (1 - frac) * 4 - frac * 16;

            return (
              <g key={idx}>
                <ActiveLimbCapsule
                  x1={f.baseX}
                  y1={f.baseY}
                  x2={midX}
                  y2={midY}
                  r1={f.r}
                  r2={f.r * 0.86}
                  activeGradId={activeGradId}
                  glowId={glowId}
                  isHold={isHold}
                />
                <ActiveLimbCapsule
                  x1={midX}
                  y1={midY}
                  x2={tipX}
                  y2={tipY}
                  r1={f.r * 0.84}
                  r2={f.r * 0.68}
                  activeGradId={activeGradId}
                  glowId={glowId}
                  isHold={isHold}
                />
                <JointDot cx={midX} cy={midY} r={2.2} />
              </g>
            );
          })}

          {/* Active Thumb */}
          <ActiveLimbCapsule x1={98} y1={144} x2={thMcpX} y2={thMcpY} r1={7.2} r2={5.9} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={thMcpX} y1={thMcpY} x2={thTipX} y2={thTipY} r1={5.7} r2={4.5} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <JointDot cx={thMcpX} cy={thMcpY} r={2.5} />
        </svg>
      );
    }

    case 'sit_to_stand': {
      // Biomechanically natural side-view sit-to-stand from sturdy chair (near-constant bone lengths)
      const seatY = 132;
      const floorY = 182;
      const ankleX = 140;
      const ankleY = floorY - 4;

      // Natural forward trunk lean during lift-off (peaks mid-rise), then upright stand
      const leanPulse = Math.sin(frac * Math.PI);
      const kneeX = 136 + frac * 2 + leanPulse * 4;
      const kneeY = 131 + leanPulse * 3;

      const hipX = 94 + frac * 42;
      const hipY = 129 - frac * 40 - leanPulse * 6;

      const shX = hipX + 2 + leanPulse * 14;
      const shY = hipY - 43 + leanPulse * 5;

      const headX = shX + 1 + leanPulse * 3;
      const headY = shY - 21;

      // Arms reach slightly forward for balance during rise, then rest smoothly at side
      const elbowX = shX + 10 + leanPulse * 14 - frac * 8;
      const elbowY = shY + 22 - leanPulse * 7;
      const handX = elbowX + 16 + leanPulse * 10 - frac * 14;
      const handY = elbowY + 8 - leanPulse * 10 + frac * 13;

      const goalHeadX = 139;
      const goalHeadY = 25;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          <line x1="28" y1={floorY + 2} x2="232" y2={floorY + 2} stroke="var(--border-hairline)" strokeWidth="1.2" />
          <ChairSide seatLeft={54} seatRight={114} seatY={seatY} backTopY={74} floorY={floorY} chairGradId={chairGradId} shadowId={shadowId} />
          <ellipse cx={ankleX + 4} cy={floorY + 2} rx="28" ry="5" fill={`url(#${shadowId})`} />

          {/* Curved sit-to-stand rise trajectory track */}
          <path
            d={`M 97 65 Q 130 46 ${goalHeadX} ${goalHeadY}`}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeDasharray="4 6"
            opacity="0.56"
          />
          <MotionChevron x={118} y={36} angleDeg={-38} phase={phase} />
          <TargetOrb cx={goalHeadX} cy={goalHeadY} isHold={isHold} glowId={glowId} orbGradId={orbGradId} radius={7.6} />

          {/* Active lower-body power chain (shin + thigh capsules) */}
          <ActiveLimbCapsule x1={kneeX} y1={kneeY} x2={ankleX} y2={ankleY} r1={6.6} r2={4.6} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ellipse cx={ankleX + 7} cy={floorY - 1} rx="9.5" ry="3.6" fill={`url(#${activeGradId})`} />
          <ActiveLimbCapsule x1={hipX} y1={hipY} x2={kneeX} y2={kneeY} r1={9.4} r2={7.0} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />

          {/* Sculpted torso capsule */}
          <ActiveLimbCapsule x1={shX} y1={shY} x2={hipX} y2={hipY} r1={10.5} r2={11.0} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />

          {/* Sculpted neck & head */}
          <path d={capsulePath(headX - 1, headY + 11, shX, shY - 4, 4.8, 5.8)} fill={`url(#${bodyGradId})`} />
          <ellipse cx={headX} cy={headY} rx="10.2" ry="11.8" fill={`url(#${bodyGradId})`} stroke="var(--border-strong)" strokeWidth="0.9" strokeOpacity="0.45" />

          {/* Counterbalance arm */}
          <path d={capsulePath(shX + 2, shY + 3, elbowX, elbowY, 5.4, 4.4)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(elbowX, elbowY, handX, handY, 4.2, 3.2)} fill={`url(#${bodyGradId})`} />

          <JointDot cx={hipX} cy={hipY} r={3.8} />
          <JointDot cx={kneeX} cy={kneeY} r={3.4} />
        </svg>
      );
    }

    case 'seated_knee_extension': {
      // Side-view seated knee straighten on realistic chair
      const seatY = 124;
      const floorY = 182;
      const torsoX = 80;
      const hipX = torsoX + 5;
      const hipY = seatY - 7;
      const kx = 132;
      const ky = seatY - 6;

      const startDeg = 3;
      const goalDeg = 82;
      const angleDeg = startDeg + frac * (goalDeg - startDeg);
      const shinLen = 54;
      const ax = kx + Math.sin(degToRad(angleDeg)) * shinLen;
      const ay = ky + Math.cos(degToRad(angleDeg)) * shinLen;

      // Foot extends smoothly perpendicular to shin
      const footDeg = angleDeg + 82;
      const footX = ax + Math.sin(degToRad(footDeg)) * 13;
      const footY = ay + Math.cos(degToRad(footDeg)) * 13;

      const gx = kx + Math.sin(degToRad(goalDeg)) * shinLen;
      const gy = ky + Math.cos(degToRad(goalDeg)) * shinLen;

      const chevDeg = 44;
      const chevR = shinLen + 12;
      const chevX = kx + Math.sin(degToRad(chevDeg)) * chevR;
      const chevY = ky + Math.cos(degToRad(chevDeg)) * chevR;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          <line x1="28" y1={floorY + 2} x2="232" y2={floorY + 2} stroke="var(--border-hairline)" strokeWidth="1.2" />
          <ChairSide seatLeft={54} seatRight={130} seatY={seatY} backTopY={66} floorY={floorY} chairGradId={chairGradId} shadowId={shadowId} />

          {/* Smooth lower-leg extension arc */}
          <path
            d={arcTrackPath(kx, ky, shinLen, startDeg, goalDeg)}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="4 6"
            opacity="0.56"
          />
          {frac > 0.03 && (
            <path
              d={arcTrackPath(kx, ky, shinLen, startDeg, angleDeg)}
              fill="none"
              stroke="var(--accent-bright)"
              strokeWidth="3.2"
              strokeLinecap="round"
              opacity="0.68"
            />
          )}

          <MotionChevron x={chevX} y={chevY} angleDeg={-chevDeg} phase={phase} />
          <TargetOrb cx={gx} cy={gy} isHold={isHold} glowId={glowId} orbGradId={orbGradId} />

          {/* Resting back leg behind working leg */}
          <path d={capsulePath(kx - 4, ky + 2, kx - 5, floorY - 4, 5.6, 4.2)} fill={`url(#${bodyGradId})`} opacity="0.48" />
          <ellipse cx={kx + 1} cy={floorY - 1} rx="8" ry="3.2" fill={`url(#${bodyGradId})`} opacity="0.48" />

          {/* Seated tall torso, neck, head, resting arm */}
          <path d={capsulePath(torsoX + 2, 50, torsoX + 2, 66, 5.2, 6.2)} fill={`url(#${bodyGradId})`} />
          <path
            d={`
              M ${torsoX - 9} 68
              C ${torsoX - 1} 62, ${torsoX + 12} 64, ${torsoX + 14} 73
              C ${torsoX + 16} 87, ${torsoX + 14} 102, ${torsoX + 14} 115
              C ${torsoX + 14} 123, ${torsoX + 8} 127, ${torsoX - 1} 126
              C ${torsoX - 11} 125, ${torsoX - 13} 116, ${torsoX - 12} 104
              C ${torsoX - 13} 90, ${torsoX - 14} 76, ${torsoX - 9} 68 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="0.9"
            strokeOpacity="0.4"
          />
          <path
            d={`
              M ${torsoX + 2} 28
              C ${torsoX + 12} 28, ${torsoX + 15} 36, ${torsoX + 14} 44
              C ${torsoX + 13} 51, ${torsoX + 9} 55, ${torsoX + 2} 55
              C ${torsoX - 6} 55, ${torsoX - 10} 48, ${torsoX - 9} 40
              C ${torsoX - 9} 32, ${torsoX - 4} 28, ${torsoX + 2} 28 Z
            `}
            fill={`url(#${bodyGradId})`}
            stroke="var(--border-strong)"
            strokeWidth="0.9"
            strokeOpacity="0.4"
          />
          {/* Resting arm on lap */}
          <path d={capsulePath(torsoX + 4, 76, torsoX + 8, 102, 5.4, 4.4)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(torsoX + 8, 102, torsoX + 28, 112, 4.2, 3.3)} fill={`url(#${bodyGradId})`} />

          {/* Engaged quadriceps thigh + active extending shin & foot */}
          <ActiveLimbCapsule x1={hipX} y1={hipY} x2={kx} y2={ky} r1={9.4} r2={7.2} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={kx} y1={ky} x2={ax} y2={ay} r1={6.6} r2={4.5} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <path d={capsulePath(ax, ay, footX, footY, 4.2, 3.4)} fill={`url(#${activeGradId})`} />
          <JointDot cx={kx} cy={ky} r={3.8} />
          <circle cx={ax} cy={ay} r="3.6" fill="var(--accent-bright)" />
        </svg>
      );
    }

    case 'hip_abduction': {
      // Standing front-view side leg lift with subtle chair backrest fingertip support on the left
      const cx = 114;
      const hx = cx + 12;
      const hy = 118;
      const startDeg = 4;
      const goalDeg = 40;
      const legDeg = startDeg + frac * (goalDeg - startDeg);
      const thighLen = 32;
      const shinLen = 31;
      const totalLeg = thighLen + shinLen;

      const kx = hx + Math.sin(degToRad(legDeg)) * thighLen;
      const ky = hy + Math.cos(degToRad(legDeg)) * thighLen;
      const ax = kx + Math.sin(degToRad(legDeg)) * shinLen;
      const ay = ky + Math.cos(degToRad(legDeg)) * shinLen;

      const gx = hx + Math.sin(degToRad(goalDeg)) * totalLeg;
      const gy = hy + Math.cos(degToRad(goalDeg)) * totalLeg;

      const chevDeg = 22;
      const chevR = totalLeg + 12;
      const chevX = hx + Math.sin(degToRad(chevDeg)) * chevR;
      const chevY = hy + Math.cos(degToRad(chevDeg)) * chevR;

      return (
        <svg viewBox="0 0 260 200" className="h-full w-full" aria-hidden="true">
          {renderDefs()}
          {renderFloor(cx + 4, 183, 62)}

          {/* Subtle support chair backrest on left side */}
          <g opacity="0.58">
            <rect x="48" y="96" width="28" height="8" rx="4" fill={`url(#${chairGradId})`} stroke="var(--border-strong)" strokeWidth="1" />
            <line x1="53" y1="104" x2="51" y2="182" stroke="var(--ink-muted)" strokeWidth="4" strokeLinecap="round" opacity="0.55" />
            <line x1="71" y1="104" x2="73" y2="182" stroke="var(--ink-muted)" strokeWidth="4" strokeLinecap="round" opacity="0.55" />
          </g>

          {/* Curved hip abduction trajectory */}
          <path
            d={arcTrackPath(hx, hy, totalLeg, startDeg, goalDeg)}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="4 6"
            opacity="0.56"
          />
          {frac > 0.03 && (
            <path
              d={arcTrackPath(hx, hy, totalLeg, startDeg, legDeg)}
              fill="none"
              stroke="var(--accent-bright)"
              strokeWidth="3.2"
              strokeLinecap="round"
              opacity="0.68"
            />
          )}

          <MotionChevron x={chevX} y={chevY} angleDeg={-chevDeg} phase={phase} />
          <TargetOrb cx={gx} cy={gy} isHold={isHold} glowId={glowId} orbGradId={orbGradId} />

          {/* Front torso & grounded standing left leg */}
          {renderFrontTorsoBase(cx, false, false)}

          {/* Left support arm resting lightly on chair back */}
          <path d={capsulePath(cx - 21, 68, cx - 34, 88, 6.2, 4.9)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(cx - 34, 88, 68, 96, 4.7, 3.6)} fill={`url(#${bodyGradId})`} />
          {/* Right relaxed arm */}
          <path d={capsulePath(cx + 21, 68, cx + 28, 95, 6.2, 4.9)} fill={`url(#${bodyGradId})`} />
          <path d={capsulePath(cx + 28, 95, cx + 30, 120, 4.7, 3.5)} fill={`url(#${bodyGradId})`} />

          {/* Active abducting right leg (thigh + shin + toes-forward foot) */}
          <ActiveLimbCapsule x1={hx} y1={hy} x2={kx} y2={ky} r1={8.6} r2={6.4} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ActiveLimbCapsule x1={kx} y1={ky} x2={ax} y2={ay} r1={6.0} r2={4.3} activeGradId={activeGradId} glowId={glowId} isHold={isHold} />
          <ellipse cx={ax + 3} cy={ay + 3} rx="6.5" ry="3.2" fill={`url(#${activeGradId})`} />
          <JointDot cx={hx} cy={hy} r={3.8} />
          <JointDot cx={kx} cy={ky} r={3.0} />
        </svg>
      );
    }
  }
}

/**
 * Sculpted anatomical kinematic movement preview (zero network required, with optional
 * looping video support that automatically falls back to the anatomical SVG on error).
 * Automatically syncs to the protocol's FSM tempo or accepts a `forcedPhase` / `forcedProgress`
 * when reused inside the No-Camera Paced Timer.
 */
export function ExercisePreviewCard({
  motionKind,
  title,
  concentricS,
  holdMs,
  eccentricS,
  calmMotion = false,
  forcedPhase,
  forcedProgress,
  compact = false,
  className = '',
  videoUrl,
}: ExercisePreviewCardProps) {
  const uid = useId().replace(/:/g, '');
  const holdS = Math.max(0.3, holdMs / 1000);
  const [sample, setSample] = useState<{ phase: PreviewPhase; frac: number }>({
    phase: 'ascending',
    frac: calmMotion ? 0.85 : 0.1,
  });
  const [videoFailed, setVideoFailed] = useState(false);

  const trimmedVideoUrl = videoUrl?.trim() ?? '';
  const showVideo = trimmedVideoUrl.length > 0 && !videoFailed;

  useEffect(() => {
    setVideoFailed(false);
  }, [trimmedVideoUrl]);

  const isControlled = forcedPhase !== undefined && forcedProgress !== undefined;

  useEffect(() => {
    if (isControlled || calmMotion || showVideo) return;
    let rafId = 0;
    const startMs = performance.now();
    const tick = (nowMs: number) => {
      const elapsedS = (nowMs - startMs) / 1000;
      setSample(sampleMotion(elapsedS, concentricS, holdS, eccentricS));
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [calmMotion, concentricS, eccentricS, holdS, isControlled, showVideo]);

  let activePhase: PreviewPhase = sample.phase;
  let activeFrac = sample.frac;

  if (isControlled) {
    activePhase = forcedPhase;
    if (forcedPhase === 'ascending') activeFrac = minJerk(forcedProgress);
    else if (forcedPhase === 'holding') activeFrac = 1;
    else if (forcedPhase === 'descending') activeFrac = 1 - minJerk(forcedProgress);
    else activeFrac = 0;
  } else if (calmMotion) {
    activePhase = 'holding';
    activeFrac = 0.85;
  }

  const isHoldPhase = activePhase === 'holding';

  return (
    <div
      className={`flex flex-col items-center justify-between rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-canvas)]/80 ${
        compact ? 'p-3' : 'p-5'
      } ${className}`}
      role={showVideo ? undefined : 'img'}
      aria-label={`Animated demonstration of ${title}`}
    >
      <div className={`relative w-full overflow-hidden rounded-2xl ${compact ? 'h-44' : 'h-56 sm:h-64'}`}>
        {showVideo ? (
          <video
            key={trimmedVideoUrl}
            src={trimmedVideoUrl}
            playsInline
            autoPlay={!calmMotion}
            loop
            muted
            onError={() => setVideoFailed(true)}
            className="h-full w-full rounded-2xl object-cover"
            aria-label={`Video demonstration of ${title}`}
          />
        ) : (
          <MotionSvg kind={motionKind} frac={activeFrac} phase={activePhase} uid={uid} />
        )}
      </div>

      <div className="mt-2 flex w-full flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-xs">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold transition-colors ${
            isHoldPhase
              ? 'border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
              : 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isHoldPhase ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]' : 'bg-[var(--accent-bright)]'
            }`}
            aria-hidden="true"
          />
          {phaseLabel(activePhase)}
        </span>
        <span className="tabular-nums font-mono text-[11px] text-[var(--ink-muted)]">
          Lift {concentricS.toFixed(1)}s · Hold {holdS.toFixed(1)}s · Lower {eccentricS.toFixed(1)}s
        </span>
      </div>
    </div>
  );
}
