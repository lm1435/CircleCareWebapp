import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EUROPEAN_EXTRA_TIME_ZONES,
  EUROPEAN_REGION_CODES,
  isEuropeanBrowser,
  isEuropeanDevice,
  regionOfLanguageTag,
} from '@/lib/marketingRegion';

describe('isEuropeanDevice', () => {
  it('P: a Europe/* time zone is Europe, case-insensitively', () => {
    expect(isEuropeanDevice({ timeZone: 'Europe/Paris', regionCode: null })).toBe(true);
    expect(isEuropeanDevice({ timeZone: 'europe/lisbon' })).toBe(true);
  });
  it('P: every listed non-Europe/* zone is Europe', () => {
    for (const zone of EUROPEAN_EXTRA_TIME_ZONES) {
      expect(isEuropeanDevice({ timeZone: zone }), zone).toBe(true);
      expect(isEuropeanDevice({ timeZone: zone.toUpperCase() }), zone).toBe(true);
    }
    expect(EUROPEAN_EXTRA_TIME_ZONES).toHaveLength(16);
  });
  it('P: every listed region code is Europe, lowercase too (27 EU + GB CH NO IS LI)', () => {
    expect(EUROPEAN_REGION_CODES).toHaveLength(32);
    for (const code of EUROPEAN_REGION_CODES) {
      expect(isEuropeanDevice({ regionCode: code }), code).toBe(true);
      expect(isEuropeanDevice({ regionCode: code.toLowerCase() }), code).toBe(true);
    }
  });
  it('P: a US zone with a French region is Europe (either signal is enough)', () => {
    expect(isEuropeanDevice({ timeZone: 'America/New_York', regionCode: 'FR' })).toBe(true);
  });
  it('P: a European zone with a US region is Europe', () => {
    expect(isEuropeanDevice({ timeZone: 'Europe/Berlin', regionCode: 'US' })).toBe(true);
  });
  it('N: US zone and US region is not Europe', () => {
    expect(isEuropeanDevice({ timeZone: 'America/Denver', regionCode: 'US' })).toBe(false);
  });
  it('N: missing or empty signals are not Europe', () => {
    expect(isEuropeanDevice({})).toBe(false);
    expect(isEuropeanDevice({ timeZone: null, regionCode: null })).toBe(false);
    expect(isEuropeanDevice({ timeZone: '', regionCode: '' })).toBe(false);
  });
  it('N: look-alikes are not Europe (Asia/Istanbul-style zones, TR, RU, UA, "Europe" without a slash)', () => {
    expect(isEuropeanDevice({ timeZone: 'Asia/Tokyo', regionCode: 'TR' })).toBe(false);
    expect(isEuropeanDevice({ regionCode: 'RU' })).toBe(false);
    expect(isEuropeanDevice({ timeZone: 'Europe' })).toBe(false);
    expect(isEuropeanDevice({ timeZone: 'Atlantic/Bermuda' })).toBe(false);
  });
});

describe('regionOfLanguageTag', () => {
  it('P: takes the region subtag, skipping a script', () => {
    expect(regionOfLanguageTag('fr-FR')).toBe('FR');
    expect(regionOfLanguageTag('pt_pt')).toBe('PT');
    expect(regionOfLanguageTag('zh-Hant-TW')).toBe('TW');
  });
  it('N: a bare language, an area code or nothing has no region', () => {
    expect(regionOfLanguageTag('fr')).toBeNull();
    expect(regionOfLanguageTag('es-419')).toBeNull();
    expect(regionOfLanguageTag(undefined)).toBeNull();
    expect(regionOfLanguageTag('')).toBeNull();
  });
});

describe('isEuropeanBrowser', () => {
  afterEach(() => vi.restoreAllMocks());
  function stub(timeZone: string, language: string, languages: string[] = [language]): void {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone } as never);
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
  }
  it('P: a European zone alone, or a European languages[0] region alone', () => {
    stub('Europe/Madrid', 'en-US');
    expect(isEuropeanBrowser()).toBe(true);
    stub('America/Chicago', 'en-US', ['de-DE', 'en-US']);
    expect(isEuropeanBrowser()).toBe(true);
  });
  it('P: a US zone with a French navigator.language', () => {
    stub('America/Chicago', 'fr-FR', ['en-US']);
    expect(isEuropeanBrowser()).toBe(true);
  });
  it('N: US zone, en-US, and a bare "fr" are not Europe', () => {
    stub('America/Chicago', 'en-US');
    expect(isEuropeanBrowser()).toBe(false);
    stub('America/Chicago', 'fr');
    expect(isEuropeanBrowser()).toBe(false);
  });
  it('N: a throwing Intl is not Europe, never an error', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(() => {
      throw new Error('locked down');
    });
    expect(isEuropeanBrowser()).toBe(false);
  });
});
