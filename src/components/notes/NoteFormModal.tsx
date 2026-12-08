import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ChipSelect,
  ConfirmDialog,
  DateField,
  INPUT_TEXT_CHAT,
  Modal,
  TextArea,
  chipClass,
} from '@/components/ui';
import { FieldLabel } from '@/components/ui/FieldLabel';
import {
  CARE_NOTE_CATEGORIES,
  CARE_NOTE_MOODS,
  MAX_CARE_NOTE_LENGTH,
  type CareNoteCategory,
  type CareNoteMood,
} from '@/api/careNotes';
import { chipRowClass, useChipRowCap } from '@/components/ui/ChipSelect';
import { Analytics } from '@/lib/analytics';
import { NoteDetailsSummaryRow } from './NoteDetailsSummaryRow';
import { NoteDraftRestoredLine } from './NoteDraftRestoredLine';
import {
  EMPTY_NOTE_DRAFT,
  NOTE_CHIP_MAX_ROWS,
  NOTE_COUNTER_THRESHOLD,
  noteDetailsValue,
  noteDraftChanged,
  type NoteDraft,
} from './noteDraft';
import { useDiscardChangesGuard } from '@/hooks/useDiscardChangesGuard';

// The "New note" / "Edit note" form (owner 2026-11-30, mobile parity). Presented the way the web app
// presents the medication add / edit form (AddEventModal): the shared Modal shell (a dialog on a
// desktop, the full-width sheet on a phone), a Cancel + primary pair in its footer, the form's
// own field styles. Top to bottom: "How was the day?" (the bordered, auto-growing textarea), then
// "What kind of day?" as ONE summary row (NoteDetailsSummaryRow, the Reminders row's twin) that
// expands inline into the Date, Mood and Category controls.
//
// Controlled: the page owns the draft (it keeps it across a failed post and for the forced-sign-out
// draft), and the write. This component owns the presentation, the enable rules and the discard
// confirm. No Delete here (the medication form has none; delete lives in the note's detail).
//
// ENABLE RULES: New: Post needs text OR a mood. Edit: Save needs the same AND a change from the saved
// note. The server's Zod refine is the authoritative gate.
//
// CLOSING with unsaved changes (x, Escape, Cancel) asks "Discard changes?" first; a clean form closes at
// once. Never while the write is in flight.

export interface NoteFormModalProps {
  mode: 'new' | 'edit';
  draft: NoteDraft;
  /** Edit: the saved note as a draft (the Save-after-a-change rule compares against it). */
  baseline?: NoteDraft;
  onChange: (next: NoteDraft) => void;
  onSubmit: () => void;
  /** The form closes: clean, or the person confirmed the discard. */
  onClose: () => void;
  /** True while the write is in flight: Post / Save is busy and the form cannot be dismissed. */
  submitting?: boolean;
  /** A failed write, shown INLINE in the footer above the buttons (role="alert"), linked to Post / Save. */
  error?: string | null;
  /** The recipient-timezone "today" (the date ceiling). The Date control is withheld until it is known. */
  today?: string;
  /** "Today" / "Yesterday" / the formatted date, for the summary row's title. */
  formatDay: (date: string) => string;
  /** The restored-draft line ("Draft restored · Discard"), shown above the text when set. */
  restored?: { onDiscard: () => void } | null;
}

const ID = 'note-form';

export function NoteFormModal({
  mode,
  draft,
  baseline = EMPTY_NOTE_DRAFT,
  onChange,
  onSubmit,
  onClose,
  submitting = false,
  error = null,
  today,
  formatDay,
  restored = null,
}: NoteFormModalProps): ReactElement {
  const { t, i18n } = useTranslation(['notes', 'common', 'calendar']);
  const categoryRow = useChipRowCap(NOTE_CHIP_MAX_ROWS, i18n.language);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const panelId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [futureError, setFutureError] = useState(false);
  const isEdit = mode === 'edit';

  const dateValue = draft.noteDate ?? today ?? '';
  const isToday = !!today && dateValue === today;
  const dirty = noteDraftChanged(draft, isEdit ? baseline : EMPTY_NOTE_DRAFT);
  const hasContent = draft.body.trim().length > 0 || draft.mood !== null;
  // A backdated draft (restored before the recipient's today is known) cannot be posted yet: whether its day
  // is today decides if a note_date goes out, so Post waits for the date ceiling (never files it under today).
  const dateKnown = isEdit || !draft.noteDate || !!today;
  const canSubmit = hasContent && dateKnown && (!isEdit || dirty);

  // AUTO-GROWING box: the height follows the content (a tall minimum from `rows`), the page does not
  // scroll inside a small box. Re-measured on every change of the text.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft.body, detailsOpen]);

  // CHARACTER COUNTER (2,000 limit; shown from 1,800). `body.length` (UTF-16 units) is what the textarea's
  // `maxLength` and the backend's `.max(2000)` count.
  const count = Math.min(draft.body.length, MAX_CARE_NOTE_LENGTH);
  const showCounter = count >= NOTE_COUNTER_THRESHOLD;
  const atLimit = count >= MAX_CARE_NOTE_LENGTH;
  const numberFormat = useMemo(() => {
    try {
      return new Intl.NumberFormat(i18n.language);
    } catch {
      return new Intl.NumberFormat('en');
    }
  }, [i18n.language]);
  const counterId = `${ID}-counter`;
  // Opening ALREADY at the limit (a restored draft, an edit of a 2,000-character note) is not the person
  // reaching it: no event and no announcement until they empty the box and fill it again.
  const limitSeenRef = useRef(atLimit);
  const [limitAnnounced, setLimitAnnounced] = useState(false);
  useEffect(() => {
    if (draft.body.length === 0) {
      limitSeenRef.current = false;
      setLimitAnnounced(false);
    }
    if (!atLimit || limitSeenRef.current) return;
    limitSeenRef.current = true;
    setLimitAnnounced(true);
    Analytics.noteLengthLimitReached({ surface: isEdit ? 'edit' : 'create' });
  }, [atLimit, draft.body.length, isEdit]);

  const errorId = `${ID}-error`;
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  // Browser Back, a route change or a reload with something typed asks first (mobile parity). Not while the post
  // is in flight: leaving then is allowed, and a failure parks the words for next time (NotesPage).
  const { prompt: leavePrompt } = useDiscardChangesGuard(dirty && !submitting, onClose);

  function requestClose(): void {
    if (submitting) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  function handleSubmit(e: FormEvent): void {
    e.preventDefault();
    if (!canSubmit || submitting) return;
    onSubmit();
  }

  function toggleCategory(category: CareNoteCategory): void {
    const selected = draft.categories.includes(category);
    onChange({
      ...draft,
      categories: selected
        ? draft.categories.filter((c) => c !== category)
        : [...draft.categories, category],
    });
  }

  function toggleDetails(): void {
    const next = !detailsOpen;
    setDetailsOpen(next);
    Analytics.noteDetailsToggled({ expanded: next });
  }

  const summaryValue = noteDetailsValue(draft, {
    mood: (m) => t(`notes:moods.${m}`),
    category: (c) => t(`notes:categories.${c}`),
  });
  // Before the page knows the recipient's today (a draft restored on arrival), the day is today.
  const summaryTitle = dateValue ? formatDay(dateValue) : t('notes:day.today');
  const submitLabel = isEdit ? t('notes:composer.saveNote') : t('notes:composer.post');

  return (
    <>
      <Modal
        title={isEdit ? t('notes:editNote') : t('notes:newNote')}
        onClose={requestClose}
        closeLabel={t('common:close')}
        size="lg"
        closeOnBackdropClick={false}
        dismissible={!submitting}
        initialFocusRef={bodyRef}
        secondaryAction={
          <>
            {!canSubmit && !isEdit ? (
              <p className="m-0 mr-auto self-center text-xs text-ink-3" role="status">
                {t('notes:postRequirementHint')}
              </p>
            ) : null}
            <Button variant="secondary" onClick={requestClose} disabled={submitting}>
              {t('common:cancel')}
            </Button>
          </>
        }
        footer={
          <>
            <Button
              type="submit"
              form={`${ID}-form`}
              offlineKind="save"
              loading={submitting}
              disabled={!canSubmit}
              data-testid="note-form-submit"
              aria-describedby={error ? errorId : undefined}
              className="border-[1.5px] border-transparent"
            >
              {submitLabel}
            </Button>
            {/* The LAST child: the footer's wrap-reverse puts it on the row ABOVE the buttons, so a failed
                write is on screen whenever the primary button is (announced without moving focus). */}
            {error ? (
              <p
                ref={errorRef}
                id={errorId}
                data-testid="note-form-error"
                role="alert"
                className="m-0 w-full min-w-0 text-sm text-terracotta-deep text-balance break-words"
              >
                {error}
              </p>
            ) : null}
          </>
        }
      >
        <form
          id={`${ID}-form`}
          onSubmit={handleSubmit}
          noValidate
          className="flex flex-col gap-4"
          data-testid="note-form"
          data-mode={mode}
        >
          {restored ? <NoteDraftRestoredLine onDiscard={restored.onDiscard} disabled={submitting} /> : null}

          <div>
            <TextArea
              ref={bodyRef}
              id={`${ID}-body`}
              label={t('notes:composer.placeholder')}
              hint={t('notes:shellSubtitle')}
              placeholder={t('notes:bodyPlaceholder')}
              value={draft.body}
              onChange={(e) => onChange({ ...draft, body: e.target.value })}
              maxLength={MAX_CARE_NOTE_LENGTH}
              // Read-only (not disabled: it keeps focus and stays announced) while the write is in flight, so
              // what is on screen is what was sent.
              readOnly={submitting}
              rows={6}
              className={`${INPUT_TEXT_CHAT} resize-none overflow-hidden`}
              aria-describedby={`${ID}-body-hint${showCounter ? ` ${counterId}` : ''}`}
            />
            {showCounter ? (
              <p
                id={counterId}
                data-testid={`${ID}-counter`}
                className={`m-0 mt-1 text-end text-xs ${atLimit ? 'text-ink-2' : 'text-ink-3'}`}
              >
                {t('notes:composer.charCount', {
                  count: numberFormat.format(count),
                  max: numberFormat.format(MAX_CARE_NOTE_LENGTH),
                })}
              </p>
            ) : null}
            {/* Polite live region, always mounted so the one announcement is spoken; filled once at the limit. */}
            <p className="sr-only" aria-live="polite" data-testid={`${ID}-limit-announcement`}>
              {limitAnnounced
                ? t('notes:composer.charLimitReached', {
                    max: numberFormat.format(MAX_CARE_NOTE_LENGTH),
                  })
                : ''}
            </p>
          </div>

          <div>
            <FieldLabel htmlFor={`${panelId}-trigger`}>{t('notes:detailsLabel')}</FieldLabel>
            <NoteDetailsSummaryRow
              title={summaryTitle}
              value={summaryValue}
              expanded={detailsOpen}
              panelId={panelId}
              onPress={toggleDetails}
            >
              <div className="flex flex-col gap-4 rounded-md border border-line-2 p-4">
                {today ? (
                  <div
                    className="flex flex-wrap items-end gap-x-3 gap-y-1"
                    data-testid={`${ID}-date-row`}
                  >
                    <DateField
                      id={`${ID}-date`}
                      label={t('notes:date.label')}
                      value={dateValue}
                      max={today}
                      today={today}
                      hint={isToday ? t('notes:date.today') : undefined}
                      error={futureError ? t('notes:date.futureError') : undefined}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (!next) return;
                        if (next > today) {
                          setFutureError(true);
                          return;
                        }
                        setFutureError(false);
                        // New: today = nothing sent (null). Edit: always the real date, so moving a
                        // past note back to today is a change, not a silent no-op.
                        onChange({ ...draft, noteDate: !isEdit && next === today ? null : next });
                      }}
                    />
                    {!isToday && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`${ID}-date-reset`}
                        onClick={() => {
                          setFutureError(false);
                          onChange({ ...draft, noteDate: isEdit ? today : null });
                        }}
                      >
                        {t('notes:date.reset')}
                      </Button>
                    )}
                  </div>
                ) : null}

                {/* The visible labels are aria-hidden: each chip row is a role="group" / radiogroup whose
                    aria-label carries the same name, so announcing the span too would double it. */}
                <div className="flex flex-col gap-1.5">
                  <span aria-hidden="true" className="text-xs font-medium text-ink-3">
                    {t('notes:composer.moodLabel')}
                  </span>
                  <ChipSelect
                    id={`${ID}-mood`}
                    label={t('notes:composer.moodLabel')}
                    options={CARE_NOTE_MOODS.map((mood) => ({
                      value: mood,
                      label: t(`notes:moods.${mood}`),
                    }))}
                    value={draft.mood}
                    onChange={(next) =>
                      onChange({ ...draft, mood: (next as CareNoteMood | null) ?? null })
                    }
                    maxRows={NOTE_CHIP_MAX_ROWS}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <span aria-hidden="true" className="text-xs font-medium text-ink-3">
                    {t('notes:composer.categoriesLabel')}
                  </span>
                  <div
                    ref={categoryRow.ref}
                    id={`${ID}-categories`}
                    role="group"
                    aria-label={t('notes:composer.categoriesLabel')}
                    data-layout={categoryRow.overflow ? 'scroll' : 'wrap'}
                    className={chipRowClass(categoryRow.overflow)}
                  >
                    {CARE_NOTE_CATEGORIES.map((category) => {
                      const selected = draft.categories.includes(category);
                      return (
                        <button
                          key={category}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => toggleCategory(category)}
                          className={chipClass(selected)}
                        >
                          {t(`notes:categories.${category}`)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </NoteDetailsSummaryRow>
          </div>
        </form>
      </Modal>

      {confirmDiscard && (
        <ConfirmDialog
          title={t('calendar:addEvent.firstRun.discard.title')}
          message={t('calendar:addEvent.firstRun.discard.message')}
          confirmLabel={t('calendar:addEvent.firstRun.discard.confirm')}
          cancelLabel={t('calendar:addEvent.firstRun.discard.keep')}
          destructive
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}
      {leavePrompt}
    </>
  );
}
