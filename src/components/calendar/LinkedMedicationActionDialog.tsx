import { useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarEvent } from '@/api/calendarEvents';
import { ConfirmDialog, Spinner, useToast } from '@/components/ui';
import { LinkedTimes } from '@/components/calendar/LinkedTimes';
import { useHourCycle } from '@/hooks/useHourCycle';
import { useLinkedActionRunner, type LinkedPass } from '@/hooks/useLinkedActionRunner';
import { useMedicationRosterLookup } from '@/hooks/useMedicationRosterLookup';
import { Analytics, type MedicationLifecycleSurface } from '@/lib/analytics';
import {
  linkedActionFacts,
  planLinkedRequests,
  type LinkedAction,
} from '@/utils/linkedMedicationEdit';
import { getMedSeriesAnalyticsFacts } from '@/utils/medicationGrouping';
import { formatDoseClock } from '@/utils/medicationLinkCopy';
import { getDateInTimezone } from '@/utils/timezone';

/** Project-wide documented fallback when a circle has no timezone resolved. */
const DEFAULT_TIMEZONE = 'America/New_York';

/**
 * STOP, RESTART, DELETE A MEDICATION (owner decision 2026-12-03: "the app asks, the customer decides";
 * docs/medication-rules.md). The same dialog for the Meds card Discontinue / Reactivate / Delete, the
 * Calendar detail's Discontinue / Reactivate, and "reactivate to edit".
 *
 *   roster pending                  spinner, confirm disabled
 *   roster failed / med not in it   `linkedAction.rosterFailed`, confirm disabled (never guess)
 *   other linked times, same dose   THE QUESTION: All times / Only this time. X or Escape = do nothing.
 *   no other time                   the single-time confirm
 *
 * The requests themselves are the normal per-row ones (`planLinkedRequests`, `useLinkedActionRunner`).
 */
export interface LinkedMedicationActionDialogProps {
  circleId: string;
  /** The medication row the action started from (any occurrence or the series root). */
  event: CalendarEvent;
  action: LinkedAction;
  /** Care recipient's IANA timezone (which linked times are live / stopped / ended, and analytics days). */
  timezone?: string;
  surface: MedicationLifecycleSurface | null;
  /** Analytics only (`days_active`, `had_confirmations`). */
  events?: readonly CalendarEvent[];
  /** Replaces the single-time title / sentence / confirm button (the "reactivate to edit" prompt). */
  single?: { title: string; message: string; confirmLabel: string };
  /** Replaces the success toast. */
  successMessage?: string;
  onClose: () => void;
  /** After a pass in which at least one time changed (the first pass only; a Retry does not call it). */
  onChanged?: () => void;
}

export function LinkedMedicationActionDialog({
  circleId,
  event,
  action,
  timezone,
  surface,
  events,
  single,
  successMessage,
  onClose,
  onChanged,
}: LinkedMedicationActionDialogProps): ReactElement {
  const { t } = useTranslation(['calendar', 'common']);
  const { showToast } = useToast();
  const hourCycle = useHourCycle();
  const { run } = useLinkedActionRunner(circleId);
  const { roster, pending } = useMedicationRosterLookup(circleId);
  const [busy, setBusy] = useState(false);

  const tz = timezone || DEFAULT_TIMEZONE;
  const facts = pending ? null : linkedActionFacts(roster, event, getDateInTimezone(tz));
  const clockOf = (x: { time: string | null; name: string }): string =>
    x.time ? formatDoseClock(x.time, hourCycle) : x.name;

  const analyticsAction = action === 'discontinue' ? 'stop' : action === 'reactivate' ? 'restart' : 'delete';
  const name = event.medication_name || event.title || '';
  const dose = (event.medication_dosage || '').trim();
  const label = dose ? `${name} ${dose}` : name;

  const asking = !!facts && facts.others.length > 0;
  const total = facts ? facts.others.length + 1 : 1;
  const planOne = facts ? planLinkedRequests(action, facts, 'one') : null;
  const planAll = facts && asking ? planLinkedRequests(action, facts, 'all') : null;
  const mainKept = action === 'delete' ? (planAll?.mainKept ?? planOne?.mainKept ?? null) : null;

  function onPass(pass: LinkedPass): void {
    if (pass.succeeded > 0) {
      // CONFIRMED SUCCESS only. `capture` never throws.
      if (action === 'discontinue') {
        const f = getMedSeriesAnalyticsFacts(events ? [...events] : undefined, event, tz);
        Analytics.medicationDiscontinued(circleId, {
          surface: surface ?? 'meds_tab',
          seriesCount: pass.succeeded,
          daysActive: f.daysActive,
          hadConfirmations: f.hadConfirmations,
        });
      } else if (action === 'reactivate') {
        Analytics.medicationReactivated(circleId, {
          surface: surface ?? 'meds_tab',
          seriesCount: pass.succeeded,
        });
      } else if (surface) {
        Analytics.medicationDeleted(circleId, {
          surface,
          scope: 'medication',
          historyKept: pass.historyKept,
          keptPastDays: pass.keptPastDays,
          seriesCount: pass.deletedSeries,
        });
      }
    }
    if (pass.allOk) {
      showToast(
        successMessage ??
          (action === 'discontinue'
            ? t('discontinueMed.discontinuedToast')
            : action === 'reactivate'
              ? t('discontinueMed.reactivatedToast')
              : t('deleteMedication.deleted')),
        'success'
      );
    }
    if (pass.succeeded > 0 && !pass.isRetry) onChanged?.();
  }

  async function execute(choice: 'all' | 'one'): Promise<void> {
    if (!facts) return;
    const plan = choice === 'all' ? planAll : planOne;
    if (!plan) return;
    setBusy(true);
    try {
      await run(plan.requests, choice === 'all' ? total : 1, onPass);
    } finally {
      setBusy(false);
    }
    onClose();
  }

  function singleMessage(): string {
    const time = facts?.own.time ? formatDoseClock(facts.own.time, hourCycle) : null;
    if (single) return single.message;
    if (action === 'discontinue') {
      return time
        ? t('discontinueMed.confirmSingleTimeMessage', { name: label, time })
        : t('discontinueMed.confirmMessage', { name: label });
    }
    if (action === 'reactivate') {
      return time
        ? t('discontinueMed.reactivateSingleTimeMessage', { name: label, time })
        : t('discontinueMed.reactivateMessage', { name: label });
    }
    return time
      ? t('deleteMedication.singleTimeMessage', { name: label, time })
      : t('deleteMedication.wholeMessage', { title: label });
  }

  const loadingBody = (
    <div className="flex justify-center py-2" data-testid="linked-action-loading">
      <Spinner />
    </div>
  );

  const singleTitle =
    single?.title ??
    (action === 'discontinue'
      ? t('discontinueMed.title')
      : action === 'reactivate'
        ? t('discontinueMed.reactivateTitle')
        : t('deleteMedication.title'));
  const singleConfirm =
    single?.confirmLabel ??
    (action === 'discontinue'
      ? t('discontinueMed.discontinue')
      : action === 'reactivate'
        ? t('discontinueMed.reactivate')
        : t('deleteEvent.delete'));
  const workingLabel =
    action === 'delete' ? t('deleteEvent.deleting') : t('discontinueMed.working');
  const destructive = action === 'delete';

  const mainKeptLine: ReactNode = mainKept ? (
    <p className="m-0 text-base text-ink-2" data-testid="linked-main-kept">
      {/* Only "Only" keeps the main time: say it is THAT choice. Otherwise it applies to every choice. */}
      {(facts?.others.length ?? 0) > 0 && !planAll?.mainKept
        ? t('linkedAction.mainKeptIfOnly', { time: clockOf(mainKept) })
        : t('linkedAction.mainKept', { time: clockOf(mainKept) })}
    </p>
  ) : null;

  // THE QUESTION.
  if (asking && facts) {
    const note =
      action === 'discontinue'
        ? t('linkedAction.discontinueNote')
        : action === 'delete'
          ? t('linkedAction.deleteNote')
          : null;
    const both = facts.others.length === 1;
    const askTitle =
      action === 'discontinue'
        ? both
          ? t('linkedAction.discontinueTitleBoth')
          : t('linkedAction.discontinueTitleAll', { total })
        : action === 'reactivate'
          ? both
            ? t('linkedAction.reactivateTitleBoth')
            : t('linkedAction.reactivateTitleAll', { total })
          : both
            ? t('linkedAction.deleteTitleBoth')
            : t('linkedAction.deleteTitleAll', { total });
    return (
      <ConfirmDialog
        offlineKind="change"
        icon={action === 'discontinue' ? 'medkit-outline' : undefined}
        iconTone={action === 'discontinue' ? 'terracotta' : action === 'reactivate' ? 'moss' : undefined}
        title={askTitle}
        message={
          <div className="flex flex-col gap-3" data-testid="linked-action-question">
            <LinkedTimes name={facts.name} own={facts.own} others={facts.others} clock={clockOf} forAction />
            {note && <p className="m-0 text-base text-ink-2">{note}</p>}
            {mainKeptLine}
          </div>
        }
        confirmLabel={facts.others.length === 1 ? t('linkedEdit.both') : t('linkedEdit.all', { total })}
        cancelLabel={t('linkedEdit.only', { time: clockOf(facts.own) })}
        closeLabel={t('common:cancel')}
        closeAsText
        // Reactivating is "how to apply a change"; stop and delete are destructive, so they stay cards.
        choice={action === 'reactivate'}
        destructive={destructive}
        loading={busy}
        loadingLabel={workingLabel}
        onConfirm={() => {
          Analytics.medicationLinkedChoice({ action: analyticsAction, choice: 'all', total });
          return execute('all');
        }}
        onCancel={() => {
          Analytics.medicationLinkedChoice({ action: analyticsAction, choice: 'one', total });
          void execute('one');
        }}
        onDismiss={() => {
          Analytics.medicationLinkedChoice({ action: analyticsAction, choice: 'dismissed', total });
          onClose();
        }}
      />
    );
  }

  // Roster answered but cannot describe this medication (failed, offline, or not in it): never guess.
  const unknown = !pending && !facts;
  return (
    <ConfirmDialog
      offlineKind="change"
      icon={action === 'discontinue' ? 'medkit-outline' : undefined}
      iconTone={action === 'discontinue' ? 'terracotta' : action === 'reactivate' ? 'moss' : undefined}
      title={singleTitle}
      message={
        pending ? (
          loadingBody
        ) : unknown ? (
          <p className="m-0 text-base text-ink-2" data-testid="linked-roster-failed">
            {t('linkedAction.rosterFailed')}
          </p>
        ) : action === 'delete' ? (
          <div className="flex flex-col gap-3">
            <p className="m-0 text-base text-ink-2" data-testid="delete-whole-message">
              {singleMessage()}
            </p>
            {mainKeptLine}
            <p className="m-0 text-base text-ink-2">{t('deleteMedication.discontinueHint')}</p>
          </div>
        ) : (
          singleMessage()
        )
      }
      confirmLabel={singleConfirm}
      cancelLabel={t('common:cancel')}
      closeLabel={t('discontinueMed.close')}
      destructive={destructive}
      confirmDisabled={pending || unknown}
      loading={busy}
      loadingLabel={workingLabel}
      onConfirm={() => execute('one')}
      onCancel={onClose}
    />
  );
}
