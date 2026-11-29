import { test, expect } from '../fixtures';

// NEGATIVES of the expired-plan state (companion of lapsed-plan.spec.ts; a persona is a worker option, so each persona
// has its own file). An active subscriber never sees the banner.
test.use({ persona: 'premiumOwner' });

test('NEGATIVE an active subscriber: no banner, no chooser', async ({ page, circleId }) => {
  await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Choose circle' })).toHaveCount(0);
  await expect(page.getByText('Your subscription ended')).toHaveCount(0);
});
