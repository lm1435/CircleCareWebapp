// "That link is for a circle this account isn't in": the decision for a link to
// /circles/:circleId/... whose circle is not in the signed-in account's list.
//
// AppLayout calls `decideCircleLinkNotMember` once the circle read has been
// refused; the circle list page shows the notice. Twin of mobile's rule (same
// wording, same cases). The circle id never leaves this decision: it is not in
// the router state, the URL it lands on, or analytics.

export type CircleLinkSource = 'email_link' | 'deep_link';

/** Router state carried to /circles (read once by the circle list page, then removed). */
export interface CircleLinkNotMemberState {
  circleLinkNotMember: CircleLinkSource;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Circles that rendered in this page load, per account (in memory only). A circle that is refused
 * AFTER the person saw it was lost (removed / deleted), not opened from a stray link: it keeps the
 * access-removed state, even if they left for Settings and came back with Back.
 */
const seen = new Set<string>();

export function markCircleSeen(userId: string | undefined, circleId: string): void {
  seen.add(`${userId ?? ''}:${circleId}`);
}

export function wasCircleSeen(userId: string | undefined, circleId: string): boolean {
  return seen.has(`${userId ?? ''}:${circleId}`);
}

/** Circle sub-routes (router.tsx). `welcome` (the invitee flow) is deliberately absent. */
const CIRCLE_SECTIONS: ReadonlySet<string> = new Set([
  'calendar',
  'meds',
  'tasks',
  'notes',
  'activity',
  'emergency',
  'report',
  'providers',
  'documents',
  'vitals',
  'members',
  'settings',
  'daily-update',
  'routine-check-in',
  'notifications',
]);

export type CircleLinkDecision = 'show' | 'wait' | 'no';

export interface CircleLinkInput {
  /** The :circleId route param. */
  circleId: string | undefined;
  /** location.pathname, used to refuse unknown route shapes and the invite/join flow. */
  pathname: string;
  /** The circle read was refused (FORBIDDEN / NOT_FOUND). */
  accessLost: 'FORBIDDEN' | 'NOT_FOUND' | null;
  /** This circle rendered earlier in this page session (it was lost while open, not a link). */
  seenThisSession: boolean;
  online: boolean;
  list: {
    /** The list read answered successfully (not loading, not errored). */
    isSuccess: boolean;
    isPending: boolean;
    ids: readonly string[] | undefined;
  };
}

/** True for the exact route shape `/circles/<uuid>[/<known section>[/...]]` (and the bare circle home). */
export function isLinkableCircleRoute(circleId: string | undefined, pathname: string): boolean {
  if (!circleId || !UUID_RE.test(circleId)) return false;
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] !== 'circles' || parts[1] !== circleId) return false;
  return parts.length === 2 || CIRCLE_SECTIONS.has(parts[2]);
}

/**
 * 'show': the list was read and does not hold the circle: go to the list with the notice.
 * 'wait': the link is well formed and refused but the list has not answered yet.
 * 'no':   everything else (malformed link, circle in the list, list failed, offline, ...).
 */
export function decideCircleLinkNotMember(input: CircleLinkInput): CircleLinkDecision {
  if (!input.accessLost || input.seenThisSession) return 'no';
  if (!isLinkableCircleRoute(input.circleId, input.pathname)) return 'no';
  if (!input.online) return 'no';
  if (input.list.isPending) return 'wait';
  if (!input.list.isSuccess || !input.list.ids) return 'no';
  return input.list.ids.includes(input.circleId as string) ? 'no' : 'show';
}

/**
 * The same rule for an email deep link `/open/<target>?c=<id>`: the router state to send to the
 * circle list with, or null (no usable id, new-circle, circle is the viewer's, list not read,
 * offline). `src` is the sanitised tag of lib/openLink.ts ('none' when the URL had no `src`).
 */
export function openLinkNotMemberState(input: {
  target: string;
  circleId: string | null;
  src: string;
  online: boolean;
  /** The circle ids from a SUCCESSFUL list read, else undefined. */
  ids: readonly string[] | undefined;
}): CircleLinkNotMemberState | null {
  const { target, circleId, ids } = input;
  // An unrecognised target still names a circle: say why (same as mobile). `new-circle` names none.
  if (target === 'new-circle') return null;
  if (!circleId || !UUID_RE.test(circleId) || !input.online || !ids) return null;
  if (ids.includes(circleId)) return null;
  return { circleLinkNotMember: input.src === 'none' ? 'deep_link' : 'email_link' };
}

/** `?src=` (an email CTA) tells an email link apart; anything else is a plain deep link. */
export function circleLinkSource(search: string): CircleLinkSource {
  return new URLSearchParams(search).get('src') ? 'email_link' : 'deep_link';
}

/** The notice source carried in router state, or null. */
export function readCircleLinkNotMember(state: unknown): CircleLinkSource | null {
  const v = (state as Partial<CircleLinkNotMemberState> | null | undefined)?.circleLinkNotMember;
  return v === 'email_link' || v === 'deep_link' ? v : null;
}
