import { test, expect } from '../fixtures';
import { gotoReport } from '../doctorReportShared';

test.use({ persona: 'freeMember' });

test.describe('Report for the doctor: free member', () => {
  test('N2: a free-circle member gets the owner-only notice, with no Upgrade action', async ({ page, circleId }) => {
    await gotoReport(page, circleId, 'today');
    await page.getByRole('button', { name: 'Vitals readings and trends, Premium, locked' }).click();
    await expect(page.getByText(/Only .*, the circle owner, can upgrade\./)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Upgrade' })).toHaveCount(0);
  });
});
