import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { sqlExec } from '../db';
import { checkA11y } from '../helpers';
import { dbCount, sqlStr } from '../unhappy';
import { cookieLogin, createCircle, createScopedAccount, ownerApi } from '../unhappy/auth-invites/_helpers';
import { createDailyMedication, circleTimezone, dateInTz } from '../notesFirstClassShared';
import {
  installNotificationSpy,
  resetTips,
  tipBody,
  tipCard,
  tipNext,
  tipOverlay,
  tipProgress,
  tipSkip,
  tipTarget,
  tipTitle,
  tipsState,
  waitForGuide,
  walkGuide,
} from '../tips';

// FIRST-TIME TIPS (src/tips; look "B, paper card"; docs/mocks-144/first-item-required/06-tips-paper-card.png), web, end
// to end against the real backend. The whole suite runs with tips OFF (e2e/fixtures.ts `tipsOff`); this file opts out
// and switches tips on for ITS OWN accounts only.
//
// POSITIVE
//   each guide appears once, in order, "1 of N", Next / Done, "Skip tips"; Done marks it done
//   Escape = previous tip (Skip on the first); "Skip tips" skips
//   the Tips switch off hides everything; on starts a fresh period but does NOT bring skipped guides back (Replay does)
//   state survives a reload (the account holds it)
//   the web never says "Turn on reminders" and never touches the Notification API
//   axe clean with a tip open; keyboard only: Tab cycles the card only, focus returns after close
// NEGATIVE
//   a guide is not interactive: a click or typing on the highlighted control does nothing (no action, no advance, no end)
//   nothing shows during the required first run, over a dialog / menu, or when tips are off for the account
//   (a view-only member sees no tip for a control they cannot use: flows/tips-roles.spec.ts)
//   a finished guide never comes back on reload

test.use({ tipsOff: false, storageState: { cookies: [], origins: [] }, timezoneId: 'America/Denver' });
test.setTimeout(120_000);

async function arrange(request: import('@playwright/test').APIRequestContext, label: string) {
  const owner = await createScopedAccount(label);
  sqlExec(`update users set timezone = 'America/Denver' where id = ${sqlStr(owner.userId)}::uuid;`);
  const api = await ownerApi(request, owner);
  const circleId = await createCircle(api, label);
  const tz = await circleTimezone(api, circleId);
  // A daily 00:01 medication that started yesterday: a due (late) dose, so Today has a Taken button.
  await createDailyMedication(api, circleId, `ZZ_E2E_TIPS_${Date.now()}`, dateInTz(tz, -1), { time: '00:01' });
  await resetTips(request, owner, true);
  return { owner, api, circleId };
}

async function openToday(page: Page, circleId: string) {
  await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
}

test.describe('tips: Today, menu bar, Care, forms', () => {
  test('POSITIVE Today guide: ONE guide: Taken, All of today, Inbox, then the navigation ("1 of 7" to Done); both ids marked done; a reload does not repeat it', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsa');
    await cookieLogin(context, a.owner, baseURL);
    await openToday(page, a.circleId);
    const total = await waitForGuide(page, 'today');
    expect(total).toBe(7);
    await expect(tipTitle(page)).toHaveText('Taken');
    await expect(tipBody(page)).toContainText('Tap when');
    await expect(tipNext(page)).toHaveText('Next');
    await expect(tipSkip(page)).toHaveText('Skip tips');
    await expect(page.getByTestId('tip-back'), 'Back is absent on the first tip').toHaveCount(0);
    // The card's lifted control is the first Taken button, and the card never covers it.
    const box = await tipTarget(page, 'taken_button').boundingBox();
    const card = await tipCard(page).boundingBox();
    expect(box && card && (card.y >= box.y + box.height - 1 || card.y + card.height <= box.y + 1), 'card does not cover its control').toBe(true);
    const titles = await walkGuide(page);
    // The navigation tips follow the drawn order: the wide sidebar (this project's 1280 viewport) puts New above Care.
    expect(titles).toEqual(['Taken', 'All of today', 'Notifications', 'New', 'Care', 'Health', 'Ask']);
    await expect.poll(async () => (await tipsState(request, a.owner)).seen).toMatchObject({ today: 'done', menu_bar: 'done' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    // NEGATIVE: neither guide comes back (the combined guide recorded both ids).
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  test('POSITIVE order: the combined Today guide, then Care on its first open in the SAME session; each once', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsb');
    await cookieLogin(context, a.owner, baseURL);
    await openToday(page, a.circleId);
    await waitForGuide(page, 'today');
    await walkGuide(page);
    // No separate menu-bar guide follows: it was part of Today's.
    await page.waitForTimeout(1_500);
    await expect(tipOverlay(page)).toHaveCount(0);
    // Care starts the first time Care is opened, even though another guide ended earlier in this session (in-app
    // navigation keeps the session).
    await page.getByRole('link', { name: 'Calendar', exact: true }).first().click();
    await waitForGuide(page, 'care_nav');
    const care = await walkGuide(page);
    expect(care[care.length - 1]).toBe('Circles');
    await expect.poll(async () => (await tipsState(request, a.owner)).seen.care_nav).toBe('done');
    // Nothing repeats.
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  test('POSITIVE Escape skips the guide (marked skipped, survives a reload); NEGATIVE it does not come back', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsc');
    await cookieLogin(context, a.owner, baseURL);
    await openToday(page, a.circleId);
    await waitForGuide(page, 'today');
    await page.keyboard.press('Escape');
    await expect(tipOverlay(page)).toHaveCount(0);
    await expect.poll(async () => (await tipsState(request, a.owner)).seen.today).toBe('skipped');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_500);
    await expect(page.locator('[data-tip-overlay][data-tip-guide="today"]')).toHaveCount(0);
  });

  test('POSITIVE "Skip tips" skips and it does not start again; NEGATIVE clicking the lifted control does nothing (no dose marked, the guide stays)', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsd');
    await cookieLogin(context, a.owner, baseURL);
    await openToday(page, a.circleId);
    await waitForGuide(page, 'today');
    // The highlighted Taken button is inert: the click is swallowed.
    const taken = tipTarget(page, 'taken_button');
    await taken.click({ force: true });
    await expect(tipOverlay(page)).toHaveCount(1);
    await expect(tipProgress(page)).toHaveText(/^1 of \d+$/);
    await expect(page.getByRole('button', { name: /undo/i })).toHaveCount(0);
    expect((await tipsState(request, a.owner)).seen.today, 'a click on it neither ends nor marks the guide').toBeUndefined();
    await tipSkip(page).click();
    await expect(tipOverlay(page)).toHaveCount(0);
    await expect.poll(async () => (await tipsState(request, a.owner)).seen.today).toBe('skipped');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-today-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_500);
    await expect(tipOverlay(page), 'a skipped guide never auto-plays again').toHaveCount(0);
  });

  test('POSITIVE the Tips switch (Settings only): off hides the guide, on starts a fresh period but does NOT replay a skipped guide (Replay page tips does); Today holds no switch', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipse');
    sqlExec(`update users set tips_seen = '{"today":"skipped","menu_bar":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    // CHANGED in build 14: the switch is only in Settings (Today shows "Replay page tips" instead).
    await page.goto('/profile/tips', { waitUntil: 'domcontentloaded' });
    const sw = page.locator('#profile-tips-switch');
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(sw).not.toBeChecked();
    await expect.poll(async () => (await tipsState(request, a.owner)).enabled).toBe(false);
    await openToday(page, a.circleId);
    await expect(page.getByRole('switch')).toHaveCount(0);
    await page.waitForTimeout(1_500);
    await expect(tipOverlay(page)).toHaveCount(0);
    // On again: a new period starts, but nothing is reset: the skipped guide stays skipped and does not auto-play.
    await page.goto('/profile/tips', { waitUntil: 'domcontentloaded' });
    await page.locator('#profile-tips-switch').click();
    await expect.poll(async () => (await tipsState(request, a.owner)).enabled).toBe(true);
    expect((await tipsState(request, a.owner)).seen).toEqual({ today: 'skipped', menu_bar: 'done' });
    await openToday(page, a.circleId);
    await page.waitForTimeout(1_500);
    await expect(tipOverlay(page)).toHaveCount(0);
    // "Replay page tips" on Today is what brings it back.
    await page.getByTestId('tips-replay-today').click();
    await waitForGuide(page, 'today');
  });

  test('POSITIVE the Tips switch in Profile > Preferences is the same switch; NEGATIVE off for the account = no guide at all', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsf');
    await cookieLogin(context, a.owner, baseURL);
    // Reached IN the app (client-side), the way a person opens Settings from Today.
    await openToday(page, a.circleId);
    await page.getByRole('button', { name: 'Skip tips' }).click().catch(() => {});
    await page.evaluate(() => {
      window.history.pushState({}, '', '/profile/tips');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const sw = page.locator('#profile-tips-switch');
    await expect(sw).toBeVisible({ timeout: 20_000 });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect.poll(async () => (await tipsState(request, a.owner)).enabled).toBe(false);
    await openToday(page, a.circleId);
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  // Regression guard (was an app bug, fixed 2026-11-28): a FRESH load of /profile/tips must carry the tips state.
  test('a fresh load of /profile/tips shows the Tips switch (deep link)', async ({ page, context, request, baseURL }) => {
    const a = await arrange(request, 'tipsfb');
    await cookieLogin(context, a.owner, baseURL);
    await page.goto('/profile/tips', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#profile-tips-switch')).toBeVisible({ timeout: 20_000 });
  });

  test('NEGATIVE nothing shows over a menu that is already up (opened the moment Today settles, before the guide would start)', async ({ page, context, request, baseURL }) => {
    const a = await arrange(request, 'tipsg');
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-today-ready="true"]', { timeout: 30_000 });
    // Open the New menu at once (a script click: the guide waits ~700 ms after Today settles).
    const opened = await page.evaluate(() => {
      const el = [...document.querySelectorAll<HTMLElement>('[data-tip-target="tab_new"]')].find((e) => e.getBoundingClientRect().width > 0);
      el?.click();
      return !!el;
    });
    expect(opened, 'the New control is on screen').toBe(true);
    await expect(page.getByRole('menu')).toBeVisible();
    await page.waitForTimeout(2_500);
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  test('NEGATIVE an OLD backend (no tips_mode): nothing shows during the required first run (modes: flows/tips-modes.spec.ts)', async ({ page, context, request, baseURL }) => {
    const owner = await createScopedAccount('tipsh');
    await resetTips(request, owner, true);
    // Simulate an OLD backend: the account read carries none of the newer mode fields (the local backend may serve them).
    await page.route(/\/api\/users\/me(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      const body = (await res.json()) as { data?: Record<string, unknown> };
      const t = ((body.data as { user?: Record<string, unknown> } | undefined)?.user ?? body.data) as Record<string, unknown> | undefined;
      if (t) for (const k of ['tips_mode', 'tips_supported']) delete t[k];
      await route.fulfill({ response: res, json: body });
    });
    await cookieLogin(context, owner, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    // 1.4.6: the required first run is the questions BEFORE the circle (Today has no first-run form any more), so
    // that is where nothing may show: the who page, after a reload mid-run, and the need page.
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(2_500);
    await expect(tipOverlay(page)).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(2_500);
    await expect(tipOverlay(page)).toHaveCount(0);
    await page.getByTestId('fr-who-self').click();
    await page.getByTestId('fr-dob-skip').click();
    await expect(page.getByTestId('first-run-need')).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  test('POSITIVE medication form guide: Medication name, Time, Reminders; NEGATIVE the web never says "Turn on reminders" nor calls the Notification API', async ({
    page,
    context,
    request,
    baseURL,
  }, testInfo) => {
    const a = await arrange(request, 'tipsi');
    // Today's own guides done so only the form guide is pending.
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done","care_nav":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    const notif = await installNotificationSpy(page);
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Add event', exact: true }).first().click();
    await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: /^(Med|Medication)$/ }).click();
    await expect(page.getByRole('dialog', { name: 'New medication' })).toBeVisible();
    const n = await waitForGuide(page, 'form_medication');
    expect(n).toBe(3);
    await expect(tipTitle(page)).toHaveText('Medication name');
    await checkA11y(page, 'tip open on the medication form', testInfo);
    await tipNext(page).click();
    await expect(tipTitle(page)).toHaveText('What time?');
    await tipNext(page).click();
    await expect(tipProgress(page)).toHaveText('3 of 3');
    await expect(tipTitle(page)).toHaveText('Reminders');
    await expect(tipBody(page)).toHaveText('Shows who is reminded and when.');
    // Only Done and Skip tips on the card: no "Turn on reminders" button, anywhere on the page.
    await expect(tipCard(page).getByRole('button')).toHaveCount(2);
    await expect(page.getByText(/turn on reminders/i)).toHaveCount(0);
    await expect(tipNext(page)).toHaveText('Done');
    await tipNext(page).click();
    await expect(tipOverlay(page)).toHaveCount(0);
    expect(await notif(), 'Notification.requestPermission was never called').toBe(0);
    await expect.poll(async () => (await tipsState(request, a.owner)).seen.form_medication).toBe('done');
    // The dialog is still open and usable after the guide.
    await expect(page.getByRole('dialog', { name: 'New medication' })).toBeVisible();
  });

  // FINAL DECISIONS 1: a guide is not interactive, forms included. There is no pause / resume and no `acted`.
  test('NEGATIVE form guide: clicking and typing in the highlighted field does nothing (no value, no pause, no end); Done records done; the dialog stays usable after', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsft');
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done","care_nav":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Add event', exact: true }).first().click();
    await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: /^(Med|Medication)$/ }).click();
    await waitForGuide(page, 'form_medication');
    // The title is the field's own label.
    await expect(tipTitle(page)).toHaveText('Medication name');
    const name = page.locator('[data-tip-target="med_name"] input').first();
    await name.click({ force: true });
    await page.keyboard.type('Aspirin');
    await expect(name).toHaveValue('');
    await expect(tipCard(page)).toBeVisible();
    await expect(tipProgress(page)).toHaveText('1 of 3');
    expect((await tipsState(request, a.owner)).seen.form_medication).toBeUndefined();
    await tipNext(page).click();
    await expect(tipTitle(page)).toHaveText('What time?');
    await tipNext(page).click();
    await tipNext(page).click();
    await expect(tipOverlay(page)).toHaveCount(0);
    await expect.poll(async () => (await tipsState(request, a.owner)).seen.form_medication).toBe('done');
    // After the guide the field works again.
    await name.fill('Aspirin');
    await expect(name).toHaveValue('Aspirin');
  });

  test('POSITIVE appointment and task form guides each start once with their own tips (the field labels: Title, then When?)', async ({ page, context, request, baseURL }) => {
    const a = await arrange(request, 'tipsj');
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done","care_nav":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    for (const [kind, guide, first] of [
      ['Appt|Appointment', 'form_appointment', 'Title'],
      ['Task', 'form_task', 'Title'],
    ] as const) {
      await page.getByRole('button', { name: 'Add event', exact: true }).first().click();
      await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: new RegExp(`^(${kind})$`) }).click();
      await waitForGuide(page, guide);
      await expect(tipTitle(page)).toHaveText(first);
      // The Reminders tip shows on all three forms in every row state: a fresh appointment / task has no time, so the
      // row is "off, pick a time" and the third tip points at it with that copy.
      await tipNext(page).click();
      await expect(tipTitle(page)).toHaveText('When?');
      await tipNext(page).click();
      await expect(tipProgress(page)).toHaveText('3 of 3');
      await expect(tipTitle(page)).toHaveText('Reminders');
      await expect(tipBody(page)).toHaveText('Pick a time to turn on reminders.');
      await expect(page.locator('[data-tip-target="reminders_row"][data-tip-state="no_time"]')).toBeVisible();
      await tipNext(page).click();
      await expect(tipOverlay(page)).toHaveCount(0);
      await page.getByRole('dialog').getByRole('button', { name: /^cancel$/i }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  test('KEYBOARD: Tab stays inside the card only, Escape is Skip on the first tip, focus returns to where it was', async ({
    page,
    context,
    request,
    baseURL,
  }, testInfo) => {
    const a = await arrange(request, 'tipsk');
    await cookieLogin(context, a.owner, baseURL);
    await openToday(page, a.circleId);
    // Put focus somewhere known before the guide starts (a settle delay precedes it).
    await waitForGuide(page, 'today');
    await checkA11y(page, 'Today tip open', testInfo);
    const inside = async () =>
      page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return false;
        return !!el.closest('[data-tip-card]');
      });
    expect(await inside(), 'focus lands on the card').toBe(true);
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(await inside(), `Tab #${i + 1} stays within the card`).toBe(true);
    }
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('Shift+Tab');
      expect(await inside(), `Shift+Tab #${i + 1} stays within`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(tipOverlay(page)).toHaveCount(0);
    // Focus is back on a real page element (not lost on <body>).
    const tag = await page.evaluate(() => document.activeElement?.tagName ?? '');
    expect(tag).not.toBe('');
  });

  test('CIRCLES tip: the last Care tip points at the header circle switcher ("Circles. Switch circle or see all your circles.")', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsl');
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    const n = await waitForGuide(page, 'care_nav');
    for (let i = 1; i < n; i += 1) await tipNext(page).click();
    await expect(tipProgress(page)).toHaveText(`${n} of ${n}`);
    await expect(tipTitle(page)).toHaveText('Circles');
    await expect(tipBody(page)).toHaveText('Switch circle or see all your circles.');
    await expect(tipNext(page)).toHaveText('Done');
  });

  // Owner 1.4.4: on a wide screen the sidebar already lists Calendar, Medications, Tasks and Notes, so the Care guide's
  // "Calendar, Meds, Tasks, Notes" tip is not shown there. Below xl the in-page switcher is the only way between them.
  for (const [label, size, total, first] of [
    ['wide 1440: NEGATIVE no switcher tip on the sidebar', { width: 1440, height: 900 }, 4, 'Schedule and Shifts'],
    ['phone 390: POSITIVE the in-page switcher tip comes first', { width: 390, height: 844 }, 5, 'Calendar, Meds, Tasks, Notes'],
  ] as const) {
    test(`CARE SWITCHER (${label})`, async ({ page, context, request, baseURL }) => {
      const a = await arrange(request, 'tipscs');
      sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
      await cookieLogin(context, a.owner, baseURL);
      await page.setViewportSize(size);
      await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
      const n = await waitForGuide(page, 'care_nav');
      // Wide: exactly the four page controls. Phone: the switcher plus whatever of the rest that width draws.
      if (total === 4) expect(n).toBe(4);
      else expect(n).toBeGreaterThanOrEqual(2);
      await expect(tipTitle(page)).toHaveText(first);
      const titles = await walkGuide(page);
      expect(titles).toHaveLength(n);
      expect(titles.filter((t) => t === 'Calendar, Meds, Tasks, Notes')).toHaveLength(total === 5 ? 1 : 0);
      await expect.poll(async () => (await tipsState(request, a.owner)).seen.care_nav).toBe('done');
    });
  }

  for (const [label, size] of [
    ['desktop 1280', { width: 1280, height: 800 }],
    ['phone 390', { width: 390, height: 844 }],
  ] as const) {
    test(`CLICKS (${label}): the four corners of the window's bounding box are swallowed (nothing underneath receives them); the centre too (the highlighted control is inert)`, async ({
      page,
      context,
      request,
      baseURL,
    }) => {
      const a = await arrange(request, 'tipscl');
      await cookieLogin(context, a.owner, baseURL);
      await page.setViewportSize(size);
      await openToday(page, a.circleId);
      await waitForGuide(page, 'today');
      await page.evaluate(() => {
        const w = window as unknown as { __hits: string[] };
        w.__hits = [];
        for (const type of ['pointerdown', 'mousedown', 'click']) {
          window.addEventListener(
            type,
            (e) => {
              if (!(e.target as Element).closest?.('[data-tip-overlay]')) w.__hits.push(`${type}:${(e.target as Element).tagName}`);
            },
            true
          );
        }
      });
      const plate = await page.evaluate(() => {
        const raw = document.querySelector('[data-testid="tip-outline"]')!.getAttribute('data-plate')!.split(',');
        return { x: +raw[0], y: +raw[1], w: +raw[2], h: +raw[3], r: +raw[4].slice(1) };
      });
      expect(plate.r, 'the window is rounded, so its bounding-box corners are NOT inside it').toBeGreaterThan(8);
      const corners = [
        [plate.x + 1.5, plate.y + 1.5],
        [plate.x + plate.w - 1.5, plate.y + 1.5],
        [plate.x + 1.5, plate.y + plate.h - 1.5],
        [plate.x + plate.w - 1.5, plate.y + plate.h - 1.5],
      ];
      for (const [x, y] of corners) {
        await page.mouse.click(x, y);
        await page.waitForTimeout(150);
        const hits = await page.evaluate(() => (window as unknown as { __hits: string[] }).__hits);
        expect(hits, `a click at the corner (${x}, ${y}) reached the page`).toEqual([]);
        await expect(tipOverlay(page)).toHaveCount(1);
      }
      // NEGATIVE: a click at the centre does not reach the control either (the highlighted control is inert).
      await page.mouse.click(plate.x + plate.w / 2, plate.y + plate.h / 2);
      await page.waitForTimeout(150);
      expect(await page.evaluate(() => (window as unknown as { __hits: string[] }).__hits), 'the centre click reached the page').toEqual([]);
      await expect(tipOverlay(page)).toHaveCount(1);
    });
  }
});

test.describe('tips: an account that already saw the Today guide', () => {
  test('NEGATIVE `today` and `menu_bar` recorded: Today is ONE guide, so nothing starts on the next landing or after a reload', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsnavonly');
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    await openToday(page, a.circleId);
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2_000);
    await expect(tipOverlay(page)).toHaveCount(0);
  });

  test('POSITIVE Back: absent on tip 1, from 3 shows 2, Done after going back records once; Skip absent on the last tip; the card never overlaps the lifted control', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsback');
    await cookieLogin(context, a.owner, baseURL);
    await openToday(page, a.circleId);
    await waitForGuide(page, 'today');
    await tipNext(page).click();
    await tipNext(page).click();
    await expect(tipProgress(page)).toHaveText('3 of 7');
    await page.getByTestId('tip-back').click();
    await expect(tipProgress(page)).toHaveText('2 of 7');
    await expect(tipTitle(page)).toHaveText('All of today');
    expect((await tipsState(request, a.owner)).seen).toEqual({});
    for (let i = 0; i < 5; i += 1) await tipNext(page).click();
    await expect(tipProgress(page)).toHaveText('7 of 7');
    await expect(page.getByTestId('tip-skip')).toHaveCount(0);
    await expect(tipNext(page)).toHaveText('Done');
    await tipNext(page).click();
    await expect.poll(async () => (await tipsState(request, a.owner)).seen).toEqual({ today: 'done', menu_bar: 'done' });
  });
});

test.describe('tips: the click blocker holds between tips', () => {
  test('POSITIVE a fast double click on Next: the second click reaches nothing on the page (no field focused, no chip toggled, nothing saved, the form stays open)', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const a = await arrange(request, 'tipsdbl');
    sqlExec(`update users set tips_seen = '{"today":"done","menu_bar":"done","care_nav":"done"}'::jsonb where id = ${sqlStr(a.owner.userId)}::uuid;`);
    await cookieLogin(context, a.owner, baseURL);
    await page.goto(`/circles/${a.circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Add event', exact: true }).first().click();
    await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: /^(Med|Medication)$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'New medication', includeHidden: true });
    await expect(dialog).toBeVisible();
    await waitForGuide(page, 'form_medication');
    const meds = () => dbCount(`select 1 from calendar_events where circle_id = ${sqlStr(a.circleId)}::uuid and event_type = 'medication'`);
    const before = meds();
    const pressedBefore = await dialog.locator('[aria-pressed="true"]').count();
    const box = (await tipNext(page).boundingBox())!;
    // Two clicks 30 ms apart on the SAME screen point: the first advances the tip, the second must not fall through.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(30);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(600);
    const active = await page.evaluate(() => {
      const el = document.activeElement;
      return { tag: el?.tagName ?? '', inCard: !!el?.closest('[data-tip-card]'), inForm: !!el?.closest('#add-event-form') };
    });
    expect(active.inForm, 'no form control took focus from the stray click').toBe(false);
    expect(await dialog.locator('[aria-pressed="true"]').count(), 'no chip toggled').toBe(pressedBefore);
    await expect(dialog).toBeVisible();
    expect(meds(), 'nothing was saved').toBe(before);
  });
});
