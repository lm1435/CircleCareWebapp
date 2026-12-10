import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from '../fixtures';
import { dbQuery, sqlStr } from '../unhappy';
import { sqlExec } from '../db';
import { apiSession, deleteSeries, uniqueSuffix, type ApiSession } from '../notesFirstClassShared';

// ===========================================================================
// EDIT MEDICATION = V2 (1.4.6, owner approval 12-05, docs/mocks-146/edit-times/).
//
// When? and What time? fold into summary rows. What time? holds "Editing <time>" + Change time, "Also taken at"
// (each with Discontinue) and "Add a time". Pinned against the real API and DB:
//
//   POSITIVE  Discontinue + Add a time, then Save: the stopped time is DISCONTINUED (its row and history kept),
//             the new time is a new row pointing at the main row with no pill count of its own.
//   POSITIVE  Adding a discontinued time back REACTIVATES that same row (no second row at that clock).
//   NEGATIVE  Nothing is written before Save; no DELETE ever; the opened time has no Discontinue.
//
// Daily medications seeded through the API, started days ago; the recipient zone is pinned to the browser's,
// so "8:00 AM" on the page is the stored 08:00. Nothing depends on the weekday or the time of day.
// ===========================================================================

const PREFIX = 'ZZ_E2E_EDITTIMES_';
const DOSE = '10mg';

async function createRoot(
  api: ApiSession,
  circleId: string,
  name: string,
  start: string,
  time: string,
  refillGroupId?: string
): Promise<string> {
  const res = await api.post(`/api/circles/${circleId}/events`, {
    event_type: 'medication',
    title: name,
    medication_name: name,
    medication_dosage: DOSE,
    scheduled_date: start,
    scheduled_time: time,
    recurrence_rule: 'daily',
    notifications_enabled: false,
    ...(refillGroupId ? { refill_group_id: refillGroupId, track_refills: false } : {}),
  });
  expect(res.status(), `create ${time}: ${await res.text()}`).toBe(201);
  return ((await res.json()) as { data: { event: { id: string } } }).data.event.id;
}

interface Root {
  id: string;
  hhmm: string;
  refill_group_id: string | null;
  track_refills: boolean | null;
  quantity_remaining: number | null;
  discontinued: boolean;
  deleted: boolean;
}
/** Every series root of the medication `name`, deleted ones included, by time. */
function roots(circleId: string, name: string): Root[] {
  return dbQuery<Root>(
    `select id, to_char(scheduled_time, 'HH24:MI') as hhmm, refill_group_id::text as refill_group_id, track_refills,
            quantity_remaining, (discontinued_at is not null) as discontinued, (deleted_at is not null) as deleted
       from calendar_events
      where circle_id = ${sqlStr(circleId)}::uuid and medication_name = ${sqlStr(name)} and parent_event_id is null
      order by scheduled_time, created_at`
  );
}

function dayIn(tz: string, offsetDays: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date()
  );
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
}

async function arrange(
  page: Page,
  request: Parameters<typeof apiSession>[0],
  account: { email: string; password: string; userId: string },
  circleId: string
): Promise<{ api: ApiSession; start: string }> {
  const viewerTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  sqlExec(
    `update users set timezone = ${sqlStr(viewerTz)} where id = ${sqlStr(account.userId)}::uuid
        or id in (select user_id from circle_memberships where circle_id = ${sqlStr(circleId)}::uuid);`
  );
  return { api: await apiSession(request, account), start: dayIn(viewerTz, -3) };
}

const rowsOf = (page: Page, name: string): Locator => page.getByTestId('med-time-row').filter({ hasText: name });

async function openEdit(page: Page, circleId: string, name: string, timeLabel: string): Promise<Locator> {
  await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
  const row = rowsOf(page, name).filter({ has: page.getByText(timeLabel, { exact: true }) });
  await expect(row, `the ${timeLabel} row of ${name}`).toHaveCount(1, { timeout: 25_000 });
  await row.getByRole('button', { name: `More actions for ${name}` }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit medication' });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  return dialog;
}

async function openTimes(dialog: Locator): Promise<void> {
  const row = dialog.getByTestId('edit-times-row');
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  await expect(dialog.getByTestId('med-times-editor')).toBeVisible();
}

const isEventsWrite = (r: Request): boolean =>
  ['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method()) && /\/api\/circles\/[^/]+\/events/.test(r.url());

const created: string[] = [];
test.afterEach(async ({ request, account, circleId }) => {
  try {
    const api = await apiSession(request, account);
    for (const id of created.splice(0)) await deleteSeries(api, circleId, id);
  } catch {
    // teardown purges the account anyway
  }
});

test('Discontinue a time and Add a time: nothing before Save; then a discontinue (never a delete) and a linked new row', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(180_000);
  const { api, start } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}${uniqueSuffix()}`;
  const main = await createRoot(api, circleId, name, start, '08:00');
  const evening = await createRoot(api, circleId, name, start, '20:00', main);
  created.push(main, evening);

  const dialog = await openEdit(page, circleId, name, '8:00 AM');
  const timesRow = dialog.getByTestId('edit-times-row');
  // Folded: the opened time leads, the other follows.
  await expect(timesRow).toHaveAttribute('aria-expanded', 'false');
  await expect(dialog.getByTestId('edit-when-row')).toHaveAttribute('aria-expanded', 'false');
  await expect(timesRow).toContainText(/Editing 8:00\s?AM/, { timeout: 20_000 });
  await expect(timesRow).toContainText(/Also 8:00\s?PM/);

  const writes: string[] = [];
  page.on('request', (r) => {
    if (isEventsWrite(r)) writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });

  await openTimes(dialog);
  // NEGATIVE: the opened time is not removable here.
  await expect(dialog.getByTestId('med-times-own').getByRole('button', { name: /Discontinue/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: /^Discontinue 8:00\s?PM$/ }).click();
  const ask = page.getByRole('dialog', { name: /^Discontinue 8:00\s?PM\?$/ });
  await expect(ask).toContainText('Nothing changes until you tap Save changes.');
  await ask.getByRole('button', { name: /^Discontinue 8:00\s?PM$/ }).click();
  await expect(dialog.getByTestId('med-times-other')).toHaveAttribute('data-state', 'discontinue');

  await dialog.getByTestId('med-times-add').click();
  await dialog.getByTestId('med-times-add-midday').click();
  await expect(dialog.getByTestId('med-times-new')).toContainText(/12:00\s?PM/);
  await expect(dialog.getByTestId('med-times-new-dose')).toHaveText(`${DOSE} · Starts with its next dose`);
  await expect(timesRow).toContainText(/8:00\s?PM discontinues when you save/);
  await expect(timesRow.getByTestId('edit-times-changed')).toHaveText('Changed');

  const shots = join(process.cwd(), 'test-results', 'edit-times');
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(600);
  await dialog.screenshot({ path: join(shots, 'times-open-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(600);
  await dialog.screenshot({ path: join(shots, 'times-open-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });

  // NEGATIVE: every change so far is pending; nothing was written.
  expect(writes, 'nothing is sent before Save').toEqual([]);

  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });

  await expect
    .poll(() => roots(circleId, name).map((r) => `${r.hhmm}${r.discontinued ? ' stopped' : ''}${r.deleted ? ' deleted' : ''}`), {
      timeout: 20_000,
    })
    .toEqual(['08:00', '12:00', '20:00 stopped']);
  const after = roots(circleId, name);
  const added = after.find((r) => r.hhmm === '12:00')!;
  created.push(added.id);
  expect(added.refill_group_id, 'the new time points at the main row').toBe(main);
  expect(added.track_refills, 'no pill count of its own').toBe(false);
  expect(added.quantity_remaining).toBeNull();
  expect(after.find((r) => r.hhmm === '20:00')!.id, 'the discontinued time is the same row').toBe(evening);
  // NEGATIVE: removing a time is never a DELETE.
  expect(writes.filter((w) => w.startsWith('DELETE'))).toEqual([]);
});

for (const ended of ['past', 'future'] as const) {
  test(`Adding a discontinued time back reactivates that row (no second row at that clock); its ${ended} end ${
    ended === 'past' ? 'takes the opened time\'s (none), so it has doses again' : 'is left alone'
  }`, async ({ page, request, circleId, account }) => {
    test.setTimeout(180_000);
    const { api, start } = await arrange(page, request, account, circleId);
    const name = `${PREFIX}${uniqueSuffix()}`;
    const main = await createRoot(api, circleId, name, start, '08:00');
    const evening = await createRoot(api, circleId, name, start, '20:00', main);
    created.push(main, evening);
    const stop = await api.patch(`/api/circles/${circleId}/events/${evening}/medication-status`, {
      discontinued: true,
      scope: 'series',
    });
    expect(stop.ok(), `discontinue: ${await stop.text()}`).toBe(true);
    // The stopped time's own end: one that already passed (start + 1 day, before today) or one far ahead.
    const end = ended === 'past' ? dbQuery<{ d: string }>(`select (${sqlStr(start)}::date + 1)::text as d`)[0].d : '2099-12-31';
    sqlExec(`update calendar_events set recurrence_end_date = ${sqlStr(end)} where id = ${sqlStr(evening)}::uuid;`);
    const before = endOf(evening);

    const dialog = await openEdit(page, circleId, name, '8:00 AM');
    await expect(dialog.getByTestId('edit-times-row')).toContainText(/Editing 8:00\s?AM/, { timeout: 20_000 });
    await openTimes(dialog);
    await dialog.getByTestId('med-times-add').click();
    await dialog.locator('#add_time').fill('20:00');
    await expect(dialog.getByTestId('med-times-new')).toContainText(/8:00\s?PM/);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });

    await expect
      .poll(() => roots(circleId, name).map((r) => `${r.hhmm}${r.discontinued ? ' stopped' : ''}`), { timeout: 20_000 })
      .toEqual(['08:00', '20:00']);
    expect(roots(circleId, name).find((r) => r.hhmm === '20:00')!.id, 'the same row came back').toBe(evening);
    const after = endOf(evening);
    // Only the end may move: the start and the time are never rewritten.
    expect({ start: after.start, time: after.time }).toEqual({ start: before.start, time: before.time });
    if (ended === 'past') expect(after.end, 'a passed end takes the opened time\'s (none)').toBeNull();
    else expect(after.end, 'a future end is left alone').toBe('2099-12-31');
  });
}

/** Opens Edit on 8:00 AM of an 8 AM + 8 PM medication, changes the dose and adds 12:00 PM, then Saves. */
async function askForDose(page: Page, circleId: string, name: string): Promise<Locator> {
  const dialog = await openEdit(page, circleId, name, '8:00 AM');
  await expect(dialog.getByTestId('edit-times-row')).toContainText(/Editing 8:00\s?AM/, { timeout: 20_000 });
  await dialog.getByLabel('Dosage').fill('25mg');
  await openTimes(dialog);
  await dialog.getByTestId('med-times-add').click();
  await dialog.getByTestId('med-times-add-midday').click();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const ask = page.getByRole('dialog', { name: 'Apply the dose change to both times?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  return ask;
}

test('The change question lists old to new; "Only" leaves the other time; the new time takes the new dose; 200% zoom', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(180_000);
  const { api, start } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}${uniqueSuffix()}`;
  const main = await createRoot(api, circleId, name, start, '08:00');
  const evening = await createRoot(api, circleId, name, start, '20:00', main);
  created.push(main, evening);

  const ask = await askForDose(page, circleId, name);
  await expect(ask.getByTestId('linked-change-dose')).toContainText('10mg changes to 25mg');
  await expect(ask.getByTestId('linked-edit-new-time')).toContainText(/12:00\s?PM · Daily · 25mg/);
  // v5: the timeline lists both times (the time only, the opened one marked); the time did not change, so no line.
  await expect(ask.getByTestId('linked-timeline').getByRole('listitem')).toHaveCount(2);
  await expect(ask.getByTestId('linked-timeline-this-one')).toHaveCount(1);
  await expect(ask.getByTestId('linked-edit-only')).toHaveCount(0);
  // NEGATIVE: only what changes is listed.
  await expect(ask.getByTestId('linked-changes').getByRole('listitem')).toHaveCount(2);
  await expect(ask).not.toContainText(/stays:|If you choose/);

  const shots = join(process.cwd(), 'test-results', 'edit-times');
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, 'question-light.png') });
  // 200% zoom of a 1280x800 window: the dialog scrolls, the answers are at the end and nothing is cut sideways.
  await page.setViewportSize({ width: 640, height: 400 });
  const body = ask.getByRole('region');
  expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight), 'the body scrolls').toBe(true);
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'no sideways cut').toBe(true);
  await page.screenshot({ path: join(shots, 'question-zoom-top.png') });
  const only = ask.getByRole('button', { name: /^Only 8:00\s?AM$/ });
  // 2026-12-09 (final order): a stacked card, Cancel, Only, Both last, so at 200% zoom they no longer all fit
  // one screen: each one must be reachable by scrolling the body, whole and not cut.
  const cancelFirst = ask.getByRole('button', { name: 'Cancel', exact: true });
  await cancelFirst.scrollIntoViewIfNeeded();
  await expect(cancelFirst).toBeInViewport({ ratio: 1 });
  for (const label of ['Only 8:00 AM', 'Both times']) {
    const answer = label.startsWith('Only') ? only : ask.getByRole('button', { name: label, exact: true });
    await answer.scrollIntoViewIfNeeded();
    // 0.98, not 1: the last button ends on the card's padding edge and lands a sub-pixel short at 200%.
    await expect(answer).toBeInViewport({ ratio: 0.98 });
  }
  await page.screenshot({ path: join(shots, 'question-zoom-end.png') });
  await only.scrollIntoViewIfNeeded();
  await only.click();

  await expect
    .poll(
      () =>
        dbQuery<{ v: string }>(
          `select to_char(scheduled_time, 'HH24:MI') || ' ' || medication_dosage as v from calendar_events
             where circle_id = ${sqlStr(circleId)}::uuid and medication_name = ${sqlStr(name)} and parent_event_id is null
             order by scheduled_time`
        ).map((r) => r.v),
      { timeout: 20_000 }
    )
    .toEqual(['08:00 25mg', '12:00 25mg', '20:00 10mg']);
  created.push(roots(circleId, name).find((r) => r.hhmm === '12:00')!.id);
});

test('v5 sheet: dose + time changed shows the dose once, the Times timeline (old struck, new, "this one") and the time line; AUTHORED, NOT RUN', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(180_000);
  const { api, start } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}${uniqueSuffix()}`;
  const main = await createRoot(api, circleId, name, start, '08:00');
  const evening = await createRoot(api, circleId, name, start, '20:00', main);
  created.push(main, evening);
  const dialog = await openEdit(page, circleId, name, '8:00 AM');
  await dialog.getByLabel('Dosage').fill('25mg');
  await openTimes(dialog);
  await dialog.locator('#scheduled_time').fill('09:00');
  // The form's top line still names the time as it was when the edit began.
  await expect(dialog.getByTestId('edit-times-intro')).toContainText(/Changes here are for the 8:00\s?AM time\./);
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const ask = page.getByRole('dialog', { name: 'Apply the dose change to both times?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  // POSITIVE: the dose once, then the timeline.
  await expect(ask.getByTestId('linked-change-dose')).toContainText('10mg changes to 25mg');
  const rows = ask.getByTestId('linked-timeline-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByTestId('linked-timeline-old')).toHaveText(/^8:00\s?AM$/);
  await expect(rows.first()).toContainText(/9:00\s?AM/);
  await expect(rows.first().getByTestId('linked-timeline-this-one')).toHaveText(/this one/i);
  await expect(ask.getByTestId('linked-edit-only')).toHaveText('Time changes only the time you edited.');
  // NEGATIVE: the time is not a row of the "What you changed" box, and the other time is plain.
  await expect(ask.getByTestId('linked-change-time')).toHaveCount(0);
  await expect(rows.nth(1).getByTestId('linked-timeline-old')).toHaveCount(0);
  await ask.getByRole('button', { name: 'Both times' }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  await expect
    .poll(() => roots(circleId, name).map((r) => r.hhmm), { timeout: 20_000 })
    .toEqual(['09:00', '20:00']);
});

/** `HH:MM <rule> <end> <name suffix>` of each series root, by time. */
function schedules(start: string, ids: string[]): string[] {
  return dbQuery<{ v: string }>(
    `select to_char(scheduled_time, 'HH24:MI') || ' ' || recurrence_rule || ' ' || coalesce(recurrence_end_date::text, 'none')
            || ' ' || (medication_name like '%\\_N')::text as v
       from calendar_events where id in (${ids.map((id) => `${sqlStr(id)}::uuid`).join(', ')}) and scheduled_date >= ${sqlStr(start)}::date
      order by scheduled_time`
  ).map((r) => r.v);
}

async function linkedPair(
  page: Page,
  request: Parameters<typeof apiSession>[0],
  account: { email: string; password: string; userId: string },
  circleId: string
) {
  const { api, start } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}${uniqueSuffix()}`;
  const main = await createRoot(api, circleId, name, start, '08:00');
  const evening = await createRoot(api, circleId, name, start, '20:00', main);
  created.push(main, evening);
  // The server moves a start whose time has passed; the series must have days behind it whatever the hour.
  sqlExec(`update calendar_events set scheduled_date = ${sqlStr(start)}::date where medication_name = ${sqlStr(name)}
             and parent_event_id is null;`);
  const dialog = await openEdit(page, circleId, name, '8:00 AM');
  await expect(dialog.getByTestId('edit-times-row')).toContainText(/Editing 8:00\s?AM/, { timeout: 20_000 });
  return { name, start, main, evening, dialog };
}

test('"Both times" with a name and a repeat change: both go to every time, and the sheet lists them once', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(180_000);
  const { name, start, main, evening, dialog } = await linkedPair(page, request, account, circleId);
  await dialog.getByTestId('edit-when-row').click();
  await dialog.getByRole('radio', { name: 'Every week' }).click();
  await dialog.getByLabel(/Medication name/i).fill(`${name}_N`);
  const writes: { url: string; body: string }[] = [];
  page.on('request', (r) => {
    if (isEventsWrite(r)) writes.push({ url: new URL(r.url()).pathname, body: r.postData() ?? '' });
  });
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const ask = page.getByRole('dialog', { name: 'Apply these changes to both times?' });
  // 1.4.6 (owner 2026-12-04): the question names every changed field once; "Both times" copies the repeat too.
  await expect(ask.getByTestId('linked-change-repeat')).toContainText(/Daily.*Weekly/, { timeout: 15_000 });
  await expect(ask.getByTestId('linked-edit-only')).toHaveCount(0);
  await expect(ask).not.toContainText('Changes start today.');
  expect(writes, 'nothing is sent while the question is open').toEqual([]);
  await ask.getByRole('button', { name: 'Both times' }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });

  await expect
    .poll(() => schedules(start, [main, evening]), { timeout: 20_000 })
    .toEqual(['08:00 weekly none true', '20:00 weekly none true']);
  // The other time was really written (the repeat reached it), not skipped.
  expect(writes.filter((w) => w.url.includes(evening)).length).toBeGreaterThan(0);
});

test('A repeat change alone asks Both or Only; "Only" changes the opened time only', async ({ page, request, circleId, account }) => {
  test.setTimeout(180_000);
  const { start, main, evening, dialog } = await linkedPair(page, request, account, circleId);
  await dialog.getByTestId('edit-when-row').click();
  await dialog.getByRole('radio', { name: 'Every week' }).click();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  // 1.4.6 (owner 2026-12-04): a repeat change on a linked medication asks, like every other linked change.
  const ask = page.getByRole('dialog', { name: 'Apply the repeat change to both times?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  await ask.getByRole('button', { name: /^Only 8:00\s?AM$/ }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  await expect
    .poll(() => schedules(start, [main, evening]), { timeout: 20_000 })
    .toEqual(['08:00 weekly none false', '20:00 daily none false']);
});

function endOf(id: string): { start: string; time: string; end: string | null } {
  return dbQuery<{ start: string; time: string; end: string | null }>(
    `select scheduled_date::text as start, to_char(scheduled_time, 'HH24:MI') as time, recurrence_end_date::text as "end"
       from calendar_events where id = ${sqlStr(id)}::uuid`
  )[0];
}
