/**
 * PARITY: every screen string of the unified "Report for the doctor" is the SAME TEXT on web and mobile, in all
 * six languages (owner decision 2026-11-30: mobile's wording is the wording of record: curly apostrophes, the
 * ellipsis character, German formal "Sie"). Keys may differ; the text may not.
 *
 * The key map below is EXPLICIT: web key -> mobile key. A new web screen string with no entry fails the
 * "every web key is mapped" test, so a string can never ship on one platform only.
 * The PDF's own strings (`report.pdf.*`, `report.pattern.*`) are covered by src/pdf/__tests__/i18nParity.test.ts.
 *
 * Skips with a note when the mobile checkout is absent (like the pdf i18n parity test).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { LOCALE_REGISTRY, type LocaleEntry } from '@/i18n/locales';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_I18N = resolve(HERE, '..');
const MOBILE_LOCALES = resolve(HERE, '..', '..', '..', '..', 'mobile', 'src', 'i18n', 'locales');

const mobilePresent = existsSync(MOBILE_LOCALES);
if (!mobilePresent) console.info(`[doctorReportMobileParity] skipped: ${MOBILE_LOCALES} is not on disk.`);
const describeIfMobile = mobilePresent ? describe : describe.skip;

type Json = Record<string, unknown>;

/** Plural forms a key can carry (`_zero` is used by the report's counts in every language). */
const PLURAL_SUFFIXES = ['', '_zero', '_one', '_two', '_few', '_many', '_other'] as const;

/** [web key in report.json, mobile key under `report.`]; `plural` keys are compared in every plural form. */
const REPORT_KEY_MAP: ReadonlyArray<readonly [web: string, mobile: string, plural?: true]> = [
  ['title', 'title'],
  ['entryLink', 'entryLink'],
  ['intro', 'intro'],
  ['period', 'period'],
  ['periodNote', 'periodNote'],
  ['includeHeading', 'group.include'],
  ['notesHeading', 'group.notes'],
  ['section.about', 'section.about'],
  ['section.aboutHint', 'section.aboutHint'],
  ['section.meds', 'section.meds'],
  ['section.medsHint', 'section.medsHint'],
  ['section.doses', 'section.doses'],
  ['section.dosesHint', 'section.dosesHint'],
  ['section.vitals', 'section.vitals'],
  ['section.vitalsHint', 'section.vitalsHint'],
  ['section.visitNotes', 'section.visitNotes'],
  ['section.careNotes', 'section.careNotes'],
  ['section.asNeededLog', 'section.asNeededLog'],
  ['section.asNeededLogHint', 'section.asNeededLogHint'],
  ['count.meds', 'count.meds', true],
  ['count.none', 'count.none'],
  ['count.doses', 'count.doses', true],
  ['count.vitalTypes', 'count.vitalTypes', true],
  ['count.readings', 'count.readings', true],
  ['count.vitals', 'count.vitals'],
  ['count.visitNotes', 'count.visitNotes', true],
  ['count.careNotes', 'count.careNotes', true],
  ['count.error', 'count.error'],
  ['empty.doses', 'empty.doses'],
  ['empty.vitals', 'empty.vitals'],
  ['empty.meds', 'empty.meds'],
  ['empty.asNeededLog', 'empty.asNeededLog'],
  ['premiumLine', 'premiumLine'],
  ['premiumOwnerLink', 'premiumOwnerLink'],
  ['premiumLocked', 'premiumLocked'],
  ['premiumBadge', 'premium'],
  ['create', 'create'],
  ['generating', 'generating'],
  ['nothingToPrint', 'nothingToPrint'],
  ['leftOut', 'leftOut'],
  ['error', 'error'],
  ['dayRatings', 'dayRatings'],
  ['loadError', 'loadError'],
  ['privacy', 'privacy'],
];

/** [web key in meds.json, mobile key in the root `medicationHistory` block]. */
const MEDS_KEY_MAP: ReadonlyArray<readonly [web: string, mobile: string]> = [
  ['adherence.emptyHint', 'reportEmptyHint'],
  ['page.weekSummary', 'weekTaken'],
  ['page.weekReportLabel', 'weekReportLabel'],
  ['page.weekReportLink', 'weekReportLink'],
];

const LOCALES: readonly string[] = LOCALE_REGISTRY.filter((l) => !(l as LocaleEntry).base).map((l) => l.code);

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json;
}

function get(obj: unknown, dotted: string): unknown {
  return dotted.split('.').reduce<unknown>((o, k) => (o == null ? undefined : (o as Json)[k]), obj);
}

function leaves(obj: unknown, prefix = ''): string[] {
  if (obj === null || typeof obj !== 'object') return [prefix];
  return Object.entries(obj as Json).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
}

/** Every concrete [webPath, mobilePath] pair of an entry (a plural entry expands to each form either side has). */
function expand(
  web: Json,
  mobile: Json,
  webBase: string,
  mobileBase: string,
  plural?: true
): Array<[string, string]> {
  if (!plural) return [[webBase, mobileBase]];
  return PLURAL_SUFFIXES.map((s) => [`${webBase}${s}`, `${mobileBase}${s}`] as [string, string]).filter(
    ([w, m]) => get(web, w) !== undefined || get(mobile, m) !== undefined
  );
}

describeIfMobile('doctor report screen strings: web text === mobile text', () => {
  it('the locale list is the six shipped base languages', () => {
    expect([...LOCALES].sort()).toEqual(['de', 'en', 'es', 'fr', 'it', 'pt']);
  });

  describe.each(LOCALES)('%s', (locale) => {
    const mobile = readJson(resolve(MOBILE_LOCALES, `${locale}.json`));
    const webReport = readJson(resolve(WEB_I18N, locale, 'report.json'));
    const webMeds = readJson(resolve(WEB_I18N, locale, 'meds.json'));
    const mobileReport = mobile.report as Json;
    const mobileHistory = mobile.medicationHistory as Json;

    it.each(REPORT_KEY_MAP.map((e) => [...e]))('report.%s is the same text as mobile report.%s', (...entry) => {
      const [webKey, mobileKey, plural] = entry as [string, string, true | undefined];
      const pairs = expand(webReport, mobileReport, webKey, mobileKey, plural);
      expect(pairs.length).toBeGreaterThan(0);
      for (const [w, m] of pairs) {
        const mobileText = get(mobileReport, m);
        expect(typeof mobileText, `mobile report.${m} missing`).toBe('string');
        expect(get(webReport, w), `web report.${w}`).toBe(mobileText);
      }
    });

    it.each(MEDS_KEY_MAP.map((e) => [...e]))('meds.%s is the same text as mobile medicationHistory.%s', (webKey, mobileKey) => {
      const mobileText = get(mobileHistory, mobileKey as string);
      expect(typeof mobileText, `mobile medicationHistory.${mobileKey} missing`).toBe('string');
      expect(get(webMeds, webKey as string)).toBe(mobileText);
    });

    it('every web screen string (report.json outside pdf/pattern) is in the key map', () => {
      const mapped = new Set<string>();
      for (const [w, m, plural] of REPORT_KEY_MAP) {
        for (const [wp] of expand(webReport, mobileReport, w, m, plural)) mapped.add(wp);
      }
      const unmapped = leaves(webReport).filter(
        (k) => !k.startsWith('pdf.') && !k.startsWith('pattern.') && !mapped.has(k)
      );
      expect(unmapped).toEqual([]);
    });
  });

  it('N: the old, softer wording is gone (privacy line says "report", weekly label does not say "adherence report")', () => {
    for (const locale of LOCALES) {
      const webReport = readJson(resolve(WEB_I18N, locale, 'report.json'));
      const webMeds = readJson(resolve(WEB_I18N, locale, 'meds.json'));
      expect(String(get(webReport, 'privacy'))).not.toMatch(/\bsummary\b|\bresumen\b/i);
      expect(String(get(webMeds, 'page.weekReportLabel'))).not.toMatch(/adherence report/i);
    }
  });

  it('N: German keeps the formal "Sie" (no informal du-form in the screen strings)', () => {
    const de = readJson(resolve(WEB_I18N, 'de', 'report.json'));
    const text = REPORT_KEY_MAP.flatMap(([w, , p]) =>
      (p ? PLURAL_SUFFIXES.map((s) => `${w}${s}`) : [w]).map((k) => get(de, k)).filter((v) => typeof v === 'string')
    ).join(' ');
    expect(text).not.toMatch(/\b(Wähle|Markiere|Gehe|versuche|dein|deine|deinen)\b/);
  });
});
