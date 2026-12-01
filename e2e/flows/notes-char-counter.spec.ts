import { test, expect } from '../fixtures';
import { openNoteComposer } from '../helpers';

// Care-note character counter (1.4.4). Hidden until the body is within 200 characters of the 2,000 limit,
// then one muted line under the field ("1,850 of 2,000"); at the limit the same line in a stronger ink.
// Mobile twin: mobile/.maestro/parity/large-text/lt-note-counter.yaml. Nothing is posted: the draft is
// never submitted, so no rows are written.

test.use({ viewport: { width: 390, height: 844 } });

test('the counter is hidden below 1,800, appears at 1,800+, and reads max of max at the limit (phone width)', async ({
  page,
  circleId,
}) => {
  await page.goto(`/circles/${circleId}/notes`, { waitUntil: 'domcontentloaded' });
  const field = await openNoteComposer(page);
  const counter = page.getByTestId('note-form-counter');

  // N: below the threshold nothing is rendered and the field has no description.
  await field.fill('a'.repeat(1799));
  await expect(counter).toHaveCount(0);
  // Only the hint ("Shared with everyone in the circle") describes the field below the threshold.
  await expect(field).toHaveAttribute('aria-describedby', 'note-form-body-hint');

  // P: at 1,800 it appears, under the field, tied to it, and stays inside the phone viewport.
  await field.fill('a'.repeat(1850));
  await expect(counter).toHaveText('1,850 of 2,000');
  await expect(field).toHaveAttribute('aria-describedby', 'note-form-body-hint note-form-counter');
  const box = (await counter.boundingBox())!;
  const fieldBox = (await field.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(390);

  // N: deleting back under 1,800 hides it again.
  await field.fill('a'.repeat(1700));
  await expect(counter).toHaveCount(0);

  // P: at the limit it reads 2,000 of 2,000 and the polite live region carries the one announcement.
  await field.fill('a'.repeat(2000));
  await expect(counter).toHaveText('2,000 of 2,000');
  await expect(page.getByTestId('note-form-limit-announcement')).toHaveText(
    'Note is at the 2,000 character limit'
  );
  await expect(page.getByTestId('note-form-limit-announcement')).toHaveAttribute('aria-live', 'polite');

  // N: the field itself refuses a 2,001st character, so the counter can never say 2,001.
  await field.press('End');
  await field.pressSequentially('b');
  await expect(counter).toHaveText('2,000 of 2,000');
  await expect(field).toHaveValue('a'.repeat(2000));

  // The dialog's pinned footer keeps Post on screen with the counter showing.
  await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeInViewport();
});
