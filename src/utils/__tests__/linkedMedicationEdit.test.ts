import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/api/calendarEvents';
import {
  applyToLinkedTimes,
  linkedActionFacts,
  linkedEditCouldShare,
  linkedEditQuestion,
  linkedNewOwnTime,
  linkedOnlyLine,
  linkedSheetTitle,
  linkedTimeline,
  planLinkedRequests,
  runLinkedRequests,
  openedScheduleChanges,
  sharedDetailChanges,
} from '@/utils/linkedMedicationEdit';
import { firstDayRow, linkedChangeRows, openedOnlyRows, type ChangeRowContext } from '@/utils/linkedChangeRows';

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

describe('linkedEditCouldShare (judged on the opened row alone, no roster)', () => {
  it('P: a new name, a new dose or a flipped reminder could be shared', () => {
    expect(linkedEditCouldShare(main, { medication_name: 'Advil' })).toBe(true);
    expect(linkedEditCouldShare(main, { medication_dosage: '600mg' })).toBe(true);
    expect(linkedEditCouldShare(main, { reminder_at_due: false })).toBe(true);
  });
  it('N: the same name/dose/reminders, a time-only change and an as-needed medication cannot', () => {
    expect(linkedEditCouldShare(main, { medication_name: ' Ibuprofen ', medication_dosage: '300mg', reminder_at_due: true })).toBe(false);
    expect(linkedEditCouldShare(main, { scheduled_time: '19:00' })).toBe(false);
    expect(linkedEditCouldShare({ ...main, as_needed: true }, { medication_name: 'Advil' })).toBe(false);
  });
});

describe('after an "Only this time" save the next edit still asks (owner lead 2026-12-04)', () => {
  const afterOnly = [main, { ...noon, medication_name: 'Advil', title: 'Advil' }, evening];
  it('P: a name, dose-free change on the renamed time asks about the others', () => {
    const q = linkedEditQuestion(afterOnly, afterOnly[1], { title: 'Motrin', medication_name: 'Motrin' }, TODAY);
    expect(q?.others.map((x) => x.rootId)).toEqual(['main', 'evening']);
    expect(q?.patch).toEqual({ title: 'Motrin', medication_name: 'Motrin' });
  });
  it('P: a reminder change asks too, whatever the names now read', () => {
    const q = linkedEditQuestion(afterOnly, afterOnly[1], { reminder_at_due: false }, TODAY);
    expect(q?.patch).toEqual({ reminder_at_due: false });
  });
  it('P (owner 2026-12-04, was "N: different dose = no question"): a DIFFERENT dose is still asked about', () => {
    const other = [main, { ...noon, medication_dosage: '600mg' }, evening];
    const q = linkedEditQuestion(other, other[1], { medication_name: 'Motrin' }, TODAY);
    expect(q?.others.map((x) => x.rootId)).toEqual(['main', 'evening']);
    expect(q?.doseDiffers).toBe(true);
    expect(q?.patch).toEqual({ title: 'Motrin', medication_name: 'Motrin' });
  });
});

describe('owner 2026-12-04: ask for every linked time, show the edits', () => {
  const t = (k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`;
  const clock = (x: { time: string | null }) => (x.time ?? '').slice(0, 5);
  const differing = [main, { ...noon, medication_dosage: '5 mg' }, { ...evening, medication_dosage: '' }];
  const open = { ...main, medication_dosage: '10 mg' };
  const rosterD = [open, differing[1], differing[2]];

  it('P: Both after differing doses, name-only change: the other times keep their own dose', () => {
    const q = linkedEditQuestion(rosterD, open, { medication_name: 'Sertraline', medication_dosage: '10 mg' }, TODAY)!;
    expect(q.patch).toEqual({ title: 'Sertraline', medication_name: 'Sertraline' });
    expect(q.patch).not.toHaveProperty('medication_dosage');
  });
  it('P: Both after differing doses, dose-only change: the other times keep their own name', () => {
    const q = linkedEditQuestion(rosterD, open, { medication_name: 'Ibuprofen', medication_dosage: '20 mg' }, TODAY)!;
    expect(q.patch).toEqual({ medication_dosage: '20 mg' });
    expect(q.patch).not.toHaveProperty('medication_name');
  });
  const ctx = (details: ChangeRowContext['details'] = {}): ChangeRowContext => ({
    t,
    clock: (x) => clock(x),
    locale: 'en',
    details,
  });
  const lines = (q: Parameters<typeof linkedChangeRows>[0], c = ctx()) =>
    linkedChangeRows(q, c).map((r) => [r.field, r.lines.map((l) => `${l.time ? `${l.time}: ` : ''}${l.from} > ${l.to}`)]);

  it('P: one row per change; split by time only where the old values differ', () => {
    const q = linkedEditQuestion(rosterD, open, { medication_name: 'Sertraline', medication_dosage: '20 mg' }, TODAY)!;
    expect(lines(q)).toEqual([
      ['name', ['Ibuprofen > Sertraline']],
      ['dose', ['08:00: 10 mg > 20 mg', '12:00: 5 mg > 20 mg', '18:00: linkedEdit.noDose > 20 mg']],
    ]);
  });
  it('P: a blank new dose reads "no dose"', () => {
    const q = linkedEditQuestion(roster, main, { ...same, medication_dosage: null }, TODAY)!;
    expect(lines(q)).toEqual([['dose', ['300mg > linkedEdit.noDose']]]);
  });
  it('P: a reminder change is old > new, split by time when the old reminders differ', () => {
    const off = { reminder_15m: false };
    const r = [{ ...main, ...off }, { ...noon, ...off, reminder_1h: true }, { ...evening, ...off }];
    const q = linkedEditQuestion(r, r[0], { ...same, reminder_15m: true }, TODAY)!;
    const [row] = linkedChangeRows(q, ctx());
    expect(row.lines).toHaveLength(3);
    expect(row.lines[1].from.toLowerCase()).toContain('addevent.reminders.summary.h1');
    expect(row.lines[0].to).toContain('.m15');
  });
  it('N: one dose written two ways is one line, and a time already at the new value gets no line', () => {
    const spaced = [{ ...main, medication_dosage: '10 mg' }, { ...noon, medication_dosage: '10MG' }];
    const q = linkedEditQuestion(spaced, spaced[0], { ...same, medication_dosage: '20 mg' }, TODAY)!;
    expect(lines(q)).toEqual([['dose', ['10 mg > 20 mg']]]);
    const already = [{ ...main, medication_dosage: '10 mg' }, { ...noon, medication_dosage: '20 mg' }, { ...evening, medication_dosage: '5 mg' }];
    const q2 = linkedEditQuestion(already, already[0], { ...same, medication_dosage: '20 mg' }, TODAY)!;
    expect(lines(q2)).toEqual([['dose', ['08:00: 10 mg > 20 mg', '18:00: 5 mg > 20 mg']]]);
  });
  it('P: pharmacy old values come from each time\'s details; differing ones are split', () => {
    const details = sharedDetailChanges({ pharmacy_name: 'CVS' }, main, { pharmacy_name: 'Walgreens' } as never);
    const q = linkedEditQuestion(roster, main, same, TODAY, { details })!;
    const known = { main: { pharmacy_name: 'Walgreens' }, noon: { pharmacy_name: null }, evening: { pharmacy_name: 'Walgreens' } };
    expect(lines(q, ctx(known))).toEqual([
      ['pharmacy', ['08:00: Walgreens > CVS', '12:00: linkedEdit.none > CVS', '18:00: Walgreens > CVS']],
    ]);
  });
  it('N: a time whose details could not be read is never given a value; nothing readable shows the new value alone', () => {
    const details = sharedDetailChanges({ pharmacy_name: 'CVS' }, main, { pharmacy_name: 'Walgreens' } as never);
    const q = linkedEditQuestion(roster, main, same, TODAY, { details })!;
    expect(lines(q, ctx({ main: { pharmacy_name: 'Walgreens' } }))).toEqual([['pharmacy', ['Walgreens > CVS']]]);
    expect(lines(q, ctx())).toEqual([['pharmacy', [' > CVS']]]);
  });
  it('N: a dose this save did not change gets no row at all, however the doses differ', () => {
    const q = linkedEditQuestion(rosterD, open, { medication_name: 'Sertraline', medication_dosage: '10 mg' }, TODAY)!;
    expect(linkedChangeRows(q, ctx()).map((r) => r.field)).toEqual(['name']);
    expect(q.doseDiffers).toBe(true);
  });
  it('N: all doses the same (spacing and case ignored) is not "differs"', () => {
    const r = [{ ...main, medication_dosage: '10 mg' }, { ...noon, medication_dosage: '10MG' }];
    expect(linkedEditQuestion(r, r[0], { medication_name: 'Advil' }, TODAY)!.doseDiffers).toBe(false);
  });
  it('N: stopped vs live, as-needed, a time-only change and a separate twin ask nothing', () => {
    const stopped = { ...noon, discontinued_at: '2026-12-02T00:00:00Z', medication_dosage: '5 mg' };
    expect(linkedEditQuestion([main, stopped], main, { ...same, medication_name: 'Advil' }, TODAY)).toBeNull();
    expect(linkedEditQuestion(rosterD, open, { ...same, medication_dosage: '10 mg', scheduled_time: '09:00' }, TODAY)).toBeNull();
    const twin = row('twin', { scheduled_time: '12:00:00', medication_dosage: '5 mg' });
    expect(linkedEditQuestion([main, twin], main, { ...same, medication_name: 'Advil' }, TODAY)).toBeNull();
    const an = { ...open, as_needed: true };
    expect(linkedEditQuestion([an, differing[1]], an, { medication_name: 'Advil' }, TODAY)).toBeNull();
  });
  it('N: an earlier difference is never copied: only what this save changed travels', () => {
    const q = linkedEditQuestion(rosterD, open, { medication_name: 'Ibuprofen', medication_dosage: '10 mg', reminder_at_due: true }, TODAY);
    expect(q).toBeNull();
  });
});

describe('Edit V2 (1.4.6): "All N times" also copies the details, never the repeat or end date; pending discontinues are not asked', () => {
  const stored = { recurrence_rule: 'daily', recurrence_days: null, recurrence_end_date: null, description: 'With food' };
  const details = { prescriber_name: 'Dr. Lee', pharmacy_name: 'Main St', pharmacy_phone: null, rx_number: '123' };
  it('P: a changed pharmacy is offered, only the changed fields travel', () => {
    const d = sharedDetailChanges({ pharmacy_name: 'Elm St', rx_number: '123', description: 'With food' }, stored, details)!;
    expect(d.patch).toEqual({ pharmacy_name: 'Elm St' });
    expect(d.fields).toEqual(['pharmacy']);
    const q = linkedEditQuestion(roster, main, { ...same }, TODAY, { details: d })!;
    expect(q.patch).toEqual(d.patch);
    expect(q.changes.map((c) => c.field)).toEqual(['pharmacy']);
  });
  it('N: a repeat or end-date change is never in what "All" PATCHes; it is a row of the question (schedule request)', () => {
    const schedule = { recurrence_rule: 'weekly', recurrence_days: [1, 3], recurrence_end_date: '2027-01-31' };
    expect(sharedDetailChanges(schedule, stored, details)).toBeNull();
    const q = linkedEditQuestion(roster, main, { ...same, ...schedule }, TODAY)!;
    expect(q.changes.map((c) => c.field)).toEqual(['repeat', 'ends']);
    expect(q.patch).toEqual({});
    expect(q.schedule).toMatchObject({ rule: 'weekly', days: [1, 3], endDate: '2027-01-31', hasEnd: true });
    const withName = linkedEditQuestion(roster, main, { ...schedule, medication_name: 'Advil' }, TODAY)!;
    expect(withName.patch).toEqual({ title: 'Advil', medication_name: 'Advil' });
    expect(linkedEditCouldShare(main, schedule)).toBe(true);
  });
  it('P: a repeat and end-date change are rows of the list, not opened-time rows', () => {
    const q = linkedEditQuestion(roster, main, { recurrence_rule: 'weekly', recurrence_end_date: '2027-01-31' }, TODAY)!;
    const ctx = { t: (k: string) => k, clock: (x: { time: string | null }) => x.time ?? '', locale: 'en', details: {} };
    expect(linkedChangeRows(q, ctx).map((r) => r.field)).toEqual(['repeat', 'ends']);
    const rows = openedOnlyRows(
      q,
      { recurrence_rule: 'weekly', recurrence_end_date: '2027-01-31' } as never,
      { recurrence_rule: 'daily', recurrence_days: null, recurrence_end_date: null },
      ctx
    );
    expect(rows).toEqual([]);
    expect(openedScheduleChanges({ recurrence_rule: 'daily' }, stored)).toEqual({ repeat: false, ends: false });
  });
  it('P: with NO schedule request the opened-only rows name the repeat and the end date', () => {
    const q = linkedEditQuestion(roster, main, { recurrence_rule: 'weekly', recurrence_end_date: '2027-01-31' }, TODAY)!;
    const ctx = { t: (k: string) => k, clock: (x: { time: string | null }) => x.time ?? '', locale: 'en', details: {} };
    const rows = openedOnlyRows(
      q,
      { recurrence_rule: 'weekly', recurrence_end_date: '2027-01-31' } as never,
      { recurrence_rule: 'daily', recurrence_days: null, recurrence_end_date: null },
      ctx,
      true
    );
    expect(rows.map((r) => r.field)).toEqual(['repeat', 'ends']);
  });
  it('P: the first-day row says the server\'s days: today, tomorrow, a date, none', () => {
    const ctx = { t: (k: string, o?: Record<string, unknown>) => `${k}${o?.date ? `:${o.date}` : ''}`, clock: (x: { time: string | null }) => x.time ?? '', locale: 'en', details: {} };
    const row = firstDayRow(
      [
        { when: 'tomorrow', date: '2026-12-07', clocks: ['06:00'] },
        { when: 'today', date: '2026-12-06', clocks: ['18:00', '21:00'] },
        { when: 'none', date: null, clocks: ['23:00'] },
      ],
      ctx
    )!;
    expect(row.lines.map((l) => `${l.time}|${l.to}`)).toEqual([
      '06:00|linkedEdit.fromTomorrow',
      '18:00 linkedEdit.and 21:00|linkedEdit.fromToday',
      '23:00|linkedEdit.noDoseAhead',
    ]);
    expect(firstDayRow(null, ctx)).toBeNull();
    expect(firstDayRow([], ctx)).toBeNull();
  });
  it('P: a new photo is its own change (each time gets its own copy)', () => {
    expect(sharedDetailChanges({}, stored, details, 'upload')).toMatchObject({ fields: ['photo'], photo: 'upload', patch: {} });
  });
  it('N: the start date never travels, and unchanged values offer nothing', () => {
    expect(sharedDetailChanges({ scheduled_date: '2027-01-01', recurrence_rule: 'daily', description: ' With food ' }, stored, details)).toBeNull();
  });
  it('N: details are not judged when the stored details are unknown (no guessing)', () => {
    expect(sharedDetailChanges({ pharmacy_name: 'Elm St' }, stored, null)).toBeNull();
  });
  it('N: a time pending Discontinue is left out of the question; the last other one leaves no question', () => {
    const rename = { ...same, medication_name: 'Advil' };
    expect(linkedEditQuestion(roster, main, rename, TODAY, { exclude: ['noon'] })?.others.map((x) => x.rootId)).toEqual(['evening']);
    expect(linkedEditQuestion(roster, main, rename, TODAY, { exclude: ['noon', 'evening'] })).toBeNull();
  });
});


// ── THE SHEET (owner 2026-12-06, docs/mocks-146/edit-times-v5/). Same cases on mobile. ──────────────────────────
describe('the v5 sheet: title, timeline, the one line', () => {
  const t = (k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`;
  const clock = (x: { time: string | null; name: string }) => (x.time ? x.time.slice(0, 5) : x.name);
  const two = [main, noon];
  const four = [main, noon, evening, row('late', { scheduled_time: '22:00:00', refill_group_id: 'main' })];
  const ask = (data: object, med = main, r = roster) => linkedEditQuestion(r, med, { ...same, ...data }, TODAY)!;

  describe('the title names what is asked', () => {
    it.each([
      ['name only, 2 times', { medication_name: 'Advil' }, two, 'linkedEdit.titleBothField{"field":"linkedEdit.titleWord.name"}'],
      ['dose only, 2 times', { medication_dosage: '400mg' }, two, 'linkedEdit.titleBothField{"field":"linkedEdit.titleWord.dose"}'],
      ['dose only, 3 times', { medication_dosage: '400mg' }, roster, 'linkedEdit.titleAllField{"field":"linkedEdit.titleWord.dose","total":3}'],
      ['repeat only, 2 times', { recurrence_rule: 'weekly' }, two, 'linkedEdit.titleBothField{"field":"linkedEdit.titleWord.repeat"}'],
      ['dose + reminders + instructions, 3 times', { medication_dosage: '400mg', reminder_at_due: false, description: 'With food' }, roster, 'linkedEdit.titleAllMany{"total":3}'],
      ['several fields, 4 times', { medication_name: 'Advil', medication_dosage: '400mg' }, four, 'linkedEdit.titleAllMany{"total":4}'],
      ['several fields, 2 times', { medication_name: 'Advil', medication_dosage: '400mg' }, two, 'linkedEdit.titleBothMany'],
    ])('P: %s', (_n, data, r, title) => {
      expect(linkedSheetTitle(t, ask(data, main, r))).toBe(title);
    });
    it('N: a time that changes does not turn a one-field question into "these changes"', () => {
      const q = ask({ medication_dosage: '400mg', scheduled_time: '09:00' }, main, two);
      expect(linkedSheetTitle(t, q)).toContain('titleBothField');
    });
  });

  describe('the Times timeline', () => {
    it('P: 2, 3 and 4 times: one row per time in clock order, the opened one marked, nothing struck through', () => {
      for (const [r, n] of [[two, 2], [roster, 3], [four, 4]] as const) {
        const items = linkedTimeline(ask({ medication_name: 'Advil' }, noon, r), clock, null);
        expect(items.map((i) => i.label)).toEqual(r.map((x) => x.scheduled_time!.slice(0, 5)));
        expect(items).toHaveLength(n);
        expect(items.filter((i) => i.mine).map((i) => i.label)).toEqual(['12:00']);
        expect(items.some((i) => i.from)).toBe(false);
      }
    });
    it('P: when the time changed the edited row reads old -> new; the others stay plain', () => {
      const q = ask({ medication_dosage: '400mg', scheduled_time: '21:00' }, noon, roster);
      const items = linkedTimeline(q, clock, linkedNewOwnTime(q.own.time, { scheduled_time: '21:00' }));
      expect(items.map((i) => [i.label, i.from, i.mine])).toEqual([
        ['08:00', undefined, false],
        ['21:00', '12:00', true],
        ['18:00', undefined, false],
      ]);
    });
    it('N: the same time typed again (with seconds) is not a time change', () => {
      expect(linkedNewOwnTime('12:00:00', { scheduled_time: '12:00' })).toBeNull();
      expect(linkedNewOwnTime('12:00:00', { scheduled_time: '12:00:00' })).toBeNull();
      expect(linkedNewOwnTime('12:00:00', {})).toBeNull();
      expect(linkedNewOwnTime('12:00:00', { scheduled_time: '13:05' })).toBe('13:05');
    });
  });

  describe('"Time changes only the time you edited." only when the time changed', () => {
    it('P: the time changed -> the line', () => {
      expect(linkedOnlyLine(t, true, '8 AM', false)).toBe('linkedEdit.timeOnlyEdited');
    });
    it('N: the time did not change -> no line', () => {
      expect(linkedOnlyLine(t, false, '8 AM', false)).toBe('');
    });
    it('P: a repeat saved on the opened time alone keeps its own line, first', () => {
      expect(linkedOnlyLine(t, true, '8 AM', true)).toBe('linkedEdit.repeatOpenedOnly{"time":"8 AM"} linkedEdit.timeOnlyEdited');
    });
  });

  it('N: a time-only change still shows NO sheet (every roster size)', () => {
    for (const r of [two, roster, four]) {
      expect(linkedEditQuestion(r, main, { ...same, scheduled_time: '09:30' }, TODAY)).toBeNull();
    }
  });
});
