import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';

// "Reminders go to phones with the CircleCare app." + the "Get reminders on your phone" box (owner 2026-12-01).
// The box shows ONLY when the signed-in user is KNOWN to have no phone with the app (GET /push-tokens/platforms
// answered []): the QR on a desktop, the store badges on a phone-width / touch browser. The platforms read is
// stubbed per test so the case is deterministic (the worker account's real push rows are not this spec's subject).
// Nothing is saved: the form is closed without adding. WEB_BATCH_SHOTS=<dir> also saves screenshots.
//
// POSITIVE  desktop + no app: the QR, no badges     phone + no app: the badges, no QR
// NEGATIVE  the user already has the app: no box     the read failed: no box (never a false "no app")

async function stubPlatforms(page: Page, platforms: string[] | 'error'): Promise<void> {
  await page.route('**/api/push-tokens/platforms', (route) =>
    platforms === 'error'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false }) })
      : route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { platforms } }),
        })
  );
}

async function openReminders(page: Page, circleId: string) {
  await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: /'s meds$/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Add medication' }).first().click();
  const form = page.getByRole('dialog', { name: 'New medication' });
  await expect(form).toBeVisible();
  // The everyday form is still the ordinary dialog (the first run is the only screen presentation).
  await expect(page.locator('[data-modal-presentation="dialog"]')).toBeVisible();
  await expect(page.locator('[data-modal-presentation="screen"]')).toHaveCount(0);
  await form.getByRole('checkbox', { name: /Evening$/ }).click();
  await form.getByTestId('reminders-summary-row').click();
  await expect(form.getByText('Reminders go to phones with the CircleCare app.')).toBeVisible();
  await expect(form.getByText(/delivered to the CircleCare mobile app/)).toHaveCount(0);
  return form;
}

test.describe('reminders: get the app box (desktop)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('POSITIVE no app on any phone: the QR (smart link), no store badges', async ({ page, circleId }) => {
    await stubPlatforms(page, []);
    const form = await openReminders(page, circleId);
    const box = form.getByTestId('reminders-app-box');
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute('data-presentation', 'qr');
    await expect(box).toContainText('Get reminders on your phone');
    await expect(box.getByRole('img', { name: 'QR code that opens the CircleCare download page' })).toBeVisible();
    await expect(box.getByRole('link', { name: 'Download on the App Store' })).toHaveCount(0);
    const shots = process.env.WEB_BATCH_SHOTS;
    if (shots) {
      await box.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${shots}/reminders-box-desktop-qr.png` });
    }
  });

  test('NEGATIVE the user already has the app: no box', async ({ page, circleId }) => {
    await stubPlatforms(page, ['ios']);
    const form = await openReminders(page, circleId);
    await expect(form.getByRole('switch', { name: /Enable notifications/ })).toBeVisible();
    await expect(form.getByTestId('reminders-app-box')).toHaveCount(0);
  });

  test('NEGATIVE the platforms read failed: no box (unknown is not "no app")', async ({ page, circleId }) => {
    await stubPlatforms(page, 'error');
    const form = await openReminders(page, circleId);
    await expect(form.getByRole('switch', { name: /Enable notifications/ })).toBeVisible();
    await expect(form.getByTestId('reminders-app-box')).toHaveCount(0);
  });
});

test.describe('reminders: get the app box (phone, touch)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('POSITIVE no app: the store badges, never a QR', async ({ page, circleId }) => {
    await stubPlatforms(page, []);
    const form = await openReminders(page, circleId);
    const box = form.getByTestId('reminders-app-box');
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute('data-presentation', 'badges');
    await expect(box.getByTestId('app-qr')).toHaveCount(0);
    await expect(box.getByRole('link', { name: 'Download on the App Store' })).toBeVisible();
    await expect(box.getByRole('link', { name: 'Get it on Google Play' })).toBeVisible();
    const shots = process.env.WEB_BATCH_SHOTS;
    if (shots) {
      await box.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${shots}/reminders-box-phone-badges.png` });
    }
  });
});
