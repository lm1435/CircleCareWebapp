import { test, expect } from '../fixtures';
import { openNoteDetail } from '../helpers';
import { ensureOwnAuthoredRows } from '../unhappy/access/_helpers';

// The redesigned daily notes, as a VIEW-ONLY member (owner 2026-11-30): they read everything but write
// nothing: no entry line, no add control, no "...", and a note's detail opens read-only (no Edit, no Delete,
// no action row). Companion of notes-redesign.spec.ts (a persona is a worker option, so it has its own file).

test.use({ persona: 'viewOnlyMember' });

test('N: no entry line, no add control, no "..."; the card still opens a read-only detail', async ({
  page,
  personaHandle,
}) => {
  const own = await ensureOwnAuthoredRows(personaHandle);
  await page.goto(`/circles/${personaHandle.circleId}/notes`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText(own.careNoteBody).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('note-entry-line')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New note' })).toHaveCount(0);
  await expect(page.getByTestId('note-card-more')).toHaveCount(0);

  const detail = await openNoteDetail(page, own.careNoteBody);
  await expect(detail.getByTestId('note-detail-body')).toHaveText(own.careNoteBody);
  await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('note-detail-actions')).toHaveCount(0);
});
