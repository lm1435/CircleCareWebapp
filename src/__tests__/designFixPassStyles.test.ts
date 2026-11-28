// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Design fix pass 1.4.4, G4 + G1: layered shadows and the badge-pulse keyframes live in the token
// file. Contrast itself is covered by a11yContrastTokens.test.tsx; this pins the SHAPE of the change.

const CSS = readFileSync(join(__dirname, '..', 'styles', 'globals.css'), 'utf8');

function token(name: string, from = 0): { value: string; index: number } | null {
  const re = new RegExp(`--${name}:\\s*([^;]+);`, 'g');
  re.lastIndex = from;
  const m = re.exec(CSS);
  return m ? { value: m[1]!.trim(), index: m.index } : null;
}
/** Layers of a box-shadow value: the top-level comma split (rgba() commas stay inside). */
function layers(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value.replace(/\/\*.*?\*\//g, '')) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}
/** Sum of the alpha channels: a rough "total weight" of a shadow. */
function weight(value: string): number {
  return layers(value).reduce((sum, l) => sum + Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(l)?.[1] ?? 0), 0);
}

describe('layered shadow tokens', () => {
  for (const name of ['shadow-sm', 'shadow-md', 'shadow-lg', 'shadow-xl']) {
    const light = token(name)!;
    const dark = token(name, light.index + 1)!;

    it(`P: ${name} is two layers in the light block and the dark block`, () => {
      expect(layers(light.value)).toHaveLength(2);
      expect(layers(dark.value)).toHaveLength(2);
    });

    it(`P: ${name} is a tight contact shadow plus the wide soft one`, () => {
      for (const v of [light.value, dark.value]) {
        const [contact, soft] = layers(v) as [string, string];
        const blur = (l: string) => Number(l.trim().split(/\s+/)[2]!.replace('px', ''));
        expect(blur(contact)).toBeLessThanOrEqual(4);
        expect(blur(soft)).toBeGreaterThan(blur(contact));
      }
    });

    it(`N: ${name} keeps the summed alpha within +/-10% of the ORIGINAL single layer`, () => {
      // Hard-coded originals (git HEAD): [light, dark] single-layer alpha.
      const OLD: Record<string, [number, number]> = {
        'shadow-sm': [0.04, 0.3],
        'shadow-md': [0.05, 0.34],
        'shadow-lg': [0.08, 0.4],
        'shadow-xl': [0.1, 0.46],
      };
      const [oldLight, oldDark] = OLD[name]!;
      const EPS = 1e-9;
      expect(weight(light.value)).toBeGreaterThanOrEqual(oldLight * 0.9 - EPS);
      expect(weight(light.value)).toBeLessThanOrEqual(oldLight * 1.1 + EPS);
      expect(weight(dark.value)).toBeGreaterThanOrEqual(oldDark * 0.9 - EPS);
      expect(weight(dark.value)).toBeLessThanOrEqual(oldDark * 1.1 + EPS);
    });
  }

  it('N: shadow-warm, shadow-btn and shadow-avatar-glow stay single-layer', () => {
    for (const name of ['shadow-warm', 'shadow-btn', 'shadow-avatar-glow']) {
      expect(layers(token(name)!.value)).toHaveLength(1);
    }
  });
});

describe('badge pulse', () => {
  it('P: the keyframes scale 0.8 -> 1 and the utility runs on the 200ms fade token', () => {
    expect(CSS).toMatch(/@keyframes cc-badge-pulse\s*{\s*from\s*{\s*transform:\s*scale\(0\.8\);\s*}\s*to\s*{\s*transform:\s*scale\(1\);/);
    expect(CSS).toMatch(/@utility animate-badge-pulse\s*{\s*animation:\s*cc-badge-pulse var\(--dur-fade\)/);
    expect(token('dur-fade')!.value).toBe('200ms');
  });

  it('N10: the global reduced-motion block still collapses animation durations', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration:\s*0\.01ms !important/);
  });
});
