import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCircles } from '@/hooks/useCircles';
import { useInboxUnreadSummary } from '@/hooks/useInbox';
import { usePendingInvites } from '@/hooks/useInvites';
import { Analytics } from '@/lib/analytics';
import { trackCirclesLoaded } from '@/lib/onboardingAnalytics';
import { reportEmailLinkLanding } from '@/lib/emailLinkLanding';
import { takeDeferredFirstRun } from '@/lib/onboardingPaywall';
import { forgetViewedCircle } from '@/lib/lastViewedCircle';
import { useAuth } from '@/hooks/useAuth';
import { inviteeWelcomePath, peekPendingInviteeWelcome } from '@/lib/inviteeWelcome';
import { Button, Card, Spinner, Text, useToast } from '@/components/ui';
import { CircleCard } from '@/components/circles/CircleCard';
import { CircleCardSkeleton } from '@/components/circles/CircleCardSkeleton';
import { EmptyCircles } from '@/components/circles/EmptyCircles';
import { PendingInvitesBanner } from '@/components/circles/PendingInvitesBanner';
import { CreateCircleModal } from '@/components/circles/CreateCircleModal';
import { JoinCircleModal } from '@/components/circles/JoinCircleModal';
import { NeedsCircleSelectionBanner } from '@/components/NeedsCircleSelectionBanner';
import { FirstRunQuestions } from '@/components/circles/firstRun/FirstRunQuestions';
import { FirstRunCircleMoment } from '@/components/circles/firstRun/FirstRunCircleMoment';
import { WarmArea, WarmOutside } from '@/components/circles/firstRun/WarmArea';
import {
  clearFirstRun,
  isFirstRunStarted,
  peekFirstRunDraft,
  updateFirstRunDraft,
  type FirstRunDraft,
} from '@/lib/firstRunDraft';
import { itemsOwed } from '@/lib/firstRunItem';
import { adoptableFirstRunCircle } from '@/lib/firstRunCreate';
import { SignedInFirstRunExtras, useSignedInConsentGate } from '@/components/circles/firstRun/SignedInFirstRunExtras';
import {
  dismissFirstRunWho,
  isFirstRunWhoDismissed,
  newAccountAskFor,
  undismissFirstRunWho,
} from '@/lib/newAccountAsk';
import { peekPendingInviteCode } from '@/lib/pendingInviteCode';
import { readCircleLinkNotMember, type CircleLinkSource } from '@/lib/circleLinkNotMember';
import { CircleLinkNotMemberNotice } from '@/components/circles/CircleLinkNotMemberNotice';

/** The longest the first run waits for the invitations before showing the empty list. */
export const WAIT_CAP_MS = 6000;

/** Time-of-day greeting key (mirrors mobile's getGreeting). */
function greetingKey(): 'morning' | 'afternoon' | 'evening' {
  const hour = new Date().getHours();
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

interface PickerLocationState {
  /** Set by the header's "All circles" switcher item, and by leave / delete
   *  circle (the person lands on the picker, never auto-skipped into the one
   *  circle left) — see the auto-skip effect below. */
  fromSwitcher?: boolean;
  /** An email deep link (`/open/new-circle`): open the Create circle form on arrival. */
  openCreate?: boolean;
}

/**
 * Circle picker landing page (plan Tasks 15 + 39c, restyled to spec §6.2): a
 * warm greeting hero over a card grid of the user's circles from
 * `GET /circles`. Mirrors mobile's CircleListScreen header (time-of-day
 * greeting → editorial name → circle count).
 */
export default function CirclePickerPage(): ReactElement {
  const { t } = useTranslation(['members', 'circles']);
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { data: circles, isPending, isError, refetch } = useCircles();
  // Back on the circles list: no circle is "open" for the paywall's hero (mobile clears lastCircle here too).
  useEffect(() => {
    forgetViewedCircle();
  }, []);
  const openedToCreate = (location.state as PickerLocationState | null)?.openCreate === true;
  const [showCreate, setShowCreate] = useState(() => openedToCreate);
  const [showJoin, setShowJoin] = useState(false);
  // The own-name page and the payoff live inside the circle moment; it tells the page to wear the warm look for them.
  const [momentWarm, setMomentWarm] = useState(false);
  // A link to a circle this account is not in (AppLayout) sends the reason in router state. Read
  // once into local state, then removed from the history entry so a reload or Back never repeats it.
  const [linkNotice, setLinkNotice] = useState<CircleLinkSource | null>(() =>
    readCircleLinkNotMember(location.state)
  );
  // Held for the life of this mount: the single-circle auto-skip must not swallow the notice.
  const linkNoticeShownRef = useRef(linkNotice !== null);
  useEffect(() => {
    if (readCircleLinkNotMember(location.state) === null) return;
    const { circleLinkNotMember: _consumed, ...rest } = location.state as Record<string, unknown>;
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: Object.keys(rest).length > 0 ? rest : null,
    });
    // Mount-only: consumes the state this landing arrived with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const firstName = user?.first_name?.trim();
  const circleCount = circles?.length ?? 0;

  // Per-circle unread counts for the cards (flag off: the query never runs, so no
  // card ever shows a count). `by_circle` null = an older backend: show nothing.
  const { data: unread } = useInboxUnreadSummary();
  const byCircle = unread?.by_circle ?? null;

  // circle_list_unread_shown: ONCE per page view (per mount), the first time the
  // rendered list has at least one card showing a count. Never per render/refetch.
  const unreadShownRef = useRef(false);
  // A lone circle (not reached via "All circles") auto-skips straight into the
  // circle below, so its card is never really shown.
  const willAutoSkip =
    circleCount === 1 &&
    !(location.state as PickerLocationState | null)?.fromSwitcher &&
    !linkNoticeShownRef.current;
  const cardsWithUnread =
    circles && byCircle && !willAutoSkip
      ? circles.filter((c) => (byCircle[c.id] ?? 0) > 0).length
      : 0;
  useEffect(() => {
    if (unreadShownRef.current || cardsWithUnread === 0) return;
    unreadShownRef.current = true;
    Analytics.circleListUnreadShown({ circlesWithUnread: cardsWithUnread });
  }, [cardsWithUnread]);

  // R4-5 onboarding funnel: this page is the post-auth landing, so a resolved
  // circle list is the earliest reliable "zero circles → onboarding_started" /
  // ">= 1 circle → onboarding_flow_completed('existing')" signal. The module
  // guards (session/localStorage) make repeat renders and revisits no-ops.
  useEffect(() => {
    if (circles) trackCirclesLoaded(circles.length);
  }, [circles]);

  // Email link landing (`?src=` on /circles: welcome, trial reminder): the list
  // is the target, so a resolved list is both "landed" and "found". Reported
  // here, before the single-circle auto-skip below drops the query string.
  const landingPathname = location.pathname;
  const landingSearch = location.search;
  useEffect(() => {
    if (!circles) return;
    reportEmailLinkLanding({
      pathname: landingPathname,
      search: landingSearch,
      landed: true,
      targetFound: true,
    });
  }, [circles, landingPathname, landingSearch]);

  // Set by the deferred-first-run effect below when it redirects, so the
  // auto-skip effect (same mount) never fires a SECOND, wizard-less navigate
  // to the very same circle and clobbers the wizard's location.state. Both
  // effects can be live together: a brand-new owner who backed out of the
  // onboarding paywall lands back here with exactly one circle AND a parked
  // wizard.
  const deferredHandledRef = useRef(false);
  // Mirrors mobile's `hasAutoNavigated` ref (CircleListScreen.tsx) — fires
  // exactly once per mount, not on every circles refetch.
  const autoSkippedRef = useRef(false);
  /** First run v2: set once the circle starts forming (see `computedFirstRunMode` below). */
  const momentLatchRef = useRef<FirstRunDraft | null>(null);

  /**
   * THE BROWSER-BACK ESCAPE HATCH for the onboarding paywall.
   *
   * The first-run wizard's Continue (or Today, for a user with no first med)
   * navigates a first-circle free-tier user to `/upgrade` after parking the
   * return target (the circle) in sessionStorage. Every control on that
   * page delivers it — but the browser's Back button does not go through any
   * of them, and it lands HERE, because `/circles` is the entry this page
   * pushed `/upgrade` from. This is the same shape as mobile, where backing
   * out of the paywall returns to CreateCircleScreen and ITS focus listener
   * replays the deferred wizard (CreateCircleScreen.tsx:167-176).
   *
   * `takeDeferredFirstRun` consumes, so a record can only ever be delivered
   * once no matter which exit wins the race, and `replace` keeps Back walking
   * out of the app rather than back into the paywall.
   *
   * Mount-only: a record written later in this page's life belongs to the
   * navigation that wrote it, not to this effect.
   */
  useEffect(() => {
    const pending = takeDeferredFirstRun();
    if (!pending) return;
    deferredHandledRef.current = true;
    // Onboarding 1.3.1: the wizard runs BEFORE the paywall now, so a browser-Back exit
    // from /upgrade lands on that circle's Today, with no wizard to replay.
    navigate(`/circles/${pending.circleId}`, { replace: true });
    // Deps are deliberately empty — `navigate` is stable for the life of the
    // router, and this must run exactly once per landing.
  }, []);

  /**
   * AUTO-SKIP (mobile `CircleListScreen`'s single-circle behavior, spec §6.2):
   * with exactly one circle, this picker is a wasted extra tap — jump straight
   * into it. `fromSwitcher` is the header's "All circles" item's escape
   * hatch: it means the user deliberately asked to see the picker even though
   * they only have one circle, so this effect must not immediately bounce
   * them back out.
   */
  useEffect(() => {
    if (autoSkippedRef.current || deferredHandledRef.current) return;
    // The circle moment owns the navigation to the new circle (with the first-run state).
    if (momentLatchRef.current) {
      autoSkippedRef.current = true;
      return;
    }
    if (isPending || isError) return;
    // A CREATE/JOIN STARTED HERE OWNS THE NAVIGATION — for the rest of this
    // mount, not just while its modal is open. Creating the first circle
    // invalidates `circles`, so the list can reach ONE circle while the modal
    // is still up, or in the render right after it closes (the modal's
    // onClose is urgent, its navigate is a router transition): skipping then
    // either unmounted the modal before its onSuccess ran (React Query drops
    // an unmounted observer's per-call callbacks) or REPLACED the history
    // entry the modal had just pushed with its first-run / paywall state.
    // Either way the user landed on the circle with no first-run wizard and,
    // if free, no onboarding paywall (proven 2026-09-30 under CPU throttling;
    // CirclePickerPage.createRace.test.tsx).
    if (showCreate || showJoin) {
      autoSkippedRef.current = true;
      return;
    }
    if (!circles || circles.length !== 1) return;
    // The required boxes are pending (Login-created account): this page holds them; the guard would send the
    // circle straight back here, so never skip into it.
    if (newAccountAskFor(user?.id) !== null) return;
    if ((location.state as PickerLocationState | null)?.fromSwitcher) return;
    if (linkNoticeShownRef.current) return;
    autoSkippedRef.current = true;
    navigate(`/circles/${circles[0].id}`, { replace: true });
  }, [circles, isPending, isError, location.state, navigate, showCreate, showJoin, user?.id]);

  // FIRST-TIME EMPTY STATE (1.4.3 "A2-complete"): no circles once the list has
  // loaded. It brings its own greeting eyebrow and h1, so the page header below
  // steps aside for it.
  const isEmpty = !isPending && !isError && (!circles || circles.length === 0);
  const {
    data: pendingInvites,
    isPending: invitesPending,
    isLoading: invitesLoading,
  } = usePendingInvites();
  const hasPendingInvite = (pendingInvites?.length ?? 0) > 0;

  /**
   * FIRST RUN v2 (1.4.3; every entry since 1.4.6): a signed-in person with NO circle and NO invite waiting
   * goes through the one question and the automatic create, never the Create circle form:
   *   - a "Who are you caring for?" answer in memory (asked on /signup)  -> the circle forms
   *   - a first run started in this tab but the answer was lost (the Apple / Google redirect
   *     reloads the page; web keeps the name in memory only)            -> ask again
   *   - otherwise                                                       -> ask (Back leads to the empty state,
   *     and its "Start a care circle" asks again)
   * Someone with a pending invite (or a parked invite code) is never asked on arrival, and any stored
   * answer is deleted; only their own "Start a care circle" asks. Nothing is decided until the invites have answered, so an invitee is never
   * given a circle by the automatic create. The header's Create circle (a second circle) keeps the form.
   */
  const invitedHere = hasPendingInvite || peekPendingInviteCode() !== null;
  const userId = user?.id;
  // The empty list instead of the question: after Back on it (until a reload), and on a deliberate arrival at
  // the list (leave / delete the only circle, "All circles"), as on mobile. A "create a circle" link asks.
  const [whoDismissed, setWhoDismissed] = useState(
    () =>
      !openedToCreate &&
      ((location.state as PickerLocationState | null)?.fromSwitcher === true ||
        (userId !== undefined && isFirstRunWhoDismissed(userId)))
  );
  const [firstRunDraft, setFirstRunDraft] = useState<FirstRunDraft | null>(() => peekFirstRunDraft());
  /** The questions are answered (an item, or Skip for now): the circle can form. */
  const draftComplete = firstRunDraft !== null && (firstRunDraft.item !== null || firstRunDraft.itemSkipped);
  const [askWho, setAskWho] = useState(false);
  const { showToast } = useToast();
  // Login-created accounts: the required 18+/Terms (and European health) boxes, before the first answer (P2).
  const consentAsk = newAccountAskFor(userId);
  const consentGate = useSignedInConsentGate(consentAsk);
  // Fable (1.4.6): for a Login-created account the required boxes guard EVERY exit but sign out: the answers,
  // the invite-code door and the invitations. Nothing redirects around them while they are pending.
  const askPending = consentAsk !== null;
  const gated = (go: () => void) => async (): Promise<void> => {
    if (await consentGate.gate()) go();
  };
  const parkedCode = peekPendingInviteCode();
  const openInviteDoor = gated(() => {
    // A code parked by an invite link waits behind the boxes: ticked, it goes back to its page (auto-accept).
    if (askPending && parkedCode) navigate(`/invite/${parkedCode}`);
    else setShowJoin(true);
  });
  /**
   * EXISTING ACCOUNT (contract decision 6): answers typed before signing in to an account that already has a
   * circle are never added to it. Say so once, then delete them. A draft whose circle this run already made (a
   * reload mid-send) is resumed instead (the moment below).
   */
  // This run's circle without its id (a reload between the create landing and the id write): Fable P1.
  const adoptCandidate =
    draftComplete && firstRunDraft && !firstRunDraft.circleId && circles
      ? adoptableFirstRunCircle(circles, firstRunDraft)
      : null;
  const resumable =
    draftComplete &&
    !!firstRunDraft &&
    (adoptCandidate !== null ||
      (!!firstRunDraft.circleId && !!circles?.some((c) => c.id === firstRunDraft.circleId))) &&
    itemsOwed(firstRunDraft);
  const droppedRef = useRef(false);
  useEffect(() => {
    if (!circles || circles.length === 0 || !firstRunDraft || resumable || momentLatchRef.current) return;
    if (droppedRef.current) return;
    // A reload between the circle landing and its id being written: the circle is this run's, so the item is
    // still sent there (Fable P1). Adopt it; `resumable` then holds and the moment finishes the send.
    if (draftComplete && !firstRunDraft.circleId) {
      const mine = adoptableFirstRunCircle(circles, firstRunDraft);
      if (mine) {
        const adopted = updateFirstRunDraft({ circleId: mine.id });
        if (itemsOwed(adopted)) {
          setFirstRunDraft(adopted);
          return;
        }
        // Nothing left to send (Skip for now): this run is done; no "not added" message.
        droppedRef.current = true;
        clearFirstRun();
        setFirstRunDraft(null);
        return;
      }
    }
    droppedRef.current = true;
    if (draftComplete && !firstRunDraft.circleId) {
      const item = firstRunDraft.item;
      showToast(
        item?.title
          ? t('circles:firstRun.existingNotAdded', { item: item.title })
          : t('circles:firstRun.existingNotAddedNoItem'),
        'info'
      );
      try {
        Analytics.firstRunExistingAccountItemDropped(item?.type ?? null);
      } catch {
        // Analytics never blocks.
      }
    }
    clearFirstRun();
    setFirstRunDraft(null);
  }, [circles, firstRunDraft, draftComplete, resumable, showToast, t]);
  // The invitations answer slowly (or never, offline): a spinner, never a blank page, and at most WAIT_CAP_MS.
  const [waitCapped, setWaitCapped] = useState(false);
  // `askWho` = the person saw the empty list (and any invitations) and chose to start their own circle.
  useEffect(() => {
    if (isEmpty && !invitesPending && invitedHere && !askWho) clearFirstRun();
  }, [isEmpty, invitesPending, invitedHere, askWho]);
  // Pending boxes come first: never a circle moment (nothing is created) and never a redirect around them.
  const computedFirstRunMode: 'none' | 'wait' | 'moment' | 'who' = askPending
    ? 'who'
    : resumable
      ? 'moment'
      : !isEmpty || (invitedHere && !askWho && !invitesPending)
      ? 'none'
      : invitesPending
        ? // Offline the invitations never answer: show the empty list rather than a blank page, and never
          // create (or ask) over an invitation that has not been seen.
          (invitesLoading || firstRunDraft || askWho || isFirstRunStarted()) && !waitCapped
          ? 'wait'
          : 'none'
        : draftComplete
          ? 'moment'
          : whoDismissed && !askWho && !isFirstRunStarted() && !firstRunDraft
            ? 'none'
            : 'who';
  useEffect(() => {
    if (computedFirstRunMode !== 'wait') return;
    const timer = window.setTimeout(() => setWaitCapped(true), WAIT_CAP_MS);
    return () => window.clearTimeout(timer);
  }, [computedFirstRunMode]);
  // LATCHED once the circle starts forming: the create invalidates the list, which then holds ONE
  // circle, and neither the empty-state branch nor the single-circle auto-skip may take over while
  // the moment finishes and hands the new circle (with its first-run state) to Today.
  if (computedFirstRunMode === 'moment' && firstRunDraft && draftComplete) momentLatchRef.current = firstRunDraft;
  const firstRunMode = momentLatchRef.current ? 'moment' : computedFirstRunMode;
  // A request for the form made with no circle is spent on the first run (or the empty list). Left standing,
  // it opened the form over the circle moment as soon as the list held the new circle.
  useEffect(() => {
    if (isEmpty) setShowCreate(false);
  }, [isEmpty]);
  // empty_state_viewed: once per page view (per mount), mobile parity.
  const emptyViewedRef = useRef(false);
  useEffect(() => {
    if (!isEmpty || firstRunMode !== 'none' || emptyViewedRef.current) return;
    emptyViewedRef.current = true;
    Analytics.emptyStateViewed('a2', hasPendingInvite);
  }, [isEmpty, hasPendingInvite, firstRunMode]);
  const greeting = t(`picker.greeting.${greetingKey()}`);

  let content: ReactElement;
  if (momentLatchRef.current) {
    content = <FirstRunCircleMoment draft={momentLatchRef.current} onWarmPage={setMomentWarm} />;
  } else if (isPending) {
    content = (
      <ul
        aria-busy="true"
        aria-label={t('common:loading')}
        className="m-0 mt-8 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2"
      >
        <CircleCardSkeleton />
        <CircleCardSkeleton />
        <CircleCardSkeleton />
      </ul>
    );
  } else if (isError) {
    content = (
      <Card variant="elevated" role="alert" className="mx-auto mt-8 max-w-lg p-8 text-center">
        <Text variant="h2" as="h2">
          {t('picker.errorTitle')}
        </Text>
        <p className="mt-2 text-ink-2">{t('picker.errorBody')}</p>
        <Button className="mt-6" onClick={() => void refetch()}>
          {t('common:retry')}
        </Button>
      </Card>
    );
  } else if (firstRunMode === 'wait') {
    content = (
      <div className="flex min-h-[60vh] items-center justify-center" aria-busy="true" data-testid="first-run-wait">
        <Spinner size={32} />
      </div>
    );
  } else if (firstRunMode === 'moment' && momentLatchRef.current) {
    content = <FirstRunCircleMoment draft={momentLatchRef.current} onWarmPage={setMomentWarm} />;
  } else if (firstRunMode === 'who') {
    content = (
      <div className="mx-auto w-full max-w-[480px] pt-2 md:pt-8">
        <FirstRunQuestions
          entry="signed_in"
          initialStage={firstRunDraft?.need && !askPending ? 'item' : 'who'}
          onExit={() => {
            if (userId) dismissFirstRunWho(userId);
            setWhoDismissed(true);
            setAskWho(false);
            clearFirstRun();
            setFirstRunDraft(null);
          }}
          onDone={() => {
            // Invitations that were on screen do not stop a create the person asked for.
            if (invitedHere) setAskWho(true);
            setFirstRunDraft(peekFirstRunDraft());
          }}
          whoGate={consentGate.gate}
          whoFooter={
            <SignedInFirstRunExtras
              consentBoxes={consentGate.boxes}
              onInviteCode={() => void openInviteDoor()}
              invitations={
                // Under the answers and in the app's own colours, as on mobile. Pending boxes gate it.
                <WarmOutside>
                  <PendingInvitesBanner beforeOpen={askPending ? consentGate.gate : undefined} />
                </WarmOutside>
              }
            />
          }
        />
      </div>
    );
  } else if (!circles || circles.length === 0) {
    content = (
      // "Start a care circle" (moss) and "I have an invite code" (outline), the
      // same pair and words as mobile's empty state and the Welcome screen.
      <EmptyCircles
        greeting={firstName ? `${greeting}, ${firstName}` : greeting}
        firstName={firstName || undefined}
        action={
          <Button
            size="lg"
            onClick={() => {
              if (userId) undismissFirstRunWho(userId);
              setWhoDismissed(false);
              setAskWho(true);
            }}
            offlineKind="change"
          >
            {t('picker.empty.start')}
          </Button>
        }
        joinAction={
          <Button size="sm" variant="outline" onClick={() => setShowJoin(true)} offlineKind="change">
            {t('picker.empty.inviteCode')}
          </Button>
        }
      />
    );
  } else {
    content = (
      <ul className="m-0 mt-8 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2">
        {circles.map((circle, index) => (
          <CircleCard
            key={circle.id}
            circle={circle}
            position={index + 1}
            circleCount={circles.length}
            unreadCount={byCircle?.[circle.id] ?? 0}
          />
        ))}
      </ul>
    );
  }

  // The header actions are shown once the list has loaded with at least one
  // circle (the empty state has its own CTAs, and loading/error states have
  // nothing to add alongside).
  const showHeaderActions = !isPending && !isError && circleCount > 0;

  // 1.4.6: the signed-in first run's questions, the own-name page and the payoff wear the warm photo look. The dialogs below
  // render outside it.
  const warm = !linkNotice && (momentWarm || (!momentLatchRef.current && !isPending && !isError && firstRunMode === 'who'));

  return (
    <>
    <WarmArea on={warm} className="min-h-[calc(100dvh-60px)]">
    <section className={`mx-auto w-full p-6 md:p-8 ${isEmpty ? 'max-w-[1120px] md:px-12' : 'max-w-[900px]'}`}>
      {linkNotice && (
        <CircleLinkNotMemberNotice
          source={linkNotice}
          onDismiss={() => setLinkNotice(null)}
        />
      )}
      <NeedsCircleSelectionBanner />
      {!isEmpty && !momentLatchRef.current && (
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          {firstName && (
            <p className="mb-1 text-md font-medium text-ink-3">
              {greeting}
            </p>
          )}
          <Text variant="pageTitle">{firstName ?? t('picker.heading')}</Text>
          {showHeaderActions && (
            <p className="mt-2 text-sm font-medium text-ink-3">
              {t('picker.careCircleCount', { count: circleCount })}
            </p>
          )}
        </div>
        {/* TWO PEER CHOICES, not an action and its afterthought.
            Join used to be a lone secondary button tucked to the left of
            Create, which reads as "the real thing is Create, and this other
            control is for people who did something unusual" — the opposite of
            the truth for an invitee, who must never be made to think they have
            to create a circle. Both controls are now the same size and sit
            either side of the `or` (copy that already existed in both locales
            and had no call site), so the pair reads as one question with two
            answers. Create keeps the filled variant: it IS the heavier
            commitment, and an invitee is being pointed at the other side of
            the `or`, not asked to out-shout it. */}
        {showHeaderActions && (
          // No `shrink-0` (WCAG 1.4.10): it pinned this row at its one-line
          // width (326px), 30px past a 320px viewport, so Create circle hung
          // off-screen; free to shrink, the buttons wrap instead.
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <Button variant="secondary" onClick={() => setShowJoin(true)} offlineKind="change">
              {t('circles:join.button')}
            </Button>
            <span className="text-sm text-ink-3">{t('circles:join.or')}</span>
            <Button onClick={() => setShowCreate(true)} offlineKind="change">{t('circles:create.create')}</Button>
          </div>
        )}
      </header>
      )}
      {/* Mirrors mobile's CircleListScreen invite banner — without it a web user
          who already has a circle has no route to /invites at all. */}
      {/* The warm first-run pages keep it out of the heading (mobile): the questions carry it under the answers
          (`whoFooter` above), the own-name page has none. */}
      {!momentWarm && !(firstRunMode === 'who' && !momentLatchRef.current) && <PendingInvitesBanner />}
      {content}
    </section>
    </WarmArea>

      {/* THE ESCAPE HATCH OUT OF CREATE. An invitee who lands on the create
          form has, until now, had exactly two exits: finish creating a circle
          they do not want, or cancel back to a page whose loudest control
          sends them straight back in. The two modals are siblings here — this
          page owns both flags — so switching is a close-then-open, never a
          modal inside a modal. */}
      {/* Create circle is for a SECOND circle (1.4.6): with none, the first run above is the way in,
          whatever asked for the form (an email link). */}
      {showCreate && !isPending && !isEmpty && (
        <CreateCircleModal
          onClose={() => setShowCreate(false)}
          onJoinInstead={() => {
            setShowCreate(false);
            setShowJoin(true);
          }}
        />
      )}
      {showJoin && (
        <JoinCircleModal
          // No circle yet: joining IS this person's first run (the funnel's `join` step).
          firstRun={isEmpty}
          onClose={() => setShowJoin(false)}
          onJoined={(circleId) =>
            navigate(
              peekPendingInviteeWelcome(user?.id, circleId)
                ? inviteeWelcomePath(circleId)
                : `/circles/${circleId}`
            )
          }
        />
      )}
    </>
  );
}
