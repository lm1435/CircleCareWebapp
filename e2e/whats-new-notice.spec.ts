import { test, expect } from './fixtures';
import { checkA11y } from './helpers';

// THE 1.4.6 WHAT'S NEW NOTE (components/WhatsNewNotice.tsx), the web twin of mobile's WhatsNewModal.
//
// Shown once per account on this browser, never to an account under 7 days old. The fixtures keep it OFF in every
// context (`cc:whats-new:force` = 'off', like tips), and e2e accounts are created per run, so this spec turns the
// override off for its page and makes the account look established by patching `created_at` on GET /api/users/me.
//
// Run: cd webapp && npx playwright test e2e/whats-new-notice.spec.ts --project=chromium

const DAY_MS = 24 * 60 * 60 * 1000;

async function armNotice(page: import('@playwright/test').Page, accountAgeDays: number): Promise<void> {
  await page.addInitScript(() => window.localStorage.removeItem('cc:whats-new:force'));
  await page.route('**/api/users/me', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = await response.json();
    const created_at = new Date(Date.now() - accountAgeDays * DAY_MS).toISOString();
    const patched = body?.data ? { ...body, data: { ...body.data, created_at } } : { ...body, created_at };
    return route.fulfill({ response, json: patched });
  });
}

test.describe("What's New 1.4.6 note", () => {
  test('P: an established account sees it once; Got it closes it and a reload does not bring it back', async ({ page }) => {
    await armNotice(page, 400);
    await page.goto('/');
    const note = page.getByTestId('whats-new-notice');
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect(note.getByText('Edit all times in one place')).toBeVisible();
    await expect(note.getByText('Dose changes in the doctor report')).toBeVisible();
    await expect(note.getByText('Switch vitals faster')).toBeVisible();
    await expect(page.getByTestId('whats-new-privacy-link')).toHaveAttribute('href', /circlecare\.app\/(\w+(-\w+)?\/)?privacy$/);
    await checkA11y(page, '/', test.info());
    await page.getByRole('button', { name: 'Got it' }).click();
    await expect(note).toBeHidden();
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('whats-new-notice')).toHaveCount(0);
  });

  test('N: an account under 7 days old never sees it', async ({ page }) => {
    await armNotice(page, 3);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('whats-new-notice')).toHaveCount(0);
  });

  test('N: with the e2e override on (the default in every spec) it never appears', async ({ page }) => {
    await page.route('**/api/users/me', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const body = await response.json();
      const created_at = new Date(Date.now() - 400 * DAY_MS).toISOString();
      return route.fulfill({ response, json: body?.data ? { ...body, data: { ...body.data, created_at } } : { ...body, created_at } });
    });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('whats-new-notice')).toHaveCount(0);
  });
});
