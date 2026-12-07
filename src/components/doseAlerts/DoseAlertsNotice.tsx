import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon } from '@/components/ui';
import { useAnswerDoseAlerts, useDoseAlerts } from '@/hooks/useDoseAlerts';
import { doseAlertsNoticeVisible } from '@/lib/doseAlertsVisibility';
import { useCircle } from '@/hooks/useCircle';
import { useGuardedSubmit } from '@/hooks/useGuardedSubmit';
import { Analytics, shouldReportDoseAlertsNotice } from '@/lib/analytics';
import { useDoseAlertsResumedStore } from '@/store/doseAlertsResumedStore';

export type DoseAlertsSurface = 'today' | 'meds';

export interface DoseAlertsNoticeProps {
  circleId: string;
  /** 'today' (the ONE coaching element) or 'meds' (top of Meds): the same slim banner on both. */
  surface: DoseAlertsSurface;
}

/**
 * "Follow-up alerts are paused": ONE slim banner on Today and Meds (variant B, owner 12-06, 1.4.6;
 * quiet-circle back-off 1.4.2; mobile twin components/home/DoseAlertsNotice.tsx).
 *
 *   not paused                    -> nothing (or "Alerts are on" right after a resume)
 *   paused, no answer, can_answer -> bell, one line (dose-time reminders still come), "Turn on", x (Not now)
 *   paused, no answer, !can_answer -> the line only (view-only seats, read-only circles)
 *   paused, answer given          -> nothing: "Not now" (keep_paused) and routine_changed hide the
 *                                    banner for the rest of THAT pause, on every device (`answer` is
 *                                    in GET dose-alerts). A new pause resets it, so it returns.
 *
 * The row wraps, so large text / narrow windows drop the actions under the line. A failed read is
 * "not paused". No dose action here: marking stays one dose at a time.
 */
export function DoseAlertsNotice({
  circleId,
  surface,
}: DoseAlertsNoticeProps): ReactElement | null {
  const { t } = useTranslation('meds');
  const { state } = useDoseAlerts(circleId);
  const { isOwner } = useCircle(circleId);
  const answer = useAnswerDoseAlerts(circleId);
  const resumed = useDoseAlertsResumedStore((s) => s.resumed[circleId] === true);
  const [failed, setFailed] = useState<'resume' | 'notNow' | null>(null);
  // Which button is working: the x must not put a busy spinner on "Turn on" (and the reverse).
  const [pending, setPending] = useState<'resume' | 'notNow' | null>(null);
  const resumedRef = useRef<HTMLParagraphElement | null>(null);
  const focusResumedLine = useRef(false);

  const paused = state?.paused === true;
  const visible = state ? doseAlertsNoticeVisible(state) : false;
  const canAnswer = visible && state?.can_answer === true;

  // Once per circle per surface per session.
  useEffect(() => {
    if (!visible || !state) return;
    if (!shouldReportDoseAlertsNotice(circleId, surface)) return;
    Analytics.doseAlertsNoticeShown({ surface, canAnswer: state.can_answer === true });
  }, [visible, state, circleId, surface]);

  // "Turn alerts back on" unmounts the button that had focus: land on the confirmation line,
  // never on <body> (WCAG 2.4.3).
  useEffect(() => {
    if (!paused && resumed && focusResumedLine.current) {
      focusResumedLine.current = false;
      resumedRef.current?.focus();
    }
  }, [paused, resumed]);

  // "Alerts are on" lasts for the visit of whichever surface hosts the notice (mobile clears on
  // blur): leaving Meds must not leave the flag armed, or the role=status line re-announces on every
  // later Meds visit. DEFERRED and cancelled by a re-run for the same circle, so StrictMode's
  // mount -> cleanup -> mount does not wipe a flag set just before this page mounted (same pattern
  // as Today, pages/OverviewPage.tsx).
  const clearResumed = useDoseAlertsResumedStore((s) => s.clear);
  const pendingClear = useRef<{ circleId: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => {
    const pending = pendingClear.current;
    if (pending && pending.circleId === circleId) {
      clearTimeout(pending.timer);
      pendingClear.current = null;
    }
    return () => {
      pendingClear.current = { circleId, timer: setTimeout(() => clearResumed(circleId), 0) };
    };
  }, [circleId, clearResumed]);

  const resume = useGuardedSubmit(async () => {
    setFailed(null);
    setPending('resume');
    // Armed BEFORE the request: the mutation's onSuccess flips the notice to the confirmation
    // line (cache write + resumed flag) before `mutateAsync` resolves.
    focusResumedLine.current = true;
    try {
      await answer.mutateAsync({ answer: 'still_giving', source: 'notice' });
      Analytics.routineCheckinAnswered({ answer: 'still_giving', source: 'notice', isOwner });
    } catch {
      focusResumedLine.current = false;
      setFailed('resume');
    } finally {
      setPending(null);
    }
  });

  const notNow = useGuardedSubmit(async () => {
    setFailed(null);
    setPending('notNow');
    try {
      await answer.mutateAsync({ answer: 'keep_paused', source: 'notice' });
      Analytics.routineCheckinAnswered({ answer: 'keep_paused', source: 'notice', isOwner });
    } catch {
      setFailed('notNow');
    } finally {
      setPending(null);
    }
  });

  if (!visible) {
    if (paused || !resumed) return null;
    return (
      <p
        ref={resumedRef}
        tabIndex={-1}
        role="status"
        className="m-0 text-md font-medium text-ink outline-none"
        data-testid={`dose-alerts-resumed-${surface}`}
      >
        {t('doseAlerts.notice.resumed')}
      </p>
    );
  }

  const titleId = `dose-alerts-notice-title-${surface}`;

  return (
    <div
      role="region"
      aria-labelledby={titleId}
      className="rounded-xl border border-moss-line bg-moss-soft px-3 py-2"
      data-testid={`dose-alerts-notice-${surface}`}
      data-can-answer={canAnswer ? 'true' : 'false'}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon name="notifications-off-outline" size="inline" className="shrink-0 text-moss" />
        <p
          id={titleId}
          className="m-0 min-w-0 flex-1 basis-48 py-1 text-sm text-ink"
          data-testid={`dose-alerts-text-${surface}`}
        >
          {t('doseAlerts.notice.lineText')}
        </p>
        {canAnswer ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              busy={pending === 'resume'}
              offlineKind="change"
              onClick={() => void resume()}
              data-testid={`dose-alerts-resume-${surface}`}
            >
              {t('doseAlerts.notice.lineResume')}
            </Button>
            <button
              type="button"
              onClick={() => void notNow()}
              disabled={pending !== null}
              aria-label={t('doseAlerts.notice.notNow')}
              title={t('doseAlerts.notice.notNow')}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-ink-2 hover:bg-bg-2"
              data-testid={`dose-alerts-not-now-${surface}`}
            >
              <Icon name="close-outline" size="inline" />
            </button>
          </>
        ) : null}
      </div>
      {failed ? (
        <p role="alert" className="m-0 mt-1 text-sm font-medium text-ink">
          {failed === 'notNow' ? t('doseAlerts.notice.saveFailed') : t('doseAlerts.notice.resumeFailed')}
        </p>
      ) : null}
    </div>
  );
}

export default DoseAlertsNotice;
