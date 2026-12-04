import { useEffect, useRef, type ReactElement } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { BootScreen } from '@/components/BootScreen';
import { useCircles } from '@/hooks/useCircles';
import { Analytics } from '@/lib/analytics';
import { openLinkNotMemberState } from '@/lib/circleLinkNotMember';
import { parseOpenLink, resolveOpenLink, type ParsedOpenLink } from '@/lib/openLink';

/**
 * `/open` and `/open/:target`: the landing for the email deep links
 * `https://my.circlecare.app/open/<target>?c=<circleId>&src=<tag>` (twin of mobile's openLinkDispatch).
 *
 * It sits INSIDE AuthGuard, so a signed-out visitor goes through the existing sign-in flow and AuthGuard's
 * `state.from` (also parked across the Google / Apple redirect, lib/returnPath.ts) brings them back to this
 * exact URL: target, `c` and `src` survive the sign-in. Once signed in:
 *   1. `open_link_resolved { target, src }` fires ONCE per link (target an enum, `src` a sanitised token);
 *   2. `c` is checked against the viewer's own circle list: not in it, malformed or missing -> the circle
 *      list, NEVER another circle's data (the destination also enforces access; this is the first gate);
 *      a well-formed `c` that a successfully read list does not hold also says why there (the notice,
 *      lib/circleLinkNotMember.ts);
 *   3. the viewer is replaced onto the matching page. The destination URL never carries `src`, so no page
 *      reports the same link twice and the tag is never forwarded anywhere.
 */

/** In-memory, per page load: one event per link even if the effect runs twice (StrictMode, a re-render). */
const reported = new Set<string>();

/** Test-only. */
export function __resetOpenLinkReportedForTests(): void {
  reported.clear();
}

export default function OpenLinkPage(): ReactElement {
  const { target } = useParams<{ target?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const link: ParsedOpenLink = parseOpenLink(target, location.search);
  const circles = useCircles();

  const key = `${location.key}|${link.target}|${link.src}`;
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    if (reported.has(keyRef.current)) return;
    reported.add(keyRef.current);
    Analytics.openLinkResolved({ target: link.target, src: link.src });
  }, [link.target, link.src]);

  const route = resolveOpenLink(link);

  // The circle list is only needed to confirm membership of `c`.
  const needsList = route.kind === 'circle';
  const listReady = !needsList || !circles.isPending;

  useEffect(() => {
    if (!listReady) return;
    if (route.kind === 'new_circle') {
      navigate('/circles', { replace: true, state: { fromSwitcher: true, openCreate: true } });
      return;
    }
    if (route.kind === 'circle_list') {
      navigate('/circles', { replace: true });
      return;
    }
    // Positive only: a list that could not be read (or is still empty) is NOT membership.
    const member = (circles.data ?? []).some((c) => c.id === route.circleId);
    if (member) {
      navigate(route.path, { replace: true });
      return;
    }
    const state = openLinkNotMemberState({
      target: link.target,
      circleId: link.circleId,
      src: link.src,
      online: navigator.onLine !== false,
      ids: circles.isError ? undefined : circles.data?.map((c) => c.id),
    });
    navigate('/circles', { replace: true, state });
    // `route` is derived from `link`, `circles.data` is the other input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listReady, circles.data, link.target, link.circleId]);

  if (listReady && route.kind === 'circle' && circles.isError) {
    return <Navigate to="/circles" replace />;
  }
  return <BootScreen />;
}
