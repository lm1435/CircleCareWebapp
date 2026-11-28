/**
 * A tiny, dependency-free QR Code generator (byte mode, error correction M, versions 1 to 10, so up to 213
 * bytes). It exists so the desktop "Get the app on your phone" card draws its code LOCALLY: a third-party QR
 * web service would see every visitor (and, on the invite card, could see more). Follows ISO/IEC 18004 and
 * the structure of the public-domain-style reference implementations (finder, timing, alignment and version
 * patterns; Reed-Solomon over GF(256); the 8 masks scored by the four standard penalty rules).
 *
 * Proof it is a real code: the unit test renders the matrix to pixels and decodes it with an independent
 * decoder in a scratch run (reported); the committed test checks the structure (function patterns, format
 * bits, capacity, determinism) because the decoder is not a project dependency.
 */

/** ECC level M, indexed by version (1..10). */
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const NUM_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const MAX_VERSION = 10;

export type QrMatrix = boolean[][];

function rawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

function dataCodewords(ver: number): number {
  return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ver] * NUM_BLOCKS[ver];
}

/** Largest payload (in bytes) this generator can encode. */
export const QR_MAX_BYTES = Math.floor((dataCodewords(MAX_VERSION) * 8 - (4 + 16)) / 8);

// ── Reed-Solomon ─────────────────────────────────────────────────────────────

function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree: number): number[] {
  const result: number[] = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result: number[] = new Array(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ (result.shift() as number);
    result.push(0);
    divisor.forEach((coef, i) => {
      result[i] ^= gfMultiply(coef, factor);
    });
  }
  return result;
}

// ── Matrix construction ──────────────────────────────────────────────────────

function alignmentPositions(ver: number): number[] {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = ver * 4 + 10; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
  return result;
}

function bchFormat(data: number): number {
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersion(ver: number): number {
  let rem = ver;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (ver << 12) | rem;
}

interface Grid {
  size: number;
  modules: boolean[][];
  isFunction: boolean[][];
}

function setFunction(g: Grid, x: number, y: number, dark: boolean): void {
  g.modules[y][x] = dark;
  g.isFunction[y][x] = true;
}

function drawFinder(g: Grid, cx: number, cy: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      const x = cx + dx;
      const y = cy + dy;
      if (x >= 0 && x < g.size && y >= 0 && y < g.size) setFunction(g, x, y, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignment(g: Grid, cx: number, cy: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) setFunction(g, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
}

function drawFormatBits(g: Grid, mask: number): void {
  // Level M = 0b00.
  const bits = bchFormat((0 << 3) | mask);
  const bit = (i: number) => ((bits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i++) setFunction(g, 8, i, bit(i));
  setFunction(g, 8, 7, bit(6));
  setFunction(g, 8, 8, bit(7));
  setFunction(g, 7, 8, bit(8));
  for (let i = 9; i < 15; i++) setFunction(g, 14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) setFunction(g, g.size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) setFunction(g, 8, g.size - 15 + i, bit(i));
  setFunction(g, 8, g.size - 8, true);
}

function drawFunctionPatterns(g: Grid, ver: number): void {
  for (let i = 0; i < g.size; i++) {
    setFunction(g, 6, i, i % 2 === 0);
    setFunction(g, i, 6, i % 2 === 0);
  }
  drawFinder(g, 3, 3);
  drawFinder(g, g.size - 4, 3);
  drawFinder(g, 3, g.size - 4);
  const align = alignmentPositions(ver);
  const n = align.length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      drawAlignment(g, align[i], align[j]);
    }
  }
  drawFormatBits(g, 0);
  if (ver >= 7) {
    const bits = bchVersion(ver);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = g.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(g, a, b, dark);
      setFunction(g, b, a, dark);
    }
  }
}

function drawCodewords(g: Grid, data: number[]): void {
  let i = 0;
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < g.size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? g.size - 1 - vert : vert;
        if (!g.isFunction[y][x] && i < data.length * 8) {
          g.modules[y][x] = ((data[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          i++;
        }
      }
    }
  }
}

function applyMask(g: Grid, mask: number): void {
  for (let y = 0; y < g.size; y++) {
    for (let x = 0; x < g.size; x++) {
      let invert: boolean;
      switch (mask) {
        case 0: invert = (x + y) % 2 === 0; break;
        case 1: invert = y % 2 === 0; break;
        case 2: invert = x % 3 === 0; break;
        case 3: invert = (x + y) % 3 === 0; break;
        case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
        case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
        case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        default: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      }
      if (!g.isFunction[y][x] && invert) g.modules[y][x] = !g.modules[y][x];
    }
  }
}

function penalty(g: Grid): number {
  const n = g.size;
  let result = 0;
  const finderLike = (run: number[]): number => {
    // 1:1:3:1:1 with 4 light modules either side
    const core = run[1];
    const ok = core > 0 && run[2] === core && run[3] === core * 3 && run[4] === core && run[5] === core;
    return (ok && run[0] >= core * 4 && run[6] >= core ? 1 : 0) + (ok && run[6] >= core * 4 && run[0] >= core ? 1 : 0);
  };
  const scanLine = (get: (i: number) => boolean): number => {
    let score = 0;
    const runs: number[] = [];
    let color = get(0);
    let len = 1;
    for (let i = 1; i < n; i++) {
      if (get(i) === color) len++;
      else {
        runs.push(len);
        if (len >= 5) score += len - 2;
        color = get(i);
        len = 1;
      }
    }
    runs.push(len);
    if (len >= 5) score += len - 2;
    // Pad with light borders for the finder-like pattern, then look for the 7-run window starting on a dark run.
    const firstDark = get(0);
    const padded = [n, ...runs, n];
    const startsAt = firstDark ? 1 : 2; // index in `padded` of the first dark run
    for (let i = startsAt; i + 6 < padded.length; i += 2) score += 40 * finderLike(padded.slice(i - 1, i + 6)) ;
    return score;
  };
  for (let y = 0; y < n; y++) result += scanLine((x) => g.modules[y][x]);
  for (let x = 0; x < n; x++) result += scanLine((y) => g.modules[y][x]);
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const c = g.modules[y][x];
      if (c === g.modules[y][x + 1] && c === g.modules[y + 1][x] && c === g.modules[y + 1][x + 1]) result += 3;
    }
  }
  let dark = 0;
  for (const row of g.modules) for (const c of row) if (c) dark++;
  const total = n * n;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  return result + Math.max(0, k) * 10;
}

/** Encode UTF-8 text. Throws when it does not fit (the caller falls back to showing the link only). */
export function encodeQr(text: string): QrMatrix {
  const bytes = Array.from(new TextEncoder().encode(text));
  let ver = 1;
  for (; ver <= MAX_VERSION; ver++) {
    const ccBits = ver < 10 ? 8 : 16;
    if (4 + ccBits + bytes.length * 8 <= dataCodewords(ver) * 8) break;
  }
  if (ver > MAX_VERSION) throw new Error('QR payload too long');

  // Bit stream: mode 0100 (byte), char count, data, terminator, padding.
  const bits: number[] = [];
  const push = (value: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, ver < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capBits = dataCodewords(ver) * 8;
  push(0, Math.min(4, capBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capBits; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }

  // Split into blocks, add Reed-Solomon, interleave.
  const numBlocks = NUM_BLOCKS[ver];
  const blockEcc = ECC_PER_BLOCK[ver];
  const rawCodewords = Math.floor(rawDataModules(ver) / 8);
  const numShort = numBlocks - (rawCodewords % numBlocks);
  const shortLen = Math.floor(rawCodewords / numBlocks);
  const divisor = rsDivisor(blockEcc);
  const blocks: number[][] = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const len = shortLen - blockEcc + (i < numShort ? 0 : 1);
    const dat = data.slice(k, k + len);
    k += len;
    const ecc = rsRemainder(dat, divisor);
    if (i < numShort) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const all: number[] = [];
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortLen - blockEcc || j >= numShort) all.push(block[i]);
    });
  }

  const size = ver * 4 + 17;
  const g: Grid = {
    size,
    modules: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    isFunction: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
  };
  drawFunctionPatterns(g, ver);
  drawCodewords(g, all);

  let best = 0;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    applyMask(g, m);
    drawFormatBits(g, m);
    const score = penalty(g);
    if (score < bestScore) {
      best = m;
      bestScore = score;
    }
    applyMask(g, m); // undo
  }
  applyMask(g, best);
  drawFormatBits(g, best);
  return g.modules;
}
