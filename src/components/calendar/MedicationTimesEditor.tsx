import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, Icon, Spinner } from '@/components/ui';
import { PickerTile } from '@/components/ui/PickerTile';
import { choiceTileClass, choiceTileSubClass, CHOICE_TILE_LABEL } from '@/components/ui/inputStyles';
import { MED_TIME_CHIPS } from '@/lib/medTimeOfDay';
import { formatDoseClock } from '@/utils/medicationLinkCopy';
import type { HourCycle } from '@/utils/hourCycle';
import {
  clockInUse,
  timesFull,
  type EditTimesFacts,
  type PendingTimes,
} from '@/utils/medicationEditTimes';
import { TimeChipContent, dayPartLabel } from './TimeChips';
import { DoseDuplicateNote } from './DoseSummaryLine';

/**
 * EDIT MEDICATION, "What time?" opened (1.4.6, owner approval 12-05, V2: docs/mocks-146/edit-times/03-05, 07,
 * 12-edit-collapsed-times). Mobile twin: `MedicationTimesEditor`.
 *
 *   Editing 8:00 AM  [Change time]        the opened time; moving it asks nothing (a time in the list is refused)
 *   Also taken at                          the other linked times, each with its own dose and Discontinue
 *     12:00 PM  500 mg   Discontinue       asks first; then struck through, "Discontinues when you save", Undo
 *     9:00 PM  New       Remove            a pending new time, with the form's dose, "Starts with its next dose"
 *   + Add a time                           an inline pick with NOTHING selected; off at 4 times, saying why
 *
 * Nothing here writes: every change is pending until Save (the form's `persist`).
 */
export interface MedicationTimesEditorProps {
  /** The opened time on the recipient's clock (`HH:MM`), '' when none. */
  ownClock: string;
  /** `null` while unknown (roster loading or unreadable): the opened time alone, no list, no add. */
  facts: EditTimesFacts | null;
  factsPending: boolean;
  pending: PendingTimes;
  /** The dose the form will save (a new time takes it). */
  dose: string;
  /** The medication's name and dose, for the Discontinue question. */
  label: string;
  hourCycle: HourCycle;
  /** A time Change time or Add a time refused because it is already in the list (shown as a note). */
  duplicateTime: string | null;
  timeError?: string;
  describedBy?: string;
  disabled?: boolean;
  onChangeOwnTime: (next: string) => void;
  onDiscontinue: (rootId: string) => void;
  onUndo: (rootId: string) => void;
  onAdd: (clock: string) => void;
  onRemoveAdd: (clock: string) => void;
}

export function MedicationTimesEditor({
  ownClock,
  facts,
  factsPending,
  pending,
  dose,
  label,
  hourCycle,
  duplicateTime,
  timeError,
  describedBy,
  disabled = false,
  onChangeOwnTime,
  onDiscontinue,
  onUndo,
  onAdd,
  onRemoveAdd,
}: MedicationTimesEditorProps): ReactElement {
  const { t } = useTranslation(['calendar', 'common']);
  const [asking, setAsking] = useState<{ rootId: string; clock: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const clock = (hhmm: string): string => (hhmm ? formatDoseClock(hhmm, hourCycle) : '');
  const full = facts ? timesFull(facts, pending) : false;
  const ownText = ownClock ? clock(ownClock) : t('editMedication.noTimeYet');

  const freePresets = facts
    ? MED_TIME_CHIPS.filter((chip) => !clockInUse(facts, pending, ownClock, chip.time))
    : [];

  return (
    <div className="flex flex-col gap-3" data-testid="med-times-editor">
      {/* The opened time: "Editing 8:00 AM" with its own Change time (the picker writes #scheduled_time). */}
      <div
        className={`flex items-center gap-3 rounded-2xl border-2 px-4 py-3 ${timeError ? 'border-terracotta' : 'border-ink'}`}
        data-testid="med-times-own"
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium text-ink-2">{t('editMedication.editing')}</span>
          <span className="text-lg font-semibold tabular-nums text-ink" data-testid="med-times-own-clock">
            {ownText}
          </span>
        </div>
        <PickerTile
          kind="time"
          inputId="scheduled_time"
          inputLabel={t('addEvent.simple.otherTime')}
          testId="med-times-change-time"
          value={ownClock}
          disabled={disabled}
          describedBy={describedBy}
          invalid={!!timeError}
          ariaLabel={`${t('editMedication.changeTime')}, ${ownText}`}
          onChange={onChangeOwnTime}
          className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center rounded-lg border-[1.5px] border-line-strong bg-transparent px-4 py-2 text-sm font-semibold text-ink hover:border-ink"
        >
          {t('editMedication.changeTime')}
        </PickerTile>
      </div>

      {factsPending && !facts && (
        <div className="flex justify-center py-1" data-testid="med-times-loading">
          <Spinner />
        </div>
      )}

      {facts && (facts.others.length > 0 || pending.adds.length > 0) && (
        <div className="flex flex-col gap-1.5">
          <span id="med-times-also" className="px-1 text-sm font-medium text-ink-2">
            {t('editMedication.alsoTakenAt')}
          </span>
          <ul
            aria-labelledby="med-times-also"
            className="m-0 flex list-none flex-col divide-y divide-line overflow-hidden rounded-2xl bg-bg-2 p-0"
            data-testid="med-times-others"
          >
            {facts.others.map((row) => {
              const stopping = pending.discontinue.includes(row.rootId);
              return (
                <li
                  key={row.rootId}
                  className="flex items-center gap-3 px-4 py-2.5"
                  data-testid="med-times-other"
                  data-state={stopping ? 'discontinue' : 'active'}
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className={`text-base tabular-nums ${stopping ? 'text-ink-3 line-through' : 'text-ink'}`}>
                      {clock(row.clock)}
                    </span>
                    <span className="text-sm text-ink-2">
                      {stopping ? t('editMedication.discontinuesOnSave') : row.dose || t('linkedEdit.noDose')}
                    </span>
                  </div>
                  {stopping ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      aria-label={t('editMedication.undoLabel', { time: clock(row.clock) })}
                      onClick={() => onUndo(row.rootId)}
                    >
                      {t('editMedication.undo')}
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      tone="neutral"
                      size="sm"
                      disabled={disabled}
                      aria-label={t('editMedication.discontinueButton', { time: clock(row.clock) })}
                      onClick={() => setAsking({ rootId: row.rootId, clock: row.clock })}
                    >
                      {t('discontinueMed.discontinue')}
                    </Button>
                  )}
                </li>
              );
            })}
            {pending.adds.map((added) => (
              <li key={added} className="flex items-center gap-3 px-4 py-2.5" data-testid="med-times-new">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-2">
                    <span className="text-base font-semibold tabular-nums text-ink">{clock(added)}</span>
                    <span className="rounded-full border border-ink px-1.5 text-xs font-semibold text-ink">
                      {t('editMedication.new')}
                    </span>
                  </span>
                  <span className="text-sm text-ink-2" data-testid="med-times-new-dose">
                    {dose.trim()
                      ? t('editMedication.startsNextWithDose', { dose: dose.trim() })
                      : t('editMedication.startsNext')}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  tone="neutral"
                  size="sm"
                  disabled={disabled}
                  aria-label={t('editMedication.removeNewLabel', { time: clock(added) })}
                  onClick={() => onRemoveAdd(added)}
                >
                  <Icon name="close-outline" size="inline" />
                  {t('editMedication.remove')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {facts && picking && !full && (
        <div className="flex flex-col gap-2 rounded-2xl border border-line-strong p-3" data-testid="med-times-add-panel">
          <span id="med-times-add-title" className="text-sm font-semibold text-ink">
            {t('editMedication.addTime')}
          </span>
          <span className="text-sm text-ink-2">{t('editMedication.addPickHint')}</span>
          <div role="group" aria-labelledby="med-times-add-title" className="flex flex-wrap gap-2">
            {freePresets.map((chip) => (
              <button
                key={chip.id}
                type="button"
                data-testid={`med-times-add-${chip.id}`}
                className={`${choiceTileClass(false)} cursor-pointer`}
                disabled={disabled}
                onClick={() => {
                  setPicking(false);
                  onAdd(chip.time);
                }}
              >
                <TimeChipContent time={clock(chip.time)} label={dayPartLabel(t, chip.id)} on={false} mark />
              </button>
            ))}
            <PickerTile
              kind="time"
              inputId="add_time"
              inputLabel={t('editMedication.addTime')}
              testId="med-times-add-other"
              value=""
              disabled={disabled}
              onChange={(next) => {
                if (!next) return;
                setPicking(false);
                onAdd(next);
              }}
              className={`${choiceTileClass(false)} cursor-pointer`}
            >
              <span className={CHOICE_TILE_LABEL}>{t('addEvent.simple.otherEllipsis')}</span>{' '}
              <span className={choiceTileSubClass(false)}>{t('addEvent.simple.anyTime')}</span>
            </PickerTile>
          </div>
          <Button variant="ghost" tone="neutral" size="sm" className="self-start" onClick={() => setPicking(false)}>
            {t('common:cancel')}
          </Button>
        </div>
      )}

      {facts && !(picking && !full) && (
        <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            disabled={disabled || full}
            aria-describedby={full ? 'med-times-cap' : undefined}
            data-testid="med-times-add"
            onClick={() => setPicking(true)}
          >
            <Icon name="add-outline" size="inline" />
            {t('editMedication.addTime')}
          </Button>
          {full && (
            <p id="med-times-cap" className="m-0 px-1 text-sm text-ink-2" data-testid="med-times-cap">
              {t('editMedication.capReached')}
            </p>
          )}
        </div>
      )}

      <DoseDuplicateNote time={duplicateTime} />

      {asking && (
        <ConfirmDialog
          title={t('editMedication.discontinueTitle', { time: clock(asking.clock) })}
          message={
            <div className="flex flex-col gap-3" data-testid="med-times-discontinue-question">
              <p className="m-0">
                {t('discontinueMed.confirmSingleTimeMessage', { name: label, time: clock(asking.clock) })}
              </p>
              <p className="m-0 font-semibold text-ink">{t('editMedication.nothingUntilSave')}</p>
            </div>
          }
          confirmLabel={t('editMedication.discontinueButton', { time: clock(asking.clock) })}
          cancelLabel={t('common:cancel')}
          closeLabel={t('common:cancel')}
          closeAsText
          onConfirm={() => {
            onDiscontinue(asking.rootId);
            setAsking(null);
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </div>
  );
}
