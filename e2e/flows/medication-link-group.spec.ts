import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page, Request } from '@playwright/test';
import { weekChipCount, clickWeekChip } from '../helpers';
import { test, expect } from '../fixtures';
import { dbQuery, sqlStr } from '../unhappy';
import { sqlExec } from '../db';
import {
  apiSession,
  deleteSeries,
  deleteViaMoreMenu,
  gotoWeekContaining,
  uniqueSuffix,
  type ApiSession,
} from '../notesFirstClassShared';

// ===========================================================================
// ONE MEDICATION = THE DOSE TIMES ADDED TOGETHER IN ONE FORM
// (owner decision 2026-12-02).
//
// A multi-time medication is stored as one series root per time: the first
// time picked owns the bottle and the others point at it through
// `refill_group_id`. That link IS the medication. Delete, rename / dose /
// reminder edits and Discontinue follow it; two medications added separately
// stay independent even at the same name and dose.
//
// REGRESSION this file pins (proven live before the fix): one Delete of a
// three-time medication from the Meds page removed ONE time (or all of them),
// depending on which row the page happened to send.
//
//   (a) a three-time medication deleted once is gone, list and DB, for both
//       orderings (the first time picked is the earliest / the latest);
//   (b) a rename from ONE row shows on every time (still one medication), and
//       reminders turned off from ONE row are off for all;
//   (c) two separately added same-name same-dose medications stay independent
//       through discontinue, edit and delete;
//   (d) the list with a 4-time medication at narrow widths, light and dark:
//       no horizontal overflow, every "also" line inside its row (screenshots).
//
// Seeded through the real API exactly the way the add form stores it. The
// recipient zone is pinned to the browser zone so "8:00 AM" on the page is the
// stored 08:00.
// ===========================================================================

const PREFIX = 'ZZ_E2E_LINK_';
const DOSE = '10mg';

async function createRoot(
  api: ApiSession,
  circleId: string,
  name: string,
  start: string,
  time: string,
  refillGroupId?: string,
  notificationsEnabled = false
): Promise<string> {
  const res = await api.post(`/api/circles/${circleId}/events`, {
    event_type: 'medication',
    title: name,
    medication_name: name,
    medication_dosage: DOSE,
    scheduled_date: start,
    scheduled_time: time,
    recurrence_rule: 'daily',
    notifications_enabled: notificationsEnabled,
    ...(refillGroupId ? { refill_group_id: refillGroupId, track_refills: false } : {}),
  });
  expect(res.status(), `create ${time}: ${await res.text()}`).toBe(201);
  return ((await res.json()) as { data: { event: { id: string } } }).data.event.id;
}

interface RootRow {
  id: string;
  name: string;
  /** Not `t`: sqlRows aliases its subquery `t`, and json_agg(t) would then aggregate the column. */
  hhmm: string;
  notifications_enabled: boolean;
  discontinued: boolean;
}
/** The LIVE series roots among `ids` (not deleted), by time. */
function liveRoots(ids: string[]): RootRow[] {
  if (ids.length === 0) return [];
  return dbQuery<RootRow>(
    `select id, medication_name as name, to_char(scheduled_time, 'HH24:MI') as hhmm, notifications_enabled,
            (discontinued_at is not null) as discontinued
       from calendar_events
      where id in (${ids.map((id) => `${sqlStr(id)}::uuid`).join(', ')})
        and parent_event_id is null and deleted_at is null
      order by scheduled_time`
  );
}

function todayIn(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Seed date for tests that need the dose on the CALENDAR. Never today: the server moves a medication whose time
 * has already passed today to a later day (utils/medicationStartRoll), which on a Saturday is next week.
 * Tomorrow is never moved; open it with `gotoWeekContaining`, since it can be in the next week too.
 */
function dayAfter(date: string, days = 1): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Pin the circle's zone to the browser's, and return the API session + the recipient's today. */
async function arrange(
  page: Page,
  request: Parameters<typeof apiSession>[0],
  account: { email: string; password: string; userId: string },
  circleId: string
): Promise<{ api: ApiSession; today: string }> {
  const viewerTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  sqlExec(
    `update users set timezone = ${sqlStr(viewerTz)} where id = ${sqlStr(account.userId)}::uuid
        or id in (select user_id from circle_memberships where circle_id = ${sqlStr(circleId)}::uuid);`
  );
  return { api: await apiSession(request, account), today: todayIn(viewerTz) };
}

const rowsOf = (page: Page, name: string): Locator =>
  page.getByTestId('med-time-row').filter({ hasText: name });

async function gotoMeds(page: Page, circleId: string): Promise<void> {
  await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
}

/** Open the overflow menu of the row of `name` showing `timeLabel`, and choose `action`. */
async function chooseOnRow(page: Page, name: string, timeLabel: string, action: string): Promise<void> {
  const row = rowsOf(page, name).filter({ has: page.getByText(timeLabel, { exact: true }) });
  await expect(row, `the ${timeLabel} row of ${name}`).toHaveCount(1, { timeout: 25_000 });
  await row.getByRole('button', { name: `More actions for ${name}` }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: action, exact: true }).click();
}

const isEventsWrite = (r: Request, method: string): boolean =>
  r.method() === method && /\/api\/circles\/[^/]+\/events\//.test(r.url());

const created: string[] = [];
test.afterEach(async ({ request, account, circleId }) => {
  try {
    const api = await apiSession(request, account);
    for (const id of created.splice(0)) await deleteSeries(api, circleId, id);
  } catch {
    // teardown purges the account anyway
  }
});

// ---------------------------------------------------------------------------
// (a) Delete follows the link
// ---------------------------------------------------------------------------
for (const scenario of [
  { label: 'the first time picked is the EARLIEST', times: ['08:00', '14:00', '20:00'] },
  { label: 'the first time picked is the LATEST', times: ['20:00', '08:00', '14:00'] },
]) {
  test(`(a) ONE Delete of a three-time medication removes the medication: ${scenario.label}`, async ({
    page,
    request,
    circleId,
    account,
  }) => {
    test.setTimeout(240_000);
    const { api, today } = await arrange(page, request, account, circleId);
    // Each row of the page in turn: whichever row is clicked, the whole medication goes.
    for (const clicked of ['8:00 AM', '2:00 PM', '8:00 PM']) {
      const name = `${PREFIX}DEL_${uniqueSuffix()}`;
      const primary = await createRoot(api, circleId, name, today, scenario.times[0]);
      const ids = [
        primary,
        await createRoot(api, circleId, name, today, scenario.times[1], primary),
        await createRoot(api, circleId, name, today, scenario.times[2], primary),
      ];
      created.push(...ids);

      await gotoMeds(page, circleId);
      await expect(rowsOf(page, name), 'three rows, one per time').toHaveCount(3, { timeout: 25_000 });
      await chooseOnRow(page, name, clicked, 'Delete');
      // THE QUESTION (owner decision 2026-12-03): the other times are named, the customer decides.
      const dialog = page.getByRole('dialog', { name: 'Delete all 3 times?' });
      await expect(dialog).toContainText(`This can apply to 3 times of ${name}:`);
      await expect(dialog.getByRole('listitem')).toHaveCount(3);
      if (clicked === '8:00 AM' && scenario.times[0] === '08:00') {
        // The MAIN time: "Only 8:00 AM" would discontinue it, and the dialog says so.
        await expect(dialog).toContainText(/If you choose Only 8:00\s?AM, it moves to Inactive instead of being deleted/);
        const shots = join(process.cwd(), 'test-results', 'linked-question');
        mkdirSync(shots, { recursive: true });
        await page.waitForTimeout(1200);
        await page.screenshot({ path: join(shots, 'delete-question-main-light.png') });
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForTimeout(800);
        await page.screenshot({ path: join(shots, 'delete-question-main-dark.png') });
        await page.emulateMedia({ colorScheme: 'light' });
      }

      const deletes: Request[] = [];
      const onRequest = (r: Request) => {
        if (isEventsWrite(r, 'DELETE')) deletes.push(r);
      };
      page.on('request', onRequest);
      const done = page.waitForResponse((r) => isEventsWrite(r.request(), 'DELETE'));
      await dialog.getByRole('button', { name: 'All 3 times', exact: true }).click();
      expect((await done).status()).toBe(200);
      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
      await expect(page.getByText('Medication deleted')).toBeVisible({ timeout: 10_000 });
      page.off('request', onRequest);

      // Every time chosen = ONE plain DELETE of the MAIN row (no scope, no date); the server takes the link with it.
      expect(deletes, 'exactly one DELETE').toHaveLength(1);
      const url = new URL(deletes[0].url());
      expect(url.searchParams.get('deleteScope')).toBeNull();
      expect(url.searchParams.get('scheduledDate')).toBeNull();
      expect(url.pathname.split('/').pop()).toBe(primary);

      // Gone from the list (after a real reload) and from the database.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('tablist', { name: 'Medications' })).toBeVisible({ timeout: 25_000 });
      await expect(rowsOf(page, name), `no row of ${name} after ONE Delete (${clicked})`).toHaveCount(0, {
        timeout: 20_000,
      });
      expect(liveRoots(ids), `no live dose time left in the DB (${clicked})`).toEqual([]);
    }
  });
}

// ---------------------------------------------------------------------------
// (b) An edit of one row reaches every linked time
// ---------------------------------------------------------------------------
test('(b) the cancelled customer: rename from ONE row asks, "All 3 times" renames every time; reminders off the same way', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(240_000);
  const { api, today } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}EDIT_${uniqueSuffix()}`;
  const renamed = `${name}_R`;
  const primary = await createRoot(api, circleId, name, today, '08:00', undefined, true);
  const ids = [
    primary,
    await createRoot(api, circleId, name, today, '14:00', primary, true),
    await createRoot(api, circleId, name, today, '20:00', primary, true),
  ];
  created.push(...ids);
  expect(liveRoots(ids).map((r) => r.notifications_enabled)).toEqual([true, true, true]);

  await gotoMeds(page, circleId);
  await expect(rowsOf(page, name)).toHaveCount(3, { timeout: 25_000 });
  // Each row names the medication's other times.
  await expect(
    rowsOf(page, name).filter({ has: page.getByText('2:00 PM', { exact: true }) }).getByTestId('med-row-also')
  ).toHaveText(/^also 8:00\s?AM, 8:00\s?PM$/);

  // RENAME from the 2:00 PM row (a linked, non-owner time).
  await chooseOnRow(page, name, '2:00 PM', 'Edit');
  let dialog = page.getByRole('dialog', { name: 'Edit medication' });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  const nameField = dialog.getByLabel(/Medication name/i);
  await expect(nameField).toHaveValue(name, { timeout: 15_000 });
  await nameField.fill(renamed);
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  // THE QUESTION (owner decision 2026-12-03): the app asks, the customer decides.
  const ask = page.getByRole('dialog', { name: 'Apply the name change to all 3 times?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  // v5: the times are a timeline (the time only; the opened one carries the "this one" pill), no lead sentence
  await expect(ask).not.toContainText('is taken at');
  await expect(ask.getByTestId('linked-timeline').getByRole('listitem')).toHaveText([/^8:00\s?AM$/, /^2:00\s?PMthis one$/i, /^8:00\s?PM$/]);
  await expect(ask.getByTestId('linked-change-name')).toContainText(`${name} changes to ${renamed}`);
  // NEGATIVE: the time did not change, so no "Time changes only..." line, and no "Only ..." sentence any more
  await expect(ask.getByTestId('linked-edit-only')).toHaveCount(0);
  // A choice of how to apply is a stacked card (Cancel, Only, All last); one Cancel, and Save behind stays at rest until an answer.
  await expect(ask.locator('[data-layout="card"]')).toHaveCount(1);
  await expect(ask.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(1);
  await expect(page.getByTestId('add-event-save')).not.toHaveAttribute('aria-busy', 'true');
  await expect(ask.getByRole('button', { name: 'Only 2:00 PM' })).toBeVisible();
  const shots = join(process.cwd(), 'test-results', 'linked-question');
  mkdirSync(shots, { recursive: true });
  // Let the dialog and any boot overlay finish animating: a screenshot is evidence, not a frame mid-fade.
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('boot-mark-wrap')).toHaveCount(0);
  await page.screenshot({ path: join(shots, 'edit-question-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, 'edit-question-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  let patches = 0;
  page.on('request', (r) => {
    if (isEventsWrite(r, 'PATCH')) patches++;
  });
  await ask.getByRole('button', { name: 'All 3 times' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => patches, { timeout: 15_000 }).toBe(3);

  // Every time carries the new name, in the DB and on the page; still ONE medication (3 rows, same times).
  expect(liveRoots(ids).map((r) => `${r.hhmm} ${r.name}`)).toEqual([
    `08:00 ${renamed}`,
    `14:00 ${renamed}`,
    `20:00 ${renamed}`,
  ]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(rowsOf(page, renamed)).toHaveCount(3, { timeout: 25_000 });
  await expect(page.getByTestId('med-time-row').filter({ hasText: new RegExp(`${name}(?!_R)`) })).toHaveCount(0);
  await expect(rowsOf(page, renamed).getByTestId('med-row-also')).toHaveCount(3);

  // REMINDERS OFF from the 8:00 PM row.
  await chooseOnRow(page, renamed, '8:00 PM', 'Edit');
  dialog = page.getByRole('dialog', { name: 'Edit medication' });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByLabel(/Medication name/i)).toHaveValue(renamed, { timeout: 15_000 });
  await dialog.getByTestId('reminders-summary-row').click();
  const enable = dialog.getByRole('switch', { name: /Enable notifications/ });
  await expect(enable).toBeVisible();
  await expect(enable).toBeChecked();
  await enable.click();
  await expect(enable).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const askReminders = page.getByRole('dialog', { name: 'Apply the reminders change to all 3 times?' });
  await expect(askReminders.getByTestId('linked-change-reminders')).toContainText(/Reminders.*changes to off/i);
  await askReminders.getByRole('button', { name: 'All 3 times' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => liveRoots(ids).map((r) => r.notifications_enabled), { timeout: 15_000 }).toEqual([false, false, false]);
  expect(
    liveRoots(ids).map((r) => r.notifications_enabled),
    'reminders are off for every linked time'
  ).toEqual([false, false, false]);
  // The times themselves did not move.
  expect(liveRoots(ids).map((r) => r.hhmm)).toEqual(['08:00', '14:00', '20:00']);
});

test('(b2) "Only" renames that one time: the others keep their name and the link (still one bottle)', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(180_000);
  const { api, today } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}ONLY_${uniqueSuffix()}`;
  const primary = await createRoot(api, circleId, name, today, '08:00');
  const ids = [primary, await createRoot(api, circleId, name, today, '20:00', primary)];
  created.push(...ids);
  await gotoMeds(page, circleId);
  await chooseOnRow(page, name, '8:00 PM', 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit medication' });
  const nameField = dialog.getByLabel(/Medication name/i);
  await expect(nameField).toHaveValue(name, { timeout: 15_000 });
  await nameField.fill(`${name}_N`);
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const ask = page.getByRole('dialog', { name: 'Apply the name change to both times?' });
  await expect(ask.getByRole('button', { name: 'Both times' })).toBeVisible({ timeout: 15_000 });
  await ask.getByRole('button', { name: 'Only 8:00 PM' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => liveRoots(ids).map((r) => `${r.hhmm} ${r.name}`), { timeout: 15_000 }).toEqual([
    `08:00 ${name}`,
    `20:00 ${name}_N`,
  ]);
  const link = dbQuery<{ g: string | null }>(`select refill_group_id::text as g from calendar_events where id = ${sqlStr(ids[1])}::uuid`);
  expect(link[0].g, 'the link (and the shared bottle) is kept').toBe(primary);
});

// ---------------------------------------------------------------------------
// (c) Medications added separately stay independent
// ---------------------------------------------------------------------------
test('(c) two separately added same-name same-dose medications stay independent through discontinue, edit and delete', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(240_000);
  const { api, today } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}SEP_${uniqueSuffix()}`;
  // No link between them: two forms, two medications.
  const early = await createRoot(api, circleId, name, today, '05:00');
  const late = await createRoot(api, circleId, name, today, '17:00');
  const keep = await createRoot(api, circleId, name, today, '21:00');
  created.push(early, late, keep);

  await gotoMeds(page, circleId);
  await expect(rowsOf(page, name), 'three separate rows').toHaveCount(3, { timeout: 25_000 });
  await expect(rowsOf(page, name).getByTestId('med-row-also'), 'no "also" line on any of them').toHaveCount(0);

  // DELETE the 5:00 AM one: the confirmation names only its time, and only it goes.
  await chooseOnRow(page, name, '5:00 AM', 'Delete');
  const del = page.getByRole('dialog', { name: 'Delete medication' });
  await expect(del).toContainText(`Delete ${name} ${DOSE} at 5:00 AM? It will be removed from your medication list`);
  await expect(del).not.toContainText('5:00 PM');
  await expect(del).not.toContainText('All');
  const deleted = page.waitForResponse((r) => isEventsWrite(r.request(), 'DELETE'));
  await del.getByRole('button', { name: 'Delete', exact: true }).click();
  const deleteRes = await deleted;
  expect(deleteRes.status()).toBe(200);
  expect(new URL(deleteRes.url()).pathname.split('/').pop()).toBe(early);
  await expect(del).toHaveCount(0, { timeout: 20_000 });
  expect(liveRoots([early, late, keep]).map((r) => r.hhmm)).toEqual(['17:00', '21:00']);
  await expect(rowsOf(page, name)).toHaveCount(2, { timeout: 20_000 });

  // EDIT (rename) the 5:00 PM one: the 9:00 PM one keeps its name; no "all times" note.
  const renamed = `${name}_R`;
  await chooseOnRow(page, name, '5:00 PM', 'Edit');
  const edit = page.getByRole('dialog', { name: 'Edit medication' });
  await expect(edit).toBeVisible({ timeout: 15_000 });
  await expect(edit.getByTestId('series-edit-note-linked')).toHaveCount(0);
  const nameField = edit.getByLabel(/Medication name/i);
  await expect(nameField).toHaveValue(name, { timeout: 15_000 });
  await nameField.fill(renamed);
  const patch = page.waitForResponse((r) => isEventsWrite(r.request(), 'PATCH'), { timeout: 25_000 });
  await edit.getByRole('button', { name: 'Save changes' }).click();
  expect((await patch).ok()).toBe(true);
  await expect(edit).toBeHidden({ timeout: 20_000 });
  expect(liveRoots([late, keep]).map((r) => `${r.hhmm} ${r.name}`)).toEqual([`17:00 ${renamed}`, `21:00 ${name}`]);

  // DISCONTINUE the renamed one back under the shared name first, so the pair is same-name again.
  sqlExec(
    `update calendar_events set medication_name = ${sqlStr(name)}, title = ${sqlStr(name)} where id = ${sqlStr(late)}::uuid;`
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(rowsOf(page, name)).toHaveCount(2, { timeout: 25_000 });
  await chooseOnRow(page, name, '9:00 PM', 'Discontinue');
  const stop = page.getByRole('dialog', { name: 'Discontinue medication' });
  await expect(stop).toContainText(`Discontinue ${name} ${DOSE} at 9:00 PM?`);
  await expect(stop).not.toContainText('applies to all');
  await expect(stop).not.toContainText('5:00 PM');
  const status = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().includes('/medication-status')
  );
  await stop.getByRole('button', { name: 'Discontinue', exact: true }).click();
  const statusRes = await status;
  expect(statusRes.ok()).toBe(true);
  expect(new URL(statusRes.url()).pathname).toContain(`/events/${keep}/medication-status`);
  expect(statusRes.request().postDataJSON()).toEqual({ discontinued: true, scope: 'series' });
  await expect(stop).toHaveCount(0, { timeout: 20_000 });
  expect(liveRoots([late, keep]).map((r) => `${r.hhmm} ${r.discontinued}`)).toEqual(['17:00 false', '21:00 true']);
  // The 5:00 PM one is still a live row on the page.
  await expect(rowsOf(page, name)).toHaveCount(1, { timeout: 20_000 });
  await expect(rowsOf(page, name)).toContainText('5:00 PM');

  // The stopped 9:00 PM one is ALWAYS listed under Inactive, even beside the active 5:00 PM one of the
  // same name + dose (owner decision 2026-12-02: no name + dose rule hides or groups anything).
  const inactive = page
    .getByRole('region', { name: 'Inactive / Past medications', exact: true })
    .locator('li')
    .filter({ hasText: name });
  await expect(inactive, 'the stopped twin is listed under Inactive').toHaveCount(1, { timeout: 20_000 });

  // REACTIVATE it from there: one request, for ITS id; the 5:00 PM twin is not touched.
  await inactive.getByRole('button', { name: `More actions for ${name}` }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Reactivate', exact: true }).click();
  const back = page.getByRole('dialog', { name: 'Reactivate medication' });
  await expect(back).toContainText(`Turn reminders back on for ${name} ${DOSE} at 9:00 PM?`);
  await expect(back).not.toContainText('5:00 PM');
  const reactivated = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().includes('/medication-status')
  );
  await back.getByRole('button', { name: 'Reactivate', exact: true }).click();
  const reactivatedRes = await reactivated;
  expect(reactivatedRes.ok()).toBe(true);
  expect(new URL(reactivatedRes.url()).pathname).toContain(`/events/${keep}/medication-status`);
  expect(reactivatedRes.request().postDataJSON()).toEqual({ discontinued: false, scope: 'series' });
  await expect(back).toHaveCount(0, { timeout: 20_000 });
  expect(liveRoots([late, keep]).map((r) => `${r.hhmm} ${r.discontinued}`)).toEqual(['17:00 false', '21:00 false']);
  await expect(rowsOf(page, name), 'both are Active rows again').toHaveCount(2, { timeout: 20_000 });
  await expect(inactive).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// (d) Layout: a 4-time medication at narrow widths, light and dark
// ---------------------------------------------------------------------------
test('(d) a 4-time medication fits the list at 320 and 390 wide, light and dark', async ({
  page,
  request,
  circleId,
  account,
}, testInfo) => {
  test.setTimeout(240_000);
  const { api, today } = await arrange(page, request, account, circleId);
  // A realistic two-word name (it wraps at the space; one unbreakable 30-character token is not a medication).
  const name = `Ibuprofen ZZLINK${uniqueSuffix().slice(-8)}`;
  const primary = await createRoot(api, circleId, name, today, '08:00');
  created.push(primary);
  for (const time of ['12:30', '18:00', '21:30']) {
    created.push(await createRoot(api, circleId, name, today, time, primary));
  }
  const shotsDir = process.env.PW_SHOTS_DIR;
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [320, 390]) {
      // Tall enough for the whole list: the picture is of the viewport (a full-page capture repaints the splash).
      await page.setViewportSize({ width, height: 1500 });
      await gotoMeds(page, circleId);
      const rows = rowsOf(page, name);
      await expect(rows).toHaveCount(4, { timeout: 25_000 });
      await expect(rows.first().getByTestId('med-row-also')).toHaveText(
        /^also 12:30\s?PM, 6:00\s?PM, 9:30\s?PM$/
      );
      // No horizontal scroll, and every "also" line stays inside its own row.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `no horizontal overflow at ${width}px (${scheme})`).toBeLessThanOrEqual(0);
      for (let i = 0; i < 4; i += 1) {
        const row = await rows.nth(i).boundingBox();
        const also = await rows.nth(i).getByTestId('med-row-also').boundingBox();
        // "also" is ITS OWN LINE under the "dose · frequency" line, never a segment of it.
        const detail = await rows.nth(i).getByTestId('med-row-detail').boundingBox();
        expect(row && also && detail, 'row, detail line and also line are laid out').toBeTruthy();
        if (!row || !also || !detail) continue;
        expect(also.y, 'also sits BELOW the dose line').toBeGreaterThanOrEqual(detail.y + detail.height - 0.5);
        await expect(rows.nth(i).getByTestId('med-row-detail')).not.toContainText('also');
        expect(also.x, 'also starts inside the row').toBeGreaterThanOrEqual(row.x);
        expect(also.x + also.width, 'also ends inside the row').toBeLessThanOrEqual(row.x + row.width + 0.5);
        expect(also.y + also.height, 'also is not clipped below the row').toBeLessThanOrEqual(
          row.y + row.height + 0.5
        );
      }
      // The menu button of each row is still reachable (not pushed off screen).
      const menu = await rows.first().getByRole('button', { name: `More actions for ${name}` }).boundingBox();
      expect(menu && menu.x + menu.width <= width, 'the row menu is on screen').toBe(true);

      // The name stays inside the row too.
      const overflowing = await rows.evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth + 1).length
      );
      expect(overflowing, `no row content wider than its row at ${width}px`).toBe(0);
      await rows.first().scrollIntoViewIfNeeded();
      // The cold-start intro fades out over the loaded page: the picture waits for it to lift.
      await expect(page.getByTestId('boot-intro')).toHaveCount(0, { timeout: 15_000 });
      const file = testInfo.outputPath(`meds-4-times-${width}-${scheme}.png`);
      await page.screenshot({ path: file });
      await testInfo.attach(`meds-4-times-${width}-${scheme}`, { path: file, contentType: 'image/png' });
      if (shotsDir) copyFileSync(file, join(shotsDir, `meds-4-times-${width}-${scheme}.png`));
    }
  }
});

// ---------------------------------------------------------------------------
// (e) Opened from the CALENDAR, the confirmation names every linked time
// ---------------------------------------------------------------------------
test('(e) Discontinue from the calendar names ALL linked times, also one with no dose in the loaded week', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(240_000);
  const { api, today } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}CAL_${uniqueSuffix()}`;
  const start = dayAfter(today);
  const later = dayAfter(start, 10);
  // 8:00 AM from tomorrow; its linked 8:00 PM time starts 10 days after, so that week's calendar holds no row of it.
  const primary = await createRoot(api, circleId, name, start, '08:00');
  const linkedLater = await createRoot(api, circleId, name, later, '20:00', primary);
  // A separately added one of the same name + dose: never part of the sentence.
  const twin = await createRoot(api, circleId, name, later, '17:00');
  created.push(primary, linkedLater, twin);

  await gotoWeekContaining(page, circleId, today, start);
  await expect
    .poll(() => weekChipCount(page, page.getByRole('grid'), new RegExp(`${name}.*\\b8:00\\s*PM\\b`)), {
      message: 'the linked 8:00 PM time has no dose in the loaded week',
    })
    .toBe(0);
  await clickWeekChip(page, page.getByRole('grid'), new RegExp(`${name}.*\\b8:00\\s*AM\\b`));
  const detail = page.getByRole('dialog').filter({ hasText: name });
  await expect(detail).toBeVisible({ timeout: 20_000 });
  await detail.getByRole('button', { name: 'Discontinue', exact: true }).click();
  const stop = page.getByRole('dialog', { name: 'Discontinue both times?' });
  await expect(stop).toContainText(`This can apply to 2 times of ${name}:`, { timeout: 20_000 });
  await expect(stop.getByRole('listitem')).toHaveText([/this one$/, /^8:00\s?PM$/]);
  await expect(stop.locator('[data-layout="card"]')).toHaveCount(1);
  await expect(stop, 'the separately added twin lends no time').not.toContainText('5:00 PM');
  // Closing the question sends nothing: the question is the claim under test.
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET') writes.push(r.url());
  });
  await stop.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(stop).toHaveCount(0);
  expect(writes.filter((u) => /\/medication-status|\/events\//.test(u))).toEqual([]);
  expect(liveRoots([primary, linkedLater, twin]).map((r) => r.discontinued)).toEqual([false, false, false]);
});

// ---------------------------------------------------------------------------
// (f) ONE-DAY medications (recurrence none) with linked times
// ---------------------------------------------------------------------------
async function createOneDay(
  api: ApiSession,
  circleId: string,
  name: string,
  date: string,
  time: string,
  refillGroupId?: string
): Promise<string> {
  const res = await api.post(`/api/circles/${circleId}/events`, {
    event_type: 'medication',
    title: name,
    medication_name: name,
    medication_dosage: DOSE,
    scheduled_date: date,
    scheduled_time: time,
    notifications_enabled: false,
    ...(refillGroupId ? { refill_group_id: refillGroupId, track_refills: false } : {}),
  });
  expect(res.status(), `create one-day ${time}: ${await res.text()}`).toBe(201);
  return ((await res.json()) as { data: { event: { id: string } } }).data.event.id;
}

/** Rows among `ids` that are not soft-deleted, by time. */
function liveRows(ids: string[]): string[] {
  if (ids.length === 0) return [];
  return dbQuery<{ hhmm: string }>(
    `select to_char(scheduled_time, 'HH24:MI') as hhmm
       from calendar_events
      where id in (${ids.map((id) => `${sqlStr(id)}::uuid`).join(', ')}) and deleted_at is null
      order by scheduled_time`
  ).map((r) => r.hhmm);
}

test('(f1) one-day medication, two linked times: Delete of the LATER (non-main) time from the CALENDAR removes only that time', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(240_000);
  const { api, today } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}ONEDAY_CAL_${uniqueSuffix()}`;
  const day = dayAfter(today);
  const primary = await createOneDay(api, circleId, name, day, '08:00');
  const second = await createOneDay(api, circleId, name, day, '20:00', primary);
  created.push(primary, second);
  expect(liveRows([primary, second])).toEqual(['08:00', '20:00']);

  await gotoWeekContaining(page, circleId, today, day);
  const grid = page.getByRole('grid');
  await expect
    .poll(() => weekChipCount(page, grid, new RegExp(`${name}.*\\b8:00\\s*AM\\b`)), { timeout: 20_000 })
    .toBeGreaterThan(0);
  await expect
    .poll(() => weekChipCount(page, grid, new RegExp(`${name}.*\\b8:00\\s*PM\\b`)), { timeout: 20_000 })
    .toBeGreaterThan(0);

  await clickWeekChip(page, grid, new RegExp(`${name}.*\\b8:00\\s*PM\\b`));
  const detail = page.getByRole('dialog').filter({ hasText: name });
  await expect(detail).toBeVisible({ timeout: 20_000 });
  const deletes: Request[] = [];
  const onRequest = (r: Request) => {
    if (isEventsWrite(r, 'DELETE')) deletes.push(r);
  };
  page.on('request', onRequest);
  const done = page.waitForResponse((r) => isEventsWrite(r.request(), 'DELETE'));
  await deleteViaMoreMenu(page, detail, 'single');
  expect((await done).status()).toBe(200);
  page.off('request', onRequest);

  expect(deletes, 'exactly one DELETE').toHaveLength(1);
  expect(new URL(deletes[0].url()).pathname.split('/').pop(), 'the tapped (8:00 PM) row').toBe(second);
  // Database: the 8:00 PM time is gone, the main 8:00 AM one stays.
  expect(liveRows([primary, second])).toEqual(['08:00']);
  // Screen (after a real reload): the 8:00 PM chip is gone, the 8:00 AM chip stays.
  // A fresh load opens on the current week: step to the seeded day again.
  await gotoWeekContaining(page, circleId, today, day);
  await expect
    .poll(() => weekChipCount(page, grid, new RegExp(`${name}.*\\b8:00\\s*AM\\b`)), { timeout: 20_000 })
    .toBeGreaterThan(0);
  expect(await weekChipCount(page, grid, new RegExp(`${name}.*\\b8:00\\s*PM\\b`))).toBe(0);
});

test('(f1b) one-day medication, two linked times: Delete of the MAIN time from the CALENDAR stops it instead and says so (a delete would take the other time too)', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(240_000);
  const { api, today } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}ONEDAY_MAIN_${uniqueSuffix()}`;
  const day = dayAfter(today);
  const primary = await createOneDay(api, circleId, name, day, '08:00');
  const second = await createOneDay(api, circleId, name, day, '20:00', primary);
  created.push(primary, second);

  await gotoWeekContaining(page, circleId, today, day);
  const grid = page.getByRole('grid');
  await expect
    .poll(() => weekChipCount(page, grid, new RegExp(`${name}.*\\b8:00\\s*AM\\b`)), { timeout: 20_000 })
    .toBeGreaterThan(0);
  await clickWeekChip(page, grid, new RegExp(`${name}.*\\b8:00\\s*AM\\b`));
  const detail = page.getByRole('dialog').filter({ hasText: name });
  await expect(detail).toBeVisible({ timeout: 20_000 });

  const writes: Request[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && /\/api\/circles\/[^/]+\/events\//.test(r.url())) writes.push(r);
  };
  page.on('request', onRequest);
  const status = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().includes('/medication-status')
  );
  await deleteViaMoreMenu(page, detail, 'single');
  expect((await status).ok()).toBe(true);
  page.off('request', onRequest);

  // One request: the main time is STOPPED (never deleted), and the other time is untouched.
  expect(writes.map((r) => r.method())).toEqual(['PATCH']);
  expect(new URL(writes[0].url()).pathname).toContain(`/events/${primary}/medication-status`);
  expect(writes[0].postDataJSON()).toEqual({ discontinued: true, scope: 'series' });
  expect(liveRows([primary, second])).toEqual(['08:00', '20:00']);
  expect(liveRoots([primary, second]).map((r) => `${r.hhmm} ${r.discontinued}`)).toEqual(['08:00 true', '20:00 false']);
});

test('(f2) one-day medication, two linked times: Delete from the MEDS page names both times and removes both; a separately added same-name twin is untouched', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(240_000);
  const { api, today } = await arrange(page, request, account, circleId);
  const name = `${PREFIX}ONEDAY_MEDS_${uniqueSuffix()}`;
  const primary = await createOneDay(api, circleId, name, today, '08:00');
  const second = await createOneDay(api, circleId, name, today, '20:00', primary);
  // Same name, same dose, added separately (no link): must survive.
  const twin = await createOneDay(api, circleId, name, today, '17:00');
  created.push(primary, second, twin);

  await gotoMeds(page, circleId);
  await expect(rowsOf(page, name), 'three rows (two linked + one twin)').toHaveCount(3, { timeout: 25_000 });
  await chooseOnRow(page, name, '8:00 PM', 'Delete');
  const dialog = page.getByRole('dialog', { name: 'Delete both times?' });
  await expect(dialog).toContainText(`This can apply to 2 times of ${name}:`);
  await expect(dialog.getByRole('listitem')).toHaveText([/^8:00\s?AM$/, /^8:00\s?PM· this one$/]);
  await expect(dialog, 'the separately added twin lends no time').not.toContainText('5:00 PM');

  const deletes: Request[] = [];
  const onRequest = (r: Request) => {
    if (isEventsWrite(r, 'DELETE')) deletes.push(r);
  };
  page.on('request', onRequest);
  const done = page.waitForResponse((r) => isEventsWrite(r.request(), 'DELETE'));
  await dialog.getByRole('button', { name: 'Both times', exact: true }).click();
  expect((await done).status()).toBe(200);
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  page.off('request', onRequest);

  // Both times chosen = ONE plain DELETE of the main row.
  expect(deletes, 'exactly one DELETE').toHaveLength(1);
  expect(new URL(deletes[0].url()).searchParams.get('deleteScope')).toBeNull();
  expect(new URL(deletes[0].url()).pathname.split('/').pop()).toBe(primary);
  // Both linked times gone, the twin untouched (DB).
  expect(liveRows([primary, second]), 'both linked times are gone').toEqual([]);
  expect(liveRows([twin]), 'the unlinked twin is untouched').toEqual(['17:00']);
  // Screen after a reload: only the twin's row.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('tablist', { name: 'Medications' })).toBeVisible({ timeout: 25_000 });
  await expect(rowsOf(page, name)).toHaveCount(1, { timeout: 20_000 });
  await expect(rowsOf(page, name)).toContainText('5:00 PM');
});
