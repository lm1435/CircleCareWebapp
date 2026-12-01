import {
  MAX_CARE_NOTE_LENGTH,
  type CareNote,
  type CareNoteCategory,
  type CareNoteMood,
} from '@/api/careNotes';

/** The note form's working copy (new note: the page keeps it; edit: seeded from the saved note). */
export interface NoteDraft {
  body: string;
  mood: CareNoteMood | null;
  categories: CareNoteCategory[];
  /**
   * The note's date, 'YYYY-MM-DD' in the recipient's timezone. `null` = today (the new-note default:
   * nothing is sent). The edit form seeds the note's own date and always holds a real date.
   */
  noteDate: string | null;
}

export const EMPTY_NOTE_DRAFT: NoteDraft = { body: '', mood: null, categories: [], noteDate: null };

/**
 * Mood and category chips wrap, at most this many lines (mobile parity). Past two (narrower screens,
 * zoomed text) a row becomes one sideways-scrolling line instead of pushing the form's end away.
 */
export const NOTE_CHIP_MAX_ROWS = 2;

/** The character counter stays hidden until the body is within 200 characters of the limit. */
export const NOTE_COUNTER_THRESHOLD = MAX_CARE_NOTE_LENGTH - 200;

export function noteToDraft(note: CareNote): NoteDraft {
  return {
    body: note.body ?? '',
    mood: note.mood,
    categories: note.categories,
    noteDate: note.note_date,
  };
}

/** Whether `draft` differs from `baseline` in anything the person can change (categories as a set). */
export function noteDraftChanged(draft: NoteDraft, baseline: NoteDraft): boolean {
  // Whitespace at the ends is not a change (the saved body is trimmed): compare trimmed (mobile parity).
  if (draft.body.trim() !== baseline.body.trim()) return true;
  if (draft.mood !== baseline.mood) return true;
  if ((draft.noteDate ?? null) !== (baseline.noteDate ?? null)) return true;
  if (draft.categories.length !== baseline.categories.length) return true;
  return draft.categories.some((c) => !baseline.categories.includes(c));
}

/** The summary row's value: mood label, then category labels, joined with " · "; '' when none. */
export function noteDetailsValue(
  draft: Pick<NoteDraft, 'mood' | 'categories'>,
  label: { mood: (m: CareNoteMood) => string; category: (c: CareNoteCategory) => string }
): string {
  const parts: string[] = [];
  if (draft.mood) parts.push(label.mood(draft.mood));
  for (const c of draft.categories) parts.push(label.category(c));
  return parts.join(' · ');
}
