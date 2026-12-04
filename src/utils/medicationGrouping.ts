import type { CalendarEvent } from '@/api/calendarEvents';
import { getDateInTimezone } from '@/utils/timezone';

// PORT of mobile/src/utils/medicationGrouping.ts (verbatim semantics). The web
// Medications page and DiscontinueMedDialog group/act on medications with these
// exact keys so mobile and web always agree on what "one medication" is.

/**
 * WHAT IS ONE MEDICATION (owner decision 2026-12-02): THE LINK, not the name.
 *
 * One medication = the dose times added TOGETHER in one form. Each time is its
 * own series root; the extra times point at the first one through
 * `refill_group_id`, and the backend stamps every row of every such series with
 * the computed `medication_group_id`. Medications added SEPARATELY are
 * independent, even at the same name and dose. Every surface that folds dose
 * rows into "a medication" keys on `getMedicationGroupId` below.
 *
 * NOTHING groups, hides or acts by name + dose any more (owner decision
 * 2026-12-02): the old `getMedKey` / `getRosterMedKey` name + dose keys are
 * gone, and a stopped medication is always listed under Inactive, even beside
 * an active one of the same name and dose.
 */

/**
 * Each series' CURRENT content, keyed by series-root id: the root row when it
 * is in the pool, otherwise one of its virtual instances.
 *
 * A recurring-med edit updates only the parent; already-materialized children
 * keep their point-in-time content (deliberate — see the edit-history rule).
 * Keyed on their own dosage, those children split off into a ghost card after
 * a dosage edit ("10" beside "10mg · Daily", both Active). The root is not
 * always loaded — the roster's default window starts 15 days back, so a med
 * started earlier arrives WITHOUT its root — but virtual instances are
 * generated from the parent and carry its current content, so they stand in.
 */
export function indexSeriesContent(
  events: readonly CalendarEvent[]
): Map<string, CalendarEvent> {
  const index = new Map<string, CalendarEvent>();
  for (const e of events) {
    if (!e.parent_event_id) index.set(e.id, e);
  }
  for (const e of events) {
    if (e.is_virtual && e.parent_event_id && !index.has(e.parent_event_id)) {
      index.set(e.parent_event_id, e);
    }
  }
  return index;
}

const getSeriesRootId = (e: { id: string; parent_event_id?: string | null }): string =>
  e.parent_event_id ?? e.id;

/** The fields the link resolution reads; every `CalendarEvent` satisfies it. */
export type MedicationLinkRow = Pick<CalendarEvent, 'id'> & {
  parent_event_id?: string | null;
  medication_group_id?: string | null;
  refill_group_id?: string | null;
};

/**
 * The LINK GROUP of a medication row: which medication this dose time belongs to.
 *
 *   1. the row's own `medication_group_id` (current backend, every row);
 *   2. its series' (root, else a virtual stand-in; see `indexSeriesContent`):
 *      an occurrence the backend could not stamp still joins its medication;
 *   3. OLD BACKEND (no `medication_group_id`): the series root's
 *      `refill_group_id`, else the root's own id. A row never falls back to its
 *      OWN id while it has a parent, so a child or virtual instance that arrives
 *      before its root cannot open a second entry.
 *
 * Never name + dose: two medications added separately must not merge.
 */
export function getMedicationGroupId(
  event: MedicationLinkRow,
  seriesContent?: ReadonlyMap<string, MedicationLinkRow>
): string {
  if (event.medication_group_id) return event.medication_group_id;
  const rootId = getSeriesRootId(event);
  const series = seriesContent?.get(rootId);
  return series?.medication_group_id ?? series?.refill_group_id ?? event.refill_group_id ?? rootId;
}

/** `HH:MM` of a stored `HH:MM[:SS]` time, so `08:00` and `08:00:00` are one time. */
const clockKey = (time: string): string => {
  const m = /^(\d{1,2}):(\d{2})/.exec(time.trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : time;
};

/** Distinct dose times in clock order (00:00 first), one entry per `HH:MM`. */
export function sortDoseTimes(times: Iterable<string>): string[] {
  const byClock = new Map<string, string>();
  for (const time of times) {
    if (!time) continue;
    const key = clockKey(time);
    if (!byClock.has(key)) byClock.set(key, time);
  }
  return [...byClock.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, t]) => t);
}

/** `times` without `ownTime` (compared as `HH:MM`), in clock order. */
export function otherDoseTimes(
  times: Iterable<string>,
  ownTime: string | null | undefined
): string[] {
  const own = ownTime ? clockKey(ownTime) : null;
  return sortDoseTimes(times).filter((time) => clockKey(time) !== own);
}

/**
 * The dose time a row stands for on the Meds ROSTER: its series' CURRENT time.
 *
 * The roster card describes the SERIES ("7:15 AM · 10mg · Daily"), not one dose.
 * A recurring-med time edit moves only the parent + unlogged doses; a dose
 * already taken/skipped (and every past one) keeps its point-in-time time in a
 * materialized child, and the anchor occurrence is frozen into one. Read off
 * those children, the card kept the pre-edit time (owner report 1.4.0, 7:00 vs
 * the sheet's 7:15). A materialized child therefore takes its series' current
 * content (root, else a virtual instance; see `indexSeriesContent`); roots and
 * virtual rows already carry it. Falls back to the row's own time when nothing
 * of its series' current content is loaded. The logged dose itself stays at
 * its real time in History / Today.
 */
export function getRosterDoseTime(
  event: Pick<CalendarEvent, 'id' | 'parent_event_id' | 'is_virtual' | 'scheduled_time'>,
  seriesContent: ReadonlyMap<string, CalendarEvent>
): string | null {
  if (event.parent_event_id && !event.is_virtual) {
    const series = seriesContent.get(event.parent_event_id);
    if (series?.scheduled_time) return series.scheduled_time;
  }
  return event.scheduled_time ?? null;
}

/**
 * Series-root id for a single event: the parent series root when the event is a
 * child/virtual instance, otherwise its own id. Discontinue/reactivate target
 * the root (the backend also resolves the root from any child id).
 */
export function getSeriesRoot(event: Pick<CalendarEvent, 'id' | 'parent_event_id'>): string {
  return event.parent_event_id ?? event.id;
}

// NOTE — there is deliberately no `getSeriesRootsForMed` here. The linked times a stop / restart / delete
// reaches are read off the COMPLETE roster (`linkedActionFacts`), and the customer chooses which ones
// (owner decision 2026-12-03); nothing resolves them server-side any more.

/**
 * The dose a row stands for on the Meds ROSTER: its series' CURRENT dose, by the
 * same rule as `getRosterDoseTime`. A series with a blank dose answers null: one
 * linked time never lends its dose to another (linked times may have DIFFERENT
 * doses, owner decision 2026-12-02).
 */
export function getRosterDosage(
  event: Pick<CalendarEvent, 'id' | 'parent_event_id' | 'is_virtual' | 'medication_dosage'>,
  seriesContent: ReadonlyMap<string, CalendarEvent>
): string | null {
  if (event.parent_event_id && !event.is_virtual) {
    const series = seriesContent.get(event.parent_event_id);
    if (series) return series.medication_dosage || null;
  }
  return event.medication_dosage || null;
}

const dosageKey = (dosage: string | null | undefined): string =>
  (dosage ?? '').replace(/\s+/g, '').toLowerCase();

/**
 * THE MEDS LIST ENTRY (owner decision 2026-12-03, docs/medication-rules.md): times added together in one form
 * (the link) AND with the same dose. A different dose is a different medication, linked or not; spacing and
 * capitals do not make a dose different; added separately is never the same entry. The dose is the series'
 * CURRENT one (a materialized child keeps the dose it was logged with).
 */
export function medicationListKey(
  event: CalendarEvent,
  seriesContent: ReadonlyMap<string, CalendarEvent>
): string {
  const series = seriesContent.get(event.parent_event_id ?? event.id) ?? event;
  return `${getMedicationGroupId(event, seriesContent)}|${dosageKey(series.medication_dosage)}`;
}

/** Whether two doses READ the same ("10 mg" and "10mg" do). Display only. */
export const sameDosage = (a: string | null | undefined, b: string | null | undefined): boolean =>
  dosageKey(a) === dosageKey(b);

/** The distinct, non-blank doses in the order given. */
export function distinctDosages(dosages: Iterable<string | null | undefined>): string[] {
  const byKey = new Map<string, string>();
  for (const dosage of dosages) {
    const key = dosageKey(dosage);
    if (dosage && key && !byKey.has(key)) byKey.set(key, dosage);
  }
  return [...byKey.values()];
}

/** One dose-time series the question can offer ("Ibuprofen is also taken at 12:00 PM"). */
export interface SameDoseLinkedTime {
  /** The series root: the id the app sends the normal per-row request for. */
  rootId: string;
  /** Its CURRENT `HH:MM[:SS]` time, null when it has none. */
  time: string | null;
  /** Its OWN name (linked times may have been renamed one by one). */
  name: string;
  /** The first time of the form: the row the others point at, which holds the pill count. */
  isMain: boolean;
}

/**
 * THE TIMES THE QUESTION IS ABOUT (owner decision 2026-12-03, docs/medication-rules.md): `med`'s own series
 * plus every series LINKED to it (added together in one form) with the SAME DOSE and in the same state
 * (live with live, stopped with stopped, ended with ended), in clock order.
 *
 *   - a different dose is a different medication, linked or not: never in the list;
 *   - spacing and capitals do not make a dose different ("10 mg" = "10MG"); a blank dose matches only blank;
 *   - the name is NOT compared: a time renamed on its own is still the same medication;
 *   - added separately (no link) is never in the list, even at the same name and dose.
 *
 * One entry = nothing to ask. `null` = the roster could not be read or does not hold this medication, so the
 * linked times are UNKNOWN (never "there are none").
 */
export function getSameDoseLinkedTimes(
  roster: readonly CalendarEvent[] | null | undefined,
  med: CalendarEvent,
  recipientToday: string,
  /** Owner 2026-12-04, the EDIT question: every linked time in the same state counts, whatever its dose. */
  options: { anyDose?: boolean } = {}
): SameDoseLinkedTime[] | null {
  if (!roster) return null;
  const seriesContent = indexSeriesContent(roster);
  const ownRootId = med.parent_event_id ?? med.id;
  const own = seriesContent.get(ownRootId);
  if (!own || own.event_type !== 'medication') return null;
  const stateOf = (s: CalendarEvent): 'stopped' | 'ended' | 'live' => {
    if (s.discontinued_at) return 'stopped';
    return s.recurrence_end_date && s.recurrence_end_date < recipientToday ? 'ended' : 'live';
  };
  const groupId = getMedicationGroupId(own, seriesContent);
  const entries: SameDoseLinkedTime[] = [];
  for (const [rootId, series] of seriesContent) {
    if (rootId !== ownRootId) {
      if (own.as_needed || series.as_needed || series.event_type !== 'medication') continue;
      if (getMedicationGroupId(series, seriesContent) !== groupId) continue;
      if (!options.anyDose && !sameDosage(series.medication_dosage, own.medication_dosage)) continue;
      if (stateOf(series) !== stateOf(own)) continue;
    }
    entries.push({
      rootId,
      time: series.scheduled_time ?? null,
      name: series.medication_name || series.title || '',
      isMain: rootId === groupId,
    });
  }
  const order = (e: SameDoseLinkedTime) => `${e.time ? clockKey(e.time) : '99:99'}|${e.rootId}`;
  return entries.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Analytics facts (PHI-safe by construction)
// ---------------------------------------------------------------------------
//
// PORT of mobile/src/utils/medicationGrouping.ts's getMedSeriesAnalyticsFacts —
// same inputs, same outputs, so `medication_discontinued` means the same thing
// whichever platform sent it.

/**
 * Everything the medication-lifecycle analytics events need to describe a
 * discontinue/reactivate WITHOUT touching any free text.
 *
 * A whole-day duration and a boolean only — never the medication name, dosage,
 * title or notes. See `Analytics.medicationDiscontinued`.
 *
 * `series_count` is deliberately NOT here: it is the number of requests that went through.
 */
export interface MedSeriesAnalyticsFacts {
  /**
   * Whole days from the earliest KNOWN scheduled date of this medication to
   * today, evaluated in the care recipient's timezone. Never negative.
   */
  daysActive: number;
  /**
   * Whether any LOADED occurrence of this medication carries a dose
   * confirmation.
   *
   * Honest floor, not proof of absence: it is derived from the same event pool
   * that resolves the series roots (a calendar window, or the Medications
   * roster), so a med whose only confirmations fall outside that pool reports
   * `false`. Deliberate — the alternative is an extra round-trip inside a
   * mutation path, and "is real history being preserved?" is answered well
   * enough by a lower bound.
   */
  hadConfirmations: boolean;
}

/** A YYYY-MM-DD string we are willing to do date math on. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse "YYYY-MM-DD" -> Date at UTC noon (avoids any DST / offset edge). */
function toUTCNoon(dateStr: string): Date {
  return new Date(dateStr + 'T12:00:00Z');
}

/** Whole-day difference (endStr - startStr), UTC-anchored and DST-proof. */
function daysBetween(startStr: string, endStr: string): number {
  return Math.round(
    (toUTCNoon(endStr).getTime() - toUTCNoon(startStr).getTime()) / (1000 * 60 * 60 * 24)
  );
}

/**
 * Derive the PHI-safe analytics facts for a discontinue/reactivate of `medEvent`.
 *
 * `allEvents` is whatever pool the caller has loaded (a calendar window or the
 * medication roster) — it bounds `hadConfirmations` and the earliest known
 * start date, and nothing else. The series COUNT comes from the server.
 *
 * Timezone rule (project-wide): scheduled dates are naive local dates in the
 * care recipient's timezone, so "today" must be resolved with
 * `getDateInTimezone` and the difference taken with the UTC-anchored
 * `daysBetween` — never `getHours()`, `split('T')[0]` or `toLocaleDateString`.
 *
 * Never throws: analytics must not be able to break a mutation, so anything
 * unexpected degrades to zeros/false rather than propagating.
 */
export function getMedSeriesAnalyticsFacts(
  allEvents: CalendarEvent[] | undefined,
  medEvent: CalendarEvent,
  careRecipientTimezone: string
): MedSeriesAnalyticsFacts {
  try {
    // The medication is its LINK GROUP (`getMedicationGroupId`), never name +
    // dose: a separately added medication of the same name is someone else's
    // history and must not lengthen `days_active` or lend its confirmations.
    const seriesContent = indexSeriesContent(allEvents || []);
    const targetGroup = getMedicationGroupId(medEvent, seriesContent);
    const matching: CalendarEvent[] = [medEvent];
    (allEvents || []).forEach((e) => {
      if (e.event_type !== 'medication') return;
      if (getMedicationGroupId(e, seriesContent) !== targetGroup) return;
      matching.push(e);
    });

    const hadConfirmations = matching.some((e) => !!e.confirmation);

    // YYYY-MM-DD sorts lexicographically, so the earliest start needs no Date.
    const startDates = matching
      .map((e) => e.scheduled_date)
      .filter((d): d is string => typeof d === 'string' && ISO_DATE.test(d))
      .sort();
    const earliest = startDates[0];

    const today = getDateInTimezone(careRecipientTimezone);
    const rawDays =
      earliest && ISO_DATE.test(today) ? Math.max(0, daysBetween(earliest, today)) : 0;

    return {
      daysActive: Number.isFinite(rawDays) ? rawDays : 0,
      hadConfirmations,
    };
  } catch {
    return { daysActive: 0, hadConfirmations: false };
  }
}
