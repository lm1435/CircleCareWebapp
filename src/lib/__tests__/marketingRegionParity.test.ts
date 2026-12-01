import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// PARITY: the "is this device in Europe" lists and rule are mobile's, byte for byte.
const WEB = join(__dirname, '..', 'marketingRegion.ts');
const MOBILE = join(__dirname, '..', '..', '..', '..', 'mobile', 'src', 'utils', 'marketingRegion.ts');

function shared(file: string): string {
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf('/** Device region codes');
  const endMarker = 'return isEuropeanRegionCode(signals.regionCode) || isEuropeanTimeZone(signals.timeZone);\n}';
  const end = text.indexOf(endMarker) + endMarker.length;
  return text.slice(start, end);
}

describe.skipIf(!existsSync(MOBILE))('marketing region parity with mobile', () => {
  it('P: region codes, time-zone prefix, extra zones and the rule are identical', () => {
    const web = shared(WEB);
    expect(web.length).toBeGreaterThan(800);
    expect(web).toBe(shared(MOBILE));
  });
  it('N: the comparison really sees a difference', () => {
    expect(shared(WEB).replace("'GB'", "'XX'")).not.toBe(shared(MOBILE));
  });
});
