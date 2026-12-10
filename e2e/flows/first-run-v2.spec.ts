import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { checkA11y } from '../helpers';
import { sqlExec } from '../db';
import { ACCOUNT_PASSWORD, createAccount, runScopedEmail } from '../isolation';
import { dbCount, dbQuery, generateSignupOtp, sqlStr } from '../unhappy';
import { cookieLogin, createCircle, createScopedAccount, ownerApi, typeOtp, uniq } from '../unhappy/auth-invites/_helpers';
import { acceptAndUseEmail, answerNeedAndItem, answerWho, passPayoff, PHOENIX } from '../firstRunV2';

// FIRST RUN 1.4.6 (docs/prep-146/commit-5-onboarding.md), web, end to end against the real backend. Named cases:
//
//   EMAIL PATH   /welcome -> who -> name -> need -> medication (Morning) -> account (18+/Terms box) -> email form
//                (no last name) -> code -> the circle forms AND the medication is sent -> Today / paywall
//   SIGNED IN    an account with no circle: the same questions, an appointment, sent once
//   SELF-CARE    "It's for me": no name page, no time zone page, a self-care circle
//   TIME ZONE    who > name > TIME ZONE (page 3 of 7) > birthday: kept = no `timezone` key, "Somewhere else" = that zone
//   EXISTING     an account WITH a circle: answers typed before sign-in are not added; it is said once
//   INVITED      an invite link never shows the questions and never makes a circle
//   TERMS        every method blocked until the box is ticked
//   STORAGE      the draft is in sessionStorage only and is gone once sent
//
// Needs a backend started with EMAIL_BLOCKED_DOMAINS=circlecare.test (e2e/README.md).

test.use({ storageState: { cookies: [], origins: [] } });

const PASSWORD = 'Str0ng!Passw0rd';

function userIdOf(email: string): string {
  const rows = dbQuery<{ id: string }>(`select id from public.users where email = ${sqlStr(email.toLowerCase())}`);
  expect(rows, `public.users row for ${email}`).toHaveLength(1);
  return rows[0].id;
}

function ownedCircles(userId: string): Array<{ id: string; recipient_name: string; is_self_care: boolean }> {
  return dbQuery(`select id, recipient_name, is_self_care from care_circles where owner_id = ${sqlStr(userId)}::uuid`);
}

/** Items the CLIENT created: parents only (a daily medication's materialized instances are server rows). */
function eventsOf(circleId: string): Array<{ title: string; event_type: string; scheduled_time: string | null }> {
  return dbQuery(
    `select title, event_type, scheduled_time::text as scheduled_time from calendar_events
      where circle_id = ${sqlStr(circleId)}::uuid and deleted_at is null
        and parent_event_id is null order by scheduled_time`
  );
}

async function emailSignUp(page: Page): Promise<string> {
  const email = runScopedEmail(uniq('fr6-owner'));
  await acceptAndUseEmail(page);
  await expect(page.locator('#last_name')).toHaveCount(0);
  await page.locator('#first_name').fill('Maria');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeVisible({ timeout: 20_000 });
  const otp = await generateSignupOtp(email, PASSWORD);
  // The suite's domain is blocked (no mail), so /auth/signup answers a fake 201 and the account comes from
  // generate_link with no name; store the typed first name as the real register does.
  sqlExec(`update public.users set first_name = 'Maria' where email = ${sqlStr(email.toLowerCase())};`);
  await typeOtp(page, otp);
  return email;
}

async function draftStored(page: Page): Promise<{ session: string; local: string }> {
  return page.evaluate(() => ({
    session: JSON.stringify({ ...sessionStorage }),
    local: JSON.stringify({ ...localStorage }),
  }));
}

test.describe('first run 1.4.6 (web)', () => {
  test('POSITIVE email path from the landing: medication typed before the account is created once, at the picked time', async ({ page }, testInfo) => {
    test.slow();
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    // Never signed in on this browser: the landing.
    await expect(page).toHaveURL(/\/welcome$/, { timeout: 20_000 });
    await checkA11y(page, 'first-run landing', testInfo);
    await page.getByTestId('welcome-start-circle').click();
    const recipient = uniq('Rosa').slice(0, 30);
    await answerWho(page, recipient);
    await expect(page.getByTestId('first-run-need')).toBeVisible();
    await page.getByTestId('fr-need-medication').click();
    await page.getByTestId('fr-item-title').fill('Metformin');
    // NEGATIVE: no default time; Add disabled with the hint.
    await expect(page.getByTestId('fr-item-add')).toBeDisabled();
    await expect(page.getByTestId('fr-item-pick-time')).toBeVisible();
    await checkA11y(page, 'first-run item', testInfo);
    await page.getByRole('checkbox', { name: /Morning/ }).click();
    await page.getByTestId('fr-item-add').click();
    await expect(page.getByRole('heading', { level: 1, name: `Save ${recipient}'s circle` })).toBeVisible();
    await checkA11y(page, 'first-run account', testInfo);
    // The draft is in sessionStorage only.
    const before = await draftStored(page);
    expect(before.session).toContain('Metformin');
    expect(before.local).not.toContain('Metformin');

    const email = await emailSignUp(page);
    await expect(page.getByTestId('first-run-payoff')).toBeVisible({ timeout: 30_000 });
    await checkA11y(page, 'first-run payoff', testInfo);
    await passPayoff(page);
    await expect(page).toHaveURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const circles = ownedCircles(userIdOf(email));
    expect(circles, 'exactly ONE circle, named from the answer').toHaveLength(1);
    expect(circles[0].recipient_name).toBe(recipient);
    await expect.poll(() => eventsOf(circles[0].id).length, { timeout: 20_000 }).toBe(1);
    const [med] = eventsOf(circles[0].id);
    expect(med).toMatchObject({ title: 'Metformin', event_type: 'medication', scheduled_time: '08:00:00' });
    const after = await draftStored(page);
    expect(after.session, 'the draft is deleted once sent').not.toContain('Metformin');
    expect(after.local).not.toContain(recipient);
  });

  test('POSITIVE signed in with no circle: an appointment, sent ONCE even after a reload', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr6-appt');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Ana');
    await answerNeedAndItem(page, 'appointment', 'Doctor visit');
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const [circle] = ownedCircles(account.userId);
    await expect.poll(() => eventsOf(circle.id).length, { timeout: 20_000 }).toBe(1);
    await page.reload();
    await page.waitForTimeout(1500);
    expect(eventsOf(circle.id), 'no duplicate after reload').toHaveLength(1);
    expect(ownedCircles(account.userId)).toHaveLength(1);
  });

  test('POSITIVE self-care: "It\'s for me" skips the name page and makes a self-care circle', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr6-self');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await answerWho(page, null);
    await expect(page.getByTestId('first-run-name')).toHaveCount(0);
    await answerNeedAndItem(page, 'task');
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const circles = ownedCircles(account.userId);
    expect(circles).toHaveLength(1);
    expect(circles[0].is_self_care).toBe(true);
  });

  test('NEGATIVE existing account: answers typed signed out are not added to the existing circle', async ({ page, context, baseURL, request }) => {
    test.slow();
    const account = await createScopedAccount('fr6-existing');
    const api = await ownerApi(request, account);
    const circleId = await createCircle(api, uniq('fr6-old'));
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Rosa');
    await answerNeedAndItem(page, 'task', 'Groceries');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles?fromTest=1', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('You already have a circle. Groceries was not added.')).toBeVisible({ timeout: 20_000 });
    expect(ownedCircles(account.userId)).toHaveLength(1);
    expect(dbCount(`select 1 from calendar_events where circle_id = ${sqlStr(circleId)}::uuid and title = 'Groceries'`)).toBe(0);
    expect((await draftStored(page)).session).not.toContain('Groceries');
  });

  test('NEGATIVE terms: Apple, Google and email do nothing until the 18+/Terms box is ticked', async ({ page }) => {
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Rosa');
    await answerNeedAndItem(page, 'task');
    await expect(page.locator('#termsAccepted')).not.toBeChecked();
    for (const id of ['fr-account-apple', 'fr-account-google', 'fr-account-email']) {
      await page.getByTestId(id).click();
      await expect(page.getByTestId('signup-consent-error')).toBeVisible();
      await expect(page).toHaveURL(/\/signup$/);
    }
    await expect(page.getByTestId('signup-email-form')).toHaveCount(0);
  });

  test('NEGATIVE invited member: an invite link never shows the questions and never makes a circle', async ({ page, request }) => {
    test.slow();
    const api = await ownerApi(request, await createScopedAccount('fr6-inviter'));
    const circleId = await createCircle(api, uniq('fr6-invited'));
    const created = await api.post(`/api/circles/${circleId}/invites`, { member_type: 'caregiver' });
    expect(created.status(), `create link invite: ${await created.text()}`).toBeLessThan(300);
    const code = ((await created.json()) as { data: { invite: { invite_code: string } } }).data.invite.invite_code;

    await page.goto(`/invite/${code}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Create an account to join' }).click();
    await expect(page).toHaveURL(/\/signup$/, { timeout: 20_000 });
    await expect(page.getByTestId('first-run-who')).toHaveCount(0);
    // NEGATIVE: the joiner never sees the time zone page either.
    await expect(page.getByTestId('first-run-timezone')).toHaveCount(0);
    await expect(page.getByRole('progressbar')).toHaveCount(0);

    const email = runScopedEmail(uniq('fr6-invitee'));
    await acceptAndUseEmail(page);
    await expect(page.locator('#last_name')).toHaveCount(0);
    await page.locator('#first_name').fill('Ada');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeVisible({ timeout: 20_000 });
    await typeOtp(page, await generateSignupOtp(email, PASSWORD));
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}(/welcome)?$`), { timeout: 30_000 });
    await expect(page.getByTestId('first-run-circle-moment')).toHaveCount(0);
    expect(ownedCircles(userIdOf(email)), 'NO circle of their own').toHaveLength(0);
  });

  test('POSITIVE free owner: payoff, then the onboarding paywall once, then Today', async ({ page, context, baseURL }) => {
    test.slow();
    const email = runScopedEmail(uniq('fr6-free'));
    await createAccount(email, 'free');
    await cookieLogin(context, { email, password: ACCOUNT_PASSWORD }, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Rosa');
    await answerNeedAndItem(page, 'task');
    // Build 6: the payoff first ("saved" on web, a labelled Example), then the warm paywall.
    await expect(page.getByTestId('first-run-payoff-example')).toContainText('Example');
    await passPayoff(page);
    await page.waitForURL(/\/upgrade$/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Rosa.s care/);
    await page.getByTestId('upgrade-continue-free').click();
    await page.waitForURL(/\/circles\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    // NEGATIVE: no first-run wizard on Today (the item was asked before).
    await expect(page.getByTestId('first-run-all-set')).toHaveCount(0);
    await expect(page.getByRole('tablist')).toHaveCount(0);
  });

  test('POSITIVE returning visitor: signed in here before lands on Sign in with the two doors', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('cc.signedInBefore', '1'));
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 });
    await expect(page.getByTestId('login-start-new-circle')).toBeVisible();
    await page.getByTestId('login-invite-code').click();
    await expect(page.getByTestId('signup-invite-code')).toBeVisible();
  });

  test('POSITIVE date of birth: chosen before the circle, Emergency shows it and Share asks nothing', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr6-dob');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Lupe', '1948-03-09');
    await answerNeedAndItem(page, 'task');
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const [circle] = ownedCircles(account.userId);
    const [row] = dbQuery<{ dob: string }>(`select recipient_dob::text as dob from care_circles where id = ${sqlStr(circle.id)}::uuid`);
    expect(row.dob, 'the day picked, with no time zone shift').toBe('1948-03-09');
    await page.goto(`/circles/${circle.id}/emergency`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/March 9, 1948|Mar 9, 1948/).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('recipient-add-dob')).toHaveCount(0);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(page.getByRole('dialog', { name: "Date of birth isn't set." })).toHaveCount(0);
  });

  test('POSITIVE Skip for now: the circle is made with NO item', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr6-skip');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Lupe');
    await answerNeedAndItem(page, 'medication');
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const circles = ownedCircles(account.userId);
    expect(circles).toHaveLength(1);
    await page.waitForTimeout(1500);
    expect(eventsOf(circles[0].id), 'Skip sends nothing').toHaveLength(0);
  });

  test('POSITIVE two-time medication: Morning + Evening is sent as two doses, once each', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr6-twodose');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Tere');
    await page.getByTestId('fr-need-medication').click();
    await page.getByTestId('fr-item-title').fill('Lisinopril');
    await page.getByRole('checkbox', { name: /Morning/ }).click();
    await page.getByRole('checkbox', { name: /Evening/ }).click();
    await page.getByTestId('fr-item-add').click();
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const [circle] = ownedCircles(account.userId);
    await expect.poll(() => eventsOf(circle.id).length, { timeout: 20_000 }).toBe(2);
    expect(eventsOf(circle.id).map((e) => e.scheduled_time)).toEqual(['08:00:00', '18:00:00']);
    await page.reload();
    await page.waitForTimeout(1500);
    expect(eventsOf(circle.id), 'no duplicate after reload').toHaveLength(2);
  });

  test('NEGATIVE then POSITIVE retry after a failed send: the item is kept, Retry sends it ONCE', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr6-retry');
    await cookieLogin(context, account, baseURL);
    // Every write retries (owner rule), so ONE 500 would be absorbed: fail every try until Retry is on screen.
    let failing = true;
    let failures = 0;
    await page.route(/\/circles\/[0-9a-f-]{36}\/events$/, async (route) => {
      if (route.request().method() === 'POST' && failing) {
        failures += 1;
        await route.fulfill({ status: 500, json: { success: false, error: { code: 'SERVER_ERROR', message: 'x' } } });
        return;
      }
      await route.continue();
    });
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await answerWho(page, 'Nico');
    await answerNeedAndItem(page, 'task', 'Pick up groceries');
    await expect(page.getByTestId('first-run-circle-retry')).toBeVisible({ timeout: 30_000 });
    const [circle] = ownedCircles(account.userId);
    expect(failures, 'the send was really tried').toBeGreaterThan(0);
    expect(eventsOf(circle.id), 'nothing landed yet').toHaveLength(0);
    failing = false;
    await page.getByTestId('first-run-circle-retry').click();
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    await expect.poll(() => eventsOf(circle.id).length, { timeout: 20_000 }).toBe(1);
    expect(ownedCircles(account.userId)).toHaveLength(1);
  });

  test.describe('Europe', () => {
    test.use({ timezoneId: 'Europe/Paris', locale: 'en-GB' });

    test('POSITIVE health box: required beside Terms, and the email sign-up sends healthDataConsent: true', async ({ page }) => {
      test.slow();
      await page.goto('/signup', { waitUntil: 'domcontentloaded' });
      await answerWho(page, 'Rosa');
      await answerNeedAndItem(page, 'task');
      await expect(page.getByTestId('fr-health-box')).toBeVisible();
      // NEGATIVE: Terms alone does not open the email form.
      await page.locator('#termsAccepted').check({ force: true });
      await page.getByTestId('fr-account-email').click();
      await expect(page.getByTestId('signup-consent-error')).toBeVisible();
      await expect(page.getByTestId('signup-email-form')).toHaveCount(0);
      await page.locator('#healthDataConsent').check({ force: true });
      await page.getByTestId('fr-account-email').click();
      await expect(page.getByTestId('signup-email-form')).toBeVisible();
      const signup = page.waitForRequest((r) => r.url().endsWith('/api/auth/signup') && r.method() === 'POST');
      await page.locator('#first_name').fill('Maria');
      await page.locator('#email').fill(runScopedEmail(uniq('fr6-eu')));
      await page.locator('#password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Create account' }).click();
      const body = (await signup).postDataJSON() as Record<string, unknown>;
      expect(body.healthDataConsent).toBe(true);
      expect(body.termsAccepted).toBe(true);
      expect(body).not.toHaveProperty('last_name');
    });
  });

  // ---- 1.4.6 time zone page (page 3 of 7). The create call is captured, then the stored row is read. ----
  const circlePost = (page: Page) =>
    page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/circles');
  const storedZone = (circleId: string): string | null =>
    dbQuery<{ tz: string | null }>(`select timezone as tz from care_circles where id = ${sqlStr(circleId)}::uuid`)[0]?.tz ?? null;

  test('POSITIVE time zone, default: Continue keeps the browser zone, so the create carries NO timezone key', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr7-tz-auto');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    const posted = circlePost(page);
    await answerWho(page, 'Lupe');
    await answerNeedAndItem(page, 'task');
    const body = (await posted).postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ recipient_name: 'Lupe', is_self_care: false });
    expect(body, 'automatic: no timezone key').not.toHaveProperty('timezone');
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const [circle] = ownedCircles(account.userId);
    expect(storedZone(circle.id), 'automatic stores no owner-set zone').toBeNull();
  });

  test('POSITIVE time zone, "Somewhere else" > Phoenix: the create carries timezone and the circle stores it', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr7-tz-phx');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    const posted = circlePost(page);
    await answerWho(page, 'Lupe', undefined, PHOENIX);
    await answerNeedAndItem(page, 'task');
    const body = (await posted).postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ recipient_name: 'Lupe', timezone: 'America/Phoenix' });
    await passPayoff(page);
    await page.waitForURL(/\/(upgrade|circles\/[0-9a-f-]{36})/, { timeout: 30_000 });
    const [circle] = ownedCircles(account.userId);
    expect(storedZone(circle.id)).toBe('America/Phoenix');
  });

  test('POSITIVE time zone page: title with the name, 3rd of 7 on the bar, Back keeps the pick, the draft holds the zone', async ({ page }, testInfo) => {
    test.slow();
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('fr-who-parent').click();
    await page.getByTestId('fr-name-input').fill('Rosa');
    await page.getByTestId('fr-name-continue').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Where does Rosa live?' })).toBeFocused();
    await expect(page.getByTestId('first-run-subtitle')).toHaveText('Medication times follow this zone.');
    await expect(page.getByTestId('first-run-progress')).toHaveAttribute('data-percent', '43');
    await expect(page.getByTestId('fr-tz-browser')).toContainText('From your browser');
    await expect(page.getByTestId('fr-tz-note')).toHaveText('You can change it any time in Circle settings.');
    await checkA11y(page, 'first-run time zone', testInfo);
    await page.getByTestId('fr-tz-elsewhere').click();
    await expect(page.getByRole('combobox')).toBeFocused();
    await page.getByRole('combobox').fill('Phoenix');
    await page.getByRole('option', { name: 'Phoenix (GMT-7)' }).click();
    await page.getByTestId('fr-tz-continue').click();
    await expect(page.getByTestId('first-run-dob')).toBeVisible();
    await expect(page.getByTestId('first-run-progress')).toHaveAttribute('data-percent', '57');
    expect((await draftStored(page)).session).toContain('America/Phoenix');
    expect((await draftStored(page)).local, 'sessionStorage only').not.toContain('America/Phoenix');
    // Back keeps the selection.
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByTestId('fr-tz-elsewhere')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('combobox')).toHaveValue('Phoenix (GMT-7)');
    await expect(page.getByTestId('fr-tz-continue')).toBeEnabled();
  });

  test('NEGATIVE time zone page: "It\'s for me" never shows it, keeps the 5-page bar, and sends no timezone', async ({ page, context, baseURL }) => {
    test.slow();
    const account = await createScopedAccount('fr7-tz-self');
    await cookieLogin(context, account, baseURL);
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    const posted = circlePost(page);
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('fr-who-self').click();
    await expect(page.getByTestId('first-run-dob')).toBeVisible();
    await expect(page.getByTestId('first-run-timezone')).toHaveCount(0);
    await expect(page.getByTestId('first-run-progress')).toHaveAttribute('data-percent', '40');
    await page.getByTestId('fr-dob-skip').click();
    await answerNeedAndItem(page, 'task');
    const body = (await posted).postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ is_self_care: true });
    expect(body).not.toHaveProperty('timezone');
  });

  test('NEGATIVE time zone page: no zone from the browser hides its row and Continue waits for a pick', async ({ page }) => {
    test.slow();
    await page.addInitScript(() => {
      // The browser reports no zone when none is asked for; explicit zones (the picker's labels) are untouched.
      const Orig = Intl.DateTimeFormat;
      Intl.DateTimeFormat = new Proxy(Orig, {
        construct(target, args) {
          const inst = Reflect.construct(target, args) as Intl.DateTimeFormat;
          if (!(args[1] && (args[1] as Intl.DateTimeFormatOptions).timeZone)) {
            const real = inst.resolvedOptions.bind(inst);
            inst.resolvedOptions = () => ({ ...real(), timeZone: '' });
          }
          return inst;
        },
      }) as typeof Intl.DateTimeFormat;
    });
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('fr-who-parent').click();
    await page.getByTestId('fr-name-input').fill('Rosa');
    await page.getByTestId('fr-name-continue').click();
    await expect(page.getByTestId('first-run-timezone')).toBeVisible();
    await expect(page.getByTestId('fr-tz-browser')).toHaveCount(0);
    await expect(page.getByRole('combobox')).toBeFocused();
    await expect(page.getByTestId('fr-tz-continue')).toBeDisabled();
    await page.getByRole('combobox').fill('Phoenix');
    await page.getByRole('option', { name: 'Phoenix (GMT-7)' }).click();
    await expect(page.getByTestId('fr-tz-continue')).toBeEnabled();
  });

  test('NEGATIVE time zone page at 320px with 200% text: the title wraps, nothing is clipped or scrolls sideways', async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('fr-who-parent').click();
    await page.getByTestId('fr-name-input').fill('Maria de los Angeles');
    await page.getByTestId('fr-name-continue').click();
    await expect(page.getByTestId('first-run-timezone')).toBeVisible();
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.getByTestId('fr-tz-elsewhere').click();
    await expect(page.getByRole('combobox')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(1);
    for (const id of ['fr-tz-browser', 'fr-tz-elsewhere', 'fr-tz-continue']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.x, `${id} inside the left edge`).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, `${id} inside the right edge`).toBeLessThanOrEqual(321);
    }
    const heading = await page.getByRole('heading', { level: 1 }).evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
    expect(heading.sh, 'the title is not clipped').toBeLessThanOrEqual(heading.ch + 1);
  });

  test('POSITIVE keyboard only: Tab + Enter answer every page to the account page; focus is always visible', async ({ page }) => {
    test.slow();
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
    const tabTo = async (testId: string): Promise<void> => {
      for (let i = 0; i < 25; i += 1) {
        const at = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '');
        if (at === testId) return;
        await page.keyboard.press('Tab');
      }
      throw new Error(`Tab never reached ${testId}`);
    };
    await tabTo('fr-who-parent');
    const outline = await page.getByTestId('fr-who-parent').evaluate((el) => getComputedStyle(el).outlineStyle + getComputedStyle(el).boxShadow);
    expect(outline, 'a visible focus ring').not.toBe('nonenone');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('fr-name-input')).toBeVisible();
    await tabTo('fr-name-input');
    await page.keyboard.type('Rosa');
    await page.keyboard.press('Enter');
    // 1.4.6 time zone page: the browser row is the one Tab stop of its radio group, then Continue.
    await expect(page.getByTestId('first-run-timezone')).toBeVisible();
    await tabTo('fr-tz-browser');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('fr-tz-continue')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('first-run-dob')).toBeVisible();
    await tabTo('fr-dob-skip');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('first-run-need')).toBeVisible();
    await tabTo('fr-need-task');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('first-run-item')).toBeVisible();
    await tabTo('fr-item-title');
    await page.keyboard.type('Pick up groceries');
    await tabTo('fr-item-add');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('fr-account-email')).toBeVisible();
    // NEGATIVE: the account page does nothing from the keyboard until the Terms box is ticked.
    await tabTo('fr-account-email');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('signup-consent-error')).toBeVisible();
    await page.locator('#termsAccepted').focus();
    await page.keyboard.press('Space');
    await tabTo('fr-account-email');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('signup-email-form')).toBeVisible();
  });

  for (const viewport of [
    { name: 'phone', width: 390, height: 844 },
    { name: 'desktop', width: 1280, height: 800 },
  ]) {
    test(`LAYOUT (${viewport.name}): the back arrow and the progress bar sit at the SAME y on every page`, async ({ page }) => {
      test.slow();
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/signup', { waitUntil: 'domcontentloaded' });
      const ys: Record<string, { bar: number; back: number }> = {};
      const measure = async (label: string): Promise<void> => {
        const top = page.getByTestId('first-run-topbar');
        await expect(top).toBeVisible();
        const bar = await top.getByTestId('first-run-progress').boundingBox();
        const back = await top.getByRole('button', { name: 'Back' }).boundingBox();
        ys[label] = { bar: Math.round(bar!.y), back: Math.round(back!.y) };
      };
      await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
      await measure('who');
      // The answer rows are soft cards, not pills (owner 12-05): the radius is well under half the row height.
      const row = page.getByTestId('fr-who-parent');
      const shape = await row.evaluate((el) => ({ r: parseFloat(getComputedStyle(el).borderTopLeftRadius), h: el.getBoundingClientRect().height }));
      expect(shape.r, 'card radius (mock: 20 on a 60 row), not a pill').toBeLessThan(shape.h / 2);
      await expect(page.getByTestId('fr-who-self').locator('svg').first()).toBeVisible();
      await page.getByTestId('fr-who-parent').click();
      await expect(page.getByTestId('fr-name-input')).toBeVisible();
      await measure('name');
      await page.getByTestId('fr-name-input').fill('Rosa');
      await page.getByTestId('fr-name-continue').click();
      await expect(page.getByTestId('first-run-timezone')).toBeVisible();
      await measure('timezone');
      await page.getByTestId('fr-tz-continue').click();
      await expect(page.getByTestId('first-run-dob')).toBeVisible();
      await measure('dob');
      await page.getByTestId('fr-dob-skip').click();
      await expect(page.getByTestId('first-run-need')).toBeVisible();
      await measure('need');
      await page.getByTestId('fr-need-medication').click();
      await expect(page.getByTestId('first-run-item')).toBeVisible();
      await measure('item');
      await page.getByTestId('fr-item-skip').click();
      await expect(page.getByTestId('fr-account-email')).toBeVisible();
      await measure('account');
      await acceptAndUseEmail(page);
      await measure('email');
      const first = ys.who;
      for (const [label, y] of Object.entries(ys)) {
        expect(y, `${label} top bar y`).toEqual(first);
      }
    });
  }
});
