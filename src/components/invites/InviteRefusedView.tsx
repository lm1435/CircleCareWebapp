import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '@/components/ui';
import type { IconName } from '@/components/ui/iconNames';
import type { EmptyStateTone } from '@/components/ui/EmptyState';
import { Analytics } from '@/lib/analytics';
import type { InviteRefusalReason, InviteRefusalSurface } from '@/lib/inviteRefusal';

export interface InviteRefusedViewProps {
  reason: InviteRefusalReason;
  surface: InviteRefusalSurface;
  signedIn: boolean;
  /** Shown only for `used_other_account` ("You're signed in as ..."). The viewer's OWN address. */
  email?: string;
  onSignIn?: () => void;
  /** Signed in + unknown code: opens the join dialog's code field. */
  onEnterCode?: () => void;
  onRetry?: () => void;
  onNotNow?: () => void;
  /** Join dialog: replaces "Not now" with "Enter a different code" (the typed code is kept). */
  onEnterDifferent?: () => void;
  /** Whole-page state (the invite page) uses h1; inside a dialog h2. */
  titleAs?: 'h1' | 'h2';
  className?: string;
}

type Action = 'signIn' | 'ask' | 'enterCode' | 'retry' | 'notNow' | 'different';

const ICON: Record<InviteRefusalReason, { icon: IconName; tone: EmptyStateTone }> = {
  used: { icon: 'person-outline', tone: 'clay' },
  used_other_account: { icon: 'person-outline', tone: 'clay' },
  already_member: { icon: 'person-outline', tone: 'moss' },
  cancelled: { icon: 'close-outline', tone: 'neutral' },
  declined: { icon: 'close-outline', tone: 'neutral' },
  expired: { icon: 'time-outline', tone: 'neutral' },
  invalid: { icon: 'help-circle-outline', tone: 'dusk' },
  network: { icon: 'cloud-offline-outline', tone: 'dusk' },
  rate_limited: { icon: 'cloud-offline-outline', tone: 'dusk' },
  deleted: { icon: 'alert-circle-outline', tone: 'clay' },
  taken: { icon: 'heart-outline', tone: 'clay' },
  unspecified: { icon: 'share-outline', tone: 'neutral' },
};

/** [filled primary, quiet secondary]. Signed in never gets "Sign in"; signed out never gets "Not now". */
export function refusedActions(
  reason: InviteRefusalReason,
  signedIn: boolean,
  canEnterCode: boolean,
  different = false
): Action[] {
  const out: Action = signedIn ? (different ? 'different' : 'notNow') : 'signIn';
  switch (reason) {
    case 'used':
      return signedIn ? ['ask', out] : ['signIn', 'ask'];
    case 'unspecified':
      return signedIn ? ['ask', out] : ['signIn', 'ask'];
    case 'used_other_account':
    case 'already_member':
    case 'cancelled':
    case 'declined':
    case 'expired':
    case 'taken':
      return ['ask', out];
    case 'invalid':
      return signedIn && canEnterCode ? ['enterCode', out] : ['ask', out];
    case 'network':
    case 'rate_limited':
      return ['retry', out];
    case 'deleted':
      return [out];
  }
}

/**
 * The one "this invite did not work" state for every web join surface (invite page, join dialog, pending
 * invites). Heading announced (`role="alert"`), focus on the filled button. One filled button. Nothing in
 * it, or in the analytics it fires, carries a code, link, email of another person, or a name.
 */
export function InviteRefusedView({
  reason,
  surface,
  signedIn,
  email,
  onSignIn,
  onEnterCode,
  onRetry,
  onNotNow,
  onEnterDifferent,
  titleAs = 'h1',
  className,
}: InviteRefusedViewProps): ReactElement {
  const { t } = useTranslation(['invite', 'circles']);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    Analytics.inviteRefused(reason, surface, signedIn);
    primaryRef.current?.focus();
    // once per shown refusal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reason]);

  const askNew = async (): Promise<void> => {
    const message = t('refused.askMessage');
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    if (nav && typeof nav.share === 'function') {
      try {
        await nav.share({ text: message });
        Analytics.askNewLinkTapped(reason, surface, 'share');
        return;
      } catch (err) {
        // Dismissing the sheet sends nothing and shows nothing.
        if ((err as { name?: string } | null)?.name === 'AbortError') return;
      }
    }
    try {
      await nav?.clipboard?.writeText(message);
      setCopied(true);
      Analytics.askNewLinkTapped(reason, surface, 'copy');
    } catch {
      // No share sheet and no clipboard: nothing to do, and no error to show.
    }
  };

  const actions = refusedActions(reason, signedIn, !!onEnterCode, !!onEnterDifferent);
  const copy = refusedCopy(t, reason, actions.includes('enterCode'));

  const run = (a: Action): void => {
    if (a === 'ask') {
      void askNew();
      return;
    }
    const map = { signIn: onSignIn, enterCode: onEnterCode, retry: onRetry, notNow: onNotNow, different: onEnterDifferent }[a];
    const analyticsAction = { signIn: 'sign_in', enterCode: 'enter_code', retry: 'retry', notNow: 'not_now', different: 'enter_code' }[a];
    Analytics.inviteRefusedAction(analyticsAction, reason, surface);
    map?.();
  };

  const label = (a: Action): string =>
    ({
      signIn: t('refused.signIn'),
      ask: copied ? t('refused.messageCopied') : t('refused.askNew'),
      enterCode: t('refused.enterCode'),
      retry: t('refused.tryAgain'),
      notNow: t('refused.notNow'),
      different: t('circles:joinModal.enterDifferentCode'),
    })[a];

  return (
    <div role="alert" className={className} data-testid="invite-refused" data-reason={reason}>
      <EmptyState
        icon={ICON[reason].icon}
        tone={ICON[reason].tone}
        title={copy.title}
        titleAs={titleAs}
        description={
          <>
            {copy.body}
            {reason === 'used_other_account' && email ? (
              <span className="mt-2 block text-sm text-ink-3">{t('refused.signedInAs', { email })}</span>
            ) : null}
          </>
        }
        actions={
          <div className="flex w-full max-w-xs flex-col items-stretch gap-2">
            {actions.map((a, i) => (
              <Button
                key={a}
                ref={i === 0 ? primaryRef : undefined}
                size={i === 0 ? 'lg' : 'md'}
                variant={i === 0 ? 'primary' : 'ghost'}
                onClick={() => run(a)}
                data-testid={`invite-refused-${a}`}
              >
                {label(a)}
              </Button>
            ))}
            {copied ? (
              <p role="status" className="m-0 text-center text-sm text-ink-3 text-balance">
                {t('refused.pasteHint')}
              </p>
            ) : null}
          </div>
        }
      />
    </div>
  );
}

function refusedCopy(
  t: (key: string) => string,
  reason: InviteRefusalReason,
  withCode: boolean
): { title: string; body: string } {
  switch (reason) {
    case 'used':
      return { title: t('refused.used.title'), body: t('refused.used.body') };
    case 'used_other_account':
      return { title: t('refused.usedOther.title'), body: t('refused.usedOther.body') };
    case 'cancelled':
    case 'declined':
      return { title: t('refused.inactive.title'), body: t('refused.inactive.body') };
    case 'expired':
      return { title: t('refused.expired.title'), body: t('refused.expired.body') };
    case 'invalid':
      return {
        title: t('refused.invalid.title'),
        body: withCode ? t('refused.invalid.body') : t('refused.invalid.bodyNoCode'),
      };
    case 'network':
      return { title: t('refused.network.title'), body: t('refused.network.body') };
    case 'rate_limited':
      return { title: t('refused.network.title'), body: t('refused.rateLimited.body') };
    case 'deleted':
      return { title: t('refused.deleted.title'), body: t('refused.deleted.body') };
    case 'taken':
      return { title: t('refused.taken.title'), body: t('refused.taken.body') };
    case 'already_member':
    case 'unspecified':
      return { title: t('refused.unspecified.title'), body: t('refused.unspecified.body') };
  }
}
