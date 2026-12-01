/** The provisional row an optimistic create inserts: not a saved note yet (cannot be edited or deleted). */
export const OPTIMISTIC_NOTE_PREFIX = 'optimistic-';
export function isOptimisticNoteId(id: string): boolean {
  return id.startsWith(OPTIMISTIC_NOTE_PREFIX);
}

/** The scope a care note's request id is held under (see lib/noteRequestId.ts). */
export function careNoteRequestScope(circleId: string, noteDate: string | undefined): string {
  return `care_note:${circleId}:${noteDate ?? ''}`;
}
