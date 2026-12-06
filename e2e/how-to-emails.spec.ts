import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

// 1.4.6 THE EUROPEAN HOW-TO-EMAILS QUESTION (tips/HowToEmailSlot.tsx on Today; Settings > Notifications > How-to emails).
//
// The backend only says `ask` inside Europe, and the e2e account is not European, so this spec patches GET
// /api/users/me (the whats-new-notice.spec.ts pattern) and answers the two writes itself. WRITTEN, NOT RUN in the
// session that added it.
//
// Run: cd webapp && npx playwright test e2e/how-to-emails.spec.ts --project=chromium

type Patch = { tips_email_question?: 'ask' | 'expired' | null; tips_emails_enabled?: boolean };

async function patchMe(page: Page, patch: Patch): Promise<{ posted: string[] }> {
  const seen = { posted: [] as string[] };
  await page.route('**/api/users/me', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = await response.json();
    const patched = body?.data ? { ...body, data: { ...body.data, ...patch } } : { ...body, ...patch };
    return route.fulfill({ response, json: patched });
  });
  await page.route('**/api/users/me/tips-email-question', async (route) => {
    const { action } = route.request().postDataJSON() as { action: string };
    seen.posted.push(action);
    return route.fulfill({
      json: { success: true, data: { recorded: true, tips_email_question: null, tips_emails_enabled: action === 'yes' } },
    });
  });
  await page.route('**/api/users/me/tips-emails', async (route) => {
    const { enabled } = route.request().postDataJSON() as { enabled: boolean };
    return route.fulfill({
      json: { success: true, data: { recorded: true, tips_email_question: null, tips_emails_enabled: enabled } },
    });
  });
  return seen;
}

test.describe('How-to emails question', () => {
  test('P: the card shows for ask; No thanks swaps it for the confirmation line and posts no', async ({ page }) => {
    const seen = await patchMe(page, { tips_email_question: 'ask', tips_emails_enabled: false });
    await page.goto('/');
    const card = page.getByTestId('how-to-email-card');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText('Get how-to emails?')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Yes, email me' })).toBeVisible();
    await card.getByRole('button', { name: 'No thanks' }).click();
    await expect(card).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: 'Okay, no emails. You can change this in Settings.' })).toBeVisible();
    await expect.poll(() => seen.posted).toEqual(expect.arrayContaining(['shown', 'no']));
  });

  test('N: no card when the account has no question (outside Europe or already answered)', async ({ page }) => {
    await patchMe(page, { tips_email_question: null, tips_emails_enabled: false });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('how-to-email-card')).toHaveCount(0);
  });

  test.describe('view-only member', () => {
    test.use({ persona: 'viewOnlyMember' });
    test('N: never sees the card, even when the account says ask', async ({ page, circleId }) => {
      await patchMe(page, { tips_email_question: 'ask', tips_emails_enabled: false });
      await page.goto(`/circles/${circleId}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByTestId('how-to-email-card')).toHaveCount(0);
    });
  });

  test('P: Settings > Notifications > How-to emails toggles on and the row follows', async ({ page }) => {
    await patchMe(page, { tips_email_question: null, tips_emails_enabled: false });
    await page.goto('/profile');
    const row = page.getByTestId('settings-row-howToEmails');
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row.getByTestId('settings-row-value')).toHaveText('Off');
    await row.click();
    await page.getByRole('switch', { name: 'How-to emails' }).click();
    await expect(page.getByRole('switch', { name: 'How-to emails' })).toBeChecked();
  });
});
