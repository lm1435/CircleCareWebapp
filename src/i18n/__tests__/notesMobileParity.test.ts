import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fixture from './__fixtures__/notesMobileParity.json';

/**
 * PARITY (owner 2026-11-30): the daily-notes words of the new form, note detail and note card are the SAME
 * on web and mobile, in every language. The fixture holds mobile's values (mobile/src/i18n/locales: the
 * notes.* keys of docs/mocks-144/notes-composer/strings.md, the moods, categories, the "Seen by" sentences,
 * edit.discard.*, common.change / edit / delete). A web value that drifts from it fails here. fr-CA and
 * pt-PT resolve through fr and pt, as i18next does on both platforms.
 */
const ROOT = join(__dirname, '..');

function webValue(locale: string, key: string): string | undefined {
  const [ns, path] = key.split(':');
  const read = (loc: string): unknown => {
    try {
      return JSON.parse(readFileSync(join(ROOT, loc, `${ns}.json`), 'utf8'));
    } catch {
      return undefined;
    }
  };
  const dig = (obj: unknown): string | undefined =>
    path
      .split('.')
      .reduce<unknown>(
        (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
        obj
      ) as string | undefined;
  const base = locale === 'fr-CA' ? 'fr' : locale === 'pt-PT' ? 'pt' : undefined;
  return dig(read(locale)) ?? (base ? dig(read(base)) : undefined);
}

const locales = fixture.locales as Record<string, Record<string, string>>;

describe('notes copy: web says what mobile says', () => {
  for (const [locale, entries] of Object.entries(locales)) {
    it.each(Object.entries(entries))(`${locale}: %s`, (key, mobile) => {
      expect(webValue(locale, key)).toBe(mobile);
    });
  }

  it('P: the fixture covers the new keys in every web language', () => {
    for (const locale of Object.keys(locales)) {
      for (const key of [
        'notes:newNote',
        'notes:editNote',
        'notes:bodyPlaceholder',
        'notes:detailsLabel',
        'notes:detailsEmpty',
        'notes:detailsHint',
        'notes:moreActions',
        'notes:shellSubtitle',
      ]) {
        expect(locales[locale][key], `${locale} ${key}`).toBeTruthy();
      }
    }
    expect(Object.keys(locales).sort()).toEqual(['de', 'en', 'es', 'fr', 'fr-CA', 'it', 'pt', 'pt-PT']);
  });

  it('N: the pre-redesign web wording of the field is gone (the placeholder is no longer the question)', () => {
    expect(webValue('en', 'notes:bodyPlaceholder')).toBe('Meals, mood, visits, anything worth sharing');
    expect(webValue('en', 'notes:bodyPlaceholder')).not.toBe(webValue('en', 'notes:composer.placeholder'));
  });
});
