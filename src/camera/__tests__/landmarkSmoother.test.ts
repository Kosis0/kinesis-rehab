import { describe, expect, it } from 'vitest';
import { ALL_PROTOCOLS } from '../../demo/protocols';
import type { OverlaySnapshot } from '../../vision/types';
import { LandmarkSmoother } from '../landmarkSmoother';
import { getProtocolsForMode, STUDIO_MODES } from '../studioModes';

function makePoseOverlay(x: number, y: number, visibility = 0.98): OverlaySnapshot {
  return {
    pose: {
      imageLandmarks: Array.from({ length: 33 }, (_, i) => ({
        x: i === 15 ? x : 0.5,
        y: i === 15 ? y : 0.5,
        visibility,
      })),
    },
    hands: [],
  };
}

describe('LandmarkSmoother (60-120fps One-Euro + micro-lead)', () => {
  it('attenuates high-frequency jitter while holding still', () => {
    const smoother = new LandmarkSmoother();
    const rawOffsets: number[] = [];
    const smoothOffsets: number[] = [];

    for (let i = 0; i < 40; i += 1) {
      const ts = i * 33.33;
      const jitter = (i % 2 === 0 ? 1 : -1) * 0.008;
      smoother.ingest(makePoseOverlay(0.5 + jitter, 0.5 - jitter), ts, 12);
      const sampled = smoother.sample(ts, true);
      if (i >= 10) {
        rawOffsets.push(Math.abs(jitter));
        smoothOffsets.push(Math.abs((sampled.pose?.imageLandmarks[15]?.x ?? 0.5) - 0.5));
      }
    }

    const avgRaw = rawOffsets.reduce((a, b) => a + b, 0) / rawOffsets.length;
    const avgSmooth = smoothOffsets.reduce((a, b) => a + b, 0) / smoothOffsets.length;
    expect(avgSmooth).toBeLessThan(avgRaw * 0.45);
  });

  it('tracks rapid limb motion responsively with clamped micro-lead prediction', () => {
    const smoother = new LandmarkSmoother();
    let ts = 0;
    // Rapid sweep across screen (0.2 -> 0.7 over 0.5 s = 1.0 screen-width/s)
    for (let i = 0; i <= 15; i += 1) {
      ts = i * 33.33;
      const x = 0.2 + (i / 15) * 0.5;
      smoother.ingest(makePoseOverlay(x, 0.4), ts, 18);
    }
    const noLead = smoother.sample(ts, true).pose!.imageLandmarks[15]!.x;
    const withLead = smoother.sample(ts + 16, false).pose!.imageLandmarks[15]!.x;

    // Velocity lead advances slightly ahead of lagging filtered position without runaway overshoot.
    expect(withLead).toBeGreaterThan(noLead);
    expect(withLead - noLead).toBeLessThanOrEqual(0.036);
    expect(withLead).toBeLessThanOrEqual(0.76);
  });

  it('decays prediction to zero if worker stream stalls (>150ms) and resets cleanly', () => {
    const smoother = new LandmarkSmoother();
    smoother.ingest(makePoseOverlay(0.3, 0.5), 0, 15);
    smoother.ingest(makePoseOverlay(0.4, 0.5), 33, 15);

    const noLead = smoother.sample(33, true).pose!.imageLandmarks[15]!.x;
    const stale = smoother.sample(350, false).pose!.imageLandmarks[15]!.x;
    expect(stale).toBeCloseTo(noLead, 6);

    smoother.reset();
    expect(smoother.sample(400).pose).toBeNull();
  });

  it('sampleInto matches sample numerically while reusing scratch buffers (zero allocations)', () => {
    const smoother = new LandmarkSmoother();
    for (let i = 0; i < 6; i += 1) {
      smoother.ingest(makePoseOverlay(0.3 + i * 0.04, 0.5 - i * 0.02), i * 33, 16);
    }

    const expected = smoother.sample(180, false);
    const first = smoother.sampleInto(180, false);
    expect(first.pose).not.toBeNull();
    expect(first.pose!.imageLandmarks[15]!.x).toBeCloseTo(expected.pose!.imageLandmarks[15]!.x, 10);
    expect(first.pose!.imageLandmarks[15]!.y).toBeCloseTo(expected.pose!.imageLandmarks[15]!.y, 10);

    const firstPoseRef = first.pose;
    const firstArrRef = first.pose!.imageLandmarks;
    const second = smoother.sampleInto(196, false);
    // Exact object & array reuse proves zero per-frame allocations in the rAF loop.
    expect(second).toBe(first);
    expect(second.pose).toBe(firstPoseRef);
    expect(second.pose!.imageLandmarks).toBe(firstArrRef);
    expect(smoother.isSettled(180)).toBe(false);
    expect(smoother.isSettled(400)).toBe(true);
  });
});

describe('Studio Modes catalog', () => {
  it('exposes all 5 distinct modes with valid bundled protocols', () => {
    expect(STUDIO_MODES.map((m) => m.id)).toEqual([
      'full_body',
      'posture',
      'fine_motor',
      'balance',
      'complete',
    ]);
    for (const mode of STUDIO_MODES) {
      const list = getProtocolsForMode(mode.id, ALL_PROTOCOLS);
      expect(list.length).toBeGreaterThan(0);
      expect(list.some((p) => p.id === mode.defaultProtocolId)).toBe(true);
    }
  });
});
