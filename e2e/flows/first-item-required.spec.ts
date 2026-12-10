import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { startFirstCircle } from '../firstRunV2';
import { dbCount, dbQuery, sqlStr } from '../unhappy';
import {
  archiveCircle,
  cookieLogin,
  createScopedAccount,
  ownerApi,
  uniq,
} from '../unhappy/auth-invites/_helpers';
import { openEmptyHome } from '../gettingStartedIntroShared';

// RETIRED (1.4.6, commit 5): 1.4.6 retired the post-create first-run wizard (first-item form on Today, All set): the item is asked before the account (flows/first-run-v2.spec.ts covers the new path).
test.skip(true, '1.4.6 retired the post-create first-run wizard (first-item form on Today, All set): the item is asked before the account (flows/first-run-v2.spec.ts covers the new path).');

// THE REQUIRED FIRST ITEM (owner 2026-11-28, "force first item"), web. A new owner's first run cannot end without a
// first item (medication, appointment or task). Positive and negative cases, named:
//
// POSITIVE
//   each of medication / appointment / task completes the run (All set names it; one row in the database)
//   reload mid-run resumes the same form (the persisted marker + a fresh server read that finds no item)
//   Sign out is on the form (header action), behind a confirm; Cancel keeps the run
//   hint line above Save
// NEGATIVE
//   no "Skip for now", no Back / Cancel, no close button; Escape and a backdrop click do nothing
//   a SECOND circle of an existing owner keeps Skip (never forced)
//   a helper on an empty circle is never forced
//   a reload after the first item exists does NOT bring the form back

test.use({ storageState: { cookies: [], origins: [] } });

async function openRequired(page: Page, context: import('@playwright/test').BrowserContext, baseURL: string | undefined) {
  const account = await createScopedAccount('fir');
  await cookieLogin(context, account, baseURL);
  const circleId = await startFirstCircle(page, 'E2E Rosa');
  return { account, circleId };
}

const dialogOf = (page: Page) => page.getByRole('dialog').first();

test.describe('required first item (web)', () => {
  test('NEGATIVE no way out: no Skip, Back, Cancel or close; Escape and a backdrop click leave the form up; the hint and Sign out are there', async ({
    page,
    context,
    baseURL,
  }) => {
    test.slow();
    await openRequired(page, context, baseURL);
    const dlg = dialogOf(page);
    await expect(page.getByTestId('first-run-skip')).toHaveCount(0);
    await expect(dlg.getByRole('button', { name: /skip/i })).toHaveCount(0);
    await expect(dlg.getByRole('button', { name: /^(cancel|back|close)$/i })).toHaveCount(0);
    await expect(page.getByTestId('first-run-required-hint')).toBeVisible();
    await expect(page.getByTestId('first-run-sign-out')).toBeVisible();
    // Escape is inert on a clean form; with text typed it asks "Discard changes?", and even Discard only starts over.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(page.getByText('Discard changes?')).toHaveCount(0);
    const nameField = page.getByRole('combobox', { name: /^Medication name/ });
    await nameField.fill('Metformin');
    await page.keyboard.press('Escape');
    if (!(await page.getByText('Discard changes?').isVisible())) await page.keyboard.press('Escape');
    await expect(page.getByText('Discard changes?')).toBeVisible();
    await page.getByRole('button', { name: 'Keep editing' }).last().click();
    await expect(nameField).toHaveValue('Metformin');
    await page.keyboard.press('Escape');
    if (!(await page.getByText('Discard changes?').isVisible())) await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(nameField).toHaveValue('');
    // A click on the backdrop (outside the dialog box) does nothing.
    await page.mouse.click(4, 4);
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(page.getByTestId('first-run-all-set')).toHaveCount(0);
  });

  // ONBOARDING, NOT A POP-UP (owner 2026-12-01): the first-item form is its own screen. An opaque page covers the
  // whole app (no Today, sidebar or header shows through), the column is wider (<= 720px, centred) on a desktop and
  // full width on a phone; Sign out, the tabs, the hint and the primary button are all still there; focus starts in
  // the name field. Set WEB_BATCH_SHOTS=<dir> to also save the screenshots.
  for (const vp of [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ]) {
    test(`POSITIVE the first-item form is its own screen, nothing of the app behind it (${vp.name})`, async ({
      page,
      context,
      baseURL,
    }) => {
      test.slow();
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openRequired(page, context, baseURL);
      const screenRoot = page.locator('[data-modal-presentation="screen"]');
      await expect(screenRoot).toBeVisible();
      const dlg = dialogOf(page);
      await expect(page.getByRole('combobox', { name: /^Medication name/ })).toBeFocused();
      // The app chrome is hidden, not just covered (no header flash while the page fades in after the route change).
      await expect(page.locator('header[data-app-chrome]')).toBeHidden();
      // Opaque: the page colour, no translucent overlay.
      const bg = await screenRoot.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(bg).toMatch(/^rgb\(/);
      // Every corner and both edges of the viewport belong to the first-run screen: nothing behind it is reachable.
      const points = [
        [2, 2],
        [vp.width - 3, 2],
        [2, vp.height - 3],
        [vp.width - 3, vp.height - 3],
        [2, vp.height / 2],
        [vp.width - 3, vp.height / 2],
      ];
      for (const [x, y] of points) {
        const inside = await page.evaluate(
          ([px, py]) => !!document.elementFromPoint(px, py)?.closest('[data-modal-presentation="screen"]'),
          [x, y]
        );
        expect(inside, `point ${x},${y} is the first-run screen`).toBe(true);
      }
      const box = (await dlg.boundingBox())!;
      if (vp.name === 'desktop') {
        expect(box.width).toBeGreaterThan(672); // wider than the everyday form's 672px
        expect(box.width).toBeLessThanOrEqual(720);
        expect(Math.abs(box.x - (vp.width - (box.x + box.width)))).toBeLessThanOrEqual(2); // centred
      } else {
        expect(box.width).toBe(vp.width);
      }
      expect(box.height).toBeGreaterThanOrEqual(vp.height - 1);
      // Kept: Sign out, the tabs, the hint and the primary button.
      await expect(page.getByTestId('first-run-sign-out')).toBeVisible();
      await expect(page.getByRole('tablist')).toBeVisible();
      await expect(page.getByTestId('first-run-required-hint')).toBeVisible();
      await expect(page.getByTestId('add-event-save')).toBeVisible();
      // The subtitle is gone (owner 2026-12-01).
      await expect(page.getByText(/big word on the bottle/)).toHaveCount(0);
      const shots = process.env.WEB_BATCH_SHOTS;
      if (shots) {
        // Let the page's own 200ms fade-in finish so the capture is the settled screen.
        await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
        await page.screenshot({ path: `${shots}/first-run-${vp.width}x${vp.height}.png` });
      }
    });
  }

  for (const kind of ['Medication', 'Appointment', 'Task'] as const) {
    test(`POSITIVE ${kind.toLowerCase()} first completes the run: All set, one row, no marker left`, async ({ page, context, baseURL }) => {
      test.slow();
      await page.route('**/api/drugs/search**', (r) => r.fulfill({ json: { success: true, data: { drugs: [] } } }));
      const { account } = await openRequired(page, context, baseURL);
      if (kind === 'Medication') {
        await page.getByRole('combobox', { name: /^Medication name/ }).fill('Metformin');
        await page.getByRole('checkbox', { name: /Morning/ }).click();
      } else {
        await page.getByRole('tab', { name: kind }).click();
        await page.locator('#title').fill(kind === 'Task' ? 'Call pharmacy' : 'Doctor visit');
        await page.locator('#scheduled_time').fill('09:00');
      }
      await page.getByTestId('add-event-save').click();
      await expect(page.getByTestId('first-run-all-set')).toBeVisible({ timeout: 20_000 });
      const circle = dbQuery<{ id: string }>(`select id from care_circles where owner_id = ${sqlStr(account.userId)}::uuid`)[0];
      expect(
        dbCount(
          `select 1 from calendar_events where circle_id = ${sqlStr(circle.id)}::uuid and event_type = ${sqlStr(kind.toLowerCase())} and parent_event_id is null`
        )
      ).toBe(1);
      // The marker is gone: Go to Today, reload, and the form does not come back.
      await page.getByTestId('first-run-go-to-today').click();
      await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})$/, { timeout: 20_000 });
      const marker = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('firstRunRequired')).map((k) => localStorage.getItem(k)));
      expect(marker.filter(Boolean)).toHaveLength(0);
    });
  }

  test('POSITIVE reload mid-run resumes the first-item form; NEGATIVE after the item exists a reload does not bring it back', async ({
    page,
    context,
    baseURL,
  }) => {
    test.slow();
    const { account, circleId } = await openRequired(page, context, baseURL);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tablist')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('first-run-skip')).toHaveCount(0);
    await expect(page.getByTestId('first-run-required-hint')).toBeVisible();
    // Nothing was written by the reload.
    expect(dbCount(`select 1 from calendar_events where circle_id = ${sqlStr(circleId)}::uuid`)).toBe(0);
    // An item added elsewhere (the app): the next load finds it and nothing is owed.
    const api = await ownerApi(context.request, account);
    const made = await api.post(`/api/circles/${circleId}/events`, {
      title: 'Elsewhere task',
      event_type: 'task',
      scheduled_date: new Date().toISOString().slice(0, 10),
      scheduled_time: '09:00',
    });
    test.skip(!made.ok(), `could not add the item through the API (${made.status()}): ${await made.text()}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('overview-hero')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_500);
    await expect(page.getByRole('tablist')).toHaveCount(0);
  });

  test('Sign out on the form: Cancel keeps the run, confirming signs out to /login (and the run resumes at the next sign-in)', async ({
    page,
    context,
    baseURL,
  }) => {
    test.slow();
    await openRequired(page, context, baseURL);
    await page.getByTestId('first-run-sign-out').click();
    const confirm = page.getByRole('dialog', { name: 'Sign out' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('tablist')).toBeVisible();
    await page.getByTestId('first-run-sign-out').click();
    await page.getByRole('dialog', { name: 'Sign out' }).getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  });

  test('NEGATIVE a second circle keeps Skip (an owner who already has circles is never forced)', async ({ page, context, baseURL, account }) => {
    test.slow();
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^(Start a care circle|Create circle)$/ }).first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toBeVisible({ timeout: 15_000 });
    const name = uniq('Second').slice(0, 30);
    await dlg.locator('#recipient_name').fill(name);
    await dlg.getByRole('button', { name: 'Create circle' }).click();
    await page.waitForURL(/\/circles\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    const circleId = /\/circles\/([0-9a-f-]{36})$/.exec(page.url())![1];
    try {
      await expect(page.getByTestId('first-run-skip')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('first-run-sign-out')).toHaveCount(0);
      await expect(page.getByTestId('first-run-required-hint')).toHaveCount(0);
      await page.getByTestId('first-run-skip').click();
      await expect(page.getByRole('tablist')).toHaveCount(0);
    } finally {
      await archiveCircle(await ownerApi(context.request, account), circleId);
    }
  });

  test('NEGATIVE a helper on an empty circle is never forced to add an item', async ({ page, context, baseURL }) => {
    test.slow();
    // The worker's own account is an OWNER; a helper is a member of someone else's empty circle.
    const owner = await createScopedAccount('fir-own');
    const helper = await createScopedAccount('fir-help');
    const ownerSession = await ownerApi(context.request, owner);
    const made = await ownerSession.post('/api/circles', { recipient_name: 'E2E Helped' });
    const circleId = ((await made.json()) as { data: { circle: { id: string } } }).data.circle.id;
    const inv = await ownerSession.post(`/api/circles/${circleId}/invites`, { member_type: 'caregiver' });
    const code = ((await inv.json()) as { data: { invite: { invite_code: string } } }).data.invite.invite_code;
    const helperSession = await ownerApi(context.request, helper);
    const accepted = await helperSession.post(`/api/invites/code/${code}/accept`, {});
    test.skip(!accepted.ok(), `accept failed (${accepted.status()}): ${await accepted.text()}`);
    await cookieLogin(context, helper, baseURL);
    await openEmptyHome(page, circleId);
    await page.waitForTimeout(1_500);
    await expect(page.getByRole('tablist')).toHaveCount(0);
    await expect(page.getByTestId('first-run-required-hint')).toHaveCount(0);
  });
});
