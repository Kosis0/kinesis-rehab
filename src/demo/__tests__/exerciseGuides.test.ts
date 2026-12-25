import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_GUIDE_PROTOCOL_IDS, EXERCISE_GUIDES, getExerciseGuide } from '../exerciseGuides';

describe('exerciseGuides', () => {
  it('provides complete plain-English external-focus guides for all 10 bundled protocols', () => {
    const protocolsDir = resolve(process.cwd(), 'protocols');
    const files = readdirSync(protocolsDir).filter((f) => f.endsWith('.json'));
    expect(files).toHaveLength(10);

    for (const file of files) {
      const json = JSON.parse(readFileSync(resolve(protocolsDir, file), 'utf8')) as { id: string };
      const guide = EXERCISE_GUIDES[json.id];
      expect(guide, `Missing guide for protocol ${json.id}`).toBeDefined();
      expect(guide!.plainTitle.trim().length).toBeGreaterThan(0);
      expect(guide!.tagline.trim().length).toBeGreaterThan(0);
      expect(guide!.setupSteps).toHaveLength(3);
      for (const step of guide!.setupSteps) {
        expect(step.trim().length).toBeGreaterThan(0);
      }
      expect(guide!.phaseCues.setup.trim().length).toBeGreaterThan(0);
      expect(guide!.phaseCues.ascent.trim().length).toBeGreaterThan(0);
      expect(guide!.phaseCues.hold.trim().length).toBeGreaterThan(0);
      expect(guide!.phaseCues.descent.trim().length).toBeGreaterThan(0);
      expect(guide!.commonMistake.trim().length).toBeGreaterThan(0);
      expect(guide!.defaultSets).toBeGreaterThanOrEqual(1);
      expect(guide!.defaultRepsPerSet).toBeGreaterThanOrEqual(1);
      expect(guide!.defaultRestS).toBeGreaterThanOrEqual(10);
      expect(guide!.estimatedMinutes).toBeGreaterThanOrEqual(1);
    }

    expect(ALL_GUIDE_PROTOCOL_IDS).toHaveLength(10);
    expect(getExerciseGuide('nonexistent_id').protocolId).toBe('ortho_shoulder_abduction');
  });
});
