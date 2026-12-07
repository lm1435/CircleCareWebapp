import { test, expect } from '../fixtures';

// 1.4.6 scroll rule (READ-ONLY): the page header (title, subtitle, Replay page tips, Schedule / Shifts)
// scrolls away; ONE slim bar (Day / Week / Month, date range with arrows, Today) stays pinned under the
// 60px app header. Web has no text-size setting, so the mobile large-text Agenda has no web twin.
// NOT RUN YET: written for the lead to run.

const APP_HEADER = 60;

async function openCalendar(page: import('@playwright/test').Page, circleId: string, view?: 'Day' | 'Month') {
  await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('calendar-slim-bar')).toBeVisible({ timeout: 20_000 });
  if (view) await page.getByRole('tab', { name: view }).click();
}

for (const view of [undefined, 'Day', 'Month'] as const) {
  test(`slim bar stays pinned under the app header after the page scrolls (${view ?? 'Week'})`, async ({ page, circleId }) => {
    // A short viewport makes any view scroll.
    await page.setViewportSize({ width: 390, height: 500 });
    await openCalendar(page, circleId, view);
    const bar = page.getByTestId('calendar-slim-bar');
    const title = page.getByRole('heading', { level: 1, name: 'Calendar' });
    await expect(title).toBeInViewport();

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(300);

    // POSITIVE: the bar is still on screen, right under the app header.
    await expect(bar).toBeInViewport();
    const top = (await bar.boundingBox())?.y ?? -1;
    expect(Math.abs(top - APP_HEADER)).toBeLessThanOrEqual(2);
    // NEGATIVE: the masthead title has scrolled away.
    await expect(title).not.toBeInViewport();
    // The bar still works while scrolled: Today is present and clickable.
    await expect(bar.getByRole('button', { name: 'Today' })).toBeVisible();
  });
}

test('Day has ONE set of prev / next / Today, in the bar', async ({ page, circleId }) => {
  await openCalendar(page, circleId, 'Day');
  await expect(page.getByRole('button', { name: 'Next day', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Today' })).toHaveCount(1);
  await expect(page.getByTestId('calendar-slim-bar').getByRole('button', { name: 'Next day' })).toBeVisible();
});

test('Week head (day headers) pins BELOW the bar, not under it', async ({ page, circleId }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await openCalendar(page, circleId);
  const head = page.getByTestId('week-pinned-head');
  test.skip((await head.count()) === 0, 'empty week: no grid to pin');
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(300);
  const bar = await page.getByTestId('calendar-slim-bar').boundingBox();
  const headBox = await head.boundingBox();
  expect(headBox!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height - 2);
});
