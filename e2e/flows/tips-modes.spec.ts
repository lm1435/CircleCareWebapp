import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { sqlExec } from '../db';
import { sqlStr } from '../unhappy';
import { cookieLogin, createCircle, createScopedAccount, ownerApi } from '../unhappy/auth-invites/_helpers';
import { answerWho } from '../firstRunV2';
import { resetTips, tipOverlay, tipsState } from '../tips';

// TIPS MODES (backend `tips_mode`: ask | on | off). The local backend may not serve the field yet, so every test
// DRIVES the mode by rewriting the `GET /users/me` response (page.route); the PATCH goes to the real backend.
//
// POSITIVE  ask: inline question on the required first-run form; Show me starts the form guide, then Done returns the
//           form to the top; No thanks turns tips off for the account; ask on Today: the question takes the slot (build 14: the
//           Today slot never holds a switch; on = "Replay page tips", off = nothing; see tips-replay.spec.ts). The question
//           sends offer_shown ONCE; Show me / No thanks send enabled true / false and never reset_skipped.
//           on: the first-run form guide starts by itself; the first Escape skips it, a later Escape stays inert.
// NEGATIVE  ask: ignoring the question starts nothing; the question is not on an ordinary add form; on / off: no
//           question; off: no guide anywhere; tips_supported false: no guide, no row.

test.use({ tipsOff: false, storageState: { cookies: [], origins: [] }, timezoneId: 'America/Denver' });
test.setTimeout(150_000);

const SHOTS = process.env.TIPS_SHOTS_DIR;

type Mode = 'ask' | 'on' | 'off';

/** Bodies the page sent to PATCH /users/me/tips (offer_shown is answered here: the local backend may not know it yet). */
const sentPatches: Array<Record<string, unknown>> = [];

async function driveMode(page: Page, extra: { tips_mode?: Mode; tips_supported?: boolean; [k: string]: unknown }) {
  sentPatches.length = 0;
  // An `ask` account that ANSWERS (the real PATCH) is no longer asking: from then on GET reports the answer's mode, like the
  // real server, so a refetch after "Show me" cannot flip the slot back to the question (and the offer is closed).
  let answeredMode: Mode | null = null;
  await page.route(/\/api\/users\/me\/tips(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    sentPatches.push(body);
    const { offer_shown: offerShown, ...rest } = body;
    if (extra.tips_mode === 'ask' && typeof rest.enabled === 'boolean') answeredMode = rest.enabled ? 'on' : 'off';
    if (offerShown && Object.keys(rest).length === 0) {
      return route.fulfill({
        json: { data: { tips_enabled: false, tips_seen: {}, tips_row_until: extra.tips_row_until ?? null, tips_mode: 'ask', tips_offer_open: true, tips_note_until: null } },
      });
    }
    return route.continue(offerShown ? { postData: JSON.stringify(rest) } : undefined);
  });
  await page.route(/\/api\/users\/me(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { data?: Record<string, unknown> };
    const target = ((body.data as { user?: Record<string, unknown> } | undefined)?.user ?? body.data) as
      | Record<string, unknown>
      | undefined;
    // The real server says whether the offer is open; a driven `ask` account has an open one unless the spec says otherwise.
    if (target) Object.assign(target, { tips_offer_open: extra.tips_mode === 'ask' }, extra, answeredMode ? { tips_mode: answeredMode, tips_offer_open: false } : {});
    await route.fulfill({ response: res, json: body });
  });
}

async function arrangeToday(request: import('@playwright/test').APIRequestContext, label: string) {
  const owner = await createScopedAccount(label);
  sqlExec(`update users set timezone = 'America/Denver' where id = ${sqlStr(owner.userId)}::uuid;`);
  const api = await ownerApi(request, owner);
  const circleId = await createCircle(api, label);
  await resetTips(request, owner, true);
  return { owner, circleId };
}

const offer = (page: Page) => page.getByTestId('tips-offer-first-run');
// 1.4.6: the first item is asked inline on the first run's own page (FirstRunItemStep), not in the old required
// AddEventModal form, and the contract removed the first-run tips question there. The old ask/on/off form tests are
// replaced by this negative in every mode: the first run never shows the question and never starts a guide by itself.
test.describe('tips modes: the 1.4.6 first run', () => {
  for (const mode of ['ask', 'on', 'off'] as const) {
    test(`NEGATIVE ${mode}: no first-run tips question and no guide while answering the first run`, async ({ page, context, request, baseURL }) => {
      const owner = await createScopedAccount(`tipfr${mode}`);
      await resetTips(request, owner, true);
      await driveMode(page, { tips_mode: mode });
      await cookieLogin(context, owner, baseURL);
      await page.goto('/circles', { waitUntil: 'domcontentloaded' });
      await answerWho(page, 'E2E Rosa');
      await page.getByTestId('fr-need-medication').click();
      await expect(page.getByTestId('first-run-item')).toBeVisible();
      await page.waitForTimeout(2_000);
      await expect(offer(page)).toHaveCount(0);
      await expect(tipOverlay(page)).toHaveCount(0);
    });
  }
});

test.describe('tips modes: Today and ordinary forms', () => {
  test('POSITIVE ask on Today: the question takes the slot (no switch), nothing auto-starts, Show me starts the Today guide, then the slot is "Replay page tips"', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrangeToday(request, 'tipmasktd');
    sqlExec(`update users set tips_seen = '{"menu_bar":"done","care_nav":"done","form_medication":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await driveMode(page, { tips_mode: 'ask', tips_offer_open: true, tips_row_until: '2099-01-01T00:00:00Z' });
    await cookieLogin(context, a.owner, baseURL);
    for (const [w, h, name] of [[390, 844, 'phone'], [1280, 800, 'desktop']] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
      const row = page.getByTestId('tips-row');
      await expect(row).toContainText('Want tips as you go?');
      await expect(row.getByRole('switch')).toHaveCount(0);
      const box = await row.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(60);
      expect(box!.height).toBeLessThanOrEqual(96) // phone: the two buttons may wrap under the title;
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/15-today-tips-question-${name}.png` });
    }
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
    // Once per PAGE SESSION (the server stamps the first time itself): the phone and the desktop pass are two loads.
    expect(sentPatches.filter((b) => b.offer_shown === true), 'offer_shown is sent once per page session').toHaveLength(2);
    await page.getByTestId('tips-offer-show').click();
    await expect(page.locator('[data-tip-overlay][data-tip-guide="today"]')).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => (await tipsState(request, a.owner)).enabled).toBe(true);
    expect(sentPatches.some((b) => 'reset_skipped' in b), 'reset_skipped is never sent').toBe(false);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tips-replay-today')).toBeVisible();
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByTestId('tips-offer-title')).toHaveCount(0);
  });

  test('POSITIVE ask on Today + No thanks: the slot goes quiet (off shows nothing), tips off for the account, no guide', async ({ page, context, request, baseURL }) => {
    const a = await arrangeToday(request, 'tipmasktn');
    await driveMode(page, { tips_mode: 'ask', tips_offer_open: true, tips_row_until: '2099-01-01T00:00:00Z' });
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('tips-offer-no').click();
    await expect(page.getByTestId('tips-row')).toHaveCount(0);
    await expect(page.getByTestId('tips-replay-today')).toHaveCount(0);
    await expect.poll(async () => (await tipsState(request, a.owner)).enabled).toBe(false);
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  test('NEGATIVE ask: no question on an ordinary add form, and its guide does not start by itself', async ({ page, context, request, baseURL }) => {
    const a = await arrangeToday(request, 'tipmaskor');
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done","care_nav":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await driveMode(page, { tips_mode: 'ask', tips_offer_open: true, tips_row_until: '2099-01-01T00:00:00Z' });
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Add event', exact: true }).first().click();
    await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: /^(Med|Medication)$/ }).click();
    await expect(page.getByRole('dialog', { name: 'New medication' })).toBeVisible();
    await page.waitForTimeout(2_500);
    await expect(page.getByTestId('tips-offer-first-run')).toHaveCount(0);
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  test('NEGATIVE off on Today: nothing in the slot (no switch, no replay, no question), no guide', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrangeToday(request, 'tipmofftd');
    await driveMode(page, { tips_mode: 'off' });
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('tips-row')).toHaveCount(0);
    await expect(page.getByTestId('tips-replay-today')).toHaveCount(0);
    await expect(page.getByRole('switch')).toHaveCount(0);
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
    await expect(page.getByTestId('tips-offer-title')).toHaveCount(0);
  });

  test('NEGATIVE tips_supported false (kill switch): no row, no guide, no question', async ({ page, context, request, baseURL }) => {
    const a = await arrangeToday(request, 'tipmkill');
    await driveMode(page, { tips_mode: 'on', tips_supported: false });
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2_500);
    await expect(page.getByTestId('tips-row')).toHaveCount(0);
    await expect(tipOverlay(page)).toHaveCount(0);
  });
});

test.describe('tips: the period, then the note, then nothing', () => {
  test('POSITIVE on (inside the period) = Replay page tips; off with tips_note_until in the future = the note; Open Settings lands on the focused switch; Got it hides that note; NEGATIVE off with no note = nothing', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrangeToday(request, 'tipmnote');
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done","care_nav":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    const today = async () => {
      await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    };
    // Inside the period: Replay page tips, no note.
    await driveMode(page, { tips_mode: 'on', tips_offer_open: false, tips_row_until: '2099-01-01T00:00:00Z', tips_note_until: null });
    await today();
    await expect(page.getByTestId('tips-replay-today')).toBeVisible();
    await expect(page.getByTestId('tips-note')).toHaveCount(0);
    // The period ended by itself: tips are off and the note runs.
    await page.unroute(/\/api\/users\/me(\?.*)?$/);
    await driveMode(page, { tips_mode: 'off', tips_enabled: false, tips_offer_open: false, tips_row_until: null, tips_note_until: '2099-01-01T00:00:00Z' });
    await today();
    await expect(page.getByTestId('tips-note')).toContainText('Page tips are off. Turn them back on in Settings.');
    await expect(page.getByTestId('tips-replay-today')).toHaveCount(0);
    await page.getByTestId('tips-note-open').click();
    await expect(page).toHaveURL(/\/profile\/tips/);
    await expect(page.locator('#profile-tips-switch')).toBeFocused({ timeout: 5_000 });
    await today();
    await page.getByTestId('tips-note-dismiss').click();
    await expect(page.getByTestId('tips-note')).toHaveCount(0);
    await today();
    await expect(page.getByTestId('tips-note'), 'Got it hides that note').toHaveCount(0);
    // The server ended the note (tips_note_until null): nothing.
    await page.unroute(/\/api\/users\/me(\?.*)?$/);
    await driveMode(page, { tips_mode: 'off', tips_enabled: false, tips_offer_open: false, tips_row_until: null, tips_note_until: null });
    await today();
    await expect(page.getByTestId('tips-note')).toHaveCount(0);
    await expect(page.getByTestId('tips-row')).toHaveCount(0);
  });

  test('NEGATIVE off without tips_note_until (the person turned tips off themselves) shows no note; offer closed (tips_offer_open false) shows no question', async ({ page, context, request, baseURL }) => {
    const a = await arrangeToday(request, 'tipmnote2');
    await driveMode(page, { tips_mode: 'off', tips_enabled: false, tips_offer_open: false, tips_row_until: null, tips_note_until: null });
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId('tips-note')).toHaveCount(0);
    await expect(page.getByTestId('tips-row')).toHaveCount(0);
    await page.unroute(/\/api\/users\/me(\?.*)?$/);
    await driveMode(page, { tips_mode: 'ask', tips_enabled: false, tips_offer_open: false, tips_row_until: '2099-01-01T00:00:00Z' });
    await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId('tips-offer-title')).toHaveCount(0);
    expect(sentPatches.some((b) => 'offer_shown' in b), 'no offer_shown when the question is not shown').toBe(false);
  });
});
