import type { CalendarEvent, CreateEventRequest } from '@/api/calendarEvents';
import {
  getMedicationGroupId,
  getSameDoseLinkedTimes,
  indexSeriesContent,
  sameDosage,
  type SameDoseLinkedTime,
} from '@/utils/medicationGrouping';
import { endTodayFor, scheduleChangeOf, type ScheduleChange } from '@/utils/medicationScheduleChange';

/**
 * THE EDIT QUESTION (owner decision 2026-12-03, docs/medication-rules.md): the app asks, the customer decides.
 * Same file and rules on mobile (`mobile/src/utils/linkedMedicationEdit.ts`).
 *
 * Name, dose and reminder changes can go to the other linked times, and only the ones this save CHANGED.
 * 1.4.6 (owner 12-05, Edit medication V2): "All N times" also copies the bottle details (see
 * `sharedDetailChanges`). 1.4.6 H20: the REPEAT and END DATE are rows of the question too: "All" and "Only" go in ONE
 * schedule request (utils/medicationScheduleChange.ts), never one PATCH per time. The time, the START DATE, the pill
 * count and everything else stay on the opened time.
 */
export const LINKED_REMINDER_FIELDS = [
  'notifications_enabled',
  'reminder_at_due',
  'reminder_24h',
  'reminder_1h',
  'reminder_30m',
  'reminder_15m',
] as const;

/**
 * 1.4.6 (owner 12-05, Edit medication V2): "All N times" also copies the bottle details (photo, pharmacy,
 * prescriber, Rx number, instructions), ONLY the ones this save changed. See `sharedDetailChanges`.
 */
export const LINKED_DETAIL_FIELDS = [
  'description',
  'prescriber_name',
  'pharmacy_name',
  'pharmacy_phone',
  'rx_number',
] as const;

export type LinkedEditPatch = Pick<
  Partial<CreateEventRequest>,
  | 'title'
  | 'medication_name'
  | 'medication_dosage'
  | (typeof LINKED_REMINDER_FIELDS)[number]
  | (typeof LINKED_DETAIL_FIELDS)[number]
>;

/** The detail changes the question lists, one row each, in this order (13-change-sheet mockups). */
export const LINKED_DETAIL_ORDER = [
  'prescriber',
  'pharmacy',
  'pharmacyPhone',
  'rxNumber',
  'instructions',
  'photo',
] as const;
export type LinkedDetailField = (typeof LINKED_DETAIL_ORDER)[number];

/** One thing this save changed, as the question shows it ("Dose: 10 mg → 20 mg"). */
export interface LinkedEditChange {
  field: 'name' | 'dose' | 'repeat' | 'ends' | 'reminders' | LinkedDetailField;
}

/** One linked time as stored before this save (the roster row): where the question's old values come from. */
export interface LinkedTimeBefore {
  rootId: string;
  time: string | null;
  name: string;
  row: CalendarEvent;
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
  /** The same changes, as the question's "What changes" rows. Never empty. */
  changes: LinkedEditChange[];
  /** Whether any other time has a different dose than the opened time had (analytics: a boolean only). */
  doseDiffers: boolean;
  /** The opened time first, then the others in clock order. */
  before: LinkedTimeBefore[];
  /** 1.4.6: a new photo or a removed one, applied to each of the others by "All" (its own upload per time). */
  photo?: 'upload' | 'remove' | null;
  /** 1.4.6 H20: the repeat / end date change this save makes (sent by the schedule request, not in `patch`). */
  schedule: ScheduleChange | null;
}

/** 1.4.6: what else the question may carry (see `linkedEditQuestion`). */
export interface LinkedEditOptions {
  /**
   * Times pending Discontinue in this save: never asked about and never patched (they are being stopped), so
   * "All" counts only the times that stay.
   */
  exclude?: ReadonlySet<string> | readonly string[];
  /** The bottle-detail changes of this save (`sharedDetailChanges`). */
  details?: SharedDetailChanges | null;
}

/** The detail fields this save changed, and what "All" sends for them. */
export interface SharedDetailChanges {
  patch: Partial<Pick<CreateEventRequest, (typeof LINKED_DETAIL_FIELDS)[number]>>;
  fields: LinkedDetailField[];
  photo: 'upload' | 'remove' | null;
}

const norm = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const daysKey = (v: readonly number[] | null | undefined): string =>
  v && v.length > 0 ? [...v].sort((a, b) => a - b).join(',') : '';

/**
 * Did this save change the repeat or the end date against the stored series? Both are saved on the OPENED time
 * only, never copied to another time. An absent key means unchanged.
 */
export function openedScheduleChanges(
  data: Partial<CreateEventRequest>,
  stored: Pick<CalendarEvent, 'recurrence_rule' | 'recurrence_days' | 'recurrence_end_date'>
): { repeat: boolean; ends: boolean } {
  const ruleSent = data.recurrence_rule !== undefined;
  const daysSent = data.recurrence_days !== undefined;
  const ruleChanged = ruleSent && norm(data.recurrence_rule) !== norm(stored.recurrence_rule);
  const daysChanged =
    (ruleSent || daysSent) &&
    daysKey(daysSent ? data.recurrence_days : ruleChanged ? null : stored.recurrence_days) !==
      daysKey(stored.recurrence_days);
  return {
    repeat: ruleChanged || daysChanged,
    ends: data.recurrence_end_date !== undefined && norm(data.recurrence_end_date) !== norm(stored.recurrence_end_date),
  };
}

/**
 * Which bottle details THIS save changed, judged against the OPENED time's stored values
 * (`stored`: its series root; `storedDetails`: its hydrated prescription values, or null when they never loaded, in
 * which case the payload carries none of them). An absent key in `data` means unchanged.
 */
export function sharedDetailChanges(
  data: Partial<CreateEventRequest>,
  stored: Pick<CalendarEvent, 'description'>,
  storedDetails: Partial<Record<'prescriber_name' | 'pharmacy_name' | 'pharmacy_phone' | 'rx_number', string | null>> | null,
  photo: 'upload' | 'remove' | null = null
): SharedDetailChanges | null {
  const patch: SharedDetailChanges['patch'] = {};
  const fields: LinkedDetailField[] = [];
  if (photo) fields.push('photo');
  if (storedDetails) {
    const changed = (key: 'prescriber_name' | 'pharmacy_name' | 'pharmacy_phone' | 'rx_number'): boolean =>
      data[key] !== undefined && norm(data[key]) !== norm(storedDetails[key]);
    if (changed('pharmacy_name')) {
      patch.pharmacy_name = data.pharmacy_name ?? null;
      fields.push('pharmacy');
    }
    if (changed('pharmacy_phone')) {
      patch.pharmacy_phone = data.pharmacy_phone ?? null;
      fields.push('pharmacyPhone');
    }
    if (changed('prescriber_name')) {
      patch.prescriber_name = data.prescriber_name ?? null;
      fields.push('prescriber');
    }
    if (changed('rx_number')) {
      patch.rx_number = data.rx_number ?? null;
      fields.push('rxNumber');
    }
  }
  if (data.description !== undefined && norm(data.description) !== norm(stored.description)) {
    patch.description = data.description ?? null;
    fields.push('instructions');
  }
  if (fields.length === 0) return null;
  return {
    patch,
    fields: LINKED_DETAIL_ORDER.filter((f) => fields.includes(f)),
    photo,
  };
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
  recipientToday: string,
  options: LinkedEditOptions = {}
): LinkedEditQuestion | null {
  if (!roster || med.event_type !== 'medication' || med.as_needed) return null;
  const times = getSameDoseLinkedTimes(roster, med, recipientToday, { anyDose: true });
  const ownRootId = med.parent_event_id ?? med.id;
  const own = times?.find((x) => x.rootId === ownRootId);
  const excluded = new Set(options.exclude ?? []);
  const others = times?.filter((x) => x.rootId !== ownRootId && !excluded.has(x.rootId)) ?? [];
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
    changes.push({ field: 'name' });
  }
  if (data.medication_dosage !== undefined && (data.medication_dosage ?? '').trim() !== storedDose) {
    patch.medication_dosage = data.medication_dosage;
    changes.push({ field: 'dose' });
  }
  const schedule = scheduleChangeOf(stored, data, { endToday: endTodayFor(med, recipientToday) });
  if (schedule?.repeatChanged) changes.push({ field: 'repeat' });
  if (schedule?.endChanged) changes.push({ field: 'ends' });
  let remindersChanged = false;
  for (const field of LINKED_REMINDER_FIELDS) {
    const next = data[field];
    const before = stored[field];
    if (typeof next === 'boolean' && typeof before === 'boolean' && next !== before) {
      patch[field] = next;
      remindersChanged = true;
    }
  }
  if (remindersChanged) changes.push({ field: 'reminders' });
  const details = options.details ?? null;
  if (details) {
    Object.assign(patch, details.patch);
    for (const field of details.fields) changes.push({ field });
  }
  if (changes.length === 0) return null;
  return {
    name: own.name,
    own,
    others,
    patch,
    changes,
    doseDiffers: others.some((x) => !sameDosage(doseOf(x.rootId), storedDose)),
    before: [own, ...others].map((x) => ({
      rootId: x.rootId,
      time: x.time,
      name: x.name,
      row: content.get(x.rootId) as CalendarEvent,
    })),
    photo: details?.photo ?? null,
    schedule,
  };
}

/**
 * Whether this save changes something a linked time could share (name, dose or a reminder), judged on the
 * OPENED row alone, so it works when the roster cannot be read. Used only to decide if an unreadable roster must
 * stop the save ("the app asks": a save that could reach other times is never sent as "this time alone" silently).
 */
export function linkedEditCouldShare(med: CalendarEvent, data: Partial<CreateEventRequest>, endToday?: string): boolean {
  if (med.event_type !== 'medication' || med.as_needed) return false;
  if (scheduleChangeOf(med, data, { endToday: endTodayFor(med, endToday) }) !== null) return true;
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

// ─────────────────────────────────────────────────────────────────────────────
// THE SHEET (owner approval 2026-12-06, docs/mocks-146/edit-times-v5/). Mobile `linkedSheetTitle`, `linkedTimeline`,
// `linkedOnlyLine`. Words only: which times get the answer, and what is sent, are unchanged.
// ─────────────────────────────────────────────────────────────────────────────

type SheetT = (key: string, options?: Record<string, unknown>) => string;

/** The title word of a changed field ("dose", "name", ...). Literal keys so the translation audit sees every one. */
function titleWord(t: SheetT, field: LinkedEditChange['field']): string {
  switch (field) {
    case 'name':
      return t('linkedEdit.titleWord.name');
    case 'dose':
      return t('linkedEdit.titleWord.dose');
    case 'repeat':
      return t('linkedEdit.titleWord.repeat');
    case 'ends':
      return t('linkedEdit.titleWord.ends');
    case 'reminders':
      return t('linkedEdit.titleWord.reminders');
    case 'prescriber':
      return t('linkedEdit.titleWord.prescriber');
    case 'pharmacy':
      return t('linkedEdit.titleWord.pharmacy');
    case 'pharmacyPhone':
      return t('linkedEdit.titleWord.pharmacyPhone');
    case 'rxNumber':
      return t('linkedEdit.titleWord.rxNumber');
    case 'instructions':
      return t('linkedEdit.titleWord.instructions');
    case 'photo':
      return t('linkedEdit.titleWord.photo');
  }
}

/** "Apply the dose change to both times?" for ONE changed field; "Apply these changes to all 3 times?" for several. */
export function linkedSheetTitle(t: SheetT, question: Pick<LinkedEditQuestion, 'changes' | 'others'>): string {
  const total = question.others.length + 1;
  if (question.changes.length === 1) {
    const field = titleWord(t, question.changes[0].field);
    return total === 2 ? t('linkedEdit.titleBothField', { field }) : t('linkedEdit.titleAllField', { field, total });
  }
  return total === 2 ? t('linkedEdit.titleBothMany') : t('linkedEdit.titleAllMany', { total });
}

/** The time this save moves the OPENED time to (`HH:MM`), or `null` when the time is not changed. */
export function linkedNewOwnTime(ownTime: string | null, data: Partial<CreateEventRequest>): string | null {
  const next = data.scheduled_time;
  if (!next || next.slice(0, 5) === (ownTime ?? '').slice(0, 5)) return null;
  return next.slice(0, 5);
}

/** One row of the "Times" timeline. `from` is the opened time's old time, struck through, when the time changed. */
export interface LinkedTimelineItem {
  rootId: string;
  label: string;
  from?: string;
  /** The opened time ("this one"). */
  mine: boolean;
}

/**
 * The "Times" timeline: one row per linked time in clock order, the time only. Only the opened time's row differs,
 * and only when its time changed: old time struck through, then the new one, with "this one".
 */
export function linkedTimeline(
  question: Pick<LinkedEditQuestion, 'own' | 'others'>,
  clock: (x: { time: string | null; name: string }) => string,
  newOwnTime: string | null
): LinkedTimelineItem[] {
  const all = [question.own, ...question.others].sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
  return all.map((x): LinkedTimelineItem => {
    const mine = x.rootId === question.own.rootId;
    if (!mine) return { rootId: x.rootId, label: clock(x), mine };
    return newOwnTime
      ? { rootId: x.rootId, label: clock({ time: newOwnTime, name: '' }), from: clock(x), mine }
      : { rootId: x.rootId, label: clock(x), mine };
  });
}

/**
 * The sheet's one short line, under the timeline: "Time changes only the time you edited." ONLY when the time
 * changed. A repeat or end-date change saved on the opened time alone (no schedule request) keeps its own line first.
 */
export function linkedOnlyLine(t: SheetT, timeChanged: boolean, ownClock: string, repeatOpenedOnly: boolean): string {
  return [
    repeatOpenedOnly ? t('linkedEdit.repeatOpenedOnly', { time: ownClock }) : '',
    timeChanged ? t('linkedEdit.timeOnlyEdited') : '',
  ]
    .filter(Boolean)
    .join(' ');
}

