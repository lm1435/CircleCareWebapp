/**
 * How many DISTINCT medications a list of events holds. The medication events a window returns are
 * expanded: one row per dose occurrence, each carrying its series root in `parent_event_id` (virtual
 * `<root>_<date>` rows, materialized children), and a one-off or a root on its own date carrying no parent.
 * Counting rows would count doses; counting `parent_event_id || id` counts medications. Discontinued
 * medications are not in the default response, so they do not count. Pure; shared by the more-meds step.
 */
export function countDistinctMedications(
  events: ReadonlyArray<{ id: string; parent_event_id?: string | null; event_type?: string }> | null | undefined
): number | null {
  if (!Array.isArray(events)) return null;
  const roots = new Set<string>();
  for (const e of events) {
    if (e?.event_type !== undefined && e.event_type !== 'medication') continue;
    roots.add(e.parent_event_id || e.id);
  }
  return roots.size;
}
