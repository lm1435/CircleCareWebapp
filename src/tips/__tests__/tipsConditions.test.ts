import { describe, expect, it } from 'vitest';
import { GUIDES, nextUpKindOf, tipCopyKeys, tipsForRole, type GuideId, type TipContext, type TipTargetId } from '../guides';
import { tipsNoteVisible } from '../tipsStore';

// THE CONDITIONS MATRIX, as data (webapp/docs/tips-conditions.md). Each row is one render condition: which targets the
// screen draws and who is looking. The steps the provider would build are the role-allowed tips whose target is present;
// the rows pin the count, the order and the first tip's kind. A tip never points at something absent.
const ctx = (over: Partial<TipContext> = {}): TipContext => ({
  canEdit: true,
  canConfirmDose: true,
  isSelfCare: false,
  name: 'Rosa',
  ...over,
});
const stepsFor = (guide: GuideId, present: TipTargetId[], c: TipContext) =>
  tipsForRole(guide, c).filter((t) => present.includes(t.target));

const NAV: TipTargetId[] = ['tab_care', 'tab_new', 'tab_health', 'tab_ask'];
const TODAY_COMMON: TipTargetId[] = ['all_of_today', 'inbox_bell', ...NAV];

describe('Today guide: conditions', () => {
  const rows: Array<{
    name: string;
    present: TipTargetId[];
    c: Partial<TipContext>;
    targets: TipTargetId[];
    kind: 'dose' | 'task' | 'appointment' | 'none';
  }> = [
    { name: 'a dose first (owner)', present: ['taken_button', ...TODAY_COMMON], c: {}, targets: ['taken_button', ...TODAY_COMMON], kind: 'dose' },
    { name: 'a task first (owner)', present: ['next_up_task', ...TODAY_COMMON], c: {}, targets: ['next_up_task', ...TODAY_COMMON], kind: 'task' },
    { name: 'an appointment first', present: ['next_up_appointment', ...TODAY_COMMON], c: {}, targets: ['next_up_appointment', ...TODAY_COMMON], kind: 'appointment' },
    { name: 'nothing due (no next-up control, All of today still drawn)', present: TODAY_COMMON, c: {}, targets: TODAY_COMMON, kind: 'none' },
    { name: 'view-only member: dose control absent, no New', present: ['all_of_today', 'inbox_bell', 'tab_care', 'tab_health', 'tab_ask'], c: { canEdit: false, canConfirmDose: false }, targets: ['all_of_today', 'inbox_bell', 'tab_care', 'tab_health', 'tab_ask'], kind: 'none' },
    { name: 'view-only member with an appointment first: appointment tip stays, no task / dose tip', present: ['taken_button', 'next_up_task', 'next_up_appointment', 'all_of_today'], c: { canEdit: false, canConfirmDose: false }, targets: ['next_up_appointment', 'all_of_today'], kind: 'appointment' },
    { name: 'lapsed read-only circle (canEdit false): same as view-only for the dose and New', present: ['taken_button', ...TODAY_COMMON], c: { canEdit: false, canConfirmDose: false }, targets: ['all_of_today', 'inbox_bell', 'tab_care', 'tab_health', 'tab_ask'], kind: 'none' },
    { name: 'a target missing (no inbox on this layout): the count shrinks, nothing waits', present: ['taken_button', 'all_of_today', ...NAV], c: {}, targets: ['taken_button', 'all_of_today', ...NAV], kind: 'dose' },
    { name: 'nothing on screen: no guide', present: [], c: {}, targets: [], kind: 'none' },
  ];
  it.each(rows)('$name', ({ present, c, targets, kind }) => {
    const steps = stepsFor('today', present, ctx(c));
    expect(steps.map((s) => s.target)).toEqual(targets);
    expect(nextUpKindOf(steps)).toBe(kind);
    // The counter shown is "n of steps.length": it matches exactly the tips that will show.
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  });

  it('copy: self-care reads in the second person; the dose tip names the person otherwise', () => {
    const taken = GUIDES.today.tips[0];
    expect(tipCopyKeys(taken, ctx({ isSelfCare: true })).bodyKey).toBe('tips.taken.bodySelf');
    expect(tipCopyKeys(taken, ctx()).bodyKey).toBe('tips.taken.body');
  });
});

describe('Care: conditions', () => {
  it.each([
    ['all controls', ['care_tabs', 'care_scope', 'care_range', 'care_add', 'care_back'] as TipTargetId[], ctx(), 5],
    ['no Shifts switch', ['care_tabs', 'care_range', 'care_add', 'care_back'] as TipTargetId[], ctx(), 4],
    ['view-only: no Add', ['care_tabs', 'care_scope', 'care_range', 'care_add', 'care_back'] as TipTargetId[], ctx({ canEdit: false }), 4],
  ])('care_nav, %s', (_n, present, c, count) => {
    expect(stepsFor('care_nav', present, c)).toHaveLength(count);
  });
});

describe('forms: Reminders row states', () => {
  const reminders = GUIDES.form_appointment.tips.at(-1)!;
  it.each([
    ['summary (a time is set)', null, 'tips.reminders.body'],
    ['off, pick a time', 'no_time' as const, 'tips.reminders.bodyNoTime'],
  ])('%s', (_n, state, body) => {
    expect(tipCopyKeys(reminders, ctx(), state).bodyKey).toBe(body);
  });
  it.each(['form_medication', 'form_appointment', 'form_task'] as const)('%s ends on the Reminders tip in every state', (g) => {
    expect(GUIDES[g].tips.at(-1)?.reminders).toBe(true);
  });
});

describe('the period-ended note (mode off + a tips_note_until; the server decides how long)', () => {
  const base = {
    supported: true,
    mode: 'off' as const,
    noteUntil: '2026-12-06T00:00:00Z' as string | null,
    noteDismissedFor: null as string | null,
  };
  // A fixed clock inside the note window (the period ended, the note runs to 2026-12-06).
  const NOW = Date.parse('2026-12-02T00:00:00Z');
  it('POSITIVE: shown', () => {
    expect(tipsNoteVisible(base, NOW)).toBe(true);
  });
  it('POSITIVE: shown up to the last millisecond of the note window', () => {
    expect(tipsNoteVisible(base, Date.parse('2026-12-06T00:00:00Z') - 1)).toBe(true);
  });
  it('NEGATIVE: the note window is over (the server keeps sending the PAST tips_note_until): gone, like mobile', () => {
    expect(tipsNoteVisible(base, Date.parse('2026-12-06T00:00:00Z'))).toBe(false);
    expect(tipsNoteVisible(base, Date.parse('2026-12-20T00:00:00Z'))).toBe(false);
  });
  it('NEGATIVE: an unreadable tips_note_until shows nothing', () => {
    expect(tipsNoteVisible({ ...base, noteUntil: 'nope' }, NOW)).toBe(false);
  });
  it.each([
    ['no tips_note_until (the person turned tips off, or ask, or on)', { noteUntil: null }],
    ['tips unsupported (kill switch)', { supported: false }],
    ['dismissed with Got it (that note)', { noteDismissedFor: '2026-12-06T00:00:00Z' }],
    ['mode on (tips are not off)', { mode: 'on' as const }],
    ['mode ask', { mode: 'ask' as const }],
  ])('NEGATIVE: %s', (_n, over) => {
    expect(tipsNoteVisible({ ...base, ...over }, NOW)).toBe(false);
  });
  it('POSITIVE: a Got it on an EARLIER period\'s note does not hide the next period\'s note', () => {
    expect(tipsNoteVisible({ ...base, noteDismissedFor: '2026-10-06T00:00:00Z' }, NOW)).toBe(true);
  });
});

describe('rollback server (omits the newer fields): one safe rule', () => {
  it('NEGATIVE: no tips_note_until = no note, whatever the mode', () => {
    for (const mode of ['off', 'on', 'ask', null] as const) {
      expect(tipsNoteVisible({ supported: true, mode, noteUntil: null, noteDismissedFor: null })).toBe(false);
    }
  });
});
