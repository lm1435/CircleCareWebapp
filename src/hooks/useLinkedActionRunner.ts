import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { deleteEvent, setMedicationStatus } from '@/api/calendarEvents';
import { useToast } from '@/components/ui';
import { useHourCycle } from '@/hooks/useHourCycle';
import { todaysMedsKey } from '@/hooks/useMedConfirmation';
import { Analytics } from '@/lib/analytics';
import { queryClient } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryKeys';
import { runLinkedRequests, type LinkedRequest } from '@/utils/linkedMedicationEdit';
import { formatDoseClock } from '@/utils/medicationLinkCopy';

/**
 * THE ONE PLACE STOP / RESTART / DELETE REQUESTS GO OUT (owner decision 2026-12-03: "the app asks, the
 * customer decides"). The dialog has already asked and planned (`planLinkedRequests`); this sends the normal
 * per-row request for each time, in turn, and says which ones failed, with Retry for ONLY those.
 *
 *   delete                    DELETE the series (no scope, no date)
 *   discontinue / reactivate  medication-status `{ discontinued, scope: 'series' }` on that root
 */

/** What one pass of requests did. */
export interface LinkedPass {
  /** Requests that went through in this pass. */
  succeeded: number;
  /** Nothing failed in this pass. */
  allOk: boolean;
  /** A delete in this pass kept the recorded doses (soft delete). */
  historyKept: boolean;
  /** 1.4.6: a deleted time kept its past days on the calendar. */
  keptPastDays?: boolean;
  /** Series the deletes in this pass removed (the SERVER's count, 1 when it sent none). */
  deletedSeries: number;
  /** true for the pass a Retry started. */
  isRetry: boolean;
}

/** How long a caller waits for the calendar refetch before announcing success anyway (offline pauses it). */
const REFRESH_WAIT_MS = 2500;

/** Best effort: a failed refresh never hides what the requests did. */
async function refreshAfterWrite(circleId: string): Promise<void> {
  try {
    await invalidateEverything(circleId);
  } catch {
    // The next read refreshes it.
  }
}

async function invalidateEverything(circleId: string): Promise<void> {
  const calendar = queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvent(circleId, 'x').slice(0, 2) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.tasks(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.activityFeed(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.medicationTodaySummary(circleId) });
  void queryClient.invalidateQueries({ queryKey: todaysMedsKey(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.circle(circleId) });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, REFRESH_WAIT_MS);
  });
  try {
    await Promise.race([calendar, cap]);
  } finally {
    clearTimeout(timer);
  }
}

export function useLinkedActionRunner(circleId: string): {
  run: (requests: readonly LinkedRequest[], total: number, onPass: (pass: LinkedPass) => void) => Promise<void>;
} {
  const { t } = useTranslation(['calendar', 'common']);
  const { showToast } = useToast();
  const hourCycle = useHourCycle();

  const run = useCallback(
    async function runPass(
      requests: readonly LinkedRequest[],
      total: number,
      onPass: (pass: LinkedPass) => void,
      isRetry = false
    ): Promise<void> {
      let historyKept = false;
      let keptPastDays: boolean | undefined;
      let deletedSeries = 0;
      const failed = await runLinkedRequests(requests, async (request) => {
        if (request.kind === 'delete') {
          const result = await deleteEvent(circleId, request.rootId);
          historyKept = historyKept || result?.historyKept === true;
          if (typeof result?.keptPastDays === 'boolean') keptPastDays = (keptPastDays ?? false) || result.keptPastDays;
          deletedSeries += result?.seriesCount ?? 1;
        } else {
          await setMedicationStatus(circleId, request.rootId, request.kind === 'discontinue', 'series');
        }
      });
      await refreshAfterWrite(circleId);
      if (failed.length > 0) {
        const times = failed
          .map((x) => (x.time ? formatDoseClock(x.time, hourCycle) : x.name))
          .join(', ');
        Analytics.medicationLinkedEditFailed({ failed: failed.length, total });
        showToast(t('linkedAction.someFailed', { times }), 'error', {
          label: t('common:writeRetry.retry'),
          onClick: () => {
            void runPass(failed, total, onPass, true);
          },
        });
      }
      onPass({
        succeeded: requests.length - failed.length,
        allOk: failed.length === 0,
        historyKept,
        keptPastDays,
        deletedSeries,
        isRetry,
      });
    },
    [circleId, hourCycle, showToast, t]
  );

  return { run: (requests, total, onPass) => run(requests, total, onPass) };
}
