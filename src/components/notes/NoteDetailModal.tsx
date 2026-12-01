import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Eyebrow, Modal } from '@/components/ui';
import type { CareNote } from '@/api/careNotes';
import { useAuthStore } from '@/store/authStore';
import { seenByNames } from '@/lib/careNoteSeenBy';
import { SeenByCaption } from './SeenByCaption';

/**
 * Read view for one daily note (owner 2026-11-30, mobile parity): the web twin of the medication
 * detail (MedicationDetailModal), top to bottom:
 *
 *   • eyebrow "Daily notes"; title the note's date and time ("Today, 8:15 AM"); subtitle the author
 *   • the note text, then its mood / category badges, then "Seen by ..." (nothing at all when nobody
 *     else has read it: absence is never "Not seen")
 *   • footer: quiet red "Delete" pushed to the far LEFT (mr-auto, as the medication detail's and
 *     `add-event-delete`), "Edit" on the right. Each only for who may: the author edits; the author or
 *     the circle owner deletes; a view-only member gets neither and no footer.
 *
 * The dialog's name is the date and time (the sr-only <h2> the Modal renders for `title`); the visible
 * title in the header is a plain paragraph, so the dialog has exactly one heading.
 */
export function NoteDetailModal({
  note,
  whenLabel,
  authorName,
  canEdit,
  canDelete,
  onClose,
  onEdit,
  onDelete,
}: {
  note: CareNote;
  /** "Today, 8:15 AM": the note's day and time, formatted by the page (recipient zone, viewer's clock). */
  whenLabel: string;
  authorName: string;
  canEdit: boolean;
  canDelete: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}): ReactElement {
  const { t } = useTranslation(['notes', 'common', 'shifts']);
  const viewerId = useAuthStore((s) => s.user?.id);
  const wasEdited = note.updated_at !== note.created_at;
  const hasPills = note.mood !== null || note.categories.length > 0;

  const readers = seenByNames(note, viewerId, t('shifts:someone'));
  const seenByLine =
    readers.length === 0
      ? null
      : readers.length === 1
        ? t('notes:row.seenBy1', { name: readers[0] })
        : readers.length === 2
          ? t('notes:row.seenBy2', { first: readers[0], second: readers[1] })
          : t('notes:row.seenBy3', {
              first: readers[0],
              second: readers[1],
              count: readers.length - 2,
            });

  const header = (
    <div className="flex min-w-0 flex-col" data-testid="note-detail-header">
      <Eyebrow color="dusk">{t('notes:shellTitle')}</Eyebrow>
      <p
        aria-hidden="true"
        data-testid="note-detail-title"
        className="m-0 mt-1.5 break-words text-lg font-semibold leading-8 text-ink"
      >
        {whenLabel}
      </p>
      <p data-testid="note-detail-author" className="m-0 mt-1 text-md text-ink-2">
        {authorName}
        {wasEdited ? <span className="text-ink-3">{` · ${t('notes:row.edited')}`}</span> : null}
      </p>
    </div>
  );

  const footer =
    canEdit || canDelete ? (
      <div
        className="flex w-full flex-wrap items-center justify-end gap-2 max-[479px]:flex-col-reverse max-[479px]:items-stretch max-[479px]:[&>*]:w-full"
        data-testid="note-detail-actions"
      >
        {canDelete && (
          <Button
            variant="dangerGhost"
            className="mr-auto"
            onClick={onDelete}
            offlineKind="change"
            data-testid="note-detail-delete"
          >
            {t('notes:row.delete')}
          </Button>
        )}
        {canEdit && (
          <Button
            variant="outlineNeutral"
            onClick={onEdit}
            offlineKind="change"
            data-testid="note-detail-edit"
          >
            {t('notes:row.edit')}
          </Button>
        )}
      </div>
    ) : undefined;

  return (
    <Modal
      title={whenLabel}
      hideTitle
      header={header}
      onClose={onClose}
      closeLabel={t('common:close')}
      size="md"
      footer={footer}
    >
      <div className="flex flex-col gap-4" data-testid="note-detail">
        {note.body && (
          <p
            data-testid="note-detail-body"
            className="m-0 whitespace-pre-wrap break-words text-md leading-[24px] text-ink"
          >
            {note.body}
          </p>
        )}
        {hasPills && (
          <div className="flex flex-wrap gap-2">
            {note.mood !== null && (
              <Badge variant="dusk" size="sm">
                {t(`notes:moods.${note.mood}`)}
              </Badge>
            )}
            {note.categories.map((category) => (
              <Badge key={category} variant="dusk" size="sm">
                {t(`notes:categories.${category}`)}
              </Badge>
            ))}
          </div>
        )}
        {seenByLine &&
          (readers.length >= 3 ? (
            <SeenByCaption line={seenByLine} names={readers} />
          ) : (
            <p className="m-0 text-xs text-ink-3" data-testid="note-detail-seen-by">
              {seenByLine}
            </p>
          ))}
      </div>
    </Modal>
  );
}
