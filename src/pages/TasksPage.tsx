import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { CalendarEvent } from '@/api/calendarEvents';
import type { TaskSort, TaskStatus } from '@/api/tasks';
import {
  Button,
  Card,
  EmptyState,
  StartHere,
  Icon,
  MoreMenu,
  Skeleton,
  careCardListGap,
  careCardShell,
  type MoreMenuItem,
} from '@/components/ui';
import { PageMasthead } from '@/components/layout/PageMasthead';
import { HowDoesThisWork } from '@/components/help/HowDoesThisWork';
import { HOLD, tasksSummary } from '@/lib/pageSummaries';
import { CareTabs } from '@/components/layout/CareTabs';
import { AddEventModal } from '@/components/calendar/AddEventModal';
import { DeleteEventDialog } from '@/components/calendar/DeleteEventDialog';
import { EventDetailModal } from '@/components/calendar/EventDetailModal';
import { EventDetailActions } from '@/components/calendar/EventDetailActions';
import { TaskRow } from '@/components/tasks/TaskRow';
import { useTasks } from '@/hooks/useTasks';
import { useTaskCompletion } from '@/hooks/useTaskCompletion';
import { useCircle } from '@/hooks/useCircle';

// Tasks page (Wave 3, Task 16 — mobile-parity pass). PORT of
// mobile/src/screens/TasksScreen.tsx behavior: status filter
// (open | completed | all), sort (due_date | assignee | created_at), a complete
// action (reuses useCompleteEvent via useTaskCompletion — parity with mobile,
// which completes a task via completeEvent), assignee names, and TZ-correct
// due-date labels. A task IS a calendar event with event_type: 'task'; row
// press opens AddEventModal in edit mode for an open task, and "Add task"
// opens it in create mode defaulting to type=task.
//
// A COMPLETED task opens the calendar's EventDetailModal instead of a
// task-specific modal (mobile parity is one read-only record per event, not
// two divergent ones) — see the `viewingTask` block below.
//
// TIMEZONE: due-date labels use the care recipient's timezone (never
// device-local). scheduled_date/scheduled_time are naive local values in that
// timezone — formatted with getRelativeDateLabel / formatEventTimeCompact.

const SKELETON_ROWS = [0, 1, 2, 3];

// The 5s undo grace period and the row itself both live outside this page —
// see hooks/useTaskCompletion.ts and components/tasks/TaskRow.tsx — so the
// Overview "Open tasks" card renders the identical row with the identical
// behavior instead of a divergent copy.

const STATUS_OPTIONS: TaskStatus[] = ['open', 'completed', 'all'];
const SORT_OPTIONS: TaskSort[] = ['due_date', 'assignee', 'created_at'];

/**
 * Tasks page. Status filter + sort drive useTasks; rows show title, assignee,
 * TZ-correct due-date, and a complete action gated on canEdit. Rows open
 * AddEventModal (edit, type=task) when open, or the read-only EventDetailModal
 * when completed; "Add task" opens AddEventModal in create mode. Loading /
 * empty / error states mirror the other pages.
 */
export default function TasksPage(): ReactElement {
  const { circleId = '' } = useParams<{ circleId: string }>();
  const { t } = useTranslation(['tasks', 'calendar', 'common']);

  const [status, setStatus] = useState<TaskStatus>('open');
  const [sort, setSort] = useState<TaskSort>('due_date');
  const [showCreate, setShowCreate] = useState(false);
  // Which control opened the create form (analytics: entry_form_opened.entry).
  const [createEntry, setCreateEntry] = useState<'empty_state' | 'header' | 'list_button'>('header');
  const [editingTask, setEditingTask] = useState<CalendarEvent | null>(null);
  // A COMPLETED task opens the detail instead. Its Edit (recurring tasks only;
  // a completed one-off is locked) hands off to `editingTask` below.
  // `deletingTask` is owned here (not by the detail modal) so the destructive
  // confirm replaces the detail rather than stacking on top of it, exactly as
  // CalendarPage does with EventDetailModal / DeleteEventDialog.
  const [viewingTask, setViewingTask] = useState<CalendarEvent | null>(null);
  const [deletingTask, setDeletingTask] = useState<CalendarEvent | null>(null);

  const { canEdit, members } = useCircle(circleId);
  const tasksQuery = useTasks(circleId, { status, sort });

  // ── Undo grace period (mirrors mobile OpenTasks) ──────────────────────────
  // Shared with the Overview "Open tasks" card via useTaskCompletion rather than
  // kept as a second copy: the hook owns the pending ids, their commit timers,
  // and the unmount / pagehide / visibilitychange flushes.
  const { pendingIds, handleComplete, handleUndo, handleHoldUndo, flushPending } =
    useTaskCompletion(circleId);

  const tasks = tasksQuery.data?.tasks ?? [];
  // The resolved care-recipient timezone + "today" come back on the response.
  const timezone = tasksQuery.data?.timezone ?? 'America/New_York';
  const today = tasksQuery.data?.today;

  const statusItems: MoreMenuItem[] = useMemo(
    () =>
      STATUS_OPTIONS.map((value) => ({
        id: value,
        label: t(`filter.status.${value}`),
        onSelect: () => setStatus(value),
      })),
    [t]
  );
  const sortItems: MoreMenuItem[] = useMemo(
    () =>
      SORT_OPTIONS.map((value) => ({
        id: value,
        label: t(`filter.sort.${value}`),
        onSelect: () => setSort(value),
      })),
    [t]
  );

  // Switching filters (status/sort) tears the list down — flush any in-flight
  // pending completions immediately so they aren't stranded off-screen.
  useEffect(() => {
    flushPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, sort]);

  const loadingSkeleton = (
    <ul className={`${careCardListGap} m-0 list-none p-0 px-5`} aria-busy="true">
      <li className="sr-only">{t('loading')}</li>
      {SKELETON_ROWS.map((row) => (
        <li key={row} className={`${careCardShell}`}>
          <div className="flex items-center gap-3">
            <Skeleton className="h-[22px] w-[22px] shrink-0 rounded-full" />
            <div className="flex-1">
              <Skeleton className="h-4 w-2/3 max-w-64" />
              <Skeleton className="mt-2 h-3 w-1/3 max-w-40" />
            </div>
            <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
          </div>
        </li>
      ))}
    </ul>
  );

  // The Start here block carries its own Add button, so the title-row Add hides while it shows (1.4.6).
  const startHereShowing =
    !tasksQuery.isLoading && !tasksQuery.isError && tasks.length === 0 && status === 'open';
  let body: ReactElement;
  if (tasksQuery.isLoading) {
    body = loadingSkeleton;
  } else if (tasksQuery.isError) {
    body = (
      <Card className="mx-5 text-center">
        <p className="m-0 font-medium text-ink">{t('errorTitle')}</p>
        <p className="m-0 mt-1 text-sm text-ink-3">{t('errorHint')}</p>
        <Button variant="ghost" className="mt-4" onClick={() => void tasksQuery.refetch()}>
          {t('common:retry')}
        </Button>
      </Card>
    );
  } else if (tasks.length === 0) {
    body = (
      <div className="px-5">
        {status === 'open' ? (
          <StartHere
            testId="tasks-start-here"
            surface="tasks"
            helpSlug="tasks"
            title={t('common:startHere.tasks.title')}
            body={t('common:startHere.tasks.body')}
            viewOnlyBody={t('common:startHere.tasks.viewBody')}
            viewOnly={!canEdit}
            examples={[{ title: t('common:startHere.tasks.exTitle'), meta: t('common:startHere.tasks.exMeta'), tone: 'moss' }]}
            cta={{
              label: t('empty.cta'),
              testId: 'tasks-empty-add',
              onClick: () => {
                setCreateEntry('empty_state');
                setShowCreate(true);
              },
            }}
          />
        ) : (
          <>
            <EmptyState tone="moss" icon="checkbox-outline" title={t(`empty.${status}`)} description={t(`empty.${status}Hint`)} />
            {/* Every other Care empty page links its help article; Tasks too (owner 2026-11-25: consistency). */}
            <div className="flex justify-center">
              <HowDoesThisWork slug="tasks" />
            </div>
          </>
        )}
      </div>
    );
  } else {
    // Only the first open row's Done is the filled primary; the rest are outline.
    const firstOpenId = tasks.find((x) => !x.completed_at && !pendingIds.has(x.id))?.id;
    body = (
      <>
      <ul className={`${careCardListGap} m-0 list-none p-0 px-5`}>
        {tasks.map((task) => (
          <TaskRow
            primaryAction={task.id === firstOpenId}
            key={task.id}
            task={task}
            timezone={timezone}
            today={today}
            canEdit={canEdit}
            members={members}
            onComplete={handleComplete}
            onUndo={handleUndo}
            onHoldUndo={handleHoldUndo}
            onEdit={setEditingTask}
            onViewDetails={setViewingTask}
            isPendingComplete={pendingIds.has(task.id)}
          />
        ))}
      </ul>
      {/* "Add task" AFTER the user's tasks (owner 2026-11-08, mobile parity), OUTLINE: the list
          leads, the header action is the other way in. Open only; Completed has the header. */}
      {canEdit && status === 'open' && (
        <div className="px-5 pt-4">
          <Button
            variant="outline"
            fullWidth
            leftIcon={<Icon name="add-outline" size="row" />}
            data-testid="tasks-add-task-bottom"
            offlineKind="change"
            onClick={() => {
              setCreateEntry('list_button');
              setShowCreate(true);
            }}
          >
            {t('addTask')}
          </Button>
        </div>
      )}
      </>
    );
  }

  return (
    <section className="mx-auto w-full max-w-5xl pb-8">
      <PageMasthead
        section={t('common:nav.tasks')}
        tone="moss"
        title={t('title')}
        subtitle={
          tasksQuery.isLoading || tasksQuery.isError ? HOLD : tasksSummary(t, tasks, { status, today })
        }
        rightAction={
          canEdit && !startHereShowing
            ? {
                name: 'add-outline',
                label: t('addTask'),
                onClick: () => {
                  setCreateEntry('header');
                  setShowCreate(true);
                },
                offlineKind: 'change',
              }
            : undefined
        }
      >
        <CareTabs />
      </PageMasthead>

      {/* Filters — labelled pills (spec §6.4), each a MoreMenu with a custom
          trigger so the current selection is always named rather than hidden
          behind a bare icon. */}
      <div className="flex gap-2 px-5 pb-4">
        <MoreMenu
          items={statusItems}
          align="left"
          renderTrigger={(p) => (
            <button
              {...p}
              type="button"
              // card-shell-ok: a MoreMenu trigger pill (rounded-full filter chip), not a card.
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-line bg-cream px-4 text-sm text-ink`}
            >
              {t('filter.statusPillLabel', { value: t(`filter.status.${status}`) })}
              <Icon name="chevron-down" size="inline" />
            </button>
          )}
        />
        {/* No sort pill once the list has answered empty: there is nothing to order (mobile parity, 2026-11-25). */}
        {!(tasksQuery.data && tasks.length === 0) && (
        <MoreMenu
          items={sortItems}
          align="left"
          renderTrigger={(p) => (
            <button
              {...p}
              type="button"
              // card-shell-ok: a MoreMenu trigger pill (rounded-full filter chip),
              // not a card — same reasoning as the status pill above.
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-line bg-cream px-4 text-sm text-ink`}
            >
              {t('filter.sortPillLabel', { value: t(`filter.sort.${sort}`) })}
              <Icon name="chevron-down" size="inline" />
            </button>
          )}
        />
        )}
      </div>

      {body}

      {showCreate && (
        <AddEventModal
          circleId={circleId}
          initialType="task"
          entry={createEntry}
          onClose={() => setShowCreate(false)}
        />
      )}

      {editingTask && (
        <AddEventModal
          circleId={circleId}
          event={editingTask}
          onClose={() => setEditingTask(null)}
        />
      )}

      {/* Read-only detail for a completed task — the SAME calendar detail
          modal a completed event opens from the Calendar page (mobile parity:
          one read-only record per event, not a task-specific twin of it). A
          view-only member gets it too — it writes nothing — just without
          Delete (EventDetailModal's footer falls back to the download-app CTA
          when !canEdit) and without the note composer (EventNotesPanel gates
          its own composer on canEdit). */}
      {viewingTask && (
        <EventDetailModal
          event={viewingTask}
          careRecipientTimezone={timezone}
          circleId={circleId}
          canEdit={canEdit}
          // Attributes "Completed by <name>" when the tasks response's
          // `completed_by_user` embed is absent — same fallback chain
          // CalendarPage wires in, and the two must agree (mirrors mobile).
          members={members}
          editActions={
            <EventDetailActions
              circleId={circleId}
              event={viewingTask}
              careRecipientTimezone={timezone}
              // A completed ONE-OFF task is locked: EventDetailActions hides
              // Edit for it. A completed RECURRING task keeps Edit (owner
              // decision 2026-10-10), which edits the whole SERIES — the form
              // saves to the root and hydrates from it, never from this
              // completed snapshot.
              onEdit={() => {
                setEditingTask(viewingTask);
                setViewingTask(null);
              }}
              onDelete={() => {
                setDeletingTask(viewingTask);
                setViewingTask(null);
              }}
              // Neither applies to a task (event_type !== 'medication'):
              // EventDetailActions only calls these from its medication-only
              // branches, which a task never reaches.
              onDiscontinue={() => {}}
              onConfirmDose={() => {}}
            />
          }
          onClose={() => setViewingTask(null)}
        />
      )}

      {deletingTask && (
        <DeleteEventDialog
          circleId={circleId}
          event={deletingTask}
          // Analytics surface. `medication_deleted` is emitted for medications
          // only and a task is never one, so there is nothing to attribute.
          surface={null}
          onClose={() => setDeletingTask(null)}
        />
      )}
    </section>
  );
}
