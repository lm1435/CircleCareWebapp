import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, ChipSelect, Icon, Text, TextField, Toggle } from '@/components/ui';
import { PickerTile } from '@/components/ui/PickerTile';
import { VALUE_TILE_LABEL } from '@/components/ui/ChoiceTileButton';
import {
  CHIP_UNSELECTED,
  CHOICE_TILE_BOX,
  CHOICE_TILE_LABEL,
  VALUE_TILE_CLEARABLE_BODY,
  VALUE_TILE_CLEARABLE_BOX,
  VALUE_TILE_CLEAR_BUTTON,
  choiceTileClass,
  choiceTileSubClass,
} from '@/components/ui/inputStyles';
import { TimeChips } from '@/components/calendar/TimeChips';
import { DoseSummaryLine } from '@/components/calendar/DoseSummaryLine';
import { DaysOfWeekPicker } from '@/components/calendar/DaysOfWeekPicker';
import { RemindersSummaryRow } from '@/components/calendar/RemindersSummaryRow';
import { formatDateForDisplay } from '@/components/calendar/dateMath';
import { useHourCycle } from '@/hooks/useHourCycle';
import { Analytics } from '@/lib/analytics';
import {
  peekFirstRunDraft,
  setFirstRunItem,
  type FirstRunItemDraft,
  type FirstRunMedRepeat,
  type FirstRunNeed,
  type FirstRunReminderFlags,
} from '@/lib/firstRunDraft';
import { DEFAULT_REMINDERS, draftedProps, isItemComplete, localDateIn } from '@/lib/firstRunItem';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { reminderSummary } from '@/lib/reminderSummary';
import { formatTimeOfDay } from '@/utils/timezone';
import { addDays } from '@/components/calendar/dateMath';
import { WarmHeading } from './WarmHeading';

/**
 * 1.4.6 page 5 (mocks 04 / 04b / 10-web): the ONE item chosen on page 4, typed before the account exists.
 *
 * A small form built from the main form's shared parts (TimeChips, DoseSummaryLine, DaysOfWeekPicker,
 * RemindersSummaryRow, PickerTile, ChipSelect) and the same words; never AddEventModal, which needs a circle and
 * calls the API. Nothing is sent here: the answer goes to the draft (lib/firstRunDraft) and is sent after the
 * account and the circle exist (lib/firstRunCreate `sendFirstRunItems`).
 *
 * Medication: no time is preselected (owner rule); "Add medication" stays disabled with "Pick a time to add it."
 * until one is tapped; When needed hides the time and reminders. Appointment: Day + Time, a time is required; a time
 * already past today is set for TOMORROW and the page says so (build 5: it was saved in the past, never on Today).
 * Task: Day, Any time by default (reminders off until a time is picked). Every type has "Skip for now".
 * Pre-account there is no drug-name lookup and no voice (both need an account), and no tips offer (Today asks).
 */
export interface FirstRunItemStepProps {
  need: FirstRunNeed;
  recipientName: string | null;
  isSelfCare: boolean;
  onDone: (added: boolean) => void;
}

const TITLE_MAX = 100;
/** Custom… (mobile parity, five): Once, Every other day, Some days, Monthly, Yearly. */
const CUSTOM_REPEATS: readonly FirstRunMedRepeat[] = ['once', 'every_other_day', 'days_of_week', 'monthly', 'yearly'];

/** The browser's wall clock as "HH:MM" (the recipient's zone is the browser's before the account exists). */
function localClock(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function FirstRunItemStep({ need, recipientName, isSelfCare, onDone }: FirstRunItemStepProps): ReactElement {
  const { t, i18n } = useTranslation(['calendar', 'circles', 'common']);
  const language = i18n.language || 'en';
  const hourCycle = useHourCycle();
  const uid = useId().replace(/:/g, '');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const today = localDateIn();

  // Back from the account page keeps what was typed (same type only).
  const [initial] = useState<FirstRunItemDraft | null>(() => {
    const item = peekFirstRunDraft()?.item ?? null;
    return item && item.type === need ? item : null;
  });
  const [title, setTitle] = useState(initial?.title ?? '');
  const [dosage, setDosage] = useState(initial?.dosage ?? '');
  const [showDosage, setShowDosage] = useState(!!initial?.dosage);
  const [date, setDate] = useState(initial?.date && initial.date >= today ? initial.date : today);
  const [endDate, setEndDate] = useState(initial?.endDate ?? '');
  const [repeat, setRepeat] = useState<FirstRunMedRepeat>(initial?.repeat ?? 'daily');
  const customChosen = CUSTOM_REPEATS.includes(repeat);
  const [customOpen, setCustomOpen] = useState(false);
  const [days, setDays] = useState<number[]>(initial?.days ?? [weekdayOf(today)]);
  const [reason, setReason] = useState(initial?.asNeededReason ?? '');
  const [times, setTimes] = useState<string[]>(initial?.times ?? []);
  const [taskTimeMode, setTaskTimeMode] = useState<'any' | 'pick'>(
    need === 'task' && (initial?.times.length ?? 0) > 0 ? 'pick' : 'any'
  );
  const [reminders, setReminders] = useState<FirstRunReminderFlags>(initial?.reminders ?? DEFAULT_REMINDERS);
  const [remindersOpen, setRemindersOpen] = useState(false);

  useEffect(() => {
    firstRunFunnel.viewed('first_item');
    headingRef.current?.focus();
  }, []);

  const name = recipientName ?? '';
  const heading =
    need === 'medication'
      ? isSelfCare
        ? t('circles:firstRun.whatTitleSelf')
        : t('circles:firstRun.whatTitle', { name })
      : need === 'appointment'
        ? isSelfCare
          ? t('circles:firstRun.v146.item.apptTitleSelf')
          : t('circles:firstRun.v146.item.apptTitle', { name })
        : t('circles:firstRun.v146.item.taskTitle');

  const asNeeded = need === 'medication' && repeat === 'as_needed';
  const effectiveTimes = asNeeded ? [] : need === 'task' && taskTimeMode === 'any' ? [] : times;
  // Add re-reads the clock, and redraws instead of moving the day unannounced.
  const [, setRedrawnAt] = useState(0);
  const timeHasPassed = (): boolean =>
    need === 'appointment' && !!effectiveTimes[0] && date === localDateIn() && effectiveTimes[0] <= localClock();
  const movedToTomorrow = timeHasPassed();
  const startDate = movedToTomorrow ? addDays(date, 1) : date;
  const item: FirstRunItemDraft = {
    type: need,
    title: title.trim(),
    date: startDate,
    times: effectiveTimes,
    reminders,
    ...(need === 'medication'
      ? {
          dosage: dosage.trim() || undefined,
          repeat,
          days: repeat === 'days_of_week' ? days : undefined,
          endDate: asNeeded || repeat === 'once' ? null : endDate || null,
          asNeededReason: asNeeded ? reason.trim() || undefined : undefined,
        }
      : {}),
  };
  const complete = isItemComplete(item);
  const needsTime = need !== 'task' && !asNeeded && effectiveTimes.length === 0;

  const clockText = (hhmm: string): string => {
    const [h, m] = hhmm.split(':').map(Number);
    return formatTimeOfDay(h, m, hourCycle, language as never);
  };
  const dayText = (day: string): string =>
    formatDateForDisplay(day, { weekday: 'short', month: 'short', day: 'numeric' }, language);

  const add = (): void => {
    if (!complete) {
      firstRunFunnel.failed('first_item', 'validation');
      return;
    }
    if (timeHasPassed() !== movedToTomorrow) {
      setRedrawnAt(Date.now());
      return;
    }
    setFirstRunItem(item);
    try {
      Analytics.firstRunItemDrafted({ ...draftedProps(item), movedToTomorrow });
    } catch {
      // Analytics never blocks the answer.
    }
    firstRunFunnel.completed('first_item');
    onDone(true);
  };
  const skip = (): void => {
    setFirstRunItem(null);
    firstRunFunnel.skipped('first_item');
    onDone(false);
  };

  const toggleTime = (time: string, _chip: unknown, wasOn: boolean): void => {
    setTimes((prev) => (wasOn ? prev.filter((x) => x !== time) : [...prev, time].slice(0, 4)));
  };

  // ── pieces ─────────────────────────────────────────────────────────────────────────────────────────
  const valueTile = (p: {
    kind: 'date' | 'time';
    inputId: string;
    label: string;
    value: string;
    display: string;
    onChange: (next: string) => void;
    min?: string;
    clear?: string;
    testId: string;
  }): ReactElement => {
    const content = (
      <>
        <span className={VALUE_TILE_LABEL}>{p.label}</span>{' '}
        <span className="flex max-w-full items-center gap-1 text-base font-medium text-ink">
          <span className="min-w-0 tabular-nums">{p.display}</span>
          {!(p.clear && p.value) && <Icon name="chevron-forward" size="inline" className="text-ink-2" />}
        </span>
      </>
    );
    if (p.clear && p.value) {
      return (
        <div className={`${VALUE_TILE_CLEARABLE_BOX} border-line-strong`} data-testid={`${p.testId}-box`}>
          <PickerTile
            kind={p.kind}
            inputId={p.inputId}
            inputLabel={p.label}
            testId={p.testId}
            value={p.value}
            today={today}
            min={p.min}
            clearLabel={null}
            className={VALUE_TILE_CLEARABLE_BODY}
            onChange={p.onChange}
          >
            {content}
          </PickerTile>
          <button
            type="button"
            aria-label={p.clear}
            onClick={() => p.onChange('')}
            className={VALUE_TILE_CLEAR_BUTTON}
          >
            <Icon name="close-outline" size="row" />
          </button>
        </div>
      );
    }
    return (
      <PickerTile
        kind={p.kind}
        inputId={p.inputId}
        inputLabel={p.label}
        testId={p.testId}
        value={p.value}
        today={today}
        min={p.min}
        clearLabel={null}
        className={`${CHOICE_TILE_BOX} w-full min-w-0 flex-1 cursor-pointer ${CHIP_UNSELECTED}`}
        onChange={p.onChange}
      >
        {content}
      </PickerTile>
    );
  };

  const sectionHeading = (id: string, text: string): ReactElement => (
    <Text variant="sectionTitle" as="h2" id={id} className="m-0 text-base!">
      {text}
    </Text>
  );

  const summary = reminderSummary({
    eventType: need,
    notificationsEnabled: reminders.notifications_enabled,
    reminderAtDue: reminders.reminder_at_due,
    reminder24h: reminders.reminder_24h,
    reminder1h: reminders.reminder_1h,
    reminder30m: reminders.reminder_30m,
    reminder15m: reminders.reminder_15m,
  });
  const set = (key: keyof FirstRunReminderFlags, next: boolean): void =>
    setReminders((prev) => ({ ...prev, [key]: next }));
  const remindersRow = asNeeded ? (
    <p className="m-0 text-sm text-ink-3" data-testid="as-needed-no-reminders">
      {t('addEvent.asNeeded.remindersNone')}
    </p>
  ) : effectiveTimes.length === 0 ? (
    <RemindersSummaryRow variant="off" />
  ) : (
    <RemindersSummaryRow
      variant="summary"
      summary={summary}
      expanded={remindersOpen}
      panelId={`fr-reminders-${uid}`}
      onPress={() => setRemindersOpen((open) => !open)}
    >
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0" data-testid="reminders-fieldset">
        <legend className="sr-only">{t('addEvent.reminders.section')}</legend>
        <Toggle
          id={`fr-notifications-${uid}`}
          label={t('addEvent.reminders.enable')}
          hint={t('addEvent.reminders.enableHint')}
          checked={reminders.notifications_enabled}
          onChange={(next) => set('notifications_enabled', next)}
        />
        {reminders.notifications_enabled && (
          <div className="flex flex-col gap-3 rounded-xl border border-line-2 p-3">
            <Checkbox
              label={t('addEvent.reminders.atTime')}
              hint={t('addEvent.reminders.atTimeHint')}
              checked={reminders.reminder_at_due}
              onChange={(next) => set('reminder_at_due', next)}
            />
            <div role="group" aria-labelledby={`fr-earlier-${uid}`} className="flex flex-col gap-2">
              <Text variant="label" as="span" id={`fr-earlier-${uid}`}>
                {t('addEvent.reminders.additional')}
              </Text>
              <Checkbox label={t('addEvent.reminders.h24')} checked={reminders.reminder_24h} onChange={(n) => set('reminder_24h', n)} />
              <Checkbox label={t('addEvent.reminders.h1')} checked={reminders.reminder_1h} onChange={(n) => set('reminder_1h', n)} />
              <Checkbox label={t('addEvent.reminders.m30')} checked={reminders.reminder_30m} onChange={(n) => set('reminder_30m', n)} />
              <Checkbox label={t('addEvent.reminders.m15')} checked={reminders.reminder_15m} onChange={(n) => set('reminder_15m', n)} />
            </div>
          </div>
        )}
      </fieldset>
    </RemindersSummaryRow>
  );

  const focusWhen = (): void => {
    document.getElementById('fr-item-date-tile')?.focus();
  };

  // An example per type (literal keys). Never one of the chips below it.
  const titlePlaceholder =
    need === 'medication'
      ? t('circles:firstRun.v146.item.placeholderMedication')
      : need === 'appointment'
        ? t('circles:firstRun.v146.item.placeholderAppointment')
        : t('circles:firstRun.v146.item.placeholderTask');
  const titleField = (
    <TextField
      id="fr-item-title"
      name="title"
      // Appointment and task: the question above names the box, as on the name page (and mobile). Read out, not shown.
      label={
        need === 'medication' ? (
          t('addEvent.fields.medicationName')
        ) : (
          <span className="sr-only">{t('addEvent.fields.title')}</span>
        )
      }
      placeholder={titlePlaceholder}
      // No drug-name lookup before the account (it needs one); autofill off: it is not about the person typing.
      autoComplete="off"
      maxLength={TITLE_MAX}
      value={title}
      onChange={(e) => setTitle(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          focusWhen();
        }
      }}
      data-testid="fr-item-title"
    />
  );

  const suggestions =
    need === 'appointment'
      ? [t('addEvent.titleSuggestions.appointment.labWork'), t('addEvent.titleSuggestions.appointment.followUp')]
      : need === 'task'
        ? [t('addEvent.titleSuggestions.task.groceryRun'), t('addEvent.titleSuggestions.task.checkInCall')]
        : [];

  const doseSummary =
    need === 'medication' && !asNeeded && effectiveTimes.length > 0
      ? repeat === 'daily'
        ? t('addEvent.simple.doseSummaryDaily', {
            count: effectiveTimes.length,
            times: [...effectiveTimes].sort().map(clockText).join(', '),
          })
        : t('addEvent.simple.doseSummary', {
            count: effectiveTimes.length,
            times: [...effectiveTimes].sort().map(clockText).join(', '),
          })
      : null;

  const addLabel =
    need === 'medication'
      ? t('addEvent.simple.addMedication')
      : need === 'appointment'
        ? t('addEvent.simple.addAppointment')
        : t('addEvent.simple.addTask');

  return (
    // Mock 04: the "When?" and "What time?" choices are two-column tiles with the 16px radius (mobile parity);
    // scoped here so the shared AddEventModal parts keep their own look.
    <div
      className="flex flex-col gap-6 [&_.rounded-2xl]:rounded-lg! [&_[data-testid=time-chip-row]]:grid! [&_[data-testid=time-chip-row]]:grid-cols-2 [&_[data-testid=time-chip-row]_button]:w-full [&_[data-testid=fr-time-other]]:col-span-2 [&_[data-testid=fr-time-other]]:w-full"
      data-testid="first-run-item"
      data-item-type={need}
    >
      <WarmHeading ref={headingRef} subtitle={t('circles:firstRun.v146.sub.item')}>
        {heading}
      </WarmHeading>

      <div className="flex flex-col gap-3">
        {titleField}
        {suggestions.length > 0 && title.trim() === '' ? (
          <ChipSelect
            id={`fr-suggestions-${uid}`}
            label={t('addEvent.titleSuggestions.label')}
            options={suggestions}
            value={null}
            allowDeselect={false}
            onChange={(next) => {
              if (next) setTitle(next);
            }}
          />
        ) : null}
        {need === 'medication' &&
          (showDosage ? (
            <TextField
              id="fr-item-dosage"
              name="dosage"
              label={t('circles:firstRun.dosageLabel')}
              placeholder={t('circles:firstRun.dosagePlaceholder')}
              autoComplete="off"
              maxLength={100}
              value={dosage}
              onChange={(e) => setDosage(e.target.value)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setShowDosage(true)}
              className="inline-flex min-h-[44px] items-center self-start text-sm font-semibold text-moss"
            >
              {t('circles:firstRun.addDosage')}
            </button>
          ))}
      </div>

      <section aria-labelledby={`fr-when-${uid}`} className="flex flex-col gap-3">
        {sectionHeading(`fr-when-${uid}`, t('addEvent.simple.when'))}
        {need === 'medication' ? (
          <>
            {!asNeeded && (
              <div className="grid grid-cols-2 gap-2">
                {valueTile({
                  kind: 'date',
                  inputId: 'fr-item-date',
                  label: t('addEvent.simple.starts'),
                  value: date,
                  display: dayText(date),
                  min: today,
                  testId: 'fr-item-starts',
                  onChange: (next) => setDate(next && next >= today ? next : today),
                })}
                {repeat === 'once' ? null : valueTile({
                  kind: 'date',
                  inputId: 'fr-item-end',
                  label: t('addEvent.simple.repeatsUntil'),
                  value: endDate,
                  display: endDate ? dayText(endDate) : t('addEvent.simple.never'),
                  min: date,
                  clear: t('addEvent.simple.clearRepeatEnd'),
                  testId: 'fr-item-repeats-until',
                  onChange: (next) => setEndDate(next && next >= date ? next : ''),
                })}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2 *:w-full" data-testid="fr-repeat-tiles">
              <ChipSelect
                id={`fr-repeat-${uid}`}
                label={t('addEvent.simple.when')}
                variant="tile"
                contents
                allowDeselect={false}
                options={[
                  { value: 'daily', label: t('addEvent.simple.everyDay') },
                  { value: 'weekly', label: t('addEvent.simple.everyWeek') },
                  { value: 'as_needed', label: t('addEvent.simple.whenNeeded') },
                ]}
                value={customChosen ? null : repeat}
                onChange={(next) => {
                  if (!next) return;
                  setRepeat(next as FirstRunMedRepeat);
                  setCustomOpen(false);
                }}
              />
              <button
                type="button"
                aria-expanded={customOpen || customChosen}
                aria-controls={`fr-repeat-custom-${uid}`}
                data-testid="fr-repeat-custom"
                className={`${choiceTileClass(customChosen)} cursor-pointer`}
                onClick={() => setCustomOpen((open) => !open)}
              >
                <span className={CHOICE_TILE_LABEL}>{t('addEvent.simple.custom')}</span>
              </button>
            </div>
            {(customOpen || customChosen) && (
              <div id={`fr-repeat-custom-${uid}`} className="flex flex-col gap-2" data-testid="fr-repeat-custom-panel">
                <Text variant="eyebrow" as="p" className="m-0">
                  {t('addEvent.simple.customHeading')}
                </Text>
                <div className="grid grid-cols-2 gap-2 *:w-full">
                  <ChipSelect
                    id={`fr-repeat-custom-options-${uid}`}
                    label={t('addEvent.simple.customHeading')}
                    variant="tile"
                    contents
                    allowDeselect={false}
                    options={[
                      { value: 'once', label: t('addEvent.simple.once') },
                      { value: 'every_other_day', label: t('addEvent.simple.everyOtherDay') },
                      { value: 'days_of_week', label: t('addEvent.simple.someDays') },
                      { value: 'monthly', label: t('addEvent.simple.monthly') },
                      { value: 'yearly', label: t('addEvent.simple.yearly') },
                    ]}
                    value={customChosen ? repeat : null}
                    onChange={(next) => {
                      if (next) setRepeat(next as FirstRunMedRepeat);
                    }}
                  />
                </div>
                {repeat === 'days_of_week' && (
                  <DaysOfWeekPicker
                    id={`fr-days-${uid}`}
                    label={t('addEvent.simple.someDays')}
                    selected={days}
                    onChange={setDays}
                    language={language}
                  />
                )}
              </div>
            )}
            {asNeeded && (
              <TextField
                id="fr-item-reason"
                name="as_needed_reason"
                label={t('addEvent.asNeeded.reason')}
                placeholder={t('addEvent.asNeeded.reasonPlaceholder')}
                autoComplete="off"
                maxLength={100}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
          </>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {valueTile({
              kind: 'date',
              inputId: 'fr-item-date',
              label: t('circles:firstRun.v146.item.day'),
              value: startDate,
              display: dayText(startDate),
              min: today,
              testId: 'fr-item-day',
              onChange: (next) => setDate(next && next >= today ? next : today),
            })}
            {need === 'appointment' || taskTimeMode === 'pick'
              ? valueTile({
                  kind: 'time',
                  inputId: 'fr-item-time',
                  label: t('circles:firstRun.v146.item.time'),
                  value: times[0] ?? '',
                  display: times[0] ? clockText(times[0]) : t('addEvent.simple.pickTime'),
                  testId: 'fr-item-time',
                  onChange: (next) => setTimes(next ? [next.slice(0, 5)] : []),
                })
              : null}
          </div>
        )}
        {need === 'appointment' && (
          // Always mounted: a live region that appears together with its text is often not announced.
          <p role="status" className="m-0 text-sm text-amber-deep empty:hidden" data-testid="fr-item-time-passed">
            {movedToTomorrow ? t('circles:firstRun.v146.item.timePassed', { time: clockText(effectiveTimes[0]) }) : ''}
          </p>
        )}
        {need === 'task' && (
          <ChipSelect
            id={`fr-task-time-${uid}`}
            label={t('addEvent.simple.whatTime')}
            allowDeselect={false}
            options={[
              { value: 'any', label: t('addEvent.simple.anyTime') },
              { value: 'pick', label: t('addEvent.simple.pickTime') },
            ]}
            value={taskTimeMode}
            onChange={(next) => {
              if (next === 'pick' || next === 'any') setTaskTimeMode(next);
            }}
          />
        )}
      </section>

      {need === 'medication' && !asNeeded && (
        <section aria-labelledby={`fr-what-time-${uid}`} className="flex flex-col gap-3">
          <div>
            {sectionHeading(`fr-what-time-${uid}`, t('addEvent.simple.whatTime'))}
            <p id={`fr-time-hint-${uid}`} className="m-0 mt-[3px] text-sm leading-[21px] text-ink-3">
              {t('addEvent.simple.doseTimesHint')}
            </p>
          </div>
          <TimeChips
            id={`fr-time-chips-${uid}`}
            values={times}
            hourCycle={hourCycle}
            multiple
            full={times.length >= 4}
            describedBy={`fr-time-hint-${uid}`}
            onToggle={toggleTime}
            onChangeCustom={(slot, next) =>
              setTimes((prev) => prev.map((x, i) => (i === slot ? next.slice(0, 5) : x)))
            }
            onRemoveCustom={(_slot, time) => setTimes((prev) => prev.filter((x) => x !== time))}
            other={
              <PickerTile
                kind="time"
                inputId={`fr-time-other-${uid}`}
                inputLabel={t('addEvent.simple.otherTime')}
                testId="fr-time-other"
                value=""
                disabled={times.length >= 4}
                onChange={(next) => {
                  const hhmm = next.slice(0, 5);
                  if (hhmm && !times.includes(hhmm)) setTimes((prev) => [...prev, hhmm].slice(0, 4));
                }}
                className={`${choiceTileClass(false)} cursor-pointer`}
              >
                <span className={CHOICE_TILE_LABEL}>{t('addEvent.simple.otherEllipsis')}</span>
                <span aria-hidden="true" className={`${choiceTileSubClass(false)} invisible`}>
                  {' '}
                </span>
              </PickerTile>
            }
          />
          <DoseSummaryLine text={doseSummary} />
        </section>
      )}

      {remindersRow}

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          size="md"
          fullWidth
          disabled={!complete}
          aria-describedby={needsTime ? `fr-pick-time-${uid}` : undefined}
          onClick={add}
          data-testid="fr-item-add"
        >
          {addLabel}
        </Button>
        {needsTime ? (
          <p id={`fr-pick-time-${uid}`} className="m-0 text-center text-sm text-ink-3" data-testid="fr-item-pick-time">
            {t('circles:firstRun.v146.item.pickTime')}
          </p>
        ) : null}
        <Button type="button" variant="ghost" size="md" fullWidth onClick={skip} data-testid="fr-item-skip">
          {t('circles:firstRun.v146.item.skip')}
        </Button>
      </div>
    </div>
  );
}
