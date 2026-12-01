/**
 * PARITY: the care-note character counter says the same thing on mobile and web, in every language both ship.
 * The agreed wording is in __fixtures__/noteCounterCopyParity.json (byte-identical copy in
 * mobile/src/__tests__/fixtures).
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, '__fixtures__', 'noteCounterCopyParity.json'), 'utf8')
) as {
  keys: Record<string, { mobile: string; web: string }>;
  locales: Record<string, Record<string, string>>;
};

function get(obj: unknown, dotted: string): unknown {
  return dotted.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), obj);
}

describe('care note counter copy parity', () => {
  const cases = Object.entries(fixture.locales).flatMap(([locale, lines]) =>
    Object.entries(lines).map(([id, text]) => [locale, id, text] as const)
  );
  it.each(cases)('%s %s', (locale, id, expected) => {
    const json = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', locale, 'notes.json'), 'utf8')
    );
    expect(get(json, fixture.keys[id].web)).toBe(expected);
  });
});
