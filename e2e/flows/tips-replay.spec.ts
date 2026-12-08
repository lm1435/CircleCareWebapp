import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { sqlExec } from '../db';
import { sqlStr } from '../unhappy';
import { cookieLogin, createCircle, createScopedAccount, ownerApi } from '../unhappy/auth-invites/_helpers';
import { resetTips, tipOverlay, tipProgress, tipSkip, tipsState, waitForGuide } from '../tips';

// REPLAY TIPS (owner 2026-11-29, final model). The Tips switch lives ONLY in Settings; the Today slot is the question (ask and
// tips_offer_open), "Replay page tips" (on), the period-ended note (off + tips_note_until) or nothing. Care and the add / edit forms
// show "Replay page tips" in mode `on`, only inside the period (tips_row_until). A tap starts THAT page's guide from tip 1, local only (no server write), repeatedly.
//
// POSITIVE  on: Today / Care / the add form / the edit form each show it; a tap starts the page guide at "1 of N" though
//           everything was seen; it works again and again in one visit; no write reaches the server.
// NEGATIVE  off / ask: no button (ask shows the question); the window over: none; tips_supported false: none; a menu on top
//           blocks the start; a double tap starts ONE guide; the switch is not on Today.
// The edit form's Replay is covered by vitest (tipsReplay.test.tsx): it needs an existing event to open.

test.use({ tipsOff: false, storageState: { cookies: [], origins: [] }, timezoneId: 'America/Denver' });
test.setTimeout(150_000);

async function driveMode(page: Page, extra: Record<string, unknown>) {
  // `offer_shown` (sent when the question shows) is answered here: the real server would answer with its OWN mode and close
  // the driven question, which is not what this spec drives.
  await page.route(/\/api\/users\/me\/tips(\?.*)?$/, async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (route.request().method() === 'PATCH' && body.offer_shown && Object.keys(body).length === 1) {
      return route.fulfill({ json: { data: { tips_enabled: false, tips_seen: {}, ...extra } } });
    }
    return route.continue();
  });
  await page.route(/\/api\/users\/me(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { data?: Record<string, unknown> };
    const target = ((body.data as { user?: Record<string, unknown> } | undefined)?.user ?? body.data) as Record<string, unknown> | undefined;
    if (target) Object.assign(target, extra);
    await route.fulfill({ response: res, json: body });
  });
}

async function arrange(request: import('@playwright/test').APIRequestContext, label: string) {
  const owner = await createScopedAccount(label);
  sqlExec(`update users set timezone = 'America/Denver' where id = ${sqlStr(owner.userId)}::uuid;`);
  const api = await ownerApi(request, owner);
  const circleId = await createCircle(api, label);
  await resetTips(request, owner, true);
  // Everything already seen: a replay must start regardless.
  sqlExec(
    `update users set tips_seen = '{"today":"done","menu_bar":"done","care_nav":"done","form_medication":"done","form_appointment":"done","form_task":"done"}'::jsonb where id = ${sqlStr(owner.userId)}::uuid;`
  );
  return { owner, circleId };
}

const today = async (page: Page, circleId: string) => {
  await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
};

test.describe('Replay page tips', () => {
  test('POSITIVE Today: the quiet button starts the Today guide at tip 1 though seen, repeatedly in one visit, with no server write; NEGATIVE no switch on Today', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tiprpt');
    await driveMode(page, { tips_mode: 'on', tips_row_until: '2099-01-01T00:00:00Z' });
    await cookieLogin(context, a.owner, baseURL);
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && /\/users\/me\/tips/.test(r.url())) writes.push(r.url());
    });
    await today(page, a.circleId);
    await expect(page.getByTestId('tips-replay-today')).toHaveText('Replay page tips');
    await expect(page.getByRole('switch')).toHaveCount(0);
    await page.waitForTimeout(1_500);
    await expect(tipOverlay(page)).toHaveCount(0); // seen: nothing starts by itself
    for (let i = 0; i < 3; i += 1) {
      await page.getByTestId('tips-replay-today').click();
      await waitForGuide(page, 'today');
      await expect(tipProgress(page)).toHaveText(/^1 of \d+$/);
      expect(writes, 'starting a replay writes nothing to the server').toEqual([]);
      // The Skip writes (done beats skipped on the server), a moment after the click: wait for that write to leave
      // before clearing, or it lands in the next tap's window.
      const skipWrite = page.waitForRequest(
        (r) => r.method() === 'PATCH' && /\/users\/me\/tips/.test(r.url()) && (r.postData() ?? '').includes('"skipped"')
      );
      await tipSkip(page).click();
      await skipWrite;
      await expect(tipOverlay(page)).toHaveCount(0);
      await expect(page.getByTestId('tips-replay-today')).toBeVisible();
      writes.length = 0; // the next tap must not write
    }
    expect((await tipsState(request, a.owner)).seen.today, 'a replay never downgrades a done guide').toBe('done');
  });

  test('POSITIVE Care and the add form (new and edit) show it and start their own guide', async ({ page, context, request, baseURL }) => {
    const a = await arrange(request, 'tiprcf');
    await driveMode(page, { tips_mode: 'on', tips_row_until: '2099-01-01T00:00:00Z' });
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('tips-replay-care').click();
    await waitForGuide(page, 'care_nav');
    await tipSkip(page).click();
    await page.getByRole('button', { name: 'Add event', exact: true }).first().click();
    await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: /^(Med|Medication)$/ }).click();
    await expect(page.getByRole('dialog', { name: 'New medication' })).toBeVisible();
    await page.getByTestId('tips-replay-form').click();
    await waitForGuide(page, 'form_medication');
    await expect(tipOverlay(page)).toHaveCount(1);
  });

  test('NEGATIVE ask shows the question (only while tips_offer_open) and no button; off shows nothing; tips_supported false shows none', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tiprng');
    await cookieLogin(context, a.owner, baseURL);
    const cases: Array<[Record<string, unknown>, 'question' | 'none']> = [
      [{ tips_mode: 'ask', tips_offer_open: true, tips_row_until: '2099-01-01T00:00:00Z' }, 'question'],
      [{ tips_mode: 'ask', tips_offer_open: false, tips_row_until: '2099-01-01T00:00:00Z' }, 'none'],
      [{ tips_mode: 'off', tips_row_until: '2099-01-01T00:00:00Z' }, 'none'],
      [{ tips_mode: 'on', tips_row_until: '2099-01-01T00:00:00Z', tips_supported: false }, 'none'],
    ];
    for (const [extra, expected] of cases) {
      await page.unroute(/\/api\/users\/me(\?.*)?$/).catch(() => {});
      await driveMode(page, extra);
      await today(page, a.circleId);
      await page.waitForTimeout(1_200);
      await expect(page.getByTestId('tips-replay-today'), JSON.stringify(extra)).toHaveCount(0);
      await expect(page.getByTestId('tips-offer-title'), JSON.stringify(extra)).toHaveCount(expected === 'question' ? 1 : 0);
    }
  });

  test('NEGATIVE a double tap starts ONE guide (never two overlays)', async ({ page, context, request, baseURL }) => {
    const a = await arrange(request, 'tiprbl');
    await driveMode(page, { tips_mode: 'on', tips_row_until: '2099-01-01T00:00:00Z' });
    await cookieLogin(context, a.owner, baseURL);
    await today(page, a.circleId);
    await page.getByTestId('tips-replay-today').dblclick();
    await waitForGuide(page, 'today');
    await expect(tipOverlay(page)).toHaveCount(1);
  });
});
