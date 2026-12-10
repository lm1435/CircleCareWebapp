import {
  scheduleFailureOf,
  scheduleRequestBody,
  type ScheduleAnswer,
  type ScheduleChange,
  type ScheduleFailure,
  type ScheduleRequestBody,
  type ScheduleScope,
} from './medicationScheduleChange';

/**
 * 1.4.6 H20: THE SAVE ORDER of "Edit medication" (docs/prep-146/medication-history-build.md S8). Same file on web
 * (`webapp/src/utils/medicationEditSave.ts`); the screens only build the plan and pass the calls.
 *
 *   1 reactivate  2 discontinue  3 add times  4 schedule (repeat + end date, ONE request, atomic for every time)
 *   5 name / dose / details (the opened time's PATCH, "All"'s patches, a re-added time's changes)  6 photo of added times
 *
 * It is a fixed order of idempotent steps, NOT one transaction. A step that fails (after trying every one of its
 * items) STOPS the order: nothing after it is sent. The screen's `onFail` asks the customer (the standard save
 * error with Retry); Retry runs THAT step again, skipping what already went through, and never repeats an earlier
 * step. Cancel (or a refusal that Retry cannot fix) ends the save where it stopped.
 *
 * The schedule request is the ONLY writer of the repeat, the end date and the days: no PATCH in this file carries
 * them when a schedule request is used (`openedPatch` is built without them by the screen).
 */

export type EditSaveStepId =
  | 'reactivate'
  | 'discontinue'
  | 'create'
  | 'schedule'
  | 'details'
  | 'added_photo';

export interface EditSaveRow {
  rootId: string;
  /** `HH:MM` (for the error message), or null. */
  clock: string | null;
}

export interface EditSavePlan {
  circleId: string;
  /** The opened time's series root. */
  openedRootId: string;
  /** Discontinued times brought back: status first, then (step 5) their own changes. */
  reactivate: (EditSaveRow & { patch: Record<string, unknown> | null })[];
  discontinue: EditSaveRow[];
  /** New times, `HH:MM`. The screen builds each body (its own Idempotency-Key slot). */
  create: string[];
  /** null = no schedule request (no repeat or end change, or one that cannot use it). */
  schedule: {
    change: ScheduleChange;
    scope: ScheduleScope;
    /** The other live linked times that STAY (not pending stops), for "All". */
    stayingIds: readonly string[];
  } | null;
  /** The other times "All" patches (name, dose, reminders, details), with their photo change. */
  others: { rootId: string; clock: string | null; patch: Record<string, unknown> | null; photo: 'upload' | 'remove' | null }[];
  /** The medication has a photo that added times get (a new one, or the stored one copied). */
  addedPhoto: boolean;
  /** The photo was changed on this save: a re-added time gets it too. */
  photoChanged: boolean;
}

export interface EditSaveDeps {
  setStatus(rootId: string, discontinued: boolean): Promise<unknown>;
  createTime(clock: string): Promise<{ id?: string | null } | null | undefined>;
  /** The live row of this link at `clock` (a create whose answer was lost), read FRESH; null = none. */
  findLiveTime(clock: string): Promise<string | null>;
  patchEvent(rootId: string, patch: Record<string, unknown>): Promise<unknown>;
  /** The opened time's own PATCH (name, dose, details, time, start day...), WITHOUT repeat, days or end date. */
  patchOpened(): Promise<unknown>;
  schedule(body: ScheduleRequestBody): Promise<ScheduleAnswer>;
  uploadPhoto(rootId: string): Promise<unknown>;
  removePhoto(rootId: string): Promise<unknown>;
  /** The medication's photo onto an added time's own row (a new file, or the stored one copied). */
  photoToAdded(rootId: string): Promise<unknown>;
}

export interface EditSaveUi {
  /** A step failed: the standard save error with Retry. true = run that step again; false = stop here. */
  onFail(step: EditSaveStepId, items: string[], err: unknown): Promise<boolean>;
}

export interface EditSaveResult {
  /** Every step went through. */
  completed: boolean;
  /** The step the order stopped at, or null. */
  stoppedAt: EditSaveStepId | null;
  /** Why the schedule step stopped, when it did (`link_changed` = redraw the sheet from fresh data). */
  scheduleFailure: ScheduleFailure | null;
  /** The schedule answer, when the request went through. */
  answer: ScheduleAnswer | null;
  discontinued: number;
  /** New rows created plus times reactivated. */
  added: number;
  reactivated: number;
  /** Rows an added time was written to (for the photo and the cap). */
  addedRootIds: string[];
  /** The steps that ran, in order (tests and the failure analytics). */
  ran: EditSaveStepId[];
}

class StepFailed extends Error {
  constructor(
    readonly items: string[],
    readonly cause: unknown
  ) {
    super('step failed');
  }
}

/** A failure Retry cannot fix: the order stops without asking. */
class StepRefused extends Error {
  constructor(readonly failure: ScheduleFailure) {
    super('step refused');
  }
}

const label = (row: { rootId: string; clock: string | null }) => row.clock ?? row.rootId;

export async function runEditSave(
  plan: EditSavePlan,
  deps: EditSaveDeps,
  ui: EditSaveUi
): Promise<EditSaveResult> {
  const result: EditSaveResult = {
    completed: false,
    stoppedAt: null,
    scheduleFailure: null,
    answer: null,
    discontinued: 0,
    added: 0,
    reactivated: 0,
    addedRootIds: [],
    ran: [],
  };
  // What already went through, kept across a step's Retry (never repeated).
  const reactivatedDone = new Set<string>();
  const stoppedDone = new Set<string>();
  const createdByClock = new Map<string, string>();
  const detailsDone = new Set<string>();
  const photoDone = new Set<string>();
  let scheduleBody: ScheduleRequestBody | null = null;
  let scheduleFingerprint = '';

  /** Runs `items` one by one; every item is tried, then one failure carries the ones that did not go through. */
  async function each<T>(
    items: readonly T[],
    name: (item: T) => string,
    run: (item: T) => Promise<void>
  ): Promise<void> {
    const failed: string[] = [];
    let first: unknown;
    for (const item of items) {
      try {
        await run(item);
      } catch (err) {
        if (first === undefined) first = err;
        failed.push(name(item));
      }
    }
    if (failed.length > 0) throw new StepFailed(failed, first);
  }

  const steps: { id: EditSaveStepId; run: () => Promise<void> }[] = [];

  steps.push({
    id: 'reactivate',
    run: () =>
      each(plan.reactivate, label, async (row) => {
        if (reactivatedDone.has(row.rootId)) return;
        await deps.setStatus(row.rootId, false);
        reactivatedDone.add(row.rootId);
        result.reactivated += 1;
        result.added += 1;
      }),
  });

  steps.push({
    id: 'discontinue',
    run: () =>
      each(plan.discontinue, label, async (row) => {
        if (stoppedDone.has(row.rootId)) return;
        await deps.setStatus(row.rootId, true);
        stoppedDone.add(row.rootId);
        result.discontinued += 1;
      }),
  });

  steps.push({
    id: 'create',
    run: () =>
      each(
        plan.create,
        (clock) => clock,
        async (clock) => {
          if (createdByClock.has(clock)) return;
          // A retry first looks for the row a lost answer may have saved: never a second row.
          const live = result.ran.filter((s) => s === 'create').length > 1 ? await deps.findLiveTime(clock) : null;
          if (live) {
            createdByClock.set(clock, live);
            result.addedRootIds.push(live);
            result.added += 1;
            return;
          }
          const created = await deps.createTime(clock);
          const id = created?.id ?? (await deps.findLiveTime(clock));
          if (!id) throw new Error('created time has no id');
          createdByClock.set(clock, id);
          result.addedRootIds.push(id);
          result.added += 1;
        }
      ),
  });

  if (plan.schedule) {
    const { change, scope, stayingIds } = plan.schedule;
    steps.push({
      id: 'schedule',
      run: async () => {
        // "All" names every live linked time the request will find: the opened one, the ones that stay, and the
        // times this save brought back or added (steps 1 and 3 ran first). "Only" names the opened time.
        const ids =
          scope === 'link'
            ? [plan.openedRootId, ...stayingIds, ...reactivatedDone, ...createdByClock.values()]
            : [plan.openedRootId];
        const next = scheduleRequestBody(change, scope, ids);
        const fingerprint = JSON.stringify(next);
        // The SAME request object while the body is unchanged: its Idempotency-Key follows a Retry.
        if (!scheduleBody || fingerprint !== scheduleFingerprint) {
          scheduleBody = next;
          scheduleFingerprint = fingerprint;
        }
        try {
          result.answer = await deps.schedule(scheduleBody);
        } catch (err) {
          const failure = scheduleFailureOf(err);
          if (failure !== 'retry') throw new StepRefused(failure);
          throw new StepFailed([], err);
        }
      },
    });
  }

  steps.push({
    id: 'details',
    run: async () => {
      // The opened time first, then every other time "All" changes, then the times brought back.
      if (!detailsDone.has(plan.openedRootId)) {
        try {
          await deps.patchOpened();
        } catch (err) {
          throw new StepFailed([plan.openedRootId], err);
        }
        detailsDone.add(plan.openedRootId);
      }
      await each(plan.others, label, async (other) => {
        if (detailsDone.has(other.rootId)) return;
        if (other.patch && Object.keys(other.patch).length > 0) await deps.patchEvent(other.rootId, other.patch);
        if (other.photo === 'upload') await deps.uploadPhoto(other.rootId);
        if (other.photo === 'remove') await deps.removePhoto(other.rootId);
        detailsDone.add(other.rootId);
      });
      await each(plan.reactivate, label, async (row) => {
        if (detailsDone.has(row.rootId)) return;
        if (row.patch && Object.keys(row.patch).length > 0) await deps.patchEvent(row.rootId, row.patch);
        detailsDone.add(row.rootId);
      });
    },
  });

  if (plan.addedPhoto) {
    steps.push({
      id: 'added_photo',
      run: () => {
        const rows = [
          ...createdByClock.entries(),
          ...(plan.photoChanged ? plan.reactivate.map((r) => [r.clock ?? r.rootId, r.rootId] as const) : []),
        ];
        return each(rows, ([clock]) => clock, async ([, rootId]) => {
          if (photoDone.has(rootId)) return;
          await deps.photoToAdded(rootId);
          photoDone.add(rootId);
        });
      },
    });
  }

  for (const step of steps) {
    for (;;) {
      result.ran.push(step.id);
      try {
        await step.run();
        break;
      } catch (err) {
        if (err instanceof StepRefused) {
          result.stoppedAt = step.id;
          result.scheduleFailure = err.failure;
          return result;
        }
        const failed = err instanceof StepFailed ? err : new StepFailed([], err);
        if (step.id === 'schedule') result.scheduleFailure = 'retry';
        const retry = await ui.onFail(step.id, failed.items, failed.cause);
        if (!retry) {
          result.stoppedAt = step.id;
          return result;
        }
      }
    }
  }
  result.completed = true;
  return result;
}
