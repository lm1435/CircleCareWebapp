import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, Card, Icon, Text } from '@/components/ui';
import { getCurrentUser, postTipsEmailQuestion, type HowToEmailAction, type User } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { queryKeys } from '@/lib/queryKeys';
import { readFirstRunRequired } from '@/lib/firstRunRequired';
import { isRetryableTransportFailure } from '@/lib/writeRetryQueue';
import { TIP_CHROME_TEXT, useLargeText } from './textScale';

/**
 * 1.4.6 THE EUROPEAN HOW-TO-EMAILS QUESTION, in the Today tips slot. When the account's `tips_email_question` is `ask`
 * (the server only ever says so inside Europe, once per account) and the circle is not view-only, the question is the
 * slot's one thing, ahead of the Tips row. Two EQUAL outline answers; the answer becomes ONE confirmation line for this
 * visit, then the slot is empty. `expired` records `ignored` once, silently. Mobile twin: the same card and rules.
 */

/** Quiet retry of a write that failed in transit; a refusal (4xx) is dropped, never resent. */
const RETRY_LADDER_MS = [3000, 10000, 30000] as const;

/** Fire-and-forget POST with a quiet retry ladder (module level: it outlives the card). Resolves the recorded state. */
export function sendHowToEmailAction(
  action: HowToEmailAction,
  onDone?: (result: { ok: boolean; recorded: boolean }) => void
): void {
  const attempt = (n: number): void => {
    postTipsEmailQuestion(action).then(
      (res) => onDone?.({ ok: true, recorded: res?.recorded === true }),
      (error: unknown) => {
        const status = (error as { response?: { status?: number } })?.response?.status;
        const refused =
          typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && status !== 408;
        const retryable =
          status === undefined || status === 429 || status === 408 || status >= 500 || isRetryableTransportFailure(error);
        if (refused || !retryable || n >= RETRY_LADDER_MS.length) {
          onDone?.({ ok: false, recorded: false });
          return;
        }
        setTimeout(() => attempt(n + 1), RETRY_LADDER_MS[n]);
      }
    );
  };
  attempt(0);
}

// Once per page session (a reload starts a new one): the "shown" write + event, and the silent "ignored" write.
let shownThisSession = false;
let ignoredThisSession = false;
/** Test hook: a new page session. */
export function resetHowToEmailSession(): void {
  shownThisSession = false;
  ignoredThisSession = false;
}

export function HowToEmailSlot({
  viewOnly,
  children,
}: {
  /** `undefined` = the role is not known yet (circle still loading): no card, no write, no event. */
  viewOnly: boolean | undefined;
  /** The existing Tips row: shown whenever the question is not. */
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation('overview');
  const queryClient = useQueryClient();
  const userQuery = useQuery({ queryKey: queryKeys.currentUser, queryFn: getCurrentUser });
  const question = userQuery.data?.tips_email_question ?? null;
  const [answered, setAnswered] = useState<'yes' | 'no' | null>(null);
  const stacked = useLargeText();
  // While the REQUIRED first run is open, Today is only behind it: the question waits.
  const hiddenByFirstRun = readFirstRunRequired() !== null;
  const showCard = question === 'ask' && viewOnly === false && !hiddenByFirstRun;

  const setCachedUser = (patch: Partial<User>): void => {
    queryClient.setQueryData<User | undefined>(queryKeys.currentUser, (u) => (u ? { ...u, ...patch } : u));
  };

  useEffect(() => {
    if (!showCard || shownThisSession) return;
    shownThisSession = true;
    Analytics.howToEmailQuestionShown();
    sendHowToEmailAction('shown');
  }, [showCard]);

  const expired = question === 'expired' && viewOnly === false;
  useEffect(() => {
    if (!expired || ignoredThisSession) return;
    ignoredThisSession = true;
    sendHowToEmailAction('ignored', ({ ok, recorded }) => {
      if (ok && recorded) Analytics.howToEmailAnswered({ answer: 'ignored' });
      if (ok) setCachedUser({ tips_email_question: null });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expired]);

  const answer = (a: 'yes' | 'no'): void => {
    setAnswered(a);
    Analytics.howToEmailAnswered({ answer: a });
    // Settled here at once, so it never reappears this session.
    setCachedUser({ tips_email_question: null, tips_emails_enabled: a === 'yes' });
    sendHowToEmailAction(a, ({ ok }) => {
      // The write finally failed: the server still says ask, so re-read it and the card returns next visit.
      if (!ok) void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
    });
  };

  if (answered) {
    return (
      <Card
        variant="filled"
        padding="none"
        role="status"
        aria-live="polite"
        data-testid="how-to-email-done"
        className="mx-5 mb-5 flex items-start gap-3 px-4 py-3"
      >
        <Icon name="checkmark-circle" size="row" className="mt-0.5 text-primary" />
        <Text variant="body" as="p" className="m-0 min-w-0 flex-1">
          {answered === 'yes' ? t('today.howToEmails.doneYes') : t('today.howToEmails.doneNo')}
        </Text>
      </Card>
    );
  }
  if (!showCard) return <>{children}</>;
  return (
    <Card
      variant="filled"
      padding="none"
      data-testid="how-to-email-card"
      className="mx-5 mb-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <Text variant="label" as="p" id="how-to-email-question" className="m-0">
          {t('today.howToEmails.question')}
        </Text>
        <Text variant="caption" as="p" className="m-0 mt-0.5">
          {t('today.howToEmails.line')}
        </Text>
      </div>
      <div
        role="group"
        aria-labelledby="how-to-email-question"
        className={stacked ? 'flex w-full flex-col items-stretch gap-2' : 'flex items-center gap-2'}
      >
        <Button
          size="sm"
          variant="outline"
          data-testid="how-to-email-yes"
          className={`${TIP_CHROME_TEXT} ${stacked ? 'w-full' : ''}`}
          onClick={() => answer('yes')}
        >
          {t('today.howToEmails.yes')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="how-to-email-no"
          className={`${TIP_CHROME_TEXT} ${stacked ? 'w-full' : ''}`}
          onClick={() => answer('no')}
        >
          {t('today.howToEmails.no')}
        </Button>
      </div>
    </Card>
  );
}
