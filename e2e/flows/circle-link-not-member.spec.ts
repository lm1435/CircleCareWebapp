import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { test, expect } from '../fixtures';

// A link (email or any URL) to /circles/<id>/... for a circle this account is NOT in lands on the
// circle list with ONE calm notice (twin of mobile). The circle list read must have succeeded and
// not hold the circle; a real circle of the account, or a malformed id, never shows it.
//
// FALSIFY: PW_FALSIFY=circle-link-not-member makes the negative case visit a circle that is NOT in
// the list too, so the "no notice for a real circle" assertion must go red.

const FALSIFY = (process.env.PW_FALSIFY ?? '').split(',').includes('circle-link-not-member');
const NOTICE =
  "That link is for a circle this account isn't in. Sign in with the account that got the email.";

test('a link to a circle this account is not in: the list shows the notice once; Close removes it', async ({
  page,
}) => {
  await page.goto(`/circles/${randomUUID()}/calendar`, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(/\/circles$/, { timeout: 30_000 });
  const notice = page.getByRole('status').filter({ hasText: NOTICE });
  await expect(notice).toBeVisible({ timeout: 20_000 });
  // The circle id is not left in the URL.
  expect(page.url()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

  const axe = await new AxeBuilder({ page })
    .include('[data-testid="circle-link-not-member"]')
    .withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(
    axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 140)).join(' ;; ')}`)
  ).toEqual([]);

  // A reload does not bring it back (the reason was consumed from the history entry).
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(NOTICE)).toHaveCount(0);
});

test('an email link (?src=) to a circle this account is not in shows the same notice', async ({
  page,
}) => {
  await page.goto(`/circles/${randomUUID()}/meds?src=weekly_digest`, {
    waitUntil: 'domcontentloaded',
  });
  await expect(page.getByText(NOTICE)).toBeVisible({ timeout: 30_000 });
});

test('an /open email link naming a circle this account is not in shows the same notice', async ({
  page,
}) => {
  await page.goto(`/open/meds?c=${randomUUID()}&src=coach_meds`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText(NOTICE)).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/circles$/);
});

test('NEGATIVE: a real circle of the account opens normally with no notice', async ({
  page,
  circleId,
}) => {
  await page.goto(FALSIFY ? `/circles/${randomUUID()}/calendar` : `/circles/${circleId}/calendar`, {
    waitUntil: 'domcontentloaded',
  });
  // Settled on the circle's own page (never bounced to the list), then no notice.
  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/calendar`));
  await expect(page.getByText(NOTICE)).toHaveCount(0);
});

test('NEGATIVE: a malformed circle id never shows the notice', async ({ page }) => {
  await page.goto('/circles/not-a-uuid/calendar', { waitUntil: 'domcontentloaded' });
  // The circle layout renders (the backend refuses the id as a normal error); once the network is
  // idle the circle list has answered too, and the app must still be on the link's own route.
  await expect(page.getByRole('link', { name: 'Calendar' }).first()).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/\/circles\/not-a-uuid\/calendar/);
  await expect(page.getByText(NOTICE)).toHaveCount(0);
});
