import type { Landmark3D, Point2, PoseFrame } from '../demo/types';
import type {
  Handedness,
  HandFrame,
  OverlayHand,
  OverlayPose,
  OverlayPoseLandmark,
  Point3,
} from './types';

export interface RawLandmarkLike {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface RawCategoryLike {
  categoryName?: string;
  displayName?: string;
  score?: number;
}

export const POSE_LANDMARK_COUNT = 33;
export const HAND_LANDMARK_COUNT = 21;

/** Core bilateral limb & torso indices used for pose tracking confidence and IK calibration gating. */
export const POSE_KEY_INDICES = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28] as const;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function toPoint2(lm: RawLandmarkLike | undefined): Point2 {
  if (!lm) return { x: 0, y: 0 };
  return { x: finiteOr(lm.x, 0), y: finiteOr(lm.y, 0) };
}

export function computePoseConfidence(worldLandmarks: ReadonlyArray<Landmark3D>): number {
  if (worldLandmarks.length < POSE_LANDMARK_COUNT) return 0;
  let sum = 0;
  for (let i = 0; i < POSE_KEY_INDICES.length; i += 1) {
    const idx = POSE_KEY_INDICES[i] ?? 0;
    const lm = worldLandmarks[idx];
    sum += lm ? clamp(finiteOr(lm.visibility, 0), 0, 1) : 0;
  }
  return clamp(sum / POSE_KEY_INDICES.length, 0, 1);
}

export function extractPoseFrame(
  worldLandmarks: ReadonlyArray<RawLandmarkLike> | undefined,
  imageLandmarks: ReadonlyArray<RawLandmarkLike> | undefined,
  tsMs: number,
): { pose: PoseFrame; overlay: OverlayPose; confidence: number } | null {
  if (
    !worldLandmarks ||
    !imageLandmarks ||
    worldLandmarks.length < POSE_LANDMARK_COUNT ||
    imageLandmarks.length < POSE_LANDMARK_COUNT
  ) {
    return null;
  }

  const world: Landmark3D[] = new Array<Landmark3D>(POSE_LANDMARK_COUNT);
  const image: Point2[] = new Array<Point2>(POSE_LANDMARK_COUNT);
  const overlayLandmarks: OverlayPoseLandmark[] = new Array<OverlayPoseLandmark>(POSE_LANDMARK_COUNT);

  for (let i = 0; i < POSE_LANDMARK_COUNT; i += 1) {
    const w = worldLandmarks[i];
    const im = imageLandmarks[i];
    const wVis = clamp(finiteOr(w?.visibility, 1), 0, 1);
    const imVis = clamp(finiteOr(im?.visibility, wVis), 0, 1);
    world[i] = {
      x: finiteOr(w?.x, 0),
      y: finiteOr(w?.y, 0),
      z: finiteOr(w?.z, 0),
      visibility: wVis,
    };
    const ix = finiteOr(im?.x, 0);
    const iy = finiteOr(im?.y, 0);
    image[i] = { x: ix, y: iy };
    overlayLandmarks[i] = { x: ix, y: iy, visibility: imVis };
  }

  return {
    pose: {
      ts_ms: finiteOr(tsMs, 0),
      world_landmarks: world,
      image_landmarks: image,
    },
    overlay: { imageLandmarks: overlayLandmarks },
    confidence: computePoseConfidence(world),
  };
}

export function extractHandFrames(
  worldLandmarksList: ReadonlyArray<ReadonlyArray<RawLandmarkLike>> | undefined,
  imageLandmarksList: ReadonlyArray<ReadonlyArray<RawLandmarkLike>> | undefined,
  handednessList: ReadonlyArray<ReadonlyArray<RawCategoryLike>> | undefined,
  tsMs: number,
): { hands: HandFrame[]; overlay: OverlayHand[] } {
  const hands: HandFrame[] = [];
  const overlay: OverlayHand[] = [];
  if (!worldLandmarksList || !imageLandmarksList) {
    return { hands, overlay };
  }

  const count = Math.min(worldLandmarksList.length, imageLandmarksList.length);
  for (let h = 0; h < count; h += 1) {
    const worldRaw = worldLandmarksList[h];
    const imageRaw = imageLandmarksList[h];
    if (
      !worldRaw ||
      !imageRaw ||
      worldRaw.length < HAND_LANDMARK_COUNT ||
      imageRaw.length < HAND_LANDMARK_COUNT
    ) {
      continue;
    }

    const cat = handednessList?.[h]?.[0];
    const rawLabel = (cat?.categoryName ?? cat?.displayName ?? '').toLowerCase();
    const handedness: Handedness = rawLabel === 'left' ? 'left' : 'right';

    const world: Point3[] = new Array<Point3>(HAND_LANDMARK_COUNT);
    const image: Point2[] = new Array<Point2>(HAND_LANDMARK_COUNT);
    for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
      const w = worldRaw[i];
      world[i] = {
        x: finiteOr(w?.x, 0),
        y: finiteOr(w?.y, 0),
        z: finiteOr(w?.z, 0),
      };
      image[i] = toPoint2(imageRaw[i]);
    }

    hands.push({
      ts_ms: finiteOr(tsMs, 0),
      handedness,
      world_landmarks: world,
    });
    overlay.push({ handedness, imageLandmarks: image });
  }

  return { hands, overlay };
}

export function computeMeanLuma(rgba: Uint8ClampedArray | Uint8Array): number {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return sum / pixelCount;
}
