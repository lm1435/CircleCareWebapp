import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { getCurrentUser } from '@/api/users';
import { Button, Text } from '@/components/ui';
import { prefersReducedMotion } from '@/components/ui/motion';
import { useAuth } from '@/hooks/useAuth';
import { useSubscriptionStatus } from '@/hooks/useSubscriptionStatus';
import { Analytics } from '@/lib/analytics';
import { classifyFailureCode } from '@/lib/apiErrors';
import { recordFirstRunChoice } from '@/lib/firstRunChoice';
import { createFirstCircleOnce, sendFirstRunItems } from '@/lib/firstRunCreate';
import { timezoneForCreate } from '@/lib/firstRunTimezone';
import { clearFirstRun, peekFirstRunDraft, updateFirstRunDraft, type FirstRunDraft } from '@/lib/firstRunDraft';
import { isUsableDob } from '@/lib/firstRunDob';
import { itemsOwed, localDateIn } from '@/lib/firstRunItem';
import { firstRunFailReason, firstRunFunnel } from '@/lib/firstRunFunnel';
import { trackOnboardingCompleted } from '@/lib/onboardingAnalytics';
import {
  markOnboardingPaywallPending,
  peekOnboardingPaywallPending,
  shouldShowOnboardingPaywall,
} from '@/lib/onboardingPaywall';
import { queryKeys } from '@/lib/queryKeys';
import { fullName } from '@/lib/personName';
import { useAuthStore } from '@/store/authStore';
import { CircleEmblem, type EmblemState } from './CircleEmblem';
import { FirstRunPayoff, type PayoffItem } from './FirstRunPayoff';
import { OwnFirstNameStep } from './OwnFirstNameStep';

/**
 * M2 (motion.md), 1.4.6: after sign-in, with the first run's answers in the draft, this screen
 *
 *   1. asks "What's your first name?" when GET /users/me has none (contract decision 7; before the circle, so a
 *      self-care circle is named after the person, never the email prefix);
 *   2. creates the circle (`createFirstCircleOnce`: one in-flight request, GET /circles first, the draft's
 *      `createKey`), and stores its id in the draft so a reload resumes instead of starting over;
 *   3. sends the drafted item (`sendFirstRunItems`: the stored keys, byte-stable bodies, progress after every
 *      success). The draft is deleted only once everything succeeded; a failure keeps it and offers Retry;
 *   4. shows the payoff (FirstRunPayoff), then opens Today. No first-run wizard (1.4.6: the item was asked before the account) and no "required" marker
 *      (skip is allowed). The onboarding paywall is owed at create and asked by Today (lib/onboardingPaywall).
 *
 * Timing: the ring holds at 85% until the server answers; at least 900ms on screen; a 400ms hold after it closes; a
 * click anywhere skips that hold once ready. After 8s, or on an error, it unwinds with the create-failed copy and
 * Retry.
 */
export const MIN_DISPLAY_MS = 900;
export const HOLD_MS = 400;
export const SLOW_MS = 8000;

export interface FirstRunCircleMomentProps {
  draft: FirstRunDraft;
  /** Told when the own-name page or the payoff is showing (the page turns warm for them). */
  onWarmPage?: (showing: boolean) => void;
}

function bucketFor(ms: number): 'fast' | 'normal' | 'slow' {
  if (ms < 1500) return 'fast';
  if (ms < 4000) return 'normal';
  return 'slow';
}

type Phase = 'checking' | 'own_name' | 'payoff' | EmblemState;

export function FirstRunCircleMoment({ draft, onWarmPage }: FirstRunCircleMomentProps): ReactElement {
  const { t } = useTranslation(['circles', 'common']);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { data: subscription } = useSubscriptionStatus();
  const [phase, setPhase] = useState<Phase>(draft.circleId ? 'forming' : 'checking');
  useEffect(() => {
    // Every phase: the same photo as the steps before and after (CLAUDE.md section 6, never a flat drop).
    onWarmPage?.(true);
    return () => onWarmPage?.(false);
  }, [onWarmPage]);
  /** What the payoff speaks about, read before the draft is deleted. */
  const payoffItemRef = useRef<PayoffItem | null>(null);
  const enteredTodayRef = useRef(false);
  const [circleId, setCircleId] = useState<string | null>(null);
  const startedAtRef = useRef(Date.now());
  const attemptsRef = useRef(0);
  const sendAttemptsRef = useRef(0);
  const leftRef = useRef(false);
  const tierRef = useRef(subscription?.tier);
  tierRef.current = subscription?.tier;

  const ownerNameNow = (): string => {
    const u = useAuthStore.getState().user ?? user;
    return fullName(u?.first_name, u?.last_name);
  };
  const recipientName = draft.isSelfCare
    ? ownerNameNow() || t('create.selfCareDefaultName')
    : (draft.recipientName ?? '');
  const initial = (recipientName.trim()[0] ?? '?').toLocaleUpperCase();
  const ownerInitial = (user?.first_name?.trim()[0] ?? '').toLocaleUpperCase() || undefined;

  /** The ring is done: on to the payoff (once). */
  const leave = useCallback((id: string, skipped: boolean): void => {
    if (leftRef.current) return;
    leftRef.current = true;
    Analytics.firstRunCircleMoment({
      circleId: id,
      skipped,
      durationBucket: bucketFor(Date.now() - startedAtRef.current),
    });
    setPhase('payoff');
  }, []);

  /** The payoff's Continue: into the app (Today shows the owed paywall once). */
  const openToday = useCallback(
    (id: string): void => {
      if (enteredTodayRef.current) return;
      enteredTodayRef.current = true;
      Analytics.firstRunPayoffAction({ action: 'continue', state: 'saved' });
      firstRunFunnel.completed('all_set', id);
      // Today is the end of the run unless the paywall is owed (it reports `paywall`, then Today).
      if (peekOnboardingPaywallPending() !== id) firstRunFunnel.viewed('today', id);
      navigate(`/circles/${id}`, { replace: true });
    },
    [navigate]
  );

  const run = useCallback((): void => {
    attemptsRef.current += 1;
    const retried = attemptsRef.current > 1;
    setPhase('forming');
    const started = Date.now();
    let settled = false;
    const slowTimer = window.setTimeout(() => {
      if (!settled) setPhase('failed');
    }, SLOW_MS);
    const finishFailed = (): void => {
      settled = true;
      window.clearTimeout(slowTimer);
      setPhase('failed');
    };

    void (async () => {
      const current = peekFirstRunDraft() ?? draft;
      let id = current.circleId ?? null;
      // ── the circle ──
      if (!id) {
        const name = current.isSelfCare ? ownerNameNow() || t('create.selfCareDefaultName') : (current.recipientName ?? '');
        try {
          const { circle, existed } = await createFirstCircleOnce(
            {
              recipient_name: name,
              is_self_care: current.isSelfCare,
              // Optional, and only a real past date: the API has always accepted the field.
              ...(isUsableDob(current.recipientDob, localDateIn()) ? { recipient_dob: current.recipientDob } : {}),
              // Only a zone picked under "Somewhere else": keeping the browser's zone sends no key (automatic).
              ...timezoneForCreate(current),
            },
            current.createKey
          );
          id = circle.id;
          if (peekFirstRunDraft()) updateFirstRunDraft({ circleId: id });
          try {
            Analytics.circleAutoCreated({
              circleId: id,
              isSelfCare: current.isSelfCare,
              success: true,
              retried: retried || existed,
            });
            if (!existed) {
              Analytics.circleCreated(current.isSelfCare);
              trackOnboardingCompleted('created');
              if (shouldShowOnboardingPaywall({ isFirstCircle: true, tier: tierRef.current })) {
                markOnboardingPaywallPending(id);
              }
            }
            firstRunFunnel.completed('circle_created', id);
          } catch {
            // Analytics / storage must never cost the person their circle.
          }
        } catch (error) {
          Analytics.circleAutoCreated({
            isSelfCare: current.isSelfCare,
            success: false,
            failureReason: classifyFailureCode(error),
            retried,
          });
          Analytics.firstRunCircleMoment({ skipped: false, durationBucket: 'failed' });
          firstRunFunnel.failed('circle_created', firstRunFailReason(error));
          finishFailed();
          return;
        }
      }
      setCircleId(id);
      // ── the first item ──
      const afterCreate = peekFirstRunDraft();
      if (afterCreate && afterCreate.item && itemsOwed(afterCreate)) {
        const itemType = afterCreate.item.type;
        sendAttemptsRef.current += 1;
        try {
          await sendFirstRunItems(id);
          Analytics.firstRunItemSent({
            itemType,
            success: true,
            failureReason: null,
            retried: sendAttemptsRef.current > 1,
          });
          if (itemType === 'medication' || itemType === 'appointment') recordFirstRunChoice(id, itemType);
        } catch (error) {
          Analytics.firstRunItemSent({
            itemType,
            success: false,
            failureReason: firstRunFailReason(error),
            retried: sendAttemptsRef.current > 1,
          });
          firstRunFunnel.failed('first_item', firstRunFailReason(error));
          finishFailed();
          return;
        }
      }
      const sent = (peekFirstRunDraft() ?? draft).item;
      payoffItemRef.current = sent ? { type: sent.type, asNeeded: sent.repeat === 'as_needed' } : null;
      // Everything is on the server: the answers are deleted.
      clearFirstRun();
      settled = true;
      window.clearTimeout(slowTimer);
      void queryClient.invalidateQueries({ queryKey: queryKeys.circles });
      setPhase('ready');
      const wait = Math.max(0, MIN_DISPLAY_MS - (Date.now() - started)) + HOLD_MS;
      const doneId = id;
      window.setTimeout(() => leave(doneId, false), wait);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads the draft fresh each attempt
  }, [draft, leave, queryClient]);

  // Own first name from the SERVER (never the session object), only before the circle exists.
  useEffect(() => {
    firstRunFunnel.viewed('circle_created');
    if (draft.circleId) {
      run();
      return;
    }
    let alive = true;
    void (async () => {
      let first: string | undefined;
      try {
        first = (await getCurrentUser()).first_name;
      } catch {
        first = useAuthStore.getState().user?.first_name ?? undefined;
      }
      if (!alive) return;
      if (typeof first === 'string' && first.trim() !== '') run();
      else setPhase('own_name');
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount; the create itself is single-flight
  }, []);

  if (phase === 'own_name') {
    return <OwnFirstNameStep onDone={() => run()} />;
  }

  if (phase === 'payoff' && circleId) {
    return (
      <FirstRunPayoff
        item={payoffItemRef.current}
        recipientName={recipientName}
        isSelfCare={draft.isSelfCare}
        circleId={circleId}
        onContinue={() => openToday(circleId)}
      />
    );
  }

  const emblemState: EmblemState = phase === 'checking' || phase === 'payoff' ? 'forming' : phase;
  const title = draft.isSelfCare
    ? t('firstRun.ready.titleSelf')
    : t('firstRun.ready.title', { name: recipientName });

  return (
    // A click anywhere skips the hold, but only once everything is saved.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      className="mx-auto flex min-h-[60vh] w-full max-w-md flex-col items-center justify-center gap-6 px-4 text-center"
      data-testid="first-run-circle-moment"
      data-state={emblemState}
      onClick={() => {
        if (circleId && phase === 'ready') leave(circleId, true);
      }}
    >
      {phase === 'ready' ? null : <h1 className="sr-only">{t('create.creating')}</h1>}
      <CircleEmblem initial={initial} ownerInitial={ownerInitial} state={emblemState} />
      <div role="status" aria-live="polite" className="min-h-[76px] w-full">
        {phase === 'ready' ? (
          <Text
            variant="pageTitle"
            as="h1"
            className={prefersReducedMotion() ? '' : 'cc-fr-rise'}
            data-testid="first-run-circle-ready"
          >
            {title}
          </Text>
        ) : null}
        {phase === 'failed' ? (
          <div className="flex w-full flex-col items-center gap-4">
            <Text variant="body" as="p" className="m-0" data-testid="first-run-circle-error">
              {t('create.failed')}
            </Text>
            <Button size="md" fullWidth onClick={run} data-testid="first-run-circle-retry">
              {t('common:retry')}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
