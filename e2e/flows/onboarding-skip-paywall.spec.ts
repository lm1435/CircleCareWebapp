import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { dbQuery, sqlStr } from '../unhappy';
import { createAccount, runScopedEmail, ACCOUNT_PASSWORD } from '../isolation';
import { cookieLogin, uniq } from '../unhappy/auth-invites/_helpers';
import { completeFirstItem, startFirstCircle } from '../firstRunV2';

// Onboarding 1.3.1 section 7, the NO-FIRST-MED path: a free owner who creates their first
// circle and does NOT save a first MEDICATION (1.4.4: the first item is required, so now a task or an
// appointment instead of a med; before, Skip / the x) is shown the paywall ONCE, the next time Today is on screen
// (paywall_shown trigger 'onboarding'). Every exit lands on Today and it never comes back.
// Real backend, no stubs. Mobile twin: mobile/.maestro/parity/onboarding/.

const SEEN_KEY = 'cc:onboardingPaywallSeen';
const PENDING_KEY = 'cc:onboardingPaywallPending';

interface Acct {
  email: string;
  password: string;
  userId: string;
}
async function freeAccount(prefix: string): Promise<Acct> {
  const email = runScopedEmail(uniq(prefix));
  const userId = await createAccount(email, 'free');
  return { email, password: ACCOUNT_PASSWORD, userId };
}

function trackPaths(page: Page): string[] {
  const seen: string[] = [];
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) seen.push(new URL(f.url()).pathname);
  });
  return seen;
}

/** First run v2: Start -> the one question -> the circle forms -> the first-item form is open. */
async function createFirstCircle(page: Page, recipient: string): Promise<string> {
  return startFirstCircle(page, recipient);
}

const offerHeading = (page: Page) => page.getByText('Share the care with everyone who helps.');
const ls = (page: Page, key: string) => page.evaluate((k) => window.localStorage.getItem(k), key);

test.describe('onboarding paywall: no first med (web)', () => {
  test.setTimeout(90_000);

  // 2026-11-28: the first item is REQUIRED. There is no x, no Skip and no Escape on the first-item form, so there is
  // no "no first med" exit to this paywall any more; what is left to pin is that the form really has none and that
  // the paywall stays OWED (not asked, nothing written) until the first item is saved
  // (flows/first-item-required.spec.ts owns the rest of the required run; the paywall after saving is
  // onboarding-paywall.spec.ts / first-run-paywall-variant.spec.ts).
  test('NEGATIVE the first-item form has no x and no Skip: the paywall is owed, not asked, and nothing is saved', async ({
    page,
    context,
    baseURL,
  }) => {
    const a = await freeAccount('obsx');
    await cookieLogin(context, a, baseURL);
    const paths = trackPaths(page);
    const circleId = await createFirstCircle(page, uniq('ObX'));
    // Owed from creation, not yet asked.
    expect(await ls(page, `${PENDING_KEY}:${a.userId}`)).not.toBeNull();
    expect(await ls(page, `${SEEN_KEY}:${a.userId}`)).toBeNull();

    await expect(page.getByRole('dialog').last().getByRole('button', { name: 'Close event form' })).toHaveCount(0);
    await expect(page.getByTestId('first-run-skip')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId('first-run-form-heading')).toBeVisible();
    expect(paths).not.toContain('/upgrade');
    expect(await ls(page, `${SEEN_KEY}:${a.userId}`)).toBeNull();
    expect(await ls(page, `${PENDING_KEY}:${a.userId}`)).not.toBeNull();
    expect(
      dbQuery(`select 1 from calendar_events where circle_id = ${sqlStr(circleId)}::uuid`)
    ).toHaveLength(0);
  });

  test('POSITIVE saving the first item (a task) is the way out: the paywall once, Continue free lands on Today, a reload never asks again', async ({
    page,
    context,
    baseURL,
  }) => {
    const a = await freeAccount('obsform');
    await cookieLogin(context, a, baseURL);
    const paths = trackPaths(page);
    await createFirstCircle(page, uniq('ObForm'));
    await completeFirstItem(page);
    await page.waitForURL(/\/upgrade$/, { timeout: 30_000 });
    await expect(offerHeading(page)).toBeVisible();
    expect(await ls(page, `${SEEN_KEY}:${a.userId}`)).toBe('1');
    expect(await ls(page, `${PENDING_KEY}:${a.userId}`)).toBeNull();
    await page.getByRole('button', { name: /Continue with free plan/ }).click();
    await page.waitForURL(/\/circles\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    expect(paths.filter((p) => p === '/upgrade')).toHaveLength(1);
    await expect(offerHeading(page)).toHaveCount(0);
  });
  // First run v2: the v1 chooser's other actions (an appointment, someone to help, Emergency info) are
  // gone; the type switch on the first-item form replaces them (first-run-v2.spec.ts).
});
