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

describe('navigation (standalone) and Care: conditions', () => {
  it.each([
    ['owner / editor', ctx(), ['tab_care', 'tab_new', 'tab_health', 'tab_ask']],
    ['view-only: no New', ctx({ canEdit: false, canConfirmDose: false }), ['tab_care', 'tab_health', 'tab_ask']],
  ])('menu_bar, %s', (_n, c, want) => {
    expect(stepsFor('menu_bar', NAV, c).map((s) => s.target)).toEqual(want);
  });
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

describe('the moved-to-Settings note: boundaries', () => {
  const base = {
    supported: true,
    rowUntil: '2026-12-01T00:00:00Z',
    noteUntil: '2026-12-06T00:00:00Z',
    rowShown: true,
    noteDismissed: false,
  };
  const at = (iso: string) => Date.parse(iso);
  it.each([
    ['just before the row ends: the row, not the note', '2026-11-30T23:59:59Z', false],
    ['exactly when the row ends: the note', '2026-12-01T00:00:00Z', true],
    ['inside the window', '2026-12-03T12:00:00Z', true],
    ['exactly when the note ends: nothing', '2026-12-06T00:00:00Z', false],
    ['after: nothing', '2026-12-20T00:00:00Z', false],
  ])('%s', (_n, now, want) => {
    expect(tipsNoteVisible({ ...base, now: at(now) })).toBe(want);
  });
  it.each([
    ['no tips_note_until (old backend)', { noteUntil: null }],
    ['tips unsupported (kill switch)', { supported: false }],
    ['never saw the row in this browser', { rowShown: false }],
    ['dismissed with Got it', { noteDismissed: true }],
    ['no row window at all', { rowUntil: null }],
  ])('NEGATIVE: %s', (_n, over) => {
    expect(tipsNoteVisible({ ...base, ...over, now: at('2026-12-03T00:00:00Z') })).toBe(false);
  });
});
