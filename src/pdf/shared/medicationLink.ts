/**
 * SHARED SOURCE — canonical copy. Mirrored byte-for-byte to webapp/src/pdf/shared/
 * by mobile/scripts/sync-pdf-shared.sh; a webapp test fails on drift. Platform-pure: no
 * imports outside this folder except `import type`. Edit HERE, then run the sync
 * script.
 */
import type { PdfAdherenceReportByMedication, PdfCalendarEvent } from './types';

/**
 * ONE MEDICATION = THE DOSE TIMES ADDED TOGETHER (owner decision 2026-12-02).
 *
 * The times entered in one form are linked: the backend stamps every row of
 * those series with the same computed `medication_group_id`
 * (`COALESCE(root.refill_group_id, root.id)`). A report lists a linked
 * medication ONCE with all its times, and lists medications added separately as
 * SEPARATE lines even at the same name and dose (told apart by their times).
 * This replaces merging by name + dose.
 */

/** The fields the link resolution reads. */
type LinkRow = Pick<PdfCalendarEvent, 'id' | 'parent_event_id' | 'medication_group_id' | 'refill_group_id'>;

/**
 * The link group of a medication row:
 *   1. its own `medication_group_id` (current backend);
 *   2. its series root's, when the root is among `rootsById`;
 *   3. older backend: the root's `refill_group_id`, else the root's id. A row
 *      with a parent never falls back to its OWN id.
 * `null` only for a row that carries no id at all (a caller that predates the
 * field): the caller then falls back to name + dose, as before.
 */
export function pdfMedicationGroupId(
  row: LinkRow,
  rootsById?: ReadonlyMap<string, LinkRow>
): string | null {
  if (row.medication_group_id) return row.medication_group_id;
  const rootId = row.parent_event_id || row.id;
  if (!rootId) return null;
  const root = rootsById?.get(rootId);
  return root?.medication_group_id ?? root?.refill_group_id ?? row.refill_group_id ?? rootId;
}

/** Series roots of a list, by id, for {@link pdfMedicationGroupId}. */
export function indexMedicationRoots<E extends LinkRow>(rows: readonly E[]): Map<string, E> {
  const roots = new Map<string, E>();
  for (const row of rows) {
    if (row.id && !row.parent_event_id) roots.set(row.id, row);
  }
  return roots;
}

/** Lower-cased, whitespace-free name + dose: the LABEL two rows share, never their identity. */
export function medicationLabelKey(name: string | null | undefined, dosage: string | null | undefined): string {
  const normalise = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase();
  return `${normalise(name)}|${normalise(dosage)}`;
}

/**
 * Series root id -> the series' dose: the root's, else the first listed row's. Read per SERIES so an
 * occurrence that kept the dose it was logged with never opens a second line.
 */
export function indexMedicationDosages(rows: readonly PdfCalendarEvent[]): Map<string, string | null> {
  const dosages = new Map<string, string | null>();
  for (const row of rows) {
    const rootId = row.parent_event_id || row.id;
    if (rootId && (!row.parent_event_id || !dosages.has(rootId))) {
      dosages.set(rootId, row.medication_dosage || null);
    }
  }
  return dosages;
}

/** The dose of a row's series ({@link indexMedicationDosages}), else the row's own. */
export function pdfSeriesDosage(
  row: PdfCalendarEvent,
  dosages: ReadonlyMap<string, string | null>
): string | null {
  const rootId = row.parent_event_id || row.id;
  return rootId && dosages.has(rootId) ? dosages.get(rootId) ?? null : row.medication_dosage || null;
}

/**
 * One printed LINE: the link group AND the dose. Linked times with different doses stay separate lines,
 * each with its own times and counts: a report never prints one time's dose for another. Never name + dose
 * across links.
 */
export function medicationLineKey(groupId: string, dosage: string | null | undefined): string {
  return `${groupId}${medicationLabelKey(null, dosage)}`;
}

/** `HH:MM` of a stored time, so `08:00` and `08:00:00` are one time. */
function clockKey(time: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(time.trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : time;
}

function addTime(times: string[], time: string | null | undefined): void {
  if (!time) return;
  if (!times.some((t) => clockKey(t) === clockKey(time))) times.push(time);
}

/**
 * Printed line (`medicationLineKey`) -> its dose times (clock order), read off a medication list. Lets a
 * by-medication table tell two same-name medications apart by their times even
 * though the adherence rows themselves carry none.
 */
export function timesByMedicationGroup(medications: readonly PdfCalendarEvent[]): Map<string, string[]> {
  const roots = indexMedicationRoots(medications);
  const dosages = indexMedicationDosages(medications);
  const out = new Map<string, string[]>();
  for (const m of medications) {
    if (m.as_needed) continue;
    const groupId = pdfMedicationGroupId(m, roots);
    if (!groupId) continue;
    const key = medicationLineKey(groupId, pdfSeriesDosage(m, dosages));
    const times = out.get(key) ?? [];
    addTime(times, m.scheduled_time);
    out.set(key, times);
  }
  out.forEach((times) => times.sort((a, b) => (clockKey(a) < clockKey(b) ? -1 : clockKey(a) > clockKey(b) ? 1 : 0)));
  return out;
}

/** One printed by-medication row: the summed counts of ONE medication. */
export interface MergedByMedication extends PdfAdherenceReportByMedication {
  /** The medication's dose times when known (`HH:MM[:SS]`, clock order); may be empty. */
  times: string[];
  /** True when another printed row has the same name + dose: the label then needs its times. */
  sharesLabel: boolean;
}

/**
 * Merge `by_medication` rows (the backend reports one per dose-time SERIES) into
 * one row per MEDICATION and dose (`medicationLineKey`), by link group: `medication_group_id`, else (a backend
 * from before it) the row's `refill_group_id`, else its own series `id`: the
 * same owner the group id is computed from. NEVER name + dose: two medications
 * added separately must not be summed into one line. A row with no id at all
 * merges with nothing. The rate is recomputed from the summed counts.
 */
export function mergeByMedication(
  rows: readonly PdfAdherenceReportByMedication[],
  timesByGroup?: ReadonlyMap<string, readonly string[]>
): MergedByMedication[] {
  const order: string[] = [];
  const merged = new Map<string, MergedByMedication>();
  rows.forEach((row, index) => {
    const groupId = row.medication_group_id || row.refill_group_id || row.id || null;
    const line = groupId ? medicationLineKey(groupId, row.dosage) : null;
    const key = line ? `g:${line}` : `r:${index}`;
    let entry = merged.get(key);
    if (!entry) {
      // A row that merges with nothing prints exactly what the backend sent, rate included.
      entry = { ...row, times: [], sharesLabel: false };
      for (const time of (line && timesByGroup?.get(line)) || []) {
        addTime(entry.times, time);
      }
      merged.set(key, entry);
      order.push(key);
    } else {
      entry.taken += row.taken;
      entry.not_marked += row.not_marked;
      entry.skipped += row.skipped;
      entry.total += row.total;
      entry.adherence_rate = entry.total > 0 ? Math.round((entry.taken / entry.total) * 100) : 0;
    }
    addTime(entry.times, row.scheduled_time);
  });
  const out = order.map((key) => merged.get(key)!);
  const labelCount = new Map<string, number>();
  for (const entry of out) {
    const label = medicationLabelKey(entry.name, entry.dosage);
    labelCount.set(label, (labelCount.get(label) ?? 0) + 1);
  }
  for (const entry of out) {
    entry.sharesLabel = (labelCount.get(medicationLabelKey(entry.name, entry.dosage)) ?? 0) > 1;
    entry.times.sort((a, b) => (clockKey(a) < clockKey(b) ? -1 : clockKey(a) > clockKey(b) ? 1 : 0));
  }
  return out;
}

/**
 * The Medication cell of a by-medication row: the name, plus its dose times in
 * parentheses ONLY when another row has the same name + dose (two medications
 * added separately) and the times are known. A medication with a unique label
 * prints exactly as it always did.
 */
export function byMedicationName(row: MergedByMedication, formatTime: (time: string) => string): string {
  if (!row.sharesLabel || row.times.length === 0) return row.name;
  return `${row.name} (${row.times.map(formatTime).join(', ')})`;
}
