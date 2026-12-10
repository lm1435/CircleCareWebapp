import { test, expect } from '../fixtures';
import { cookieLogin, createScopedAccount } from '../unhappy/auth-invites/_helpers';

// Email deep links on the web: https://my.circlecare.app/open/<target>?c=<circleId>&src=<tag>
// (for people without the app; with the app installed the OS claims these URLs). The destination never carries
// `src`; a circle that is not the viewer's, a missing or malformed `c` never reaches any circle's data.

const OTHER_CIRCLE = '00000000-0000-4000-8000-00000000c1c1';

test.describe('open link: signed in', () => {
  test('P: /open/meds?c=<mine>&src=... lands on Meds of that circle and drops the src tag from the URL', async ({
    page,
    circleId,
  }) => {
    await page.goto(`/open/meds?c=${circleId}&src=weekly_digest`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/meds$`), { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('P: /open/history opens the History tab of Meds', async ({ page, circleId }) => {
    await page.goto(`/open/history?c=${circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/meds\\?tab=history`), { timeout: 30_000 });
    await expect(page.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
  });

  test('P: /open/report opens the Report for the doctor page', async ({ page, circleId }) => {
    await page.goto(`/open/report?c=${circleId}&src=trial_reminder`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/report\\?from=today`), { timeout: 30_000 });
    await expect(page.getByTestId('doctor-report-page')).toBeVisible({ timeout: 25_000 });
  });

  for (const target of ['vitals', 'calendar', 'tasks', 'notes', 'emergency', 'documents', 'members', 'activity']) {
    test(`P: /open/${target} lands on /circles/<mine>/${target}`, async ({ page, circleId }) => {
      await page.goto(`/open/${target}?c=${circleId}&src=welcome`, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/${target}$`), { timeout: 30_000 });
    });
  }

  test('P: an unknown target is that circle\'s Today', async ({ page, circleId }) => {
    await page.goto(`/open/nonsense?c=${circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}$`), { timeout: 30_000 });
  });

  test('N: a circle that is not the viewer\'s never opens (circle list, not that circle)', async ({ page, circleId }) => {
    await page.goto(`/open/meds?c=${OTHER_CIRCLE}&src=x`, { waitUntil: 'domcontentloaded' });
    // The list may auto-open the viewer's own single circle; never the one in the link, never its Meds.
    await expect(page).toHaveURL(new RegExp(`/circles(/${circleId})?$`), { timeout: 30_000 });
    expect(page.url()).not.toContain(OTHER_CIRCLE);
  });

  test('N: a missing or malformed c never builds a circle path from the link', async ({ page, circleId }) => {
    for (const search of ['?src=x', '?c=..%2F..%2Fadmin&src=x', '?c=a%2Fb']) {
      await page.goto(`/open/vitals${search}`, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(new RegExp(`/circles(/${circleId})?$`), { timeout: 30_000 });
      expect(page.url()).not.toMatch(/admin|a\/b|vitals/);
    }
  });

  test('P: /open/new-circle opens the Create circle form on the circle list', async ({ page }) => {
    await page.goto('/open/new-circle?src=welcome', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/circles$/, { timeout: 30_000 });
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 });
  });

  // 1.4.6: Create circle is for a SECOND circle. With none, the same link is the first run.
  test('N: /open/new-circle with no circle asks the first-run question, no Create circle form', async ({ browser, baseURL }) => {
    const person = await createScopedAccount('openlink-none');
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    await cookieLogin(context, person, baseURL);
    const page = await context.newPage();
    await page.goto(`${baseURL}/open/new-circle?src=welcome`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await context.close();
  });
});

test.describe('open link: signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('P: goes to sign-in, then returns to the target of the SAME link', async ({ page, circleId, account }) => {
    await page.goto(`/open/vitals?c=${circleId}&src=weekly_digest`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 });
    await page.getByLabel(/^Email/).fill(account.email);
    await page.getByLabel(/^Password/).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/vitals$`), { timeout: 30_000 });
  });

  test('N: signed out, no circle page is shown before signing in', async ({ page, circleId }) => {
    await page.goto(`/open/meds?c=${circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 });
    expect(page.url()).not.toContain(circleId);
  });
});
