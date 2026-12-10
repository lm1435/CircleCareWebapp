// Time zone search aliases (owner, TestFlight build 12: "cent" showed "No matching time zones").
// POSITIVE: names, abbreviations, towns, states, Spanish and legacy spellings find the right zone first.
// NEGATIVE: junk matches nothing, substring noise never outranks the real zone, no alias is on the wrong
// continent, every alias target is a real zone in the picker list, and the table is the same as mobile's.
import fs from 'fs';
import path from 'path';
import aliases from '../timezoneAliases.json';
import fixture from '@/test/fixtures/timezoneAliases.parity.json';
import { buildTimezoneOptions, filterTimezoneOptions, listTimezones, TIMEZONE_REGIONS } from '../timezoneOptions';
import { LEGACY_ZONE_IDS, curatedZoneAliases, foldZoneSearch, zoneSearchPhrases } from '../timezoneSearch';

const options = buildTimezoneOptions('en', (r) => r);
const run = (q: string) => filterTimezoneOptions(options, q).map((o) => o.zone);
// The picker lists the engine's own spelling (Asia/Calcutta on older ICU, Asia/Kolkata on newer).
const sameZone = (a: string, b: string) => a === b || LEGACY_ZONE_IDS[a] === b || LEGACY_ZONE_IDS[b] === a;
const firstIs = (q: string, zone: string) => expect(sameZone(run(q)[0] ?? '', zone)).toBe(true);

describe('POSITIVE: the zone is found by what people actually type', () => {
  it.each([
    ['cent', 'America/Chicago'],
    ['central', 'America/Chicago'],
    ['CST', 'America/Chicago'],
    ['houston', 'America/Chicago'],
    ['texas', 'America/Chicago'],
    ['eastern', 'America/New_York'],
    ['EST', 'America/New_York'],
    ['miami', 'America/New_York'],
    ['pacific', 'America/Los_Angeles'],
    ['PST', 'America/Los_Angeles'],
    ['los angeles', 'America/Los_Angeles'],
    ['mexico', 'America/Mexico_City'],
    ['ciudad de mexico', 'America/Mexico_City'],
    ['london', 'Europe/London'],
    ['GMT', 'Europe/London'],
    ['IST', 'Asia/Kolkata'],
    ['Kolkata', 'Asia/Kolkata'],
    ['Calcutta', 'Asia/Kolkata'],
    ['Bogota', 'America/Bogota'],
    ['Bogotá', 'America/Bogota'],
  ])('%s -> %s is first', (query, zone) => firstIs(query, zone));

  it('"hora del centro" finds Mexico City among the first three', () => {
    expect(run('hora del centro').slice(0, 3)).toContain('America/Mexico_City');
  });

  it('central also lists Mexico City, Winnipeg and Regina near the top', () => {
    const found = run('central').slice(0, 8);
    for (const z of ['America/Chicago', 'America/Mexico_City', 'America/Winnipeg', 'America/Regina']) {
      expect(found).toContain(z);
    }
  });

  it('Intl adds standard and daylight, long and short names on top of the curated ones', () => {
    expect(zoneSearchPhrases('America/Chicago')).toEqual(
      expect.arrayContaining(['central standard time', 'central daylight time', 'cst', 'cdt'])
    );
  });

  it('legacy spellings share the aliases (Asia/Calcutta is India)', () => {
    expect(curatedZoneAliases('Asia/Calcutta')).toEqual(curatedZoneAliases('Asia/Kolkata'));
    expect(curatedZoneAliases('Asia/Calcutta')).toContain('Mumbai');
  });
});

describe('NEGATIVE: no noise, no wrong answers', () => {
  it('junk matches nothing', () => {
    expect(run('zzzz')).toEqual([]);
  });

  it('EST lists New York first and below it only after the real EST zones', () => {
    const found = run('EST');
    expect(found[0]).toBe('America/New_York');
    expect(found.indexOf('America/New_York')).toBeLessThan(found.indexOf('America/Detroit'));
    expect(found.indexOf('America/Detroit')).toBeLessThan(found.indexOf('America/Chicago'));
  });

  it('central ranks US Central above Berlin ("Central European Time"), which is still found', () => {
    const found = run('central');
    expect(found.indexOf('America/Chicago')).toBeLessThan(found.indexOf('Europe/Berlin'));
    expect(found).toContain('Europe/Berlin');
  });

  it('"ist" puts India (exact IST) before Pakistan (substring)', () => {
    const found = run('ist');
    expect(found.findIndex((z) => sameZone(z, 'Asia/Kolkata'))).toBeLessThan(found.indexOf('Asia/Karachi'));
  });

  it('houston and texas never list another continent', () => {
    expect(run('houston').every((z) => z.startsWith('America/'))).toBe(true);
    expect(run('texas').every((z) => z.startsWith('America/'))).toBe(true);
  });

  it('an empty query returns every option unchanged', () => {
    expect(filterTimezoneOptions(options, '  ')).toBe(options);
  });
});

describe('the alias table', () => {
  const table = aliases as Record<string, string[]>;
  const engine = new Set(listTimezones());

  it('every alias key is a zone in the picker list (current or legacy spelling), never invented', () => {
    const legacyOf = (z: string) => Object.entries(LEGACY_ZONE_IDS).filter(([, v]) => v === z).map(([k]) => k);
    for (const key of Object.keys(table)) {
      if (key === 'UTC') continue; // no region: the picker leaves Etc/UTC out
      expect([key, ...legacyOf(key)].some((z) => engine.has(z))).toBe(true);
    }
  });

  it('the biggest US/Canada cities each resolve to a North American zone only', () => {
    const cities = ['houston', 'dallas', 'austin', 'san antonio', 'miami', 'atlanta', 'boston', 'seattle',
      'las vegas', 'montreal', 'calgary', 'portland', 'columbus', 'hamilton', 'victoria', 'kingston'];
    for (const c of cities) {
      const zones = Object.entries(table).filter(([, l]) => l.some((a) => foldZoneSearch(a) === c)).map(([z]) => z);
      expect(zones.length).toBeGreaterThan(0);
      for (const z of zones) expect(z).toMatch(/^(America|Pacific\/Honolulu)/);
    }
  });

  it('PARITY: the table equals the shared fixture and the mobile copy', () => {
    expect(JSON.stringify(aliases)).toBe(JSON.stringify(fixture));
    const sibling = path.resolve(__dirname, '../../../../mobile/src/utils/timezoneAliases.json');
    if (fs.existsSync(sibling)) {
      const theirs = fs.readFileSync(sibling, 'utf8');
      expect(theirs).toBe(fs.readFileSync(path.resolve(__dirname, '../timezoneAliases.json'), 'utf8'));
      const engineSrc = (p: string) => fs.readFileSync(p, 'utf8');
      expect(engineSrc(path.resolve(__dirname, '../../../../mobile/src/utils/timezoneSearch.ts'))).toBe(
        engineSrc(path.resolve(__dirname, '../timezoneSearch.ts'))
      );
    }
  });

  it('regions keep their order', () => {
    expect(TIMEZONE_REGIONS[0]).toBe('America');
  });
});
