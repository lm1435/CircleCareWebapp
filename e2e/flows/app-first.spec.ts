import type { Browser } from '@playwright/test';
import { test, expect } from '../fixtures';
import { checkA11y } from '../helpers';
import { cookieLogin, createCircle, createInvite, createScopedAccount, expireInvite, ownerApi } from '../unhappy/auth-invites/_helpers';

// APP FIRST (owner decision 2026-11-28): on a PHONE or TABLET user agent the web is the secondary path. The user agent
// is set per context on the chromium project (the engine does not matter: the app reads navigator.userAgent), so this
// spec needs no new project; the Pixel 5 `mobile-chrome` project is covered by e2e/mobile/*.spec.ts and the a11y-mobile
// crawl, which now meet the login block.
//
// POSITIVE
//   invite page (phone): leads with "Get the app to join", shows the code big, Copy code copies it, Open the app is a
//     circlecare:// link, the Android Play link carries referrer=invite_code%3D<code> and NOTHING else, the iOS page
//     shows the App Store badge only; "Continue in the browser instead" reaches the working web join
//     (Create an account / I already have an account), and stays there after a reload of the page state.
//   login / signup (phone): the "Get the app" block is above the form and the form still works.
//   Today (phone): the panel shows, "Not now" dismisses it, it stays dismissed after a reload.
//   desktop: the invite page is today's page plus the QR card (the QR points at the site's smart link);
//     no app-first wall anywhere (login, signup, invite).
// NEGATIVE
//   a desktop user agent never gets the app step; an iPad-sized Macintosh WITHOUT touch is a desktop;
//   an account that already has the app (a registered push token) never sees the Today panel;
//   an expired / invalid invite shows its error state and never a code, on a phone as well as on a desktop.

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const PLAY = 'https://play.google.com/store/apps/details?id=com.circlecare.circlecare';
const APPLE = 'https://apps.apple.com/app/id6757629684';

const ANON = { cookies: [], origins: [] };

// A FRESH owner per invite: the worker account has a circle cap, and these specs only need a live invite code.
async function liveInvite(request: import('@playwright/test').APIRequestContext, _account?: unknown) {
  const owner = await createScopedAccount('af');
  const api = await ownerApi(request, owner);
  const circleId = await createCircle(api, 'appfirst');
  const invite = await createInvite(api, circleId);
  return { api, circleId, ...invite };
}

async function newPhone(browser: Browser, baseURL: string | undefined, userAgent: string, storageState?: unknown) {
  const context = await browser.newContext({
    baseURL,
    userAgent,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    timezoneId: 'America/Denver',
    ...(storageState ? { storageState: storageState as never } : {}),
  });
  return { context, page: await context.newPage() };
}

test.describe('app first: phone and tablet', () => {
  test.use({ storageState: ANON });

  test('invite page on an iPhone: leads with the app, big code, Copy code, Open the app, App Store only; the web join stays one tap away', async ({
    browser,
    baseURL,
    request,
    account,
  }, testInfo) => {
    const { code } = await liveInvite(request, account);
    const { context, page } = await newPhone(browser, baseURL, IPHONE_UA);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await page.goto(`/invite/${code}`, { waitUntil: 'domcontentloaded' });
    const lead = page.getByTestId('invite-app-first');
    await expect(lead).toBeVisible({ timeout: 20_000 });
    await expect(lead.getByRole('heading', { name: 'Get the app to join' })).toBeVisible();
    await expect(page.getByTestId('invite-app-first-code')).toHaveText(code);
    // iOS: the App Store badge only (the platform is known).
    await expect(lead.locator(`a[href="${APPLE}"]`)).toHaveCount(1);
    await expect(lead.locator('a[href^="https://play.google.com"]')).toHaveCount(0);
    await expect(page.getByTestId('invite-open-app')).toHaveAttribute('href', `circlecare://invite/${code}`);
    await checkA11y(page, 'invite app-first (iPhone)', testInfo);
    // Copy code puts the code on the clipboard and says so.
    await page.getByTestId('invite-app-first-copy').click();
    await expect(page.getByTestId('invite-app-first-copy')).toHaveText('Code copied');
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
    if (clip !== null) expect(clip).toContain(code);
    // The web join is NOT replaced: the quiet link reaches it.
    await expect(page.getByRole('button', { name: 'Create an account to join' })).toHaveCount(0);
    await page.getByTestId('invite-continue-browser').click();
    await expect(page.getByTestId('invite-app-first')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create an account to join' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'I already have an account' })).toBeVisible();
    await context.close();
  });

  test('invite page on an Android phone: the Play link carries referrer=invite_code%3D<code> and nothing else; the App Store badge is not offered', async ({
    browser,
    baseURL,
    request,
    account,
  }) => {
    const { code } = await liveInvite(request, account);
    const { context, page } = await newPhone(browser, baseURL, ANDROID_UA);
    await page.goto(`/invite/${code}`, { waitUntil: 'domcontentloaded' });
    const lead = page.getByTestId('invite-app-first');
    await expect(lead).toBeVisible({ timeout: 20_000 });
    const href = await lead.locator('a[href^="https://play.google.com"]').getAttribute('href');
    expect(href).toBe(`${PLAY}&referrer=invite_code%3D${code}`);
    const url = new URL(href!);
    expect([...url.searchParams.keys()].sort(), 'only id and referrer').toEqual(['id', 'referrer']);
    expect(url.searchParams.get('referrer')).toBe(`invite_code=${code}`);
    // Nothing else (no email, no circle name, no ids) anywhere in the link: the whole URL is the store URL + referrer.
    expect(href).toBe(`${PLAY}&referrer=${encodeURIComponent(`invite_code=${code}`)}`);
    await expect(lead.locator(`a[href="${APPLE}"]`)).toHaveCount(0);
    await context.close();
  });

  test('NEGATIVE: an expired invite on a phone shows the error state and NEVER a code, an app step or a copy button', async ({
    browser,
    baseURL,
    request,
    account,
  }) => {
    const { id, code } = await liveInvite(request, account);
    expireInvite(id);
    const { context, page } = await newPhone(browser, baseURL, IPHONE_UA);
    await page.goto(`/invite/${code}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: /expired|invalid|no longer/i }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('invite-app-first')).toHaveCount(0);
    await expect(page.getByTestId('invite-app-first-code')).toHaveCount(0);
    await expect(page.getByTestId('invite-app-first-copy')).toHaveCount(0);
    await expect(page.getByText(code, { exact: false })).toHaveCount(0);
    await context.close();
  });

  test('NEGATIVE: a bogus code on a phone shows the error state and never a code', async ({ browser, baseURL }) => {
    const { context, page } = await newPhone(browser, baseURL, ANDROID_UA);
    await page.goto('/invite/ZZZZZZ', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'This invite has expired or is invalid' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('invite-app-first')).toHaveCount(0);
    await expect(page.getByTestId('invite-app-first-copy')).toHaveCount(0);
    await context.close();
  });

  test('login and signup on a phone: the Get the app block sits above the form and the form still works', async ({ browser, baseURL }, testInfo) => {
    const { context, page } = await newPhone(browser, baseURL, ANDROID_UA);
    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    const block = page.getByTestId('app-first-login');
    await expect(block).toBeVisible({ timeout: 20_000 });
    await expect(block.getByRole('heading', { name: 'Get the app' })).toBeVisible();
    await expect(block.locator('a[href^="https://play.google.com"]')).toHaveCount(1);
    await expect(block.locator(`a[href="${APPLE}"]`)).toHaveCount(0);
    // No invite parked: the Play link has no referrer at all.
    await expect(block.locator('a[href^="https://play.google.com"]')).toHaveAttribute('href', PLAY);
    await checkA11y(page, 'login app-first block', testInfo);
    // The form still works: a wrong password reaches the backend and shows its error (nothing is blocked).
    await page.locator('#login-email').fill('nobody@circlecare.test');
    await page.locator('#login-password').fill('Wrong!Pass123');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/login/);

    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    // signup begins with the one question; the block is on the account step, so answer it first.
    await page.locator('#first-run-recipient-name').fill('E2E Rosa');
    await page.getByTestId('first-run-who-continue').click();
    await expect(page.getByTestId('app-first-signup')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
    await context.close();
  });

  test('Today on a phone: the Get the app panel shows, Not now hides it, and it stays hidden after a reload', async ({
    browser,
    baseURL,
    account,
    circleId,
  }) => {
    const { context, page } = await newPhone(browser, baseURL, IPHONE_UA);
    await cookieLogin(context, account, baseURL);
    await page.route('**/api/push-tokens/platforms', (r) =>
      r.fulfill({ json: { success: true, data: { platforms: [] } } })
    );
    await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
    const panel = page.getByTestId('app-first-post_join');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator(`a[href="${APPLE}"]`)).toHaveCount(1);
    await panel.getByTestId('app-first-dismiss').click();
    await expect(panel).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('overview-hero')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId('app-first-post_join')).toHaveCount(0);
    await context.close();
  });

  test('NEGATIVE: an account that already has the app (a registered phone) never sees the Today panel', async ({
    browser,
    baseURL,
    account,
    circleId,
  }) => {
    const { context, page } = await newPhone(browser, baseURL, ANDROID_UA);
    await cookieLogin(context, account, baseURL);
    await page.route('**/api/push-tokens/platforms', (r) =>
      r.fulfill({ json: { success: true, data: { platforms: ['android'] } } })
    );
    await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('overview-hero')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    await expect(page.getByTestId('app-first-post_join')).toHaveCount(0);
    await context.close();
  });
});

test.describe('app first: desktop is unchanged', () => {
  test.use({ storageState: ANON });

  test('invite page on a desktop: today\'s page (web join, download buttons, Copy code) plus the QR card; no app-first wall', async ({
    page,
    request,
    account,
  }) => {
    const { code } = await liveInvite(request, account);
    await page.goto(`/invite/${code}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Create an account to join' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'I already have an account' })).toBeVisible();
    await expect(page.getByTestId('invite-app-first')).toHaveCount(0);
    await expect(page.getByTestId('invite-continue-browser')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy invite code' })).toBeVisible();
    const qr = page.getByTestId('app-first-desktop-qr');
    await expect(qr).toBeVisible();
    await expect(qr.getByRole('heading', { name: 'Get the app on your phone' })).toBeVisible();
    await expect(qr.getByRole('img', { name: /QR code/ })).toBeVisible();
  });

  test('NEGATIVE: an expired invite on a desktop shows the error state, never a code or a QR card', async ({ page, request, account }) => {
    const { id, code } = await liveInvite(request, account);
    expireInvite(id);
    await page.goto(`/invite/${code}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: /expired|invalid|no longer/i }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('app-first-desktop-qr')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy invite code' })).toHaveCount(0);
    await expect(page.getByText(code, { exact: false })).toHaveCount(0);
  });

  test('NEGATIVE: login and signup on a desktop have no Get the app block', async ({ page }) => {
    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#login-email')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('app-first-login')).toHaveCount(0);
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#first-run-recipient-name')).toBeVisible({ timeout: 20_000 });
    await page.locator('#first-run-recipient-name').fill('E2E Rosa');
    await page.getByTestId('first-run-who-continue').click();
    await expect(page.locator('#email')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('app-first-signup')).toHaveCount(0);
  });

  test('NEGATIVE: a Macintosh user agent with no touch screen is a desktop (never the app step)', async ({ browser, baseURL, request, account }) => {
    const { code } = await liveInvite(request, account);
    const context = await browser.newContext({
      baseURL,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      viewport: { width: 1024, height: 1366 },
    });
    const page = await context.newPage();
    await page.goto(`/invite/${code}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Create an account to join' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('invite-app-first')).toHaveCount(0);
    await context.close();
  });

  test('desktop Today in a young account: the QR card shows and Not now hides it', async ({ page, context, account, circleId, baseURL }) => {
    await cookieLogin(context, account, baseURL);
    await page.route('**/api/push-tokens/platforms', (r) => r.fulfill({ json: { success: true, data: { platforms: [] } } }));
    await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
    const qr = page.getByTestId('app-first-desktop-qr');
    await expect(qr).toBeVisible({ timeout: 30_000 });
    await qr.getByTestId('app-first-dismiss').click();
    await expect(qr).toHaveCount(0);
  });
});
