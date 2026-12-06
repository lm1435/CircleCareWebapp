/**
 * 1.4.6 (H17f/H19): the "deleted medication keeps its history" and "appointment delete warns about notes" strings
 * must read the SAME on web and phone in every locale. mobile/src/__tests__/i18n/deleteKeepStrings.test.ts holds the
 * identical fixture; if one platform's wording moves, its test fails until the fixture (and so the other platform) moves.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import fixture from './deleteKeepStrings.fixture.json';

const root = path.resolve(__dirname, '..');
const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-PT'] as const;

function get(obj: any, p: string): unknown {
  return p.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

describe('delete / keep-history wording matches the phone app', () => {
  for (const loc of LOCALES) {
    const calendar = JSON.parse(fs.readFileSync(path.join(root, loc, 'calendar.json'), 'utf8'));
    for (const [key, expected] of Object.entries((fixture as any).strings[loc])) {
      it(`${loc}: ${key}`, () => {
        expect(get(calendar, key)).toBe(expected);
      });
    }
  }
});
