import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { cookieLogin, createCircle, createScopedAccount, uniq } from '../unhappy/auth-invites/_helpers';
import {
  apiSession,
  circleTimezone,
  createAppointment,
  createDailyMedication,
  dateInTz,
  uniqueSuffix,
} from '../notesFirstClassShared';

// 1.4.6 H17f + H19 (written, NOT run by the author; the release gate runs it).
//   - A deleted medication keeps its past days on the CALENDAR: "Deleted" pill (replaces "Inactive"),
//     read-only detail (no Edit / Delete / Mark taken / add note), "Kept for reference. Reminders are off."
//   - The medication delete confirm says "Past days stay on the calendar, ..."
//   - An appointment delete WARNS (one sentence, count per choice) only when visit notes would go.
//   Run-scoped account + circle; the circle is purged at teardown.

test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(120_000);

async function openDay(page: Page, circleId: string, daysBack: number): Promise<void> {
  await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
  const tabs = page.getByRole('tablist', { name: 'Calendar view' });
  await expect(tabs).toBeVisible({ timeout: 20_000 });
  await tabs.getByRole('tab', { name: 'Day' }).click();
  // A circle with nothing live shows "Start here" on an empty day; a day with rows shows the day view.
  await expect(page.getByTestId('day-view').or(page.getByTestId('calendar-start-here'))).toBeVisible({ timeout: 20_000 });
  for (let i = 0; i < daysBack; i += 1) await page.getByRole('button', { name: 'Previous day' }).click();
}

test.describe('deleted medication keeps its past days', () => {
  test('P deleted med: yesterday shows "Deleted" + "Not marked", read-only detail; N today is gone', async ({
    page,
    request,
    context,
    baseURL,
  }) => {
    const owner = await createScopedAccount('delkeep');
    const session = await apiSession(request, owner);
    const circleId = await createCircle(session, uniq('delkeep'));
    const tz = await circleTimezone(session, circleId);
    const name = `ZZ_E2E_DELKEEP_${uniqueSuffix()}`;
    const root = await createDailyMedication(session, circleId, name, dateInTz(tz, -3), { time: '00:01' });
    const del = await session.delete(`/api/circles/${circleId}/events/${root}`);
    expect(del.ok()).toBeTruthy();
    expect((await del.json()).data.kept_past_days).toBe(true);
    await cookieLogin(context, owner, baseURL);

    // Yesterday: the kept dose, read-only.
    await openDay(page, circleId, 1);
    const row = page.getByTestId('day-event').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row).toContainText('Deleted');
    await expect(row).toContainText('Not marked');
    await expect(row).not.toContainText('Overdue');
    await expect(row).not.toContainText('Inactive');
    await row.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Kept for reference. Reminders are off.')).toBeVisible();
    for (const action of ['Edit', 'Delete', 'Mark as taken', 'Skip dose', 'Discontinue']) {
      await expect(dialog.getByRole('button', { name: action, exact: true })).toHaveCount(0);
    }
    await expect(dialog.getByRole('button', { name: /add note/i })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Today: nothing (a deleted medication is gone from the delete day on).
    await openDay(page, circleId, 0);
    await expect(page.getByTestId('calendar-start-here')).toBeVisible();
    await expect(page.getByTestId('day-event').filter({ hasText: name })).toHaveCount(0);
  });
});

test.describe('appointment delete warning', () => {
  test('P a visit note is named in the dialog; N an appointment without notes has no warning', async ({
    page,
    request,
    context,
    baseURL,
  }) => {
    const owner = await createScopedAccount('apptwarn');
    const session = await apiSession(request, owner);
    const circleId = await createCircle(session, uniq('apptwarn'));
    const tz = await circleTimezone(session, circleId);
    const today = dateInTz(tz, 0);
    const withNote = `ZZ_E2E_APPT_NOTE_${uniqueSuffix()}`;
    const plain = `ZZ_E2E_APPT_PLAIN_${uniqueSuffix()}`;
    const noteId = await createAppointment(session, circleId, withNote, today, '10:00');
    await createAppointment(session, circleId, plain, today, '11:00');
    const note = await session.post(`/api/circles/${circleId}/events/${noteId}/notes`, { body: 'Bring the list' });
    expect(note.ok(), await note.text()).toBeTruthy();
    await cookieLogin(context, owner, baseURL);
    await openDay(page, circleId, 0);

    await page.getByTestId('day-event').filter({ hasText: withNote }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete appointment' });
    await expect(dialog.getByTestId('delete-notes-warning')).toContainText(
      "It has 1 visit note. It'll be deleted too and won't appear in the doctor report."
    );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);

    await page.getByTestId('day-event').filter({ hasText: plain }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    const plainDialog = page.getByRole('dialog', { name: 'Delete appointment' });
    await expect(plainDialog).toBeVisible();
    await expect(plainDialog.getByTestId('delete-notes-warning')).toHaveCount(0);
  });

  test('P repeating: one sentence plus a count per choice; N a repeating appointment with no notes has no warning', async ({
    page,
    request,
    context,
    baseURL,
  }) => {
    const owner = await createScopedAccount('apptrep');
    const session = await apiSession(request, owner);
    const circleId = await createCircle(session, uniq('apptrep'));
    const tz = await circleTimezone(session, circleId);
    const today = dateInTz(tz, 0);
    const next = dateInTz(tz, 7);
    const withNotes = `ZZ_E2E_APPT_REP_NOTES_${uniqueSuffix()}`;
    const plain = `ZZ_E2E_APPT_REP_PLAIN_${uniqueSuffix()}`;
    const ids: string[] = [];
    for (const title of [withNotes, plain]) {
      const res = await session.post(`/api/circles/${circleId}/events`, {
        event_type: 'appointment',
        title,
        scheduled_date: today,
        scheduled_time: '10:00',
        recurrence_rule: 'weekly',
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      ids.push(((await res.json()) as { data: { event: { id: string } } }).data.event.id);
    }
    // One note on this occurrence, two on next week's: "this one only" = 1, "this and all future" = 3.
    for (const [day, body] of [
      [today, 'note today'],
      [next, 'note next a'],
      [next, 'note next b'],
    ]) {
      const note = await session.post(`/api/circles/${circleId}/events/${ids[0]}/notes`, { body, scheduled_date: day });
      expect(note.ok(), await note.text()).toBeTruthy();
    }
    await cookieLogin(context, owner, baseURL);
    await openDay(page, circleId, 0);

    await page.getByTestId('day-event').filter({ hasText: withNotes }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete appointment' });
    const warning = dialog.getByTestId('delete-notes-warning');
    await expect(warning).toContainText("Visit notes are deleted too and won't appear in the doctor report.");
    await expect(dialog.getByTestId('delete-notes-count-single')).toContainText('1 note');
    await expect(dialog.getByTestId('delete-notes-count-future')).toContainText('3 notes');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);

    await page.getByTestId('day-event').filter({ hasText: plain }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    const plainDialog = page.getByRole('dialog', { name: 'Delete appointment' });
    await expect(plainDialog.getByRole('radio', { name: 'This and all future appointments' })).toBeVisible();
    await expect(plainDialog.getByTestId('delete-notes-warning')).toHaveCount(0);
  });
});
