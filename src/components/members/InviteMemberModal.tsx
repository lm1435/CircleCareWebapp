import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useDailyUpdateEnabled } from '@/hooks/useDailyUpdate';
import { HowDoesThisWork } from '@/components/help/HowDoesThisWork';
import { z } from 'zod';
import type { InviteMemberType } from '@/api/invites';
import { useCreateInvite } from '@/hooks/useInvites';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { Analytics } from '@/lib/analytics';
import { isWebBillingConfigured } from '@/lib/webBillingConfig';
import { getPendingInviteSeat, isSubscriptionRequiredError } from '@/lib/apiErrors';
import { withInviteLocale } from '@/utils/inviteShareUrl';
import { getInviteSeatPrecheck } from '@/lib/inviteSeatPrecheck';
import type { CircleDetail } from '@/api/circleMembers';
import {
  Button,
  Card,
  Icon,
  IconTile,
  Modal,
  TextField,
  validateWithZod,
  fieldShell,
  focusFirstError,
  type FieldErrors,
} from '@/components/ui';
import { CHIP_SELECTED, CHIP_UNSELECTED } from '@/components/ui/inputStyles';
import { buildInviteSharePayload } from '@/utils/inviteSharePayload';

// "Invite a member" form for the owner AND managers. Two ways out (1.4.3):
// "Send invitation" (an email address; the backend emails them a link) or
// "Share invite link" (no address; the inviter shares the link themselves). Seats are always the OWNER's plan, so only the owner
// is ever offered Upgrade on the cap card; a manager is told to ask the owner.
//
// MIRRORS mobile/src/screens/circle/InviteMemberScreen.tsx. The free-tier
// caregiver cap returns 402 SUBSCRIPTION_REQUIRED — the hook already classifies
// it and toasts; we additionally surface a persistent in-modal note so the user
// understands why the invite did not send. The note reads the SAME
// `error.details.reason` the hook does, so a recoverable `pending_invite_seat`
// never leaves a paywall upsell sitting next to an "cancel that invite" toast.
//
// Layout (owner-approved invite redesign 2026-11-08, same content as mobile):
// "Who are you inviting?" as a two-tile switch (neutral selection, never moss),
// ONE description line for the selected role, the email, Send. The daily-update
// line, the email receipt, the manager hint and the help link live on the
// "Invitation sent" step. Build ONLY on Stage 0 primitives + design tokens.

const emailSchema = z.string().trim().email();

/**
 * The persistent in-modal note shown after a 402. `cap` is the real paywall
 * (every caregiver seat is held by a member); `pendingSeat` is the recoverable
 * case where a still-pending invite to `email` is holding the last seat — the
 * note must NOT read as an upsell there, or it would contradict the toast.
 */
type CapNotice =
  | { kind: 'cap' }
  // `link`: the seat is held by a shared-link invite (no address, 1.4.3).
  | { kind: 'pendingSeat'; email: string | null; link: boolean };

/** How the invite went out: an address typed (email) or a shared link (1.4.3). */
type InviteMethod = 'email' | 'link';

export interface InviteMemberModalProps {
  circleId: string;
  /** Hide the care_recipient option — the owner is already the recipient. */
  isSelfCare: boolean;
  onClose: () => void;
  /**
   * Called after a successful invite (parent typically refetches members), with the role the
   * invite was sent as (enum only; the setup invite step records it).
   */
  onInvited?: (memberType: InviteMemberType) => void;
  /** Names for the share message. Optional — the message degrades gracefully. */
  circleName?: string;
  recipientName?: string;
  /**
   * The viewer owns this circle. Decides the cap card: the owner gets Upgrade,
   * anyone else (a manager) gets "ask the circle owner" and NO upgrade action —
   * seats are the owner's plan, so a manager who paid would unlock nothing.
   */
  viewerIsOwner: boolean;
  /** The owner's first name for the manager's cap copy; nameless copy without it. */
  ownerName?: string;
  /**
   * Show "after they join, you can make them a manager" under the email field
   * (Family caregiver only). The parent decides it with
   * `viewerCanSuggestManager` -- premium owner with `assign_manager`.
   */
  canSuggestManager?: boolean;
  /**
   * The care team is still empty (nobody but the viewer, no invite out): the "Invitation sent" step
   * then offers "How does this work?" (owner 2026-11-08, mobile parity). Read at SEND time, because
   * the invite just sent makes the team non-empty as soon as the parent refetches.
   */
  showHelpLink?: boolean;
  /**
   * The circle detail the parent already holds (GET /circles/:id). Feeds the
   * free-tier seat PRE-CHECK: active caregivers + live pending caregiver
   * invites, the backend's exact rule (lib/inviteSeatPrecheck). Absent = no
   * pre-check; the post-402 note below remains the fallback either way.
   */
  circle?: Pick<CircleDetail, 'members' | 'pending_invites' | 'is_premium_circle'>;
}

export function InviteMemberModal({
  circleId,
  isSelfCare,
  onClose,
  onInvited,
  circleName,
  recipientName,
  viewerIsOwner,
  ownerName,
  canSuggestManager = false,
  showHelpLink = false,
  circle,
}: InviteMemberModalProps): ReactElement {
  const { t, i18n } = useTranslation('members');
  const dailyUpdateOn = useDailyUpdateEnabled(circleId);
  const navigate = useNavigate();
  const createInvite = useCreateInvite(circleId);
  // POST /circles/:id/invites sits on `inviteRateLimit` (10/hour per IP) and
  // sends a real email. `disabled={createInvite.isPending}` on the footer
  // button is the VISUAL guard only — it lands a render late, and implicit
  // form submission (Enter in the email field) never consults it anyway (see
  // `useGuardedSubmit`). A double fire spends two of the ten hourly invites
  // and answers the second with a pending-seat error for the invite the first
  // one just created.
  const submitGuard = useSubmitGuard();

  const [email, setEmail] = useState('');
  const [memberType, setMemberType] = useState<InviteMemberType>('caregiver');
  const [errors, setErrors] = useState<FieldErrors>({});
  // A 402 is shown as a toast by the hook, but we also keep a persistent
  // in-modal note so the user understands the invite did not send.
  const [capNotice, setCapNotice] = useState<CapNotice | null>(null);

  // Opening the invite modal is the start of the invite funnel.
  useEffect(() => {
    Analytics.inviteStarted(circleId);
  }, [circleId]);

  // The cap card appearing is the limit moment. Keyed on the notice OBJECT:
  // `handleSubmit` clears it before every attempt and `onError` sets a fresh
  // one, so each 402 fires exactly once, and a re-render that leaves the same
  // notice in place (typing, role change) fires nothing.
  useEffect(() => {
    if (capNotice) Analytics.inviteCapReached();
  }, [capNotice]);

  // PRE-CHECK (mobile parity: InviteMemberScreen `isCaregiverAtLimit`). The
  // seats are the OWNER's plan: `is_premium_circle` is the owner's tier as the
  // server computes it, for the owner and a manager alike. Only a Family
  // caregiver invite takes a seat; a care-recipient invite is never capped.
  const seatPrecheck = getInviteSeatPrecheck(circle);
  const precheckBlocked =
    circle?.is_premium_circle === false && memberType === 'caregiver' && seatPrecheck.atLimit;
  const precheckReason = seatPrecheck.reason ?? 'members_full';
  const pendingSeatEmail =
    seatPrecheck.reason === 'pending_invite_seat' ? seatPrecheck.blockingEmail : null;
  // 1.4.3: the seat is held by a SHARED LINK (no address to name).
  const pendingSeatLink =
    seatPrecheck.reason === 'pending_invite_seat' && seatPrecheck.blockingIsLink;

  // The name the subtitle, the recipient description and the daily-update line speak of.
  const careForName = recipientName?.trim() || circleName?.trim() || '';

  // The role the invite was actually sent as, named for the confirmation line.
  // Reuses the same `roles.*` strings the picker renders, so the two can never
  // describe the same invite differently.
  const roleLabel =
    memberType === 'care_recipient' ? t('roles.careRecipient') : t('roles.caregiver');

  const [sentInvite, setSentInvite] = useState<{
    /** null for a shared-link invite (1.4.3). */
    email: string | null;
    url: string | null;
    showHelp: boolean;
    method: InviteMethod;
  } | null>(null);
  // Which action is in flight, so only THAT button shows its loading label.
  const [pendingMethod, setPendingMethod] = useState<InviteMethod | null>(null);
  // The form (and its focused Send button) unmounts when the invite is sent.
  // Focus the "Invitation sent" heading so a screen reader announces the
  // outcome and the keyboard does not fall to <body> (WCAG 4.1.3 / 2.4.3).
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (sentInvite) sentHeadingRef.current?.focus();
  }, [sentInvite]);
  const [copied, setCopied] = useState(false);

  // Once per mount, on the false→true transition of the card actually being on
  // screen. Not while "Invitation sent" is up: the parent's refetch after a
  // send fills the seat, but the card only appears after "Send another".
  const precheckFiredRef = useRef(false);
  useEffect(() => {
    if (precheckBlocked && !sentInvite && !precheckFiredRef.current) {
      precheckFiredRef.current = true;
      Analytics.inviteCapReached({
        caregiverCount: seatPrecheck.activeCaregivers,
        reason: precheckReason,
      });
    }
  }, [precheckBlocked, sentInvite, seatPrecheck.activeCaregivers, precheckReason]);

  /**
   * THE ONE URL. Everything that surfaces the link — the selectable text on
   * screen, the clipboard, the share sheet — reads this and only this.
   *
   * Link-preview crawlers do not run JS, so the card an invite previews as is
   * whatever og:* tags are baked into the served HTML — English, for everyone.
   * A Spanish-speaking sender therefore texts an English card into a Spanish
   * conversation. `withInviteLocale` stamps `?lang=es` when THIS user's app
   * language is Spanish, and .htaccess answers that with the prerendered
   * Spanish document (index.es.html). English links are returned untouched, so
   * every invite link already in the wild stays byte-identical.
   *
   * Derived once rather than at each call site on purpose: display and copy
   * diverging — the user reads one link and pastes another — is the exact bug
   * this shape prevents.
   */
  const shareUrl = useMemo(
    () => (sentInvite?.url ? withInviteLocale(sentInvite.url, i18n.language) : null),
    [sentInvite?.url, i18n.language]
  );

  /**
   * The Web Share API opens the real OS share sheet — but only where it exists,
   * which in practice is iOS Safari and Android Chrome. That is exactly where
   * this matters (forwarding to Messages or WhatsApp), and exactly where the
   * desktop has no equivalent. So unlike mobile, COPY is the primary action here
   * and share is the enhancement.
   */
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  /**
   * THE CIRCLE NAME IS NOT A GROUP NAME. Circles are commonly named after the
   * person being cared for ("Dad"), so the old template rendered "Join Dad on
   * CircleCare to help coordinate care for Dad." — it reads as though Dad is
   * the thing you join, and says his name twice. The sender is the one doing
   * the inviting, so the message speaks as them.
   *
   * Three variants, because "help coordinate care for X" is wrong in two cases:
   * a self-care circle (X is the sender), and an invite addressed to the care
   * recipient themselves (X is the reader). Kept in lockstep with
   * InviteMemberScreen on mobile — same three keys, same selection order.
   */
  const shareMessage = (inviteUrl: string): string =>
    memberType === 'care_recipient'
      ? t('invite.shareMessageRecipient', { inviteUrl })
      : isSelfCare
        ? t('invite.shareMessageSelfCare', { inviteUrl })
        : t('invite.shareMessage', {
            recipientName: recipientName ?? circleName ?? t('invite.shareTitle'),
            inviteUrl,
          });

  const handleShare = async (urlOverride?: string): Promise<void> => {
    const url = urlOverride ?? shareUrl;
    if (!url) return;
    try {
      // No `title`: Safari and Android both PREPEND it to the shared text, so
      // the old `{ title, text }` landed in Messages as two lines. The link is
      // its OWN item (`url`) and the sentence (`text`) no longer carries it,
      // exactly as mobile's `buildInviteShareContent`: Messages builds the
      // link preview card only from `url` (owner 2026-12-01).
      await navigator.share(buildInviteSharePayload(shareMessage(url), url));
      // navigator.share resolves on completion and REJECTS on cancel, so this
      // counts an actual share rather than an intent — unlike the mobile SDK,
      // which resolves either way.
      Analytics.inviteLinkShared(circleId, memberType);
    } catch {
      // User dismissed the sheet, or the browser refused to present it.
      // Nothing to recover from and nothing worth interrupting them over.
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      Analytics.inviteLinkCopied(circleId, memberType);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be denied outright (permissions policy, insecure
      // context). The link is on screen either way, so the user can select it.
    }
  };

  // "This is a new invite" note: only after an invite was made in THIS visit (never on a first open).
  const [madeInviteThisVisit, setMadeInviteThisVisit] = useState(false);
  const handleSendAnother = (): void => {
    if (sentInvite) Analytics.inviteAnotherTapped('invite_dialog', sentInvite.method);
    setMadeInviteThisVisit(true);
    setSentInvite(null);
    setPendingMethod(null);
    setCopied(false);
    setEmail('');
    setErrors({});
  };

  // Mirror the hook's classification EXACTLY: a pending-invite seat is not a
  // cap, so it must not leave a generic upsell on screen.
  const handleCreateError = (error: unknown): void => {
    const pendingSeat = getPendingInviteSeat(error);
    if (pendingSeat !== null) {
      setCapNotice({ kind: 'pendingSeat', email: pendingSeat.email, link: pendingSeat.link });
    } else if (isSubscriptionRequiredError(error)) {
      setCapNotice({ kind: 'cap' });
    }
  };

  const handleSubmit = (formEvent: FormEvent): void => {
    formEvent.preventDefault();
    setCapNotice(null);
    const trimmed = email.trim();
    const result = validateWithZod(emailSchema, trimmed);
    if (!result.success) {
      const fieldErrors: FieldErrors = { 'invite-email': t('invite.errors.emailInvalid') };
      setErrors(fieldErrors);
      focusFirstError(fieldErrors, ['invite-email']);
      return;
    }
    setErrors({});
    if (createInvite.isPending || !submitGuard.claim()) return;

    setPendingMethod('email');
    createInvite.mutate(
      { email: result.data, member_type: memberType },
      {
        onSuccess: (created) => {
          // The modal no longer closes here. Closing on success is what made
          // email the ONLY way an invite could reach anyone: the inviter never
          // saw the link, so they could not text it. Measured acceptance was
          // 13% (71 sent / 9 accepted).
          //
          // A backend older than the release that added `invite_url` sends
          // nothing, so fall back to building it from the code. Same origin as
          // this app by construction — the link points at our own landing page
          // — which also keeps staging correct without a second env var.
          const code = created?.invite?.invite_code;
          const url =
            created?.invite?.invite_url ??
            (code ? `${window.location.origin}/invite/${encodeURIComponent(code)}` : null);
          setSentInvite({ email: result.data, url, showHelp: showHelpLink, method: 'email' });
          onInvited?.(memberType);
        },
        onError: handleCreateError,
        // This modal stays mounted on both outcomes (success swaps it to the
        // "invite sent" panel), so the guard is always released here.
        onSettled: () => {
          setPendingMethod(null);
          submitGuard.release();
        },
      }
    );
  };

  /**
   * "Share invite link" (1.4.3): an invite with NO address. The body is
   * `{ member_type }` only (no `email` key at all), the backend sends nothing,
   * and the same "sent" step shows the link with Copy. Where the browser has a
   * share sheet it opens straight away (the press that started this is the
   * user gesture); a dismissed or refused sheet is harmless, the link and Copy
   * stay on screen. Same seat rules and errors as an email invite. Mobile
   * twin: InviteMemberScreen `handleCreateShareLink`.
   */
  const handleShareLinkInvite = (): void => {
    setCapNotice(null);
    setErrors({});
    if (createInvite.isPending || !submitGuard.claim()) return;
    setPendingMethod('link');
    createInvite.mutate(
      { member_type: memberType },
      {
        onSuccess: (created) => {
          const code = created?.invite?.invite_code;
          const url =
            created?.invite?.invite_url ??
            (code ? `${window.location.origin}/invite/${encodeURIComponent(code)}` : null);
          setSentInvite({ email: null, url, showHelp: showHelpLink, method: 'link' });
          onInvited?.(memberType);
          if (url && canShare) void handleShare(withInviteLocale(url, i18n.language));
        },
        onError: handleCreateError,
        onSettled: () => {
          setPendingMethod(null);
          submitGuard.release();
        },
      }
    );
  };

  return (
    <Modal
      title={t('invite.title')}
      onClose={onClose}
      closeLabel={t('common:close')}
      footer={
        sentInvite ? (
          // No Done — the Modal's × already closes it and there is no
          // unsaved state left to protect once the invite has sent. Send
          // another is the only footer action, ghost (not filled).
          <div className="flex justify-end gap-3">
            <Button variant="ghost" onClick={handleSendAnother}>
              {t('invite.sendAnother')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="ghost" onClick={onClose} disabled={createInvite.isPending}>
              {t('common:cancel')}
            </Button>
            {/* Two ways to invite (1.4.3), side by side: share a link (no email
                needed) or send by email. Both hidden while the seat cap blocks
                this role, exactly like Send. */}
            {precheckBlocked ? null : (
              <Button
                variant="outline"
                offlineKind="save"
                data-testid="invite-share-link-create"
                onClick={handleShareLinkInvite}
                loading={pendingMethod === 'link'}
                disabled={createInvite.isPending}
                leftIcon={<Icon name="share-outline" size="row" />}
              >
                {pendingMethod === 'link' ? t('invite.creatingLink') : t('invite.shareLink')}
              </Button>
            )}
            {precheckBlocked ? null : (
              <Button
                type="submit"
                offlineKind="save"
                form="invite-member-form"
                loading={pendingMethod === 'email'}
                disabled={createInvite.isPending || email.trim().length === 0}
              >
                {pendingMethod === 'email' ? t('invite.sending') : t('invite.send')}
              </Button>
            )}
          </div>
        )
      }
    >
      {sentInvite ? (
        <div className="flex flex-col gap-5">
          {/* The confirmation reads as a moment, not a status line: a moss
              check tile beside the headline, the same treatment the rest of
              the app gives a completed step. */}
          <div className="flex items-start gap-3">
            <IconTile tone="moss" size={44} name="checkmark-circle" />
            <div className="min-w-0">
              <h3
                ref={sentHeadingRef}
                tabIndex={-1}
                className="m-0 text-base font-semibold text-ink focus:outline-none"
              >
                {sentInvite.method === 'link' ? t('invite.linkSentTitle') : t('invite.sentTitle')}
              </h3>
              <p className="m-0 mt-1 text-sm text-ink-2">
                {sentInvite.method === 'link' || !sentInvite.email
                  ? t('invite.linkSentMessage')
                  : t('invite.emailSentMessage', { email: sentInvite.email })}
              </p>
            </div>
          </div>

          {shareUrl ? (
            <>
              {/* The link is rendered as selectable text as well as being
                  copyable: clipboard access can be denied outright (permissions
                  policy, insecure context) and the user still needs a way to
                  get the link out. It sits in a field shell, with Copy as the
                  one filled action — the thing to do next — and Share as the
                  quiet alternative where the browser offers it.

                  This renders `shareUrl`, NOT `sentInvite.url`: what is on
                  screen must be exactly what Copy and Share hand over,
                  `?lang=es` included. A user who selects the displayed text by
                  hand — the fallback for a denied clipboard — would otherwise
                  send a link that previews in the wrong language. */}
              <div className="flex flex-col gap-3">
                <p className={`${fieldShell()} m-0 break-all px-4 py-3 font-mono text-sm text-ink`}>
                  {shareUrl}
                </p>
                <div className="flex flex-wrap gap-3">
                  <Button
                    onClick={handleCopy}
                    leftIcon={copied ? <Icon name="checkmark" size="row" /> : undefined}
                  >
                    {copied ? t('invite.linkCopied') : t('invite.copyLink')}
                  </Button>
                  {/* WCAG 4.1.3 (a11y audit 2026-09-29): the button's own
                      label flipping to "Link copied" is not reliably spoken
                      while it has focus; this live region is. */}
                  <span role="status" className="sr-only">
                    {copied ? t('invite.linkCopied') : ''}
                  </span>
                  {canShare ? (
                    <Button
                      variant="ghost"
                      onClick={() => void handleShare()}
                      leftIcon={<Icon name="share-outline" size="row" />}
                    >
                      {t('invite.shareLink')}
                    </Button>
                  ) : null}
                </div>
              </div>
              {/* The email is the RECEIPT, not the headline. Under the buttons
                  so the link stays the primary action, but it still names the
                  address and role — the sender's only confirmation they typed
                  the right thing. */}
              {/* A shared-link invite emailed nobody: no receipt line (1.4.3). */}
              {sentInvite.email ? (
                <p className="m-0 text-sm text-ink-2" data-testid="invite-email-receipt">
                  {t('invite.emailNote', { email: sentInvite.email, role: roleLabel })}
                </p>
              ) : null}
            </>
          ) : null}
          {/* Daily update line (docs/plans/daily-update.md §2.3, D10): what the
              people you invite get. Self-care circles speak to the owner. Only
              while the server reports the feature on for this viewer, so the
              line never promises what rollout has switched off. */}
          {dailyUpdateOn ? (
            <p className="m-0 text-sm text-ink-2" data-testid="invite-daily-update-line">
              {isSelfCare
                ? t('invite.dailyUpdateLineSelfCare')
                : t('invite.dailyUpdateLine', { name: careForName })}
            </p>
          ) : null}
          {/* Manager role hint (docs/plans/manager-role.md): a care recipient
              can never be a manager, so only after a Family caregiver invite. */}
          {canSuggestManager && memberType === 'caregiver' ? (
            <p className="m-0 text-sm text-ink-2" data-testid="invite-manager-hint">
              {t('invite.managerHint')}
            </p>
          ) : null}
          {sentInvite.showHelp ? <HowDoesThisWork slug="invite-family" className="self-start" /> : null}
        </div>
      ) : (
      <form id="invite-member-form" onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
        <p className="m-0 text-sm text-ink-2">
          {isSelfCare ? t('invite.subtitleSelfCare') : t('invite.subtitle', { name: careForName })}
        </p>

        {/* Self-care circles only ever invite caregivers: no choice to make,
            and the subtitle already says who they are. */}
        {!isSelfCare ? (
          <div className="flex flex-col gap-2">
            <p id="invite-role-heading" className="m-0 text-base font-semibold text-ink">
              {t('invite.whoInviting')}
            </p>
            {/* Two toggle buttons (aria-pressed), NEUTRAL selection: ink fill
                on light, cream on dark. Moss stays the one filled action, Send. */}
            <div role="group" aria-labelledby="invite-role-heading" className="grid grid-cols-2 gap-2">
              {(
                [
                  { value: 'caregiver', label: t('roles.caregiver'), testId: 'invite-role-caregiver' },
                  { value: 'care_recipient', label: t('roles.careRecipient'), testId: 'invite-role-recipient' },
                ] as const
              ).map((option) => {
                const pressed = memberType === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={pressed}
                    data-testid={option.testId}
                    onClick={() => setMemberType(option.value)}
                    className={`min-h-[48px] min-w-0 rounded-xl border px-3 py-2 text-base font-semibold transition-colors duration-fast ${
                      pressed ? CHIP_SELECTED : CHIP_UNSELECTED
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {/* ONE line, for the selected role only. */}
            <p className="m-0 text-sm text-ink-2" data-testid="invite-role-description">
              {memberType === 'care_recipient'
                ? t('invite.roleHints.careRecipient', { name: careForName })
                : t('invite.roleHints.caregiver')}
            </p>
          </div>
        ) : null}

        {precheckBlocked ? (
          // The seat cap, BEFORE the form is filled (mobile InviteMemberScreen
          // cap card: same title, message and Upgrade, same order). The owner
          // gets Upgrade; a manager is told who can upgrade and is NEVER sold
          // a paywall (memory project_owner_aware_premium_gates).
          <Card
            variant="filled"
            className="flex flex-col items-start gap-3 text-sm"
            data-testid={viewerIsOwner ? 'invite-cap-card' : 'invite-owner-limit-card'}
          >
            <div className="flex items-start gap-2">
              <Icon name="lock-closed-outline" size="inline" className="mt-0.5 shrink-0 text-moss" />
              <div className="min-w-0">
                <h3 className="m-0 text-base font-semibold text-ink">
                  {viewerIsOwner
                    ? pendingSeatEmail || pendingSeatLink
                      ? t('invite.pendingSeatCardTitle')
                      : t('invite.capCardTitle')
                    : t('invite.capCardTitleAskOwner')}
                </h3>
                <p className="m-0 mt-1 text-ink-2">
                  {viewerIsOwner
                    ? pendingSeatEmail
                      ? t('invite.pendingSeatCardMessage', { email: pendingSeatEmail })
                      : pendingSeatLink
                        ? t('invite.pendingSeatCardMessageLink')
                        : t('invite.capCardMessage', { limit: 2 })
                    : pendingSeatEmail
                      ? t('invite.pendingSeatCardMessageAskOwner', { email: pendingSeatEmail })
                      : pendingSeatLink
                        ? t('invite.pendingSeatCardMessageAskOwnerLink')
                        : ownerName
                        ? t('invite.capReachedAskOwnerNamed', { ownerName })
                        : t('invite.capReachedAskOwner')}
                </p>
              </div>
            </div>
            {viewerIsOwner && isWebBillingConfigured() ? (
              <Button
                size="sm"
                data-testid="invite-cap-upgrade-button"
                onClick={() => {
                  Analytics.inviteCapUpgradeTapped(precheckReason);
                  navigate('/upgrade', { state: { paywallContext: 'invite_cap' } });
                }}
              >
                {t('invite.capCardUpgrade')}
              </Button>
            ) : null}
          </Card>
        ) : (
        <TextField
          id="invite-email"
          required
          type="email"
          autoComplete="email"
          label={t('invite.emailLabel')}
          placeholder={t('invite.emailPlaceholder')}
          value={email}
          onChange={(changeEvent) => {
            setEmail(changeEvent.target.value);
            if (errors['invite-email']) setErrors((prev) => ({ ...prev, 'invite-email': '' }));
          }}
          error={errors['invite-email'] || undefined}
        />
        )}

        {/* 1.4.6: said BEFORE anything is sent. Plain text in a card, not a button or a dismissible tip. */}
        {precheckBlocked ? null : (
          <Card
            variant="filled"
            className="flex items-start gap-2 px-4 py-3 text-sm text-ink-2"
            data-testid={madeInviteThisVisit ? 'invite-new-invite-note' : 'invite-one-per-person'}
          >
            <Icon name="person-outline" size="inline" className="mt-0.5 shrink-0 text-ink-2" />
            <p className="m-0">
              {madeInviteThisVisit ? (
                <>
                  <strong className="font-semibold text-ink">{t('invite.newInviteBold')}</strong>{' '}
                  {t('invite.newInviteRest')}
                </>
              ) : (
                <>
                  <strong className="font-semibold text-ink">{t('invite.onePerPersonBold')}</strong>{' '}
                  {t('invite.onePerPersonRest')}
                </>
              )}
            </p>
          </Card>
        )}

        {capNotice ? (
          <Card variant="filled" role="alert" className="flex flex-col items-start gap-3 text-sm">
            <div className="flex items-start gap-2">
              <Icon
                name="alert-circle-outline"
                size="inline"
                className="mt-0.5 shrink-0 text-terracotta"
              />
              <p className="m-0 text-ink-2">
                {viewerIsOwner
                  ? capNotice.kind === 'cap'
                    ? t('invite.capReached')
                    : capNotice.email
                      ? t('invite.pendingSeat', { email: capNotice.email })
                      : capNotice.link
                        ? t('invite.pendingSeatLink')
                        : t('invite.pendingSeatUnknown')
                  : capNotice.kind === 'cap'
                    ? ownerName
                      ? t('invite.capReachedAskOwnerNamed', { ownerName })
                      : t('invite.capReachedAskOwner')
                    : capNotice.email
                      ? t('invite.pendingSeatAskOwner', { email: capNotice.email })
                      : capNotice.link
                        ? t('invite.pendingSeatAskOwnerLink')
                        : t('invite.pendingSeatAskOwnerUnknown')}
              </p>
            </div>
            {/* The seat cap is the INVITE_CAP context — see lib/paywallContext.ts.
                Without the state, this entry point's conversions pool into
                'general' and the seat-cap paywall becomes unmeasurable.
                OWNER ONLY: a manager is never sold a paywall (memory
                project_owner_aware_premium_gates). */}
            {viewerIsOwner && isWebBillingConfigured() ? (
              <Button
                size="sm"
                onClick={() => navigate('/upgrade', { state: { paywallContext: 'invite_cap' } })}
              >
                {t('common:upgradeGate.action')}
              </Button>
            ) : null}
          </Card>
        ) : null}
      </form>
      )}
    </Modal>
  );
}
