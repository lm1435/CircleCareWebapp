import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/api/calendarEvents';
import {
  applyToLinkedTimes,
  linkedActionFacts,
  linkedEditQuestion,
  planLinkedRequests,
  runLinkedRequests,
} from '@/utils/linkedMedicationEdit';

/** The edit question (docs/medication-rules.md). Same cases on mobile. */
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
    notifications_enabled: true,
    reminder_at_due: true,
    ...over,
  }) as CalendarEvent;
const main = row('main');
const noon = row('noon', { scheduled_time: '12:00:00', refill_group_id: 'main' });
const evening = row('evening', { scheduled_time: '18:00:00', refill_group_id: 'main' });
const roster = [main, noon, evening];
const same = { title: 'Ibuprofen', medication_name: 'Ibuprofen', medication_dosage: undefined };

describe('linkedEditQuestion', () => {
  it('P: the cancelled customer renames the 6 PM time: asked about 8 AM and 12 PM, and only the name travels', () => {
    const q = linkedEditQuestion(roster, evening, { title: 'Advil', medication_name: 'Advil', scheduled_time: '19:00' }, TODAY);
    expect(q?.others.map((x) => x.rootId)).toEqual(['main', 'noon']);
    expect(q?.own.rootId).toBe('evening');
    expect(q?.patch).toEqual({ title: 'Advil', medication_name: 'Advil' });
  });
  it('P: a dose change and a dose clear are asked about', () => {
    expect(linkedEditQuestion(roster, main, { ...same, medication_dosage: '400mg' }, TODAY)?.patch).toEqual({ medication_dosage: '400mg' });
    expect(linkedEditQuestion(roster, main, { ...same, medication_dosage: null }, TODAY)?.patch).toEqual({ medication_dosage: null });
  });
  it('P: turning reminders off is asked about, and only the flag that changed travels', () => {
    const q = linkedEditQuestion(roster, noon, { ...same, notifications_enabled: false, reminder_at_due: true }, TODAY);
    expect(q?.patch).toEqual({ notifications_enabled: false });
  });
  it('N: a time change alone asks nothing', () => {
    expect(linkedEditQuestion(roster, noon, { ...same, scheduled_time: '13:00', notifications_enabled: true }, TODAY)).toBeNull();
  });
  it('N: notes, pill count and other fields never travel', () => {
    const data = { ...same, description: 'with food', quantity_remaining: 10, prescriber_name: 'Dr' };
    expect(linkedEditQuestion(roster, main, data, TODAY)).toBeNull();
  });
  it('N: the same name with different spacing at the ends is not a rename', () => {
    expect(linkedEditQuestion(roster, main, { ...same, medication_name: ' Ibuprofen ' }, TODAY)).toBeNull();
  });
  it('N: no question for a linked time with a different dose', () => {
    const r = [main, { ...noon, medication_dosage: '1300mg' }];
    expect(linkedEditQuestion(r, main, { ...same, medication_name: 'Advil' }, TODAY)).toBeNull();
  });
  it('N: no question for one time, a separate twin, as-needed, or an unknown roster', () => {
    const twin = row('twin', { scheduled_time: '12:00:00' });
    const rename = { ...same, medication_name: 'Advil' };
    expect(linkedEditQuestion([main, twin], main, rename, TODAY)).toBeNull();
    expect(linkedEditQuestion([{ ...main, as_needed: true }], { ...main, as_needed: true }, rename, TODAY)).toBeNull();
    expect(linkedEditQuestion(null, main, rename, TODAY)).toBeNull();
  });
});

describe('applyToLinkedTimes', () => {
  it('P: sends to every time in order and reports none failed', async () => {
    const sent: string[] = [];
    const q = linkedEditQuestion(roster, main, { ...same, medication_name: 'Advil' }, TODAY)!;
    expect(await applyToLinkedTimes(q.others, async (id) => sent.push(id))).toEqual([]);
    expect(sent).toEqual(['noon', 'evening']);
  });
  it('N: one failure does not stop the rest, and is named', async () => {
    const q = linkedEditQuestion(roster, main, { ...same, medication_name: 'Advil' }, TODAY)!;
    const sent: string[] = [];
    const failed = await applyToLinkedTimes(q.others, async (id) => {
      if (id === 'noon') throw new Error('offline');
      sent.push(id);
    });
    expect(failed.map((x) => x.time)).toEqual(['12:00:00']);
    expect(sent).toEqual(['evening']);
  });
});

describe('discontinue / reactivate / delete: the requests each choice sends', () => {
  const plan = (action: 'discontinue' | 'reactivate' | 'delete', rows: CalendarEvent[], opened: CalendarEvent, choice: 'all' | 'one') => {
    const facts = linkedActionFacts(rows, opened, TODAY);
    if (!facts) throw new Error('no facts');
    const p = planLinkedRequests(action, facts, choice);
    return { kinds: p.requests.map((r) => `${r.kind} ${r.rootId}`), kept: p.mainKept?.rootId ?? null, others: facts.others.map((x) => x.rootId) };
  };

  it('P (the cancelled customer): "All 3 times" from the 6 PM time deletes the medication with ONE delete on the main row', () => {
    expect(plan('delete', roster, evening, 'all')).toEqual({ kinds: ['delete main'], kept: null, others: ['main', 'noon'] });
  });
  it('P: "Only" on a non-main time deletes that time alone', () => {
    expect(plan('delete', roster, noon, 'one')).toEqual({ kinds: ['delete noon'], kept: null, others: ['main', 'evening'] });
  });
  it('N: "Only" on the MAIN time never deletes it (that would take every time): it is discontinued, and said', () => {
    const p = plan('delete', roster, main, 'one');
    expect(p.kinds).toEqual(['discontinue main']);
    expect(p.kept).toBe('main');
  });
  it('N: "All" when a DIFFERENT-dose time is also linked keeps the main row (discontinued) so that time and its count live on', () => {
    const other = row('other', { scheduled_time: '22:00:00', refill_group_id: 'main', medication_dosage: '600mg' });
    const p = plan('delete', [...roster, other], noon, 'all');
    expect(p.kinds).toEqual(['delete noon', 'delete evening', 'discontinue main']);
    expect(p.kept).toBe('main');
    expect(p.kinds.join()).not.toContain('other');
  });
  it('N: "All" when a DISCONTINUED linked time exists also keeps the main row', () => {
    const stopped = row('stopped', { scheduled_time: '22:00:00', refill_group_id: 'main', discontinued_at: '2026-12-02T00:00:00Z' });
    expect(plan('delete', [...roster, stopped], evening, 'all').kept).toBe('main');
  });
  it('N: a one-time medication with a different-dose linked time: deleting the main row discontinues it instead', () => {
    const other = row('other', { scheduled_time: '22:00:00', refill_group_id: 'main', medication_dosage: '600mg' });
    const p = plan('delete', [main, other], main, 'one');
    expect(p.others).toEqual([]);
    expect(p.kinds).toEqual(['discontinue main']);
  });
  it('P: a medication with one time and nothing linked is deleted as today', () => {
    expect(plan('delete', [main], main, 'one')).toEqual({ kinds: ['delete main'], kept: null, others: [] });
  });
  it('N: a twin added separately is never part of any plan', () => {
    const twin = row('twin', { scheduled_time: '12:00:00' });
    expect(plan('delete', [...roster, twin], evening, 'all').kinds).toEqual(['delete main']);
    expect(plan('discontinue', [...roster, twin], evening, 'all').kinds).not.toContain('discontinue twin');
  });
  it('P: discontinue "All" sends one series request per time; "Only" sends one', () => {
    expect(plan('discontinue', roster, noon, 'all').kinds).toEqual(['discontinue noon', 'discontinue main', 'discontinue evening']);
    expect(plan('discontinue', roster, noon, 'one').kinds).toEqual(['discontinue noon']);
  });
  it('P: reactivate asks about the other DISCONTINUED times only (same state)', () => {
    const at = '2026-12-02T00:00:00Z';
    const rows = [row('main', { discontinued_at: at }), row('noon', { scheduled_time: '12:00:00', refill_group_id: 'main', discontinued_at: at }), evening];
    expect(plan('reactivate', rows, rows[1], 'all').kinds).toEqual(['reactivate noon', 'reactivate main']);
  });
  it('N: an unknown roster gives no facts (the dialog must not guess)', () => {
    expect(linkedActionFacts(null, evening, TODAY)).toBeNull();
    expect(linkedActionFacts([], evening, TODAY)).toBeNull();
  });
  it('runLinkedRequests returns only the failed ones and never throws', async () => {
    const facts = linkedActionFacts(roster, noon, TODAY)!;
    const { requests } = planLinkedRequests('discontinue', facts, 'all');
    const failed = await runLinkedRequests(requests, async (r) => {
      if (r.rootId === 'evening') throw new Error('net');
    });
    expect(failed.map((r) => r.rootId)).toEqual(['evening']);
  });
});
