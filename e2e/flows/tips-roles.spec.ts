import { test, expect } from '../fixtures';
import { resetTips, waitForGuide, walkGuide } from '../tips';

// TIPS, ROLES: a view-only member sees no tip for a control they cannot use (Taken, New, Add). Own file: a persona is a
// worker option and must be set at the top of the file (see e2e/fixtures.ts). Tips are off by default in the suite;
// this file opts in (`tipsOff: false`).

test.use({ persona: 'viewOnlyMember', tipsOff: false });
test.setTimeout(120_000);

test('NEGATIVE a view-only member sees no tip for what they cannot use: no Taken, no New (menu bar), no Add (Care)', async ({
  page,
  request,
  account,
  circleId,
}) => {
  await resetTips(request, account, true);
  await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await waitForGuide(page, 'today');
  const today = await walkGuide(page);
  expect(today).not.toContain('Taken');
  expect(today).toContain('All of today');
  // Later visit: the menu bar without "New" and without "Ask" (the assistant control is DISABLED for a view-only seat, and
  // a tip never points at a disabled control).
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForGuide(page, 'menu_bar');
  const menu = await walkGuide(page);
  expect(menu).toEqual(['Today', 'Care', 'Health']);
  // Care: no Add.
  await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
  await waitForGuide(page, 'care_nav');
  const care = await walkGuide(page);
  expect(care).not.toContain('Add');
  expect(care.length).toBeGreaterThan(0);
});
