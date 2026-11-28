import { describe, expect, it } from 'vitest';
import { APP_QR_TARGET_URL } from '../appFirst';
import { encodeQr, QR_MAX_BYTES } from '../qr';

// The generator was ALSO decoded with an independent decoder in a scratch run (jsQR, not a project dependency):
// the target URL, 1, 100 and 200 byte payloads and non-ASCII text all decoded back exactly. These tests pin the
// structure so it cannot regress without that tool.

function finderOk(m: boolean[][], x0: number, y0: number): boolean {
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 7; x++) {
      const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      const dark = ring !== 2;
      if (m[y0 + y][x0 + x] !== dark) return false;
    }
  }
  return true;
}

function formatBits(m: boolean[][]): number {
  // The copy around the top-left finder.
  const pos: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  return pos.reduce((acc, [x, y], i) => acc | ((m[y][x] ? 1 : 0) << i), 0);
}

describe('QR generator', () => {
  const m = encodeQr(APP_QR_TARGET_URL);

  it('POSITIVE: the download link is a version 4 symbol (33x33) with the three finders', () => {
    expect(m).toHaveLength(33);
    expect(m.every((row) => row.length === 33)).toBe(true);
    expect(finderOk(m, 0, 0)).toBe(true);
    expect(finderOk(m, 26, 0)).toBe(true);
    expect(finderOk(m, 0, 26)).toBe(true);
  });

  it('POSITIVE: timing patterns alternate and the fixed dark module is set', () => {
    for (let i = 8; i < 25; i++) {
      expect(m[6][i]).toBe(i % 2 === 0);
      expect(m[i][6]).toBe(i % 2 === 0);
    }
    expect(m[33 - 8][8]).toBe(true);
  });

  it('POSITIVE: the format bits are a valid BCH codeword for level M and one of the 8 masks', () => {
    const bits = formatBits(m) ^ 0x5412;
    expect(bits >>> 13).toBe(0); // level M = 00 in the top two of the 5 data bits
    let rem = bits >>> 10;
    const data = rem;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    expect(((data << 10) | rem) ^ 0x5412).toBe(formatBits(m));
  });

  it('is deterministic, and different text gives a different symbol', () => {
    expect(encodeQr(APP_QR_TARGET_URL)).toEqual(m);
    expect(encodeQr(APP_QR_TARGET_URL + 'x')).not.toEqual(m);
  });

  it('NEGATIVE: a payload that does not fit throws instead of drawing a broken code', () => {
    expect(() => encodeQr('x'.repeat(QR_MAX_BYTES + 1))).toThrow();
    expect(() => encodeQr('x'.repeat(QR_MAX_BYTES))).not.toThrow();
  });
});
