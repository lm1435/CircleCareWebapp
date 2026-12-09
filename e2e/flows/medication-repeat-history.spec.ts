import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { sqlExec } from '../db';
import { API_ERRORS, apiSession, countRequests, failRequest, sqlStr } from '../unhappy';
import { cookieLogin, createCircle, createScopedAccount, uniq } from '../unhappy/auth-invites/_helpers';
import * as m from '../medScheduleShared';

// ===========================================================================
// 1.4.6 schedule periods, END TO END: a user changes how a medication repeats in the web app, (sees the
// preview,) saves, and the days before today do NOT change. Each case asserts the screen AND the stored rows /
// API reads (calendar, history records, per-medication adherence, doctor report).
//
// Needs a backend with the switch ON (MEDICATION_SCHEDULE_PERIODS unset). The switch-off half is
// medication-repeat-history-switch-off.spec.ts. Run with --workers=1.
//
// FALSIFY: PW_FALSIFY=med-repeat-past marks one extra past dose taken between the "before" and "after" reads,
// so every "past unchanged" case must go red.
// ===========================================================================

const FALSIFY = (process.env.PW_FALSIFY ?? '').includes('med-repeat-past');
const FALSIFY_LAYOUT = (process.env.PW_FALSIFY ?? '').includes('confirm-layout');
const SCHEDULE_PATH = '/api/circles/:c/medications/:e/schedule';
const SCHEDULE_FAILED = 'The repeat could not be saved. Nothing after it was changed.';

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

interface Seeded {
  w: m.World;
  name: string;
  id: string;
  start: string;
}

type Fixtures = { context: Parameters<typeof m.newWorld>[0]; request: Parameters<typeof m.newWorld>[1]; baseURL?: string };

/** One daily medication started 10 days ago with the usual records. */
async function seed(
  { context, request, baseURL }: Fixtures,
  label: string,
  opts: Partial<Parameters<typeof m.createMed>[2]> & { records?: boolean } = {}
): Promise<Seeded> {
  const w = await m.newWorld(context, request, baseURL, label);
  const name = `ZZ_${label}_${Date.now()}`;
  const start = opts.start ?? m.day(-10);
  const id = await m.createMed(w, name, { ...opts, start });
  if (opts.records !== false) await m.usualPast(w, id, opts.time ?? m.PASSED);
  m.materialize();
  return { w, name, id, start };
}

/** Reads and screens of the past, taken before; `expectPastUnchanged` compares them after. */
async function rememberPast(page: Page, w: m.World, name: string, ids: string[]) {
  const reads = await m.pastReads(w, ids);
  const screens = await m.pastScreens(page, w, name);
  // Not vacuous: the past has doses, records and (on screen) rows.
  expect(reads.cal.length, 'past calendar days seeded').toBeGreaterThan(0);
  return {
    async expectPastUnchanged(): Promise<void> {
      if (FALSIFY) await m.mark(w, ids[0], m.day(-6), reads.cal[0].split(' ')[1]);
      const withoutTimes = (r: Record<string, any>) => ({ ...r, report: { ...r.report, times: undefined } });
      const now = await m.pastReads(w, ids);
      expect(withoutTimes(now), 'API reads of the days before today').toEqual(withoutTimes(reads));
      expect(await m.pastScreens(page, w, name), 'calendar day rows and History tab before today').toEqual(screens);
      // Soft, so a difference here never hides the two checks above.
      expect.soft(now.report.times, 'doctor report time-of-day breakdown').toEqual(reads.report.times);
    },
    reads,
    screens,
  };
}

const futureDates = (s: Seeded, days = 21) => m.datesOf(s.w, s.id, m.day(0), m.day(days));
const everyOther = (days = 20) => Array.from({ length: days / 2 + 1 }, (_, i) => m.day(i * 2));
const matching = (weekdays: number[], from = 1, to = 21) => m.range(from, to).filter((d) => weekdays.includes(m.dow(d)));

// ── 1. Daily -> specific weekdays ───────────────────────────────────────────
test('1 daily to some weekdays: past unchanged, today (already due) stays, only those weekdays after', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r1');
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  expect(past.screens.history.length).toBeGreaterThanOrEqual(5);
  const days = [m.dow(s.start), m.dow(m.day(2))].sort();
  const calls = m.watchWrites(page);

  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseWeekdays(dialog, days);
  await m.saveAndClose(page, dialog);

  // One time only: no preview, one real request, no PATCH carrying the repeat.
  expect(calls.schedule.map((c) => c.dry)).toEqual([false]);
  for (const p of calls.patches) expect(p).not.toHaveProperty('recurrence_rule');
  const stored = m.root(s.id);
  expect(stored.recurrence_rule).toBe('weekly');
  expect(stored.recurrence_days).toEqual(days);
  expect(stored.scheduled_date).toBe(s.start);
  expect(stored.recurrence_history).toMatchObject([{ from: s.start, to: m.day(0), rule: 'daily' }]);
  expect(await futureDates(s)).toEqual([m.day(0), ...matching(days)]);
  await past.expectPastUnchanged();

  const first = matching(days)[0];
  const off = m.range(1, 7).find((d) => !days.includes(m.dow(d)))!;
  const offset = (d: string) => m.range(1, 21).indexOf(d) + 1;
  await m.openDay(page, s.w.circleId, offset(first));
  await expect(page.getByTestId('day-event').filter({ hasText: s.name })).toHaveCount(1);
  await m.openDay(page, s.w.circleId, offset(off));
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('day-event').filter({ hasText: s.name })).toHaveCount(0);
});

test('1b the weekday the medication started on can be left out (the new rule starts today, not at the old start)', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r1b');
  const days = [m.dow(m.day(1)), m.dow(m.day(2))].filter((d) => d !== m.dow(s.start)).sort();
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseWeekdays(dialog, days);
  await m.shot(page, 'bug-start-weekday-locked');
  await expect(
    dialog.getByRole('checkbox', { name: m.WEEKDAY[m.dow(s.start)], exact: true }),
    'the start weekday of a started medication should be free to uncheck'
  ).toHaveAttribute('aria-checked', 'false', { timeout: 3_000 });
  await m.saveAndClose(page, dialog);
  expect(m.root(s.id).recurrence_days).toEqual(days);
});

// ── 2. Daily -> weekly / every other day / days on-off ──────────────────────
test('2a daily to every week: on the start weekday from now on, past unchanged', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'r2a');
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every week');
  await m.saveAndClose(page, dialog);
  expect(m.root(s.id).recurrence_rule).toBe('weekly');
  expect(await futureDates(s)).toEqual([m.day(0), ...matching([m.dow(s.start)])]);
  await past.expectPastUnchanged();
});

test('2b daily to every other day: counted from today, past unchanged', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'r2b');
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await m.saveAndClose(page, dialog);
  expect(m.root(s.id)).toMatchObject({ recurrence_rule: 'every_other_day', recurrence_anchor_date: m.day(0) });
  expect(await futureDates(s, 20)).toEqual(everyOther());
  await past.expectPastUnchanged();
});

test('2c daily to days on / off: past unchanged, the cycle starts today', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'r2c');
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Days on / off');
  await m.saveAndClose(page, dialog);
  const rule = m.root(s.id).recurrence_rule!;
  expect(rule).toMatch(/^cycle:\d+:\d+$/);
  const [, on, off] = rule.split(':').map(Number);
  expect(await futureDates(s)).toEqual(m.range(0, 21).filter((_, i) => i % (on + off) < on));
  await past.expectPastUnchanged();
});

// ── 3. Repeat: Once on a started medication ─────────────────────────────────
for (const [label, time] of [
  ['already due today', m.PASSED],
  ['still to come today', m.AHEAD],
] as const) {
  test(`3 Repeat: Once on a started medication (${label}): the past stays, no doses ahead`, async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const s = await seed({ context, request, baseURL }, 'r3', { time });
    const past = await rememberPast(page, s.w, s.name, [s.id]);
    const calls = m.watchWrites(page);
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    await m.chooseRepeat(dialog, 'Once');
    await m.saveAndClose(page, dialog);
    expect(calls.schedule).toEqual([]);
    expect(m.root(s.id)).toMatchObject({ scheduled_date: s.start, recurrence_end_date: m.day(-1) });
    expect(await futureDates(s)).toEqual(time === m.PASSED ? [m.day(0)] : []);
    await past.expectPastUnchanged();
    await page.goto(`/circles/${s.w.circleId}/meds`);
    await page.waitForLoadState('networkidle');
    await m.shot(page, `once-meds-page-${time.replace(':', '')}`);
  });
}

// ── 4. Not started yet ──────────────────────────────────────────────────────
test('4a not started yet, daily to some weekdays: first dose on the first chosen day from the start date', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r4a', { start: m.day(3), records: false });
  const days = [m.dow(m.day(3)), m.dow(m.day(5))].sort();
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseWeekdays(dialog, days);
  await m.saveAndClose(page, dialog);
  expect(m.root(s.id).recurrence_history).toBeNull();
  expect(await m.datesOf(s.w, s.id, m.day(-7), m.day(21))).toEqual(matching(days, 3));
});

test('4b not started yet, daily to every other day: the first dose stays on the Starts date the form shows', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r4b', { start: m.day(3), records: false });
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await expect(dialog.locator('#scheduled_date')).toHaveValue(m.day(3));
  await m.saveAndClose(page, dialog);
  expect((await m.datesOf(s.w, s.id, m.day(-7), m.day(13)))[0], 'first dose day').toBe(m.day(3));
});

test('4c not started yet, new Starts date and new repeat in one save: both are saved', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r4c', { start: m.day(3), records: false });
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await dialog.locator('#scheduled_date').fill(m.day(8));
  await expect(dialog.locator('#scheduled_date')).toHaveValue(m.day(8));
  await m.saveAndClose(page, dialog);
  await expect(page.getByText(/updated/i).first()).toBeVisible();
  expect((await m.datesOf(s.w, s.id, m.day(-7), m.day(21)))[0], 'first dose day after moving Starts').toBe(m.day(8));
});

test('4d not started yet, after one repeat change the Starts date can still be moved', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r4d', { start: m.day(4), records: false });
  let dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await m.saveAndClose(page, dialog);
  dialog = await m.openEdit(page, s.w.circleId, s.name);
  await dialog.locator('#scheduled_date').fill(m.day(10));
  await expect(dialog.locator('#scheduled_date')).toHaveValue(m.day(10));
  await m.saveAndClose(page, dialog);
  expect((await m.datesOf(s.w, s.id, m.day(-7), m.day(21)))[0], 'first dose day after moving Starts').toBe(m.day(10));
});

test('4e not started yet, Repeat: Once: a single dose on the start date, nothing before it', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r4e', { start: m.day(3), records: false });
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Once');
  await m.saveAndClose(page, dialog);
  expect(m.root(s.id)).toMatchObject({ recurrence_rule: null, scheduled_date: m.day(3) });
  expect(await m.datesOf(s.w, s.id, m.day(-7), m.day(21))).toEqual([m.day(3)]);
});

// ── 5. End date ─────────────────────────────────────────────────────────────
test('5a add, move and clear an end date: past unchanged each time', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'r5a');
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  for (const end of [m.day(5), m.day(9), '']) {
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    if (end) await dialog.locator('#recurrence_end_date').fill(end);
    else await dialog.getByTestId('repeats-until-tile-clear').click();
    await m.saveAndClose(page, dialog);
    expect(m.root(s.id).recurrence_end_date).toBe(end || null);
    expect(await futureDates(s)).toEqual(m.range(0, end ? (end === m.day(5) ? 5 : 9) : 21));
  }
  await past.expectPastUnchanged();
});

test('5b an end date in the past: days already gone by stay, nothing after today', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'r5b');
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await dialog.locator('#recurrence_end_date').fill(m.day(-3));
  await m.saveAndClose(page, dialog);
  expect(m.root(s.id).recurrence_end_date).toBe(m.day(-3));
  expect(await m.datesOf(s.w, s.id, m.day(1), m.day(21))).toEqual([]);
  await past.expectPastUnchanged();
});

// ── 6. Two linked times ─────────────────────────────────────────────────────
async function seedLinked(f: Fixtures, label: string) {
  const w = await m.newWorld(f.context, f.request, f.baseURL, label);
  const name = `ZZ_${label}_${Date.now()}`;
  const start = m.day(-10);
  const early = await m.createMed(w, name, { start, time: m.PASSED });
  const late = await m.createMed(w, name, { start, time: m.AHEAD, group: early });
  await m.usualPast(w, early, m.PASSED);
  await m.usualPast(w, late, m.AHEAD);
  m.materialize();
  return { w, name, start, early, late };
}

/** The Meds page shows linked times as ONE card, which edits the next time due: 11:55 PM (do not run 23:55-00:05). */
async function openLinked(page: Page, w: m.World, name: string) {
  const dialog = await m.openEdit(page, w.circleId, name);
  await expect(dialog.getByTestId('edit-times-row')).toContainText(/Editing 11:55\s?PM/);
  return dialog;
}

test('6a linked, "Both times": the preview names each first day, and that is what gets saved', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seedLinked({ context, request, baseURL }, 'r6a');
  const past = await rememberPast(page, s.w, s.name, [s.early, s.late]);
  const calls = m.watchWrites(page);
  const dialog = await openLinked(page, s.w, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await dialog.getByTestId('add-event-save').click();
  const ask = m.question(page);
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await expect(ask.getByRole('heading', { name: 'Apply the repeat change to both times?' })).toBeVisible();
  await expect(ask.getByTestId('linked-change-repeat')).toContainText('Every other day');
  const starts = ask.getByTestId('linked-change-firstDays');
  await expect(starts).toContainText(m.longDate(m.day(2)).replace(/ /g, ' '));
  await expect(starts).toContainText('from today');
  await m.shot(page, 'preview-both-times');
  await ask.getByRole('button', { name: 'Both times' }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });

  expect(calls.schedule.map((c) => c.dry)).toEqual([true, false]);
  expect(calls.schedule[1].body).toMatchObject({ scope: 'link', recurrence_rule: 'every_other_day' });
  for (const p of calls.patches) expect(p).not.toHaveProperty('recurrence_rule');
  for (const id of [s.early, s.late]) {
    expect(m.root(id)).toMatchObject({ recurrence_rule: 'every_other_day', recurrence_anchor_date: m.day(0) });
    expect(await m.datesOf(s.w, id, m.day(0), m.day(20))).toEqual(everyOther());
  }
  await past.expectPastUnchanged();
});

test('6b linked, "Only 11:55 PM": the other time is untouched, past unchanged', async ({ page, context, request, baseURL }) => {
  const s = await seedLinked({ context, request, baseURL }, 'r6b');
  const past = await rememberPast(page, s.w, s.name, [s.early, s.late]);
  const otherBefore = m.root(s.early);
  const dialog = await openLinked(page, s.w, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await dialog.getByTestId('add-event-save').click();
  await m.question(page).getByRole('button', { name: /^Only/ }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  expect(m.root(s.late).recurrence_rule).toBe('every_other_day');
  expect(m.root(s.early)).toEqual(otherBefore);
  expect(await m.datesOf(s.w, s.early, m.day(0), m.day(10))).toEqual(m.range(0, 10));
  await past.expectPastUnchanged();
});

test('6c linked, new end date for both: asked, saved to both, past unchanged', async ({ page, context, request, baseURL }) => {
  const s = await seedLinked({ context, request, baseURL }, 'r6c');
  const past = await rememberPast(page, s.w, s.name, [s.early, s.late]);
  const dialog = await openLinked(page, s.w, s.name);
  await dialog.locator('#recurrence_end_date').fill(m.day(4));
  await dialog.getByTestId('add-event-save').click();
  const ask = m.question(page);
  await expect(ask.getByTestId('linked-change-ends')).toContainText('No end date');
  await ask.getByRole('button', { name: 'Both times' }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  for (const id of [s.early, s.late]) expect(await m.datesOf(s.w, id, m.day(0), m.day(10))).toEqual(m.range(0, 4));
  await past.expectPastUnchanged();
});

test('6d linked, Repeat: Once also asks about the other time', async ({ page, context, request, baseURL }) => {
  const s = await seedLinked({ context, request, baseURL }, 'r6d');
  const dialog = await openLinked(page, s.w, s.name);
  await m.chooseRepeat(dialog, 'Once');
  await dialog.getByTestId('add-event-save').click();
  const asked = await m
    .question(page)
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true, () => false);
  const stored = [s.early, s.late].map((id) => {
    const r = m.root(id);
    return `${r.scheduled_time} ${r.recurrence_rule} until ${r.recurrence_end_date}`;
  });
  expect(asked, `a repeat change on a linked medication asks; without asking it stored: ${stored.join(' | ')}`).toBe(true);
});

// ── 7. Repeat + time + dose in one save ─────────────────────────────────────
for (const [label, from, to, running] of [
  ['a passed time moved later', m.PASSED, m.AHEAD, true],
  ['a later time moved earlier', m.AHEAD, m.PASSED, true],
  ['added with a back-dated start, so unmarked days have no row (spec S16)', m.PASSED, m.AHEAD, false],
] as const) {
  test(`7 repeat + time + dose in one save (${label}): past keeps old time and dose`, async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const s = await seed({ context, request, baseURL }, 'r7', { time: from });
    if (running) m.pastRows(s.id);
    const past = await rememberPast(page, s.w, s.name, [s.id]);
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    await m.chooseRepeat(dialog, 'Every other day');
    await dialog.locator('#medication_dosage').fill('20mg');
    await dialog.locator('#scheduled_time').fill(to);
    await m.saveAndClose(page, dialog);
    expect(m.root(s.id)).toMatchObject({
      recurrence_rule: 'every_other_day',
      medication_dosage: '20mg',
      scheduled_time: to,
      scheduled_date: s.start,
    });
    const ahead = (await m.calendar(s.w, m.day(1), m.day(8))).filter((e) => e.medication_name === s.name);
    expect(ahead.map((e) => `${e.scheduled_date} ${String(e.scheduled_time).slice(0, 5)} ${e.medication_dosage}`).sort()).toEqual(
      [2, 4, 6, 8].map((n) => `${m.day(n)} ${to} 20mg`)
    );
    expect((await m.datesOf(s.w, s.id, m.day(0), m.day(0))).length, 'never two doses today').toBeLessThanOrEqual(1);
    if (running) {
      await past.expectPastUnchanged();
    } else {
      // Spec S16 (owner list item, docs/release-1.4.6-plan.md H17g): days nobody marked, with no row, are drawn from the
      // current schedule. What was RECORDED never changes: every marked day and every confirmation keep their old
      // time and dose, and the days before the start stay absent.
      const now = await m.pastReads(s.w, [s.id]);
      const marked = (cal: string[]) => cal.filter((line) => !/ - -$/.test(line));
      expect(marked(past.reads.cal).length, 'the seed has marked days').toBeGreaterThan(0);
      expect(marked(now.cal), 'marked days keep their old time and dose').toEqual(marked(past.reads.cal));
      expect(now.records, 'confirmations unchanged').toEqual(past.reads.records);
      expect(now.cal.length, 'no day appears or disappears').toBe(past.reads.cal.length);
    }
  });
}

// ── 8. Today's dose against a new rule that leaves today out ────────────────
for (const [label, time, taken, kept] of [
  ['already due, not marked', m.PASSED, false, true],
  ['still to come', m.AHEAD, false, false],
  ['still to come but already marked taken', m.AHEAD, true, true],
  ['already due and marked taken', m.PASSED, true, true],
] as const) {
  test(`8 today's dose ${label}: ${kept ? 'stays' : 'is removed'}`, async ({ page, context, request, baseURL }) => {
    const s = await seed({ context, request, baseURL }, 'r8', { time });
    if (taken) await m.mark(s.w, s.id, m.day(0), time);
    const past = await rememberPast(page, s.w, s.name, [s.id]);
    const days = [m.dow(s.start), m.dow(m.day(2))].sort();
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    await m.chooseWeekdays(dialog, days);
    await m.saveAndClose(page, dialog);
    expect(await futureDates(s)).toEqual([...(kept ? [m.day(0)] : []), ...matching(days)]);
    await m.openDay(page, s.w.circleId, 0);
    await page.waitForLoadState('networkidle');
    const row = page.getByTestId('day-event').filter({ hasText: s.name });
    await expect(row).toHaveCount(kept ? 1 : 0);
    if (taken) await expect(row).toContainText(/Taken/);
    await past.expectPastUnchanged();
  });
}

// ── 9. A second change ──────────────────────────────────────────────────────
test('9a three changes on the same day: past unchanged, one closed period, no overlap', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'r9a');
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  for (const repeat of ['Every other day', 'Every week', 'Every day'] as const) {
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    await m.chooseRepeat(dialog, repeat);
    await m.saveAndClose(page, dialog);
  }
  expect(m.root(s.id).recurrence_rule).toBe('daily');
  expect(m.root(s.id).recurrence_history).toMatchObject([{ from: s.start, to: m.day(0), rule: 'daily' }]);
  expect(await futureDates(s)).toEqual(m.range(0, 21));
  await past.expectPastUnchanged();
});

test('9b a change a week after an earlier change: both earlier schedules stay as they were', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  // The first change is placed in the past by writing the row the function writes (it refuses any "today" but today).
  const s = await seed({ context, request, baseURL }, 'r9b', { start: m.day(-14), records: false });
  const period = [{ from: m.day(-14), to: m.day(-7), rule: 'daily', days: null, anchor: m.day(-14), end: null }];
  sqlExec(
    `set session_replication_role = replica;
     delete from calendar_events where parent_event_id = ${sqlStr(s.id)}::uuid;
     update calendar_events set recurrence_history = ${sqlStr(JSON.stringify(period))}::jsonb,
            recurrence_rule = 'every_other_day', recurrence_anchor_date = ${sqlStr(m.day(-6))}
      where id = ${sqlStr(s.id)}::uuid;`
  );
  m.materialize();
  await m.mark(s.w, s.id, m.day(-9));
  await m.mark(s.w, s.id, m.day(-2));
  const past = await rememberPast(page, s.w, s.name, [s.id]);
  expect(await m.datesOf(s.w, s.id, m.day(-14), m.day(-1))).toEqual([...m.range(-14, -7), m.day(-6), m.day(-4), m.day(-2)]);
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every day');
  await m.saveAndClose(page, dialog);
  expect(m.root(s.id).recurrence_history).toHaveLength(2);
  expect(await m.datesOf(s.w, s.id, m.day(-14), m.day(-1))).toEqual([...m.range(-14, -7), m.day(-6), m.day(-4), m.day(-2)]);
  await past.expectPastUnchanged();
});

// ── 10. One-off made repeating ──────────────────────────────────────────────
for (const [label, taken] of [
  ['taken', true],
  ['never marked', false],
] as const) {
  test(`10a a past one-off dose (${label}) made daily: repeats from its own day, warned first, nothing before it`, async ({ page, context, request, baseURL }) => {
    const s = await seed({ context, request, baseURL }, 'r10a', { start: m.day(-4), rule: null, records: false });
    if (taken) {
      const res = await s.w.api.post(`/api/circles/${s.w.circleId}/medications/confirm`, {
        event_id: s.id,
        status: 'taken',
        scheduled_time: `${m.PASSED}:00`,
      });
      expect(res.ok(), await res.text()).toBe(true);
    }
    const past = await rememberPast(page, s.w, s.name, [s.id]);
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    await m.chooseRepeat(dialog, 'Every day');
    // 1.4.6: a one-time dose in the past that becomes a repeat asks first (it repeats from the day of that dose).
    await m.pressSave(page, dialog);
    const warning = page.getByRole('dialog', { name: 'Repeat from the first dose?' });
    await expect(warning).toBeVisible({ timeout: 10_000 });
    await warning.getByRole('button', { name: /^Repeat from / }).click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });
    expect(m.root(s.id).recurrence_rule).toBe('daily');
    // The warning's own promise (owner, 1.4.6): the repeat runs from the day of the first dose, so every day since then
    // is listed (the recorded one keeps its record, the rest read "not marked"). Nothing appears BEFORE that day.
    expect(await m.datesOf(s.w, s.id, m.day(-10), m.day(-1))).toEqual(m.range(-4, -1));
    void past; // the pre-change snapshot is only meaningful for the unchanged-past cases above
  });

  test(`10a-neg a past one-off dose (${label}): Cancel on the repeat warning writes nothing`, async ({ page, context, request, baseURL }) => {
    const s = await seed({ context, request, baseURL }, 'r10n', { start: m.day(-4), rule: null, records: false });
    const calls = m.watchWrites(page);
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    await m.chooseRepeat(dialog, 'Every day');
    await m.pressSave(page, dialog);
    const warning = page.getByRole('dialog', { name: 'Repeat from the first dose?' });
    await expect(warning).toBeVisible({ timeout: 10_000 });
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(warning).toBeHidden();
    await expect(dialog).toBeVisible();
    expect(calls.patches).toEqual([]);
    expect(m.root(s.id).recurrence_rule).toBeNull();
  });
}

/**
 * LAYOUT, measured in the browser (owner 2026-12-09): a plain confirm stacks full-width buttons, the outlined Cancel
 * ABOVE the one filled primary; a delete confirm stacks Delete (outlined, red) ABOVE Cancel (the filled one).
 * jsdom has no geometry, so the vitest suite cannot see any of this.
 */
test('10a-layout the repeat warning stacks an outlined Cancel above the filled primary; a delete stacks Delete above Cancel', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'r10l', { start: m.day(-4), rule: null, records: false });
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every day');
  await m.pressSave(page, dialog);
  const warning = page.getByRole('dialog', { name: 'Repeat from the first dose?' });
  await expect(warning).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(600); // the dialog's entrance animation must be at rest before it is measured

  const info = async (loc: Locator) =>
    loc.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { x: b.x, y: b.y, w: b.width, bg: cs.backgroundColor, border: parseFloat(cs.borderTopWidth), color: cs.color };
    });
  const transparent = (c: string) => c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);

  const cancel = warning.getByRole('button', { name: 'Cancel', exact: true });
  const primary = warning.getByRole('button', { name: /^Repeat from / });
  const [c, p] = [await info(cancel), await info(primary)];
  const FALSIFIED = FALSIFY_LAYOUT; // PW_FALSIFY=confirm-layout flips the order expectation: this test must then FAIL
  // Cancel is a real full-width button, as wide as the primary, left edges aligned (not a text link).
  expect(Math.abs(c.w - p.w), 'Cancel and primary are the same width').toBeLessThanOrEqual(1);
  expect(Math.abs(c.x - p.x), 'same left edge').toBeLessThanOrEqual(1);
  expect(c.w, 'Cancel spans the card, not just its text').toBeGreaterThan(200);
  // Order: Cancel above the primary (primary last, at the thumb).
  if (FALSIFIED) expect(c.y, 'FALSIFY: Cancel below primary').toBeGreaterThan(p.y);
  else expect(c.y, 'Cancel above primary').toBeLessThan(p.y);
  // Cancel is outlined (border, no fill); the primary is the one filled button.
  expect(c.border, 'Cancel has a border').toBeGreaterThan(0);
  expect(transparent(c.bg), `Cancel has no fill (${c.bg})`).toBe(true);
  expect(transparent(p.bg), `primary is filled (${p.bg})`).toBe(false);
  // NEGATIVE: exactly one filled button in the card, and no quiet text-link Cancel (the old layout).
  const filled = await warning.locator('[data-layout="card"] button').evaluateAll(
    (bs) => bs.filter((b) => !/^(transparent|rgba\(.*,\s*0\))$/.test(getComputedStyle(b).backgroundColor)).length
  );
  expect(filled, 'one filled button').toBe(1);
  await expect(warning.locator('[data-layout="choice"]')).toHaveCount(0);

  // A delete confirm (destructive): Delete outlined on top, Cancel the filled moss button at the bottom.
  await cancel.click();
  await expect(warning).toBeHidden();
  await page.keyboard.press('Escape');
  await page.goto(`/circles/${s.w.circleId}/meds`, { waitUntil: 'domcontentloaded' });
  const card = page.getByTestId('med-time-row').filter({ hasText: s.name });
  await expect(card).toHaveCount(1, { timeout: 25_000 });
  await card.getByRole('button', { name: `More actions for ${s.name}` }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const del = page.getByRole('dialog', { name: 'Delete medication' });
  await expect(del).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(600);
  const dButtons = del.locator('[data-layout="card"] button');
  await expect(dButtons).toHaveCount(2);
  const [d0, d1] = [await info(dButtons.nth(0)), await info(dButtons.nth(1))];
  await expect(dButtons.nth(0)).toHaveText('Delete');
  await expect(dButtons.nth(1)).toHaveText('Cancel');
  expect(d0.y, 'Delete above Cancel').toBeLessThan(d1.y);
  expect(Math.abs(d0.w - d1.w), 'same width').toBeLessThanOrEqual(1);
  expect(transparent(d0.bg), `Delete is outlined (${d0.bg})`).toBe(true);
  expect(d0.border, 'Delete has a border').toBeGreaterThan(0);
  expect(transparent(d1.bg), `Cancel is the filled one (${d1.bg})`).toBe(false);
  await dButtons.nth(1).click();
  await expect(del).toBeHidden();
});

test('10b a future one-off made daily: doses from its date on, none before', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'r10b', { start: m.day(2), rule: null, records: false });
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every day');
  await m.saveAndClose(page, dialog);
  expect(await m.datesOf(s.w, s.id, m.day(-10), m.day(8))).toEqual(m.range(2, 8));
});

// ── 11. Cancelling the preview ──────────────────────────────────────────────
test('11 cancel the preview (button, then Escape): nothing is written', async ({ page, context, request, baseURL }) => {
  const s = await seedLinked({ context, request, baseURL }, 'r11');
  const calls = m.watchWrites(page);
  const dialog = await openLinked(page, s.w, s.name);
  const before = m.storedState(s.w.circleId);
  await m.chooseRepeat(dialog, 'Every other day');
  await dialog.getByTestId('add-event-save').click();
  const ask = m.question(page);
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await ask.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(ask).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('add-event-save').click();
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press('Escape');
  await expect(ask).toBeHidden();
  await page.waitForTimeout(1_500);
  expect(calls.schedule.map((c) => c.dry)).toEqual([true, true]);
  expect(calls.patches).toEqual([]);
  expect(m.storedState(s.w.circleId)).toEqual(before);
});

// ── NEGATIVE: failures, retries, double clicks ──────────────────────────────
for (const [label, fault] of [
  ['offline', { abort: true }],
  ['server error', API_ERRORS.serverError],
] as const) {
  test(`N ${label} save: Retry offered, nothing written, Retry saves once`, async ({ page, context, request, baseURL }) => {
    const s = await seed({ context, request, baseURL }, 'rn1');
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    await m.chooseRepeat(dialog, 'Every other day');
    await dialog.locator('#medication_dosage').fill('20mg');
    const before = m.storedState(s.w.circleId);
    const failed = await failRequest(page, 'POST', SCHEDULE_PATH, { ...fault, times: 20 });
    await m.pressSave(page, dialog);
    await expect(page.getByText(SCHEDULE_FAILED)).toBeVisible({ timeout: 30_000 });
    expect(failed.hits).toBeGreaterThanOrEqual(1);
    await expect(dialog).toBeVisible();
    expect(m.storedState(s.w.circleId), 'nothing written, the dose change included').toEqual(before);
    await failed.dispose();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });
    expect(m.root(s.id)).toMatchObject({ recurrence_rule: 'every_other_day', medication_dosage: '20mg' });
    expect(m.root(s.id).recurrence_history).toHaveLength(1);
  });
}

test('N the server saved but the answer was lost: Retry changes nothing twice', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'rn2');
  const keys: string[] = [];
  let lost = true;
  await page.route(/\/medications\/[^/]+\/schedule$/, async (route) => {
    keys.push(route.request().headers()['idempotency-key'] ?? '(none)');
    if (!lost) return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  const feedBefore = m.feedUpdates(s.w.circleId);
  await m.pressSave(page, dialog);
  await expect(page.getByText(SCHEDULE_FAILED)).toBeVisible({ timeout: 30_000 });
  lost = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  expect(keys.length).toBeGreaterThanOrEqual(2);
  expect(new Set(keys).size, 'every attempt carries the same Idempotency-Key').toBe(1);
  expect(m.root(s.id).recurrence_history).toHaveLength(1);
  // The schedule change and the ordinary PATCH that follows it each log one line at most.
  expect(m.feedUpdates(s.w.circleId) - feedBefore).toBeLessThanOrEqual(2);
});

test('N double click on Save: one schedule request, one period', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'rn3');
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  const posts = countRequests(page, 'POST', SCHEDULE_PATH);
  await dialog.getByTestId('add-event-save').dblclick();
  await m.passedNotice(page);
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  await posts.expectCount(1);
  expect(m.root(s.id).recurrence_history).toHaveLength(1);
});

test('N double click on Save and on "Both times" (linked): one write', async ({ page, context, request, baseURL }) => {
  const s = await seedLinked({ context, request, baseURL }, 'rn4');
  const calls = m.watchWrites(page);
  const dialog = await openLinked(page, s.w, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await dialog.getByTestId('add-event-save').dblclick();
  const ask = m.question(page);
  await expect(ask).toHaveCount(1, { timeout: 20_000 });
  await ask.getByRole('button', { name: 'Both times' }).dblclick();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  await page.waitForTimeout(1_500);
  expect(calls.schedule.filter((c) => !c.dry)).toHaveLength(1);
  for (const id of [s.early, s.late]) expect(m.root(id).recurrence_history).toHaveLength(1);
});

test('N linked: the save fails after "Both times": Retry offered, nothing written, Retry saves both once', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seedLinked({ context, request, baseURL }, 'rn5');
  let fail = true;
  await page.route(/\/medications\/[^/]+\/schedule$/, async (route) => {
    if (route.request().postDataJSON().dry_run === true || !fail) return route.continue();
    await route.abort('failed');
  });
  const dialog = await openLinked(page, s.w, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  const before = m.storedState(s.w.circleId);
  await dialog.getByTestId('add-event-save').click();
  await m.question(page).getByRole('button', { name: 'Both times' }).click();
  await expect(page.getByText(SCHEDULE_FAILED)).toBeVisible({ timeout: 30_000 });
  expect(m.storedState(s.w.circleId)).toEqual(before);
  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  for (const id of [s.early, s.late]) expect(m.root(id).recurrence_history).toHaveLength(1);
});

// ── NEGATIVE: view-only and lapsed plan ─────────────────────────────────────
const VIEW_ONLY_COPY = "You don't have permission to make changes in this circle.";
const LAPSED_COPY = 'Your subscription has ended, so this circle is read-only for everyone. Your data is safe.';

async function asMember(f: Fixtures, label: string, linked: boolean) {
  const owner = await m.newWorld(f.context, f.request, f.baseURL, label);
  const name = `ZZ_${label}_${Date.now()}`;
  const early = await m.createMed(owner, name, { start: m.day(-10) });
  if (linked) await m.createMed(owner, name, { start: m.day(-10), time: m.AHEAD, group: early });
  const member = await createScopedAccount(`${label}m`);
  sqlExec(
    `update users set timezone = ${sqlStr(m.TZ)} where id = ${sqlStr(member.userId)}::uuid;
     insert into circle_memberships (circle_id, user_id, role, is_care_recipient, joined_at, view_only)
     values (${sqlStr(owner.circleId)}::uuid, ${sqlStr(member.userId)}::uuid, 'member', false, now(), false);`
  );
  await f.context.clearCookies();
  await cookieLogin(f.context, member, f.baseURL);
  const demote = () =>
    sqlExec(
      `update circle_memberships set view_only = true
        where circle_id = ${sqlStr(owner.circleId)}::uuid and user_id = ${sqlStr(member.userId)}::uuid;`
    );
  return { owner, member, name, early, demote };
}

for (const linked of [false, true]) {
  test(`N member made view-only while editing (${linked ? 'two times' : 'one time'}): the view-only notice, no Retry, nothing written`, async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const s = await asMember({ context, request, baseURL }, `rv${linked ? 2 : 1}`, linked);
    const dialog = await m.openEdit(page, s.owner.circleId, s.name);
    await m.chooseRepeat(dialog, 'Every other day');
    s.demote();
    const before = m.storedState(s.owner.circleId);
    await m.pressSave(page, dialog);
    await page.waitForTimeout(2_500);
    await m.shot(page, `view-only-${linked ? 'linked' : 'single'}`);
    expect(m.storedState(s.owner.circleId)).toEqual(before);
    await expect(page.getByText(VIEW_ONLY_COPY)).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  });
}

test('N a view-only member has no Edit on the medication, and the API refuses a schedule change', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await asMember({ context, request, baseURL }, 'rv3', false);
  s.demote();
  await page.goto(`/circles/${s.owner.circleId}/meds`);
  const row = page.getByTestId('med-time-row').filter({ hasText: s.name });
  await expect(row).toHaveCount(1, { timeout: 25_000 });
  await page.waitForLoadState('networkidle');
  const more = row.getByRole('button', { name: `More actions for ${s.name}` });
  if (await more.count()) {
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toHaveCount(0);
  }
  const before = m.storedState(s.owner.circleId);
  const api = await apiSession(request, s.member);
  const res = await api.post(`/api/circles/${s.owner.circleId}/medications/${s.early}/schedule`, {
    scope: 'only',
    recurrence_rule: 'every_other_day',
  });
  expect(res.status()).toBe(403);
  expect(m.storedState(s.owner.circleId)).toEqual(before);
});

for (const linked of [false, true]) {
  test(`N plan lapsed while editing (${linked ? 'two times' : 'one time'}): the lapse notice, no Retry, nothing written`, async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const w = await m.newWorld(context, request, baseURL, `rl${linked ? 2 : 1}`);
    const name = `ZZ_rl_${Date.now()}`;
    const early = await m.createMed(w, name, { start: m.day(-10) });
    if (linked) await m.createMed(w, name, { start: m.day(-10), time: m.AHEAD, group: early });
    const dialog = await m.openEdit(page, w.circleId, name);
    await m.chooseRepeat(dialog, 'Every other day');
    const before = m.storedState(w.circleId);
    // The refusal a lapsed circle really sends (middleware/circleAccess.ts), injected on every write.
    await failRequest(page, 'POST', SCHEDULE_PATH, { ...API_ERRORS.writeSubscriptionRequired, times: 5 });
    await m.pressSave(page, dialog);
    await page.waitForTimeout(2_500);
    await m.shot(page, `lapsed-${linked ? 'linked' : 'single'}`);
    expect(m.storedState(w.circleId)).toEqual(before);
    await expect(page.getByText(LAPSED_COPY)).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  });
}

test('N a really lapsed circle refuses the schedule change at the API and writes nothing', async ({
  context,
  request,
  baseURL,
}) => {
  const w = await m.newWorld(context, request, baseURL, 'rl3');
  const early = await m.createMed(w, `ZZ_rl3_${Date.now()}`, { start: m.day(-10) });
  await createCircle(w.api, uniq('rl3b'));
  sqlExec(`update users set plan_tier = 'free' where id = ${sqlStr(w.userId)}::uuid;`);
  const before = m.storedState(w.circleId);
  const res = await w.api.post(`/api/circles/${w.circleId}/medications/${early}/schedule`, {
    scope: 'only',
    recurrence_rule: 'every_other_day',
  });
  expect(res.status(), await res.text()).toBe(403);
  expect(m.storedState(w.circleId)).toEqual(before);
});
