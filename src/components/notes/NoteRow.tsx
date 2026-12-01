import { useId, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Card, Icon } from '@/components/ui';
import type { CareNote } from '@/api/careNotes';
import { useHourCycle } from '@/hooks/useHourCycle';
import { useAuthStore } from '@/store/authStore';
import { SEEN_ROW_ATTR } from '@/hooks/useMarkCareNotesSeen';
import { seenByNames } from '@/lib/careNoteSeenBy';
import { SeenByCaption } from './SeenByCaption';
import { formatTimeOfDay } from '@/utils/timezone';
import type { HourCycle } from '@/utils/hourCycle';

// Daily Care Notes entry card (web twin of mobile's CareNoteRow). Author avatar initial + name, time in
// the CARE RECIPIENT's timezone, body, and mood/category display pills (`Badge variant="dusk"`).
//
// OPENING (owner 2026-11-30, mobile parity; the medication rows' pattern): no pencil, no trash. The card
// opens the note's detail (NoteDetailModal) from its author / time line, a STRETCHED button whose hit
// area is the whole card (the name line is the control; the note text is its description). The "..." at
// the end opens the same detail and is there only when the viewer has an action (edit own, delete own or
// as circle owner); Edit and Delete live in the detail.

interface NoteRowProps {
  note: CareNote;
  /** Care recipient IANA timezone: entry times render in it, never device-local. */
  timezone: string;
  /** The viewer can edit (the author) or delete (the author, or the circle owner) this note. */
  hasActions: boolean;
  /** A provisional (optimistic) note: not saved yet, so it does not open a detail until the server's copy replaces it. */
  pending?: boolean;
  onOpen: (from: 'card' | 'ellipsis') => void;
}

/**
 * Time-of-day of a UTC instant AS SEEN IN the recipient timezone, in the
 * VIEWER's resolved 12h/24h clock (WA2).
 *
 * Was previously `Intl.DateTimeFormat(undefined, { hour: 'numeric', ... })` —
 * `undefined` locale defers to the RUNTIME's default locale/hour-cycle, not
 * our device-aware `resolveHourCycle()` preference (project_hour_cycle_architecture
 * memory), so a 24h-clock user with an en-US browser locale silently got
 * AM/PM here while every other surface on the page followed their cycle.
 *
 * Extracts numeric hour/minute via `hour12: false` + `formatToParts` (machine
 * extraction, mirrors `vitalDateTime.ts` `utcISOToRecipientWallTime`), then
 * renders through the shared `formatTimeOfDay` — the same two-step every other
 * display site uses.
 */
export function formatNoteTime(isoString: string, timezone: string, cycle: HourCycle): string {
  try {
    const date = new Date(isoString);
    const parts = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: timezone,
    }).formatToParts(date);
    let hourStr = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const minuteStr = parts.find((p) => p.type === 'minute')?.value ?? '00';
    // Midnight can format as "24" under hour12: false in some engines.
    if (hourStr === '24') hourStr = '00';
    const hours = parseInt(hourStr, 10);
    const minutes = parseInt(minuteStr, 10);
    if (isNaN(hours) || isNaN(minutes)) return '';
    return formatTimeOfDay(hours, minutes, cycle);
  } catch {
    return '';
  }
}

export function NoteRow({ note, timezone, hasActions, pending = false, onOpen }: NoteRowProps): ReactElement {
  const { t } = useTranslation(['notes', 'shifts']);
  const hourCycle = useHourCycle();
  const bodyId = useId();
  const viewerId = useAuthStore((s) => s.user?.id);

  const authorName = note.author
    ? `${note.author.first_name ?? ''} ${note.author.last_name ?? ''}`.trim() ||
      t('row.formerMember')
    : t('row.formerMember');
  // Single initial (mobile parity: CareNoteRow's avatarInitial).
  const authorInitial = (note.author?.first_name ?? '?').charAt(0).toUpperCase();
  const timeLabel = formatNoteTime(note.created_at, timezone, hourCycle);
  const wasEdited = note.updated_at !== note.created_at;
  const hasPills = note.mood !== null || note.categories.length > 0;

  // "Seen by": readers other than the viewer and the author. Nothing to show renders NOTHING (absence is
  // never "Not seen": members on old app builds never register as readers).
  const readers = seenByNames(note, viewerId, t('shifts:someone'));
  const seenByLine =
    readers.length === 0
      ? null
      : readers.length === 1
        ? t('row.seenBy1', { name: readers[0] })
        : readers.length === 2
          ? t('row.seenBy2', { first: readers[0], second: readers[1] })
          : t('row.seenBy3', { first: readers[0], second: readers[1], count: readers.length - 2 });

  return (
    <Card
      as="li"
      padding="sm"
      className="relative flex items-start gap-3 border-[1.5px] border-line-2"
      {...{ [SEEN_ROW_ATTR]: note.id }}
    >
      <span
        aria-hidden="true"
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-dusk-soft text-sm font-semibold text-dusk"
      >
        {authorInitial}
      </span>

      <div className="min-w-0 flex-1">
        <div className="mb-2 flex flex-wrap items-center gap-1">
          {/* The card's control: stretched over the whole card (after:inset-0), so its hit area is the card. */}
          <button
            type="button"
            data-testid="note-card-open"
            data-note-open={note.id}
            aria-label={`${authorName}, ${timeLabel}${wasEdited ? `, ${t('row.edited')}` : ''}`}
            aria-describedby={note.body ? bodyId : undefined}
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) onOpen('card');
            }}
            className="m-0 inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-moss"
          >
            <span className="text-sm text-ink">{authorName}</span>
            <span aria-hidden="true" className="h-[3px] w-[3px] rounded-full bg-ink-3" />
            <span className="text-xs text-ink-3">{timeLabel}</span>
            {wasEdited && <span className="text-xs text-ink-3">{t('row.edited')}</span>}
          </button>
        </div>

        {note.body && (
          <p
            id={bodyId}
            className="m-0 whitespace-pre-wrap break-words text-md leading-[22px] text-ink-2"
          >
            {note.body}
          </p>
        )}

        {hasPills && (
          <div className="mt-2 flex flex-wrap gap-2">
            {note.mood !== null && (
              <Badge variant="dusk" size="sm">
                {t(`moods.${note.mood}`)}
              </Badge>
            )}
            {note.categories.map((category) => (
              <Badge key={category} variant="dusk" size="sm">
                {t(`categories.${category}`)}
              </Badge>
            ))}
          </div>
        )}

        {/* The "Seen by" line stays on the card (owner 2026-11-30). One or two readers: plain muted text, no
            control of its own: a press on it lands on the card's stretched button and opens the detail
            (mobile parity). Three or more: the expandable caption (SeenByCaption), a real button ABOVE the
            stretched card button (relative z-10), so keyboard and screen readers reach it separately
            from the card's own control, and pressing it never opens the detail. Never part of the card
            button's name (that is the explicit author / time label). */}
        {seenByLine &&
          (readers.length >= 3 ? (
            <div className="relative z-10 mt-2 w-fit max-w-full">
              <SeenByCaption line={seenByLine} names={readers} />
            </div>
          ) : (
            <p className="m-0 mt-2 text-xs text-ink-3">{seenByLine}</p>
          ))}
      </div>

      {hasActions && !pending && (
        <button
          type="button"
          data-testid="note-card-more"
          aria-label={t('moreActions', { name: authorName, time: timeLabel })}
          onClick={() => onOpen('ellipsis')}
          // Above the stretched card control (relative + z-10), the same 44x44 glyph button the menu used.
          className="relative z-10 -mr-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink transition-colors hover:bg-bg-2"
        >
          <Icon name="ellipsis-horizontal" size="row" />
        </button>
      )}
    </Card>
  );
}

export default NoteRow;
