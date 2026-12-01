// Is this device in Europe? Decides whether the sign-up screen asks for marketing-email consent.
//
// The constants and the three `isEuropean*` functions below are mobile's `src/utils/marketingRegion.ts`,
// byte for byte (`marketingRegionParity.test.ts` compares them). Only the browser signals at the bottom are web's:
// the time zone from Intl, and the region subtag of navigator.language / navigator.languages[0]
// (a bare "fr" has no region and counts as no signal).

/** Device region codes (ISO 3166-1 alpha-2): the 27 EU countries plus GB, CH, NO, IS, LI. */
export const EUROPEAN_REGION_CODES: readonly string[] = [
  // The 27 EU member states.
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT',
  'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  // United Kingdom, Switzerland, Norway, Iceland, Liechtenstein.
  'GB', 'CH', 'NO', 'IS', 'LI',
];

/** Any IANA zone with this prefix is European (compared case-insensitively). */
export const EUROPEAN_TIME_ZONE_PREFIX = 'Europe/';

/** European zones outside the `Europe/*` family: islands, Cyprus, Ceuta and EU overseas regions. */
export const EUROPEAN_EXTRA_TIME_ZONES: readonly string[] = [
  'Atlantic/Canary',
  'Atlantic/Madeira',
  'Atlantic/Azores',
  'Atlantic/Reykjavik',
  'Atlantic/Faroe',
  'Arctic/Longyearbyen',
  'Asia/Nicosia',
  'Asia/Famagusta',
  'Africa/Ceuta',
  'America/Guadeloupe',
  'America/Martinique',
  'America/Cayenne',
  'America/Marigot',
  'America/St_Barthelemy',
  'Indian/Reunion',
  'Indian/Mayotte',
];

const REGION_SET: ReadonlySet<string> = new Set(EUROPEAN_REGION_CODES);
const ZONE_SET: ReadonlySet<string> = new Set(EUROPEAN_EXTRA_TIME_ZONES.map((z) => z.toLowerCase()));

export interface EuropeanDeviceSignals {
  /** IANA time zone of the device, e.g. "Europe/Paris". */
  timeZone?: string | null;
  /** Device region code, e.g. the "FR" of fr-FR. */
  regionCode?: string | null;
}

export function isEuropeanRegionCode(regionCode: string | null | undefined): boolean {
  if (typeof regionCode !== 'string') return false;
  return REGION_SET.has(regionCode.trim().toUpperCase());
}

export function isEuropeanTimeZone(timeZone: string | null | undefined): boolean {
  if (typeof timeZone !== 'string') return false;
  const zone = timeZone.trim().toLowerCase();
  if (zone.length === 0) return false;
  return zone.startsWith(EUROPEAN_TIME_ZONE_PREFIX.toLowerCase()) || ZONE_SET.has(zone);
}

export function isEuropeanDevice(signals: EuropeanDeviceSignals | null | undefined): boolean {
  if (!signals) return false;
  return isEuropeanRegionCode(signals.regionCode) || isEuropeanTimeZone(signals.timeZone);
}

/** "fr-FR" -> "FR", "zh-Hant-TW" -> "TW", "es-419" and a bare "fr" -> null. */
export function regionOfLanguageTag(tag: string | null | undefined): string | null {
  if (typeof tag !== 'string') return null;
  const parts = tag.trim().split(/[-_]/);
  for (let i = 1; i < parts.length; i++) {
    if (/^[A-Za-z]{2}$/.test(parts[i])) return parts[i].toUpperCase();
    if (/^[A-Za-z]{1,8}$/.test(parts[i]) && parts[i].length === 4) continue; // script subtag
    if (/^\d{3}$/.test(parts[i])) return null; // UN M.49 area (es-419): not a country
    if (parts[i].length === 1) return null; // extension/private-use singleton: stop
  }
  return null;
}

/** The browser's own signals. Never throws (a locked-down browser just reads as "not Europe"). */
export function isEuropeanBrowser(): boolean {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const nav = typeof navigator === 'undefined' ? null : navigator;
    const regions = [nav?.language, nav?.languages?.[0]].map(regionOfLanguageTag);
    return (
      isEuropeanDevice({ timeZone, regionCode: regions[0] }) ||
      isEuropeanDevice({ timeZone: null, regionCode: regions[1] })
    );
  } catch {
    return false;
  }
}
