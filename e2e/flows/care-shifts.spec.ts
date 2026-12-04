import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { checkA11y } from '../helpers';
import {
  authUser,
  cookieLogin,
  createCircle,
  createScopedAccount,
  uniq,
} from '../unhappy/auth-invites/_helpers';
import { apiSession, dbQuery, sqlStr, type ApiSession } from '../unhappy';
import { sqlExec } from '../db';
import { circleTimezone, dateInTz, weekOffset } from '../notesFirstClassShared';
import { ACCOUNT_PASSWORD, createAccount, runScopedEmail } from '../isolation';
import { addMembership, createRunAccount, ensureManagerSwitchOn, waitForViewer } from '../managerRole';

// Care shifts T9 (docs/plans/care-shifts.md): the Schedule | Shifts control, the
// shift create flow with "Add the next shift", take / drop by a member, the
// free-circle teaser, and the roles that see nothing. Axe on the Shifts view and
// every dialog, in light and dark. Run-scoped accounts and circles throughout.

test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(150_000);

interface Scene {
  session: ApiSession;
  circleId: string;
  tz: string;
  today: string;
  owner: Awaited<ReturnType<typeof createScopedAccount>>;
}

/** A premium owner with a fresh circle (premium tier = the owner's). */
async function premiumScene(request: APIRequestContext): Promise<Scene> {
  const owner = await createScopedAccount('shifts');
  const session = await apiSession(request, owner);
  const circleId = await createCircle(session, uniq('shifts'));
  const tz = await circleTimezone(session, circleId);
  return { session, circleId, tz, today: dateInTz(tz, 0), owner };
}

async function seedShift(
  s: Scene,
  over: Record<string, unknown> = {}
): Promise<{ id: string }> {
  const res = await s.session.post(`/api/circles/${s.circleId}/events`, {
    event_type: 'shift',
    title: 'Night',
    scheduled_date: s.today,
    scheduled_time: '20:00',
    duration_minutes: 720,
    reminder_lead_minutes: 60,
    ...over,
  });
  expect(res.ok(), `seed shift: ${await res.text()}`).toBeTruthy();
  return ((await res.json()) as { data: { event: { id: string } } }).data.event;
}

async function openShifts(page: Page, circleId: string, view: 'Day' | 'Week' | 'Month' = 'Week'): Promise<void> {
  await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
  const modes = page.getByRole('tablist', { name: 'Calendar mode' });
  await expect(modes).toBeVisible({ timeout: 20_000 });
  await modes.getByRole('tab', { name: /^Shifts/ }).click();
  await expect(modes.getByRole('tab', { name: /^Shifts/ })).toHaveAttribute('aria-selected', 'true');
  if (view !== 'Week') {
    await page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: view }).click();
  }
}

/**
 * Step the Shifts week view (Sunday-start, opens on today's week) to the week holding `date`, then
 * require that day's region on screen, so an assertion on `date` can never run against another week.
 * A shift seeded for TOMORROW is in NEXT week every Saturday.
 */
async function showWeekOf(page: Page, today: string, date: string): Promise<void> {
  const weeks = weekOffset(today, date);
  const range = page.getByRole('heading', { level: 2, name: /\d{4}$/ });
  for (let i = 0; i < Math.abs(weeks); i++) {
    await expect(range).toBeVisible({ timeout: 20_000 });
    const from = (await range.textContent())?.trim() ?? '';
    await page.getByRole('button', { name: weeks < 0 ? 'Previous week' : 'Next week', exact: true }).click();
    await expect(range, `week range moved off "${from}"`).not.toHaveText(from, { timeout: 20_000 });
  }
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
  // "Sunday, Nov 8" or "Sunday, Nov 8, 2 shifts · 1 open".
  await expect(page.getByRole('region', { name: new RegExp(`^${day}(,|$)`) })).toBeVisible({ timeout: 20_000 });
}

function sqlShiftRows(
  circleId: string
): Array<{
  title: string;
  assigned_to: string | null;
  parent: string | null;
  reminder: number | null;
  leads: number[] | null;
}> {
  return dbQuery(`
    select title, assigned_to::text as assigned_to, parent_event_id::text as parent,
           reminder_lead_minutes as reminder, reminder_leads_minutes as leads
      from calendar_events
     where circle_id = ${sqlStr(circleId)}::uuid and event_type = 'shift'
     order by created_at`);
}

test.describe('premium owner', () => {
  let s: Scene;
  test.beforeEach(async ({ request, context, baseURL }) => {
    s = await premiumScene(request);
    await cookieLogin(context, s.owner, baseURL);
  });

  test('creates a daily night shift, adds the next one from the saved sheet, and sees both on Day', async ({
    page,
  }, testInfo) => {
    await openShifts(page, s.circleId);

    // Empty state (no shifts yet) + axe.
    const empty = page.getByTestId('shifts-empty-state');
    await expect(empty.getByRole('heading', { name: 'Share the care, shift by shift' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('shifts-open-badge')).toHaveCount(0);
    await checkA11y(page, 'shifts-empty-light', testInfo);

    await empty.getByRole('button', { name: 'Add a shift' }).click();
    const form = page.getByRole('dialog', { name: 'New shift' });
    // The simple layout: four headed sections, tiles for the choices, the Reminders card and (repeating) "More details".
    await expect(form.getByRole('heading', { name: /^Who's with E2E/ })).toBeVisible();
    await expect(form.getByRole('heading', { level: 3 })).toHaveText([
      "What's the shift called? *", // the aria-hidden required asterisk is part of the visible text
      'When?',
      'How often?',
      /^Who's with E2E/,
    ]);
    await form.locator('#shift_name').fill('Night');
    // The Starts / Ends tiles name the times; pressing one reveals its time input.
    await form.getByTestId('shift-start-tile').click();
    await form.locator('#shift_start').fill('20:00');
    await form.getByTestId('shift-end-tile').click();
    await form.locator('#shift_end').fill('08:00');
    await expect(form.getByTestId('shift-end-tile')).toContainText('8:00 AM next day');
    await expect(form.getByTestId('shift-form-duration')).toHaveText(/^12 hours/);
    // DETERMINISTIC COUNTS: the series start TOMORROW (recipient zone), so no
    // occurrence can have ended "now" whatever time the suite runs: the badge
    // window is today .. today+6, i.e. exactly 6 days x 2 series = 12 open.
    const tomorrow = dateInTz(s.tz, 1);
    await form.locator('#shift_date').fill(tomorrow);
    await form.getByRole('radiogroup', { name: 'How often?' }).getByRole('radio', { name: 'Every day' }).click();
    // 2026-11-16: the reminder is its own Reminders card under "Who's with" (1 hour default; an open shift's hint
    // names whoever takes it), and More details holds only the repeat end.
    const reminders = form.getByRole('button', { name: 'Reminders: 1 hour before' });
    await expect(reminders).toBeVisible();
    await reminders.click();
    // Open, it is the task card's contents: "Enable notifications" on, then "Remind before the shift" and four
    // checkbox rows (1 hour checked). 1.4.2: several leads; check 1 day too, so the DB stores [1440, 60] (+ the
    // legacy mirror 60) and add-next carries both.
    await expect(form.getByRole('switch', { name: 'Enable notifications' })).toBeChecked();
    const remindBefore = form.getByRole('group', { name: 'Remind before the shift' });
    await expect(remindBefore.getByRole('checkbox')).toHaveCount(4);
    await expect(remindBefore.getByRole('radio')).toHaveCount(0);
    await expect(remindBefore.getByRole('checkbox', { name: '1 hour before' })).toHaveAttribute('aria-checked', 'true');
    await remindBefore.getByRole('checkbox', { name: '1 day before' }).click();
    await expect(remindBefore.getByRole('checkbox', { name: '1 day before' })).toHaveAttribute('aria-checked', 'true');
    await expect(remindBefore.getByRole('checkbox', { name: '1 hour before' })).toHaveAttribute('aria-checked', 'true');
    await expect(form.getByRole('button', { name: 'Reminders: 1 day before, 1 hour before' })).toBeVisible();
    await expect(form.getByTestId('shift-form-reminder-hint')).toHaveText(
      'Sent to whoever takes the shift, if they take it before the reminder time.'
    );
    await expect(form.getByTestId('shift-form-more-summary')).toHaveText('Repeat ends: never');
    await checkA11y(page, 'shifts-form-light', testInfo);
    await form.getByRole('button', { name: 'Save shift' }).click();

    // Saved sheet.
    const saved = page.getByRole('dialog', { name: '"Night" saved' });
    await expect(saved).toBeVisible({ timeout: 20_000 });
    // No "Open for anyone to take." repeat (owner 2026-11-08); a repeating shift leads with Add a task (the one
    // filled button) and offers "Add another shift" as the secondary.
    await expect(saved.getByText('8:00 PM – 8:00 AM, every day.', { exact: true })).toBeVisible();
    await expect(saved.getByText(/Open for anyone to take/)).toHaveCount(0);
    await checkA11y(page, 'shifts-saved-light', testInfo);
    await expect(saved.locator('button[class*="bg-primary-fill"]')).toHaveCount(1);
    await expect(saved.getByRole('button', { name: 'Add a task to this shift' })).toHaveClass(/bg-primary-fill/);
    const addNext = saved.getByRole('button', { name: 'Add another shift' });
    await expect(addNext).not.toHaveClass(/bg-primary-fill/);
    await expect(addNext).toHaveAccessibleDescription('Starts at 8:00 AM · every day');

    // Add the next: pre-filled start = previous end, repeat + reminder kept; name and end empty.
    await addNext.click();
    const second = page.getByRole('dialog', { name: 'New shift' });
    await expect(second.getByTestId('shift-start-tile')).toContainText('8:00 AM');
    await expect(second.locator('#shift_name')).toHaveValue('');
    await expect(second.getByTestId('shift-end-tile')).toContainText('Choose a time');
    await expect(
      second.getByRole('radiogroup', { name: 'How often?' }).getByRole('radio', { name: 'Every day' })
    ).toBeChecked();
    await expect(second.locator('#shift_date')).toHaveValue(tomorrow);
    await second.locator('#shift_name').fill('Day');
    await second.getByTestId('shift-end-tile').click();
    await second.locator('#shift_end').fill('20:00');
    await second.getByRole('button', { name: 'Save shift' }).click();
    const savedTwo = page.getByRole('dialog', { name: '"Day" saved' });
    await expect(savedTwo).toBeVisible({ timeout: 20_000 });
    await savedTwo.getByRole('button', { name: 'Done' }).click();

    // Persisted as two OPEN daily series.
    const rows = sqlShiftRows(s.circleId).filter((r) => !r.parent);
    expect(rows.map((r) => r.title).sort()).toEqual(['Day', 'Night']);
    expect(rows.every((r) => r.assigned_to === null)).toBe(true);
    // Two leads on both series (add-next carried them), the legacy mirror = the smallest.
    for (const r of rows) {
      expect(r.leads, `${r.title} reminder_leads_minutes`).toEqual([1440, 60]);
      expect(r.reminder, `${r.title} reminder_lead_minutes`).toBe(60);
    }

    // Shifts view: the toggle carries no open count (owner decision 2026-10-24).
    await expect(page.getByTestId('shifts-open-badge')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Shifts', exact: true })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: 'Day' }).click();
    // Today holds nothing (the series start tomorrow); the shifts exist tomorrow, so
    // this is the plain "No shifts on this day." line, then step to tomorrow.
    await expect(page.getByText('No shifts on this day.')).toBeVisible();
    await page.getByRole('button', { name: 'Next day', exact: true }).click();
    const list = page.getByTestId('shifts-day-list');
    await expect(list.getByTestId('shift-card')).toHaveCount(2);
    await expect(page.getByTestId('page-subtitle')).toHaveText('2 shifts · 2 open');
    const cards = await list.getByTestId('shift-card').allTextContents();
    expect(cards[0]).toContain('Day'); // sorted by start time: 08:00 before 20:00
    expect(cards[1]).toContain('Night');
    await checkA11y(page, 'shifts-day-light', testInfo);

    // Detail dialog + axe.
    await list.getByRole('button', { name: /^Day, 8:00 AM to 8:00 PM, open$/ }).click();
    const detail = page.getByRole('dialog', { name: 'Day' });
    await expect(detail.getByTestId('shift-detail-repeat')).toHaveText('Daily');
    // The status chip IS who's on it (approved middle layout): seen as "Open · nobody yet", read as a sentence.
    await expect(detail.getByTestId('shift-detail-status')).toHaveText('Open · nobody yet');
    await expect(detail.getByTestId('shift-detail-who')).toContainText('Open, nobody on this shift yet');
    await expect(detail.getByTestId('shift-detail-card')).toBeVisible();
    // 1.4.3 redesign: an empty list drops the counter and is ONE card with an outlined "Add a task";
    // the footer carries Close + the ONE action ("Take shift"); Edit / Assign / Delete stay in the body.
    await expect(detail.getByTestId('shift-task-list-title')).toHaveText("This shift's list");
    await expect(detail.getByTestId('shift-task-section')).not.toContainText('0 of 0');
    const emptyCard = detail.getByTestId('shift-task-list-empty-card');
    await expect(emptyCard).toContainText("Nothing on this shift's list yet.");
    // 1.4.3 "Add to this shift": the ghost button sits OUTSIDE the card, below it (one code path, empty or not).
    await expect(emptyCard.getByTestId('shift-detail-add-task')).toHaveCount(0);
    await expect(detail.getByRole('button', { name: 'Add to this shift', exact: true })).toHaveAttribute('data-variant', 'ghost');
    const footer = detail.locator('[data-modal-footer]');
    await expect(footer.getByRole('button', { name: 'Take shift', exact: true })).toHaveClass(/bg-primary-fill/);
    await expect(footer.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    for (const name of ['Edit', 'Assign', 'Delete']) {
      await expect(footer.getByRole('button', { name, exact: true })).toHaveCount(0);
      await expect(detail.getByTestId('shift-detail-actions').getByRole('button', { name, exact: true })).toBeVisible();
    }
    await checkA11y(page, 'shifts-detail-light', testInfo);
    await detail.getByRole('button', { name: 'Close' }).last().click();

    // Week and Month renderers.
    await page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: 'Week' }).click();
    await expect(page.getByTestId('shifts-week-view')).toBeVisible();
    // Per-day count line; ONE Add shift button for the week.
    await expect(page.getByTestId('shifts-week-day-summary').first()).toHaveText('2 shifts · 2 open');
    await expect(page.getByTestId('shifts-week-view').getByRole('button', { name: 'Add shift' })).toHaveCount(1);
    await checkA11y(page, 'shifts-week-light', testInfo);
    await page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: 'Month' }).click();
    const grid = page.getByRole('grid', { name: 'Shifts month calendar' });
    await expect(grid.locator('[data-shift-dots="open"]').first()).toBeVisible();
    await expect(page.getByRole('list', { name: 'Shifts key' })).toBeVisible();
    await checkA11y(page, 'shifts-month-light', testInfo);

    // Schedule never shows a shift.
    await page.getByRole('tablist', { name: 'Calendar mode' }).getByRole('tab', { name: 'Schedule' }).click();
    await expect(page.getByTestId('shift-card')).toHaveCount(0);
    await expect(page.getByText('Night', { exact: true })).toHaveCount(0);
  });

  test('the + New menu offers Shift and opens the same form', async ({ page }) => {
    await page.goto(`/circles/${s.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tablist', { name: 'Calendar mode' })).toBeVisible({ timeout: 20_000 });
    // The nav pill's NEW cell (below xl) or the sidebar's button (xl).
    const nav = page.getByTestId('floating-nav');
    const newButton = (await nav.isVisible()) ? nav.getByRole('button', { name: 'New' }) : page.getByRole('complementary').getByRole('button', { name: 'New' });
    await newButton.click();
    await page.getByRole('menuitem', { name: 'Shift' }).click();
    await expect(page.getByRole('dialog', { name: 'New shift' })).toBeVisible();
  });

  test.describe('dark', () => {
    test.use({ colorScheme: 'dark' });

    test('axe: Shifts Day / Month and the dialogs (dark)', async ({ page }, testInfo) => {
      await seedShift(s, { recurrence_rule: 'daily' });
      await openShifts(page, s.circleId, 'Day');
      const list = page.getByTestId('shifts-day-list');
      await expect(list.getByTestId('shift-card').first()).toBeVisible({ timeout: 20_000 });
      await checkA11y(page, 'shifts-day-dark', testInfo);

      await list.getByRole('button', { name: 'Take Night' }).click();
      const take = page.getByRole('dialog', { name: 'Take "Night"' });
      await expect(take).toBeVisible();
      await checkA11y(page, 'shifts-take-dark', testInfo);
      await take.getByRole('button', { name: 'Cancel' }).click();

      await page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: 'Month' }).click();
      await expect(page.getByRole('grid', { name: 'Shifts month calendar' })).toBeVisible();
      await checkA11y(page, 'shifts-month-dark', testInfo);

      await page.getByRole('tablist', { name: 'Calendar view' }).getByRole('tab', { name: 'Day' }).click();
      await page.getByRole('button', { name: 'Add shift' }).last().click();
      await expect(page.getByRole('dialog', { name: 'New shift' })).toBeVisible();
      await checkA11y(page, 'shifts-form-dark', testInfo);
    });
  });
});

test.describe('a member takes and drops a shift', () => {
  test('Just this one, then drop it; and losing a take race names the winner', async ({
    request,
    browser,
    baseURL,
  }, testInfo) => {
    const s = await premiumScene(request);
    const member = await createRunAccount(uniq('shiftmember'), 'Mia', 'Member');
    addMembership(s.circleId, member.userId, 'member');
    await seedShift(s, { recurrence_rule: 'daily' });
    // 23:00 - 07:00 (next day): still ahead or in progress whenever today runs. A daytime shift on today
    // would have ENDED by the evening, and an ended shift is read-only (no Take): a time-of-day bomb.
    await seedShift(s, { title: 'Weekend cover', scheduled_time: '23:00', duration_minutes: 480 });

    const context = await browser.newContext();
    await cookieLogin(context, member, baseURL);
    const page = await context.newPage();
    try {
      await openShifts(page, s.circleId, 'Day');
      const list = page.getByTestId('shifts-day-list');
      await expect(list.getByTestId('shift-card')).toHaveCount(2, { timeout: 20_000 });

      // Take "Just this one" of the repeating night shift.
      await list.getByRole('button', { name: 'Take Night' }).click();
      const take = page.getByRole('dialog', { name: 'Take "Night"' });
      await expect(take.getByRole('radio', { name: /Just this one/ })).toBeChecked();
      await expect(take.getByRole('radio', { name: /This and every future one/ })).toBeVisible();
      // The reminder is ONE line at the shift's own value + Change (approved mock 2026-11-08); Change opens the
      // Reminders card in place (toggle + one checkbox per lead, 1.4.2). Take shift is the only filled button.
      await expect(take.getByTestId('take-shift-reminder-value')).toHaveText('Reminder · 1 hour before');
      await expect(take.locator('button[class*="bg-primary-fill"]')).toHaveCount(1);
      await checkA11y(page, 'shifts-take-light', testInfo);
      const change = take.getByRole('button', { name: 'Change reminder, 1 hour before' });
      await expect(change).toHaveAttribute('aria-expanded', 'false');
      await change.click();
      const reminder = take.getByRole('group', { name: 'Remind before the shift' });
      await expect(take.getByRole('switch', { name: 'Enable notifications' })).toBeChecked();
      await expect(reminder.getByRole('checkbox')).toHaveCount(4);
      await expect(reminder.getByRole('checkbox', { name: '1 hour before' })).toHaveAttribute('aria-checked', 'true');
      await checkA11y(page, 'shifts-take-reminder-open-light', testInfo);
      await reminder.getByRole('checkbox', { name: '4 hours before' }).click();
      await expect(reminder.getByRole('checkbox', { name: '4 hours before' })).toHaveAttribute('aria-checked', 'true');
      await take.getByRole('button', { name: 'Take shift' }).click();
      await expect(page.getByText("You're on it.", { exact: true })).toBeVisible({ timeout: 20_000 });

      const night = list.getByRole('button', { name: /^Night, 8:00 PM to 8:00 AM, next day, you are on this shift$/ });
      await expect(night).toBeVisible();
      await expect(list.locator('[data-shift-state="filled"]')).toHaveCount(1);
      // Only today's occurrence was taken: tomorrow's is still open.
      const rows = sqlShiftRows(s.circleId);
      expect(rows.filter((r) => r.assigned_to === member.userId)).toHaveLength(1);
      // The reminders picked at take time landed on the claimed row only: the list + the legacy mirror (smallest).
      expect(rows.find((r) => r.assigned_to === member.userId)?.leads).toEqual([240, 60]);
      expect(rows.find((r) => r.assigned_to === member.userId)?.reminder).toBe(60);
      expect(rows.find((r) => r.assigned_to === null && r.title === 'Night' && r.parent === null)?.reminder ?? 60).toBe(60);
      await page.getByRole('button', { name: 'Next day', exact: true }).click();
      await expect(
        page.getByTestId('shifts-day-list').getByRole('button', { name: 'Take Night' })
      ).toBeVisible();
      await page.getByRole('button', { name: 'Previous day', exact: true }).click();

      // Drop it again from the detail.
      await night.click();
      const detail = page.getByRole('dialog', { name: 'Night' });
      // Took "Just this one": the detail says so, and Drop asks no "this / future" question.
      await expect(detail.getByTestId('shift-detail-chip-name')).toHaveText('You · this day only');
      await detail.getByRole('button', { name: 'Drop shift' }).click();
      const confirm = page.getByRole('dialog', { name: 'Drop this shift?' });
      await expect(confirm.getByRole('radio')).toHaveCount(0);
      await checkA11y(page, 'shifts-drop-light', testInfo);
      await confirm.getByRole('button', { name: 'Drop shift' }).click();
      await expect(page.getByText("Shift dropped. It's open again.", { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.getByTestId('shifts-day-list').getByRole('button', { name: 'Take Night' })
      ).toBeVisible();
      expect(sqlShiftRows(s.circleId).filter((r) => r.assigned_to === member.userId)).toHaveLength(0);

      // The owner takes "Weekend cover" first (API), then the member presses Take on a stale card.
      const weekend = (
        dbQuery<{ id: string }>(
          `select id::text from calendar_events where circle_id = ${sqlStr(s.circleId)}::uuid and title = 'Weekend cover'`
        )[0]
      ).id;
      const taken = await s.session.post(`/api/circles/${s.circleId}/events/${weekend}/shift/take`, {
        scope: 'occurrence',
        scheduledDate: s.today,
      });
      expect(taken.ok(), await taken.text()).toBeTruthy();
      await page.getByTestId('shifts-day-list').getByRole('button', { name: 'Take Weekend cover' }).click();
      await page.getByRole('dialog', { name: 'Take "Weekend cover"' }).getByRole('button', { name: 'Take shift' }).click();
      await expect(page.getByText(/^.+ just took this shift\.$/)).toBeVisible({ timeout: 20_000 });
      // The list refetched: the winner is on it, no Take left.
      await expect(
        page.getByTestId('shifts-day-list').getByRole('button', { name: 'Take Weekend cover' })
      ).toHaveCount(0, { timeout: 20_000 });
    } finally {
      await context.close();
    }
  });
});

// PROD 2026-11-25 (web error_occurred: shifts_update_failed / SHIFT_ASSIGN_FORBIDDEN, 1 user): a plain member
// edited a shift someone else holds. The form offered "Me" and "Leave open"; the server refuses both for a
// member (only the holder, the owner or a manager changes who is on a taken shift). The form now shows
// both, not pickable, with the reason; everything else on the shift stays editable.
test.describe('a member edits a shift someone else holds', () => {
  test('the server refuses Me / Leave open; the form does not offer them, says why, and still saves the rest', async ({
    request,
    browser,
    baseURL,
  }, testInfo) => {
    const s = await premiumScene(request);
    const member = await createRunAccount(uniq('shiftheld'), 'Mia', 'Member');
    addMembership(s.circleId, member.userId, 'member');
    // 23:00 - 07:00: never ended while today runs (an ended shift is read-only).
    const held = await seedShift(s, {
      title: 'Late cover',
      scheduled_time: '23:00',
      duration_minutes: 480,
      assigned_to: s.owner.userId,
    });
    const holder = () => sqlShiftRows(s.circleId).find((r) => r.title.startsWith('Late cover'))?.assigned_to;

    // The rule itself (what production answered): both writes are refused and nothing changes.
    const memberSession = await apiSession(request, member);
    const path = `/api/circles/${s.circleId}/events/${held.id}`;
    const takeOver = await memberSession.patch(path, { assigned_to: member.userId });
    expect(takeOver.status()).toBe(403);
    expect(((await takeOver.json()) as { error: { code: string } }).error.code).toBe('SHIFT_ASSIGN_FORBIDDEN');
    const drop = await memberSession.patch(path, { assigned_to: null });
    expect(drop.status()).toBe(403);
    expect(((await drop.json()) as { error: { code: string } }).error.code).toBe('SHIFT_DROP_FORBIDDEN');
    // 1.4.4 build 6: nor may a member move or delete a shift someone else is on.
    const retime = await memberSession.patch(path, { scheduled_time: '22:00' });
    expect(retime.status()).toBe(403);
    expect(((await retime.json()) as { error: { code: string } }).error.code).toBe('SHIFT_EDIT_FORBIDDEN');
    const remove = await memberSession.delete(path);
    expect(remove.status()).toBe(403);
    expect(((await remove.json()) as { error: { code: string } }).error.code).toBe('SHIFT_EDIT_FORBIDDEN');
    expect(holder()).toBe(s.owner.userId);

    const context = await browser.newContext();
    await cookieLogin(context, member, baseURL);
    const page = await context.newPage();
    const refused: string[] = [];
    page.on('response', (res) => {
      if (res.status() === 403 && res.url().includes('/events/')) refused.push(res.url());
    });
    try {
      await openShifts(page, s.circleId, 'Day');
      const list = page.getByTestId('shifts-day-list');
      await expect(list.getByTestId('shift-card')).toHaveCount(1, { timeout: 20_000 });
      await list.getByRole('button', { name: /^Late cover,/ }).click();
      const detail = page.getByRole('dialog', { name: 'Late cover' });
      // No Delete for this member on someone else's shift; Edit stays (rename, reminders).
      await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
      await expect(detail.getByRole('button', { name: /^Delete/ })).toHaveCount(0);
      await detail.getByRole('button', { name: 'Edit', exact: true }).click();
      const edit = page.getByRole('dialog', { name: 'Edit shift' });
      const who = edit.getByRole('radiogroup', { name: /^Who/ });
      await expect(who.getByRole('radio', { name: 'Leave open' })).toBeDisabled();
      await expect(who.getByRole('radio', { name: 'Me', exact: true })).toBeDisabled();
      await expect(who.getByRole('radio', { name: /, on it now$/ })).toBeChecked();
      await expect(edit.getByTestId('shift-form-held-hint')).toHaveText(
        /^Only .+, the owner or a manager can change this shift's time, who's on it, or delete it\.$/
      );
      // The date is shown, not editable.
      await expect(edit.locator('#shift_date')).toBeDisabled();
      await who.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('member-held-shift.png') });
      await checkA11y(page, 'shift-form-held-by-other', testInfo);

      // The rest of the shift is still theirs to edit: a rename saves, the holder is untouched, no 403.
      await edit.locator('#shift_name').fill('Late cover B');
      await edit.getByRole('button', { name: 'Save changes' }).click();
      await expect(edit).toHaveCount(0, { timeout: 20_000 });
      await expect.poll(() => sqlShiftRows(s.circleId).map((r) => r.title)).toContain('Late cover B');
      expect(holder()).toBe(s.owner.userId);
      expect(refused, 'the form never sent a write the server refuses').toEqual([]);
    } finally {
      await context.close();
    }
  });
});

// Owner report (TestFlight 1.4.0 build 9): Shifts > Week offered Take on yesterday's ended "Evening 2:00 PM -
// 8:00 PM · Open". An ended shift is history: an unfilled one reads "Not covered", nobody may take, drop or
// assign it (the server answers 409 SHIFT_ENDED), and Edit / Delete stay. "Yesterday" is the recipient's.
test.describe('an ended shift is read-only', () => {
  test('yesterday\'s shifts: "Not covered", no Take / Drop / Assign; the server refuses with 409 SHIFT_ENDED', async ({
    request,
    context,
    baseURL,
    page,
  }, testInfo) => {
    const s = await premiumScene(request);
    await cookieLogin(context, s.owner, baseURL);
    const yesterday = dateInTz(s.tz, -1);
    const evening = await seedShift(s, {
      title: 'Evening',
      scheduled_date: yesterday,
      scheduled_time: '14:00',
      duration_minutes: 360,
    });
    const morning = await seedShift(s, {
      title: 'Morning',
      scheduled_date: yesterday,
      scheduled_time: '08:00',
      duration_minutes: 240,
      assigned_to: s.owner.userId,
    });

    await openShifts(page, s.circleId, 'Day');
    await page.getByRole('button', { name: 'Previous day', exact: true }).click();
    const list = page.getByTestId('shifts-day-list');
    await expect(list.getByTestId('shift-card')).toHaveCount(2, { timeout: 20_000 });
    await expect(list.getByRole('button', { name: /^Take / })).toHaveCount(0);
    const card = list.getByRole('button', { name: /^Evening, 2:00 PM to 8:00 PM, not covered$/ });
    await expect(card).toBeVisible();
    await expect(list.getByTestId('shift-open-word')).toHaveText('Not covered');
    // Owner screenshot (2026-11-02): the header read "2 shifts · 1 open." over that "Not covered" card.
    await expect(page.getByTestId('page-subtitle')).toHaveText('2 shifts');
    await checkA11y(page, 'shifts-ended-day-light', testInfo);

    // The unfilled one: no Take, no Assign (the owner could assign an upcoming one); Edit / Delete stay.
    await card.click();
    const detail = page.getByRole('dialog', { name: 'Evening' });
    await expect(detail.getByTestId('shift-detail-status')).toHaveText('Not covered');
    await expect(detail.getByTestId('shift-detail-who')).toHaveText("Who's on it, Not covered");
    for (const name of ['Take shift', 'Drop shift', 'Assign']) {
      await expect(detail.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
    await checkA11y(page, 'shifts-ended-detail-light', testInfo);
    await detail.getByRole('button', { name: 'Close' }).last().click();

    // The owner's own ended shift: their name stays, no Drop.
    await list.getByRole('button', { name: /^Morning, 8:00 AM to 12:00 PM, you are on this shift$/ }).click();
    const mine = page.getByRole('dialog', { name: 'Morning' });
    await expect(mine.getByTestId('shift-detail-chip-name')).toHaveText('You');
    for (const name of ['Take shift', 'Drop shift', 'Assign']) {
      await expect(mine.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    await mine.getByRole('button', { name: 'Close' }).last().click();

    // The server refuses an old client that still offers the buttons, and writes nothing.
    const take = await s.session.post(`/api/circles/${s.circleId}/events/${evening.id}/shift/take`, {
      scope: 'occurrence',
      scheduledDate: yesterday,
    });
    expect(take.status()).toBe(409);
    expect(((await take.json()) as { error: { code: string } }).error.code).toBe('SHIFT_ENDED');
    const drop = await s.session.post(`/api/circles/${s.circleId}/events/${morning.id}/shift/drop`, {
      scope: 'occurrence',
      scheduledDate: yesterday,
    });
    expect(drop.status()).toBe(409);
    const rows = sqlShiftRows(s.circleId);
    expect(rows.find((r) => r.title === 'Evening')?.assigned_to).toBeNull();
    expect(rows.find((r) => r.title === 'Morning')?.assigned_to).toBe(s.owner.userId);
  });
});

test.describe('free circles', () => {
  async function freeScene(request: APIRequestContext) {
    const email = runScopedEmail(uniq('shfree'));
    await createAccount(email, 'free');
    const owner = { email, password: ACCOUNT_PASSWORD, userId: authUser(email).id };
    const session = await apiSession(request, owner);
    const circleId = await createCircle(session, uniq('shfree'));
    return { owner, session, circleId };
  }

  test('the free OWNER gets the control; Shifts opens the teaser, Not now closes it, See Premium goes to /upgrade', async ({
    request,
    context,
    baseURL,
    page,
  }, testInfo) => {
    const f = await freeScene(request);
    await cookieLogin(context, f.owner, baseURL);
    await page.goto(`/circles/${f.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    const modes = page.getByRole('tablist', { name: 'Calendar mode' });
    await expect(modes).toBeVisible({ timeout: 20_000 });
    await modes.getByRole('tab', { name: /^Shifts/ }).click();
    const teaser = page.getByRole('dialog', { name: 'Share the care, shift by shift' });
    await expect(teaser).toBeVisible();
    await expect(teaser.getByText('Premium', { exact: true })).toBeVisible();
    await checkA11y(page, 'shifts-teaser-light', testInfo);
    // Schedule stays selected; nothing about shifts was fetched or shown.
    await expect(modes.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
    await teaser.getByRole('button', { name: 'Not now' }).click();
    await expect(teaser).toHaveCount(0);

    await modes.getByRole('tab', { name: /^Shifts/ }).click();
    await page.getByRole('dialog', { name: 'Share the care, shift by shift' }).getByRole('button', { name: 'See Premium' }).click();
    await expect(page).toHaveURL(/\/upgrade/);
    // "Your circle" paywall: the headline names the person cared for (UpgradePage.yourCircle.test.tsx).
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Bring everyone into .+'s care\.$/, {
      timeout: 20_000,
    });
  });

  test('the free OWNER also sees Shift in the + New menu, and it opens the teaser', async ({
    request,
    context,
    baseURL,
    page,
  }) => {
    const f = await freeScene(request);
    await cookieLogin(context, f.owner, baseURL);
    await page.goto(`/circles/${f.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tablist', { name: 'Calendar view' })).toBeVisible({ timeout: 20_000 });
    const nav = page.getByTestId('floating-nav');
    const newButton = (await nav.isVisible()) ? nav.getByRole('button', { name: 'New' }) : page.getByRole('complementary').getByRole('button', { name: 'New' });
    await newButton.click();
    await page.getByRole('menuitem', { name: 'Shift' }).click();
    await expect(page.getByRole('dialog', { name: 'Share the care, shift by shift' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'New shift' })).toHaveCount(0);
  });

  test('a free member and a free manager see no toggle, and the New menu Shift never starts one', async ({
    request,
    browser,
    baseURL,
  }) => {
    const f = await freeScene(request);
    ensureManagerSwitchOn();
    const member = await createRunAccount(uniq('shfreemember'), 'Fran', 'Member');
    addMembership(f.circleId, member.userId, 'member');
    const manager = await createRunAccount(uniq('shfreemgr'), 'Max', 'Manager');
    addMembership(f.circleId, manager.userId, 'manager');
    await waitForViewer(request, manager, f.circleId, (v) => v.viewer_role === 'manager');

    for (const who of [member, manager]) {
      const context = await browser.newContext();
      await cookieLogin(context, who, baseURL);
      const page = await context.newPage();
      try {
        await page.goto(`/circles/${f.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
        // The screen is the unchanged Schedule: the range control is there, the mode control is not.
        await expect(page.getByRole('tablist', { name: 'Calendar view' })).toBeVisible({ timeout: 20_000 });
        await expect(page.getByRole('tablist', { name: 'Calendar mode' })).toHaveCount(0);
        const nav = page.getByTestId('floating-nav');
        const newButton = (await nav.isVisible()) ? nav.getByRole('button', { name: 'New' }) : page.getByRole('complementary').getByRole('button', { name: 'New' });
        await newButton.click();
        await expect(page.getByRole('menuitem', { name: 'Task' })).toBeVisible();
        // Shift is in the menu for everyone (simple UI 1.3.1), but a free circle's
        // member / manager can not START one: it opens the owner-only notice, never the
        // shifts schedule or the New-shift form.
        await page.getByRole('menuitem', { name: 'Shift' }).click();
        await expect(page.getByRole('dialog', { name: 'New shift' })).toHaveCount(0);
        await expect(page).not.toHaveURL(/mode=shifts/);
        // The owner-only notice (never a price, never the paywall).
        await expect(page.getByText(/Only .*, the circle owner, can upgrade|circle owner/i).first()).toBeVisible();
        await expect(page).not.toHaveURL(/\/upgrade/);
      } finally {
        await context.close();
      }
    }
  });
});

test.describe('lapsed Premium: shifts stay visible, read-only', () => {
  /**
   * A premium owner with two shifts (one open, one the owner's) TOMORROW, so neither has ended
   * whatever the hour, downgraded to free afterwards. Open the view with `openLapsedWeek`.
   */
  async function lapsedScene(request: APIRequestContext): Promise<Scene & { shiftDate: string }> {
    const s = await premiumScene(request);
    const tomorrow = dateInTz(s.tz, 1);
    await seedShift(s, { title: 'Night', scheduled_date: tomorrow });
    await seedShift(s, {
      title: 'Morning',
      scheduled_date: tomorrow,
      scheduled_time: '08:00',
      duration_minutes: 360,
      assigned_to: s.owner.userId,
    });
    sqlExec(`update public.users set plan_tier = 'free' where id = ${sqlStr(s.owner.userId)}::uuid;`);
    return { ...s, shiftDate: tomorrow };
  }

  /** The Shifts view on the week holding the scene's shifts (next week on a Saturday). */
  async function openLapsedWeek(page: Page, s: Scene & { shiftDate: string }): Promise<void> {
    await openShifts(page, s.circleId);
    await showWeekOf(page, s.today, s.shiftDate);
  }

  test('the OWNER keeps the Shifts view with a Renew notice; no write control anywhere; Renew goes to /upgrade', async ({
    request,
    context,
    baseURL,
    page,
  }, testInfo) => {
    const s = await lapsedScene(request);
    await cookieLogin(context, s.owner, baseURL);
    await openLapsedWeek(page, s);

    // Not the teaser: the lists are there, with the notice.
    await expect(page.getByRole('dialog', { name: 'Share the care, shift by shift' })).toHaveCount(0);
    const week = page.getByTestId('shifts-week-view');
    await expect(week).toBeVisible({ timeout: 20_000 });
    await expect(week.getByRole('button', { name: /^Night, .*open/ })).toBeVisible();
    const notice = page.getByTestId('shifts-readonly-notice');
    await expect(notice).toContainText('Premium has ended. Your shifts are read-only.');
    await checkA11y(page, 'shifts-readonly-light', testInfo);

    // Every write control is gone.
    await expect(page.getByRole('button', { name: 'Add shift' })).toHaveCount(0);
    await expect(week.getByRole('button', { name: /^Take/ })).toHaveCount(0);
    await week.getByRole('button', { name: /^Morning, / }).click();
    const detail = page.getByRole('dialog', { name: 'Morning' });
    await expect(detail.getByTestId('shift-detail-who')).toBeVisible();
    for (const name of ['Drop shift', 'Assign', 'Edit', 'Delete']) {
      await expect(detail.getByRole('button', { name })).toHaveCount(0);
    }
    await page.keyboard.press('Escape');

    // The + New menu no longer offers Shift.
    const nav = page.getByTestId('floating-nav');
    const newButton = (await nav.isVisible())
      ? nav.getByRole('button', { name: 'New' })
      : page.getByRole('complementary').getByRole('button', { name: 'New' });
    await newButton.click();
    await expect(page.getByRole('menuitem', { name: 'Task' })).toBeVisible();
    // Shift stays in the menu; on a lapsed circle that holds shifts it opens the read-only schedule.
    await page.getByRole('menuitem', { name: 'Shift' }).click();
    await expect(page.getByRole('dialog', { name: 'New shift' })).toHaveCount(0);
    await expect(page.getByTestId('shifts-readonly-notice')).toBeVisible();

    // Renew Premium -> the paywall.
    await notice.getByRole('button', { name: 'Renew Premium' }).click();
    await expect(page).toHaveURL(/\/upgrade/);
  });

  test('a MEMBER keeps the view with the plain notice (no Renew), and the server still refuses a take', async ({
    request,
    browser,
    baseURL,
  }) => {
    const s = await lapsedScene(request);
    const member = await createRunAccount(uniq('shlapsedmember'), 'Lia', 'Member');
    addMembership(s.circleId, member.userId, 'member');

    const context = await browser.newContext();
    await cookieLogin(context, member, baseURL);
    const page = await context.newPage();
    try {
      await openLapsedWeek(page, s);
      const week = page.getByTestId('shifts-week-view');
      await expect(week).toBeVisible({ timeout: 20_000 });
      await expect(week.getByRole('button', { name: /^Night, .*open/ })).toBeVisible();
      await expect(page.getByTestId('shifts-readonly-notice')).toContainText('Shifts are read-only right now.');
      await expect(page.getByRole('button', { name: 'Renew Premium' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Add shift' })).toHaveCount(0);
      await expect(week.getByRole('button', { name: /^Take/ })).toHaveCount(0);
    } finally {
      await context.close();
    }

    // Defense in depth: the write itself is gated (403 for a member of a lapsed circle).
    const memberSession = await apiSession(request, member);
    const open = sqlShiftRows(s.circleId).find((r) => r.title === 'Night');
    expect(open).toBeTruthy();
    const night = dbQuery<{ id: string; scheduled_date: string }>(`
      select id::text, scheduled_date::text from calendar_events
       where circle_id = ${sqlStr(s.circleId)}::uuid and event_type = 'shift' and title = 'Night'`)[0];
    const res = await memberSession.post(
      `/api/circles/${s.circleId}/events/${night.id}/shift/take`,
      { scope: 'occurrence', scheduledDate: night.scheduled_date }
    );
    // A member of a lapsed circle is refused with 403 (never the owner's 402 paywall).
    expect(res.status()).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('SUBSCRIPTION_REQUIRED');
    expect(sqlShiftRows(s.circleId).find((r) => r.title === 'Night')?.assigned_to).toBeNull();
    // ...while the OWNER's refusal is the 402 the paywall hangs off.
    const ownerRes = await s.session.post(
      `/api/circles/${s.circleId}/events/${night.id}/shift/take`,
      { scope: 'occurrence', scheduledDate: night.scheduled_date }
    );
    expect(ownerRes.status()).toBe(402);
  });

  test('a VIEW-ONLY member sees the shifts read-only too (incl. one assigned to them), never a paywall (1.4.0 lapse audit #4)', async ({
    request,
    browser,
    baseURL,
  }) => {
    const s = await lapsedScene(request);
    const member = await createRunAccount(uniq('shlapsedviewonly'), 'Noa', 'Viewonly');
    addMembership(s.circleId, member.userId, 'member');
    sqlExec(`
      update circle_memberships set view_only = true
       where circle_id = ${sqlStr(s.circleId)}::uuid and user_id = ${sqlStr(member.userId)}::uuid;
      update calendar_events set assigned_to = ${sqlStr(member.userId)}::uuid
       where circle_id = ${sqlStr(s.circleId)}::uuid and event_type = 'shift' and title = 'Night';
    `);

    const context = await browser.newContext();
    await cookieLogin(context, member, baseURL);
    const page = await context.newPage();
    try {
      await openLapsedWeek(page, s);
      const week = page.getByTestId('shifts-week-view');
      await expect(week).toBeVisible({ timeout: 20_000 });
      await expect(week.getByRole('button', { name: /^Night, / })).toBeVisible();
      await expect(page.getByTestId('shifts-readonly-notice')).toContainText('Shifts are read-only right now.');
      await expect(page.getByRole('button', { name: 'Renew Premium' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Add shift' })).toHaveCount(0);
      await expect(week.getByRole('button', { name: /^Take/ })).toHaveCount(0);
      await expect(page.getByRole('dialog', { name: 'Share the care, shift by shift' })).toHaveCount(0);
      await expect(page).not.toHaveURL(/\/upgrade/);
    } finally {
      await context.close();
    }
  });
});
