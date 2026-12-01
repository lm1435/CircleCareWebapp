import { doctorReportPath } from '@/lib/doctorReport';
import { isSafeRouteId } from '@/lib/routeIds';

/**
 * EMAIL DEEP LINKS on the web: `https://my.circlecare.app/open/<target>?c=<circleId>&src=<tag>`.
 * Web twin of mobile `navigation/openLink.ts` (same targets, same sanitising, same fallbacks). People
 * without the app land here in a browser; with the app installed the OS opens the app instead.
 *
 * PURE: parse the untrusted URL, then map target + circle to the ONE web path. The page
 * (pages/OpenLinkPage.tsx) adds sign-in, the "is this circle yours" check and analytics.
 *
 * The `src` tag is reported to analytics as a sanitised token only and is never placed in any URL,
 * internal or outbound. A circle id never reaches analytics.
 */

/** The targets an email may name. Anything else is `unknown`. */
export const OPEN_LINK_TARGETS = [
  'today',
  'meds',
  'history',
  'report',
  'vitals',
  'calendar',
  'tasks',
  'notes',
  'emergency',
  'documents',
  'members',
  'activity',
  'new-circle',
] as const;
export type OpenLinkTarget = (typeof OPEN_LINK_TARGETS)[number];
/** The analytics enum: the known targets plus `unknown`. */
export type OpenLinkTargetEnum = OpenLinkTarget | 'unknown';
export const OPEN_LINK_TARGET_ENUM: readonly OpenLinkTargetEnum[] = [...OPEN_LINK_TARGETS, 'unknown'];

const SRC_RE = /^[a-z0-9_]{1,40}$/;

export interface ParsedOpenLink {
  target: OpenLinkTargetEnum;
  /** A well-formed circle id, or null when absent, malformed, or repeated with different values. */
  circleId: string | null;
  /** `src` sanitised to [a-z0-9_]{1,40}; 'none' when absent or empty after sanitising. */
  src: string;
}

/** `src` from an untrusted URL: lower-cased, anything outside [a-z0-9_] dropped, at most 40 chars. */
export function sanitizeOpenSrc(raw: unknown): string {
  if (typeof raw !== 'string') return 'none';
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40);
  return SRC_RE.test(cleaned) ? cleaned : 'none';
}

/** A key repeated with different values is unusable (null): an attacker cannot smuggle a second value past a check. */
function singleParam(params: URLSearchParams, key: string): string | null {
  const values = params.getAll(key);
  if (values.length === 0) return null;
  return values.every((v) => v === values[0]) ? values[0] : null;
}

/** Parse the router's `:target` param and `location.search`. Never throws. */
export function parseOpenLink(targetParam: string | undefined, search: string): ParsedOpenLink {
  const lowered = (targetParam ?? '').toLowerCase();
  const target: OpenLinkTargetEnum = (OPEN_LINK_TARGETS as readonly string[]).includes(lowered)
    ? (lowered as OpenLinkTarget)
    : 'unknown';
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.length > 2048 ? '' : search);
  } catch {
    params = new URLSearchParams();
  }
  const c = singleParam(params, 'c');
  return {
    target,
    circleId: c !== null && isSafeRouteId(c) ? c : null,
    src: sanitizeOpenSrc(singleParam(params, 'src')),
  };
}

export type OpenLinkRoute =
  /** The circle list (no usable circle, or the user is not in it). */
  | { kind: 'circle_list' }
  /** The create-circle form on the circle list (target `new-circle`; no circle needed). */
  | { kind: 'new_circle' }
  /** Inside a circle the caller has confirmed is the viewer's. `path` carries NO `src`. */
  | { kind: 'circle'; circleId: string; path: string };

/**
 * Pure: parsed link -> where it goes, ASSUMING the circle is the viewer's (the page checks that and falls
 * back to the circle list).
 *
 *   today / unknown / (no target) -> that circle's Today      meds -> Meds        history -> Meds, History tab
 *   report -> Report for the doctor (the Today preset)         vitals, calendar, tasks, notes, emergency,
 *   documents, members, activity -> the page of that name      new-circle -> the circle list with Create open
 */
export function resolveOpenLink(link: ParsedOpenLink): OpenLinkRoute {
  if (link.target === 'new-circle') return { kind: 'new_circle' };
  const circleId = link.circleId;
  if (!circleId) return { kind: 'circle_list' };
  const base = `/circles/${circleId}`;
  let path: string;
  switch (link.target) {
    case 'meds':
      path = `${base}/meds`;
      break;
    case 'history':
      path = `${base}/meds?tab=history`;
      break;
    case 'report':
      path = doctorReportPath(circleId, 'today');
      break;
    case 'vitals':
    case 'calendar':
    case 'tasks':
    case 'notes':
    case 'emergency':
    case 'documents':
    case 'members':
    case 'activity':
      path = `${base}/${link.target}`;
      break;
    case 'today':
    case 'unknown':
    default:
      path = base;
  }
  return { kind: 'circle', circleId, path };
}
