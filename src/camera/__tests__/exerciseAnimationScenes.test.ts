import { describe, expect, it, vi } from 'vitest';
import {
  getScenePalette,
  MUSCLE_FOCUS_LABELS,
  renderExerciseScene,
  sampleAnimationCycle,
  type AnimationTheme,
  type PreviewPhase,
} from '../exerciseAnimationScenes';
import { EXERCISE_GUIDES, type PreviewMotionKind } from '../../demo/exerciseGuides';

function createMockCanvasContext() {
  const gradient = { addColorStop: vi.fn() };
  const calls: string[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    save: vi.fn(() => calls.push('save')),
    restore: vi.fn(() => calls.push('restore')),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(() => calls.push('beginPath')),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(() => calls.push('fill')),
    stroke: vi.fn(() => calls.push('stroke')),
    fillRect: vi.fn(() => calls.push('fillRect')),
    setLineDash: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    createRadialGradient: vi.fn(() => gradient),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const ALL_KINDS: PreviewMotionKind[] = [
  'shoulder_abduction',
  'shoulder_flexion',
  'bilateral_arm_raise',
  'forward_reach',
  'cervical_chin_tuck',
  'thumb_opposition',
  'grip_extension',
  'sit_to_stand',
  'seated_knee_extension',
  'hip_abduction',
];

const ALL_THEMES: AnimationTheme[] = ['light', 'dark', 'photophobia', 'high_contrast'];
const ALL_PHASES: PreviewPhase[] = ['ascending', 'holding', 'descending', 'rest'];

describe('exerciseAnimationScenes', () => {
  it('defines plain-English muscle focus labels for all 10 protocols', () => {
    for (const kind of ALL_KINDS) {
      expect(MUSCLE_FOCUS_LABELS[kind].trim().length).toBeGreaterThan(2);
    }
    for (const guide of Object.values(EXERCISE_GUIDES)) {
      expect(MUSCLE_FOCUS_LABELS[guide.motionKind]).toBeTruthy();
      expect(guide.demoImageUrl).toBeUndefined();
    }
  });

  it('returns distinct palettes for all 4 WCAG 2.2 AAA themes', () => {
    const palettes = ALL_THEMES.map((t) => getScenePalette(t));
    const uniqueTops = new Set(palettes.map((p) => p.backdropTop));
    expect(uniqueTops.size).toBe(4);
    expect(getScenePalette('high_contrast').outline).toBe('#ffffff');
  });

  it('samples smooth repeating cycle phases with incrementing cycleIndex', () => {
    const s0 = sampleAnimationCycle(0.1, 2.0, 1.0, 2.0);
    expect(s0.phase).toBe('ascending');
    expect(s0.cycleIndex).toBe(0);

    const sHold = sampleAnimationCycle(2.4, 2.0, 1.0, 2.0);
    expect(sHold.phase).toBe('holding');
    expect(sHold.frac).toBe(1);

    const sDesc = sampleAnimationCycle(3.6, 2.0, 1.0, 2.0);
    expect(sDesc.phase).toBe('descending');

    const sNext = sampleAnimationCycle(6.0, 2.0, 1.0, 2.0);
    expect(sNext.cycleIndex).toBe(1);
  });

  it('renders every exercise across all 4 themes, phases, and cycle indices without throwing', () => {
    for (const kind of ALL_KINDS) {
      for (const theme of ALL_THEMES) {
        for (let i = 0; i < ALL_PHASES.length; i += 1) {
          const phase = ALL_PHASES[i]!;
          const { ctx, calls } = createMockCanvasContext();
          expect(() =>
            renderExerciseScene(ctx, {
              kind,
              frac: i === 1 ? 1 : i === 3 ? 0 : 0.5,
              phase,
              cycleIndex: i,
              theme,
              width: 360,
              height: 260,
              showGuides: true,
            }),
          ).not.toThrow();
          expect(calls.length).toBeGreaterThan(20);
        }
      }
    }
  });
});
