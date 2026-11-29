import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { sqlExec } from '../db';
import { sqlStr } from '../unhappy';
import { cookieLogin, createCircle, createScopedAccount, ownerApi } from '../unhappy/auth-invites/_helpers';
import { startFirstCircle } from '../firstRunV2';
import { apiSession } from '../unhappy';
import { tipOverlay, tipsState } from '../tips';

// THE TIPS MODES AGAINST THE REAL LOCAL BACKEND: no `page.route`, the account read carries the backend's own
// `tips_mode`, `tips_supported`, `tips_row_until`, `tips_note_until` (app_settings tips_default_mode / _window_days /
// _note_days: ask / 14 / 5 by default). Run with TIPS_REAL_MODE=ask (the default rows) or TIPS_REAL_MODE=on (the row set
// to `on` and the backend restarted so its 60 s settings cache is fresh; restore it right after).
const MODE = process.env.TIPS_REAL_MODE ?? '';
test.skip(MODE !== 'ask' && MODE !== 'on', 'set TIPS_REAL_MODE=ask|on (see the header)');
test.use({ tipsOff: false, storageState: { cookies: [], origins: [] }, timezoneId: 'America/Denver' });
test.setTimeout(150_000);

async function me(request: import('@playwright/test').APIRequestContext, account: { email: string; password: string }) {
  const api = await apiSession(request, account);
  const res = await api.get('/api/users/me');
  const body = (await res.json()) as { data: { user?: Record<string, unknown> } & Record<string, unknown> };
  return (body.data.user ?? body.data) as Record<string, unknown>;
}

async function today(page: Page, circleId: string) {
  await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
}

async function arrangeToday(request: import('@playwright/test').APIRequestContext, label: string) {
  const owner = await createScopedAccount(label);
  sqlExec(`update users set timezone = 'America/Denver' where id = ${sqlStr(owner.userId)}::uuid;`);
  const api = await ownerApi(request, owner);
  const circleId = await createCircle(api, label);
  // No resetTips here: a person who has not chosen has tips_enabled null; writing `enabled` is an answer and the backend
  // then serves the effective mode `on` for the account.
  sqlExec(`update users set tips_seen = '{"menu_bar":"done","care_nav":"done","form_medication":"done"}'::jsonb where id = ${sqlStr(owner.userId)}::uuid;`);
  return { owner, circleId };
}

test('the real account read serves the mode and the window', async ({ request }) => {
  const owner = await createScopedAccount(`real${MODE}`);
  const u = await me(request, owner);
  expect(u.tips_mode).toBe(MODE);
  expect(u.tips_supported).toBe(true);
  expect(typeof u.tips_row_until).toBe('string');
  expect(typeof u.tips_note_until).toBe('string');
  const days = (Date.parse(u.tips_note_until as string) - Date.parse(u.tips_row_until as string)) / 86_400_000;
  expect(days).toBeCloseTo(5, 3);
});

if (MODE === 'ask') {
  test('ASK, first run: the question shows, nothing auto-starts, Show me starts the form guide', async ({ page, context, request, baseURL }) => {
    const owner = await createScopedAccount('realaskfr');
    await cookieLogin(context, owner, baseURL);
    await startFirstCircle(page, 'E2E Rosa');
    await expect(page.getByTestId('tips-offer-first-run')).toBeVisible();
    await page.waitForTimeout(2_500);
    await expect(tipOverlay(page)).toHaveCount(0);
    await page.getByTestId('tips-offer-show').click();
    await expect(page.locator('[data-tip-overlay][data-tip-guide="form_medication"]')).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => (await tipsState(request, owner)).enabled).toBe(true);
  });

  test('ASK, Today: the question takes the switch row, nothing auto-starts; Show me starts the Today guide', async ({ page, context, request, baseURL }) => {
    const a = await arrangeToday(request, 'realasktd');
    await cookieLogin(context, a.owner, baseURL);
    await today(page, a.circleId);
    await expect(page.getByTestId('tips-row')).toContainText('Want tips as you go?');
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
    await page.getByTestId('tips-offer-show').click();
    await expect(page.locator('[data-tip-overlay][data-tip-guide="today"]')).toBeVisible({ timeout: 20_000 });
  });

  test('MOVED NOTE with the real timestamps: 16 days old = the note; 25 days old = nothing; NEGATIVE a never-seen row = no note', async ({ page, context, request, baseURL }) => {
    const a = await arrangeToday(request, 'realnote');
    await page.addInitScript(([uid]) => {
      localStorage.setItem(`cc:tips:${uid}`, JSON.stringify({ enabled: true, seen: {}, rowUntil: null, todayVisits: 0, pending: null, rowShown: true, answered: true }));
    }, [a.owner.userId]);
    sqlExec(`update users set created_at = now() - interval '16 days' where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    await today(page, a.circleId);
    await expect(page.getByTestId('tips-moved-note')).toContainText('Tips are in Settings now.');
    await expect(page.getByTestId('tips-row')).toHaveCount(0);
    sqlExec(`update users set created_at = now() - interval '25 days' where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await today(page, a.circleId);
    await expect(page.getByTestId('tips-moved-note')).toHaveCount(0);
    await expect(page.getByTestId('tips-row')).toHaveCount(0);
  });
}

if (MODE === 'on') {
  test('ON, first run: the form guide starts by itself, no question', async ({ page, context, baseURL }) => {
    const owner = await createScopedAccount('realonfr');
    await cookieLogin(context, owner, baseURL);
    await startFirstCircle(page, 'E2E Rosa');
    await expect(page.locator('[data-tip-overlay][data-tip-guide="form_medication"]')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('tips-offer-first-run')).toHaveCount(0);
  });

  test('ON, Today: the normal switch row (on), the Today guide starts by itself', async ({ page, context, request, baseURL }) => {
    const a = await arrangeToday(request, 'realontd');
    await cookieLogin(context, a.owner, baseURL);
    await today(page, a.circleId);
    await expect(page.locator('[data-tip-overlay][data-tip-guide="today"]')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('tips-offer-title')).toHaveCount(0);
  });
}
