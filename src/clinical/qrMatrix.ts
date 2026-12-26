/**
 * Pure TypeScript Zero-Dependency QR Code Matrix Encoder (ISO/IEC 18004 Byte Mode, ECC Level L)
 * Supports Versions 1–10 (up to 271 bytes) so signed `.kinesis-rx` prescriptions render
 * offline as razor-sharp vector `<svg>` codes with zero network calls or external packages.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, eccCount: number): Uint8Array {
  const gen = rsGeneratorPoly(eccCount);
  const rem = new Uint8Array(eccCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[eccCount - 1] = 0;
    for (let j = 0; j < eccCount; j += 1) {
      rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
    }
  }
  return rem;
}

interface VersionSpec {
  version: number;
  size: number;
  dataBytes: number;
  eccBytesPerBlock: number;
  blocks: number;
  alignments: readonly number[];
}

// Level L specs for QR Versions 1..10
const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, size: 21, dataBytes: 19, eccBytesPerBlock: 7, blocks: 1, alignments: [] },
  { version: 2, size: 25, dataBytes: 34, eccBytesPerBlock: 10, blocks: 1, alignments: [6, 18] },
  { version: 3, size: 29, dataBytes: 55, eccBytesPerBlock: 15, blocks: 1, alignments: [6, 22] },
  { version: 4, size: 33, dataBytes: 80, eccBytesPerBlock: 20, blocks: 1, alignments: [6, 26] },
  { version: 5, size: 37, dataBytes: 108, eccBytesPerBlock: 26, blocks: 1, alignments: [6, 30] },
  { version: 6, size: 41, dataBytes: 136, eccBytesPerBlock: 18, blocks: 2, alignments: [6, 34] },
  { version: 7, size: 45, dataBytes: 156, eccBytesPerBlock: 20, blocks: 2, alignments: [6, 22, 38] },
  { version: 8, size: 49, dataBytes: 194, eccBytesPerBlock: 24, blocks: 2, alignments: [6, 24, 42] },
  { version: 9, size: 53, dataBytes: 232, eccBytesPerBlock: 30, blocks: 2, alignments: [6, 26, 46] },
  { version: 10, size: 57, dataBytes: 274, eccBytesPerBlock: 18, blocks: 4, alignments: [6, 28, 50] },
];

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

function chooseSpec(byteLen: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const headerBits = spec.version >= 10 ? 20 : 12; // 4 mode + (16 or 8) len
    const capacityBytes = Math.floor((spec.dataBytes * 8 - headerBits) / 8);
    if (byteLen <= capacityBytes) return spec;
  }
  const maxSpec = VERSION_SPECS[VERSION_SPECS.length - 1]!;
  const maxHeaderBits = maxSpec.version >= 10 ? 20 : 12;
  const maxCap = Math.floor((maxSpec.dataBytes * 8 - maxHeaderBits) / 8);
  throw new Error(`QR payload too large (${byteLen} bytes > max ${maxCap} bytes).`);
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator: 0100
  pushBits(0b0100, 4);
  const maxBytes = Math.floor((spec.dataBytes * 8 - (spec.version >= 10 ? 20 : 12)) / 8);
  const payloadLen = Math.min(bytes.length, maxBytes);
  pushBits(payloadLen, spec.version >= 10 ? 16 : 8);
  for (let i = 0; i < payloadLen; i += 1) {
    pushBits(bytes[i]!, 8);
  }

  // Terminator (up to 4 zero bits)
  const totalDataBits = spec.dataBytes * 8;
  for (let i = 0; i < 4 && bits.length < totalDataBits; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataBytes);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i * 8 + j]!;
    }
    data[i] = b;
  }

  const pads = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataBytes; i += 1, p = (p + 1) % 2) {
    data[i] = pads[p]!;
  }

  // Split into RS blocks & interleave
  const blockDataLen = Math.floor(spec.dataBytes / spec.blocks);
  const extraBlocks = spec.dataBytes % spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];

  let offset = 0;
  for (let b = 0; b < spec.blocks; b += 1) {
    const len = blockDataLen + (b >= spec.blocks - extraBlocks ? 1 : 0);
    const slice = data.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.eccBytesPerBlock));
  }

  const out: number[] = [];
  const maxBlockLen = Math.max(...dataBlocks.map((db) => db.length));
  for (let i = 0; i < maxBlockLen; i += 1) {
    for (const db of dataBlocks) {
      if (i < db.length) out.push(db[i]!);
    }
  }
  for (let i = 0; i < spec.eccBytesPerBlock; i += 1) {
    for (const eb of eccBlocks) {
      out.push(eb[i]!);
    }
  }
  return new Uint8Array(out);
}

function setFinder(
  modules: boolean[][],
  isFunc: boolean[][],
  top: number,
  left: number,
  size: number,
): void {
  for (let dy = -1; dy <= 7; dy += 1) {
    for (let dx = -1; dx <= 7; dx += 1) {
      const y = top + dy;
      const x = left + dx;
      if (y < 0 || y >= size || x < 0 || x >= size) continue;
      const dark =
        dx >= 0 &&
        dx <= 6 &&
        dy >= 0 &&
        dy <= 6 &&
        (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
      modules[y]![x] = dark;
      isFunc[y]![x] = true;
    }
  }
}

function setAlignment(
  modules: boolean[][],
  isFunc: boolean[][],
  cy: number,
  cx: number,
): void {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const y = cy + dy;
      const x = cx + dx;
      const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
      modules[y]![x] = dark;
      isFunc[y]![x] = true;
    }
  }
}

function formatBitsForMask(mask: number): number {
  // Error correction Level L = 01
  const data = (0b01 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function writeFormat(modules: boolean[][], isFunc: boolean[][], size: number, mask: number): void {
  const bits = formatBitsForMask(mask);
  const bitAt = (i: number): boolean => ((bits >>> i) & 1) === 1;

  // ISO/IEC 18004 Copy 1 around top-left finder pattern using [row][col] coordinates:
  // b0..b5 -> (0..5, 8); b6 -> (7, 8); b7 -> (8, 8); b8 -> (8, 7); b9..b14 -> (8, 5..0).
  for (let i = 0; i <= 5; i += 1) {
    modules[i]![8] = bitAt(i);
    isFunc[i]![8] = true;
  }
  modules[7]![8] = bitAt(6);
  isFunc[7]![8] = true;
  modules[8]![8] = bitAt(7);
  isFunc[8]![8] = true;
  modules[8]![7] = bitAt(8);
  isFunc[8]![7] = true;
  for (let i = 9; i < 15; i += 1) {
    modules[8]![14 - i] = bitAt(i);
    isFunc[8]![14 - i] = true;
  }

  // ISO/IEC 18004 Copy 2:
  // b0..b7 -> (8, size-1..size-8); b8..b14 -> (size-7..size-1, 8).
  for (let i = 0; i < 8; i += 1) {
    modules[8]![size - 1 - i] = bitAt(i);
    isFunc[8]![size - 1 - i] = true;
  }
  for (let i = 8; i < 15; i += 1) {
    modules[size - 15 + i]![8] = bitAt(i);
    isFunc[size - 15 + i]![8] = true;
  }
  // Fixed dark module at (4*version + 9, 8) = (size - 8, 8).
  modules[size - 8]![8] = true;
  isFunc[size - 8]![8] = true;
}

function writeVersionInfo(modules: boolean[][], isFunc: boolean[][], version: number, size: number): void {
  if (version < 7) return;
  let rem = version;
  for (let i = 0; i < 12; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i += 1) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    modules[b]![a] = dark;
    isFunc[b]![a] = true;
    modules[a]![b] = dark;
    isFunc[a]![b] = true;
  }
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = chooseSpec(bytes.length);
  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  setFinder(modules, isFunc, 0, 0, size);
  setFinder(modules, isFunc, 0, size - 7, size);
  setFinder(modules, isFunc, size - 7, 0, size);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    modules[6]![i] = dark;
    isFunc[6]![i] = true;
    modules[i]![6] = dark;
    isFunc[i]![6] = true;
  }

  // Alignment patterns
  const al = spec.alignments;
  for (let i = 0; i < al.length; i += 1) {
    for (let j = 0; j < al.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) {
        continue;
      }
      setAlignment(modules, isFunc, al[i]!, al[j]!);
    }
  }

  writeFormat(modules, isFunc, size, 0);
  writeVersionInfo(modules, isFunc, spec.version, size);

  const codewords = buildCodewords(bytes, spec);
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        if (!isFunc[y]![x]) {
          let dark = false;
          if (bitIdx < codewords.length * 8) {
            dark = ((codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) === 1;
          }
          // Mask 0: (y + x) % 2 === 0
          if ((y + x) % 2 === 0) dark = !dark;
          modules[y]![x] = dark;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  return { version: spec.version, size, modules };
}

/** Converts a QR matrix to a single compact SVG `<path>` string for fast vector rendering. */
export function qrMatrixToSvgPath(qr: QrMatrix): string {
  let d = '';
  for (let y = 0; y < qr.size; y += 1) {
    const row = qr.modules[y]!;
    for (let x = 0; x < qr.size; x += 1) {
      if (row[x]) {
        d += `M${x},${y}h1v1h-1z`;
      }
    }
  }
  return d;
}
