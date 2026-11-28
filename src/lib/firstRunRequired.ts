import { scopedKey } from './storageScope';

/**
 * THE REQUIRED FIRST RUN's "still owed" MARKER, web (owner 2026-11-28: "We should force first item").
 * Mirror of mobile's services/firstRunRequired.
 *
 * A new owner's first run cannot end until the circle has a first item (a medication, an appointment or a
 * task). The wizard's own state dies with a reload, so this PERSISTED marker is what brings the owner back
 * to the item-choice step when Today next loads.
 *
 * SCOPE, tightly: written ONLY when the first run itself creates the person's FIRST circle (the automatic
 * circle after "Who are you caring for?", or Create circle when the list is KNOWN to be empty). It never
 * exists for an old empty circle, an invited helper, a joining recipient, a manager or a later second
 * circle. Cleared when the first item is saved, or when a fresh server read finds an item
 * (OverviewPage's resume) - it is never trusted on its own. Per user (scopedKey); the value is the circle
 * id. localStorage, every touch wrapped: a failure is "no marker", which never forces.
 */
const KEY = 'cc:firstRunRequired';

/**
 * WHEN THE REQUIRED-FIRST-ITEM RULE BEGAN (owner 2026-11-28). A circle created on or after this instant that is
 * still empty is forced to its first item even without a local marker (another phone, a reinstall, the web), so a
 * LEGACY empty circle is never forced. Defined once per app; a missing or unparsable `created_at` is never forced.
 */
export const FIRST_ITEM_REQUIRED_SINCE = '2026-11-28T00:00:00Z';

export function createdOnOrAfterRequiredSince(createdAt: string | null | undefined): boolean {
  if (typeof createdAt !== 'string' || createdAt === '') return false;
  const created = Date.parse(createdAt);
  return Number.isFinite(created) && created >= Date.parse(FIRST_ITEM_REQUIRED_SINCE);
}

export function markFirstRunRequired(circleId: string | null | undefined): void {
  if (!circleId) return;
  try {
    window.localStorage.setItem(scopedKey(KEY), circleId);
  } catch {
    // Storage unavailable: the run simply cannot resume after a reload.
  }
}

/** The circle this user's required first run is waiting on, or null (none, or a read failure). */
export function readFirstRunRequired(): string | null {
  try {
    const value = window.localStorage.getItem(scopedKey(KEY));
    return value ? value : null;
  } catch {
    return null;
  }
}

export function clearFirstRunRequired(): void {
  try {
    window.localStorage.removeItem(scopedKey(KEY));
  } catch {
    // Nothing to do.
  }
}
