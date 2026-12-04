import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Header } from './Header';
import { Sidebar } from './Sidebar';
import { AddMenu, type AddMenuType } from './AddMenu';
import { FloatingNavBar } from './FloatingNavBar';
import { TipsProvider } from '@/tips/TipsProvider';
import { AddMenuContext, type AddMenuEntry, type OpenAddMenuOptions } from './AddMenuContext';
import { TranslateLanguageBanner } from '@/components/TranslateLanguageBanner';
import { StoreReviewBanner } from '@/components/StoreReviewBanner';
import { NeedsCircleSelectionBanner } from '@/components/NeedsCircleSelectionBanner';
import { OfflineBanner } from '@/components/OfflineBanner';
import { AIChatModal } from '@/components/ai/AIChatModal';
import { replyActionDestination } from '@/components/ai/aiReplyActions';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { AddEventModal } from '@/components/calendar/AddEventModal';
import { CircleAccessLost } from '@/components/circles/CircleAccessLost';
import { useCircle } from '@/hooks/useCircle';
import { useCircles } from '@/hooks/useCircles';
import { usePremiumGate } from '@/hooks/usePremiumGate';
import { useAuthStore } from '@/store/authStore';
import { resolveAiEntry, resolveAiNav } from '@/lib/aiAccess';
import { resolveShiftsEntry } from '@/lib/shiftsAccess';
import { ShiftComposer } from '@/components/shifts/ShiftComposer';
import { ShiftsTeaserDialog } from '@/components/shifts/ShiftsTeaserDialog';
import { trackCirclesLoaded } from '@/lib/onboardingAnalytics';
import { observeCircleMembers } from '@/lib/reviewMoments';
import {
  circleLinkSource,
  decideCircleLinkNotMember,
  markCircleSeen,
  wasCircleSeen,
  type CircleLinkNotMemberState,
} from '@/lib/circleLinkNotMember';
import { hasEmailLinkItemTarget, reportEmailLinkLanding } from '@/lib/emailLinkLanding';

/**
 * Authenticated layout shell (spec §5).
 *
 * Header on top; from 1024px up a 272px `Sidebar` column carries navigation,
 * and below it the `FloatingNavBar` pill does — there is no drawer, no focus
 * trap and no install banner any more (spec §5.3, §5.5).
 *
 * The create surface is the four-option `AddMenu`, opened either from the
 * sidebar's New button or from the pill's NEW cell. Document upload and Invite
 * member are deliberately NOT here: they live on the Documents and Members
 * pages, which each own the context that action needs (spec §5.2).
 *
 * No UI state is persisted to storage.
 */
export function AppLayout(): ReactElement {
  const { t } = useTranslation('common');
  const { circleId } = useParams<{ circleId: string }>();
  const [aiOpen, setAiOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  // Which page control opened the bottom New menu (AddMenuContext), held for THAT opening only:
  // the nav's own NEW clears it, so its forms stay `add_menu`.
  const menuEntryRef = useRef<AddMenuEntry | undefined>(undefined);
  // THE "+ NEW" FLOW BELONGS TO THE CIRCLE IT WAS OPENED IN. This layout is
  // not keyed by circle (only the page <Outlet> is, by pathname), so browser
  // back/forward to another circle while AddEventModal was open kept the typed
  // input and re-pointed its save at the NEW circle. The modal renders only for
  // the circle it was opened for, and a circle change closes it (effect below)
  // so returning to that circle does not pop it back open. Mobile twin:
  // mobile/src/navigation/useCloseOnCircleSwitch.ts.
  // `entry`: the page control that opened the menu (AddMenuContext), for the form's analytics;
  // 'ai_chat' when an assistant reply button opened the form directly (1.4.2).
  const [createFor, setCreateFor] = useState<{
    kind: AddMenuType;
    circleId: string;
    entry?: AddMenuEntry | 'ai_chat';
  } | null>(null);
  const createKind = createFor && createFor.circleId === circleId ? createFor.kind : null;
  const createEntry = createFor?.entry;
  const location = useLocation();
  // Scroll reset on page change lives in ScrollReset, rendered once in the
  // router's root layout so routes outside AppLayout (help, standalone pages)
  // reset too.
  const navigate = useNavigate();

  // Write actions need an editable circle. Resolved once here so the sidebar's
  // New button and the pill's NEW cell share one source of truth.
  const {
    circle,
    canEdit,
    viewOnly,
    isPremiumCircle,
    hasShifts,
    canManageMembers,
    accessLost,
    isLoading,
    isError,
  } = useCircle(circleId ?? '');
  const [shiftTeaserFor, setShiftTeaserFor] = useState<string | null>(null);

  // A LINK TO A CIRCLE THIS ACCOUNT IS NOT IN. The circle read was refused, the circle LIST was read
  // successfully and does not hold it, and this account never saw the circle in this page load (so it
  // was not lost while in use: that keeps the access-removed state). Go to the list; it shows the notice
  // (lib/circleLinkNotMember.ts has the exact rules and the negative cases).
  const circlesQuery = useCircles();
  const viewerId = useAuthStore((s) => s.user?.id);
  useEffect(() => {
    if (circle && circleId) markCircleSeen(viewerId, circleId);
  }, [circle, circleId, viewerId]);
  const circlesList = circlesQuery.data;
  const circleIds = useMemo(
    () => (Array.isArray(circlesList) ? circlesList.map((c) => c.id) : undefined),
    [circlesList]
  );
  const linkDecision = decideCircleLinkNotMember({
    circleId,
    pathname: location.pathname,
    accessLost,
    seenThisSession: circleId ? wasCircleSeen(viewerId, circleId) : false,
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    list: {
      isSuccess: circlesQuery.isSuccess === true,
      isPending: circlesQuery.isPending === true,
      ids: circleIds,
    },
  });

  // Email link landing (`?src=`): the circle itself is the link's target unless
  // the URL also names an item, in which case that page reports once it knows
  // whether the item exists (lib/emailLinkLanding.ts). A circle the user can no
  // longer open is "gone": the route was reached but there is nothing to show.
  const landingPathname = location.pathname;
  const landingSearch = location.search;
  useEffect(() => {
    if (accessLost) {
      reportEmailLinkLanding({
        pathname: landingPathname,
        search: landingSearch,
        landed: false,
        targetFound: false,
      });
    } else if (circle && !hasEmailLinkItemTarget(landingPathname, landingSearch)) {
      reportEmailLinkLanding({
        pathname: landingPathname,
        search: landingSearch,
        landed: true,
        targetFound: true,
      });
    }
  }, [accessLost, circle, landingPathname, landingSearch]);

  // ── AI Care Assistant gate ────────────────────────────────────────────────
  // The backend already refuses these callers (backend/src/routes/ai.ts); this
  // decides whether we OFFER the entry at all, from data the circle detail
  // response already carries — no extra request. See src/lib/aiAccess.ts for
  // the rule, for why `view_only` is read before the premium flag, and for why
  // the input is `is_premium_circle` and NOT `can_edit` (they disagree for a
  // free-tier ACTIVE circle, where `can_edit` sold a paywall no non-owner's
  // purchase could lift). Mobile's `useAIEntryAccess` reads the same input.
  //
  // `owner_id` is on the GET /circles/:id payload for every member, so "am I
  // the owner?" is the same compare MembersPage / OverviewPage / EditCirclePage
  // already make. The route spreads an EXPLICIT COLUMN PROJECTION, not the
  // `care_circles` row (`backend/src/routes/circles.ts` selects
  // `id, name, recipient_name, recipient_photo_url, recipient_dob,
  // recipient_conditions, owner_id, created_at, is_self_care` — deliberately,
  // to keep internal columns off the wire). `owner_id` is in that list today;
  // it is not there by virtue of being a column, so removing it from the
  // projection would silently make every viewer a non-owner here.
  const currentUserId = useAuthStore((s) => s.user?.id);
  const isOwner = circle != null && currentUserId != null && circle.owner_id === currentUserId;
  const aiEntry = resolveAiEntry({ viewOnly, isPremiumCircle, isOwner });
  // Care shifts: the New menu's Shift option (premium: everyone; free: the owner,
  // who gets the teaser; free managers / members: not offered).
  const shiftEntry = resolveShiftsEntry({ viewOnly, isPremiumCircle, isOwner, hasShifts });
  // Access is PENDING until the circle detail answers (no data, still loading,
  // not failed). The nav shows the AI cell dimmed + inert meanwhile (mobile's
  // 'reserve'); `aiEntry` itself stays fail-closed, so the modal mount, the
  // open handler and the reset effects are unchanged.
  const aiNav = resolveAiNav(aiEntry, Boolean(circleId) && !circle && isLoading && !isError);
  // 'feature' (not the default): a premium-only SURFACE, which is how mobile
  // splits its paywall funnel. See usePremiumGate's `context` docs.
  // Circle-level: `aiEntry === 'upgrade'` already implies the owner, and the
  // circle context keeps it that way if that rule ever loosens.
  const { promptUpgrade } = usePremiumGate('feature', { circleId });

  // AN OPEN ASSISTANT BELONGS TO THE CIRCLE IT WAS OPENED FOR.
  //
  // The mount below is gated on `aiEntry === 'available'`, which unmounts the
  // modal the moment the flags say the viewer may not have it — but `aiOpen` is
  // layout state that outlives that, so the gate only ever HID it. The instant
  // `aiEntry` came back to 'available' the modal was re-rendered with
  // `isOpen={true}` and popped open again, unbidden.
  //
  // A CIRCLE SWITCH does exactly that, every time. `useCircle`'s flags are
  // `?? false`, so a new query key — nothing cached yet — drives `aiEntry` away
  // from 'available' and then back as the new circle's detail lands. This
  // component is not keyed on `circleId` (only `<main>`'s inner div is keyed on
  // the pathname, and `AIChatModal` sits outside it), so nothing else resets
  // it: the caregiver arrives in the next circle with an assistant they never
  // opened, scoped to a DIFFERENT care recipient.
  //
  // Both effects, not one. The `circleId` reset is the semantic rule (the
  // conversation was about one person and does not travel); the `aiEntry` reset
  // is the safety rule (a seat downgraded or a circle frozen mid-session must
  // not leave a re-openable modal behind). Neither implies the other: the
  // switch could in principle render without an intermediate non-available
  // frame, and a downgrade never changes `circleId`.
  useEffect(() => {
    setAiOpen(false);
  }, [circleId]);
  useEffect(() => {
    if (aiEntry !== 'available') setAiOpen(false);
  }, [aiEntry]);
  // Same rule for the create flow and its type menu (see `createFor` above).
  useEffect(() => {
    setCreateFor(null);
    setAddOpen(false);
    setShiftTeaserFor(null);
    menuEntryRef.current = undefined;
  }, [circleId]);

  // One handler behind both entry points. A frozen circle's OWNER is the one
  // person whose upgrade would actually unlock this, so they get the prompt
  // rather than a chat window that can only fail; everyone else never sees an
  // entry to press (aiEntry === 'hidden').
  const openAssistant = (): void => {
    // Defence in depth: the disabled cells never call this, but a path that did
    // (a stale handler, a future caller) must not open anything for a viewer
    // whose entry is 'hidden', nor sell them a paywall.
    if (aiEntry === 'hidden') return;
    if (aiEntry === 'upgrade') {
      promptUpgrade();
      return;
    }
    setAiOpen(true);
  };

  const openCreate = (kind: AddMenuType, entry?: AddMenuEntry): void => {
    // Notes have no create modal — the composer lives at the top of the Notes
    // page (mirrors mobile's New-menu note entry).
    if (kind === 'note') {
      if (circleId) navigate(`/circles/${circleId}/notes`, { state: { composeNote: true } });
      return;
    }
    if (kind === 'shift' && shiftEntry === 'teaser') {
      if (circleId) setShiftTeaserFor(circleId);
      return;
    }
    // Shift is in the menu for everyone. Where the viewer cannot start one: a
    // lapsed-Premium circle that still holds shifts opens the (read-only)
    // schedule; a free circle's manager / member gets the existing owner-only
    // notice (never a price - they cannot buy it).
    if (kind === 'shift' && shiftEntry === 'readonly') {
      if (circleId) navigate(`/circles/${circleId}/calendar?mode=shifts`);
      return;
    }
    if (kind === 'shift' && shiftEntry !== 'available') {
      promptUpgrade();
      return;
    }
    if (circleId) setCreateFor({ kind, circleId, entry });
  };

  // Pages open the SAME New menu (Calendar's header "+", its "Add event" and empty-state CTAs,
  // owner 2026-11-08; mobile twin: CircleTabNavigator's openAddMenu). The callers' buttons carry
  // the offline guard; a viewer who cannot create gets no menu.
  const openAddMenu = useCallback(
    (options?: OpenAddMenuOptions): void => {
      if (!canEdit) return;
      menuEntryRef.current = options?.entry;
      setAddOpen(true);
    },
    [canEdit]
  );
  const addMenuContextValue = useMemo(() => ({ openAddMenu }), [openAddMenu]);

  // R4-5 onboarding funnel: users can deep-link straight into a circle without
  // ever visiting /circles, so observe the circle list here too. Header's
  // CircleSwitcher already runs this query (same React Query key) — this adds
  // no extra fetch. Guards in the module make it once-per-browser.
  const { data: allCircles } = useCircles();
  // Store-review moment: the first person joining a circle this user owns.
  useEffect(() => {
    observeCircleMembers(allCircles);
  }, [allCircles]);
  useEffect(() => {
    if (allCircles) trackCirclesLoaded(allCircles.length);
  }, [allCircles]);

  // `overflow-x-clip`, not `-hidden`: hidden makes this wrapper a scroll
  // container, and `position: sticky` only sticks against the nearest scroll
  // container — so the sticky header and sidebar rail would scroll away with
  // the page. clip trims sideways overflow without becoming one.
  //
  // `grid-cols-[minmax(0,1fr)]` (WCAG 1.4.10): without an explicit column the
  // implicit `auto` track sized itself to the header's min-content (334px), so
  // at a 320px viewport — 400% zoom of 1280 — every page laid out 14px wider
  // than the screen and this `overflow-x-clip` silently cut the right edge off
  // (account menu, card edges) instead of reflowing.
  return (
    <div className="grid min-h-screen grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] overflow-x-clip bg-bg">
      <a
        href="#main"
        // `href="#main"` alone moves the URL hash but not necessarily DOM
        // focus — not every browser focuses a fragment's target element, and
        // even where it does, an element needs to BE focusable first (see the
        // `tabIndex={-1}` below). Without this, activating the link left
        // focus on <body> and the very next Tab re-entered the nav instead of
        // reaching page content.
        onClick={() => document.getElementById('main')?.focus()}
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-cream focus:px-5 focus:py-3 focus:text-sm focus:text-ink focus:shadow-lg"
      >
        {t('skipToContent')}
      </a>

      {/* First-time tips: feeds the tips store from the account and draws the overlay (a portal; no layout). */}
      <TipsProvider />

      <Header />

      {/* grid-cols-1 (minmax(0,1fr)) is required on mobile: without an explicit
          column the implicit `auto` track grows to the content's max-content
          width, so a wide child like the calendar makes <main> balloon past the
          viewport and the whole page scrolls sideways. The 0-min column clamps
          <main> to the viewport so wide content scrolls inside its own card.
          17rem = 272px, the Sidebar's own width — 16rem left a 16px overrun. */}
      <div className="grid grid-cols-1 xl:grid-cols-[17rem_1fr]">
        <Sidebar
          variant="desktop"
          // Sidebar renders its AI group only when this prop is present: with no
          // circle there is nothing to ask about. Inside a circle the entry is
          // ALWAYS rendered; anything but 'allowed' (pending OR resolved hidden)
          // is the same disabled, inert entry — no prompt, no handler.
          onOpenAssistant={circleId ? openAssistant : undefined}
          assistantDisabled={aiNav !== 'allowed'}
          assistantState={aiNav}
          onCreate={circleId ? openCreate : undefined}
          canCreate={canEdit}
        />
        {/* Below xl the pill floats over the page, so the scroll content has to
            reserve its height + 24 (spec §4.5). `--nav-h` is published by
            FloatingNavBar itself; the 0 fallback covers the moment before it
            mounts and every route that has no pill. */}
        {/* `tabIndex={-1}`: not in the Tab order, but programmatically
            focusable — the skip link's target. The inner div below (keyed by
            path) remounts on every navigation; `<main>` itself never does, so
            a route change can't steal focus back off of it once landed. */}
        <main
          id="main"
          tabIndex={-1}
          className="min-w-0 pb-[calc(var(--nav-h,0px)+var(--nav-inset,0px)+24px)] xl:pb-0"
        >
          {/* Offline: one slim strip under the header, in flow — never over the
              header, the sidebar or the nav pill (components/OfflineBanner). */}
          <OfflineBanner />
          <NeedsCircleSelectionBanner />
          <TranslateLanguageBanner />
          <StoreReviewBanner />
          {/* Page-level boundary: a single page's render error shows the fallback
              inside <main> while the header + sidebar stay usable. Keyed by path
              so navigating to another route auto-clears a caught error. */}
          <ErrorBoundary boundary="circle-page" key={location.pathname}>
            <div
              key={location.pathname}
              className="animate-fade-in motion-reduce:animate-none"
            >
              {/* Removed from / deleted circle: one state for EVERY circle page
                  (mobile twin: CircleDetailScreen's access-removed branch). Only
                  FORBIDDEN / NOT_FOUND; 5xx keeps each page's own retry card. */}
              {linkDecision === 'show' ? (
                <Navigate
                  to="/circles"
                  replace
                  state={
                    {
                      circleLinkNotMember: circleLinkSource(location.search),
                    } satisfies CircleLinkNotMemberState
                  }
                />
              ) : linkDecision === 'wait' ? (
                <div aria-busy="true" className="min-h-[40vh]" />
              ) : accessLost ? (
                <CircleAccessLost reason={accessLost} />
              ) : (
                <AddMenuContext.Provider value={addMenuContextValue}>
                  <Outlet />
                </AddMenuContext.Provider>
              )}
            </div>
          </ErrorBoundary>
        </main>
      </div>

      {circleId && (
        <>
          <FloatingNavBar
            circleId={circleId}
            canCreate={canEdit}
            addOpen={addOpen}
            onToggleAdd={() => {
              menuEntryRef.current = undefined;
              setAddOpen((open) => !open);
            }}
            assistantOpen={aiOpen}
            onOpenAssistant={openAssistant}
            assistantAccess={aiNav}
          />
          {/* Mounted here, not inside the pill: the sidebar's New button opens
              the same menu from its own anchor, and only one create flow may be
              in flight at a time. It portals itself to <body> and wraps the
              pill in its own named landmark (axe `region`), so where it is
              mounted here does not matter for layout or a11y. */}
          <AddMenu
            anchor="bottom"
            open={addOpen}
            canCreate={canEdit}
            onClose={() => {
              setAddOpen(false);
              menuEntryRef.current = undefined;
            }}
            onSelect={(kind) => {
              const entry = menuEntryRef.current;
              menuEntryRef.current = undefined;
              setAddOpen(false);
              openCreate(kind, entry);
            }}
          />
        </>
      )}

      {/* The MOUNT is gated, not just the entry points. `aiOpen` is layout
          state that outlives a flag refresh: a member whose seat is downgraded
          to view-only while the modal is open (or whose circle freezes) would
          otherwise keep an open assistant, and re-render it from the stale
          `true`. Gating here makes the modal disappear the moment the flags
          say it may not be there. */}
      {circleId && aiEntry === 'available' && (
        <AIChatModal
          circleId={circleId}
          isOpen={aiOpen}
          onClose={() => setAiOpen(false)}
          // What the reply buttons may offer THIS viewer (aiReplyActions.filterReplyActionsForViewer):
          // the New menu's own gate for add forms, the Members page's own gate for Invite, and the
          // owner alone for Subscription (owner-aware premium gates). Mobile: CircleTabNavigator.
          canCreate={canEdit && !viewOnly}
          canInvite={canEdit && !viewOnly && canManageMembers === true}
          isOwner={isOwner}
          // Reply buttons: close the assistant, then open the place (a route), or the New menu's
          // add form of that type (entry 'ai_chat', for the form funnel).
          onOpenAction={(action) => {
            const destination = replyActionDestination(action, circleId);
            setAiOpen(false);
            if (destination.kind === 'create') {
              if (canEdit && !viewOnly) {
                setCreateFor({ kind: destination.type, circleId, entry: 'ai_chat' });
              }
              return;
            }
            navigate(destination.to, destination.state ? { state: destination.state } : undefined);
          }}
        />
      )}

      {circleId && createKind === 'shift' && (
        <ShiftComposer
          circleId={circleId}
          // The shift form's sources have header / empty_state but no list_button.
          source={createEntry === 'header' || createEntry === 'empty_state' ? createEntry : 'add_menu'}
          onClose={() => setCreateFor(null)}
        />
      )}

      {circleId && shiftTeaserFor === circleId && (
        <ShiftsTeaserDialog source="add_menu" onClose={() => setShiftTeaserFor(null)} />
      )}

      {circleId && createKind && createKind !== 'note' && createKind !== 'shift' && (
        <AddEventModal
          circleId={circleId}
          initialType={createKind}
          entry={createEntry ?? 'add_menu'}
          onClose={() => setCreateFor(null)}
          onSaved={() => setCreateFor(null)}
        />
      )}
    </div>
  );
}
