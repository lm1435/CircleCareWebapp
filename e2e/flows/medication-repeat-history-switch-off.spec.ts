import { test, expect } from '../fixtures';
import { countRequests } from '../unhappy';
import * as m from '../medScheduleShared';

// ===========================================================================
// 1.4.6 schedule periods with the SWITCH OFF (backend started with MEDICATION_SCHEDULE_PERIODS=off):
// a repeat or end-date change shows an error and writes nothing; name, dose and time edits still save.
//
// Run with PW_SCHEDULE_SWITCH=off and PW_BASE_URL pointing at that server pair, --workers=1. Without the
// variable the file is skipped (the ordinary suite's backend has the switch on). With it, a backend that is
// NOT off fails the first assertion of every test rather than passing by accident.
// ===========================================================================

const OFF = process.env.PW_SCHEDULE_SWITCH === 'off';
const MESSAGE = 'The repeat could not be saved. Nothing after it was changed.';

test.skip(!OFF, 'needs PW_SCHEDULE_SWITCH=off and a backend started with MEDICATION_SCHEDULE_PERIODS=off');
test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 150_000 });

type Fixtures = { context: Parameters<typeof m.newWorld>[0]; request: Parameters<typeof m.newWorld>[1]; baseURL?: string };

async function seed(f: Fixtures, label: string, linked = false) {
  const w = await m.newWorld(f.context, f.request, f.baseURL, label);
  const name = `ZZ_${label}_${Date.now()}`;
  const id = await m.createMed(w, name, { start: m.day(-10) });
  const other = linked ? await m.createMed(w, name, { start: m.day(-10), time: m.AHEAD, group: id }) : null;
  await m.usualPast(w, id);
  m.materialize();
  const probe = await w.api.post(`/api/circles/${w.circleId}/medications/${id}/schedule`, {
    scope: 'only',
    recurrence_rule: 'every_other_day',
    dry_run: true,
  });
  expect(probe.status(), 'this backend must have the switch OFF').toBe(503);
  expect((await probe.json()).error.code).toBe('SCHEDULE_CHANGES_OFF');
  return { w, name, id, other };
}

for (const [label, change] of [
  ['repeat', 'repeat'],
  ['end date', 'end'],
  ['repeat with a new dose and time', 'all'],
] as const) {
  test(`12 ${label}: error with Retry, nothing written (Retry writes nothing either)`, async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const s = await seed({ context, request, baseURL }, 'off1');
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    if (change === 'end') await dialog.locator('#recurrence_end_date').fill(m.day(5));
    else await m.chooseRepeat(dialog, 'Every other day');
    if (change === 'all') {
      await dialog.locator('#medication_dosage').fill('20mg');
      await dialog.locator('#scheduled_time').fill('00:20');
    }
    const before = m.storedState(s.w.circleId);
    const patches = countRequests(page, 'PATCH', /\/events\//);
    await m.pressSave(page, dialog);
    await expect(page.getByText(MESSAGE)).toBeVisible({ timeout: 30_000 });
    await m.shot(page, `switch-off-${change}`);
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText(MESSAGE)).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toBeVisible();
    await patches.expectCount(0);
    expect(m.storedState(s.w.circleId)).toEqual(before);
  });
}

test('12 the whole message can be read (not cut off over the open form)', async ({ page, context, request, baseURL }) => {
  const s = await seed({ context, request, baseURL }, 'off5');
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  await m.pressSave(page, dialog);
  const text = page.getByText(MESSAGE);
  await expect(text).toBeVisible({ timeout: 30_000 });
  const cut = await text.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(cut, 'pixels of the message hidden below its clamp').toBeLessThanOrEqual(1);
});

test('12 linked repeat change: the error comes instead of the preview, nothing written', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const s = await seed({ context, request, baseURL }, 'off2', true);
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Every other day');
  const before = m.storedState(s.w.circleId);
  await dialog.getByTestId('add-event-save').click();
  await expect(page.getByText(MESSAGE)).toBeVisible({ timeout: 30_000 });
  await expect(m.question(page)).toHaveCount(0);
  await m.shot(page, 'switch-off-linked');
  expect(m.storedState(s.w.circleId)).toEqual(before);
});

test('12 Repeat: Once with the switch off takes the 1.4.5 path: no error, saved as a one-off', async ({ page, context, request, baseURL }) => {
  // Bug 9 (intended, owner): "Once" is NOT refused with the switch off. It is the old PATCH (rule null), which is what a
  // 1.4.5 client sends, and 1.4.5 rewrote the days before today for it (the known limit noted in
  // routeMedicationScheduleEdit). The refusal with Retry applies to repeat / end-date changes only (cases above).
  const s = await seed({ context, request, baseURL }, 'off3');
  const dialog = await m.openEdit(page, s.w.circleId, s.name);
  await m.chooseRepeat(dialog, 'Once');
  const calls = m.watchWrites(page);
  await m.pressSave(page, dialog);
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  await m.shot(page, 'switch-off-once');
  expect(calls.patches.length, 'one ordinary PATCH, no schedule request').toBe(1);
  expect(calls.schedule).toEqual([]);
  expect(m.root(s.id).recurrence_rule, 'saved as a one-off').toBeNull();
  await expect(page.getByText(MESSAGE, { exact: true })).toHaveCount(0);
});

for (const [label, field, value] of [
  ['name', '#title', 'renamed'],
  ['dose', '#medication_dosage', '20mg'],
  ['time', '#scheduled_time', '00:20'],
] as const) {
  test(`12 a ${label}-only edit still saves, past unchanged`, async ({ page, context, request, baseURL }) => {
    const s = await seed({ context, request, baseURL }, 'off4');
    // A medication that has really been running. (The back-dated shape is pinned in the main file, test 7.)
    m.pastRows(s.id);
    const past = await m.pastReads(s.w, [s.id]);
    const dialog = await m.openEdit(page, s.w.circleId, s.name);
    const input = dialog.locator(label === 'name' ? '#medication_name, #title' : field).first();
    const next = label === 'name' ? `${s.name}_renamed` : value;
    await input.fill(next);
    await m.saveAndClose(page, dialog);
    const stored = m.root(s.id);
    expect(label === 'name' ? stored.medication_name : label === 'dose' ? stored.medication_dosage : stored.scheduled_time).toBe(next);
    expect(stored.recurrence_rule).toBe('daily');
    expect(stored.recurrence_history).toBeNull();
    const now = await m.pastReads(s.w, [s.id]);
    const withoutTimes = (r: Record<string, any>) => ({ ...r, report: { ...r.report, times: undefined } });
    if (label === 'time') {
      expect(withoutTimes(now), 'the days before today').toEqual(withoutTimes(past));
    } else {
      // Spec S16 (accepted, owner list item H17g): an UNMARKED day with no row shows the current name / dose. Everything
      // recorded keeps its label, and no day appears or goes.
      const marked = (cal: string[]) => cal.filter((line) => !/ - -$/.test(line));
      expect(marked(now.cal), 'marked days keep their name and dose').toEqual(marked(past.cal));
      expect(now.records, 'confirmations unchanged').toEqual(past.records);
      expect(now.cal.length, 'no day appears or goes').toBe(past.cal.length);
      expect(now.adherence, 'adherence unchanged').toEqual(past.adherence);
    }
    expect.soft(now.report.times, 'doctor report time-of-day breakdown').toEqual(past.report.times);
  });
}
