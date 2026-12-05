import type { CalendarEvent, CreateEventRequest } from '@/api/calendarEvents';
import {
  getMedicationGroupId,
  getSameDoseLinkedTimes,
  indexSeriesContent,
  sameDosage,
  type SameDoseLinkedTime,
} from '@/utils/medicationGrouping';
import { noBreakTime } from '@/utils/medicationLinkCopy';

/**
 * THE EDIT QUESTION (owner decision 2026-12-03, docs/medication-rules.md): the app asks, the customer decides.
 * Same file and rules on mobile (`mobile/src/utils/linkedMedicationEdit.ts`).
 *
 * Only name, dose and reminder changes can go to the other linked times, and only the ones this save CHANGED.
 * Time, dates, repeat, notes, pill count and everything else stay on the opened time.
 */
export const LINKED_REMINDER_FIELDS = [
  'notifications_enabled',
  'reminder_at_due',
  'reminder_24h',
  'reminder_1h',
  'reminder_30m',
  'reminder_15m',
] as const;

export type LinkedEditPatch = Pick<
  Partial<CreateEventRequest>,
  'title' | 'medication_name' | 'medication_dosage' | (typeof LINKED_REMINDER_FIELDS)[number]
>;

/** One thing this save changed, as the question shows it ("Dose: 10 mg → 20 mg"). */
export interface LinkedEditChange {
  field: 'name' | 'dose' | 'reminders';
  /** Name and dose only: the opened time's stored value and the new one ('' = blank dose). */
  from?: string;
  to?: string;
  /** Name and dose only: the OTHER times whose current value is not the opened time's old value. */
  differing: { time: string | null; name: string; value: string }[];
}

export interface LinkedEditQuestion {
  /** The medication's stored name, for "Ibuprofen is also taken at ...". */
  name: string;
  /** The opened time. */
  own: SameDoseLinkedTime;
  /** The other linked times (any dose, same state) in clock order. Never empty. */
  others: SameDoseLinkedTime[];
  /** What "all times" sends to each of the others: only the fields this save changed. Never empty. */
  patch: LinkedEditPatch;
  /** The same changes, for the body of the question. Never empty. */
  changes: LinkedEditChange[];
  /** Whether any other time has a different dose than the opened time had (analytics: a boolean only). */
  doseDiffers: boolean;
  /** Every linked time's CURRENT dose: the opened time first, then the others in clock order ('' = blank). */
  dosesNow: { time: string | null; name: string; value: string }[];
}

/**
 * THE EDIT QUESTION (owner decision 2026-12-04): linked = saved in one form, WHATEVER ITS DOSE, same state, not
 * as-needed. "Both/All" copies only what this save changed, judged against the OPENED time's stored values.
 *
 * `null` = nothing to ask: no other linked time, nothing shared changed, or the roster is unknown.
 */
export function linkedEditQuestion(
  roster: readonly CalendarEvent[] | null | undefined,
  med: CalendarEvent,
  data: Partial<CreateEventRequest>,
  recipientToday: string
): LinkedEditQuestion | null {
  if (!roster || med.event_type !== 'medication' || med.as_needed) return null;
  const times = getSameDoseLinkedTimes(roster, med, recipientToday, { anyDose: true });
  const ownRootId = med.parent_event_id ?? med.id;
  const own = times?.find((x) => x.rootId === ownRootId);
  const others = times?.filter((x) => x.rootId !== ownRootId) ?? [];
  const content = indexSeriesContent(roster);
  const stored = content.get(ownRootId);
  if (!own || !stored || others.length === 0) return null;
  const doseOf = (rootId: string) => (content.get(rootId)?.medication_dosage ?? '').trim();
  const storedDose = (stored.medication_dosage ?? '').trim();

  const patch: LinkedEditPatch = {};
  const changes: LinkedEditChange[] = [];
  const newName = data.medication_name?.trim();
  if (newName && newName !== own.name.trim()) {
    patch.title = newName;
    patch.medication_name = newName;
    changes.push({
      field: 'name',
      from: own.name.trim(),
      to: newName,
      differing: others
        .filter((x) => x.name.trim() !== own.name.trim())
        .map((x) => ({ time: x.time, name: x.name, value: x.name.trim() })),
    });
  }
  if (data.medication_dosage !== undefined && (data.medication_dosage ?? '').trim() !== storedDose) {
    patch.medication_dosage = data.medication_dosage;
    changes.push({
      field: 'dose',
      from: storedDose,
      to: (data.medication_dosage ?? '').trim(),
      differing: others
        .filter((x) => !sameDosage(doseOf(x.rootId), storedDose))
        .map((x) => ({ time: x.time, name: x.name, value: doseOf(x.rootId) })),
    });
  }
  let remindersChanged = false;
  for (const field of LINKED_REMINDER_FIELDS) {
    const next = data[field];
    const before = stored[field];
    if (typeof next === 'boolean' && typeof before === 'boolean' && next !== before) {
      patch[field] = next;
      remindersChanged = true;
    }
  }
  if (remindersChanged) changes.push({ field: 'reminders', differing: [] });
  if (changes.length === 0) return null;
  return {
    name: own.name,
    own,
    others,
    patch,
    changes,
    doseDiffers: others.some((x) => !sameDosage(doseOf(x.rootId), storedDose)),
    dosesNow: [own, ...others].map((x) => ({ time: x.time, name: x.name, value: doseOf(x.rootId) })),
  };
}

/** The i18n `t` as the question body needs it (callers pass their own `t`). */
export type LinkedEditT = (key: string, options?: Record<string, unknown>) => string;

/**
 * The change lines of the question: one per change ("Dose: 10 mg → 20 mg (12:00 PM has 5 mg now)").
 * Newline-separated plain text; the times themselves are drawn under it (`LinkedTimes`).
 * `formatClock` formats a time like the dialog does; a time never splits across lines.
 */
export function linkedEditBody(
  question: LinkedEditQuestion,
  t: LinkedEditT,
  formatClock: (x: { time: string | null; name: string }) => string
): string {
  const clock = (x: { time: string | null; name: string }) =>
    x.time ? noBreakTime(formatClock(x)) : formatClock(x);
  const blank = (v: string) => (v ? v : t('linkedEdit.noDose'));
  const lines = question.changes.map((change) => {
    if (change.field === 'reminders') return t('linkedEdit.changeReminders');
    const isDose = change.field === 'dose';
    const shown = (v: string) => (isDose ? blank(v) : v);
    const values = { from: shown(change.from ?? ''), to: shown(change.to ?? '') };
    const line = isDose ? t('linkedEdit.changeDose', values) : t('linkedEdit.changeName', values);
    if (change.differing.length === 0) return line;
    const has = change.differing
      .map((x) => t('linkedEdit.hasNow', { time: clock(x), value: shown(x.value) }))
      .join('; ');
    return `${line} (${has})`;
  });
  // Owner 2026-12-04: doses differ and this save did not touch the dose: show every time's dose before "Both".
  if (question.doseDiffers && !question.changes.some((c) => c.field === 'dose')) {
    const list = question.dosesNow.map((x) => `${clock(x)} ${blank(x.value)}`).join(', ');
    lines.push(t('linkedEdit.doseStays', { list }));
  }
  return lines.join('\n');
}

/**
 * Whether this save changes something a linked time could share (name, dose or a reminder), judged on the
 * OPENED row alone, so it works when the roster cannot be read. Used only to decide if an unreadable roster must
 * stop the save ("the app asks": a save that could reach other times is never sent as "this time alone" silently).
 */
export function linkedEditCouldShare(med: CalendarEvent, data: Partial<CreateEventRequest>): boolean {
  if (med.event_type !== 'medication' || med.as_needed) return false;
  const newName = data.medication_name?.trim();
  if (newName && newName !== (med.medication_name || med.title || '').trim()) return true;
  if (data.medication_dosage !== undefined && (data.medication_dosage ?? '').trim() !== (med.medication_dosage ?? '').trim()) {
    return true;
  }
  return LINKED_REMINDER_FIELDS.some((field) => {
    const next = data[field];
    const before = med[field];
    return typeof next === 'boolean' && typeof before === 'boolean' && next !== before;
  });
}

/** Sends `patch` to each time in turn; returns the ones that did NOT save (never throws). */
export async function applyToLinkedTimes(
  others: readonly SameDoseLinkedTime[],
  send: (rootId: string) => Promise<unknown>
): Promise<SameDoseLinkedTime[]> {
  const failed: SameDoseLinkedTime[] = [];
  for (const other of others) {
    try {
      await send(other.rootId);
    } catch {
      failed.push(other);
    }
  }
  return failed;
}

// ─────────────────────────────────────────────────────────────────────────────
// DISCONTINUE, REACTIVATE, DELETE (owner decisions 2026-12-03, docs/medication-rules.md)
// ─────────────────────────────────────────────────────────────────────────────

export type LinkedAction = 'discontinue' | 'reactivate' | 'delete';

export interface LinkedActionFacts {
  /** The opened time's stored name. */
  name: string;
  /** The opened time. */
  own: SameDoseLinkedTime;
  /** Linked times with the same dose and in the same state: what "All" adds. Empty = no question. */
  others: SameDoseLinkedTime[];
  /** The link's main row (it holds the pill count; deleting it on the server removes EVERY linked time). */
  groupId: string;
  /** Every series root of the link in the roster: any dose, any state. */
  groupRootIds: string[];
}

/** `null` = the roster is unknown or does not hold this medication: the caller must not guess. */
export function linkedActionFacts(
  roster: readonly CalendarEvent[] | null | undefined,
  med: CalendarEvent,
  recipientToday: string
): LinkedActionFacts | null {
  if (!roster || med.event_type !== 'medication') return null;
  const times = getSameDoseLinkedTimes(roster, med, recipientToday);
  const ownRootId = med.parent_event_id ?? med.id;
  const own = times?.find((x) => x.rootId === ownRootId);
  if (!times || !own) return null;
  const seriesContent = indexSeriesContent(roster);
  const groupId = getMedicationGroupId(seriesContent.get(ownRootId) ?? med, seriesContent);
  const groupRootIds = [...seriesContent.entries()]
    .filter(([, s]) => s.event_type === 'medication' && getMedicationGroupId(s, seriesContent) === groupId)
    .map(([rootId]) => rootId);
  return {
    name: own.name,
    own,
    others: times.filter((x) => x.rootId !== ownRootId),
    groupId,
    groupRootIds,
  };
}

export interface LinkedRequest {
  rootId: string;
  time: string | null;
  name: string;
  /** `delete` = DELETE the series; the others = medication-status with `scope: 'series'`. */
  kind: LinkedAction;
}

export interface LinkedPlan {
  requests: LinkedRequest[];
  /**
   * Delete only: the main time, chosen but DISCONTINUED instead of deleted, because other linked times stay
   * (deleting the main row on the server removes every linked time). The dialog says it moves to Inactive.
   */
  mainKept: SameDoseLinkedTime | null;
}

/** The normal per-row requests for one choice. "Only" never breaks the link. */
export function planLinkedRequests(
  action: LinkedAction,
  facts: LinkedActionFacts,
  choice: 'all' | 'one'
): LinkedPlan {
  const chosen = choice === 'all' ? [facts.own, ...facts.others] : [facts.own];
  const asRequest = (x: SameDoseLinkedTime, kind: LinkedAction): LinkedRequest => ({
    rootId: x.rootId,
    time: x.time,
    name: x.name,
    kind,
  });
  if (action !== 'delete') return { requests: chosen.map((x) => asRequest(x, action)), mainKept: null };

  const main = chosen.find((x) => x.rootId === facts.groupId) ?? null;
  const chosenIds = new Set(chosen.map((x) => x.rootId));
  // Every linked time is going: one DELETE on the main row takes them all (as live does today).
  if (main && facts.groupRootIds.every((id) => chosenIds.has(id))) {
    return { requests: [asRequest(main, 'delete')], mainKept: null };
  }
  const requests = chosen.filter((x) => x !== main).map((x) => asRequest(x, 'delete'));
  if (main) requests.push(asRequest(main, 'discontinue'));
  return { requests, mainKept: main };
}

/** Sends each request in turn; returns the ones that did NOT go through (never throws). */
export async function runLinkedRequests(
  requests: readonly LinkedRequest[],
  send: (request: LinkedRequest) => Promise<unknown>
): Promise<LinkedRequest[]> {
  const failed: LinkedRequest[] = [];
  for (const request of requests) {
    try {
      await send(request);
    } catch {
      failed.push(request);
    }
  }
  return failed;
}
