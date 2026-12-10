import type { FirstRunDraft } from '@/lib/firstRunDraft';
import { listTimezones } from '@/lib/timezoneOptions';
import { isSameTimezone } from '@/utils/timezone';

/**
 * The first run's "Where does {name} live?" page (1.4.6 time zone step), data rules.
 *
 * The circle is made only after sign-up, so the answer waits in the draft (`FirstRunDraft.timezone`).
 * ABSENT = automatic: the person kept the zone their browser reports, and the create sends NO `timezone` key
 * (the same rule as CreateCircleModal). PRESENT = a zone they picked under "Somewhere else" (an IANA id).
 * Mobile twin: the same field in services/firstRunDraft.
 */

/** Does this browser accept the id as a zone? */
function accepted(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The zone the browser reports, or null when it reports none or one it cannot use (then the page asks). */
export function detectBrowserZone(): string | null {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.trim() !== '' && accepted(zone) ? zone : null;
  } catch {
    return null;
  }
}

/** A zone the picker could have produced: one of the browser's own IANA ids (the set the backend validates against). */
export function isPickableZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.trim() === '') return false;
  return accepted(zone) && listTimezones().includes(zone);
}

/**
 * What the create call adds for the zone: `{}` (automatic) or `{ timezone }`.
 * Never for self-care (the recipient is the creator, whose device zone the automatic chain follows), never for a
 * zone that is not a real one (a damaged or hand-edited draft), never for the zone the browser already reports.
 */
export function timezoneForCreate(
  draft: Pick<FirstRunDraft, 'isSelfCare' | 'timezone'>,
  browser: string | null = detectBrowserZone()
): { timezone?: string } {
  if (draft.isSelfCare || !isPickableZone(draft.timezone)) return {};
  if (browser && isSameTimezone(draft.timezone, browser)) return {};
  return { timezone: draft.timezone };
}
