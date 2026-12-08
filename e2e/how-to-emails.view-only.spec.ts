import { test, expect } from './fixtures';
import { patchMe } from './howToEmailsShared';

// The view-only half of how-to-emails.spec.ts. Its own file because `persona` is a worker option and
// Playwright refuses `test.use({ persona })` inside a describe group.

test.use({ persona: 'viewOnlyMember' });

test.describe('How-to emails question: view-only member', () => {
  test('N: never sees the card, even when the account says ask', async ({ page, circleId }) => {
    await patchMe(page, { tips_email_question: 'ask', tips_emails_enabled: false });
    await page.goto(`/circles/${circleId}`);
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('how-to-email-card')).toHaveCount(0);
  });
});
