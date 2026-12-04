import type { CalendarEvent, CreateEventRequest } from '@/api/calendarEvents';
import {
  getMedicationGroupId,
  getSameDoseLinkedTimes,
  indexSeriesContent,
  type SameDoseLinkedTime,
} from '@/utils/medicationGrouping';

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

export interface LinkedEditQuestion {
  /** The medication's stored name, for "Ibuprofen is also taken at ...". */
  name: string;
  /** The opened time. */
  own: SameDoseLinkedTime;
  /** The other linked times with the same dose, in clock order. Never empty. */
  others: SameDoseLinkedTime[];
  /** What "all times" sends to each of the others. Never empty. */
  patch: LinkedEditPatch;
}

/** `null` = nothing to ask: no linked time with the same dose, nothing shared changed, or the roster is unknown. */
export function linkedEditQuestion(
  roster: readonly CalendarEvent[] | null | undefined,
  med: CalendarEvent,
  data: Partial<CreateEventRequest>,
  recipientToday: string
): LinkedEditQuestion | null {
  if (!roster || med.event_type !== 'medication' || med.as_needed) return null;
  const times = getSameDoseLinkedTimes(roster, med, recipientToday);
  const ownRootId = med.parent_event_id ?? med.id;
  const own = times?.find((x) => x.rootId === ownRootId);
  const others = times?.filter((x) => x.rootId !== ownRootId) ?? [];
  const stored = indexSeriesContent(roster).get(ownRootId);
  if (!own || !stored || others.length === 0) return null;

  const patch: LinkedEditPatch = {};
  const newName = data.medication_name?.trim();
  if (newName && newName !== own.name.trim()) {
    patch.title = newName;
    patch.medication_name = newName;
  }
  if (
    data.medication_dosage !== undefined &&
    (data.medication_dosage ?? '').trim() !== (stored.medication_dosage ?? '').trim()
  ) {
    patch.medication_dosage = data.medication_dosage;
  }
  for (const field of LINKED_REMINDER_FIELDS) {
    const next = data[field];
    const before = stored[field];
    if (typeof next === 'boolean' && typeof before === 'boolean' && next !== before) patch[field] = next;
  }
  return Object.keys(patch).length > 0 ? { name: own.name, own, others, patch } : null;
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
