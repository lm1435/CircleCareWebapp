/**
 * TIME ZONE SEARCH (shared by the onboarding step and the circle settings picker, mobile and web).
 *
 * THIS FILE IS BYTE-IDENTICAL ON BOTH PLATFORMS (mobile src/utils, web src/lib) and so is
 * `timezoneAliases.json`; a test on each side fails when either drifts. It imports nothing but that JSON.
 *
 * People search for the NAME of their time ("Central", "CST", "Eastern") or their town ("Houston", "Texas"),
 * not for the anchor city the list shows ("Chicago", "New York"). Each zone therefore searches against:
 *   1. its city label and IANA id and region heading (the old behaviour),
 *   2. the CURATED aliases in timezoneAliases.json (zone names, abbreviations, states, countries, big cities,
 *      Spanish variants). This layer is guaranteed; Hermes may not know long zone names,
 *   3. the zone names the engine's own Intl reports (long and short, standard and daylight, in English).
 *
 * RANK (lower sorts first), for the whole query against the city + alias + Intl phrases:
 *   0 a phrase equals the query        ("est" -> New York's "EST")
 *   1 a phrase starts with the query   ("cent" -> "Central")
 *   2 a word of a phrase starts with it ("standard" -> "Central Standard Time")
 *   3 a phrase contains it              ("ist" -> "Pakistan")
 *   4 every query word is somewhere in city + id + region + aliases (the old "contains every word" rule)
 * Ties break by the zone's position in timezoneAliases.json (US/Canada anchors first, so "EST" lists New York
 * before Detroit and "central" lists Chicago before Berlin), then by the caller's own order. Region blocks are
 * ordered by their best rank, then by the curated priority of that best row, then by the caller's region order.
 */
import ALIASES from './timezoneAliases.json';

const TABLE = ALIASES as Record<string, string[]>;
const PRIORITY = new Map<string, number>(Object.keys(TABLE).map((zone, i) => [zone, i]));

/** Spellings an engine may report for a zone the table names by its current id. */
export const LEGACY_ZONE_IDS: Record<string, string> = {
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Europe/Kiev': 'Europe/Kyiv',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Fort_Wayne': 'America/Indiana/Indianapolis',
  'US/Eastern': 'America/New_York',
  'US/Central': 'America/Chicago',
  'US/Mountain': 'America/Denver',
  'US/Pacific': 'America/Los_Angeles',
  'US/Arizona': 'America/Phoenix',
  'US/Alaska': 'America/Anchorage',
  'US/Hawaii': 'Pacific/Honolulu',
};

/** Case-, accent- and punctuation-insensitive search form ("Ciudad de México" -> "ciudad de mexico"). */
export function foldZoneSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0080-￿]+/g, ' ')
    .trim();
}

export function canonicalSearchZone(zone: string): string {
  return LEGACY_ZONE_IDS[zone] ?? zone;
}

/** The curated aliases of a zone (empty when it has none). */
export function curatedZoneAliases(zone: string): readonly string[] {
  return TABLE[canonicalSearchZone(zone)] ?? [];
}

const intlCache = new Map<string, string[]>();

/** "Central Standard Time", "CDT"... as the engine names the zone in English. Empty where Intl cannot. */
export function intlZoneNames(zone: string): string[] {
  const hit = intlCache.get(zone);
  if (hit) return hit;
  const names = new Set<string>();
  for (const style of ['long', 'short'] as const) {
    try {
      const fmt = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: style });
      for (const date of [new Date(Date.UTC(2024, 0, 15, 12)), new Date(Date.UTC(2024, 6, 15, 12))]) {
        const name = fmt.formatToParts(date).find((p) => p.type === 'timeZoneName')?.value;
        // "GMT-6" / "GMT+05:30" are offsets, not names.
        if (name && !/^(GMT|UTC)[+\-−]/.test(name)) names.add(name);
      }
    } catch {
      // Hermes may lack long names or the zone: the curated table still covers it.
    }
  }
  const out = [...names];
  intlCache.set(zone, out);
  return out;
}

/** Every folded phrase a zone is searched by besides its city: curated aliases plus (optionally) Intl names. */
export function zoneSearchPhrases(zone: string, useIntl = true): string[] {
  const canon = canonicalSearchZone(zone);
  // A legacy spelling (Asia/Calcutta) is also found by the current city name (Kolkata).
  const current = canon !== zone ? [canon.split('/').pop() ?? ''] : [];
  const raw = [...current, ...curatedZoneAliases(zone), ...(useIntl ? intlZoneNames(zone) : [])];
  return [...new Set(raw.map(foldZoneSearch).filter(Boolean))];
}

export interface SearchableZone {
  zone: string;
  /** Localised city label shown on the row. */
  city: string;
  /** Folded "city + id + region heading" haystack (the old search text). */
  haystack: string;
  /** The caller's region order (lower first). */
  regionIndex: number;
  region: string;
}

/** Rank of one zone for a folded query, or null when it does not match. */
export function rankZone(q: string, item: SearchableZone, useIntl = true): number | null {
  const phrases = [foldZoneSearch(item.city), ...zoneSearchPhrases(item.zone, useIntl)];
  let best = 99;
  for (const p of phrases) {
    let r = 99;
    if (p === q) r = 0;
    else if (p.startsWith(q)) r = 1;
    else if (` ${p}`.includes(` ${q}`)) r = 2;
    else if (p.includes(q)) r = 3;
    if (r < best) best = r;
    if (best === 0) break;
  }
  if (best < 99) return best;
  const words = q.split(' ');
  const hay = `${item.haystack} ${phrases.join(' ')}`;
  return words.every((w) => hay.includes(w)) ? 4 : null;
}

/** Position of a zone in the curated table (anchors first); zones without aliases sort after. */
export function zonePriority(zone: string): number {
  return PRIORITY.get(canonicalSearchZone(zone)) ?? 10000;
}

/**
 * Filter and order zones for `query`. An empty query returns the items untouched. Otherwise: only matches,
 * region blocks ordered by their best rank, rows inside a block by rank then {@link zonePriority} then input order.
 */
export function searchZones<T extends SearchableZone>(items: readonly T[], query: string, useIntl = true): T[] {
  const q = foldZoneSearch(query);
  if (!q) return [...items];
  const ranked: { item: T; rank: number; index: number }[] = [];
  items.forEach((item, index) => {
    const rank = rankZone(q, item, useIntl);
    if (rank !== null) ranked.push({ item, rank, index });
  });
  // A block's standing: its best rank, then the curated priority of that best row (so the US/UK anchors beat an
  // obscure zone that happens to share the abbreviation), then the caller's region order.
  const block = new Map<string, { rank: number; priority: number }>();
  for (const r of ranked) {
    const cur = block.get(r.item.region);
    const priority = zonePriority(r.item.zone);
    if (!cur || r.rank < cur.rank || (r.rank === cur.rank && priority < cur.priority)) {
      block.set(r.item.region, { rank: r.rank, priority });
    }
  }
  ranked.sort((a, b) => {
    const ba = block.get(a.item.region)!;
    const bb = block.get(b.item.region)!;
    return (
      ba.rank - bb.rank ||
      ba.priority - bb.priority ||
      a.item.regionIndex - b.item.regionIndex ||
      a.rank - b.rank ||
      zonePriority(a.item.zone) - zonePriority(b.item.zone) ||
      a.index - b.index
    );
  });
  return ranked.map((r) => r.item);
}
