import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { cookieLogin, createCircle, createScopedAccount, uniq } from '../unhappy/auth-invites/_helpers';
import { apiSession, type ApiSession } from '../unhappy';
import { circleTimezone, dateInTz } from '../notesFirstClassShared';
import { addMembership, createRunAccount } from '../managerRole';

// "Edit > All upcoming shifts" from a date (2026-12-02).
//
// The form says "Shifts before <date> stay as they are". The PATCH used to edit the WHOLE root, so the days
// before the opened one were renamed too, and the later pieces of a split series were skipped. The form now
// sends `from_date` (the opened occurrence): the server splits the series there, edits that part and follows
// the later pieces, and nobody's days change hands.
//
// Scene (through the real API): a DAILY open shift from tomorrow; a member takes "every shift from now on"
// at day +11 (the series is split there: piece A open, piece B the member's). The owner then opens day +3
// (in piece A) in the UI and renames "All upcoming shifts".
//
//   POSITIVE  the opened day, a later day of piece A and a day of piece B show the NEW name
//   NEGATIVE  the days BEFORE the opened one keep the OLD name (the bug: they were renamed)
//   NEGATIVE  the member is still on every day from +11, and on none before it
//   NEGATIVE  the request carries from_date = the opened day and no date / repeat field
//
// Run-scoped accounts and circle.

test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(240_000);

const OLD = 'Morning care';
const NEW = 'Daytime care';

interface Scene {
  session: ApiSession;
  circleId: string;
  tz: string;
  owner: Awaited<ReturnType<typeof createScopedAccount>>;
}

async function premiumScene(request: APIRequestContext): Promise<Scene> {
  const owner = await createScopedAccount('shiftfrom');
  const session = await apiSession(request, owner);
  const circleId = await createCircle(session, uniq('shiftfrom'));
  const tz = await circleTimezone(session, circleId);
  return { session, circleId, tz, owner };
}

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

interface ShiftRow {
  id: string;
  parent_event_id?: string | null;
  title: string;
  scheduled_date: string;
  assigned_to: string | null;
  event_type: string;
}

/** Every shift occurrence the API serves between two dates (the ground truth both clients render). */
async function occurrences(s: Scene, from: string, to: string): Promise<ShiftRow[]> {
  const res = await s.session.get(
    `/api/circles/${s.circleId}/events?start_date=${from}&end_date=${to}&includeShifts=true`
  );
  expect(res.ok(), `list events: ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { data: { events: ShiftRow[] } };
  return body.data.events.filter((e) => e.event_type === 'shift');
}

async function openMonth(page: Page, circleId: string): Promise<void> {
  await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
  const modes = page.getByRole('tablist', { name: 'Calendar mode' });
  await expect(modes).toBeVisible({ timeout: 20_000 });
  await modes.getByRole('tab', { name: /^Shifts/ }).click();
  await page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: 'Month' }).click();
  await expect(page.getByTestId('shifts-month-view')).toBeVisible({ timeout: 20_000 });
}

/** Open a date from the month grid (it switches to Day view); returns that day's list. */
async function openDay(page: Page, iso: string) {
  const monthTab = page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: 'Month' });
  if ((await monthTab.getAttribute('aria-selected')) !== 'true') await monthTab.click();
  const grid = page.getByRole('grid', { name: 'Shifts month calendar' });
  await expect(grid).toBeVisible({ timeout: 20_000 });
  const cell = grid.locator(`[data-date="${iso}"]`);
  for (let i = 0; i < 4 && (await cell.count()) === 0; i++) {
    const first = await grid.locator('[data-date]').first().getAttribute('data-date');
    const before = (first ?? '') > iso;
    await page.getByRole('button', { name: before ? 'Previous month' : 'Next month', exact: true }).click();
  }
  await expect(cell).toHaveCount(1);
  await cell.click();
  const list = page.getByTestId('shifts-day-list');
  await expect(list.getByTestId('shift-card')).toHaveCount(1, { timeout: 20_000 });
  return list;
}

/** The one card of a day reads `name` (and never `other`), with the expected status in its spoken label. */
async function expectDay(page: Page, iso: string, name: string, other: string, status: RegExp): Promise<void> {
  const list = await openDay(page, iso);
  await expect(list.getByTestId('shift-card-title'), `name on ${iso}`).toHaveText(name);
  await expect(list.getByRole('button', { name: new RegExp(`^${other},`) }), `${other} on ${iso}`).toHaveCount(0);
  await expect(list.getByRole('button', { name: new RegExp(`^${name},`) }).first()).toHaveAccessibleName(status);
}

test.describe('Edit > All upcoming shifts from a date, on a series someone took "from now on"', () => {
  test('earlier days keep the old name, the opened day and the later piece get the new one, the taker keeps their days', async ({
    request,
    context,
    baseURL,
    page,
  }) => {
    const s = await premiumScene(request);
    const member = await createRunAccount(uniq('shiftfromtaker'), 'Mia', 'Member');
    addMembership(s.circleId, member.userId, 'member');
    const memberSession = await apiSession(request, member);

    const start = dateInTz(s.tz, 1);
    const before = addDays(start, 1); // a day BEFORE the opened one
    const opened = addDays(start, 2); // the owner opens THIS day and edits "All upcoming shifts"
    const later = addDays(start, 5); // same piece, after the opened day
    const split = addDays(start, 10); // the member's "from now on" take
    const after = addDays(start, 12); // the later piece
    const end = addDays(start, 16);

    const seeded = await s.session.post(`/api/circles/${s.circleId}/events`, {
      event_type: 'shift',
      title: OLD,
      scheduled_date: start,
      scheduled_time: '08:00',
      duration_minutes: 360,
      recurrence_rule: 'daily',
      reminder_lead_minutes: 60,
    });
    expect(seeded.ok(), `seed shift: ${await seeded.text()}`).toBeTruthy();
    const rootA = ((await seeded.json()) as { data: { event: { id: string } } }).data.event.id;

    const take = await memberSession.post(`/api/circles/${s.circleId}/events/${rootA}/shift/take`, {
      scope: 'future',
      scheduledDate: split,
    });
    expect(take.status(), `take from now on: ${await take.text()}`).toBe(200);
    const rootB = ((await take.json()) as { data: { rootId: string } }).data.rootId;
    expect(rootB, 'the take split the series').not.toBe(rootA);

    // The scene: every day has the old name; the member holds the days from the split on, nobody the earlier ones.
    const seededRows = await occurrences(s, start, end);
    expect(seededRows).toHaveLength(17);
    for (const r of seededRows) {
      expect(r.title, `seeded name on ${r.scheduled_date}`).toBe(OLD);
      expect(r.assigned_to, `seeded holder on ${r.scheduled_date}`).toBe(
        r.scheduled_date >= split ? member.userId : null
      );
    }

    await cookieLogin(context, s.owner, baseURL);
    await openMonth(page, s.circleId);

    // The edit, in the UI: open the day, Edit, All upcoming shifts, a new name.
    const list = await openDay(page, opened);
    await list.getByRole('button', { name: new RegExp(`^${OLD},`) }).click();
    const detail = page.getByRole('dialog', { name: OLD });
    await expect(detail).toBeVisible();
    await detail.getByRole('button', { name: 'Edit' }).click();
    const form = page.getByRole('dialog', { name: 'Edit shift' });
    await form.getByRole('radio', { name: 'All upcoming shifts' }).click();
    await expect(form.locator('#shift_date')).toHaveValue(opened);
    await expect(form.getByTestId('shift-form-from-note')).toContainText('stay as they are');
    await form.locator('#shift_name').fill(NEW);
    const patch = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && /\/api\/circles\/[^/]+\/events\//.test(r.url())
    );
    await form.getByRole('button', { name: 'Save changes' }).click();
    const res = await patch;
    expect(res.ok(), `PATCH: ${res.status()} ${await res.text()}`).toBeTruthy();

    // The request: the ROOT, the opened date, and nothing about the schedule.
    expect(res.url()).toContain(`/events/${rootA}`);
    const sent = res.request().postDataJSON() as Record<string, unknown>;
    expect(sent.from_date).toBe(opened);
    expect(sent.title).toBe(NEW);
    for (const k of ['scheduled_date', 'recurrence_rule', 'recurrence_days', 'recurrence_end_date', 'assigned_to']) {
      expect(sent, `the body must not carry ${k}`).not.toHaveProperty(k);
    }
    // The answer: the part that now starts on the opened date, a NEW root.
    const answered = ((await res.json()) as { data: { event: { id: string; title: string; scheduled_date: string } } })
      .data.event;
    expect(answered.title).toBe(NEW);
    expect(answered.scheduled_date).toBe(opened);
    expect(answered.id).not.toBe(rootA);
    expect(answered.id).not.toBe(rootB);
    await expect(form).toBeHidden({ timeout: 20_000 });

    // The screen, day by day.
    await expectDay(page, start, OLD, NEW, /, open$/); // NEGATIVE: before the opened day
    await expectDay(page, before, OLD, NEW, /, open$/); // NEGATIVE: the day right before it
    await expectDay(page, opened, NEW, OLD, /, open$/); // POSITIVE: the opened day
    await expectDay(page, later, NEW, OLD, /, open$/); // POSITIVE: later, same piece
    await expectDay(page, split, NEW, OLD, /, Mia is on it$/); // POSITIVE: the taker's piece, still theirs
    await expectDay(page, after, NEW, OLD, /, Mia is on it$/);

    // The whole range from the API: the name changes exactly at the opened day, the holder exactly at the take.
    const rows = await occurrences(s, start, end);
    expect(rows).toHaveLength(17);
    for (const r of rows) {
      expect(r.title, `name on ${r.scheduled_date}`).toBe(r.scheduled_date >= opened ? NEW : OLD);
      expect(r.assigned_to, `holder on ${r.scheduled_date}`).toBe(r.scheduled_date >= split ? member.userId : null);
    }
  });
});
