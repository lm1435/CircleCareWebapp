import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarEvent } from '@/api/calendarEvents';
import { Card, Icon, Text } from '@/components/ui';
import { useHourCycle } from '@/hooks/useHourCycle';
import { formatEventTimeCompact, zoneReferenceInstant } from '@/utils/timezone';
import { formatDateForDisplay, getWeekdayName, isSameMonth } from './dateMath';
import { eventNoteCount } from './eventChipMeta';
import { AsNeededDayRow, AsNeededRing } from './AsNeededDayRow';
import type { AsNeededDayEntry } from './asNeededByDay';
import {
  EVENT_TYPE_DOT_CLASS,
  getEventListCardClass,
  getEventTextClass,
  getMedicationStatus,
  hidesUnloggedDoseTime,
  isInactiveMedication,
} from './eventStyles';

export interface MonthViewProps {
  /** 42 YYYY-MM-DD strings (6 Sunday-first weeks) covering the month grid. */
  gridDays: string[];
  /** First day (YYYY-MM-01) of the month being displayed. */
  monthStart: string;
  eventsByDay: Map<string, CalendarEvent[]>;
  careRecipientTimezone: string;
  /** Today's date string IN THE CARE RECIPIENT'S TIMEZONE. */
  todayStr: string;
  onEventClick: (event: CalendarEvent) => void;
  /** Days with logged as-needed doses (recipient-zone days). Optional: no marker without it. */
  asNeededByDay?: Map<string, AsNeededDayEntry[]>;
  onAsNeededOpen?: (entry: AsNeededDayEntry) => void;
  /** When provided, clicking a day cell opens that day (Day view) instead of the side panel. */
  onDayOpen?: (day: string) => void;
}

const MAX_DOTS = 3;
const WEEKDAY_INDEXES = [0, 1, 2, 3, 4, 5, 6]; // 0=Sun..6=Sat
const EMPTY_DAY_EVENTS: CalendarEvent[] = [];
const EMPTY_AS_NEEDED: AsNeededDayEntry[] = [];

/**
 * Month view (plan Task 19): classic 6-week grid. Day cells show event dots
 * (capped at 3, then "+N"). Clicking a day opens a side panel listing that
 * day's events; clicking an event opens the detail modal. Outside-month days
 * are dimmed; today is highlighted.
 */
export function MonthView({
  gridDays,
  monthStart,
  eventsByDay,
  careRecipientTimezone,
  todayStr,
  onEventClick,
  asNeededByDay,
  onAsNeededOpen,
  onDayOpen,
}: MonthViewProps): ReactElement {
  const { t } = useTranslation(['calendar', 'common', 'meds']);
  // Viewer's 12h/24h clock — every rendered time goes through it.
  const hourCycle = useHourCycle();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  const selectedEvents = selectedDay
    ? (eventsByDay.get(selectedDay) ?? EMPTY_DAY_EVENTS)
    : EMPTY_DAY_EVENTS;
  const selectedAsNeeded = selectedDay
    ? (asNeededByDay?.get(selectedDay) ?? EMPTY_AS_NEEDED)
    : EMPTY_AS_NEEDED;

  return (
    // Explicit single track below lg: an implicit `auto` track sizes to the
    // panel's min-content, and one long unbreakable event title (min-content of
    // a `truncate` span is still its longest word) widened the track past the
    // page, clipping the time and the note badge off the right edge at phone
    // width. `minmax(0,1fr)` lets the title truncate instead.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 tabular-nums lg:grid-cols-[minmax(0,1fr)_18rem]">
      <Card
        variant="outlined"
        padding="none"
        role="grid"
        aria-label={t('calendar:monthViewLabel')}
      >
        {/* Weekday headers — names via Intl with the active locale */}
        <div role="row" className="grid grid-cols-7 border-b border-line-2">
          {WEEKDAY_INDEXES.map((dayIndex) => (
            <div
              key={dayIndex}
              role="columnheader"
              aria-label={getWeekdayName(dayIndex, 'long')}
              className="p-2 text-center"
            >
              {/* Visible short name participates in the accessible tree too
                  (review 2026-09-05, WCAG 2.5.3): `aria-label` below still
                  carries the full weekday name, which contains this text. */}
              <Text variant="mono" as="span">
                {getWeekdayName(dayIndex, 'short')}
              </Text>
            </div>
          ))}
        </div>

        {/* Each week is its own 7-col grid, stacked in normal flow — visually
            identical to one continuous 42-cell grid (every row divides the
            SAME container width into 7 equal columns, so columns still
            align across weeks) but with a real `role="row"` ancestor for
            every `gridcell` (review 2026-09-05: axe aria-required-parent /
            1.3.1 — a `grid` may not own a `gridcell` directly). */}
        {Array.from({ length: gridDays.length / 7 }, (_, week) => week).map((week) => (
          <div key={week} role="row" className="grid grid-cols-7">
            {gridDays.slice(week * 7, week * 7 + 7).map((day, col) => {
              const events = eventsByDay.get(day) ?? EMPTY_DAY_EVENTS;
              const inMonth = isSameMonth(day, monthStart);
              const isToday = day === todayStr;
              const isSelected = day === selectedDay;
              const hasAsNeeded = (asNeededByDay?.get(day)?.length ?? 0) > 0;
              return (
                <div
                  key={day}
                  role="gridcell"
                  className={`min-h-20 border-line-2 p-1 ${col !== 0 ? 'border-l' : ''} ${
                    week > 0 ? 'border-t' : ''
                  } ${inMonth ? '' : 'bg-bg-2/60'}`}
                >
                  <button
                    type="button"
                    data-date={day}
                    aria-pressed={isSelected}
                    // Today is a filled circle on screen; say it too (WCAG 1.3.1 / 1.4.1).
                    aria-current={isToday ? 'date' : undefined}
                    aria-label={`${formatDateForDisplay(day, {
                      weekday: 'long',
                      month: 'long',
                      day: 'numeric',
                    })}, ${t('calendar:eventCount', { count: events.length })}${
                      hasAsNeeded ? `, ${t('meds:asNeeded.calendar.cellHint')}` : ''
                    }`}
                    onClick={() => (onDayOpen ? onDayOpen(day) : setSelectedDay(day))}
                    className={`flex h-full w-full flex-col items-center gap-1 rounded-lg p-1 text-center hover:bg-bg-2 ${
                      isSelected ? 'bg-bg-2 ring-1 ring-line' : ''
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-sm ${
                        isToday
                          ? 'bg-ink font-medium text-cream'
                          : inMonth
                            ? 'text-ink'
                            : 'text-ink-3'
                      }`}
                    >
                      {formatDateForDisplay(day, { day: 'numeric' })}
                    </span>
                    {(events.length > 0 || hasAsNeeded) && (
                      <span aria-hidden="true" className="flex items-center gap-1">
                        {events.slice(0, MAX_DOTS).map((event, dotIndex) => (
                          <span
                            key={`${event.id}_${dotIndex}`}
                            className={`h-1.5 w-1.5 rounded-full ${EVENT_TYPE_DOT_CLASS[event.event_type]}`}
                          />
                        ))}
                        {hasAsNeeded && <AsNeededRing />}
                        {events.length > MAX_DOTS && (
                          // Same inline mono-scale utilities as WeekView's
                          // all-day overflow control (review 2026-09-05), so
                          // the two views' "+N" overflow reads identically.
                          <span className="font-normal tracking-wider text-[11px] leading-[14px] text-ink-3">
                            +{events.length - MAX_DOTS}
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </Card>

      {/* Side panel — selected day's events, click-through to the modal */}
      <Card
        as="aside"
        variant="outlined"
        padding="sm"
        aria-label={t('calendar:dayPanelLabel')}
      >
        {selectedDay ? (
          <>
            <h3 className="m-0 text-lg font-semibold text-ink">
              {formatDateForDisplay(selectedDay, {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
              })}
            </h3>
            {selectedEvents.length === 0 && selectedAsNeeded.length === 0 ? (
              <p className="m-0 mt-3 text-sm text-ink-3">{t('calendar:noEventsDay')}</p>
            ) : (
              <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0">
                {selectedAsNeeded.map((entry) => (
                  <li key={`prn_${entry.eventId}`}>
                    <AsNeededDayRow entry={entry} onOpen={(e) => onAsNeededOpen?.(e)} />
                  </li>
                ))}
                {selectedEvents.map((event) => {
                  const status = getMedicationStatus(event, careRecipientTimezone);
                  const title = event.medication_name || event.title;
                  // A past day nobody answered prints no clock time (its
                  // virtual occurrence carries the NEW time after a time edit).
                  const timeLabel = hidesUnloggedDoseTime(event, careRecipientTimezone)
                    ? null
                    : event.scheduled_time
                    ? formatEventTimeCompact(
                        event.scheduled_time,
                        careRecipientTimezone,
                        hourCycle,
                        zoneReferenceInstant(event.scheduled_date)
                      )
                    : t('calendar:allDay');
                  // Historical doses of a discontinued medication stay on the
                  // calendar with their confirmation status intact; they are
                  // marked "Inactive" in TEXT (never color alone — WCAG 1.4.1)
                  // and the same word joins the row's accessible name.
                  const inactive = isInactiveMedication(event);
                  const inactiveLabel = (event.deleted ? t('calendar:discontinueMed.deletedBadge') : t('calendar:discontinueMed.inactiveBadge'));
                  // Mobile's month (and day) list card marks an event that has
                  // notes with the document icon; no assignee there, so none
                  // here either. Web prints the count beside the icon (the same
                  // badge the week chip uses) and speaks it — an icon alone
                  // would have no text alternative.
                  const noteCount = eventNoteCount(event);
                  return (
                    <li key={`${event.id}_${event.scheduled_date}`}>
                      <button
                        type="button"
                        data-event-type={event.event_type}
                        data-med-status={status ?? undefined}
                        aria-label={[
                          title,
                          t(`calendar:eventTypes.${event.event_type}`),
                          timeLabel,
                          status && status !== 'pending' ? t(`calendar:status.${status}`) : null,
                          inactive ? inactiveLabel : null,
                          noteCount > 0
                            ? t('calendar:notes.noteCount', { count: noteCount })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                        onClick={() => onEventClick(event)}
                        className={`block min-h-[44px] w-full rounded p-1.5 text-left ${getEventListCardClass(event, status)}`}
                      >
                        <span className="flex items-baseline gap-1.5">
                          {/* Not <Text variant="mono">: getEventTextClass's color MUST
                              win over the variant's own text-ink-3, and both would be
                              plain utilities in the same cascade layer — order between
                              them in the compiled stylesheet is not guaranteed. The
                              mono scale is inlined with no color of its own instead, so
                              getEventTextClass supplies the only color utility here. */}
                          <span
                            className={`min-w-0 flex-1 truncate text-xs font-normal leading-tight tracking-wider ${getEventTextClass(event, status)} ${
                              status === 'skipped' ? 'line-through' : ''
                            }`}
                          >
                            {title}
                          </span>
                          {inactive && (
                            <span
                              className={`shrink-0 text-[11px] font-normal leading-tight tracking-wider ${getEventTextClass(event, status)}`}
                            >
                              {inactiveLabel}
                            </span>
                          )}
                          {timeLabel && (
                            <span
                              className={`shrink-0 text-[11px] font-normal leading-tight tracking-wider ${getEventTextClass(event, status)}`}
                            >
                              {timeLabel}
                            </span>
                          )}
                          {noteCount > 0 && (
                            <span
                              data-testid="event-chip-notes"
                              aria-hidden="true"
                              className={`flex shrink-0 items-center gap-0.5 self-center text-[11px] font-normal leading-tight ${getEventTextClass(event, status)}`}
                            >
                              <Icon name="document-text" size={10} />
                              {noteCount}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : (
          <p className="m-0 text-sm text-ink-3">{t('calendar:selectDayHint')}</p>
        )}
      </Card>
    </div>
  );
}
