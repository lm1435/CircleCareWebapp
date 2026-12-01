import { test, expect, uniqueLabel } from '../fixtures';
import { openNoteComposer, openNoteDetail, openNoteDetails, startNoteEdit } from '../helpers';

// Daily Care Notes write flow: compose a note (body + mood chip + category
// chip) on the Notes page → verify it appears in Today with its pills → edit
// the body inline → delete it (cleanup) and verify it is gone. Run-unique
// body text; self-cleaning; PHI-safe (synthetic content only).

const RE_ESCAPE = /[.*+?^${}()|[\]\\]/g;
function escapeRe(value: string): string {
  return value.replace(RE_ESCAPE, '\\$&');
}

test('compose, edit, and delete a daily care note', async ({ page, circleId }) => {
  const body = uniqueLabel('Note');
  const editedBody = `${body} edited`;

  await page.goto(`/circles/${circleId}/notes`, { waitUntil: 'domcontentloaded' });
  // `exact` because a substring match also hits the empty state's "No notes
  // yet" heading, which is on screen for a circle with no notes yet and trips
  // strict mode.
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible({
    timeout: 20_000,
  });

  // --- Compose: body + mood + one category, then post. The New note form is a dialog (entry line under the
  // title); mood and category live in its "What kind of day?" row.
  const composer = await openNoteComposer(page);
  await composer.fill(body);
  await openNoteDetails(page);
  // Mood is a ChipSelect — single-select, so it's role="radio" (aria-checked).
  // Category stays a plain aria-pressed button (multi-select, NoteFormModal.tsx).
  await page.getByRole('radio', { name: 'Good day' }).click();
  await page.getByRole('button', { name: 'Meal' }).click();
  await expect(page.getByTestId('note-details-value')).toHaveText('Good day · Meal');
  const postBtn = page.getByRole('button', { name: 'Post', exact: true });
  await expect(postBtn).toBeEnabled();
  await postBtn.click();

  // Entry appears (optimistic + server-confirmed) with its display pills.
  const entry = page.getByText(new RegExp(escapeRe(body))).first();
  await expect(entry).toBeVisible({ timeout: 20_000 });

  // Reload: persisted server-side, still under Today with pills.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText(new RegExp(escapeRe(body))).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText('Good day').first()).toBeVisible();
  await expect(page.getByText('Meal').first()).toBeVisible();

  // --- Edit from the detail: the card opens it, Edit is its right-hand action, the Edit note form opens
  // pre-filled and Save note stays off until something changes.
  const editField = await startNoteEdit(page, new RegExp(escapeRe(body)));
  await expect(page.getByRole('dialog', { name: 'Edit note' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeDisabled();
  await editField.fill(editedBody);
  await page.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(page.getByText(new RegExp(escapeRe(editedBody))).first()).toBeVisible({
    timeout: 20_000,
  });

  // --- Delete (cleanup) with confirm; verify gone after reload.
  const detail = await openNoteDetail(page, new RegExp(escapeRe(editedBody)));
  await detail.getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText(new RegExp(escapeRe(editedBody)))).toHaveCount(0, {
    timeout: 20_000,
  });
  // After the reload, ABSENCE is only evidence once the page has demonstrably
  // loaded its notes: a page still skeleton-loading, stuck on the error state,
  // or never mounted "has no such text" too. So first require a positive
  // loaded signal — the notes GET for this circle returned 200, the masthead
  // and composer rendered, the loading list is gone, and the list itself
  // rendered (a day section with rows, or the empty state).
  const notesFetched = page.waitForResponse(
    (r) =>
      r.request().method() === 'GET' &&
      new URL(r.url()).pathname === `/api/circles/${circleId}/care-notes`,
    { timeout: 20_000 }
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  expect((await notesFetched).status(), 'GET care-notes after reload').toBe(200);
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId('note-entry-line')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('ul[aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
  await expect(
    page
      .locator('section[aria-label] li')
      .or(page.getByRole('heading', { name: 'No notes yet' }))
      .first(),
    'the notes list (or its empty state) rendered after the reload'
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(new RegExp(escapeRe(editedBody)))).toHaveCount(0);
});
