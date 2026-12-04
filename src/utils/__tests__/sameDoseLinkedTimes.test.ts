import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/api/calendarEvents';
import { getSameDoseLinkedTimes } from '@/utils/medicationGrouping';

/** Which times the "change both?" question is about (docs/medication-rules.md). Same cases on web and mobile. */
const TODAY = '2026-12-03';
const row = (id: string, over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id,
    circle_id: 'c',
    event_type: 'medication',
    title: 'Ibuprofen',
    medication_name: 'Ibuprofen',
    medication_dosage: '300mg',
    scheduled_date: '2026-12-01',
    scheduled_time: '08:00:00',
    recurrence_rule: 'daily',
    ...over,
  }) as CalendarEvent;

const main = row('main');
const noon = row('noon', { scheduled_time: '12:00:00', refill_group_id: 'main' });
const evening = row('evening', { scheduled_time: '18:00:00', refill_group_id: 'main' });
const ids = (r: CalendarEvent[] | null, med: CalendarEvent) =>
  getSameDoseLinkedTimes(r, med, TODAY)?.map((x) => x.rootId) ?? null;

describe('getSameDoseLinkedTimes', () => {
  it('P: the cancelled customer: three times from one form, whichever is opened, in clock order', () => {
    const roster = [evening, main, noon];
    for (const opened of roster) expect(ids(roster, opened)).toEqual(['main', 'noon', 'evening']);
    expect(getSameDoseLinkedTimes(roster, noon, TODAY)?.map((x) => x.isMain)).toEqual([true, false, false]);
  });
  it('P: medication_group_id from the new backend links the same way', () => {
    const g = { medication_group_id: 'main' };
    expect(ids([row('main', g), row('b', { ...g, scheduled_time: '12:00:00' })], row('main', g))).toEqual(['main', 'b']);
  });
  it('P: spacing and capitals in the dose do not separate times', () => {
    expect(ids([main, { ...noon, medication_dosage: '300 MG' }], main)).toEqual(['main', 'noon']);
  });
  it('P: a time renamed on its own stays in the list with its OWN name', () => {
    const renamed = { ...noon, medication_name: 'Advil' };
    expect(getSameDoseLinkedTimes([main, renamed], main, TODAY)?.map((x) => x.name)).toEqual(['Ibuprofen', 'Advil']);
  });
  it('P: two blank doses match each other', () => {
    const blank = { medication_dosage: null };
    expect(ids([{ ...main, ...blank }, { ...noon, ...blank }], { ...main, ...blank })).toEqual(['main', 'noon']);
  });
  it('P: an occurrence of a series resolves to its root', () => {
    const child = row('kid', { parent_event_id: 'noon', medication_dosage: '999mg', scheduled_time: '12:30:00' });
    const result = getSameDoseLinkedTimes([main, noon, child], child, TODAY);
    expect(result?.map((x) => [x.rootId, x.time])).toEqual([['main', '08:00:00'], ['noon', '12:00:00']]);
  });
  it('N: a linked time with a different dose is a different medication', () => {
    expect(ids([main, { ...noon, medication_dosage: '1300mg' }, evening], main)).toEqual(['main', 'evening']);
  });
  it('N: a blank dose never matches a real one', () => {
    expect(ids([main, { ...noon, medication_dosage: '' }], main)).toEqual(['main']);
  });
  it('N: the same name and dose added separately is never in the list', () => {
    expect(ids([main, row('other', { scheduled_time: '12:00:00' })], main)).toEqual(['main']);
  });
  it('N: a stopped or ended time is not offered beside a live one, nor the reverse', () => {
    const stopped = { ...noon, discontinued_at: '2026-12-02T00:00:00Z' };
    const ended = { ...evening, recurrence_end_date: '2026-12-02' };
    expect(ids([main, stopped, ended], main)).toEqual(['main']);
    expect(ids([main, stopped, ended], stopped)).toEqual(['noon']);
  });
  it('N: as-needed and other event types are never in the list', () => {
    const roster = [main, { ...noon, as_needed: true }, { ...evening, event_type: 'task' } as CalendarEvent];
    expect(ids(roster, main)).toEqual(['main']);
  });
  it('N: unknown is null, never "no linked times"', () => {
    expect(ids(null, main)).toBeNull();
    expect(ids([noon], main)).toBeNull();
  });
});
