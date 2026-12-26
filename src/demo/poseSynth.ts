import { findProtocolOrNull } from './protocols';
import type { Landmark3D, Point2, PoseFrame } from './types';

export const BONE_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [11, 12],
  [11, 23],
  [12, 24],
  [23, 24],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
];

export const DEFAULT_SEGMENTS = {
  pelvisHalf: 0.12,
  spine: 0.48,
  shoulderHalf: 0.19,
  upperArm: 0.30,
  forearm: 0.26,
  thigh: 0.43,
  shin: 0.41,
  neck: 0.20,
} as const;

export type DemoPersona =
  | 'healthy'
  | 'frozen_shoulder'
  | 'post_stroke'
  | 'rushed'
  | 'arthritis_hand'
  | 'acute_pain_onset';

export interface PoseSynthParams {
  tsMs: number;
  protocolId: string;
  leftDeg: number;
  rightDeg: number;
  leanDeg: number;
  hikeM: number;
  kneeFlexDeg: number;
  noiseM: number;
  occludeLeftElbow: boolean;
  yawOffsetDeg: number;
  rng?: () => number;
}

export function createRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(rng: () => number, sigma: number): number {
  if (sigma <= 0) return 0;
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * sigma;
}

function minJerk(u: number): number {
  const t = Math.max(0, Math.min(1, u));
  return 10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5;
}

export function isSagittalProtocol(protocolId: string): boolean {
  const proto = findProtocolOrNull(protocolId);
  if (proto) {
    return proto.meta.required_plane === 'sagittal';
  }
  return (
    protocolId === 'ortho_shoulder_flexion' ||
    protocolId === 'ortho_seated_knee_extension' ||
    protocolId === 'neuro_reaching_smoothness' ||
    protocolId === 'balance_sit_to_stand' ||
    protocolId === 'posture_cervical_reset'
  );
}

export interface PersonaSample {
  leftDeg: number;
  rightDeg: number;
  leanDeg: number;
  hikeM: number;
  kneeFlexDeg: number;
}

export function samplePersona(
  persona: DemoPersona,
  elapsedS: number,
  protocolId: string,
): PersonaSample {
  const cycleS = persona === 'rushed' ? 4.4 : 6.7;
  const t = elapsedS % cycleS;

  let frac = 0;
  if (persona === 'rushed') {
    // Fast rise, short hold, sudden eccentric collapse.
    if (t < 0.7) frac = minJerk(t / 0.7);
    else if (t < 1.3) frac = 1.0;
    else if (t < 1.75) frac = 1.0 - minJerk((t - 1.3) / 0.45);
    else frac = 0;
  } else {
    if (t < 2.0) frac = minJerk(t / 2.0);
    else if (t < 3.6) frac = 1.0;
    else if (t < 6.1) frac = 1.0 - minJerk((t - 3.6) / 2.5);
    else frac = 0;
  }

  // Compensate ~8.3 deg shoulder-pelvis trapezoid angle so interior ROM hits ~122 deg cleanly.
  let peak = 114;
  let rightScale = 1.0;
  let leanDeg = 0;
  let hikeM = 0;
  let tremor = 0;

  if (persona === 'frozen_shoulder') {
    peak = 104;
    hikeM = frac * 0.085; // ~18% of 0.48m spine height -> triggers shoulder_hike (>0.14)
  } else if (persona === 'post_stroke') {
    peak = 114;
    rightScale = 0.72;
    leanDeg = frac * 15; // exceeds 12 deg coronal lean threshold
    tremor =
      frac > 0.08 && frac < 0.96
        ? Math.sin(elapsedS * 2 * Math.PI * 3.2) * 7.5 +
          Math.cos(elapsedS * 2 * Math.PI * 5.7) * 4.5
        : 0;
  } else if (persona === 'arthritis_hand') {
    peak = 98;
    tremor = Math.sin(elapsedS * 2 * Math.PI * 6.0) * 2.4;
  } else if (persona === 'acute_pain_onset') {
    peak = 78;
    hikeM = frac * 0.075;
    leanDeg = frac * 10;
  }

  if (protocolId === 'ortho_seated_knee_extension') {
    // Seated 90 deg knee flexion -> extends toward 5 deg (interior angle 175 deg)
    const restFlex = 82;
    const peakExt = persona === 'frozen_shoulder' ? 28 : 12;
    const flex = restFlex - frac * (restFlex - peakExt) + tremor * 0.4;
    return {
      leftDeg: 10,
      rightDeg: 10,
      leanDeg: persona === 'post_stroke' ? frac * 17 : 0,
      hikeM: 0,
      kneeFlexDeg: flex,
    };
  }

  if (protocolId === 'ortho_hip_abduction') {
    const hipPeak = persona === 'frozen_shoulder' ? 34 : 46;
    return {
      leftDeg: 6 + frac * hipPeak + tremor * 0.35,
      rightDeg: 6 + frac * hipPeak * rightScale,
      leanDeg,
      hikeM: 0,
      kneeFlexDeg: 0,
    };
  }

  const base = 12;
  return {
    leftDeg: Math.max(0, base + frac * (peak - base) + tremor),
    rightDeg: Math.max(
      0,
      base + frac * (peak - base) * (protocolId === 'neuro_bilateral_arm_raise' ? rightScale : 1) ,
    ),
    leanDeg,
    hikeM,
    kneeFlexDeg: 0,
  };
}

function rotateY(x: number, y: number, z: number, angleRad: number): [number, number, number] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return [x * c + z * s, y, -x * s + z * c];
}

function makeLm(x: number, y: number, z: number, visibility = 0.99): Landmark3D {
  return { x, y, z, visibility };
}

/**
 * Generates a realistic 33-landmark MediaPipe world + image pose frame in metric meters
 * matching `kinesis-ik` conventions (`+X` = anatomical left, `-Y` = up, `-Z` = forward).
 */
export function buildPoseFrame(params: PoseSynthParams): PoseFrame {
  const {
    tsMs,
    protocolId,
    leftDeg,
    rightDeg,
    leanDeg,
    hikeM,
    kneeFlexDeg,
    noiseM,
    occludeLeftElbow,
    yawOffsetDeg,
    rng = Math.random,
  } = params;

  const s = DEFAULT_SEGMENTS;
  const leanRad = (leanDeg * Math.PI) / 180;
  const cL = Math.cos(leanRad);
  const sL = Math.sin(leanRad);

  const seated = protocolId === 'ortho_seated_knee_extension';
  const hipAbduction = protocolId === 'ortho_hip_abduction';
  const sagittal = isSagittalProtocol(protocolId);

  // Rigid spine basis rotated around mid-hip origin.
  const spineUpX = -sL;
  const spineUpY = -cL;
  const torsoLeftX = cL;
  const torsoLeftY = -sL;

  const lm: Landmark3D[] = Array.from({ length: 33 }, () => makeLm(0, 0, 0, 0.96));

  // Hips (23 = left, 24 = right)
  lm[23] = makeLm(s.pelvisHalf, 0, 0, 0.99);
  lm[24] = makeLm(-s.pelvisHalf, 0, 0, 0.99);

  // Mid-shoulder rotated rigidly with torso lean so pure lean never fakes shoulder hike.
  const midShX = spineUpX * s.spine;
  const midShY = spineUpY * s.spine;
  const lsBaseX = midShX + torsoLeftX * s.shoulderHalf;
  const lsBaseY = midShY + torsoLeftY * s.shoulderHalf;
  const rsBaseX = midShX - torsoLeftX * s.shoulderHalf;
  const rsBaseY = midShY - torsoLeftY * s.shoulderHalf;

  // Apply active shoulder hike strictly along spine_up.
  lm[11] = makeLm(lsBaseX + spineUpX * hikeM, lsBaseY + spineUpY * hikeM, 0, 0.99);
  lm[12] = makeLm(rsBaseX, rsBaseY, 0, 0.99);

  // Head / ears anchored along spine_up
  const noseX = midShX + spineUpX * s.neck;
  const noseY = midShY + spineUpY * s.neck;
  lm[0] = makeLm(noseX, noseY, -0.04, 0.99);
  lm[7] = makeLm(noseX + torsoLeftX * 0.08, noseY + torsoLeftY * 0.08, 0.01, 0.97);
  lm[8] = makeLm(noseX - torsoLeftX * 0.08, noseY - torsoLeftY * 0.08, 0.01, 0.97);

  // Arms
  const lRad = (leftDeg * Math.PI) / 180;
  const rRad = (rightDeg * Math.PI) / 180;
  const ls = lm[11]!;
  const rs = lm[12]!;

  if (protocolId === 'ortho_shoulder_flexion') {
    // Sagittal forward flexion toward -Z
    const lDirY = Math.cos(lRad);
    const lDirZ = -Math.sin(lRad);
    const rDirY = Math.cos(rRad);
    const rDirZ = -Math.sin(rRad);
    lm[13] = makeLm(ls.x, ls.y + lDirY * s.upperArm, ls.z + lDirZ * s.upperArm, 0.99);
    lm[15] = makeLm(
      ls.x,
      ls.y + lDirY * (s.upperArm + s.forearm),
      ls.z + lDirZ * (s.upperArm + s.forearm),
      0.99,
    );
    lm[14] = makeLm(rs.x, rs.y + rDirY * s.upperArm, rs.z + rDirZ * s.upperArm, 0.99);
    lm[16] = makeLm(
      rs.x,
      rs.y + rDirY * (s.upperArm + s.forearm),
      rs.z + rDirZ * (s.upperArm + s.forearm),
      0.99,
    );
  } else {
    // Coronal abduction away from midline (+X left, -X right)
    const lElX = ls.x + Math.sin(lRad) * s.upperArm;
    const lElY = ls.y + Math.cos(lRad) * s.upperArm;
    const rElX = rs.x - Math.sin(rRad) * s.upperArm;
    const rElY = rs.y + Math.cos(rRad) * s.upperArm;
    lm[13] = makeLm(lElX, lElY, 0, 0.99);
    lm[15] = makeLm(
      lElX + Math.sin(lRad) * s.forearm,
      lElY + Math.cos(lRad) * s.forearm,
      0,
      0.99,
    );
    lm[14] = makeLm(rElX, rElY, 0, 0.99);
    lm[16] = makeLm(
      rElX - Math.sin(rRad) * s.forearm,
      rElY + Math.cos(rRad) * s.forearm,
      0,
      0.99,
    );
  }

  // Legs
  if (seated) {
    // Thighs extend straight forward along -Z; kneeFlexDeg = 0 is straight (-Z),
    // >0 flexes downward (+Y), <0 hyperextends anteriorly (-Y) so clamp_knee_hinge fires!
    const fRad = (kneeFlexDeg * Math.PI) / 180;
    const lKnee = makeLm(s.pelvisHalf, 0, -s.thigh, 0.99);
    const rKnee = makeLm(-s.pelvisHalf, 0, -s.thigh, 0.99);
    lm[25] = lKnee;
    lm[26] = rKnee;
    const shinY = Math.sin(fRad) * s.shin;
    const shinZ = -Math.cos(fRad) * s.shin;
    lm[27] = makeLm(lKnee.x, lKnee.y + shinY, lKnee.z + shinZ, 0.99);
    lm[28] = makeLm(rKnee.x, rKnee.y + shinY, rKnee.z + shinZ, 0.99);
  } else if (hipAbduction) {
    const lHipRad = (leftDeg * Math.PI) / 180;
    const rHipRad = (rightDeg * Math.PI) / 180;
    lm[25] = makeLm(
      s.pelvisHalf + Math.sin(lHipRad) * s.thigh,
      Math.cos(lHipRad) * s.thigh,
      0,
      0.99,
    );
    lm[27] = makeLm(
      s.pelvisHalf + Math.sin(lHipRad) * (s.thigh + s.shin),
      Math.cos(lHipRad) * (s.thigh + s.shin),
      0,
      0.99,
    );
    lm[26] = makeLm(
      -s.pelvisHalf - Math.sin(rHipRad) * s.thigh,
      Math.cos(rHipRad) * s.thigh,
      0,
      0.99,
    );
    lm[28] = makeLm(
      -s.pelvisHalf - Math.sin(rHipRad) * (s.thigh + s.shin),
      Math.cos(rHipRad) * (s.thigh + s.shin),
      0,
      0.99,
    );
  } else {
    // Standing neutral legs with optional knee flex/hyperextension for Manual Puppet testing
    const fRad = (kneeFlexDeg * Math.PI) / 180;
    lm[25] = makeLm(s.pelvisHalf, s.thigh, 0, 0.99);
    lm[26] = makeLm(-s.pelvisHalf, s.thigh, 0, 0.99);
    // Posterior flexion tilts shin toward +Z; anterior hyperextension (<0) tilts toward -Z
    lm[27] = makeLm(
      s.pelvisHalf,
      s.thigh + Math.cos(fRad) * s.shin,
      Math.sin(fRad) * s.shin,
      0.99,
    );
    lm[28] = makeLm(
      -s.pelvisHalf,
      s.thigh + Math.cos(fRad) * s.shin,
      Math.sin(fRad) * s.shin,
      0.99,
    );
  }

  // Foot tips & hand tips anchored distally for clean drawing/IK rigid propagation.
  lm[19] = makeLm(lm[15]!.x, lm[15]!.y + 0.04, lm[15]!.z, 0.96);
  lm[20] = makeLm(lm[16]!.x, lm[16]!.y + 0.04, lm[16]!.z, 0.96);
  lm[31] = makeLm(lm[27]!.x, lm[27]!.y + 0.02, lm[27]!.z - 0.1, 0.96);
  lm[32] = makeLm(lm[28]!.x, lm[28]!.y + 0.02, lm[28]!.z - 0.1, 0.96);

  // Inject Gaussian sensor noise before rotation so world orientation stays exact.
  if (noiseM > 0) {
    const noisyIndices = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 0];
    for (const idx of noisyIndices) {
      const p = lm[idx]!;
      lm[idx] = {
        x: p.x + gaussianNoise(rng, noiseM),
        y: p.y + gaussianNoise(rng, noiseM),
        z: p.z + gaussianNoise(rng, noiseM),
        visibility: p.visibility,
      };
    }
  }

  // Occlusion stress test: spike left elbow wildly and drop visibility so IK + cosine ramp rescues it.
  if (occludeLeftElbow) {
    const el = lm[13]!;
    lm[13] = {
      x: el.x + 0.22 + (rng() - 0.5) * 0.08,
      y: el.y - 0.18 + (rng() - 0.5) * 0.08,
      z: el.z + 0.12,
      visibility: 0.05,
    };
  }

  // Rotate into world camera frame (`baseYaw = 90 deg` for sagittal protocols so plane_ok is true at 0 offset).
  const totalYawRad = (((sagittal ? 90 : 0) + yawOffsetDeg) * Math.PI) / 180;
  const world: Landmark3D[] = lm.map((p) => {
    const [rx, ry, rz] = rotateY(p.x, p.y, p.z, totalYawRad);
    return { x: rx, y: ry, z: rz, visibility: p.visibility };
  });

  // Normalized 2D image coordinates (`0..1`) centered with torso_h ~ 0.20 (passes distance & framing gates).
  const scale = 0.42;
  const image: Point2[] = world.map((p) => ({
    x: 0.5 + p.x * scale,
    y: 0.53 + p.y * scale,
  }));

  return {
    ts_ms: tsMs,
    world_landmarks: world,
    image_landmarks: image,
  };
}

/** Rotates world landmarks back by `-baseYaw` so sagittal protocols read cleanly in side profile. */
export function unrotateForStage(
  landmarks: Landmark3D[],
  protocolId: string,
  yawOffsetDeg: number,
): Array<{ x: number; y: number }> {
  const sagittal = isSagittalProtocol(protocolId);
  const invYawRad = -(((sagittal ? 90 : 0) + yawOffsetDeg) * Math.PI) / 180;
  return landmarks.map((p) => {
    const [rx, ry, rz] = rotateY(p.x, p.y, p.z, invYawRad);
    if (sagittal) {
      // Side profile: horizontal = anterior (-Z faces right), vertical = +Y down.
      return { x: -rz, y: ry };
    }
    return { x: rx, y: ry };
  });
}
