import type { Page, Request } from '@playwright/test';
import { test, expect } from '../fixtures';
import { dbQuery, sqlStr } from '../unhappy';
import { sqlExec } from '../db';
import { apiSession, deleteSeries, uniqueSuffix, type ApiSession } from '../notesFirstClassShared';

// ===========================================================================
// 1.4.6 H20: the REPEAT of a medication saved for "All" or "Only" by ONE schedule request
// (POST /api/circles/:c/medications/:id/schedule), after a dry run whose first day per time the sheet shows.
//
//   POSITIVE  Daily -> weekly for Both times: one dry run, one real request with the expected ids, both rows weekly,
//             the sheet names the server's first day ("Starts from"), no PATCH carries recurrence_rule.
//   NEGATIVE  "Only 8:00 AM": the other time keeps its daily repeat.
//
// Daily medications seeded through the API, started days ago; the recipient zone is pinned to the browser's.
// ===========================================================================

const PREFIX = 'ZZ_E2E_REPEATALL_';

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
    medication_dosage: '10mg',
    scheduled_date: start,
    scheduled_time: time,
    recurrence_rule: 'daily',
    notifications_enabled: false,
    ...(refillGroupId ? { refill_group_id: refillGroupId, track_refills: false } : {}),
  });
  expect(res.status(), `create ${time}: ${await res.text()}`).toBe(201);
  return ((await res.json()) as { data: { event: { id: string } } }).data.event.id;
}

function rules(circleId: string, name: string): Record<string, string> {
  const rows = dbQuery<{ hhmm: string; recurrence_rule: string }>(
    `select to_char(scheduled_time, 'HH24:MI') as hhmm, recurrence_rule from calendar_events
      where circle_id = ${sqlStr(circleId)}::uuid and medication_name = ${sqlStr(name)} and parent_event_id is null
        and deleted_at is null order by scheduled_time`
  );
  return Object.fromEntries(rows.map((r) => [r.hhmm, r.recurrence_rule]));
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
  circleId: string,
  name: string
): Promise<void> {
  const viewerTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  sqlExec(
    `update users set timezone = ${sqlStr(viewerTz)} where id = ${sqlStr(account.userId)}::uuid
        or id in (select user_id from circle_memberships where circle_id = ${sqlStr(circleId)}::uuid);`
  );
  const api = await apiSession(request, account);
  const start = dayIn(viewerTz, -3);
  const main = await createRoot(api, circleId, name, start, '08:00');
  const evening = await createRoot(api, circleId, name, start, '20:00', main);
  created.push(main, evening);
}

async function openEditAndChooseWeekly(page: Page, circleId: string, name: string) {
  await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
  const row = page
    .getByTestId('med-time-row')
    .filter({ hasText: name })
    .filter({ has: page.getByText('8:00 AM', { exact: true }) });
  await expect(row).toHaveCount(1, { timeout: 25_000 });
  await row.getByRole('button', { name: `More actions for ${name}` }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit medication' });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.getByTestId('edit-when-row').click();
  await dialog.getByRole('radio', { name: 'Every week' }).click();
  await dialog.getByTestId('add-event-save').click();
  return page.getByRole('dialog', { name: 'Apply the repeat change to both times?' });
}

const isScheduleCall = (r: Request): boolean => /\/medications\/[^/]+\/schedule/.test(r.url()) && r.method() === 'POST';
const isEventPatch = (r: Request): boolean => r.method() === 'PATCH' && /\/api\/circles\/[^/]+\/events\//.test(r.url());

const created: string[] = [];
test.afterEach(async ({ request, account, circleId }) => {
  try {
    const api = await apiSession(request, account);
    for (const id of created.splice(0)) await deleteSeries(api, circleId, id);
  } catch {
    // teardown purges the account anyway
  }
});

test('P: Both times: one schedule request after a dry run; the sheet shows the server\'s first day; both rows weekly', async ({
  page,
  request,
  circleId,
  account,
}) => {
  test.setTimeout(180_000);
  const name = `${PREFIX}${uniqueSuffix()}`;
  await arrange(page, request, account, circleId, name);
  const schedule: { dry: boolean; body: Record<string, unknown> }[] = [];
  const patches: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (isScheduleCall(r)) {
      const body = r.postDataJSON() as Record<string, unknown>;
      schedule.push({ dry: body.dry_run === true, body });
    }
    if (isEventPatch(r)) patches.push(r.postDataJSON() as Record<string, unknown>);
  });

  const ask = await openEditAndChooseWeekly(page, circleId, name);
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await expect(ask.getByTestId('linked-change-repeat')).toContainText('Daily');
  await expect(ask.getByTestId('linked-change-firstDays')).toContainText('Starts from');
  await ask.getByRole('button', { name: 'Both times' }).click();

  await expect.poll(() => rules(circleId, name), { timeout: 30_000 }).toEqual({ '08:00': 'weekly', '20:00': 'weekly' });
  expect(schedule.map((s) => s.dry)).toEqual([true, false]);
  expect(schedule[1].body).toMatchObject({ scope: 'link', recurrence_rule: 'weekly' });
  expect((schedule[1].body.expected_root_ids as string[]).length).toBe(2);
  // No PATCH carries the repeat: the schedule request is the only writer.
  for (const p of patches) expect(p).not.toHaveProperty('recurrence_rule');
});

test('N: Only 8:00 AM: the other time keeps its daily repeat', async ({ page, request, circleId, account }) => {
  test.setTimeout(180_000);
  const name = `${PREFIX}${uniqueSuffix()}`;
  await arrange(page, request, account, circleId, name);
  const ask = await openEditAndChooseWeekly(page, circleId, name);
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await ask.getByRole('button', { name: /^Only/ }).click();
  await expect.poll(() => rules(circleId, name), { timeout: 30_000 }).toEqual({ '08:00': 'weekly', '20:00': 'daily' });
});
