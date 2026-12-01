import type { Page } from '@playwright/test';
import { test, expect, uniqueLabel } from '../fixtures';
import { checkA11y, noteField, openNoteComposer, openNoteDetail, openNoteDetails } from '../helpers';
import { apiSession } from '../unhappy';
import { apiCreateCareNote } from '../unhappy/writes/_helpers';
import { dbQuery, sqlStr } from '../unhappy';
import { sqlExec } from '../db';

// The redesigned daily-notes experience (owner 2026-11-30, mobile parity), end to end against the real
// backend: the New note / Edit note form is a dialog presented like the medication form (opened from the entry
// line under the title), the note's detail opens from the card, and Edit / Delete live in the detail.
// Run at desktop width and at a 390x844 phone width with 200% text. Synthetic content only; every note this
// file creates is deleted in `finally`.

const VARIANTS = [
  { label: 'desktop 1280x800', viewport: { width: 1280, height: 800 }, zoom: false },
  { label: 'phone 390x844 at 200% text', viewport: { width: 390, height: 844 }, zoom: true },
] as const;

/** Text-only 200% resize (WCAG 1.4.4): the type scale is px tokens (globals.css), so double the tokens. */
async function doubleText(page: Page): Promise<void> {
  await page.addStyleTag({
    content:
      ':root { --text-xs: 24px !important; --text-sm: 28px !important; --text-base: 36px !important; --text-lg: 48px !important; --text-xl: 64px !important; }',
  });
}

const rowsWithBody = (circleId: string, body: string) =>
  dbQuery<{ mood: string | null; categories: string; body: string }>(
    `select mood, array_to_string(categories, ',') as categories, body from care_notes where circle_id = ${sqlStr(circleId)}::uuid and body = ${sqlStr(body)}`
  );
const deleteNotes = (circleId: string, ...bodies: string[]) =>
  sqlExec(
    `delete from care_notes where circle_id = ${sqlStr(circleId)}::uuid and body in (${bodies.map(sqlStr).join(', ')});`
  );

async function openNotes(page: Page, circleId: string, zoom: boolean): Promise<void> {
  await page.goto(`/circles/${circleId}/notes`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible({ timeout: 20_000 });
  if (zoom) await doubleText(page);
}

for (const v of VARIANTS) {
  test.describe(`notes redesign: ${v.label}`, () => {
    test.use({ viewport: v.viewport });

    test('P: new note through the entry line: form, summary row, Post, the card; N: Post needs text or a mood', async ({
      page,
      circleId,
    }) => {
      const body = uniqueLabel('ZZ_E2E_NEW');
      try {
        await openNotes(page, circleId, v.zoom);

        // The entry line sits under the title, with a pencil and "How was the day?".
        const entry = page.getByTestId('note-entry-line');
        await expect(entry).toHaveText('How was the day?');
        const h1 = await page.getByRole('heading', { name: 'Notes', exact: true }).boundingBox();
        expect((await entry.boundingBox())!.y).toBeGreaterThan(h1!.y);
        await expect(page.getByTestId('note-composer-expand')).toHaveCount(0);

        const field = await openNoteComposer(page);
        const dialog = page.getByRole('dialog', { name: 'New note' });
        await expect(field).toBeFocused();
        await expect(field).toHaveAttribute('placeholder', 'Meals, mood, visits, anything worth sharing');
        await expect(dialog.getByText('Shared with everyone in the circle')).toBeVisible();
        await expect(dialog.getByText('What kind of day?', { exact: true })).toBeVisible();
        const row = page.getByTestId('note-details-row');
        await expect(row).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByTestId('note-details-value')).toHaveText('Add a mood or categories');
        await expect(row).toContainText('Change');

        // N: nothing to post yet; a category alone does not enable it.
        const post = dialog.getByRole('button', { name: 'Post', exact: true });
        await expect(post).toBeDisabled();
        await checkA11y(page, `notes/new-note-folded [${v.label}]`, test.info(), { wcag22: true });
        await openNoteDetails(page);
        await checkA11y(page, `notes/new-note-expanded [${v.label}]`, test.info());
        await dialog.getByRole('button', { name: 'Meal', exact: true }).click();
        await expect(post).toBeDisabled();

        // P: a mood alone enables it; the summary row says what will be posted.
        await dialog.getByRole('radio', { name: 'Good day' }).click();
        await expect(post).toBeEnabled();
        await expect(page.getByTestId('note-details-value')).toHaveText('Good day · Meal');
        await field.fill(body);
        await expect(post).toBeInViewport();

        const posted = page.waitForResponse(
          (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/circles/${circleId}/care-notes`
        );
        await post.click();
        expect((await posted).status()).toBe(201);
        await expect(dialog).toHaveCount(0, { timeout: 20_000 });
        const card = page.locator('li').filter({ hasText: body }).filter({ has: page.getByTestId('note-card-open') });
        await expect(card.first()).toBeVisible({ timeout: 20_000 });
        await expect(card.first().getByText('Good day')).toBeVisible();
        expect(rowsWithBody(circleId, body)).toEqual([{ mood: 'good', categories: 'meal', body }]);
      } finally {
        deleteNotes(circleId, body);
      }
    });

    test('P: closing with changes asks "Discard changes?"; N: a clean form closes at once, Keep editing keeps the text', async ({
      page,
      circleId,
    }) => {
      await openNotes(page, circleId, v.zoom);
      const field = await openNoteComposer(page);
      const dialog = page.getByRole('dialog', { name: 'New note' });
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('note-entry-line')).toBeFocused();

      await openNoteComposer(page);
      await field.fill('half a thought');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      const confirm = page.getByRole('dialog', { name: 'Discard changes?' });
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: 'Keep editing', exact: true }).last().click();
      await expect(field).toHaveValue('half a thought');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect((await dbQuery(`select 1 from care_notes where circle_id = ${sqlStr(circleId)}::uuid and body = 'half a thought'`)).length).toBe(0);
    });

    test('P: edit from the detail (Save only after a change); the card opens the detail with Delete far left', async ({
      page,
      request,
      account,
      circleId,
    }) => {
      const body = uniqueLabel('ZZ_E2E_EDIT');
      const edited = `${body} edited`;
      const api = await apiSession(request, account);
      await apiCreateCareNote(api, circleId, body);
      try {
        await openNotes(page, circleId, v.zoom);
        const detail = await openNoteDetail(page, body);
        await expect(detail.getByText('Daily notes')).toBeVisible();
        await expect(detail.getByTestId('note-detail-body')).toHaveText(body);
        await expect(detail.getByTestId('note-detail-title')).toContainText(/Today, /);
        await checkA11y(page, `notes/note-detail [${v.label}]`, test.info(), { wcag22: true });
        // Delete is far LEFT of Edit.
        const del = await detail.getByRole('button', { name: 'Delete', exact: true }).boundingBox();
        const edit = await detail.getByRole('button', { name: 'Edit', exact: true }).boundingBox();
        if (v.viewport.width > 480) expect(del!.x).toBeLessThan(edit!.x);
        await detail.getByRole('button', { name: 'Edit', exact: true }).click();

        const field = noteField(page);
        const dialog = page.getByRole('dialog', { name: 'Edit note' });
        await expect(dialog).toBeVisible();
        await expect(field).toHaveValue(body);
        const save = dialog.getByRole('button', { name: 'Save note', exact: true });
        await expect(save).toBeDisabled(); // N: nothing changed yet
        await field.fill(edited);
        await expect(save).toBeEnabled();
        await field.fill(body);
        await expect(save).toBeDisabled(); // N: changed back
        await field.fill(edited);
        await save.click();
        await expect(dialog).toHaveCount(0, { timeout: 20_000 });
        await expect(page.getByText(edited).first()).toBeVisible({ timeout: 20_000 });
        expect(rowsWithBody(circleId, edited).length).toBe(1);
        expect(rowsWithBody(circleId, body).length).toBe(0);
      } finally {
        deleteNotes(circleId, body, edited);
      }
    });

    test('P: delete from the detail through the confirm; N: Cancel on the confirm keeps the note', async ({
      page,
      request,
      account,
      circleId,
    }) => {
      const body = uniqueLabel('ZZ_E2E_DEL');
      const api = await apiSession(request, account);
      await apiCreateCareNote(api, circleId, body);
      try {
        await openNotes(page, circleId, v.zoom);
        let detail = await openNoteDetail(page, body);
        await detail.getByRole('button', { name: 'Delete', exact: true }).click();
        const confirm = page.getByRole('dialog', { name: 'Delete note?' });
        await expect(confirm).toBeVisible();
        await confirm.getByRole('button', { name: 'Cancel', exact: true }).last().click();
        await expect(confirm).toHaveCount(0);
        expect(rowsWithBody(circleId, body).length).toBe(1);

        detail = await openNoteDetail(page, body);
        await detail.getByRole('button', { name: 'Delete', exact: true }).click();
        await page.getByRole('dialog', { name: 'Delete note?' }).getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(page.getByText(body)).toHaveCount(0, { timeout: 20_000 });
        expect(rowsWithBody(circleId, body).length).toBe(0);
      } finally {
        deleteNotes(circleId, body);
      }
    });

    test('P: the "..." opens the same detail; keyboard: Tab reaches the card and the "...", Enter opens, Escape closes', async ({
      page,
      request,
      account,
      circleId,
    }) => {
      const body = uniqueLabel('ZZ_E2E_KEY');
      const api = await apiSession(request, account);
      await apiCreateCareNote(api, circleId, body);
      try {
        await openNotes(page, circleId, v.zoom);
        const card = page.locator('li').filter({ hasText: body }).filter({ has: page.getByTestId('note-card-open') }).last();
        await card.getByTestId('note-card-more').click();
        const detail = page.getByRole('dialog').filter({ has: page.getByTestId('note-detail') });
        await expect(detail).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(detail).toHaveCount(0);
        // Focus returned to the control that opened it, which opens it again from the keyboard.
        await expect(card.getByTestId('note-card-more')).toBeFocused();
        await card.getByTestId('note-card-open').focus();
        await page.keyboard.press('Enter');
        await expect(detail).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(card.getByTestId('note-card-open')).toBeFocused();
      } finally {
        deleteNotes(circleId, body);
      }
    });
  });
}

// The view-only member is in notes-redesign-viewonly.spec.ts (a persona is a worker option: top level of its own file).
