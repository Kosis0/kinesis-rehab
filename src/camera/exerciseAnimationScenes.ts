import type { PreviewMotionKind } from '../demo/exerciseGuides';

export type PreviewPhase = 'ascending' | 'holding' | 'descending' | 'rest';
export type AnimationTheme = 'light' | 'dark' | 'photophobia' | 'high_contrast';

export const MUSCLE_FOCUS_LABELS: Readonly<Record<PreviewMotionKind, string>> = {
  shoulder_abduction: 'Side Shoulder',
  shoulder_flexion: 'Front Shoulder',
  bilateral_arm_raise: 'Both Shoulders',
  forward_reach: 'Shoulder & Arm',
  cervical_chin_tuck: 'Neck & Upper Back',
  thumb_opposition: 'Thumb & Fingers',
  grip_extension: 'Hand & Forearm',
  sit_to_stand: 'Thighs & Glutes',
  seated_knee_extension: 'Front Thigh',
  hip_abduction: 'Outer Hip',
};

export interface ScenePalette {
  backdropTop: string;
  backdropBottom: string;
  studioGlow: string;
  horizonLine: string;
  matFill: string;
  matEdge: string;
  shadowRgb: string;
  skinBase: string;
  skinShadow: string;
  skinHighlight: string;
  topBase: string;
  topShadow: string;
  topHighlight: string;
  bottomBase: string;
  bottomShadow: string;
  hair: string;
  shoeUpper: string;
  shoeSole: string;
  chairSeat: string;
  chairSeatTop: string;
  chairLeg: string;
  muscleHex: string;
  muscleCore: string;
  trackColor: string;
  progressColor: string;
  targetIdle: string;
  targetHold: string;
  targetHalo: string;
  outline: string | null;
  ghostStroke: string;
}

export function getScenePalette(theme: AnimationTheme): ScenePalette {
  switch (theme) {
    case 'dark':
      return {
        backdropTop: '#162028',
        backdropBottom: '#0d1318',
        studioGlow: 'rgba(45, 212, 191, 0.12)',
        horizonLine: 'rgba(255, 255, 255, 0.10)',
        matFill: '#1d2d35',
        matEdge: 'rgba(94, 234, 212, 0.25)',
        shadowRgb: '0, 0, 0',
        skinBase: '#e4b391',
        skinShadow: '#c08764',
        skinHighlight: '#f3cfa9',
        topBase: '#274252',
        topShadow: '#182b36',
        topHighlight: '#3a5d72',
        bottomBase: '#1b242c',
        bottomShadow: '#10161c',
        hair: '#221c19',
        shoeUpper: '#cbd5e1',
        shoeSole: '#2dd4bf',
        chairSeat: '#2b3944',
        chairSeatTop: '#3a4b58',
        chairLeg: '#4e606e',
        muscleHex: '#fb7185',
        muscleCore: '#fdba74',
        trackColor: 'rgba(148, 163, 184, 0.45)',
        progressColor: '#2dd4bf',
        targetIdle: '#2dd4bf',
        targetHold: '#34d399',
        targetHalo: 'rgba(52, 211, 153, 0.34)',
        outline: null,
        ghostStroke: 'rgba(148, 163, 184, 0.36)',
      };
    case 'photophobia':
      return {
        backdropTop: '#2a2016',
        backdropBottom: '#1a130c',
        studioGlow: 'rgba(224, 159, 76, 0.14)',
        horizonLine: 'rgba(237, 224, 202, 0.13)',
        matFill: '#33261a',
        matEdge: 'rgba(224, 159, 76, 0.26)',
        shadowRgb: '12, 8, 4',
        skinBase: '#dfb089',
        skinShadow: '#b9835c',
        skinHighlight: '#edd0b0',
        topBase: '#4c3e32',
        topShadow: '#342a21',
        topHighlight: '#665344',
        bottomBase: '#2c231c',
        bottomShadow: '#1d1712',
        hair: '#261b14',
        shoeUpper: '#d6c3a8',
        shoeSole: '#e09f4c',
        chairSeat: '#463526',
        chairSeatTop: '#594431',
        chairLeg: '#6f5944',
        muscleHex: '#f59e0b',
        muscleCore: '#fde68a',
        trackColor: 'rgba(203, 181, 150, 0.42)',
        progressColor: '#e09f4c',
        targetIdle: '#e09f4c',
        targetHold: '#f5c882',
        targetHalo: 'rgba(245, 200, 130, 0.32)',
        outline: null,
        ghostStroke: 'rgba(203, 181, 150, 0.34)',
      };
    case 'high_contrast':
      return {
        backdropTop: '#0d0d0d',
        backdropBottom: '#000000',
        studioGlow: 'rgba(0, 240, 216, 0.10)',
        horizonLine: '#6b7280',
        matFill: '#141414',
        matEdge: '#ffffff',
        shadowRgb: '0, 0, 0',
        skinBase: '#f0c7a4',
        skinShadow: '#c79670',
        skinHighlight: '#ffe0c4',
        topBase: '#1e3a5f',
        topShadow: '#10243d',
        topHighlight: '#2b5080',
        bottomBase: '#1f2937',
        bottomShadow: '#0f172a',
        hair: '#111111',
        shoeUpper: '#ffffff',
        shoeSole: '#00f0d8',
        chairSeat: '#262626',
        chairSeatTop: '#404040',
        chairLeg: '#a3a3a3',
        muscleHex: '#ffe600',
        muscleCore: '#ffffff',
        trackColor: 'rgba(255, 255, 255, 0.55)',
        progressColor: '#00f0d8',
        targetIdle: '#00f0d8',
        targetHold: '#ffe600',
        targetHalo: 'rgba(255, 230, 0, 0.36)',
        outline: '#ffffff',
        ghostStroke: 'rgba(255, 255, 255, 0.5)',
      };
    case 'light':
    default:
      return {
        backdropTop: '#f8faf9',
        backdropBottom: '#e5ecea',
        studioGlow: 'rgba(13, 148, 136, 0.12)',
        horizonLine: 'rgba(17, 24, 28, 0.10)',
        matFill: '#d2e2de',
        matEdge: 'rgba(6, 90, 82, 0.22)',
        shadowRgb: '17, 24, 28',
        skinBase: '#e8b693',
        skinShadow: '#c78c68',
        skinHighlight: '#f7d5bc',
        topBase: '#1f4452',
        topShadow: '#132d37',
        topHighlight: '#326072',
        bottomBase: '#27323c',
        bottomShadow: '#171f26',
        hair: '#2a201b',
        shoeUpper: '#f8fafc',
        shoeSole: '#0d9488',
        chairSeat: '#8e9ca6',
        chairSeatTop: '#b0bcc4',
        chairLeg: '#46545e',
        muscleHex: '#f97316',
        muscleCore: '#fde047',
        trackColor: 'rgba(56, 68, 77, 0.30)',
        progressColor: '#0d9488',
        targetIdle: '#0d9488',
        targetHold: '#10b981',
        targetHalo: 'rgba(16, 185, 129, 0.28)',
        outline: null,
        ghostStroke: 'rgba(56, 68, 77, 0.28)',
      };
  }
}

export function minJerk(u: number): number {
  const t = Math.max(0, Math.min(1, u));
  return t * t * t * (10 + t * (-15 + 6 * t));
}

export function sampleAnimationCycle(
  elapsedS: number,
  concentricS: number,
  holdS: number,
  eccentricS: number,
): { phase: PreviewPhase; frac: number; phaseProgress: number; cycleIndex: number } {
  const conc = Math.max(0.6, concentricS);
  const hold = Math.max(0.3, holdS);
  const ecc = Math.max(0.6, eccentricS);
  const rest = 0.75;
  const cycle = conc + hold + ecc + rest;
  const safeElapsed = Math.max(0, elapsedS);
  const cycleIndex = Math.floor(safeElapsed / cycle);
  const t = safeElapsed % cycle;

  if (t < conc) {
    const u = t / conc;
    return { phase: 'ascending', frac: minJerk(u), phaseProgress: u, cycleIndex };
  }
  if (t < conc + hold) {
    const u = (t - conc) / hold;
    return { phase: 'holding', frac: 1, phaseProgress: u, cycleIndex };
  }
  if (t < conc + hold + ecc) {
    const u = (t - conc - hold) / ecc;
    return { phase: 'descending', frac: 1 - minJerk(u), phaseProgress: u, cycleIndex };
  }
  const u = (t - conc - hold - ecc) / rest;
  return { phase: 'rest', frac: 0, phaseProgress: u, cycleIndex };
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

const LOGICAL_W = 360;
const LOGICAL_H = 260;

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

const backdropCache = new Map<string, HTMLCanvasElement | OffscreenCanvas>();

function drawStudioBackdrop(
  ctx: CanvasRenderingContext2D,
  p: ScenePalette,
  floorY: number,
  matCx: number,
  matRx: number,
  showMat: boolean,
): void {
  const key = `${p.backdropTop}|${p.backdropBottom}|${floorY}|${matCx}|${matRx}|${showMat ? 1 : 0}`;
  let cached = backdropCache.get(key);
  if (!cached) {
    let surface: HTMLCanvasElement | OffscreenCanvas | null = null;
    if (typeof OffscreenCanvas !== 'undefined') {
      surface = new OffscreenCanvas(LOGICAL_W, LOGICAL_H);
    } else if (typeof document !== 'undefined') {
      const el = document.createElement('canvas');
      el.width = LOGICAL_W;
      el.height = LOGICAL_H;
      surface = el;
    }
    if (surface) {
      const bctx = surface.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
      if (bctx) {
        drawStudioBackdropDirect(bctx as CanvasRenderingContext2D, p, floorY, matCx, matRx, showMat);
        if (backdropCache.size >= 24) {
          backdropCache.clear();
        }
        backdropCache.set(key, surface);
        cached = surface;
      }
    }
  }
  if (cached) {
    ctx.drawImage(cached as CanvasImageSource, 0, 0, LOGICAL_W, LOGICAL_H);
    return;
  }
  drawStudioBackdropDirect(ctx, p, floorY, matCx, matRx, showMat);
}

function drawStudioBackdropDirect(
  ctx: CanvasRenderingContext2D,
  p: ScenePalette,
  floorY: number,
  matCx: number,
  matRx: number,
  showMat: boolean,
): void {
  const bgGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_H);
  bgGrad.addColorStop(0, p.backdropTop);
  bgGrad.addColorStop(1, p.backdropBottom);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  // Soft studio spotlight halo behind character
  const spot = ctx.createRadialGradient(matCx, floorY - 110, 14, matCx, floorY - 96, 184);
  spot.addColorStop(0, p.studioGlow);
  spot.addColorStop(0.55, 'rgba(13, 148, 136, 0.03)');
  spot.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  // Subtle architectural vertical calibration lines (Swiss biomechanics studio)
  ctx.save();
  ctx.strokeStyle = p.horizonLine;
  ctx.lineWidth = 0.85;
  ctx.globalAlpha = 0.42;
  for (let gx = 48; gx < LOGICAL_W - 24; gx += 44) {
    ctx.beginPath();
    ctx.moveTo(gx, 18);
    ctx.lineTo(gx, floorY - 1);
    ctx.stroke();
  }

  // Crisp studio horizon line + graduated floor scale ticks
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(20, floorY);
  ctx.lineTo(LOGICAL_W - 20, floorY);
  ctx.stroke();

  ctx.lineWidth = 1;
  for (let tx = 28; tx <= LOGICAL_W - 28; tx += 16) {
    const isMajor = (tx - 28) % 64 === 0;
    ctx.globalAlpha = isMajor ? 0.55 : 0.25;
    ctx.beginPath();
    ctx.moveTo(tx, floorY);
    ctx.lineTo(tx, floorY + (isMajor ? 6 : 3.5));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  if (showMat) {
    // Grounded perspective mat rim shadow
    ctx.beginPath();
    ctx.ellipse(matCx, floorY + 4.5, matRx + 2, 12.2, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${p.shadowRgb}, 0.14)`;
    ctx.fill();

    // Recessed studio exercise mat
    ctx.beginPath();
    ctx.ellipse(matCx, floorY + 2, matRx, 11, 0, 0, Math.PI * 2);
    ctx.fillStyle = p.matFill;
    ctx.fill();
    ctx.strokeStyle = p.matEdge;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Inner bevel & center alignment crossmark
    ctx.beginPath();
    ctx.ellipse(matCx, floorY + 1.5, matRx - 11, 7.2, 0, 0, Math.PI * 2);
    ctx.strokeStyle = p.matEdge;
    ctx.lineWidth = 0.85;
    ctx.globalAlpha = 0.58;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(matCx - 7, floorY + 1.5);
    ctx.lineTo(matCx + 7, floorY + 1.5);
    ctx.moveTo(matCx, floorY - 2);
    ctx.lineTo(matCx, floorY + 5);
    ctx.stroke();
  }
  ctx.restore();
}

function drawContactShadow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  p: ScenePalette,
  alpha = 0.22,
): void {
  ctx.save();
  const grad = ctx.createRadialGradient(cx, cy, rx * 0.1, cx, cy, rx);
  grad.addColorStop(0, `rgba(${p.shadowRgb}, ${alpha})`);
  grad.addColorStop(0.7, `rgba(${p.shadowRgb}, ${alpha * 0.42})`);
  grad.addColorStop(1, `rgba(${p.shadowRgb}, 0)`);
  ctx.translate(cx, cy);
  ctx.scale(1, ry / Math.max(1, rx));
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

function buildCapsulePath(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r1: number,
  r2: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const d = Math.hypot(dx, dy);
  ctx.beginPath();
  if (d <= Math.abs(r1 - r2) + 0.1) {
    ctx.arc(x1, y1, Math.max(r1, r2), 0, Math.PI * 2);
    return;
  }
  const ux = dx / d;
  const uy = dy / d;
  const cosA = Math.max(-0.98, Math.min(0.98, (r1 - r2) / d));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const nx1 = ux * cosA - uy * sinA;
  const ny1 = uy * cosA + ux * sinA;
  const nx2 = ux * cosA + uy * sinA;
  const ny2 = uy * cosA - ux * sinA;

  const a1Start = Math.atan2(ny2, nx2);
  const a1End = Math.atan2(ny1, nx1);
  const a2Start = Math.atan2(ny1, nx1);
  const a2End = Math.atan2(ny2, nx2);

  ctx.moveTo(x1 + r1 * nx1, y1 + r1 * ny1);
  ctx.lineTo(x2 + r2 * nx1, y2 + r2 * ny1);
  ctx.arc(x2, y2, r2, a2Start, a2End, true);
  ctx.lineTo(x1 + r1 * nx2, y1 + r1 * ny2);
  ctx.arc(x1, y1, r1, a1Start, a1End, true);
  ctx.closePath();
}

/**
 * Draws a sculpted tapered anatomical limb capsule with soft directional studio shading.
 */
function drawShadedLimb(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r1: number,
  r2: number,
  base: string,
  shadow: string,
  highlight: string,
  outline: string | null = null,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / len;
  const ny = dx / len;
  const rMid = (r1 + r2) * 0.5;
  const mx = (x1 + x2) * 0.5;
  const my = (y1 + y2) * 0.5;

  const grad = ctx.createLinearGradient(
    mx - nx * rMid,
    my - ny * rMid,
    mx + nx * rMid,
    my + ny * rMid,
  );
  grad.addColorStop(0, shadow);
  grad.addColorStop(0.38, base);
  grad.addColorStop(0.76, highlight);
  grad.addColorStop(1, base);

  ctx.save();
  buildCapsulePath(ctx, x1, y1, x2, y2, r1, r2);
  ctx.fillStyle = grad;
  ctx.fill();
  if (outline) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Layered anatomical muscle activation patch with delicate muscle-fiber striations
 * so engaged muscles read clearly with studio biomechanics illustration craft.
 */
function drawMuscleHighlight(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angleRad: number,
  intensity01: number,
  p: ScenePalette,
): void {
  const clamped = Math.max(0, Math.min(1, intensity01));
  const alpha = 0.24 + clamped * 0.56;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angleRad);
  ctx.scale(1, ry / Math.max(1, rx));

  const grad = ctx.createRadialGradient(0, 0, rx * 0.1, 0, 0, rx * 1.18);
  grad.addColorStop(0, p.muscleCore);
  grad.addColorStop(0.42, p.muscleHex);
  grad.addColorStop(1, 'rgba(249, 115, 22, 0)');

  ctx.globalAlpha = alpha;
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, rx * 1.18, 0, Math.PI * 2);
  ctx.fill();

  // Delicate aligned muscle-fiber striation lines
  ctx.strokeStyle = p.muscleCore;
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.1;
  ctx.globalAlpha = 0.2 + clamped * 0.42;
  for (const offset of [-0.36, 0, 0.36]) {
    ctx.beginPath();
    ctx.moveTo(offset * rx * 0.9, -rx * 0.62);
    ctx.quadraticCurveTo(offset * rx * 1.25, 0, offset * rx * 0.9, rx * 0.62);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTargetRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  isHold: boolean,
  p: ScenePalette,
  radius = 10,
): void {
  ctx.save();
  // Soft ambient halo
  ctx.beginPath();
  ctx.arc(cx, cy, isHold ? radius * 2.35 : radius * 1.5, 0, Math.PI * 2);
  ctx.fillStyle = isHold ? p.targetHalo : 'rgba(13, 148, 136, 0.12)';
  ctx.fill();

  // Machined concentric lock ring when holding at target
  if (isHold) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.62, 0, Math.PI * 2);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = p.targetHold;
    ctx.globalAlpha = 0.65;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  ctx.beginPath();
  ctx.arc(cx, cy, isHold ? radius * 1.08 : radius, 0, Math.PI * 2);
  ctx.fillStyle = isHold ? p.targetHold : 'rgba(255,255,255,0.12)';
  ctx.fill();
  ctx.lineWidth = isHold ? 2.6 : 2.1;
  ctx.strokeStyle = isHold ? p.targetHold : p.targetIdle;
  ctx.stroke();

  // Precision crosshair ticks on outer reticle rim
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = isHold ? p.targetHold : p.targetIdle;
  ctx.globalAlpha = 0.85;
  const rInner = radius * (isHold ? 1.12 : 1.05);
  const rOuter = radius * (isHold ? 1.42 : 1.32);
  for (const ang of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * rInner, cy + Math.sin(ang) * rInner);
    ctx.lineTo(cx + Math.cos(ang) * rOuter, cy + Math.sin(ang) * rOuter);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  ctx.beginPath();
  ctx.arc(cx, cy, isHold ? 3.5 : 2.8, 0, Math.PI * 2);
  ctx.fillStyle = isHold ? '#ffffff' : p.targetIdle;
  ctx.fill();
  ctx.restore();
}

function drawDirectionalChevron(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angleRad: number,
  p: ScenePalette,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRad);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.strokeStyle = p.progressColor;
  ctx.lineWidth = 2.2;
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  ctx.moveTo(-7, -5);
  ctx.lineTo(-1, 0);
  ctx.lineTo(-7, 5);
  ctx.stroke();

  ctx.lineWidth = 2.5;
  ctx.globalAlpha = 0.96;
  ctx.beginPath();
  ctx.moveTo(-0.5, -5);
  ctx.lineTo(5.5, 0);
  ctx.lineTo(-0.5, 5);
  ctx.stroke();
  ctx.restore();
}

/**
 * Machined Swiss optical goniometer arc where 0° = straight down, +90° = right.
 * Draws a translucent swept-angle fan, outer calibrated protractor ticks,
 * start anchor, glowing live comet tip, and target lock reticle.
 */
function drawMotionArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  goalDeg: number,
  frac: number,
  phase: PreviewPhase,
  p: ScenePalette,
): void {
  const toCanvasAngle = (deg: number) => Math.PI / 2 - degToRad(deg);
  const aStart = toCanvasAngle(startDeg);
  const aGoal = toCanvasAngle(goalDeg);
  const curDeg = startDeg + frac * (goalDeg - startDeg);
  const aCur = toCanvasAngle(curDeg);
  const anticlockwise = goalDeg >= startDeg;

  ctx.save();

  // Translucent swept-angle goniometer sector fan (live excursion feedback)
  if (frac > 0.03) {
    const fanGrad = ctx.createRadialGradient(cx, cy, radius * 0.18, cx, cy, radius);
    fanGrad.addColorStop(0, 'rgba(13, 148, 136, 0.02)');
    fanGrad.addColorStop(1, p.targetHalo);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius - 1.5, aStart, aCur, anticlockwise);
    ctx.closePath();
    ctx.fillStyle = fanGrad;
    ctx.globalAlpha = phase === 'holding' ? 0.56 : 0.36;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Calibrated outer protractor graduation ticks
  const span = Math.abs(goalDeg - startDeg);
  const tickCount = Math.max(7, Math.min(19, Math.round(span / 8) + 1));
  for (let i = 0; i < tickCount; i += 1) {
    const u = i / (tickCount - 1);
    const tDeg = startDeg + u * (goalDeg - startDeg);
    const tRad = degToRad(tDeg);
    const isMajor = i === 0 || i === tickCount - 1 || i % 3 === 0;
    const isActive = u <= frac + 0.01;
    const rIn = radius + 4;
    const rOut = radius + (isMajor ? 10.5 : 7.5);
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(tRad) * rIn, cy + Math.cos(tRad) * rIn);
    ctx.lineTo(cx + Math.sin(tRad) * rOut, cy + Math.cos(tRad) * rOut);
    ctx.strokeStyle = isActive ? p.progressColor : p.trackColor;
    ctx.lineWidth = isMajor ? 2.1 : 1.3;
    ctx.lineCap = 'round';
    ctx.globalAlpha = isActive ? 0.92 : 0.55;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Translucent lane guide
  ctx.setLineDash([4, 6]);
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = p.trackColor;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, aStart, aGoal, anticlockwise);
  ctx.stroke();
  ctx.setLineDash([]);

  // Start anchor dot
  const sRad = degToRad(startDeg);
  ctx.beginPath();
  ctx.arc(cx + Math.sin(sRad) * radius, cy + Math.cos(sRad) * radius, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = p.trackColor;
  ctx.fill();

  // Filled dual-stroke live progress arc + glowing comet point
  if (frac > 0.03) {
    ctx.lineWidth = 6.2;
    ctx.strokeStyle = p.targetHalo;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, aStart, aCur, anticlockwise);
    ctx.stroke();

    ctx.lineWidth = 3.2;
    ctx.strokeStyle = p.progressColor;
    ctx.globalAlpha = 0.95;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, aStart, aCur, anticlockwise);
    ctx.stroke();

    const cRad = degToRad(curDeg);
    const tipX = cx + Math.sin(cRad) * radius;
    const tipY = cy + Math.cos(cRad) * radius;
    ctx.beginPath();
    ctx.arc(tipX, tipY, 4.4, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = p.progressColor;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Sweeping directional arrow
  if (phase === 'ascending' || phase === 'descending') {
    const chevDeg = startDeg + (goalDeg - startDeg) * 0.52;
    const chevRad = degToRad(chevDeg);
    const chevR = radius + 19;
    const chevX = cx + Math.sin(chevRad) * chevR;
    const chevY = cy + Math.cos(chevRad) * chevR;
    let tangentAngle = Math.atan2(-Math.sin(chevRad), Math.cos(chevRad));
    if (goalDeg < startDeg) tangentAngle += Math.PI;
    if (phase === 'descending') tangentAngle += Math.PI;
    drawDirectionalChevron(ctx, chevX, chevY, tangentAngle, p);
  }

  const gRad = degToRad(goalDeg);
  drawTargetRing(
    ctx,
    cx + Math.sin(gRad) * radius,
    cy + Math.cos(gRad) * radius,
    phase === 'holding' || frac >= 0.94,
    p,
  );
  ctx.restore();
}

function drawStudioSneakerSide(
  ctx: CanvasRenderingContext2D,
  ankleX: number,
  ankleY: number,
  angleRad: number,
  p: ScenePalette,
): void {
  ctx.save();
  ctx.translate(ankleX, ankleY);
  ctx.rotate(angleRad);
  // Sole
  ctx.beginPath();
  ctx.moveTo(-6, 5);
  ctx.lineTo(17, 5);
  ctx.quadraticCurveTo(21, 5, 20, 8.5);
  ctx.lineTo(-6.5, 8.5);
  ctx.quadraticCurveTo(-8.5, 8.5, -8, 6.2);
  ctx.closePath();
  ctx.fillStyle = p.shoeSole;
  ctx.fill();

  // Upper
  ctx.beginPath();
  ctx.moveTo(-6, 5.2);
  ctx.lineTo(-5.5, -2.5);
  ctx.lineTo(3, -3.5);
  ctx.quadraticCurveTo(9, 1, 16, 1.5);
  ctx.quadraticCurveTo(20, 2, 19.5, 5.2);
  ctx.closePath();
  ctx.fillStyle = p.shoeUpper;
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.restore();
}

function drawStudioSneakerFront(
  ctx: CanvasRenderingContext2D,
  fx: number,
  fy: number,
  p: ScenePalette,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(fx, fy + 2, 9.5, 3.8, 0, 0, Math.PI * 2);
  ctx.fillStyle = p.shoeSole;
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(fx, fy - 0.5, 8.8, 4.4, 0, Math.PI, Math.PI * 2);
  ctx.lineTo(fx + 8.5, fy + 1);
  ctx.lineTo(fx - 8.5, fy + 1);
  ctx.closePath();
  ctx.fillStyle = p.shoeUpper;
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.restore();
}

function drawSculptedHeadFront(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  p: ScenePalette,
): void {
  ctx.save();
  // Ears
  ctx.fillStyle = p.skinShadow;
  ctx.beginPath();
  ctx.ellipse(cx - 13, cy + 1, 2.8, 4.5, 0, 0, Math.PI * 2);
  ctx.ellipse(cx + 13, cy + 1, 2.8, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Hair back cap
  ctx.fillStyle = p.hair;
  ctx.beginPath();
  ctx.ellipse(cx, cy - 3.5, 14.5, 14.8, 0, Math.PI * 0.92, Math.PI * 2.08);
  ctx.fill();

  // Face oval with soft jaw taper
  const faceGrad = ctx.createLinearGradient(cx - 12, cy - 12, cx + 13, cy + 14);
  faceGrad.addColorStop(0, p.skinHighlight);
  faceGrad.addColorStop(0.55, p.skinBase);
  faceGrad.addColorStop(1, p.skinShadow);
  ctx.fillStyle = faceGrad;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 13);
  ctx.bezierCurveTo(cx + 13.5, cy - 13, cx + 13.8, cy + 2, cx + 10.2, cy + 10.5);
  ctx.bezierCurveTo(cx + 6.5, cy + 17.5, cx - 6.5, cy + 17.5, cx - 10.2, cy + 10.5);
  ctx.bezierCurveTo(cx - 13.8, cy + 2, cx - 13.5, cy - 13, cx, cy - 13);
  ctx.closePath();
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Clean athletic hair sweep across forehead
  ctx.fillStyle = p.hair;
  ctx.beginPath();
  ctx.moveTo(cx - 13.5, cy - 3);
  ctx.quadraticCurveTo(cx - 12, cy - 17, cx, cy - 17.5);
  ctx.quadraticCurveTo(cx + 13.5, cy - 16.5, cx + 13.8, cy - 3.5);
  ctx.quadraticCurveTo(cx + 6, cy - 10.5, cx - 2, cy - 9.5);
  ctx.quadraticCurveTo(cx - 8.5, cy - 9, cx - 13.5, cy - 3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawSculptedHeadSide(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  p: ScenePalette,
  scale = 1,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // Clean side-profile face + nose bridge + jaw
  const grad = ctx.createLinearGradient(-10, -14, 15, 14);
  grad.addColorStop(0, p.skinShadow);
  grad.addColorStop(0.55, p.skinBase);
  grad.addColorStop(1, p.skinHighlight);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -15);
  ctx.bezierCurveTo(10, -15, 14, -7, 13.2, -1);
  ctx.lineTo(16.2, 4.5); // subtle nose profile
  ctx.lineTo(13.2, 6.2);
  ctx.lineTo(13.5, 10.5);
  ctx.bezierCurveTo(13, 15.8, 7.5, 17, 1.5, 15.5);
  ctx.bezierCurveTo(-10, 14, -14, 4, -13, -5.5);
  ctx.bezierCurveTo(-12.5, -12, -6.5, -15, 0, -15);
  ctx.closePath();
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.4 / scale;
    ctx.stroke();
  }

  // Hair cap
  ctx.fillStyle = p.hair;
  ctx.beginPath();
  ctx.moveTo(-13.2, -1.5);
  ctx.bezierCurveTo(-14.5, -12.5, -7, -18.5, 3.5, -17.5);
  ctx.bezierCurveTo(11.5, -17, 14.5, -10.5, 13.5, -4.2);
  ctx.bezierCurveTo(7.5, -9, 2.5, -8.8, -1.5, -4.8);
  ctx.bezierCurveTo(-3.8, -2, -5.5, 5, -11.5, 7.8);
  ctx.quadraticCurveTo(-14, 4, -13.2, -1.5);
  ctx.closePath();
  ctx.fill();

  // Subtle ear
  ctx.fillStyle = p.skinShadow;
  ctx.beginPath();
  ctx.ellipse(-2.5, 2.2, 2.6, 4.2, -0.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawAthleticTankTorsoFront(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  hipY: number,
  p: ScenePalette,
): void {
  ctx.save();
  // Bare neck
  drawShadedLimb(ctx, cx, topY - 18, cx, topY + 2, 6.2, 7.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);

  // Subtle bare shoulder caps (tank top exposes deltoids cleanly!)
  ctx.fillStyle = p.skinBase;
  ctx.beginPath();
  ctx.ellipse(cx - 24, topY + 7, 9, 8.5, -0.25, 0, Math.PI * 2);
  ctx.ellipse(cx + 24, topY + 7, 9, 8.5, 0.25, 0, Math.PI * 2);
  ctx.fill();

  // Athletic shorts/pelvis
  const bottomGrad = ctx.createLinearGradient(cx - 22, hipY - 16, cx + 22, hipY + 18);
  bottomGrad.addColorStop(0, p.bottomShadow);
  bottomGrad.addColorStop(0.55, p.bottomBase);
  bottomGrad.addColorStop(1, p.bottomShadow);
  ctx.fillStyle = bottomGrad;
  ctx.beginPath();
  ctx.moveTo(cx - 19, hipY - 14);
  ctx.lineTo(cx + 19, hipY - 14);
  ctx.quadraticCurveTo(cx + 24, hipY, cx + 23, hipY + 14);
  ctx.lineTo(cx + 4, hipY + 14);
  ctx.lineTo(cx, hipY + 2);
  ctx.lineTo(cx - 4, hipY + 14);
  ctx.lineTo(cx - 23, hipY + 14);
  ctx.quadraticCurveTo(cx - 24, hipY, cx - 19, hipY - 14);
  ctx.closePath();
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Fitted athletic tank top
  const topGrad = ctx.createLinearGradient(cx - 24, topY, cx + 24, hipY - 12);
  topGrad.addColorStop(0, p.topShadow);
  topGrad.addColorStop(0.45, p.topBase);
  topGrad.addColorStop(0.75, p.topHighlight);
  topGrad.addColorStop(1, p.topShadow);
  ctx.fillStyle = topGrad;
  ctx.beginPath();
  ctx.moveTo(cx - 19, topY + 2);
  ctx.lineTo(cx - 12, topY - 1);
  ctx.quadraticCurveTo(cx, topY + 9, cx + 12, topY - 1);
  ctx.lineTo(cx + 19, topY + 2);
  ctx.quadraticCurveTo(cx + 25, topY + 16, cx + 19, topY + 34);
  ctx.lineTo(cx + 20, hipY - 11);
  ctx.lineTo(cx - 20, hipY - 11);
  ctx.lineTo(cx - 19, topY + 34);
  ctx.quadraticCurveTo(cx - 25, topY + 16, cx - 19, topY + 2);
  ctx.closePath();
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Subtle athletic collar trim & center contour seam
  ctx.strokeStyle = p.topHighlight;
  ctx.lineWidth = 1.4;
  ctx.globalAlpha = 0.65;
  ctx.beginPath();
  ctx.moveTo(cx - 12, topY - 1);
  ctx.quadraticCurveTo(cx, topY + 9, cx + 12, topY - 1);
  ctx.stroke();
  ctx.lineWidth = 0.9;
  ctx.globalAlpha = 0.35;
  ctx.beginPath();
  ctx.moveTo(cx, topY + 12);
  ctx.lineTo(cx, hipY - 15);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Subtle waist band accent line
  ctx.fillStyle = p.progressColor;
  ctx.globalAlpha = 0.65;
  ctx.fillRect(cx - 19, hipY - 13, 38, 2.5);
  ctx.restore();
}

function drawAthleticTorsoSide(
  ctx: CanvasRenderingContext2D,
  hipX: number,
  hipY: number,
  shX: number,
  shY: number,
  p: ScenePalette,
): void {
  const dx = shX - hipX;
  const dy = shY - hipY;
  const len = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx) + Math.PI / 2;

  ctx.save();
  ctx.translate(hipX, hipY);
  ctx.rotate(angle);

  // Athletic shorts hip block
  const bGrad = ctx.createLinearGradient(-15, -16, 15, 16);
  bGrad.addColorStop(0, p.bottomShadow);
  bGrad.addColorStop(0.6, p.bottomBase);
  bGrad.addColorStop(1, p.bottomShadow);
  ctx.fillStyle = bGrad;
  drawRoundedRectPath(ctx, -14.5, -13, 29, 25, 11);
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Fitted athletic tank top angled along spine
  const tGrad = ctx.createLinearGradient(-16, -len, 16, 0);
  tGrad.addColorStop(0, p.topShadow);
  tGrad.addColorStop(0.45, p.topBase);
  tGrad.addColorStop(0.8, p.topHighlight);
  tGrad.addColorStop(1, p.topShadow);
  ctx.fillStyle = tGrad;
  ctx.beginPath();
  ctx.moveTo(-12.5, -10);
  ctx.quadraticCurveTo(-15.5, -len * 0.48, -14.5, -len + 3);
  ctx.quadraticCurveTo(-13, -len - 7, 0, -len - 7.5);
  ctx.quadraticCurveTo(14.5, -len - 6, 15.5, -len + 6);
  ctx.quadraticCurveTo(17.5, -len * 0.56, 13.2, -10);
  ctx.closePath();
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Waist trim accent
  ctx.fillStyle = p.progressColor;
  ctx.globalAlpha = 0.55;
  ctx.fillRect(-13, -12, 26, 2.5);
  ctx.restore();
}

function drawStudioChairSide(
  ctx: CanvasRenderingContext2D,
  seatLeft: number,
  seatRight: number,
  seatY: number,
  backTopY: number,
  floorY: number,
  p: ScenePalette,
): void {
  const midX = (seatLeft + seatRight) * 0.5;
  ctx.save();
  drawContactShadow(ctx, midX + 5, floorY + 2, (seatRight - seatLeft) * 0.72, 7.5, p, 0.2);

  // Back legs
  ctx.strokeStyle = p.chairLeg;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(seatLeft + 10, seatY + 7);
  ctx.lineTo(seatLeft + 3, floorY);
  ctx.moveTo(seatRight - 10, seatY + 7);
  ctx.lineTo(seatRight - 4, floorY);
  ctx.stroke();

  // Horizontal cross brace
  ctx.lineWidth = 2.8;
  ctx.globalAlpha = 0.75;
  ctx.beginPath();
  ctx.moveTo(seatLeft + 7, floorY - 22);
  ctx.lineTo(seatRight - 7, floorY - 22);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Contoured backrest
  ctx.strokeStyle = p.chairSeat;
  ctx.lineWidth = 9.5;
  ctx.beginPath();
  ctx.moveTo(seatLeft + 9, seatY + 2);
  ctx.quadraticCurveTo(seatLeft - 1, (seatY + backTopY) * 0.5, seatLeft + 3, backTopY);
  ctx.stroke();
  ctx.strokeStyle = p.chairSeatTop;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(seatLeft + 12, seatY);
  ctx.quadraticCurveTo(seatLeft + 2, (seatY + backTopY) * 0.5, seatLeft + 6, backTopY + 2);
  ctx.stroke();

  // Cushioned seat pan
  drawRoundedRectPath(ctx, seatLeft, seatY - 5, seatRight - seatLeft, 13, 6.5);
  ctx.fillStyle = p.chairSeat;
  ctx.fill();
  drawRoundedRectPath(ctx, seatLeft + 2, seatY - 5, seatRight - seatLeft - 4, 6, 3);
  ctx.fillStyle = p.chairSeatTop;
  ctx.fill();
  if (p.outline) {
    drawRoundedRectPath(ctx, seatLeft, seatY - 5, seatRight - seatLeft, 13, 6.5);
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.restore();
}

function drawSupportChairBack(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  floorY: number,
  p: ScenePalette,
): void {
  ctx.save();
  drawContactShadow(ctx, x, floorY + 2, 26, 6, p, 0.16);
  ctx.strokeStyle = p.chairLeg;
  ctx.lineWidth = 4.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - 14, topY + 10);
  ctx.lineTo(x - 17, floorY);
  ctx.moveTo(x + 14, topY + 10);
  ctx.lineTo(x + 17, floorY);
  ctx.stroke();

  drawRoundedRectPath(ctx, x - 20, topY, 40, 12, 6);
  ctx.fillStyle = p.chairSeat;
  ctx.fill();
  drawRoundedRectPath(ctx, x - 18, topY + 1, 36, 4.5, 2.5);
  ctx.fillStyle = p.chairSeatTop;
  ctx.fill();
  if (p.outline) {
    drawRoundedRectPath(ctx, x - 20, topY, 40, 12, 6);
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.3;
    ctx.stroke();
  }
  ctx.restore();
}

function drawHandCloseUpBase(
  ctx: CanvasRenderingContext2D,
  palmCx: number,
  p: ScenePalette,
): void {
  // Subtle forearm cuff entering frame bottom
  drawShadedLimb(ctx, palmCx, 210, palmCx, 258, 26, 23, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
  ctx.fillStyle = p.topBase;
  drawRoundedRectPath(ctx, palmCx - 29, 236, 58, 26, 8);
  ctx.fill();
  ctx.fillStyle = p.progressColor;
  ctx.fillRect(palmCx - 29, 236, 58, 3.5);

  // Sculpted palm silhouette
  const palmGrad = ctx.createLinearGradient(palmCx - 38, 125, palmCx + 42, 215);
  palmGrad.addColorStop(0, p.skinShadow);
  palmGrad.addColorStop(0.45, p.skinBase);
  palmGrad.addColorStop(0.85, p.skinHighlight);
  palmGrad.addColorStop(1, p.skinShadow);
  ctx.fillStyle = palmGrad;
  ctx.beginPath();
  ctx.moveTo(palmCx - 34, 146);
  ctx.bezierCurveTo(palmCx - 28, 126, palmCx + 24, 125, palmCx + 38, 146);
  ctx.bezierCurveTo(palmCx + 47, 162, palmCx + 43, 196, palmCx + 26, 212);
  ctx.bezierCurveTo(palmCx + 12, 222, palmCx - 18, 222, palmCx - 31, 208);
  ctx.bezierCurveTo(palmCx - 43, 194, palmCx - 42, 162, palmCx - 34, 146);
  ctx.closePath();
  ctx.fill();
  if (p.outline) {
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Subtle anatomical palm creases
  ctx.save();
  ctx.strokeStyle = p.skinShadow;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  ctx.moveTo(palmCx - 24, 152);
  ctx.quadraticCurveTo(palmCx + 2, 148, palmCx + 28, 158);
  ctx.moveTo(palmCx - 22, 174);
  ctx.quadraticCurveTo(palmCx - 4, 178, palmCx + 6, 204);
  ctx.stroke();
  ctx.restore();
}

function drawHandCapsuleSegment(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r1: number,
  r2: number,
  p: ScenePalette,
  drawNail = false,
): void {
  drawShadedLimb(ctx, x1, y1, x2, y2, r1, r2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
  if (drawNail) {
    ctx.save();
    ctx.fillStyle = p.skinHighlight;
    ctx.globalAlpha = 0.65;
    ctx.beginPath();
    ctx.arc(x2, y2, Math.max(2, r2 * 0.48), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export interface RenderExerciseSceneOptions {
  kind: PreviewMotionKind;
  frac: number;
  phase: PreviewPhase;
  cycleIndex?: number;
  theme: AnimationTheme;
  width: number;
  height: number;
  showGuides?: boolean;
}

/**
 * Renders one frame of a clean, 30-Day-Workout-style studio exercise animation
 * onto a Canvas2D context scaled to arbitrary pixel dimensions.
 */
export function renderExerciseScene(
  ctx: CanvasRenderingContext2D,
  opts: RenderExerciseSceneOptions,
): void {
  const {
    kind,
    frac: rawFrac,
    phase,
    cycleIndex = 0,
    theme,
    width,
    height,
    showGuides = true,
  } = opts;
  const frac = Math.max(0, Math.min(1, rawFrac));
  const p = getScenePalette(theme);
  const isHold = phase === 'holding' || frac >= 0.94;
  const muscleIntensity = 0.25 + frac * 0.75;

  ctx.save();
  // Cover-fit logical 360x260 scene centered without distortion
  const scale = Math.min(width / LOGICAL_W, height / LOGICAL_H);
  const offsetX = (width - LOGICAL_W * scale) * 0.5;
  const offsetY = (height - LOGICAL_H * scale) * 0.5;

  // Fill full canvas background first so letterbox seams never show
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, p.backdropTop);
  bg.addColorStop(1, p.backdropBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  const floorY = 232;

  switch (kind) {
    case 'shoulder_abduction': {
      const cx = 148;
      const sx = cx + 27;
      const sy = 89;
      const startDeg = 12;
      const goalDeg = 112;
      const upperDeg = startDeg + frac * (goalDeg - startDeg);
      const foreDeg = upperDeg + 10 - frac * 6;
      const upperLen = 38;
      const foreLen = 34;
      const ex = sx + Math.sin(degToRad(upperDeg)) * upperLen;
      const ey = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const wx = ex + Math.sin(degToRad(foreDeg)) * foreLen;
      const wy = ey + Math.cos(degToRad(foreDeg)) * foreLen;

      drawStudioBackdrop(ctx, p, floorY, cx, 78, true);
      drawContactShadow(ctx, cx, floorY + 2, 50, 7, p, 0.2);

      if (showGuides) {
        drawMotionArc(ctx, sx, sy, upperLen + foreLen + 2, startDeg, goalDeg, frac, phase, p);
      }

      // Standing legs (shorts -> knees -> calves -> sneakers)
      drawShadedLimb(ctx, cx - 12, 158, cx - 15, 194, 11, 8.2, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, cx - 15, 194, cx - 17, 229, 7.6, 5.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerFront(ctx, cx - 19, 229, p);

      drawShadedLimb(ctx, cx + 12, 158, cx + 15, 194, 11, 8.2, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, cx + 15, 194, cx + 17, 229, 7.6, 5.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerFront(ctx, cx + 19, 229, p);

      // Resting left arm
      drawShadedLimb(ctx, cx - 27, 89, cx - 35, 126, 8.2, 6.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, cx - 35, 126, cx - 37, 159, 6.0, 4.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      ctx.fillStyle = p.skinBase;
      ctx.beginPath();
      ctx.arc(cx - 37, 161, 5, 0, Math.PI * 2);
      ctx.fill();

      drawAthleticTankTorsoFront(ctx, cx, 82, 150, p);
      drawSculptedHeadFront(ctx, cx, 50, p);

      // Working right arm
      drawShadedLimb(ctx, sx, sy, ex, ey, 8.8, 6.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, ex, ey, wx, wy, 6.4, 4.7, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      ctx.fillStyle = p.skinHighlight;
      ctx.beginPath();
      ctx.arc(wx, wy, 5.4, 0, Math.PI * 2);
      ctx.fill();

      // Highlight Lateral Deltoid
      drawMuscleHighlight(ctx, sx + 2, sy + 2, 14, 17, degToRad(-upperDeg * 0.2), muscleIntensity, p);
      break;
    }

    case 'shoulder_flexion': {
      const cx = 136;
      const sx = cx + 4;
      const sy = 90;
      const startDeg = 8;
      const goalDeg = 124;
      const upperDeg = startDeg + frac * (goalDeg - startDeg);
      const foreDeg = upperDeg + 10 - frac * 6;
      const upperLen = 38;
      const foreLen = 34;
      const ex = sx + Math.sin(degToRad(upperDeg)) * upperLen;
      const ey = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const wx = ex + Math.sin(degToRad(foreDeg)) * foreLen;
      const wy = ey + Math.cos(degToRad(foreDeg)) * foreLen;

      drawStudioBackdrop(ctx, p, floorY, cx + 10, 68, true);
      drawContactShadow(ctx, cx + 4, floorY + 2, 42, 7, p, 0.2);

      if (showGuides) {
        drawMotionArc(ctx, sx, sy, upperLen + foreLen + 2, startDeg, goalDeg, frac, phase, p);
      }

      // Back leg slightly darker for 3D depth
      drawShadedLimb(ctx, cx - 3, 157, cx - 7, 194, 10, 7.6, p.bottomShadow, p.bottomShadow, p.bottomBase);
      drawShadedLimb(ctx, cx - 7, 194, cx - 10, 228, 7.2, 5.0, p.skinShadow, p.skinShadow, p.skinBase);
      drawStudioSneakerSide(ctx, cx - 10, 224, 0, p);

      // Front leg
      drawShadedLimb(ctx, cx + 2, 157, cx + 5, 194, 11.2, 8.2, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, cx + 5, 194, cx + 3, 228, 7.8, 5.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerSide(ctx, cx + 3, 224, 0, p);

      // Neck & torso
      drawShadedLimb(ctx, cx + 1, 66, cx + 1, 86, 6.2, 7.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawAthleticTorsoSide(ctx, cx, 150, cx + 1, 86, p);
      drawSculptedHeadSide(ctx, cx + 2, 49, p, 1);

      // Working arm lifting forward
      drawShadedLimb(ctx, sx, sy, ex, ey, 8.8, 6.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, ex, ey, wx, wy, 6.4, 4.7, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      ctx.fillStyle = p.skinHighlight;
      ctx.beginPath();
      ctx.arc(wx, wy, 5.3, 0, Math.PI * 2);
      ctx.fill();

      // Highlight Anterior Deltoid
      drawMuscleHighlight(ctx, sx + 5, sy + 2, 13.5, 16, degToRad(-upperDeg * 0.25), muscleIntensity, p);
      break;
    }

    case 'bilateral_arm_raise': {
      const cx = 180;
      const lsx = cx - 27;
      const rsx = cx + 27;
      const sy = 89;
      const startDeg = 12;
      const goalDeg = 110;
      const upperDeg = startDeg + frac * (goalDeg - startDeg);
      const foreDeg = upperDeg + 8 - frac * 5;
      const upperLen = 36;
      const foreLen = 33;
      const reach = upperLen + foreLen + 2;

      const lex = lsx - Math.sin(degToRad(upperDeg)) * upperLen;
      const ley = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const lwx = lex - Math.sin(degToRad(foreDeg)) * foreLen;
      const lwy = ley + Math.cos(degToRad(foreDeg)) * foreLen;

      const rex = rsx + Math.sin(degToRad(upperDeg)) * upperLen;
      const rey = sy + Math.cos(degToRad(upperDeg)) * upperLen;
      const rwx = rex + Math.sin(degToRad(foreDeg)) * foreLen;
      const rwy = rey + Math.cos(degToRad(foreDeg)) * foreLen;

      drawStudioBackdrop(ctx, p, floorY, cx, 86, true);
      drawContactShadow(ctx, cx, floorY + 2, 54, 7.5, p, 0.2);

      if (showGuides) {
        drawMotionArc(ctx, lsx, sy, reach, -startDeg, -goalDeg, frac, phase, p);
        drawMotionArc(ctx, rsx, sy, reach, startDeg, goalDeg, frac, phase, p);
        // Horizontal symmetry guide between targets
        const lgx = lsx - Math.sin(degToRad(goalDeg)) * reach;
        const rgx = rsx + Math.sin(degToRad(goalDeg)) * reach;
        const gy = sy + Math.cos(degToRad(goalDeg)) * reach;
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = p.progressColor;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = isHold ? 0.72 : 0.3;
        ctx.beginPath();
        ctx.moveTo(lgx + 14, gy);
        ctx.lineTo(rgx - 14, gy);
        ctx.stroke();
        ctx.restore();
      }

      drawShadedLimb(ctx, cx - 12, 158, cx - 15, 194, 11, 8.2, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, cx - 15, 194, cx - 17, 229, 7.6, 5.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerFront(ctx, cx - 19, 229, p);

      drawShadedLimb(ctx, cx + 12, 158, cx + 15, 194, 11, 8.2, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, cx + 15, 194, cx + 17, 229, 7.6, 5.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerFront(ctx, cx + 19, 229, p);

      drawAthleticTankTorsoFront(ctx, cx, 82, 150, p);
      drawSculptedHeadFront(ctx, cx, 50, p);

      drawShadedLimb(ctx, lsx, sy, lex, ley, 8.5, 6.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, lex, ley, lwx, lwy, 6.2, 4.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      ctx.fillStyle = p.skinHighlight;
      ctx.beginPath();
      ctx.arc(lwx, lwy, 5.2, 0, Math.PI * 2);
      ctx.fill();

      drawShadedLimb(ctx, rsx, sy, rex, rey, 8.5, 6.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, rex, rey, rwx, rwy, 6.2, 4.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      ctx.fillStyle = p.skinHighlight;
      ctx.beginPath();
      ctx.arc(rwx, rwy, 5.2, 0, Math.PI * 2);
      ctx.fill();

      drawMuscleHighlight(ctx, lsx - 2, sy + 2, 13, 16, degToRad(upperDeg * 0.2), muscleIntensity, p);
      drawMuscleHighlight(ctx, rsx + 2, sy + 2, 13, 16, degToRad(-upperDeg * 0.2), muscleIntensity, p);
      break;
    }

    case 'forward_reach': {
      const seatY = 162;
      const hipX = 122;
      const shX = 124;
      const shY = 98;
      const upperDeg = 18 + frac * 70;
      const foreDeg = 82 + frac * 12;
      const upperLen = 38;
      const foreLen = 37;
      const ex = shX + Math.sin(degToRad(upperDeg)) * upperLen;
      const ey = shY + Math.cos(degToRad(upperDeg)) * upperLen;
      const wx = ex + Math.sin(degToRad(foreDeg)) * foreLen;
      const wy = ey + Math.cos(degToRad(foreDeg)) * foreLen;

      const sWx = shX + Math.sin(degToRad(18)) * upperLen + Math.sin(degToRad(82)) * foreLen;
      const sWy = shY + Math.cos(degToRad(18)) * upperLen + Math.cos(degToRad(82)) * foreLen;
      const gWx = shX + Math.sin(degToRad(88)) * upperLen + Math.sin(degToRad(94)) * foreLen;
      const gWy = shY + Math.cos(degToRad(88)) * upperLen + Math.cos(degToRad(94)) * foreLen;

      drawStudioBackdrop(ctx, p, floorY, 152, 92, true);
      drawStudioChairSide(ctx, 84, 168, seatY, 88, floorY, p);

      if (showGuides) {
        ctx.save();
        ctx.setLineDash([5, 7]);
        ctx.strokeStyle = p.trackColor;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(sWx, sWy);
        ctx.quadraticCurveTo((sWx + gWx) * 0.5 + 8, Math.min(sWy, gWy) + 10, gWx, gWy);
        ctx.stroke();
        ctx.setLineDash([]);

        // Live filled trajectory progress stroke along quadratic path
        if (frac > 0.03) {
          const cpx = (sWx + gWx) * 0.5 + 8;
          const cpy = Math.min(sWy, gWy) + 10;
          ctx.strokeStyle = p.progressColor;
          ctx.lineWidth = 3.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(sWx, sWy);
          const steps = 12;
          const maxStep = Math.max(1, Math.round(steps * frac));
          for (let i = 1; i <= maxStep; i += 1) {
            const t = (i / steps);
            const omt = 1 - t;
            const px = omt * omt * sWx + 2 * omt * t * cpx + t * t * gWx;
            const py = omt * omt * sWy + 2 * omt * t * cpy + t * t * gWy;
            ctx.lineTo(px, py);
          }
          ctx.stroke();
        }

        if (phase === 'ascending' || phase === 'descending') {
          const ang = Math.atan2(gWy - sWy, gWx - sWx) + (phase === 'descending' ? Math.PI : 0);
          drawDirectionalChevron(ctx, (sWx + gWx) * 0.5, (sWy + gWy) * 0.5 - 12, ang, p);
        }
        drawTargetRing(ctx, gWx, gWy, isHold, p);
        ctx.restore();
      }

      // Seated lower body
      drawShadedLimb(ctx, hipX, seatY - 9, 178, seatY - 8, 12.2, 9.2, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, 178, seatY - 8, 181, floorY - 6, 8.2, 5.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerSide(ctx, 181, floorY - 8, 0, p);

      drawShadedLimb(ctx, shX, 74, shX, 94, 6.2, 7.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawAthleticTorsoSide(ctx, hipX, seatY - 9, shX, shY, p);
      drawSculptedHeadSide(ctx, shX + 2, 55, p, 1);

      drawShadedLimb(ctx, shX + 3, shY + 3, ex, ey, 8.6, 6.5, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, ex, ey, wx, wy, 6.3, 4.7, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      ctx.fillStyle = p.skinHighlight;
      ctx.beginPath();
      ctx.arc(wx, wy, 5.5, 0, Math.PI * 2);
      ctx.fill();

      drawMuscleHighlight(ctx, shX + 7, shY + 4, 14, 16, 0.25, muscleIntensity, p);
      drawMuscleHighlight(ctx, (shX + ex) * 0.5, (shY + ey) * 0.5, 13, 8, Math.atan2(ey - shY, ex - shX), muscleIntensity * 0.72, p);
      break;
    }

    case 'cervical_chin_tuck': {
      const shiftX = -frac * 28;
      const liftY = -frac * 4;
      const targetEarX = 166;
      const targetEarY = 92;

      drawStudioBackdrop(ctx, p, floorY, 174, 92, false);
      drawContactShadow(ctx, 172, floorY + 2, 82, 7, p, 0.16);

      // Chair upper backrest
      ctx.save();
      ctx.strokeStyle = p.chairSeat;
      ctx.lineWidth = 14;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(108, floorY);
      ctx.lineTo(116, 126);
      ctx.stroke();
      ctx.restore();

      if (showGuides) {
        // Ear-over-shoulder plumb line
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = p.progressColor;
        ctx.lineWidth = 1.8;
        ctx.globalAlpha = isHold ? 0.72 : 0.36;
        ctx.beginPath();
        ctx.moveTo(targetEarX, 34);
        ctx.lineTo(targetEarX, 224);
        ctx.stroke();
        ctx.setLineDash([]);

        // Horizontal eye-level sightline + live retraction progress track
        ctx.strokeStyle = p.trackColor;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(222, targetEarY + 6);
        ctx.lineTo(310, targetEarY + 6);
        ctx.stroke();

        // Live filled retraction indicator bar between start & retracted ear position
        if (frac > 0.03) {
          ctx.strokeStyle = p.progressColor;
          ctx.lineWidth = 3.4;
          ctx.lineCap = 'round';
          ctx.globalAlpha = 0.92;
          ctx.beginPath();
          ctx.moveTo(198, targetEarY + 2);
          ctx.lineTo(198 + shiftX, targetEarY + 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Retraction chevron arrow
        if (phase === 'ascending' || phase === 'descending') {
          drawDirectionalChevron(
            ctx,
            262,
            targetEarY + 6,
            phase === 'ascending' ? Math.PI : 0,
            p,
          );
        }

        // Ghost of starting forward-head position
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = p.ghostStroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(198, 94, 24, 28, 0.08, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Upper torso & shoulders (seated side close-up)
      const upperGrad = ctx.createLinearGradient(125, 148, 220, 232);
      upperGrad.addColorStop(0, p.topShadow);
      upperGrad.addColorStop(0.45, p.topBase);
      upperGrad.addColorStop(0.8, p.topHighlight);
      upperGrad.addColorStop(1, p.topShadow);
      ctx.fillStyle = upperGrad;
      ctx.beginPath();
      ctx.moveTo(132, floorY);
      ctx.lineTo(132, 168);
      ctx.quadraticCurveTo(136, 146, 164, 148);
      ctx.quadraticCurveTo(202, 152, 214, 180);
      ctx.lineTo(222, floorY);
      ctx.closePath();
      ctx.fill();
      if (p.outline) {
        ctx.strokeStyle = p.outline;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Sculpted bare shoulder cap
      ctx.fillStyle = p.skinBase;
      ctx.beginPath();
      ctx.ellipse(166, 184, 22, 26, -0.05, 0, Math.PI * 2);
      ctx.fill();

      // Active cervical neck column
      drawShadedLimb(
        ctx,
        162,
        156,
        192 + shiftX,
        112 + liftY,
        13.5,
        11.8,
        p.skinBase,
        p.skinShadow,
        p.skinHighlight,
        p.outline,
      );

      // Deep neck flexor / upper-back muscle highlight
      drawMuscleHighlight(ctx, 165 + shiftX * 0.25, 134, 14, 24, -0.1, muscleIntensity, p);

      // Large sculpted side-profile head moving horizontally straight back
      drawSculptedHeadSide(ctx, 198 + shiftX, 92 + liftY, p, 1.9);

      if (showGuides) {
        drawTargetRing(ctx, targetEarX, targetEarY, isHold, p, 8.5);
      }
      break;
    }

    case 'thumb_opposition': {
      const palmCx = 188;
      drawStudioBackdrop(ctx, p, floorY + 12, palmCx, 90, false);

      // Cycle cleanly across Index (0), Middle (1), Ring (2), Pinky (3)
      const targetIdx = ((cycleIndex % 4) + 4) % 4;
      const fingers = [
        { mcpX: 158, mcpY: 138, pipX: 154, pipY: 96, tipX: 151, tipY: 58, r: 8.6 },
        { mcpX: 179, mcpY: 132, pipX: 180, pipY: 84, tipX: 181, tipY: 44, r: 9.0 },
        { mcpX: 201, mcpY: 137, pipX: 206, pipY: 92, tipX: 210, tipY: 54, r: 8.5 },
        { mcpX: 221, mcpY: 149, pipX: 230, pipY: 112, tipX: 238, tipY: 80, r: 7.4 },
      ];
      const activeF = fingers[targetIdx]!;
      const meetX = 148 + targetIdx * 11;
      const meetY = 114 - (targetIdx === 1 ? 4 : 0);

      drawHandCloseUpBase(ctx, palmCx, p);

      // Thenar eminence muscle pad highlight
      drawMuscleHighlight(ctx, palmCx - 24, 178, 19, 25, -0.35, muscleIntensity, p);

      // Resting fingers
      fingers.forEach((f, idx) => {
        if (idx === targetIdx) return;
        drawHandCapsuleSegment(ctx, f.mcpX, f.mcpY, f.pipX, f.pipY, f.r, f.r * 0.85, p);
        drawHandCapsuleSegment(ctx, f.pipX, f.pipY, f.tipX, f.tipY, f.r * 0.84, f.r * 0.68, p, true);
      });

      // Guides for active finger + thumb meeting arc
      if (showGuides) {
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = p.trackColor;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(106, 126);
        ctx.quadraticCurveTo(122, 98, meetX, meetY);
        ctx.moveTo(activeF.tipX, activeF.tipY);
        ctx.quadraticCurveTo((activeF.tipX + meetX) * 0.5 + 12, (activeF.tipY + meetY) * 0.5, meetX, meetY);
        ctx.stroke();
        ctx.restore();
      }

      // Active bending finger toward meet point
      const pipX = activeF.pipX + (meetX - activeF.pipX) * frac * 0.34;
      const pipY = activeF.pipY + (meetY - 12 - activeF.pipY) * frac * 0.25;
      const tipX = activeF.tipX + (meetX - activeF.tipX) * frac;
      const tipY = activeF.tipY + (meetY - activeF.tipY) * frac;
      drawHandCapsuleSegment(ctx, activeF.mcpX, activeF.mcpY, pipX, pipY, activeF.r, activeF.r * 0.85, p);
      drawHandCapsuleSegment(ctx, pipX, pipY, tipX, tipY, activeF.r * 0.84, activeF.r * 0.68, p, true);

      // Active Thumb opposing across palm
      const thMcpX = 122 + frac * 16;
      const thMcpY = 160 - frac * 16;
      const thTipX = 106 + frac * (meetX - 106);
      const thTipY = 126 + frac * (meetY - 126);
      drawHandCapsuleSegment(ctx, 152, 188, thMcpX, thMcpY, 10.6, 8.8, p);
      drawHandCapsuleSegment(ctx, thMcpX, thMcpY, thTipX, thTipY, 8.5, 6.8, p, true);

      if (showGuides) {
        drawTargetRing(ctx, meetX, meetY, isHold, p, 10.5);
        // Concentric contact ripple pulse at fingertip touch point
        if (isHold) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(meetX, meetY, 26, 0, Math.PI * 2);
          ctx.strokeStyle = p.targetHold;
          ctx.lineWidth = 1.6;
          ctx.globalAlpha = 0.45;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(meetX, meetY, 34, 0, Math.PI * 2);
          ctx.lineWidth = 1.1;
          ctx.globalAlpha = 0.22;
          ctx.stroke();
          ctx.restore();
        }
      }
      break;
    }

    case 'grip_extension': {
      const palmCx = 180;
      drawStudioBackdrop(ctx, p, floorY + 12, palmCx, 94, false);

      drawHandCloseUpBase(ctx, palmCx, p);

      // Highlight palm flexors & forearm extensors
      drawMuscleHighlight(ctx, palmCx, 172, 29, 26, 0, muscleIntensity, p);
      drawMuscleHighlight(ctx, palmCx, 224, 22, 14, 0, 0.35 + (1 - frac) * 0.55, p);

      if (showGuides) {
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = p.trackColor;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(palmCx, 148, 92, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        ctx.setLineDash([]);
        if (phase === 'ascending' || phase === 'descending') {
          drawDirectionalChevron(
            ctx,
            palmCx,
            44,
            phase === 'ascending' ? Math.PI * 0.5 : -Math.PI * 0.5,
            p,
          );
        }
        drawTargetRing(ctx, palmCx, 168, isHold, p, 10.5);
        ctx.restore();
      }

      const fingers = [
        { baseX: 147, baseY: 138, openX: 122, openY: 56, curlX: 152, curlY: 150, r: 8.2 },
        { baseX: 168, baseY: 133, openX: 160, openY: 42, curlX: 170, curlY: 150, r: 8.8 },
        { baseX: 191, baseY: 135, openX: 199, openY: 46, curlX: 189, curlY: 151, r: 8.5 },
        { baseX: 213, baseY: 146, openX: 236, openY: 68, curlX: 206, curlY: 155, r: 7.4 },
      ];

      fingers.forEach((f) => {
        const tipX = f.openX + (f.curlX - f.openX) * frac;
        const tipY = f.openY + (f.curlY - f.openY) * frac;
        const midX = f.baseX + (tipX - f.baseX) * 0.52;
        const midY = f.baseY + (tipY - f.baseY) * 0.54 - (1 - frac) * 6 - frac * 22;
        drawHandCapsuleSegment(ctx, f.baseX, f.baseY, midX, midY, f.r, f.r * 0.86, p);
        drawHandCapsuleSegment(ctx, midX, midY, tipX, tipY, f.r * 0.84, f.r * 0.68, p, true);
      });

      // Thumb spreading wide -> wrapping smoothly across front of soft fist
      const thMcpX = 114 + frac * 34;
      const thMcpY = 156 + frac * 8;
      const thTipX = 96 + frac * 78;
      const thTipY = 128 + frac * 32;
      drawHandCapsuleSegment(ctx, 144, 188, thMcpX, thMcpY, 10.6, 8.8, p);
      drawHandCapsuleSegment(ctx, thMcpX, thMcpY, thTipX, thTipY, 8.5, 6.8, p, true);
      break;
    }

    case 'sit_to_stand': {
      const seatY = 166;
      const ankleX = 196;
      const ankleY = floorY - 6;
      const leanPulse = Math.sin(frac * Math.PI);

      const kneeX = 191 + frac * 2 + leanPulse * 5;
      const kneeY = 164 + leanPulse * 4;
      const hipX = 132 + frac * 59;
      const hipY = 159 - frac * 52 - leanPulse * 8;
      const shX = hipX + 3 + leanPulse * 18;
      const shY = hipY - 58 + leanPulse * 6;
      const headX = shX + 2 + leanPulse * 4;
      const headY = shY - 29;

      // Counterbalance arm swinging lightly forward during lift-off
      const elbX = shX + 12 + leanPulse * 18 - frac * 10;
      const elbY = shY + 28 - leanPulse * 9;
      const handX = elbX + 20 + leanPulse * 12 - frac * 18;
      const handY = elbY + 10 - leanPulse * 12 + frac * 16;

      drawStudioBackdrop(ctx, p, floorY, 162, 102, true);
      drawStudioChairSide(ctx, 78, 158, seatY, 90, floorY, p);
      drawContactShadow(ctx, ankleX + 6, floorY + 2, 36, 6.5, p, 0.22);

      if (showGuides) {
        ctx.save();
        ctx.setLineDash([5, 7]);
        ctx.strokeStyle = p.trackColor;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(136, 74);
        ctx.quadraticCurveTo(176, 46, 195, 22);
        ctx.stroke();
        ctx.setLineDash([]);

        // Live filled ascent trajectory progress
        if (frac > 0.03) {
          ctx.strokeStyle = p.progressColor;
          ctx.lineWidth = 3.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(136, 74);
          const steps = 12;
          const maxStep = Math.max(1, Math.round(steps * frac));
          for (let i = 1; i <= maxStep; i += 1) {
            const t = i / steps;
            const omt = 1 - t;
            const px = omt * omt * 136 + 2 * omt * t * 176 + t * t * 195;
            const py = omt * omt * 74 + 2 * omt * t * 46 + t * t * 22;
            ctx.lineTo(px, py);
          }
          ctx.stroke();
        }

        if (phase === 'ascending' || phase === 'descending') {
          drawDirectionalChevron(
            ctx,
            165,
            39,
            phase === 'ascending' ? -0.68 : Math.PI - 0.68,
            p,
          );
        }
        drawTargetRing(ctx, 195, 22, isHold, p, 9.5);
        ctx.restore();
      }

      // Active leg chain (shin + thigh)
      drawShadedLimb(ctx, kneeX, kneeY, ankleX, ankleY, 8.8, 5.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerSide(ctx, ankleX, ankleY - 1, 0, p);
      drawShadedLimb(ctx, hipX, hipY, kneeX, kneeY, 12.8, 9.5, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);

      // Highlight Quadriceps & Glute
      drawMuscleHighlight(
        ctx,
        (hipX + kneeX) * 0.5 + 3,
        (hipY + kneeY) * 0.5 - 3,
        20,
        10,
        Math.atan2(kneeY - hipY, kneeX - hipX),
        muscleIntensity,
        p,
      );
      drawMuscleHighlight(ctx, hipX - 6, hipY - 2, 14, 12, 0.15, muscleIntensity * 0.85, p);

      drawShadedLimb(ctx, headX - 1, headY + 14, shX, shY - 5, 6.2, 7.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawAthleticTorsoSide(ctx, hipX, hipY, shX, shY, p);
      drawSculptedHeadSide(ctx, headX, headY, p, 0.96);

      // Counterbalance arm
      drawShadedLimb(ctx, shX + 3, shY + 4, elbX, elbY, 7.2, 5.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, elbX, elbY, handX, handY, 5.4, 4.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      ctx.fillStyle = p.skinHighlight;
      ctx.beginPath();
      ctx.arc(handX, handY, 4.6, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'seated_knee_extension': {
      const seatY = 160;
      const hipX = 116;
      const hipY = seatY - 9;
      const kx = 178;
      const ky = seatY - 8;
      const startDeg = 3;
      const goalDeg = 84;
      const legDeg = startDeg + frac * (goalDeg - startDeg);
      const shinLen = 68;
      const ax = kx + Math.sin(degToRad(legDeg)) * shinLen;
      const ay = ky + Math.cos(degToRad(legDeg)) * shinLen;

      drawStudioBackdrop(ctx, p, floorY, 166, 102, true);
      drawStudioChairSide(ctx, 78, 174, seatY, 84, floorY, p);

      if (showGuides) {
        drawMotionArc(ctx, kx, ky, shinLen + 4, startDeg, goalDeg, frac, phase, p);
      }

      // Shaded resting back leg
      drawShadedLimb(ctx, kx - 6, ky + 3, kx - 8, floorY - 6, 7.8, 5.2, p.skinShadow, p.skinShadow, p.skinBase);
      drawStudioSneakerSide(ctx, kx - 8, floorY - 8, 0, p);

      // Torso, neck, head, arm resting quietly on lap
      drawShadedLimb(ctx, hipX, 72, hipX, 91, 6.2, 7.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawAthleticTorsoSide(ctx, hipX, hipY, hipX, 91, p);
      drawSculptedHeadSide(ctx, hipX + 2, 53, p, 1);

      drawShadedLimb(ctx, hipX + 5, 98, hipX + 12, 132, 7.2, 5.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, hipX + 12, 132, hipX + 42, 146, 5.4, 4.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);

      // Working thigh + extending shin + dorsiflexed sneaker
      drawShadedLimb(ctx, hipX, hipY, kx, ky, 13, 9.8, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, kx, ky, ax, ay, 8.8, 5.6, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerSide(ctx, ax, ay, -degToRad(legDeg * 0.96), p);

      // Highlight Quadriceps on front thigh
      drawMuscleHighlight(ctx, (hipX + kx) * 0.5 + 4, hipY - 8, 25, 11, 0, muscleIntensity, p);
      break;
    }

    case 'hip_abduction': {
      const cx = 166;
      const hx = cx + 13;
      const hy = 158;
      const startDeg = 3;
      const goalDeg = 38;
      const legDeg = startDeg + frac * (goalDeg - startDeg);
      const thighLen = 37;
      const shinLen = 34;

      const kx = hx + Math.sin(degToRad(legDeg)) * thighLen;
      const ky = hy + Math.cos(degToRad(legDeg)) * thighLen;
      const ax = kx + Math.sin(degToRad(legDeg)) * shinLen;
      const ay = ky + Math.cos(degToRad(legDeg)) * shinLen;

      drawStudioBackdrop(ctx, p, floorY, cx - 2, 92, true);
      drawSupportChairBack(ctx, 84, 124, floorY, p);
      drawContactShadow(ctx, cx, floorY + 2, 48, 7, p, 0.2);

      if (showGuides) {
        drawMotionArc(ctx, hx, hy, thighLen + shinLen + 3, startDeg, goalDeg, frac, phase, p);
      }

      // Grounded standing left leg
      drawShadedLimb(ctx, cx - 12, 158, cx - 14, 195, 11, 8.2, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, cx - 14, 195, cx - 15, 229, 7.6, 5.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerFront(ctx, cx - 16, 229, p);

      // Left arm resting fingertips lightly on chair backrest
      drawShadedLimb(ctx, cx - 27, 89, cx - 44, 114, 7.8, 6.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, cx - 44, 114, 96, 126, 5.8, 4.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);

      // Right arm relaxed at side
      drawShadedLimb(ctx, cx + 27, 89, cx + 35, 126, 7.8, 6.2, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawShadedLimb(ctx, cx + 35, 126, cx + 37, 156, 5.8, 4.4, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);

      drawAthleticTankTorsoFront(ctx, cx, 82, 150, p);
      drawSculptedHeadFront(ctx, cx, 50, p);

      // Working abducting right leg
      drawShadedLimb(ctx, hx, hy, kx, ky, 11.2, 8.4, p.bottomBase, p.bottomShadow, p.bottomBase, p.outline);
      drawShadedLimb(ctx, kx, ky, ax, ay, 7.8, 5.3, p.skinBase, p.skinShadow, p.skinHighlight, p.outline);
      drawStudioSneakerFront(ctx, ax + 2, ay + 2, p);

      // Highlight Outer Hip (Gluteus Medius)
      drawMuscleHighlight(ctx, hx + 11, hy - 3, 13, 16, degToRad(-legDeg * 0.25), muscleIntensity, p);
      break;
    }
  }

  ctx.restore();
}
