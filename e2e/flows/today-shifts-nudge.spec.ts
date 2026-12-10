import { test, expect } from '../fixtures';
import { sqlExec } from '../db';
import { holdRequest, sqlStr } from '../unhappy';
import { cookieLogin, createCircle, createScopedAccount, makeLegacyCircle, ownerApi, uniq } from '../unhappy/auth-invites/_helpers';

// TODAY'S SHIFTS NUDGE ("{member} joined {name}'s circle" / "Share the care with shifts").
// Shown when the circle's NEWEST caregiver joined < 14 days ago and no shifts exist yet,
// and never to the newest joiner themselves:
//   premium circle  -> owner and editor members see it; "Set up shifts" opens the shifts schedule
//   FREE circle     -> only the OWNER sees it; "Set up shifts" goes straight to the shifts paywall
//   free non-owner member -> no card.
// Each test builds owner + two caregivers (one old, one joined yesterday).

test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(90_000);

async function arrange(request: import('@playwright/test').APIRequestContext, label: string, tier: 'premium' | 'free') {
  const owner = await createScopedAccount(label);
  const older = await createScopedAccount(`${label}o`);
  const newest = await createScopedAccount(`${label}n`);
  const session = await ownerApi(request, owner);
  const base = uniq(label);
  const recipient = `E2E ${base}`;
  const circleId = await createCircle(session, base);
  makeLegacyCircle(circleId); // an empty sole-owner circle made today would be the required first run
  const c = `${sqlStr(circleId)}::uuid`;
  sqlExec(`
    insert into circle_memberships (circle_id, user_id, role, is_care_recipient, joined_at, view_only)
    values (${c}, ${sqlStr(older.userId)}::uuid, 'member', false, now() - interval '30 days', false),
           (${c}, ${sqlStr(newest.userId)}::uuid, 'member', false, now() - interval '1 day', false);
    update circle_memberships set joined_at = now() - interval '60 days' where circle_id = ${c} and user_id = ${sqlStr(owner.userId)}::uuid;
    update users set first_name = 'Newcomer' where id = ${sqlStr(newest.userId)}::uuid;
    update users set plan_tier = ${sqlStr(tier)} where id = ${sqlStr(owner.userId)}::uuid;
  `);
  return { owner, older, newest, circleId, recipient };
}

const card = (page: import('@playwright/test').Page) => page.getByTestId('shifts-nudge-card');

test('premium circle: the owner sees it, "Set up shifts" opens the shifts schedule, and it is gone afterwards', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const a = await arrange(request, 'nudgep', 'premium');
  await cookieLogin(context, a.owner, baseURL);
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  // Next-step card has priority: snooze it so the nudge can show.
  const step = page.getByTestId('next-step-card');
  await expect(step.or(card(page)).first()).toBeVisible({ timeout: 30_000 });
  while (await step.isVisible().catch(() => false)) {
    await step.getByRole('button', { name: 'Not now' }).click();
    await page.waitForTimeout(300);
  }
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(`Newcomer joined ${a.recipient}'s circle`);
  await expect(card(page)).toContainText('Share the care with shifts');
  await card(page).getByRole('button', { name: 'Set up shifts' }).click();
  await expect(page).toHaveURL(new RegExp(`/circles/${a.circleId}/calendar\\?mode=shifts`));
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Today');
  await expect(card(page)).toHaveCount(0);
});

test('no lower-priority card is drawn while the next step is still loading: the next-step card wins, nothing is swapped', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  // The race that flaked the test above ~3 in 10 runs, made deterministic: the next step
  // needs GET /events/presence (has a medication?). While it is held, the members and the
  // circle are known, so the shifts nudge qualifies; it must still not be drawn, because the
  // higher-priority next-step card ("Add the first medication") is about to replace it.
  const a = await arrange(request, 'nudgeh', 'premium');
  const held = await holdRequest(page, 'GET', '/api/circles/:id/events/presence');
  await cookieLogin(context, a.owner, baseURL);
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Today', { timeout: 30_000 });
  await held.waitForHeld(1, { timeoutMs: 30_000 });
  await expect(page.getByTestId('quick-access-grid')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByTestId('next-step-card')).toHaveCount(0);
  await held.release();
  await expect(page.getByTestId('next-step-card')).toBeVisible({ timeout: 30_000 });
  await expect(card(page)).toHaveCount(0);
  await held.dispose();
});

test('free circle: the OWNER sees it and "Set up shifts" goes straight to the shifts paywall (not the schedule)', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const a = await arrange(request, 'nudgef', 'free');
  await cookieLogin(context, a.owner, baseURL);
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  const step = page.getByTestId('next-step-card');
  await expect(step.or(card(page)).first()).toBeVisible({ timeout: 30_000 });
  while (await step.isVisible().catch(() => false)) {
    await step.getByRole('button', { name: 'Not now' }).click();
    await page.waitForTimeout(300);
  }
  await expect(card(page)).toBeVisible();
  await card(page).getByRole('button', { name: 'Set up shifts' }).click();
  // 1.4.6 option B: no teaser dialog; the paywall carries the shifts example.
  await expect(page).toHaveURL(/\/upgrade/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Share the care, shift by shift');
  await expect(page.getByTestId('shifts-paywall-preview')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).not.toHaveURL(/mode=shifts/);
});

// OWNER BUG 1.4.4 (19), mobile + web: "clicking shift button from today still no shift". The free OWNER's Today "Shifts"
// link went to a Calendar that can only show Schedule; it now goes straight to the shifts paywall (1.4.6, mobile parity).
test('free circle: the OWNER\'s Today "Shifts" link goes straight to the shifts paywall, never a Schedule-only calendar', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const a = await arrange(request, 'linkf', 'free');
  await cookieLogin(context, a.owner, baseURL);
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('quick-access-grid')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('quick-link-shifts').click();
  await expect(page).toHaveURL(/\/upgrade/);
  await expect(page.getByTestId('shifts-paywall-preview')).toBeVisible();
  await expect(page.getByRole('button', { name: /See Premium/i })).toHaveCount(0);
  await expect(page).not.toHaveURL(/calendar/);
});

test('premium circle (negative): the Today "Shifts" link still lands on the Shifts view', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const a = await arrange(request, 'linkp', 'premium');
  await cookieLogin(context, a.owner, baseURL);
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('quick-access-grid')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('quick-link-shifts').click();
  await expect(page).toHaveURL(new RegExp(`/circles/${a.circleId}/calendar\\?mode=shifts`));
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('free circle: a non-owner member never sees it', async ({ page, context, request, baseURL }) => {
  const a = await arrange(request, 'nudgem', 'free');
  await cookieLogin(context, a.older, baseURL);
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Today', { timeout: 30_000 });
  await expect(page.getByTestId('quick-access-grid')).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(card(page)).toHaveCount(0);
});

test('the newest joiner is never shown their own "joined" card', async ({ page, context, request, baseURL }) => {
  const a = await arrange(request, 'nudgen', 'premium');
  await cookieLogin(context, a.newest, baseURL);
  await page.goto(`/circles/${a.circleId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Today', { timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await expect(card(page)).toHaveCount(0);
});
