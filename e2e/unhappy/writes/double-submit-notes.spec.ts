import type { Page } from '@playwright/test';
import { openNoteComposer } from '../../helpers';
import { test, expect, uniqueLabel } from '../../fixtures';
import { sqlExec } from '../../db';
import { apiSession, countRequests, dbCount, dbQuery, holdRequest, sqlStr } from '../../unhappy';
import {
  apiCreateCareNote,
  apiCreateEvent,
  burstClick,
  dateInZone,
  doubleSubmitWhileHeld,
  errorToast,
  escapeRe,
  openCalendarEvent,
  purgeEventsTitled,
  recipientTimezone,
} from './_helpers';

// DOUBLE SUBMIT WHILE PENDING — notes: Daily Care Notes post / edit / delete
// (NotesPage guards) and the calendar event-notes composer (EventNotesPanel).
//
// Post and event-note create write a duplicate care record; a second DELETE
// 404s and toasts a failure over a delete that worked. Protocol per test:
// hold the write, activate twice in one tick and again while pending, release,
// then exactly ONE request and the expected row state in the database.

test.use({ persona: 'premiumOwner' });

async function openNotes(page: Page, circleId: string): Promise<void> {
  await page.goto(`/circles/${circleId}/notes`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible({ timeout: 20_000 });
}

function noteRow(page: Page, body: string) {
  return page
    .locator('li')
    .filter({ hasText: new RegExp(escapeRe(body)) })
    .filter({ has: page.getByTestId('note-card-open') })
    .last();
}

const deleteCareNotes = (circleId: string, ...bodies: string[]) =>
  sqlExec(
    `delete from care_notes where circle_id = ${sqlStr(circleId)}::uuid and body in (${bodies.map(sqlStr).join(', ')});`
  );

// WHAT POST CAN GUARANTEE, AND WHAT THIS PROVES.
//
// The New note form (owner 2026-11-30) STAYS OPEN while the POST is pending: Post shows its busy state
// (disabled), Cancel and the x are disabled, and the draft is still in the box, so there is no second
// identical draft to type. `handlePost` claims a synchronous guard (`postGuard`) before the first await, so
// a same-tick burst posts ONE note; while the request is held the product posts ONE note at a time:
// the guard is released in `finally`, and the form ignores submits while `submitting`.
//
// The held-phase refusal is TWO independent layers, the page's `isPending`/`postGuard` and the form's
// `submitting`, and either alone refuses every UI path (the only way to reach `handlePost` is the form's
// submit handler). Removing ONE layer is therefore not observable here and is out of scope; removing BOTH is.
test('care note post: a same-tick burst posts one note; while it is pending the form stays open and busy, nothing posts twice', async ({
  page,
  circleId,
}) => {
  const first = uniqueLabel('DS note');
  const second = uniqueLabel('DS note next');
  const path = '/api/circles/:id/care-notes';
  const countBody = (body: string) =>
    dbCount(`select 1 from care_notes where circle_id = ${sqlStr(circleId)}::uuid and body = ${sqlStr(body)}`);
  try {
    await openNotes(page, circleId);
    const composer = await openNoteComposer(page);
    const form = page.locator('form').filter({ has: composer });
    const dialog = page.getByRole('dialog', { name: 'New note' });
    const post = dialog.getByRole('button', { name: 'Post', exact: true });
    await composer.fill(first);

    const hold = await holdRequest(page, 'POST', path);
    const sent = countRequests(page, 'POST', path);
    try {
      await burstClick(post);
      await hold.waitForHeld(1);
      await expect(composer, 'the form stays open while the POST is pending').toBeVisible();
      await expect(post, 'Post is busy (disabled) while the first POST is pending').toBeDisabled();
      await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
      // Well past any plausible cooldown guard (see doubleSubmitWhileHeld).
      await page.waitForTimeout(1_000);
      expect(sent.count, 'the burst sent exactly one POST').toBe(1);

      await post.click({ force: true });
      await form.evaluate((f) => (f as HTMLFormElement).requestSubmit());
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      expect(sent.count, 'no second POST while the first one is held').toBe(1);
      await expect(composer, 'Escape does not close a form whose write is in flight').toBeVisible();

      await hold.release();
      await sent.expectCount(1);
    } finally {
      await hold.dispose();
    }

    await expect(noteRow(page, first)).toBeVisible({ timeout: 20_000 });
    await expect(dialog, 'the form closes once the post lands').toHaveCount(0, { timeout: 20_000 });
    // A genuinely new note posts, once.
    await (await openNoteComposer(page)).fill(second);
    await expect(post).toBeEnabled();
    await post.click();
    await sent.expectCount(2);
    sent.dispose();
    await expect(noteRow(page, second)).toBeVisible({ timeout: 20_000 });
    expect(countBody(first), 'first note posted once').toBe(1);
    expect(countBody(second), 'second note posted once, after the first settled').toBe(1);
  } finally {
    deleteCareNotes(circleId, first, second);
  }
});

test('care note edit: double save while the PATCH is pending sends one PATCH', async ({
  page,
  request,
  account,
  circleId,
}) => {
  const body = uniqueLabel('DS edit');
  const edited = `${body} edited`;
  const api = await apiSession(request, account);
  const noteId = await apiCreateCareNote(api, circleId, body);
  try {
    await openNotes(page, circleId);
    await noteRow(page, body).getByTestId('note-card-open').click();
    await page.getByTestId('note-detail-actions').getByRole('button', { name: 'Edit', exact: true }).click();
    const field = page.locator('#note-form-body');
    await expect(field).toBeVisible();
    await field.fill(edited);
    const form = page.locator('form').filter({ has: field });
    await doubleSubmitWhileHeld(page, {
      method: 'PATCH',
      path: '/api/circles/:id/care-notes/:noteId',
      submit: page.getByRole('dialog', { name: 'Edit note' }).getByRole('button', { name: 'Save note', exact: true }),
      form,
    });
    await expect(field).toBeHidden({ timeout: 20_000 });
    const rows = dbQuery<{ body: string }>(`select body from care_notes where id = ${sqlStr(noteId)}::uuid`);
    expect(rows).toEqual([{ body: edited }]);
  } finally {
    deleteCareNotes(circleId, body, edited);
  }
});

test('care note delete: double confirm while the DELETE is pending sends one DELETE and no error', async ({
  page,
  request,
  account,
  circleId,
}) => {
  const body = uniqueLabel('DS del note');
  const api = await apiSession(request, account);
  const noteId = await apiCreateCareNote(api, circleId, body);
  try {
    await openNotes(page, circleId);
    await noteRow(page, body).getByTestId('note-card-open').click();
    await page.getByTestId('note-detail-actions').getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete note?' });
    await expect(confirm).toBeVisible();
    await doubleSubmitWhileHeld(page, {
      method: 'DELETE',
      path: '/api/circles/:id/care-notes/:noteId',
      submit: confirm.getByRole('button', { name: 'Delete', exact: true }),
    });
    await expect(confirm).toBeHidden({ timeout: 20_000 });
    await expect(page.getByText(new RegExp(escapeRe(body)))).toHaveCount(0, { timeout: 20_000 });
    // A second DELETE would 404 and toast "Couldn't save the note" over a delete that worked.
    await expect(errorToast(page, "Couldn't save the note. Try again.")).toHaveCount(0);
    expect(dbCount(`select 1 from care_notes where id = ${sqlStr(noteId)}::uuid`)).toBe(0);
  } finally {
    deleteCareNotes(circleId, body);
  }
});

test('event note create: double submit while the POST is pending adds one note', async ({
  page,
  request,
  account,
  circleId,
}) => {
  const title = uniqueLabel('DS host');
  const body = uniqueLabel('DS event note');
  const api = await apiSession(request, account);
  const tz = await recipientTimezone(api, circleId);
  const date = dateInZone(tz, 0);
  const event = await apiCreateEvent(api, circleId, { event_type: 'task', title, scheduled_date: date });
  try {
    const detail = await openCalendarEvent(page, circleId, date, title);
    const composer = detail.locator('#event-note-composer');
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.fill(body);
    await doubleSubmitWhileHeld(page, {
      method: 'POST',
      path: '/api/circles/:id/events/:eventId/notes',
      submit: detail.getByRole('button', { name: 'Add note', exact: true }),
      form: detail.locator('form:has(#event-note-composer)'),
    });
    await expect(detail.getByText(body, { exact: true })).toHaveCount(1, { timeout: 20_000 });
    await expect(composer).toHaveValue('');
    expect(
      dbCount(`select 1 from event_notes where event_id = ${sqlStr(event.id)}::uuid and body = ${sqlStr(body)}`)
    ).toBe(1);
  } finally {
    purgeEventsTitled(circleId, title);
  }
});
