import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useSessionDraft } from '@/hooks/useSessionDraft';
import {
  Button,
  ConfirmDialog,
  Spinner,
  Text,
  TextArea,
  careCardShell,
  useToast,
} from '@/components/ui';
import { formatRelativeTime } from '@/components/activity/activityFormat';
import { useCircle } from '@/hooks/useCircle';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { isOccurrenceRemovedError } from '@/lib/apiErrors';
import { useAuthStore } from '@/store/authStore';
import { parkEventNoteDraft, takeParkedEventNoteDraft } from '@/lib/parkedNoteDraft';
import { SessionEndedError } from '@/lib/writeRetryQueue';
import { useCreateNote, useDeleteNote, useEventNotes, useUpdateNote } from '@/hooks/useEventNotes';
import type { EventNote } from '@/api/eventNotes';

// Task 1.8 — PORT of mobile/src/screens/calendar/EventNotesScreen.tsx, adapted
// to the web design system + Stage 0 primitives. Notes are INSTANCE-scoped: the
// raw `eventId` may be a composite `parentUUID_YYYY-MM-DD`; the api/hook layer
// already splits it (see api/eventNotes.ts), so we pass the raw id + optional
// scheduledDate straight through.
//
// Permission rules mirrored from mobile EventNotesScreen:
//   - CREATE: any circle member with edit access (canEdit) — composer hidden
//     entirely when !canEdit.
//   - EDIT:   author of the note ONLY (onEdit passed only when isOwn).
//   - DELETE: author of the note OR the circle owner (onDelete passed when
//     isOwn || isCircleOwner).
// The backend enforces all three regardless (requireCircleEditAccess +
// author/owner checks); the UI gating is cosmetic-but-faithful.

// Body length cap — mirrors the backend `body (1-2000)` Zod rule.
const MAX_NOTE_LENGTH = 2000;

export interface EventNotesPanelProps {
  /** Circle the event belongs to. */
  circleId: string;
  /**
   * The event's instance id. May be a real UUID or the composite
   * `parentUUID_YYYY-MM-DD` for a virtual recurring instance — passed through
   * to the api/hook layer which splits it.
   */
  eventId: string;
  /** Instance date for a virtual recurring instance (YYYY-MM-DD), if any. */
  scheduledDate?: string;
  /**
   * 1.4.6 (H17f): notes on a DELETED medication's kept day are shown, never written: no composer, no edit,
   * no delete.
   */
  readOnly?: boolean;
}

interface NoteRowProps {
  note: EventNote;
  canEditOwn: boolean;
  canDelete: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: (body: string) => void;
  onDelete: () => void;
  savePending: boolean;
}

function NoteRow({
  note,
  canEditOwn,
  canDelete,
  editing,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete,
  savePending,
}: NoteRowProps): ReactElement {
  const { t } = useTranslation(['calendar', 'activity', 'common']);
  const [draft, setDraft] = useState(note.body);

  const authorName = `${note.author?.first_name ?? ''} ${note.author?.last_name ?? ''}`.trim();
  // created_at is a UTC ISO timestamp → relative time via the activity namespace.
  const timestamp = formatRelativeTime(note.created_at, (key, opts) =>
    t(`activity:${key}`, opts)
  );

  if (editing) {
    return (
      <li className={careCardShell}>
        <TextArea
          id={`note-edit-${note.id}`}
          label={t('calendar:notes.editLabel')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={MAX_NOTE_LENGTH}
          rows={3}
          autoFocus
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancelEdit}>
            {t('calendar:notes.cancel')}
          </Button>
          <Button
            size="md"
            onClick={() => onSaveEdit(draft.trim())}
            disabled={!draft.trim() || savePending}
          >
            {t('calendar:notes.saveNote')}
          </Button>
        </div>
      </li>
    );
  }

  return (
    <li className={careCardShell}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-sm font-medium text-ink">{authorName}</span>
        <Text variant="mono" as="span" className="shrink-0">
          {timestamp}
        </Text>
      </div>
      <p className="m-0 mt-1.5 whitespace-pre-wrap break-words text-base text-ink-2">{note.body}</p>
      {(canEditOwn || canDelete) && (
        <div className="mt-2 flex justify-end gap-2">
          {canEditOwn && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onStartEdit}
              // Every note has an Edit: name whose, and when (WCAG 2.4.6).
              aria-label={[t('calendar:notes.edit'), authorName, timestamp].filter(Boolean).join(', ')}
            >
              {t('calendar:notes.edit')}
            </Button>
          )}
          {canDelete && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onDelete}
              aria-label={[t('calendar:notes.delete'), authorName, timestamp].filter(Boolean).join(', ')}
            >
              {t('calendar:notes.delete')}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Notes panel for a calendar event instance: list + composer (create) +
 * inline edit (own notes) + delete (own note or circle owner, via ConfirmDialog).
 * Mounted inside `EventDetailModal`.
 */
export function EventNotesPanel({
  circleId,
  eventId,
  scheduledDate,
  readOnly = false,
}: EventNotesPanelProps): ReactElement {
  const { t } = useTranslation(['calendar', 'activity', 'common']);
  const { showToast } = useToast();

  const currentUserId = useAuthStore((s) => s.user?.id);
  const { circle, canEdit: canEditCircle } = useCircle(circleId);
  const canEdit = canEditCircle && !readOnly;
  const isCircleOwner = !!circle && !!currentUserId && circle.owner_id === currentUserId;

  const notesQuery = useEventNotes(circleId, eventId, scheduledDate);
  const createNote = useCreateNote();
  const updateNote = useUpdateNote();
  const deleteNote = useDeleteNote();

  const [composer, setComposer] = useState('');
  // PK9: survives a forced sign-out (sessionStorage, same user, 30 min).
  useSessionDraft<string>(
    `eventNote:${circleId}:${eventId}:${scheduledDate ?? ''}`,
    () => (composer.trim() ? composer : null),
    setComposer
  );
  // COLLAPSED COMPOSER (owner design pass 2026-11-08, mock WebEvent.dc.html; mobile parity): a
  // single-line "Add a note…" field until it is focused or holds text, then the full textarea and
  // its Add note button. The SAME <textarea> grows (rows 1 -> 3), so focus never jumps.
  // 1.4.3 audit item 1: a send that fails AFTER the panel closed has no composer to restore into.
  // Only local UI updates are gated on `mountedRef`; the failure toast (root ToastProvider) and the
  // parked draft are not. A draft parked by an earlier close is taken back once, for THIS event.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    const parked = takeParkedEventNoteDraft(
      circleId,
      eventId,
      scheduledDate,
      useAuthStore.getState().user?.id
    );
    if (parked) setComposer((current) => (current === '' ? parked : current));
    return () => {
      mountedRef.current = false;
    };
  }, [circleId, eventId, scheduledDate]);
  const [composerFocused, setComposerFocused] = useState(false);
  const composerOpen = composerFocused || composer.length > 0;
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  // THE SYNCHRONOUS DOUBLE-SUBMIT GUARDS. `createNote.isPending` and friends
  // are React Query state, committed a render AFTER the event that started the
  // request, so a second submit dispatched in the SAME tick re-enters with the
  // flag still false (see `useGuardedSubmit`'s docstring). For CREATE that
  // writes a duplicate care record AND 500s: POST event notes is one of the
  // three backend routes that insert against the partial unique index with no
  // 23505 recovery, so the losing racer is answered with an error. DELETE's
  // second call 404s and toasts a failure over a delete that worked.
  //
  // One guard per action: they are three different controls and must not block
  // each other. `isPending` is checked FIRST in each (a claim is never taken on
  // a call that was going to bail out anyway), and every guard is released in
  // `onSettled` — `mutate` returns immediately, so there is no promise to hold
  // it open.
  const createGuard = useSubmitGuard();
  const editGuard = useSubmitGuard();
  const deleteGuard = useSubmitGuard();

  // mutateAsync settled on the promise, never `mutate(vars, { onError })`: React Query drops
  // per-call callbacks once the panel unmounts, which lost the failure AND the text (item 1).
  async function handleCreate(e: FormEvent): Promise<void> {
    e.preventDefault();
    const body = composer.trim();
    if (!body || createNote.isPending || !createGuard.claim()) return;
    const submitterId = useAuthStore.getState().user?.id;
    try {
      await createNote.mutateAsync({ circleId, eventId, body, scheduledDate });
      if (mountedRef.current) setComposer('');
    } catch (error) {
      // The session ended mid-retry (forced sign-out): nothing to report or park.
      if (error instanceof SessionEndedError) return;
      if (!mountedRef.current) {
        // Only for the user STILL signed in as the submitter (never hand a health note to the
        // next sign-in on a shared tab).
        const signedInNow = useAuthStore.getState().user?.id;
        if (signedInNow && signedInNow === submitterId) {
          parkEventNoteDraft(circleId, eventId, scheduledDate, signedInNow, body);
        }
      }
      // 409 OCCURRENCE_REMOVED: another caregiver removed THIS occurrence ("This appointment
      // only" / "This task only") after the modal was opened. No retry can ever succeed, so
      // "Please try again" is wrong advice. Type-neutral copy (mobile: noteOccurrenceRemovedError).
      showToast(
        t(
          isOccurrenceRemovedError(error)
            ? 'calendar:notes.errorOccurrenceRemoved'
            : 'calendar:notes.errorSaving'
        ),
        'error'
      );
    } finally {
      createGuard.release();
    }
  }

  async function handleSaveEdit(noteId: string, body: string): Promise<void> {
    if (!body || updateNote.isPending || !editGuard.claim()) return;
    try {
      await updateNote.mutateAsync({ circleId, eventId, noteId, body });
      if (mountedRef.current) setEditingNoteId(null);
    } catch {
      showToast(t('calendar:notes.errorSaving'), 'error');
    } finally {
      editGuard.release();
    }
  }

  async function handleConfirmDelete(): Promise<void> {
    if (!deletingNoteId || deleteNote.isPending || !deleteGuard.claim()) return;
    try {
      await deleteNote.mutateAsync({ circleId, eventId, noteId: deletingNoteId });
      if (mountedRef.current) setDeletingNoteId(null);
    } catch {
      if (mountedRef.current) setDeletingNoteId(null);
      showToast(t('calendar:notes.errorSaving'), 'error');
    } finally {
      deleteGuard.release();
    }
  }

  const notes = notesQuery.data ?? [];

  let list: ReactElement;
  if (notesQuery.isPending) {
    list = (
      <div className="flex justify-center py-4" aria-busy="true">
        <Spinner />
      </div>
    );
  } else if (notesQuery.isError) {
    list = (
      <div className="text-sm text-ink-3">
        <p className="m-0 mb-2">{t('calendar:notes.loadError')}</p>
        <Button variant="ghost" size="sm" onClick={() => void notesQuery.refetch()}>
          {t('common:retry')}
        </Button>
      </div>
    );
  } else if (notes.length === 0) {
    list = <p className="m-0 text-sm text-ink-3">{t('calendar:notes.empty')}</p>;
  } else {
    list = (
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {notes.map((note) => {
          const isOwn = note.author_id === currentUserId;
          // EDIT: author only. DELETE: author or circle owner. Both also require
          // edit access to the circle (mobile shows the affordances only when the
          // user can act; backend enforces requireCircleEditAccess regardless).
          const canEditOwn = canEdit && isOwn && editingNoteId === null;
          const canDelete = canEdit && (isOwn || isCircleOwner);
          return (
            <NoteRow
              key={note.id}
              note={note}
              canEditOwn={canEditOwn}
              canDelete={canDelete}
              editing={editingNoteId === note.id}
              onStartEdit={() => setEditingNoteId(note.id)}
              onCancelEdit={() => setEditingNoteId(null)}
              onSaveEdit={(body) => handleSaveEdit(note.id, body)}
              onDelete={() => setDeletingNoteId(note.id)}
              savePending={updateNote.isPending}
            />
          );
        })}
      </ul>
    );
  }

  const deletingNote = notes.find((n) => n.id === deletingNoteId) ?? null;

  return (
    <section aria-labelledby="event-notes-heading" className="flex flex-col gap-3">
      <Text variant="sectionTitle" as="h3" id="event-notes-heading">
        {t('calendar:notes.title')}
      </Text>

      {list}

      {canEdit && (
        <form onSubmit={handleCreate} className="flex flex-col gap-2">
          {/* The label stays the field's accessible name (visually hidden: the "Notes" heading
              and the placeholder say it on screen). */}
          <TextArea
            id="event-note-composer"
            label={<span className="sr-only">{t('calendar:notes.composerLabel')}</span>}
            placeholder={t('calendar:notes.composerPlaceholder')}
            value={composer}
            onChange={(e) => setComposer(e.target.value)}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            maxLength={MAX_NOTE_LENGTH}
            rows={composerOpen ? 3 : 1}
            data-expanded={composerOpen ? 'true' : 'false'}
            className={composerOpen ? undefined : 'min-h-0! resize-none'}
          />
          {composerOpen && (
          <div className="flex justify-end">
            {/* ONE ACCENT (owner 2026-11-08, mobile parity): while a note is being edited its Save
                is the filled primary, so Add note steps down to the outline. */}
            <Button
              type="submit"
              offlineKind="save"
              size="sm"
              variant={editingNoteId !== null ? 'outline' : 'primary'}
              disabled={!composer.trim() || createNote.isPending}
            >
              {t('calendar:notes.add')}
            </Button>
          </div>
          )}
        </form>
      )}

      {deletingNote && (
        <ConfirmDialog
          offlineKind="change"
          title={t('calendar:notes.deleteTitle')}
          message={t('calendar:notes.deleteConfirm')}
          confirmLabel={t('calendar:notes.delete')}
          cancelLabel={t('calendar:notes.cancel')}
          destructive
          confirmDisabled={deleteNote.isPending}
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeletingNoteId(null)}
        />
      )}
    </section>
  );
}
