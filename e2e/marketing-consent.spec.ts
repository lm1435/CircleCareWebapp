import { acceptAndUseEmail, answerFirstRunQuestion } from './firstRunV2';
import { test, expect } from './fixtures';

// Sign-up marketing-email consent. 1.4.4 showed a Europe-only box on the account page; 1.4.6 removed it (owner
// 2026-12-05: the account page carries only the REQUIRED boxes; how-to emails are asked later, how-to-emails.spec.ts).
// So: no marketing box anywhere in sign-up, in any region; the required boxes are unticked, keyboard-operable and the
// only gate. The device signals are the browser context's time zone and locale. Logged out, no backend writes.
//
// Run: cd webapp && npx playwright test e2e/marketing-consent.spec.ts --project=chromium

test.use({ storageState: { cookies: [], origins: [] } });

const LABEL = 'Send me how-to emails.';
const MARKETING_NAME = /how-to emails|news about|Envoyez-moi/i;

type Page = import('@playwright/test').Page;

async function openAccountStep(page: Page): Promise<void> {
  await page.goto('/signup', { waitUntil: 'domcontentloaded' });
  await answerFirstRunQuestion(page);
  await expect(page.getByTestId('fr-account-email')).toBeVisible({ timeout: 20_000 });
}

async function expectNoMarketingBox(page: Page): Promise<void> {
  await expect(page.getByRole('checkbox', { name: LABEL })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: MARKETING_NAME })).toHaveCount(0);
  await expect(page.getByTestId('marketing-consent')).toHaveCount(0);
}

test.describe('European device (Europe/Paris, fr-FR region)', () => {
  test.use({ timezoneId: 'Europe/Paris', locale: 'en-GB', viewport: { width: 390, height: 844 } });

  test('P: only the two required boxes, unticked and keyboard-operable, and they are the only gate; N: no marketing box on either page', async ({ page }) => {
    await openAccountStep(page);
    await expectNoMarketingBox(page);
    await expect(page.getByRole('checkbox')).toHaveCount(2);
    const terms = page.getByRole('checkbox', { name: /^I am 18 or older/ });
    const health = page.locator('#healthDataConsent');
    for (const box of [terms, health]) {
      await expect(box).not.toBeChecked();
      await box.focus();
      await page.keyboard.press('Space');
      await expect(box).toBeChecked();
      await page.keyboard.press('Space');
      await expect(box).not.toBeChecked();
    }
    // 44px target (the label row).
    for (const id of ['fr-terms-box', 'fr-health-box']) {
      expect((await page.getByTestId(id).locator('label').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    // Gate: with nothing ticked "Use email instead" says what is missing and stays; still gated with Terms only.
    await page.getByTestId('fr-account-email').click();
    await expect(page.getByTestId('signup-consent-error')).toBeVisible();
    await expect(page.getByTestId('signup-email-form')).toHaveCount(0);
    await terms.check({ force: true });
    await page.getByTestId('fr-account-email').click();
    await expect(page.getByTestId('signup-consent-error')).toBeVisible();
    await expect(page.getByTestId('signup-email-form')).toHaveCount(0);
    await acceptAndUseEmail(page);
    await expectNoMarketingBox(page);
  });

  test('P: fine at 200% zoom on a phone width (no sideways scroll, boxes inside the viewport)', async ({ page }) => {
    await page.setViewportSize({ width: 195, height: 422 }); // 390x844 at 200%
    await openAccountStep(page);
    for (const id of ['fr-terms-box', 'fr-health-box']) {
      const row = page.getByTestId(id);
      await expect(row).toBeVisible();
      const b = (await row.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(195 + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });

  test('N: the sign-in page never shows it', async ({ page }) => {
    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('form button[type="submit"]')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('checkbox', { name: LABEL })).toHaveCount(0);
  });
});

test.describe('US device (America/Denver, en-US)', () => {
  test.use({ timezoneId: 'America/Denver', locale: 'en-US', viewport: { width: 390, height: 844 } });

  test('N: nothing renders on the sign-up page (and no health box outside Europe)', async ({ page }) => {
    await openAccountStep(page);
    await expectNoMarketingBox(page);
    await expect(page.getByRole('checkbox')).toHaveCount(1);
    await expect(page.getByTestId('fr-health-box')).toHaveCount(0);
  });
});

test.describe('mixed signals', () => {
  test.use({ timezoneId: 'America/Denver', locale: 'fr-FR', viewport: { width: 390, height: 844 } });
  test('P: a US zone with a French region counts as Europe (health box, in French, unticked); N: no marketing box', async ({ page }) => {
    await openAccountStep(page);
    await expect(page.getByTestId('fr-health-box')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^Je consens/ })).not.toBeChecked();
    await expectNoMarketingBox(page);
  });
});
