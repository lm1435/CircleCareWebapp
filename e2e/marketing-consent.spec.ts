import { answerFirstRunQuestion } from './firstRunV2';
import { test, expect } from './fixtures';

// Sign-up marketing-email consent box (1.4.4): shown to people in Europe only, unticked, gates nothing.
// The device signals are the browser context's time zone and locale. Logged out, no backend writes.
//
// Run: cd webapp && npx playwright test e2e/marketing-consent.spec.ts --project=chromium

test.use({ storageState: { cookies: [], origins: [] } });

const LABEL = 'Send me tips on using CircleCare and news about Premium.';

async function openAccountStep(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/signup', { waitUntil: 'domcontentloaded' });
  await answerFirstRunQuestion(page);
  await expect(page.locator('#first_name')).toBeVisible({ timeout: 20_000 });
}

test.describe('European device (Europe/Paris, fr-FR region)', () => {
  test.use({ timezoneId: 'Europe/Paris', locale: 'en-GB', viewport: { width: 390, height: 844 } });

  test('P: one unticked, keyboard-operable checkbox above the create-account buttons; ticking gates nothing', async ({ page }) => {
    await openAccountStep(page);
    const box = page.getByRole('checkbox', { name: LABEL });
    await expect(box).toHaveCount(1);
    await expect(box).not.toBeChecked();
    // Above the provider buttons and the Create account button.
    const boxY = (await page.getByTestId('marketing-consent').boundingBox())!.y;
    expect(boxY).toBeLessThan((await page.getByRole('button', { name: /Continue with Google/ }).boundingBox())!.y);
    expect(boxY).toBeLessThan((await page.getByRole('button', { name: 'Create account' }).boundingBox())!.y);
    // 44px target (the label row), and Space toggles the real input.
    expect((await page.getByTestId('marketing-consent').locator('label').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await box.focus();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
    await page.keyboard.press('Space');
    await expect(box).not.toBeChecked();
    // Optional: Terms is still the only gate.
    await expect(page.getByRole('button', { name: /Continue with Google/ })).toBeDisabled();
    await page.getByRole('checkbox', { name: /^I am 18 or older/ }).check({ force: true });
    await expect(page.getByRole('button', { name: /Continue with Google/ })).toBeEnabled();
  });

  test('P: fine at 200% zoom on a phone width (no sideways scroll, box inside the viewport)', async ({ page }) => {
    await page.setViewportSize({ width: 195, height: 422 }); // 390x844 at 200%
    await openAccountStep(page);
    const row = page.getByTestId('marketing-consent');
    await expect(row).toBeVisible();
    const b = (await row.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(195 + 1);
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

  test('N: nothing renders on the sign-up page', async ({ page }) => {
    await openAccountStep(page);
    await expect(page.getByRole('checkbox', { name: LABEL })).toHaveCount(0);
    await expect(page.getByTestId('marketing-consent')).toHaveCount(0);
  });
});

test.describe('mixed signals', () => {
  test.use({ timezoneId: 'America/Denver', locale: 'fr-FR', viewport: { width: 390, height: 844 } });
  test('P: a US zone with a French region counts as Europe (label in French)', async ({ page }) => {
    await openAccountStep(page);
    await expect(page.getByTestId('marketing-consent')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^Envoyez-moi des conseils/ })).not.toBeChecked();
  });
});
