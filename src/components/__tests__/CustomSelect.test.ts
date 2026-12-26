import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findTypeaheadOptionIndex,
  moveActiveOptionIndex,
  type CustomSelectOption,
} from '../CustomSelect';

function collectTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__') continue;
      out.push(...collectTsxFiles(full));
    } else if (entry.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

describe('CustomSelect adoption across app', () => {
  it('replaces every native <select> element in src/ with bespoke CustomSelect pickers', () => {
    const srcRoot = resolve(process.cwd(), 'src');
    const files = collectTsxFiles(srcRoot);
    const offenders: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      // Strip block and line comments so docstrings mentioning `<select>` don't false-match
      const stripped = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      if (/<select[\s>]/i.test(stripped)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('supports keyboard Arrow/wrap skipping disabled items and type-ahead search', () => {
    const options: CustomSelectOption[] = [
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta', disabled: true },
      { value: 'c', label: 'Cervical Reset' },
      { value: 'd', label: 'Deltoid Raise' },
    ];
    expect(moveActiveOptionIndex(options, 0, 1)).toBe(2);
    expect(moveActiveOptionIndex(options, 2, -1)).toBe(0);
    expect(moveActiveOptionIndex(options, 3, 1)).toBe(0);
    expect(findTypeaheadOptionIndex(options, 0, 'c')).toBe(2);
    expect(findTypeaheadOptionIndex(options, 0, 'de')).toBe(3);
    expect(findTypeaheadOptionIndex(options, 0, 'b')).toBe(-1);
  });

  it('gates the portaled mobile <dialog> on open && isCompact so desktop optionRefs are never overwritten', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/CustomSelect.tsx'), 'utf8');
    expect(src).toMatch(/\{open\s*&&\s*isCompact\s*&&\s*typeof document !== 'undefined'\s*&&\s*createPortal/);
    expect(src).toContain('tabIndex={idx === activeIndex ? 0 : -1}');
  });
});
