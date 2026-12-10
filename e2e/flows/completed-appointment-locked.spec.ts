import { test, expect } from '../fixtures';
import {
  addDaysISO,
  circleTimezone,
  closeDialog,
  dateInTz,
  escapeRegExp,
  gotoWeekContaining,
  openChip,
  uniqueSuffix,
} from '../notesFirstClassShared';
import { apiCreateEvent } from '../unhappy/writes/_helpers';
import { cookieLogin, createCircle, createScopedAccount, ownerApi, uniq } from '../unhappy/auth-invites/_helpers';

// Owner decision 2026-12-06: a completed ONE-OFF appointment is a record, like a completed one-off task.
// No Edit (the 1.4.6 server answers 409 COMPLETED_ITEM_READ_ONLY to a title/date/time/assignee change), one
// plain line says why, Delete stays. A REPEATING appointment keeps Edit (it edits the series) and shows no line.
// Dates are computed in the CARE RECIPIENT's zone, never from the runner's clock.
if (process.env.PW_E2E_TZ) test.use({ timezoneId: process.env.PW_E2E_TZ });

const LINE = "Completed items can't be edited. You can still add notes.";

test.describe('completed appointment: no Edit, one plain line', () => {
  test.setTimeout(120_000);

  test('a completed one-off appointment has no Edit and shows the line; Delete stays; a repeating one keeps Edit', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const owner = await createScopedAccount('apptlock');
    const api = await ownerApi(request, owner);
    const circleId = await createCircle(api, uniq('apptlock'));
    const tz = await circleTimezone(api, circleId);
    const today = dateInTz(tz, 0);
    const yesterday = addDaysISO(today, -1);
    const sfx = uniqueSuffix();
    const ONE = `ZZ_E2E_APPTLOCK_${sfx}`;
    const REPEAT = `ZZ_E2E_APPTREP_${sfx}`;
    await apiCreateEvent(api, circleId, {
      event_type: 'appointment',
      title: ONE,
      scheduled_date: yesterday,
      scheduled_time: '10:00',
    });
    await apiCreateEvent(api, circleId, {
      event_type: 'appointment',
      title: REPEAT,
      scheduled_date: yesterday,
      scheduled_time: '11:00',
      recurrence_rule: 'weekly',
    });
    void page;
    await cookieLogin(context, owner, baseURL);

    // N (open): an open one-off appointment still has Edit and no line.
    await gotoWeekContaining(page, circleId, today, yesterday);
    let detail = await openChip(page, yesterday, new RegExp(escapeRegExp(ONE)));
    await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await expect(detail.getByText(LINE)).toHaveCount(0);

    // P: complete it here: Edit disappears at once and the line appears; Delete stays.
    await detail.getByRole('button', { name: 'Mark complete', exact: true }).click();
    await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(detail.getByText(LINE)).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();

    // Still true after closing and reopening (read from the server's completed_at).
    await closeDialog(page);
    await gotoWeekContaining(page, circleId, today, yesterday);
    detail = await openChip(page, yesterday, new RegExp(escapeRegExp(ONE)));
    await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(detail.getByText(LINE)).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
    await closeDialog(page);

    // N (repeating): a completed occurrence of a weekly appointment keeps Edit and shows no line.
    detail = await openChip(page, yesterday, new RegExp(escapeRegExp(REPEAT)));
    await detail.getByRole('button', { name: 'Mark complete', exact: true }).click();
    await expect(detail.getByRole('button', { name: 'Mark complete', exact: true })).toHaveCount(0);
    await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await expect(detail.getByText(LINE)).toHaveCount(0);
  });
});
