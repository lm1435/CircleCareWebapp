import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { newAccountAskFor } from '@/lib/newAccountAsk';
import { useQuery } from '@tanstack/react-query';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { Badge, Button, ConfirmDialog, Eyebrow, Skeleton, Text, useToast } from '@/components/ui';
import { InviteRefusedView } from '@/components/invites/InviteRefusedView';
import { JoinCircleModal } from '@/components/circles/JoinCircleModal';
import { classifyInviteRefusal, type InviteRefusal } from '@/lib/inviteRefusal';
import { AuthShell } from '@/components/auth/AuthShell';
import { AuthTopBar } from '@/components/auth/AuthTopBar';
import { StoreBadges } from '@/components/layout/StoreBadges';
import {
  declineInviteByCode,
  isOwnOrMemberInvite,
  lookupInviteByCode,
  previewInviteByCode,
  type InviteMemberType,
} from '@/api/invites';
import { getApiError } from '@/api/auth';
import { formatInviteExpiryDate } from '@/lib/inviteExpiry';
import { useAuth } from '@/hooks/useAuth';
import { useAcceptInviteByCode } from '@/hooks/useJoinCircle';
import { useOpenJoinedCircle } from '@/hooks/useOpenJoinedCircle';
import type { AcceptInviteResponse } from '@/api/invites';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { consumePendingInviteCode, setPendingInviteCode } from '@/lib/pendingInviteCode';
import { firstRunFailReason, firstRunFunnel, getFirstRunPath, setFirstRunPath } from '@/lib/firstRunFunnel';
import { clearFirstRun } from '@/lib/firstRunDraft';
import { trackOnboardingCompleted } from '@/lib/onboardingAnalytics';
import { Analytics } from '@/lib/analytics';
import { failureContext, isUnreportedFailure } from '@/lib/apiErrors';
import { isCompleteJoinCode } from '@/lib/joinCode';
import { readDeclineError } from '@/lib/inviteDecline';
import { useDeviceKind } from '@/hooks/useDeviceKind';
import { openAppUrlFor, playStoreUrlFor } from '@/lib/appFirst';
import { peekPendingInviteCode } from '@/lib/pendingInviteCode';
import { DesktopQrCard } from '@/components/appFirst/DesktopQrCard';

// Invite-link sharing is SHIPPED: the mobile app's InviteMemberScreen shows
// Share/Copy actions on the inline success panel after an invite is created,
// and POST /circles/:id/invites returns `invite_url` pointing here. (An earlier
// version of this comment said those buttons were "commented out" in
// InviteMemberScreen.tsx — they had actually been deleted, and are now back.)
//
// ⚠️ STILL OPEN: deferred deep-linking, so a visitor who installs from this page
// auto-joins the circle instead of typing the code shown below. Until then the
// displayed code is the fallback for a fresh install.
// Store listing URLs are live (see src/lib/storeLinks.ts).

const COPIED_FEEDBACK_MS = 2000;

/** Accept answers that mean "this invite will not work"; anything else keeps the card and a retry line. */
const ACCEPT_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'INVITE_ALREADY_USED',
  'INVITE_EXPIRED',
  'INVITE_NOT_FOUND',
  'CIRCLE_ARCHIVED',
  'CARE_RECIPIENT_EXISTS',
]);

const roleBadgeVariant: Record<InviteMemberType, 'primary' | 'coral'> = {
  caregiver: 'primary',
  care_recipient: 'coral',
};

function DownloadButtons({ prompt }: { prompt: string }): ReactElement {
  return (
    <div className="flex flex-col items-center gap-3">
      <Eyebrow as="p" className="text-center">
        {prompt}
      </Eyebrow>
      <StoreBadges layout="stack" className="w-full max-w-xs" />
    </div>
  );
}

/**
 * Backend error code → copy for a failed ACCEPT (the visitor was signed in and
 * pressed "Accept invitation"). Same codes as the preview, different shape: a
 * single inline line under the button rather than a whole dead-end card.
 */
function acceptErrorMessage(t: (key: string) => string, code: string | undefined): string {
  switch (code) {
    // Two of the codes the API documents for accept that this switch used to
    // drop on the floor. (ALREADY_MEMBER is deliberately NOT here: it is
    // intercepted in `onError` above and navigates to /circles, because being
    // already in the circle is a success from the visitor's point of view.) `acceptFailed` is "something went wrong, try again", which is
    // actively misleading for an expired or spent invite: retrying cannot help,
    // and the visitor needs to know to ask for a new link. JoinCircleModal has
    // handled all three since it shipped — this path had simply drifted.
    case 'INVITE_EXPIRED':
      return t('acceptExpired');
    case 'INVITE_ALREADY_USED':
      return t('acceptAlreadyUsed');
    case 'CIRCLE_ARCHIVED':
      return t('acceptArchived');
    case 'CARE_RECIPIENT_EXISTS':
      return t('acceptRecipientExists');
    default:
      return t('acceptFailed');
  }
}

/**
 * Public invite landing page at /invite/:code — no auth required.
 *
 * Calls the unauthenticated limited-preview endpoint on mount and renders
 * the invitation (inviter, care recipient, circle, role) with app download
 * CTAs, or a warm error state for invalid/expired codes.
 *
 * PRIVACY: the invite code grants circle access — it is shown to the visitor
 * (that is the point) but must NEVER be logged or sent to analytics/error
 * reporting from this page.
 */
export default function InviteLandingPage(): ReactElement {
  const { t, i18n } = useTranslation('invite');
  const { t: tc } = useTranslation('common');
  // Decline copy is SHARED with the pending-invites list (members:pending.*), so
  // the two decline doors can never word it differently.
  const { t: tm } = useTranslation('members');
  const { code = '' } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { isAuthenticated, isBootstrapping, user } = useAuth();
  // 1.4.6 (Fable): an account created from the Login page has not ticked the required boxes yet. No exit skips
  // them: the code is parked and the first run (/circles) asks first; ticked, the invite door brings it back here.
  const termsAskPending = isAuthenticated && !isBootstrapping && newAccountAskFor(user?.id) !== null;
  const accept = useAcceptInviteByCode();
  const acceptGuard = useSubmitGuard();
  const openJoinedCircle = useOpenJoinedCircle();
  const [acceptError, setAcceptError] = useState<string | null>(null);
  // A refused ACCEPT (used by another account, cancelled, expired...) is a full state too, not an inline line.
  const [acceptRefusal, setAcceptRefusal] = useState<InviteRefusal | null>(null);
  // Backend normalizes too; normalize here so the displayed fallback code
  // matches what the app expects users to type.
  const displayCode = code.trim().toUpperCase();
  // 1.4.3: a code is 6 or 8 letters/digits. Anything else (7, 9, punctuation)
  // can never be an invite, so it gets the "expired or invalid" card straight
  // away instead of a round trip to a rate-limited endpoint.
  const malformedCode = !isCompleteJoinCode(displayCode);

  const previewQuery = useQuery({
    queryKey: ['invitePreview', displayCode],
    queryFn: () => previewInviteByCode(displayCode),
    enabled: !malformedCode,
    retry: false, // 404/400 are definitive; endpoint is rate-limited
    staleTime: Infinity,
  });
  const invite = previewQuery.data;
  const isPending = !malformedCode && previewQuery.isPending;
  const isError = malformedCode || previewQuery.isError;
  const error = previewQuery.error;

  // WHO IS LOOKING (2026-10-17). The preview above is unauthenticated, so it
  // cannot say whether the signed-in visitor SENT this invite. An inviter who
  // opened their own link (to check it, or by pasting it back into a browser)
  // was offered "Accept invitation" — and before the backend fix, accepting
  // marked the invite used, so the family member it was meant for was told it
  // had already been used. The authenticated lookup carries
  // `viewer_relationship`; the sender and existing members get a calm note and
  // a way back to the circle instead of Accept. A failed lookup falls back to
  // the ordinary Accept (the backend no longer lets a member consume it).
  const viewerLookup = useQuery({
    queryKey: ['inviteViewer', displayCode],
    queryFn: () => lookupInviteByCode(displayCode),
    enabled: !!invite && isAuthenticated && !isBootstrapping,
    retry: false,
    staleTime: 60 * 1000,
  });
  const ownInvite = isOwnOrMemberInvite(viewerLookup.data) ? viewerLookup.data! : null;
  // Hold the action area until we know who is looking, so Accept never flashes
  // for the sender before the note replaces it.
  const viewerPending = isAuthenticated && !!invite && viewerLookup.isPending;

  // The api client unwraps errors — the code lives at err.error.code, which is
  // exactly what `getApiError` reads (never err.response.data.error.code).
  // 1.4.6: every refusal is classified into one closed reason (lib/inviteRefusal). A network failure, a 5xx or a
  // 429 is NEVER shown as expired / invalid / used (the old page did exactly that).
  const refusal = isError
    ? malformedCode
      ? ({ reason: 'invalid' } as const)
      : classifyInviteRefusal(error, { signedIn: isAuthenticated })
    : null;
  const [joinOpen, setJoinOpen] = useState(false);
  const memberCircle = refusal?.reason === 'already_member' ? refusal.memberCircle : undefined;
  useEffect(() => {
    // A member opening a used share link is not an error: land in the circle and say so.
    if (!memberCircle?.id) return;
    showToast(t('refused.alreadyMember'), 'success');
    navigate(`/circles/${memberCircle.id}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberCircle?.id]);

  // FIRST RUN FUNNEL, the invited path's `join` step (mobile's Join screen). A SIGNED-OUT arrival is a
  // first run (path `invited`): viewed once; a link that cannot be used (malformed, not found, expired,
  // spent) is a failed join with its closed reason, once per arrival. A signed-in visitor is not
  // onboarding here unless this tab's run is already `invited` (the hand-off back from sign-up).
  const joinViewedRef = useRef(false);
  const joinPreviewFailedRef = useRef(false);
  useEffect(() => {
    if (isBootstrapping || isAuthenticated) return;
    if (!joinViewedRef.current) {
      joinViewedRef.current = true;
      setFirstRunPath('invited');
      firstRunFunnel.viewed('join');
    }
    if (isError && !joinPreviewFailedRef.current) {
      joinPreviewFailedRef.current = true;
      firstRunFunnel.failed('join', malformedCode ? 'invalid_code' : firstRunFailReason(error));
    }
  }, [isBootstrapping, isAuthenticated, isError, malformedCode, error]);

  // APP FIRST (owner decision 2026-11-28): on a phone or tablet the primary action is to get the app (the invite
  // code is shown big, selectable and copyable); "Continue in the browser instead" is the quiet way to today's
  // web join. Someone who already pressed "Sign in / Create account" on this page (a parked code for this invite)
  // chose the browser: they are never put back in front of the app step. Never blocks: the browser path is one
  // tap away and the web join itself is untouched.
  const device = useDeviceKind();
  const phoneOrTablet = device.kind !== 'desktop';
  const [browserChosen, setBrowserChosen] = useState(() => peekPendingInviteCode() === displayCode);
  const appFirst = phoneOrTablet && !browserChosen;
  const appFirstShownRef = useRef(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimeout.current) clearTimeout(copyTimeout.current);
    },
    []
  );

  // Accept the invite when the visitor is already signed in. The preview
  // endpoint doesn't expose the circle id, but the ACCEPT response does
  // (`data.circle`), so on success we open the joined circle and name it —
  // parity with mobile. If the backend returns `circle: null` the join still
  // happened: generic toast + the circle picker. An already-member result is a
  // success from the user's point of view — send them to the picker too.
  //
  // `disabled={accept.isPending}` on the button is the VISUAL guard and lands a
  // render too late to stop a second press in the same tick (see
  // `useGuardedSubmit`); POST /invites/code/:code/accept is rate-limited twice
  // over (`inviteGuessRateLimit` per IP + `inviteRedeemRateLimit` per user) and
  // the second call resolves to ALREADY_MEMBER, which this handler treats as a
  // redirect — so a double press could bounce the visitor to /circles out from
  // under the success toast.
  //
  // ONE HANDLER FOR BOTH ENTRY POINTS, SETTLED ON THE PROMISE — NOT ON
  // `mutate(code, { onSuccess })`. The sign-in handoff below calls this from a
  // MOUNT effect, and per-call mutate callbacks are delivered through the
  // component's MutationObserver only while it is still attached to the
  // mutation. StrictMode's mount double-invoke (and any real unmount/remount)
  // unsubscribes the observer between `mutate` and the response, and
  // `MutationObserver.onUnsubscribe` detaches it from the in-flight mutation for
  // good — so the accept landed (200, membership written, the hook-level circle
  // invalidation ran) but the toast and the navigation never did, leaving the
  // joiner on the invite card. `mutateAsync`'s promise is the mutation's own
  // and settles regardless of observers. Pending state is local for the same
  // reason: a detached observer's `isPending` never flips back.
  const [accepting, setAccepting] = useState(false);
  const acceptAsync = accept.mutateAsync;
  const handleAccept = useCallback(async (): Promise<void> => {
    if (!acceptGuard.claim()) return;
    setAcceptError(null);
    setAcceptRefusal(null);
    setAccepting(true);
    let result: AcceptInviteResponse;
    try {
      result = await acceptAsync(displayCode);
    } catch (err) {
      const errorCode = getApiError(err)?.code;
      if (errorCode === 'ALREADY_MEMBER') {
        navigate('/circles');
        return;
      }
      if (getFirstRunPath() === 'invited') firstRunFunnel.failed('join', firstRunFailReason(err));
      // `error_occurred` for the admin digest: enums only — never the invite
      // code, no circle_id. ALREADY_MEMBER (above) is a success, not a failure.
      if (!isUnreportedFailure(err)) Analytics.errorOccurred('invite_accept', 'invite_accept_create_failed',
        failureContext('invite_accept', 'create', err)
      );
      const refused = classifyInviteRefusal(err, { signedIn: true });
      if (refused.reason === 'already_member' && refused.memberCircle?.id) {
        showToast(t('refused.alreadyMember'), 'success');
        navigate(`/circles/${refused.memberCircle.id}`, { replace: true });
        return;
      }
      // Definitive refusals get a full state; transient or unrelated trouble keeps the card and its inline retry line.
      if (errorCode && ACCEPT_REFUSAL_CODES.has(errorCode)) {
        setAcceptRefusal(refused);
      } else {
        setAcceptError(acceptErrorMessage(t, errorCode));
      }
      return;
    } finally {
      // Releases on every path. The success path navigates away just below,
      // where the release is harmless.
      setAccepting(false);
      acceptGuard.release();
    }
    // Success — outside the try, so a throw here can never be misreported as
    // a failed accept for a join that landed.
    //
    // R4-5: joined their first circle here → onboarding complete. No-op when
    // this browser already saw the user with circles ('existing' fired).
    // ALREADY_MEMBER rejects, so it never fires 'joined'. Carries only the path
    // enum — never the invite code.
    trackOnboardingCompleted('joined');
    // The accept funnel was previously unmeasured on BOTH platforms — 122
    // invites sent since January produced zero invite_accepted events, so there
    // was no way to tell a working join from a silently broken one.
    Analytics.inviteAccepted(undefined, 'invite_link');
    // First run funnel: the invited path's `join` finished (the server made them a member).
    if (getFirstRunPath() === 'invited') firstRunFunnel.completed('join');
    // Confirm the join by name and open the joined circle ("You've joined
    // <name>"); `circle: null` → generic copy + /circles.
    // Onboarding 1.3.1: a NEW member lands on the invitee welcome (names from the
    // preview, role from the accept response), then Today.
    openJoinedCircle(result.circle, {
      inviterName: invite?.invited_by_name,
      recipientName: invite?.circle.recipient_name,
      viewOnly: result.view_only,
      memberType: invite?.member_type,
    });
  }, [acceptAsync, acceptGuard, displayCode, invite, navigate, openJoinedCircle, showToast, t]);

  // Returning from the sign-in handoff: finish the job the visitor started.
  //
  // A code parked in sessionStorage means they pressed "Sign in to accept" on
  // THIS page — intent to join is already expressed, so accept on their behalf
  // rather than re-rendering the same card with a second, differently labelled
  // button they have to notice and press again. Every other authenticated
  // arrival just drops the parked code so a stale one can't hijack this landing.
  //
  // `consumePendingInviteCode` is get-and-clear and the ref guards StrictMode's
  // double-invoke, so accept fires at most once per handoff. Declared after
  // handleAccept: naming it in the dep array before its initializer runs would
  // throw (temporal dead zone) on every render of this page.
  const autoAccepted = useRef(false);
  useEffect(() => {
    if (isBootstrapping || !isAuthenticated) return;
    if (termsAskPending) return;
    // Wait for the preview, then (when it found an invite) for the viewer
    // lookup: the SENDER who signed in from their own link must not be
    // auto-"accepted" into the circle they own.
    if (isPending || (invite && viewerLookup.isPending)) return;
    if (ownInvite) {
      consumePendingInviteCode();
      return;
    }
    const parked = consumePendingInviteCode();
    if (parked === displayCode && !autoAccepted.current) {
      autoAccepted.current = true;
      void handleAccept();
    }
  }, [
    isBootstrapping,
    isAuthenticated,
    displayCode,
    handleAccept,
    isPending,
    invite,
    viewerLookup.isPending,
    ownInvite,
    termsAskPending,
  ]);

  useEffect(() => {
    if (termsAskPending && !malformedCode) setPendingInviteCode(displayCode);
  }, [termsAskPending, malformedCode, displayCode]);

  // Not signed in: route to signup, preserving this invite page as the return
  // destination. SignUpPage always hands off to /verify-email, which has no
  // router state to honor — the sessionStorage code is what brings the invitee
  // back here (VerifyEmailPage / AuthCallbackPage both peek it).
  //
  // Create-account is the PRIMARY action: an invitee is by definition someone
  // who was just told about CircleCare, so the common case is no account yet.
  // Sending them to /login first cost us every web invitee through 2026-08-13
  // (17 invite opens, 0 accepts) — one of them typed credentials for an account
  // that did not exist, got "Invalid email or password", and never came back.
  const handleCreateAccount = useCallback(() => {
    // 1.4.6: an invitee never gets the care questions' answers made into a circle (contract: draft deleted).
    clearFirstRun();
    setPendingInviteCode(displayCode);
    setFirstRunPath('invited');
    navigate('/signup', { state: { from: { pathname: `/invite/${displayCode}` } } });
  }, [navigate, displayCode]);

  // Secondary path for an invitee who already has an account (e.g. an existing
  // mobile user). Preserves the return destination twice over — router state
  // for the email/password path (LoginPage honors location.state.from.pathname)
  // AND sessionStorage for the paths where router state cannot survive (OAuth
  // full-page redirect, login → signup → verify-email).
  const handleSignIn = useCallback(() => {
    // 1.4.6: an invitee never gets the care questions' answers made into a circle (contract: draft deleted).
    clearFirstRun();
    setPendingInviteCode(displayCode);
    setFirstRunPath('invited');
    navigate('/login', { state: { from: { pathname: `/invite/${displayCode}` } } });
  }, [navigate, displayCode]);

  // DECLINE BY CODE (1.4.3). A shared-link invite has no address, so the
  // invitee's pending list never shows it; this page is where they can say no.
  // Signed in, not the sender, not a member (the backend refuses those with
  // NOT_INVITEE; the button is never offered to them). Confirm first, then one
  // guarded call. Same copy and analytics as the pending-invites list.
  const [confirmDecline, setConfirmDecline] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [declineError, setDeclineError] = useState<string | null>(null);
  const declineGuard = useSubmitGuard();
  const memberTypeEnum: 'caregiver' | 'care_recipient' =
    invite?.member_type === 'care_recipient' ? 'care_recipient' : 'caregiver';
  const handleDeclineTap = useCallback(() => {
    Analytics.inviteDeclineTapped(memberTypeEnum);
    setDeclineError(null);
    setConfirmDecline(true);
  }, [memberTypeEnum]);
  const handleDecline = useCallback(async (): Promise<void> => {
    if (!declineGuard.claim()) return;
    setDeclining(true);
    try {
      const result = await declineInviteByCode(displayCode);
      Analytics.inviteDeclineConfirmed(memberTypeEnum, result?.already_declined === true);
      setDeclined(true);
    } catch (err) {
      const reading = readDeclineError(err);
      Analytics.inviteDeclineFailed(reading.code);
      setDeclineError(
        reading.messageKey === 'declineErrorUsed'
          ? tm('pending.declineErrorUsed')
          : reading.messageKey === 'declineErrorInactive'
            ? tm('pending.declineErrorInactive')
            : reading.messageKey === 'declineErrorExpired'
              ? tm('pending.declineErrorExpired')
              : reading.messageKey === 'declineErrorRateLimit'
                ? tm('pending.declineErrorRateLimit')
                : tm('pending.declineErrorGeneric')
      );
    } finally {
      setDeclining(false);
      setConfirmDecline(false);
      declineGuard.release();
    }
  }, [declineGuard, displayCode, memberTypeEnum, tm]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(displayCode);
      setCopyFailed(false);
      setCopied(true);
      if (appFirst) Analytics.appFirstCodeCopied();
      if (copyTimeout.current) clearTimeout(copyTimeout.current);
      copyTimeout.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      // Clipboard unavailable (permissions/insecure context) — point the user
      // at the visible code instead of failing silently.
      setCopied(false);
      setCopyFailed(true);
    }
  }, [displayCode, appFirst]);

  // SPA NOTE: react-helmet-async updates these tags at runtime, which link
  // crawlers (iMessage, WhatsApp, Facebook...) do NOT execute. The deployment
  // config must add a prerender rule for /invite/* so per-invite OG tags are
  // served to crawlers (deployment task). index.html carries the static
  // defaults for every other route.
  // THE INVITER'S NAME MAY BE ABSENT, AND THE FALLBACK IS OURS TO RENDER.
  //
  // `invited_by_name` is `string | null`. The backend sends null whenever the
  // inviter has no first_name — which is EVERY Apple/Google OAuth signup, so
  // this is a common path, not an edge case. It deliberately does not
  // substitute anything itself: the preview endpoint is unauthenticated and
  // carries no Accept-Language, so it can emit neither an English word (copy
  // shipped as data) nor the inviter's email local-part (personal data, and
  // this component would put it in a public, crawler-cached og:title).
  //
  // Rendering the fallback HERE is what keeps it translated — i18n also
  // silently coerces a null interpolation to '', which would otherwise leave
  // "  invited you to CircleCare".
  const inviterName = invite?.invited_by_name ?? t('inviterFallback');

  // app_first_shown: once per arrival, when a usable invite is on screen for a phone or tablet.
  const appFirstVisible = !!invite && !ownInvite && !declined && !viewerPending && !isBootstrapping && appFirst;
  useEffect(() => {
    if (!appFirstVisible || appFirstShownRef.current) return;
    appFirstShownRef.current = true;
    Analytics.appFirstShown({ surface: 'invite', platform: device.platform });
  }, [appFirstVisible, device.platform]);

  // `expires_at` is a real instant, so the reader's own locale/zone is the right
  // formatter — same call mobile's invite preview makes on the same field.
  const expiresOn = formatInviteExpiryDate(invite?.expires_at, i18n.language);

  const ogTitle = invite ? t('og.title', { inviterName }) : 'CircleCare';
  // A care RECIPIENT's circle is about them (its name is their own name), so
  // the caregiver framing ("X invited you to help care for <you>") reads wrong.
  const isRecipientInvite = invite?.member_type === 'care_recipient';
  const ogDescription = invite
    ? isRecipientInvite
      ? t('og.descriptionRecipient')
      : t('og.description', {
          circleName: invite.circle.name,
          recipientName: invite.circle.recipient_name,
        })
    : t('appDescription');

  if (termsAskPending) return <Navigate to="/circles" replace />;

  return (
    <AuthShell>
      <Helmet>
        {/* No <html lang> here: App.tsx keeps it in sync with i18n, and Helmet REMOVES
            the attribute when this page unmounts, which left every page after the
            landing (the invitee welcome, Today) without a document language. */}
        <title>{ogTitle}</title>
        <meta property="og:title" content={ogTitle} />
        <meta property="og:description" content={ogDescription} />
        <meta name="description" content={ogDescription} />
      </Helmet>

      <div className="flex flex-col gap-6">
        <AuthTopBar />

        {isPending && (
          <div aria-busy="true" className="flex flex-col gap-4">
            <p className="sr-only" role="status">
              {t('loading')}
            </p>
            <Skeleton className="mx-auto h-7 w-3/4" />
            <Skeleton className="mx-auto h-5 w-1/2" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="mx-auto h-5 w-2/3" />
          </div>
        )}

        {isError && refusal && refusal.reason !== 'already_member' && (
          <>
            <InviteRefusedView
              reason={refusal.reason}
              surface="invite_page"
              signedIn={isAuthenticated}
              email={user?.email}
              onSignIn={handleSignIn}
              onEnterCode={() => setJoinOpen(true)}
              onRetry={() => {
                if (!previewQuery.isFetching) void previewQuery.refetch();
              }}
              onNotNow={() => navigate('/circles')}
            />
            <DownloadButtons prompt={t('downloadPromptError')} />
            <p className="m-0 text-center text-sm text-ink-3 text-balance">{t('appDescription')}</p>
          </>
        )}

        {invite && acceptRefusal && (
          <InviteRefusedView
            reason={acceptRefusal.reason}
            surface="invite_page"
            signedIn={isAuthenticated}
            email={user?.email}
            onSignIn={handleSignIn}
            onRetry={() => void handleAccept()}
            onNotNow={() => navigate('/circles')}
          />
        )}

        {invite && !acceptRefusal && (
          <>
            <div className="flex flex-col items-center gap-3 text-center">
              <Text variant="h2" as="h1" className="text-balance">
                {/* The SENDER is not "invited" — their headline is the note. */}
                {ownInvite
                  ? ownInvite.viewer_relationship === 'inviter'
                    ? t('ownLink.title')
                    : t('memberLink.title')
                  : isRecipientInvite
                  ? t('titleRecipient')
                  : t('title', {
                      inviterName,
                      recipientName: invite.circle.recipient_name,
                    })}
              </Text>
              {isRecipientInvite && !ownInvite ? (
                <p className="m-0 text-base text-ink-2 text-balance">
                  {t('invitedByRecipient', { inviterName })}
                </p>
              ) : (
                <p className="m-0 text-sm text-ink-2">
                  <Eyebrow as="span">{t('circleLabel')}</Eyebrow>{' '}
                  <span className="block text-base text-ink">{invite.circle.name}</span>
                </p>
              )}
              <Badge variant={roleBadgeVariant[invite.member_type] ?? 'default'}>
                {t(`roles.${invite.member_type}`)}
              </Badge>
              {/* Deadline — parity with mobile's invite preview, which has shown
                  it since launch. Omitted entirely when the date is missing or
                  unparseable rather than rendering "Invalid Date" on an invite
                  that still works. */}
              {expiresOn ? (
                <p className="m-0 text-sm text-ink-3">
                  <Eyebrow as="span">{t('expiresLabel')}</Eyebrow> {expiresOn}
                </p>
              ) : null}
            </div>

            {!isBootstrapping && !viewerPending && ownInvite && (
              <div
                className="flex flex-col items-center gap-3 text-center"
                data-testid="own-invite-link-notice"
              >
                <p className="m-0 text-base text-ink-2 text-balance">
                  {ownInvite.viewer_relationship === 'inviter'
                    ? t('ownLink.message')
                    : t('memberLink.message')}
                </p>
                <Button
                  className="w-full max-w-xs"
                  onClick={() => navigate(`/circles/${ownInvite.circle.id}`)}
                >
                  {t('goToCircle')}
                </Button>
              </div>
            )}

            {!isBootstrapping && !viewerPending && !ownInvite && declined && (
              <p
                role="status"
                className="m-0 text-center text-base text-ink-2 text-balance"
                data-testid="invite-declined-notice"
              >
                {tm('pending.declineSuccess')}
              </p>
            )}

            {appFirstVisible && (
              <div className="flex flex-col items-center gap-4 text-center" data-testid="invite-app-first">
                <section aria-labelledby="invite-app-first-title" className="flex w-full flex-col items-center gap-3">
                  <h2 id="invite-app-first-title" className="m-0 text-lg font-semibold text-ink">
                    {tc('appFirst.getAppToJoin')}
                  </h2>
                  <p className="m-0 text-sm text-ink-2 text-balance">{tc('appFirst.reason')}</p>
                  <StoreBadges
                    layout="stack"
                    className="w-full max-w-xs"
                    only={device.platform === 'ios' || device.platform === 'android' ? device.platform : undefined}
                    playHref={playStoreUrlFor(displayCode)}
                    onStoreClick={(store) =>
                      Analytics.appFirstStoreTapped({ surface: 'invite', store: store === 'android' ? 'play' : 'app_store' })
                    }
                  />
                </section>
                <div className="flex w-full flex-col items-center gap-2 border-t border-line-2 pt-4">
                  <p className="m-0 text-sm text-ink-2">{tc('appFirst.codeLabel')}</p>
                  <p
                    className="m-0 select-all break-all font-mono text-lg font-semibold tracking-widest text-ink"
                    data-testid="invite-app-first-code"
                  >
                    {displayCode}
                  </p>
                  <Button variant="secondary" onClick={() => void handleCopy()} data-testid="invite-app-first-copy">
                    {copied ? tc('appFirst.codeCopied') : tc('appFirst.copyCode')}
                  </Button>
                  <p className="m-0 text-sm text-ink-2 text-balance">{tc('appFirst.codeHint')}</p>
                  {copyFailed ? <p className="m-0 text-sm text-ink-3 text-balance">{t('copyFailed')}</p> : null}
                  <span aria-live="polite" className="sr-only" data-testid="invite-copy-announcement">
                    {copied ? t('codeCopied') : copyFailed ? t('copyFailed') : ''}
                  </span>
                </div>
                <a
                  href={openAppUrlFor(displayCode)}
                  className="inline-flex min-h-11 items-center text-sm font-medium text-ink underline"
                  data-testid="invite-open-app"
                  onClick={() => Analytics.appFirstOpenAppTapped({ surface: 'invite' })}
                >
                  {tc('appFirst.openApp')}
                </a>
                <Button
                  variant="ghost"
                  tone="neutral"
                  size="sm"
                  data-testid="invite-continue-browser"
                  onClick={() => {
                    Analytics.appFirstContinueWebTapped({ surface: 'invite' });
                    setBrowserChosen(true);
                  }}
                >
                  {tc('appFirst.continueWeb')}
                </Button>
              </div>
            )}

            {!appFirst && !isBootstrapping && !viewerPending && !ownInvite && !declined && (
              <div className="flex flex-col items-center gap-3">
                {isAuthenticated ? (
                  <>
                    <Button
                      className="w-full max-w-xs"
                      onClick={() => void handleAccept()}
                      offlineKind="change"
                      disabled={accepting || declining}
                    >
                      {accepting ? t('accepting') : t('accept')}
                    </Button>
                    <Button
                      variant="ghost"
                      tone="neutral"
                      className="w-full max-w-xs"
                      onClick={handleDeclineTap}
                      offlineKind="change"
                      disabled={accepting || declining}
                      data-testid="invite-decline"
                    >
                      {declining ? tm('pending.declining') : tm('pending.decline')}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button className="w-full max-w-xs" onClick={handleCreateAccount}>
                      {t('createAccountToAccept')}
                    </Button>
                    <Button variant="ghost" className="w-full max-w-xs" onClick={handleSignIn}>
                      {t('signInInstead')}
                    </Button>
                  </>
                )}
                {acceptError ? (
                  <p role="alert" className="m-0 text-sm text-terracotta-deep text-balance">
                    {acceptError}
                  </p>
                ) : null}
                {declineError ? (
                  <p role="alert" className="m-0 text-sm text-terracotta-deep text-balance">
                    {declineError}
                  </p>
                ) : null}
              </div>
            )}

            {!appFirstVisible && <DownloadButtons prompt={t('downloadPromptValid')} />}

            {!appFirstVisible && (
            <div className="flex flex-col items-center gap-2 border-t border-line-2 pt-4">
              <p className="m-0 text-sm text-ink-2">
                {t('codeLabel')} <span className="font-mono font-semibold text-ink">{displayCode}</span>
              </p>
              <Button variant="ghost" onClick={() => void handleCopy()}>
                {copied ? t('copied') : t('copyCode')}
              </Button>
              {copyFailed ? (
                <p className="m-0 text-sm text-ink-3 text-balance">{t('copyFailed')}</p>
              ) : null}
              {/* Announces the copy outcome, success or failure. Always mounted:
                  a live region inserted together with its text (the visible
                  failure line above used to be one) is often not announced. */}
              <span aria-live="polite" className="sr-only" data-testid="invite-copy-announcement">
                {copied ? t('codeCopied') : copyFailed ? t('copyFailed') : ''}
              </span>
            </div>
            )}

            {/* A desktop keeps today's flow; a QR card is the way to get the app onto the phone (this page already shows the code). */}
            {!phoneOrTablet && !ownInvite && !declined && (
              <DesktopQrCard />
            )}

            <p className="m-0 text-center text-sm text-ink-3 text-balance">{t('appDescription')}</p>
          </>
        )}
      </div>
      {joinOpen ? (
        <JoinCircleModal
          onClose={() => setJoinOpen(false)}
          onJoined={(circleId) => navigate(`/circles/${circleId}`)}
        />
      ) : null}
      {confirmDecline && invite ? (
        <ConfirmDialog
          offlineKind="change"
          icon="mail-outline"
          title={tm('pending.declineTitle')}
          message={tm('pending.declineMessage', { inviter: inviterName })}
          confirmLabel={tm('pending.decline')}
          cancelLabel={tm('pending.declineKeep')}
          destructive
          confirmDisabled={declining}
          onConfirm={() => void handleDecline()}
          onCancel={() => setConfirmDecline(false)}
        />
      ) : null}
    </AuthShell>
  );
}
