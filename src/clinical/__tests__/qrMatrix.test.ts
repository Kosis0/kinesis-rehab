import { describe, expect, it } from 'vitest';
import { encodeQrMatrix, qrMatrixToSvgPath } from '../qrMatrix';

/**
 * ISO/IEC 18004 format info bits for ECC Level L (01) and Mask 0 (000):
 * BCH(15,5) masked with 0x5412 => 0x77C4 (111011111000100).
 */
const FORMAT_L_MASK0 = 0x77c4;

describe('qrMatrix (ISO/IEC 18004)', () => {
  it('writes Level-L mask-0 format bits in exact [row][col] coordinates and sets dark module', () => {
    const qr = encodeQrMatrix('{"v":3,"id":"ortho_shoulder_abduction"}');
    const bitAt = (i: number) => ((FORMAT_L_MASK0 >>> i) & 1) === 1;
    const { size, modules } = qr;

    // Copy 1 around top-left finder
    for (let i = 0; i <= 5; i += 1) {
      expect(modules[i]![8]).toBe(bitAt(i));
    }
    expect(modules[7]![8]).toBe(bitAt(6));
    expect(modules[8]![8]).toBe(bitAt(7));
    expect(modules[8]![7]).toBe(bitAt(8));
    for (let i = 9; i < 15; i += 1) {
      expect(modules[8]![14 - i]).toBe(bitAt(i));
    }

    // Copy 2: horizontal under top-right finder & vertical next to bottom-left finder
    for (let i = 0; i < 8; i += 1) {
      expect(modules[8]![size - 1 - i]).toBe(bitAt(i));
    }
    for (let i = 8; i < 15; i += 1) {
      expect(modules[size - 15 + i]![8]).toBe(bitAt(i));
    }

    // Fixed dark module at (4*version + 9, 8) === (size - 8, 8)
    expect(modules[size - 8]![8]).toBe(true);
    expect(qrMatrixToSvgPath(qr).startsWith('M0,0h1v1h-1z')).toBe(true);
  });

  it('throws on payloads exceeding Version 10 Level-L capacity (271 bytes) instead of truncating', () => {
    expect(() => encodeQrMatrix('x'.repeat(271))).not.toThrow();
    expect(() => encodeQrMatrix('x'.repeat(272))).toThrow(/too large/i);
  });
});
