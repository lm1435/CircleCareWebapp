import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { checkA11y } from '../helpers';
import { cookieLogin, createScopedAccount } from '../unhappy/auth-invites/_helpers';

// ===========================================================================
// DESIGN FIX PASS 1.4.4 (docs/plans/design-fix-pass-1-4-4.md, workstream C): empty states carry a
// next step. NOT RUN by the author (the owner runs Playwright):
//   npx playwright test e2e/flows/design-fix-empty-states.spec.ts --project=chromium
//
//   P3 an account with no pending invitations sees "Enter an invite code"; it opens the Join a circle
//      dialog (the same one the circle picker uses) and the dialog closes again.
//   N  an account WITH a pending invitation sees the list and no such button.
//   P5 the empty inbox keeps its two links: "See older in Activity" and "Notification settings".
//   N  no horizontal scroll at phone width on the empty pending-invitations page.
// ===========================================================================

test.describe('pending invitations: empty state', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('P3: "Enter an invite code" opens the Join a circle dialog and it can be closed', async ({
    page,
    context,
    baseURL,
  }, testInfo) => {
    const account = await createScopedAccount('empty-invites');
    await cookieLogin(context, account, baseURL);
    await page.goto('/invites', { waitUntil: 'domcontentloaded' });

    await expect(page.getByTestId('pending-invites-start-here')).toBeVisible({ timeout: 20_000 });
    const enter = page.getByRole('button', { name: 'Enter an invite code' });
    await expect(enter).toBeVisible();
    // The help link stays next to it.
    await expect(page.getByTestId('how-does-this-work-join-a-circle')).toBeVisible();
    await checkA11y(page, '/invites (empty)', testInfo);

    await enter.click();
    const dialog = page.getByRole('dialog', { name: 'Join a circle' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(dialog).toBeHidden();
    await expect(enter).toBeVisible();
  });

  test.describe('phone width', () => {
    test.use({ viewport: { width: 375, height: 740 } });

    test('N: the empty page does not scroll sideways and the button is a 44px target', async ({
      page,
      context,
      baseURL,
    }) => {
      const account = await createScopedAccount('empty-invites-phone');
      await cookieLogin(context, account, baseURL);
      await page.goto('/invites', { waitUntil: 'domcontentloaded' });
      const enter = page.getByRole('button', { name: 'Enter an invite code' });
      await expect(enter).toBeVisible({ timeout: 20_000 });
      const box = await enter.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
});

async function stubEmptyInbox(page: Page): Promise<void> {
  // Regex, not a glob: '**/api/inbox**' would also swallow Vite's /src/api/inbox.ts module.
  await page.route(/\/api\/inbox(\/|\?|$)/, async (route) => {
    if (route.request().url().includes('/unread-count')) {
      return route.fulfill({ json: { success: true, data: { unread_count: 0 } } });
    }
    return route.fulfill({ json: { success: true, data: { items: [], unread_count: 0 } } });
  });
}

test.describe('notifications inbox: empty state', () => {
  test('P5: the empty inbox shows "See older in Activity" (this circle\'s feed) and "Notification settings"', async ({
    page,
    circleId,
  }, testInfo) => {
    await stubEmptyInbox(page);
    await page.goto('/notifications', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('inbox-empty')).toBeVisible({ timeout: 20_000 });

    const older = page.getByTestId('inbox-see-older');
    await expect(older).toHaveText(/See older in Activity/);
    await expect(older).toHaveAttribute('href', new RegExp(`/circles/${circleId}/activity$|/circles$`));
    const settings = page.getByTestId('inbox-settings');
    await expect(settings).toHaveText('Notification settings');
    await expect(settings).toHaveAttribute('href', '/profile');
    await checkA11y(page, '/notifications (empty)', testInfo);

    await settings.click();
    await expect(page).toHaveURL(/\/profile/);
  });

  test('N: the links are absent from the error state (a failed load is not an empty inbox)', async ({ page }) => {
    await page.route(/\/api\/inbox(\/|\?|$)/, (route) => route.fulfill({ status: 500, json: { success: false } }));
    await page.goto('/notifications', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('inbox-error')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('inbox-empty')).toHaveCount(0);
  });
});
