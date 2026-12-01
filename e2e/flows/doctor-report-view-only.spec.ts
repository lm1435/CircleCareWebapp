import { test, expect } from '../fixtures';
import { armPrintCapture, createButton, gotoReport, readPrintedHtml, sw } from '../doctorReportShared';

test.use({ persona: 'viewOnlyMember' });

test.describe('Report for the doctor: view-only member', () => {
  test('P8: a view-only member can create About + Current medications + a notes PDF; Premium rows show the seat notice', async ({
    page,
    circleId,
  }) => {
    await armPrintCapture(page);
    await gotoReport(page, circleId, 'meds_history');
    // N: even from Meds History the Premium Doses row is not ticked for a view-only seat.
    await expect(sw(page, /^Doses taken/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Doses taken over a period, Premium, locked' }).click();
    await expect(page.getByText(/more caregivers than the free plan allows/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Upgrade' })).toHaveCount(0);
    await createButton(page).click();
    await readPrintedHtml(page);
  });
});

