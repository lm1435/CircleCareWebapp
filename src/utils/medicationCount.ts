import { getMedicationGroupId } from './medicationGrouping';

/**
 * How many DISTINCT medications a list of events holds. The medication events a window returns are
 * expanded: one row per dose occurrence, each carrying its series root in `parent_event_id` (virtual
 * `<root>_<date>` rows, materialized children), and a one-off or a root on its own date carrying no parent.
 * Counting rows would count doses, and counting series would count DOSE TIMES: a twice-daily medication
 * is two series. One medication is its LINK GROUP (`getMedicationGroupId`: the times added together in
 * one form), so a linked twice-daily medication counts ONCE and two medications added separately count
 * twice, even at the same name and dose. On a backend that sends no `medication_group_id` the group is the
 * series root's `refill_group_id`, else the root itself. Discontinued medications are not in the default
 * response, so they do not count. Pure; shared by the more-meds step.
 */
export function countDistinctMedications(
  events:
    | ReadonlyArray<{
        id: string;
        parent_event_id?: string | null;
        event_type?: string;
        medication_group_id?: string | null;
        refill_group_id?: string | null;
        medication_dosage?: string | null;
      }>
    | null
    | undefined
): number | null {
  if (!Array.isArray(events)) return null;
  const meds = events.filter((e) => e && (e.event_type === undefined || e.event_type === 'medication'));
  // Series roots present in the list, so an occurrence can read its root's link (old backend).
  const roots = new Map<string, (typeof meds)[number]>();
  for (const e of meds) if (!e.parent_event_id) roots.set(e.id, e);
  const groups = new Set<string>();
  // Link AND dose (owner decision 2026-12-03), like the Meds list: a linked time with a different dose is another
  // medication. The dose is the series root's when it is listed (an occurrence may keep an old dose).
  const doseKey = (e: (typeof meds)[number]): string =>
    ((roots.get(e.parent_event_id ?? e.id) ?? e).medication_dosage ?? '').replace(/\s+/g, '').toLowerCase();
  for (const e of meds) groups.add(`${getMedicationGroupId(e, roots)}|${doseKey(e)}`);
  return groups.size;
}
