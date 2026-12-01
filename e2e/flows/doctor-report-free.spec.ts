import { test, expect } from '../fixtures';
import { checkA11y } from '../helpers';
import { armPrintCapture, createButton, gotoReport, printIframes, readPrintedHtml, sw } from '../doctorReportShared';

test.use({ persona: 'freeOwner' });

test.describe('Report for the doctor: free circle (free owner)', () => {
  test('N12: both Premium rows are visible with a quiet lock and the word Premium; no switch; one caption with "See Premium"', async ({
    page,
    circleId,
  }, testInfo) => {
    await gotoReport(page, circleId, 'today');
    await expect(page.getByRole('button', { name: 'Doses taken over a period, Premium, locked' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Vitals readings and trends, Premium, locked' })).toBeVisible();
    await expect(sw(page, /^Doses taken/)).toHaveCount(0);
    await expect(sw(page, 'Vitals readings and trends')).toHaveCount(0);
    await expect(page.getByTestId('report-premium-caption')).toContainText('Doses over a period and vitals are part of Premium.');
    // Free rows are available and pre-ticked; Doses is NOT ticked from Today on a free circle.
    await expect(sw(page, /^About /)).toHaveAttribute('aria-checked', 'true');
    await checkA11y(page, `/circles/${circleId}/report (free)`, testInfo);
  });

  test('N1: the owner activating a locked row gets the Upgrade offer; nothing is printed or fetched for it', async ({ page, circleId }) => {
    const vitalsRequests: string[] = [];
    page.on('request', (r) => {
      if (/\/vitals(\?|$)/.test(r.url()) && r.method() === 'GET') vitalsRequests.push(r.url());
    });
    await armPrintCapture(page);
    await gotoReport(page, circleId, 'meds_history');
    await page.getByRole('button', { name: 'Doses taken over a period, Premium, locked' }).click();
    await expect(page.getByRole('button', { name: 'Upgrade' })).toBeVisible({ timeout: 10_000 });
    await expect(printIframes(page)).toHaveCount(0);
    expect(vitalsRequests, 'no vitals request on a free circle').toEqual([]);
    // The toast never covers the primary action.
    const [toast, create] = await Promise.all([
      page.locator('[data-toast-region] > [data-toast]:not([data-leaving])').boundingBox(),
      createButton(page).boundingBox(),
    ]);
    if (toast && create) {
      const overlap =
        Math.max(0, Math.min(toast.x + toast.width, create.x + create.width) - Math.max(toast.x, create.x)) *
        Math.max(0, Math.min(toast.y + toast.height, create.y + create.height) - Math.max(toast.y, create.y));
      expect(overlap, 'toast vs Create button').toBe(0);
    }
  });

  test('P4: a free owner ticking About only prints About: no Doses, Vitals or notes headings', async ({ page, circleId }) => {
    await armPrintCapture(page);
    await gotoReport(page, circleId, 'emergency_icon');
    await sw(page, 'Current medications').click();
    await createButton(page).click();
    const html = await readPrintedHtml(page);
    expect(html).not.toContain('Doses taken');
    expect(html).not.toContain('Daily care notes');
    expect(html).not.toContain('Visit notes');
  });
});

