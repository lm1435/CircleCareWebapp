import { test, expect } from '../fixtures';

// NEGATIVES of the expired-plan state (companion of lapsed-plan.spec.ts; a persona is a worker option, so each persona
// has its own file). A lapsed (free) owner with ONE circle is never asked to choose: applyDowngrade caps it at once.
test.use({ persona: 'freeOwner' });

test('NEGATIVE a free owner with one circle: no banner, no chooser', async ({ page, circleId }) => {
  await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Choose circle' })).toHaveCount(0);
  await expect(page.getByText('Your subscription ended')).toHaveCount(0);
});
