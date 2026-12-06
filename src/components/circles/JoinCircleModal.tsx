import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Card, Modal, Text, useToast } from '@/components/ui';
import { getApiError } from '@/api/auth';
import { useLookupInviteByCode, useAcceptInviteByCode } from '@/hooks/useJoinCircle';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { joinedCircleMessage } from '@/hooks/useOpenJoinedCircle';
import { useAuth } from '@/hooks/useAuth';
import { recordPendingInviteeWelcome } from '@/lib/inviteeWelcome';
import { extractJoinCode, isCompleteJoinCode } from '@/lib/joinCode';
import { JoinCodeField } from './JoinCodeField';
import { trackOnboardingCompleted } from '@/lib/onboardingAnalytics';
import { InviteRefusedView } from '@/components/invites/InviteRefusedView';
import { classifyInviteRefusal, type InviteRefusal } from '@/lib/inviteRefusal';
import { Analytics } from '@/lib/analytics';
import { isOwnOrMemberInvite, type InviteByCode } from '@/api/invites';
import { firstRunFailReason, firstRunFunnel, getFirstRunPath, setFirstRunPath } from '@/lib/firstRunFunnel';

// Web port of mobile/src/components/JoinCircleModal.tsx — the two-step
// join-by-code flow for an already-authenticated user:
//   1. Enter an invite code (six-box OtpInput, alphanumeric) → look it up
//      (GET /invites/code/:code)
//   2. Preview the circle (name / caring for / invited by + joining-as role)
//      → confirm (POST /invites/code/:code/accept)
// On success the circle list is invalidated (by useAcceptInviteByCode) and the
// caller navigates to the joined circle via onJoined.
//
// PRIVACY: the invite code is user-entered and grants circle access — it is
// never logged or sent to analytics from here.
//
// R4-2 (docs/plans/condition-tags.md Round 4): the code field auto-uppercases
// and strips spaces/dashes on type AND paste (OtpInput's alphanumeric mode),
// submit enables at exactly 6 normalized chars, and — when the browser
// exposes navigator.clipboard.readText — a "Paste code" button reads the
// clipboard ON CLICK ONLY (never automatically) and fills the field when the
// clipboard holds exactly a 6-char alphanumeric code. Clipboard permission
// denials are swallowed silently (no toast, no error state).

export interface JoinCircleModalProps {
  onClose: () => void;
  /** Called after a successful join with the joined circle's id. */
  onJoined: (circleId: string) => void;
  /**
   * The person has NO circle yet ("I have an invite code" on the empty state): this modal is the
   * first run's `join` step (path `invited`). Off for a second circle, which is not onboarding.
   */
  firstRun?: boolean;
}

/** Display name for the inviter — full name when known, else the email. */
function inviterName(invite: InviteByCode): string {
  const { first_name, last_name, email } = invite.invited_by;
  // TRIM BEFORE THE TRUTHINESS TEST — ' ' is truthy, takes the name branch,
  // then `.trim()`s to '' and renders a blank inviter.
  const firstName = first_name?.trim();
  if (firstName) return `${firstName} ${last_name?.trim() ?? ''}`.trim();
  return email;
}

/**
 * Most circles are named after the person being cared for, so the circle name
 * and the recipient name are frequently identical. When they are, showing both
 * the "Circle" and "Caring for" rows is pure repetition — collapse to one.
 */
function circleNameIsDistinct(invite: InviteByCode): boolean {
  const name = invite.circle.name?.trim().toLowerCase() ?? '';
  const recipient = invite.circle.recipient_name?.trim().toLowerCase() ?? '';
  return name.length > 0 && name !== recipient;
}

/**
 * Backend error code → invite-modal copy.
 *
 * ONE switch for both steps (look-up and accept), mirroring
 * mobile/src/components/JoinCircleModal.tsx: a code that only one endpoint
 * raises today costs nothing here, and every code missing from it silently
 * becomes "we couldn't find that invite code" — a lie for the archived and
 * care-recipient cases, which sends the invitee hunting for a typo that does
 * not exist. Unrecognised codes fall through to the caller's own `fallback`.
 *
 * Every key is a LITERAL so the static translation-key audit
 * (src/i18n/__tests__) can resolve it; a `KEYS[code]` table would make all of
 * them unverifiable at once.
 */
function joinErrorMessage(
  t: (key: string) => string,
  code: string | undefined,
  fallback: string
): string {
  switch (code) {
    case 'INVITE_EXPIRED':
      return t('joinModal.expired');
    case 'INVITE_ALREADY_USED':
      return t('joinModal.alreadyUsed');
    case 'ALREADY_MEMBER':
      return t('joinModal.alreadyMember');
    // The circle was archived (deleted by its owner) AFTER the invite was sent.
    // Raised by the look-up, the preview and both accepts — the code is
    // perfectly valid, so "double-check it" is the wrong thing to say.
    case 'CIRCLE_ARCHIVED':
      return t('joinModal.circleArchived');
    // A second care-recipient invite into a circle that already has one. A
    // partial unique index backstops it, so it arrives as a 400 from accept.
    case 'CARE_RECIPIENT_EXISTS':
      return t('joinModal.careRecipientExists');
    default:
      return fallback;
  }
}

export function JoinCircleModal({
  onClose,
  onJoined,
  firstRun: firstRunProp = false,
}: JoinCircleModalProps): ReactElement {
  const { t } = useTranslation(['circles', 'invite']);
  const { showToast } = useToast();

  const [code, setCode] = useState('');
  const [invite, setInvite] = useState<InviteByCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 1.4.6: a refused look-up or accept swaps the dialog body for the shared refused state.
  const [refusal, setRefusal] = useState<InviteRefusal | null>(null);
  const lastStepRef = useRef<'lookup' | 'accept'>('lookup');
  // "We didn't find a code" hint after a Paste-code click with non-code content.
  const [pasteMiss, setPasteMiss] = useState(false);

  // OtpInput's own `autoFocus` (below) is dead inside Modal — the shell always
  // claims initial focus for its close button. `initialFocusRef` on the Modal
  // (further down) is how the first code box wins that race instead.
  const codeFieldRef = useRef<HTMLInputElement>(null);

  const { user } = useAuth();
  const userId = user?.id;
  const lookup = useLookupInviteByCode();
  const accept = useAcceptInviteByCode();
  // Both steps hit rate-limited invite endpoints (`inviteGuessRateLimit` per
  // IP + `inviteRedeemRateLimit` per user) and both are driven by buttons whose
  // only protection was `loading={...isPending}` — state React commits a render
  // too late to reject a second press in the same tick (see `useGuardedSubmit`).
  // One guard per step: they belong to two different views of this modal and
  // must not block each other.
  const lookupGuard = useSubmitGuard();
  const acceptGuard = useSubmitGuard();

  // First run funnel (`join`, path `invited`): viewed once on arrival; completed only when the
  // accept SUCCEEDED; failed with a closed reason on a refused look-up or accept; back on a close
  // without joining. Never the code itself.
  // Latched at open: the join itself refills the circle list, which flips the host's "no circle yet".
  const [firstRun] = useState(firstRunProp);
  const joinedRef = useRef(false);
  const pathBeforeRef = useRef(getFirstRunPath());
  useEffect(() => {
    if (!firstRun) return;
    pathBeforeRef.current = getFirstRunPath();
    setFirstRunPath('invited');
    firstRunFunnel.viewed('join');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival
  }, []);
  const failJoin = (err: unknown): void => {
    if (firstRun && getApiError(err)?.code !== 'ALREADY_MEMBER') {
      firstRunFunnel.failed('join', firstRunFailReason(err));
    }
  };
  const close = (): void => {
    if (firstRun && !joinedRef.current) {
      firstRunFunnel.back('join');
      // Closed without joining: "Start a care circle" next is the owner path again, not `invited`.
      setFirstRunPath(pathBeforeRef.current);
    }
    onClose();
  };

  // Clipboard read is feature-detected: no readText → no button at all.
  const clipboardAvailable =
    typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function';

  const handlePasteFromClipboard = async (): Promise<void> => {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Permission denied / unavailable — ignore silently (no error toast).
      return;
    }
    const extracted = extractJoinCode(text);
    if (extracted) {
      setCode(extracted);
      setError(null);
      setPasteMiss(false);
    } else {
      setPasteMiss(true);
    }
  };

  // A typed code that is simply wrong stays inline under the field (code and focus kept). Everything else the
  // server or the network says about the invite is a state of its own. Member of that circle: go in, no error.
  const showRefusal = (err: unknown, inline: () => void): void => {
    const refused = classifyInviteRefusal(err, { signedIn: true });
    if (refused.reason === 'already_member' && refused.memberCircle?.id) {
      showToast(t('invite:refused.alreadyMember'), 'success');
      onClose();
      onJoined(refused.memberCircle.id);
      return;
    }
    const code = getApiError(err)?.code;
    if (refused.reason === 'invalid' || (refused.reason === 'unspecified' && code !== 'INVITE_ALREADY_USED')) {
      inline();
      return;
    }
    setRefusal(refused);
  };

  const handleLookup = (event: FormEvent): void => {
    event.preventDefault();
    if (!isCompleteJoinCode(code)) return;
    if (lookup.isPending || !lookupGuard.claim()) return;
    setError(null);
    lookup.mutate(code, {
      onSuccess: (found) => setInvite(found),
      onError: (err) => {
        failJoin(err);
        lastStepRef.current = 'lookup';
        showRefusal(err, () => setError(joinErrorMessage(t, getApiError(err)?.code, t('joinModal.invalidCode'))));
      },
      onSettled: () => lookupGuard.release(),
    });
  };

  const handleAccept = (): void => {
    if (!invite) return;
    if (accept.isPending || !acceptGuard.claim()) return;
    setError(null);
    accept.mutate(code, {
      onSuccess: (result) => {
        // The accept response names the circle actually joined; the looked-up
        // invite is the fallback for a `circle: null` answer (the join still
        // happened, and the look-up already told us which circle it was).
        const joined = result.circle ?? invite.circle;
        // WB4: the code-entry join path fired no invite_accepted event —
        // the join-by-link path already does (InviteLandingPage). PHI-safe:
        // only the circle_id + a source enum, never the code itself.
        Analytics.inviteAccepted(invite.circle.id, 'code_entry');
        if (firstRun) {
          joinedRef.current = true;
          firstRunFunnel.completed('join');
        }
        // R4-5: joined their first circle here → onboarding complete. No-op
        // when this browser already saw the user with circles. Carries no code.
        trackOnboardingCompleted('joined');
        // Onboarding 1.3.1: park the invitee welcome; the caller's onJoined
        // navigation lands on it (welcome is the confirmation, so no toast).
        const welcomeParked = recordPendingInviteeWelcome(userId, joined.id, {
          inviterName: invite.invited_by.first_name,
          recipientName: invite.circle.recipient_name,
          viewOnly: result.view_only,
          memberType: invite.member_type,
        });
        if (!welcomeParked) showToast(joinedCircleMessage(t, joined), 'success');
        onClose();
        onJoined(joined.id);
      },
      onError: (err) => {
        failJoin(err);
        lastStepRef.current = 'accept';
        showRefusal(err, () => setError(joinErrorMessage(t, getApiError(err)?.code, t('joinModal.joinFailed'))));
      },
      // Success closes the modal (unmount), so this only ever runs on failure —
      // which is exactly when the guard has to come back.
      onSettled: () => acceptGuard.release(),
    });
  };

  // The caller typed their OWN invite code (or one for a circle they are already
  // in): nothing to join, so "Go to circle" opens it instead. Parity with mobile.
  const ownInvite = isOwnOrMemberInvite(invite) ? invite : null;
  const handleGoToCircle = (): void => {
    if (!ownInvite) return;
    onClose();
    onJoined(ownInvite.circle.id);
  };

  const handleReset = (): void => {
    setInvite(null);
    setError(null);
  };

  return (
    <Modal
      title={t('joinModal.title')}
      onClose={close}
      closeLabel={t('joinModal.close')}
      initialFocusRef={codeFieldRef}
      size="sm"
      footer={
        refusal ? undefined : !invite ? (
          <div className="flex flex-col gap-2">
            <Button type="button" variant="secondary" size="lg" className="w-full" onClick={close}>
              {t('joinModal.cancel')}
            </Button>
            <Button
              type="submit"
              offlineKind="save"
              form="join-circle-code-form"
              size="lg"
              className="w-full"
              loading={lookup.isPending}
              disabled={!isCompleteJoinCode(code)}
            >
              {lookup.isPending ? t('joinModal.lookingUp') : t('joinModal.lookUpCode')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="w-full"
              onClick={handleReset}
              disabled={accept.isPending}
            >
              {t('joinModal.enterDifferentCode')}
            </Button>
            {ownInvite ? (
              <Button size="lg" className="w-full" onClick={handleGoToCircle}>
                {t('invite:goToCircle')}
              </Button>
            ) : (
              <Button size="lg" className="w-full" offlineKind="save" loading={accept.isPending} onClick={handleAccept}>
                {accept.isPending ? t('joinModal.joining') : t('joinModal.joinCircle')}
              </Button>
            )}
          </div>
        )
      }
    >
      {refusal ? (
        <InviteRefusedView
          titleAs="h2"
          reason={refusal.reason}
          surface="join_dialog"
          signedIn
          email={user?.email}
          onRetry={() => {
            const step = lastStepRef.current;
            setRefusal(null);
            if (step === 'accept') handleAccept();
            else handleLookup({ preventDefault: () => undefined } as FormEvent);
          }}
          onEnterDifferent={() => {
            setRefusal(null);
            setInvite(null);
            setError(null);
          }}
        />
      ) : !invite ? (
        <>
          <p className="m-0 text-sm text-ink-3">{t('joinModal.subtitle')}</p>

          {error ? (
            <p
              role="alert"
              className="m-0 rounded-xl bg-terracotta/10 px-4 py-3 text-sm text-terracotta-deep"
            >
              {error}
            </p>
          ) : null}

          <form
            id="join-circle-code-form"
            onSubmit={handleLookup}
            className="flex flex-col gap-4"
          >
            {/* ONE field (mobile parity): a code is 6 OR 8 characters (`isCompleteJoinCode`). */}
            <JoinCodeField
              ref={codeFieldRef}
              id="join-invite-code"
              label={t('joinModal.codeLabel')}
              value={code}
              onChange={(next) => {
                setCode(next);
                setError(null);
                setPasteMiss(false);
              }}
            />
            {clipboardAvailable && (
              <div className="flex flex-col items-start gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void handlePasteFromClipboard()}
                >
                  {t('joinModal.pasteCode')}
                </Button>
                {/* Polite inline miss hint — never a toast, never an error state. */}
                <p role="status" aria-live="polite" className="m-0 text-sm text-ink-3">
                  {pasteMiss ? t('joinModal.pasteNoCode') : ''}
                </p>
              </div>
            )}
          </form>
        </>
      ) : (
        <div className="flex flex-col gap-4">
          {ownInvite ? (
            <div role="status" className="flex flex-col gap-1" data-testid="own-invite-code-notice">
              <Text variant="h3" as="p">
                {ownInvite.viewer_relationship === 'inviter'
                  ? t('invite:ownLink.title')
                  : t('invite:memberLink.title')}
              </Text>
              <p className="m-0 text-sm text-ink-2">
                {ownInvite.viewer_relationship === 'inviter'
                  ? t('invite:ownLink.message')
                  : t('invite:memberLink.message')}
              </p>
            </div>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="m-0 rounded-xl bg-terracotta/10 px-4 py-3 text-sm text-terracotta-deep"
            >
              {error}
            </p>
          ) : null}
          <Card variant="filled" className="flex flex-col gap-3 p-4">
            {invite.member_type === 'care_recipient' ? (
              // The circle is ABOUT this person (its name is their own), so the
              // caregiver rows ("Circle", "Caring for <you>", "Invited by") are
              // replaced by one role-aware heading + sentence.
              <div>
                <Text variant="h2" as="p">
                  {t('joinModal.yourCareCircle')}
                </Text>
                <p className="m-0 mt-1 text-ink-2">
                  {t('joinModal.setUpForYou', { inviter: inviterName(invite) })}
                </p>
              </div>
            ) : null}
            {invite.member_type !== 'care_recipient' && circleNameIsDistinct(invite) ? (
              <div>
                <Text variant="label" as="p">{t('joinModal.circle')}</Text>
                <Text variant="h2" as="p">
                  {invite.circle.name}
                </Text>
              </div>
            ) : null}
            {invite.member_type !== 'care_recipient' ? (
              <>
                <div
                  className={
                    circleNameIsDistinct(invite) ? 'border-t border-line-2 pt-3' : undefined
                  }
                >
                  <Text variant="label" as="p">{t('joinModal.caringFor')}</Text>
                  <p className="m-0 font-medium text-ink">{invite.circle.recipient_name}</p>
                </div>
                <div className="border-t border-line-2 pt-3">
                  <Text variant="label" as="p">{t('joinModal.invitedBy')}</Text>
                  <p className="m-0 font-medium text-ink">{inviterName(invite)}</p>
                </div>
              </>
            ) : null}
            <div className="flex items-center justify-between gap-3 border-t border-line-2 pt-3">
              <Text variant="label" as="p">{t('joinModal.yourRole')}</Text>
              <Badge variant={invite.member_type === 'care_recipient' ? 'coral' : 'default'}>
                {invite.member_type === 'care_recipient'
                  ? t('joinModal.roleCareRecipient')
                  : t('joinModal.roleCaregiver')}
              </Badge>
            </div>
          </Card>
        </div>
      )}
    </Modal>
  );
}
