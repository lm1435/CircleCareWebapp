import { request as apiRequest, type Locator, type Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import type { IsolatedAccount } from '../isolation';
import {
  checkA11y,
  pinRecipientZoneToBrowser,
  weekChipCount,
  clickWeekChip,
  openCalendarNew,
  fillSimpleTime,
} from '../helpers';
import { gotoCalendarSettled } from '../notesFirstClassShared';

// Medication lifecycle flows (Medications page — /circles/:id/meds).
//
// Covers the discontinue/reactivate feature end-to-end against the live
// backend:
//   1. Roster round-trip: create a recurring daily med via the calendar add
//      flow → appears under Active on the Meds page → discontinue → moves to
//      "Inactive / Past medications", its FUTURE occurrences drop off the
//      calendar while its PAST ones stay (flagged Inactive) → reactivate →
//      back under Active and back on the calendar. Axe scans the page in both
//      states (active-only and with the inactive section rendered).
//
//      DISCONTINUE IS A STOP INSTANT, NOT A HIDE FLAG. `discontinued_at` is
//      stamped on the series root and every physical child so the pg_cron
//      functions treat the series as inert — it does NOT mean "this medication
//      never existed". Doses that came due BEFORE that instant really happened,
//      keep their confirmation state, and stay on the calendar (the adherence
//      report has always counted them); only occurrences after it are hidden.
//      This suite used to assert the opposite — that the med vanished from the
//      calendar entirely — which is what let a bug that erased a medication's
//      whole history ship.
//
//      AND THOSE HISTORICAL DOSES ARE STILL LOGGABLE. The first fix left them
//      visible but inert, which was worse in one specific way: a dose actually
//      given but not yet logged when the medication was stopped could never be
//      logged, so it counts as scheduled-and-missed in the clinician-facing
//      adherence report forever. The calendar fetches without
//      `includeDiscontinued` and the backend returns only due-before-stop
//      occurrences, so anything the grid shows is confirmable — the detail
//      modal keeps Mark taken / Skip dose on an inactive dose. (The Meds roster
//      does pass the flag, can hold not-due occurrences, and therefore has no
//      dose-confirmation control at all.)
//   2. Inactive-edit guard: Edit on an inactive med prompts to reactivate
//      first — the edit modal must NOT open.
//   3. Whole-medication semantics: two series of the same name + dose (08:00
//      and 20:00) group into ONE card; discontinuing from that card
//      inactivates BOTH series (calendar shows neither, one inactive card).
//
// Data hygiene: every med name is prefixed ZZ_E2E_MED_ + run-unique suffix so
// parallel/repeat runs never collide and cleanup is targeted. Cleanup is a
// pure-API sweep in afterEach (cookie-mode login → bearer token → whole-series
// deletes), NOT UI clicks: one roster card groups MULTIPLE series by
// name+dosage, so deleting series 1 re-groups the card around series 2 and
// remounts the Delete button — a UI click-loop races those remounts
// ("element was detached from the DOM") until the test times out. The UI
// delete path is a tested behavior elsewhere; cleanup must not depend on it.
//
// Conventions per calendar.spec.ts / create-menu.spec.ts: role/label
// selectors, dialog-scoped lookups (dialogs are named via their titles),
// generous post-mutation timeouts.

const ORIGIN = process.env.PW_BASE_URL ?? 'http://localhost:5173';

const MED_PREFIX = 'ZZ_E2E_MED_';

// Names created by THIS worker process. The afterAll sweep only deletes these:
// with fullyParallel the file's tests spread across workers, so a global
// ZZ_E2E_MED_% sweep from the first worker to finish would delete a med a
// concurrently-running test just created (observed as a 404 on the
// medication-status PATCH mid-test).
const createdMedNames = new Set<string>();

/** Run-unique medication name with the targeted-cleanup prefix. */
function uniqueMedName(tag: string): string {
  const name = `${MED_PREFIX}${tag}_${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  createdMedNames.add(name);
  return name;
}

function todayISO(): string {
  // Local date as YYYY-MM-DD; the created series starts in the current views.
  return daysAgoISO(0);
}

/**
 * Local date N days ago as YYYY-MM-DD.
 *
 * Used to start a series in the PAST so the discontinue assertions have real
 * history to check. `daysAgoISO(7)` is deliberate: with Sunday-start weeks,
 * today-7 ALWAYS falls in the previous week no matter which weekday the suite
 * runs on (previous week spans today-dow-7 … today-dow-1, and 0 ≤ dow ≤ 6), so
 * "click Previous week and find an occurrence" is deterministic every day.
 */
function daysAgoISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * Submit the CREATE event form. A medication whose time already passed TODAY
 * (circle timezone) shows an inline "Starts with the next dose" note under the
 * time field - there is NO prompt to answer, so "Add medication" saves straight away.
 */
async function submitEventForm(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Add medication' }).click();
  await expect(page.getByRole('dialog', { name: /^(Time already passed|Starts with the next dose)$/ })).toHaveCount(0);
  await expect(dialog).toBeHidden({ timeout: 20_000 });
}

/**
 * Create a DAILY recurring medication via the calendar's Add event flow.
 * `startDate` defaults to today; pass a past date to give the series real
 * history (the form imposes no minimum date, and the "Time already passed"
 * notice only appears for TODAY, so a past start simply saves).
 */
async function createDailyMed(
  page: Page,
  circleId: string,
  name: string,
  dosage: string,
  time: string,
  startDate: string = todayISO()
): Promise<void> {
  await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('grid')).toBeVisible({ timeout: 15_000 });

  // The header "+" opens the New menu (owner 2026-11-08): the simple medication form.
  const dialog = await openCalendarNew(page, 'medication');
  await dialog.locator('#medication_name').fill(name);
  await dialog.locator('#medication_dosage').fill(dosage);
  await dialog.locator('#scheduled_date').fill(startDate);
  await fillSimpleTime(dialog, time);
  await dialog.getByRole('radio', { name: 'Every day' }).click();
  await submitEventForm(page, dialog);
}

/**
 * The week-range heading between the prev/next arrows ("Sep 13 – Sep 19, 2026",
 * CalendarPage.tsx `rangeLabel`).
 */
const WEEK_RANGE_HEADING = /^[A-Z][a-z]{2} \d{1,2} – [A-Z][a-z]{2} \d{1,2}, \d{4}$/;

/**
 * Step the (default) week view forward/back N weeks and wait for THAT week to
 * be loaded.
 *
 * Discontinue assertions must be scoped to a week that is entirely in the past
 * or entirely in the future — the CURRENT week straddles the stop instant, so
 * whether today's own dose is still shown depends on the wall clock (a med
 * stopped at 2pm keeps its 8am dose and loses its 8pm one). Stepping one week
 * either side removes the clock from the assertion completely.
 *
 * Each step waits for the range heading to CHANGE, and the final one for the
 * grid (the isolated account's cloned circle carries daily medications, so every week has events). The
 * range change is what stops the grid check from being satisfied by the week
 * we just left.
 */
async function stepWeeks(page: Page, weeks: number): Promise<void> {
  const label = weeks < 0 ? 'Previous week' : 'Next week';
  const range = page.getByRole('heading', { level: 2, name: WEEK_RANGE_HEADING });
  for (let i = 0; i < Math.abs(weeks); i++) {
    await expect(range).toBeVisible({ timeout: 15_000 });
    const from = (await range.textContent())?.trim() ?? '';
    await page.getByRole('button', { name: label }).click();
    await expect(range, `week range moved off "${from}"`).not.toHaveText(from, {
      timeout: 15_000,
    });
  }
  await expect(page.getByRole('grid')).toBeVisible({ timeout: 15_000 });
}

/**
 * API cleanup: delete every leftover series whose medication_name was created
 * by THIS worker (see createdMedNames). Cookie-mode login → bearer token →
 * list meds (includeDiscontinued so inactive leftovers are found too) →
 * DELETE deleteScope=series per distinct root, mirroring the app's own
 * contract. Deliberately silent on partial failure — cleanup must never turn
 * a green test red; leftovers are caught by the next run's sweep or the
 * post-run DB check.
 */
// Bearer token cache for the sweep — ONE login per worker process, not one per
// afterEach. Logins share the backend's per-IP auth rate-limit budget with the
// per-test fixture logins (dev: 100 per 5 min), so the sweep must not burn
// extra attempts. Suite runs finish well inside the token's lifetime.
let sweepToken: string | undefined;

async function getSweepToken(
  ctx: Awaited<ReturnType<typeof apiRequest.newContext>>,
  account: IsolatedAccount
) {
  if (sweepToken) return sweepToken;
  const login = await ctx.post('/api/auth/login', {
    headers: { 'X-Session-Mode': 'cookie', Origin: ORIGIN },
    data: { email: account.email, password: account.password },
  });
  if (!login.ok()) return undefined;
  sweepToken = (await login.json())?.data?.session?.access_token as string | undefined;
  return sweepToken;
}

async function sweepCreatedMeds(circleId: string, account: IsolatedAccount): Promise<void> {
  if (createdMedNames.size === 0) return;
  const ctx = await apiRequest.newContext({ baseURL: ORIGIN });
  try {
    const token = await getSweepToken(ctx, account);
    if (!token) return;
    const auth = { Authorization: `Bearer ${token}` };

    const res = await ctx.get(
      `/api/circles/${circleId}/events?event_type=medication&includeDiscontinued=true`,
      { headers: auth }
    );
    if (!res.ok()) return;
    const events = ((await res.json())?.data?.events ?? []) as Array<{
      id: string;
      parent_event_id: string | null;
      medication_name: string | null;
    }>;

    // Distinct series roots of leftover ZZ_E2E_MED_% events. deleteScope=series
    // on the root removes the parent row AND all materialized children (CASCADE)
    // in one call — no per-date scoping, no dependence on roster grouping.
    const roots = new Set<string>();
    for (const e of events) {
      if (!e.medication_name || !createdMedNames.has(e.medication_name)) continue;
      roots.add(e.parent_event_id ?? e.id);
    }
    for (const rootId of roots) {
      await ctx
        .delete(`/api/circles/${circleId}/events/${rootId}?deleteScope=series`, { headers: auth })
        .catch(() => {});
    }
  } catch {
    // Network hiccup mid-sweep: leave it to the next sweep / post-run check.
  } finally {
    await ctx.dispose();
  }
}

test.describe('past time on create', () => {
  test('shows the inline note live and never raises a prompt', async ({ page, circleId, account }) => {
    // Recipient = browser zone so "today 00:00" is past for the recipient from any browser zone.
    await pinRecipientZoneToBrowser(page, account, circleId);
    await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('grid')).toBeVisible({ timeout: 15_000 });
    const dialog = await openCalendarNew(page, 'medication');

    await dialog.locator('#medication_name').fill(uniqueMedName('pastnote'));
    await dialog.locator('#scheduled_date').fill(todayISO());
    await fillSimpleTime(dialog, '00:00');
    const note = dialog.getByTestId('dose-past-time-note');
    // ONE note naming the time(s) that passed (owner 2026-11-11), on the account's hour cycle.
    await expect(note).toHaveText(/^Starts with the next dose\. (12:00 AM|00:00) has already passed today\.$/);
    await expect(dialog.getByRole('status').filter({ has: page.getByTestId('dose-past-time-note') })).toHaveCount(1);

    // Live: a time still ahead removes it.
    await dialog.locator('#scheduled_time').fill('23:59');
    await expect(note).toHaveCount(0);

    // Back to the past time: Create saves with no prompt.
    await dialog.locator('#scheduled_time').fill('00:00');
    await expect(note).toBeVisible();
    await submitEventForm(page, dialog);
  });
});

test.describe('dose times are unique (owner 2026-11-11, iOS 1.4.1 screenshot)', () => {
  test.afterEach(async ({ circleId, account }) => {
    await sweepCreatedMeds(circleId, account);
  });

  test('"Other…" on a time the medication has is refused and said; the summary line says what saves; one row per time', async ({
    page,
    circleId,
    account,
  }) => {
    await pinRecipientZoneToBrowser(page, account, circleId);
    await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('grid')).toBeVisible({ timeout: 15_000 });
    const dialog = await openCalendarNew(page, 'medication');
    const name = uniqueMedName('dupetime');
    await dialog.locator('#medication_name').fill(name);
    const chips = dialog.getByRole('group', { name: 'Common dose times' });
    // "Other…": open its picker (a NEW dose once a time exists), set the time, close the picker with its own tile
    // (Escape would also close the form).
    const other = async (hhmm: string) => {
      const tile = dialog.getByTestId('time-chip-other');
      await tile.click();
      await dialog.locator('#scheduled_time').fill(hhmm);
      if ((await tile.getAttribute('aria-expanded')) === 'true') await tile.click();
      await expect(tile).toHaveAttribute('aria-expanded', 'false');
    };

    // Design B (owner 1.4.1 (15)): the hint under the question is the chips group's description, and every
    // preset shows an add mark until it is a dose.
    const hint = dialog.getByTestId('dose-times-hint');
    await expect(hint).toHaveText("Tap every time it's taken.");
    await expect(chips).toHaveAccessibleDescription(/Tap every time it's taken\./);
    await expect(chips.getByTestId('time-chip-mark')).toHaveCount(4);
    await expect(chips.locator('[data-testid="time-chip-mark"][data-mark="add"]')).toHaveCount(4);
    const summary = dialog.getByTestId('dose-summary');
    const note = dialog.getByTestId('dose-summary-note');

    // The screenshot: Bedtime on, then "Other…" 9:00 AM twice.
    const bedtime = chips.getByRole('checkbox', { name: /Bedtime$/ });
    // Let the dialog's open animation finish first: a scaled box at the first read is the sub-pixel noise below.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
    const widthBefore = (await bedtime.boundingBox())?.width;
    await bedtime.click();
    // One dose: the mark turns to a check in the same slot (the chip keeps its width); the note invites a second.
    await expect(bedtime.getByTestId('time-chip-mark')).toHaveAttribute('data-mark', 'added');
    // Within a pixel (the dialog's open transition leaves sub-pixel noise on the first read; simple-add-flows' "near").
    expect(Math.abs(((await bedtime.boundingBox())?.width ?? 0) - (widthBefore ?? 0))).toBeLessThanOrEqual(1);
    await expect(summary).toHaveText(/^1 dose a day · (9:00 PM|21:00)$/);
    await expect(note).toHaveText('Taken more than once a day? Tap another time.');
    await other('09:00');
    await other('09:00');
    await expect(dialog.getByTestId('time-chip-custom')).toHaveCount(1);
    const dupe = dialog.getByTestId('dose-time-duplicate-note');
    await expect(dupe).toHaveText(/^(9:00 AM|09:00) is already a dose time\.$/);
    await expect(
      dialog.getByRole('status').filter({ has: page.getByTestId('dose-time-duplicate-note') })
    ).toHaveCount(1);
    await expect(summary).toHaveText(/^2 doses a day · (9:00 AM, 9:00 PM|09:00, 21:00)$/);
    await expect(note).toHaveText('Tap a time again to remove it.');
    // A custom time equal to a PRESET: Morning stays the one 8:00 dose.
    await chips.getByRole('checkbox', { name: /Morning$/ }).click();
    await expect(dupe).toHaveCount(0); // the doses changed: the note retires
    await other('08:00');
    await expect(dupe).toHaveText(/^(8:00 AM|08:00) is already a dose time\.$/);
    await expect(dialog.getByTestId('time-chip-custom')).toHaveCount(1);
    await expect(summary).toHaveText(/^3 doses a day · /);
    await submitEventForm(page, dialog);

    // The real backend got exactly one row per time.
    const ctx = await apiRequest.newContext({ baseURL: ORIGIN });
    try {
      const token = await getSweepToken(ctx, account);
      expect(token).toBeTruthy();
      const res = await ctx.get(`/api/circles/${circleId}/events?event_type=medication`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.ok()).toBe(true);
      const events = ((await res.json())?.data?.events ?? []) as Array<{
        id: string;
        parent_event_id: string | null;
        medication_name: string | null;
        scheduled_time: string | null;
      }>;
      // One series per dose time: group the rows (roots and their occurrences) by series root.
      const seriesTime = new Map<string, string>();
      for (const e of events) {
        if (e.medication_name === name) seriesTime.set(e.parent_event_id ?? e.id, String(e.scheduled_time).slice(0, 5));
      }
      expect([...seriesTime.values()].sort()).toEqual(['08:00', '09:00', '21:00']);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe('medication lifecycle', () => {
  // Runs after EVERY test — pass, fail, or timeout — so a test that died
  // mid-flow never leaves ZZ_E2E_MED_% series behind for the next test (or the
  // next run) to trip over.
  test.afterEach(async ({ circleId, account }) => {
    await sweepCreatedMeds(circleId, account);
  });

  test('roster round-trip: create → discontinue → reactivate', async ({
    page,
    circleId,
  }, testInfo) => {
    test.slow(); // multi-surface round-trip + two axe scans — needs 3x timeout
    const name = uniqueMedName('roundtrip');
    const dosage = '5 mg';
    // Same-type doses at one minute fold into one "N meds" chip: count through its list (weekChipCount).
    const chipCount = (): Promise<number> => weekChipCount(page, page.getByRole('grid'), new RegExp(name));

    // Start the series a WEEK AGO so it has real history to check after the
    // discontinue — "the past stays" is only assertable if a past dose exists.
    await createDailyMed(page, circleId, name, dosage, '08:00', daysAgoISO(7));
    // The new series renders on the calendar (recurring → at least one chip).
    await expect.poll(chipCount, { timeout: 20_000 }).toBeGreaterThan(0);

    // NEXT week HAS doses before the discontinue. Without this, "next week has
    // none" below is an absence that a week which never showed the series
    // would satisfy just as well.
    await gotoCalendarSettled(page, circleId);
    await stepWeeks(page, 1);
    await expect
      .poll(chipCount, { timeout: 20_000, message: 'next week shows the series before it is stopped' })
      .toBeGreaterThan(0);

    // --- Active roster shows name + dosage ---
    await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
    const activeRegion = page.getByTestId('med-time-row');
    const activeCard = activeRegion.filter({ hasText: name });
    await expect(activeCard).toBeVisible({ timeout: 20_000 });
    await expect(activeCard).toContainText(dosage);
    await expect(activeCard).toContainText('Daily');
    await checkA11y(page, `/circles/:id/meds (active)`, testInfo);

    // --- Discontinue (confirm dialog) ---
    // The three row actions (Edit / Discontinue / Delete) live behind one
    // MoreMenu trigger now (spec §6.4), not separate inline buttons.
    await activeCard.getByRole('button', { name: `More actions for ${name}` }).click();
    const activeMenu = page.getByRole('menu');
    await expect(activeMenu).toBeVisible();
    await activeMenu.getByRole('menuitem', { name: 'Discontinue', exact: true }).click();
    const discontinueDialog = page.getByRole('dialog', { name: 'Discontinue medication' });
    await expect(discontinueDialog).toBeVisible();
    await discontinueDialog.getByRole('button', { name: 'Discontinue', exact: true }).click();
    await expect(discontinueDialog).toBeHidden({ timeout: 20_000 });

    // Moves to the Inactive section, flagged with the Inactive badge.
    const inactiveRegion = page.getByRole('region', { name: 'Inactive / Past medications', exact: true });
    const inactiveCard = inactiveRegion.locator('li').filter({ hasText: name });
    await expect(inactiveCard).toBeVisible({ timeout: 20_000 });
    await expect(inactiveCard).toContainText('Inactive');
    await expect(activeRegion.filter({ hasText: name })).toHaveCount(0);
    await checkA11y(page, `/circles/:id/meds (inactive present)`, testInfo);

    // --- Calendar: the FUTURE stops, the PAST stays -------------------------
    // `discontinued_at` is a STOP INSTANT. The default GET no longer excludes
    // discontinued rows wholesale (that erased the medication's entire history);
    // it keeps every occurrence that came due at or before the stop instant and
    // hides the ones that never came due.
    await gotoCalendarSettled(page, circleId);

    // NEXT week is entirely after the stop instant → not a single occurrence.
    await stepWeeks(page, 1);
    await expect.poll(chipCount, { timeout: 20_000 }).toBe(0);

    // PREVIOUS week is entirely before today, and the series started 7 days ago,
    // so it always contains at least one occurrence (see daysAgoISO). Those
    // doses really happened: they stay on the calendar, labelled "Inactive" in
    // TEXT (never colour alone — WCAG 2.1 AA 1.4.1) in the chip's accessible
    // name. Under the old behaviour this count was 0 — the bug this asserts.
    await stepWeeks(page, -2);
    await expect.poll(chipCount, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect
      .poll(() => weekChipCount(page, page.getByRole('grid'), new RegExp(`${name}.*Inactive`)), { timeout: 20_000 })
      .toBeGreaterThan(0);

    // ...and that historical dose is still ANSWERABLE. Only the medication is
    // inactive; the dose is one the backend already found due, so the detail
    // modal keeps its confirm controls. Without them, a dose really given but
    // never logged is stuck as "missed" in the adherence report with no remedy.
    // The Inactive marker stays — in TEXT, alongside the controls.
    //
    // TIMING NOTE: this chip is from a PAST week (see stepWeeks above), and a
    // dose whose day has passed is always confirmable. Do NOT retarget this
    // assertion at a dose later today — Take/Skip only open
    // DOSE_EARLY_CONFIRM_WINDOW_MINUTES (2h) before the scheduled moment
    // (utils/timezone.ts `isDoseConfirmable`), so a dose further out than that
    // renders no controls at all and this would fail for the wrong reason.
    await clickWeekChip(page, page.getByRole('grid'), new RegExp(`${name}.*Inactive`));
    const doseDetail = page.getByRole('dialog').filter({ hasText: name });
    await expect(doseDetail).toBeVisible({ timeout: 20_000 });
    await expect(doseDetail.getByText('Inactive').first()).toBeVisible();
    await expect(doseDetail.getByRole('button', { name: /^Mark .+ as taken$/ })).toBeVisible();
    await expect(doseDetail.getByRole('button', { name: 'Skip dose' })).toBeVisible();
    // Leave the dose unlogged — the reactivate assertions below expect the
    // series untouched.
    await page.keyboard.press('Escape');
    await expect(doseDetail).toBeHidden({ timeout: 20_000 });

    // --- Reactivate from the inactive card ---
    await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
    await expect(inactiveCard).toBeVisible({ timeout: 20_000 });
    await inactiveCard.getByRole('button', { name: `More actions for ${name}` }).click();
    const inactiveMenu = page.getByRole('menu');
    await expect(inactiveMenu).toBeVisible();
    await inactiveMenu.getByRole('menuitem', { name: 'Reactivate', exact: true }).click();
    const reactivateDialog = page.getByRole('dialog', { name: 'Reactivate medication' });
    await expect(reactivateDialog).toBeVisible();
    await reactivateDialog.getByRole('button', { name: 'Reactivate', exact: true }).click();
    await expect(reactivateDialog).toBeHidden({ timeout: 20_000 });

    await expect(activeRegion.filter({ hasText: name })).toBeVisible({
      timeout: 20_000,
    });
    await expect(inactiveRegion.locator('li').filter({ hasText: name })).toHaveCount(0);

    // --- Back on the calendar ---
    await gotoCalendarSettled(page, circleId);
    await expect.poll(chipCount, { timeout: 20_000 }).toBeGreaterThan(0);
    // Cleanup: afterEach API sweep.
  });

  test('inactive-edit guard: Edit on an inactive med prompts to reactivate', async ({
    page,
    circleId,
  }) => {
    test.slow(); // create + discontinue + guard — needs 3x timeout
    const name = uniqueMedName('editguard');
    await createDailyMed(page, circleId, name, '10 mg', '08:00');

    // Discontinue it first.
    await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: `More actions for ${name}` }).click();
    const rowMenu = page.getByRole('menu');
    await expect(rowMenu).toBeVisible();
    await rowMenu.getByRole('menuitem', { name: 'Discontinue', exact: true }).click();
    const discontinueDialog = page.getByRole('dialog', { name: 'Discontinue medication' });
    await discontinueDialog.getByRole('button', { name: 'Discontinue', exact: true }).click();
    await expect(discontinueDialog).toBeHidden({ timeout: 20_000 });

    const inactiveRegion = page.getByRole('region', { name: 'Inactive / Past medications', exact: true });
    await expect(inactiveRegion.locator('li').filter({ hasText: name })).toBeVisible({
      timeout: 20_000,
    });

    // Edit on the inactive card → the reactivate-first prompt, NOT the editor.
    await page.getByRole('button', { name: `More actions for ${name}` }).click();
    const editMenu = page.getByRole('menu');
    await expect(editMenu).toBeVisible();
    await editMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    const guard = page.getByRole('dialog', { name: 'Medication is inactive' });
    await expect(guard).toBeVisible();
    await expect(guard).toContainText('Reactivate it to make changes');
    await expect(page.getByRole('dialog', { name: 'Edit medication' })).toHaveCount(0);

    // Decline — the med stays inactive.
    await guard.getByRole('button', { name: 'Cancel' }).click();
    await expect(guard).toBeHidden();
    await expect(inactiveRegion.locator('li').filter({ hasText: name })).toBeVisible();
    // Cleanup: afterEach API sweep.
  });

  test('two medications added separately at the same name and dose stay independent: Discontinue stops only the one', async ({
    page,
    circleId,
    account,
  }) => {
    test.slow(); // two series + roster + calendar assertions — needs 3x timeout
    // Chip labels ("8:00 AM") are RECIPIENT-frame; the times are typed in the editor as the VIEWER's
    // wall clock. Pin recipient = browser zone so they agree from any browser zone (a Kiritimati
    // browser otherwise types 8:00 and reads "12:00 PM (Denver)").
    await pinRecipientZoneToBrowser(page, account, circleId);
    const name = uniqueMedName('wholemed');
    const dosage = '20 mg';
    // Same-type doses at one minute fold into one "N meds" chip: count through its list (weekChipCount).
    const chipCount = (): Promise<number> => weekChipCount(page, page.getByRole('grid'), new RegExp(name));

    // ONE MEDICATION = THE TIMES ADDED TOGETHER IN ONE FORM (owner decision 2026-12-02). These two come from
    // two separate forms, so they are two medications even at the SAME name + dose. (Until then the page
    // grouped by name + dose and this test pinned "both toggle together".)
    // The times are asserted verbatim below ("8:00 AM"/"8:00 PM" on the roster
    // card), so they stay fixed rather than computed. Whether today's doses are
    // still ahead depends on the wall clock, but NEXT week is entirely ahead of
    // both series' starts, so it deterministically holds doses of both — which
    // is also the week the "gone" assertion below checks. Show it populated
    // FIRST, so that absence is a change, not a week that never had doses.
    await createDailyMed(page, circleId, name, dosage, '08:00');
    await createDailyMed(page, circleId, name, dosage, '20:00');
    await gotoCalendarSettled(page, circleId);
    await stepWeeks(page, 1);
    await expect.poll(chipCount, { timeout: 20_000 }).toBeGreaterThan(0);
    // EACH series, by its own time. A bare `chip.count() >= 2` passed with ONE
    // series: a single daily series already puts seven chips in the week. The
    // chip's accessible name carries its time (WeekView.tsx ariaLabel:
    // "<title>, Medication, 8:00 AM, …"), so the two series are told apart by
    // it. `\s*` because Intl may separate "AM" with a narrow no-break space.
    for (const [time, meridiem] of [
      ['8:00', 'AM'],
      ['8:00', 'PM'],
    ] as const) {
      const seriesName = new RegExp(`${name}.*\\b${time}\\s*${meridiem}\\b`);
      await expect
        .poll(() => weekChipCount(page, page.getByRole('grid'), seriesName), {
          timeout: 20_000,
          message: `next week shows doses of the ${time} ${meridiem} series`,
        })
        .toBeGreaterThanOrEqual(1);
    }

    // The roster shows one row per medication: once under MORNING (8:00 AM), once under EVENING (8:00 PM).
    // Neither names the other: no "also" line on separately added medications.
    await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
    const activeRegion = page.getByTestId('med-time-row');
    const morningRow = page
      .locator('section[aria-labelledby="meds-part-morning"]')
      .getByTestId('med-time-row')
      .filter({ hasText: name });
    const eveningRow = page
      .locator('section[aria-labelledby="meds-part-evening"]')
      .getByTestId('med-time-row')
      .filter({ hasText: name });
    await expect(morningRow).toHaveCount(1, { timeout: 20_000 });
    await expect(eveningRow).toHaveCount(1);
    await expect(morningRow).toContainText('8:00 AM');
    await expect(eveningRow).toContainText('8:00 PM');
    await expect(activeRegion.filter({ hasText: name }).getByTestId('med-row-also')).toHaveCount(0);

    // Discontinue the MORNING one: the confirmation names only its time, and only it stops.
    await morningRow.getByRole('button', { name: `More actions for ${name}` }).click();
    const wholeMedMenu = page.getByRole('menu');
    await expect(wholeMedMenu).toBeVisible();
    await wholeMedMenu.getByRole('menuitem', { name: 'Discontinue', exact: true }).click();
    const discontinueDialog = page.getByRole('dialog', { name: 'Discontinue medication' });
    await expect(discontinueDialog).toContainText(`Discontinue ${name} ${dosage} at 8:00 AM?`);
    await expect(discontinueDialog).not.toContainText('applies to all');
    await expect(discontinueDialog).not.toContainText('8:00 PM');
    await discontinueDialog.getByRole('button', { name: 'Discontinue', exact: true }).click();
    await expect(discontinueDialog).toBeHidden({ timeout: 20_000 });

    // The evening medication is still active; the morning row is gone from Active. The stopped one is
    // ALWAYS listed under Inactive, even beside an active medication of the same name + dose (owner
    // decision 2026-12-02: nothing is hidden or grouped by name + dose).
    const inactiveTwin = page
      .getByRole('region', { name: 'Inactive / Past medications', exact: true })
      .locator('li')
      .filter({ hasText: name });
    await expect(morningRow).toHaveCount(0, { timeout: 20_000 });
    await expect(eveningRow).toHaveCount(1);
    await expect(activeRegion.filter({ hasText: name })).toHaveCount(1);
    await expect(inactiveTwin, 'the stopped twin is listed under Inactive').toHaveCount(1, { timeout: 20_000 });

    // NEXT week (entirely after the stop instant): the evening doses are still there, the morning ones are not.
    await gotoCalendarSettled(page, circleId);
    await stepWeeks(page, 1);
    await expect
      .poll(() => weekChipCount(page, page.getByRole('grid'), new RegExp(`${name}.*\\b8:00\\s*PM\\b`)), {
        timeout: 20_000,
        message: 'the separately added evening medication keeps its doses',
      })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(() => weekChipCount(page, page.getByRole('grid'), new RegExp(`${name}.*\\b8:00\\s*AM\\b`)), {
        timeout: 20_000,
        message: 'the discontinued morning medication has no future dose',
      })
      .toBe(0);

    // REACTIVATE the stopped twin from its Inactive entry: ONE status request, for it alone; the
    // evening medication is never touched and stays one Active row.
    await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
    await expect(inactiveTwin).toHaveCount(1, { timeout: 20_000 });
    const statusRequests: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().includes('/medication-status')) {
        statusRequests.push(`${r.postData() ?? ''}`);
      }
    });
    await inactiveTwin.getByRole('button', { name: `More actions for ${name}` }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Reactivate', exact: true }).click();
    const reactivateTwin = page.getByRole('dialog', { name: 'Reactivate medication' });
    await expect(reactivateTwin).toContainText(`Turn reminders back on for ${name} ${dosage} at 8:00 AM?`);
    await expect(reactivateTwin).not.toContainText('8:00 PM');
    await expect(reactivateTwin).not.toContainText('applies to all');
    await reactivateTwin.getByRole('button', { name: 'Reactivate', exact: true }).click();
    await expect(reactivateTwin).toBeHidden({ timeout: 20_000 });
    await expect(morningRow, 'the reactivated twin is an Active row again').toHaveCount(1, { timeout: 20_000 });
    await expect(eveningRow, 'the evening medication is untouched').toHaveCount(1);
    await expect(inactiveTwin).toHaveCount(0);
    expect(statusRequests, 'one status request: the stopped twin has no other linked time, so nothing is asked and only it is sent').toHaveLength(1);
    expect(JSON.parse(statusRequests[0])).toEqual({ discontinued: false, scope: 'series' });
    // Cleanup: afterEach API sweep (both series roots).
  });
});

// The medication-name combobox (DrugAutocomplete). axe flagged its suggestion
// list (`region`) when a debounced RxNorm response landed AFTER the caregiver
// had moved to Dosage: the list opened over a field nobody was in, portalled to
// <body> outside the aria-modal dialog, and stayed there. RxNorm is external,
// so the search is the only stubbed call.
test.describe('medication name suggestions', () => {
  const DRUGS = [
    { rxcui: '5640', name: 'Ibuprofen 200 MG Oral Tablet', strength: null, dosageForm: null },
    { rxcui: '5641', name: 'Ibuprofen 400 MG Oral Tablet', strength: null, dosageForm: null },
    { rxcui: '5642', name: 'Ibuprofen 600 MG Oral Tablet', strength: null, dosageForm: null },
  ];
  const body = JSON.stringify({ success: true, data: { drugs: DRUGS } });

  async function openAddMedication(page: Page, circleId: string): Promise<Locator> {
    await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: /'s meds$/ })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Add medication' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('combobox: the open list lives in the dialog and passes axe; keyboard pick closes it', async ({
    page,
    circleId,
  }, testInfo) => {
    await page.route('**/api/drugs/search**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body })
    );
    const dialog = await openAddMedication(page, circleId);
    const name = dialog.getByRole('combobox', { name: /Medication name/i });
    await name.fill('ibu');

    const list = page.getByRole('listbox', { name: 'Medication suggestions' });
    await expect(list.getByRole('option')).toHaveCount(4); // 3 drugs + the "Use as typed" row
    await expect(name).toHaveAttribute('aria-expanded', 'true');
    await expect(name).toHaveAttribute('aria-controls', (await list.getAttribute('id')) ?? 'missing');
    // Inside the aria-modal dialog, so a screen reader can reach the options.
    expect(await list.evaluate((el) => el.parentElement?.getAttribute('role'))).toBe('dialog');

    await name.press('ArrowDown');
    await name.press('ArrowDown');
    const second = list.getByRole('option', { name: DRUGS[1].name });
    await expect(second).toHaveAttribute('aria-selected', 'true');
    await expect(name).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id')) ?? 'missing');
    await expect(name).toBeFocused();
    await checkA11y(page, 'add medication dialog (name suggestions open)', testInfo, { wcag22: true });

    await name.press('Enter');
    await expect(list).toHaveCount(0);
    await expect(name).toHaveValue(DRUGS[1].name);
    await expect(name).toHaveAttribute('aria-expanded', 'false');
    await expect(dialog).toBeVisible(); // Enter picked; it did not submit the form

    // Escape closes an open list without closing the dialog.
    await name.fill('ibup');
    await expect(list.getByRole('option')).toHaveCount(4); // 3 drugs + the "Use as typed" row
    await name.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(name).toHaveValue('ibup');
  });

  test('a search answer that arrives after focus moved on does not open the list', async ({
    page,
    circleId,
  }, testInfo) => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let answered = 0;
    await page.route('**/api/drugs/search**', async (route) => {
      await held;
      answered += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body });
    });
    const dialog = await openAddMedication(page, circleId);
    const name = dialog.getByRole('combobox', { name: /Medication name/i });
    const request = page.waitForRequest('**/api/drugs/search**');
    await name.fill('ibu');
    await request;
    await dialog.getByLabel(/Dosage/i).fill('200 mg');
    release();
    await expect.poll(() => answered).toBe(1);
    await expect(dialog.getByText('Searching medications')).toHaveCount(0);

    await expect(page.getByRole('listbox', { name: 'Medication suggestions' })).toHaveCount(0);
    await expect(name).toHaveAttribute('aria-expanded', 'false');
    await checkA11y(page, 'add medication dialog (focus moved past the name)', testInfo, { wcag22: true });

    // Back in the field, the answer is there without another request.
    await name.focus();
    await expect(page.getByRole('listbox', { name: 'Medication suggestions' }).getByRole('option')).toHaveCount(4); // 3 drugs + the "Use as typed" row
  });

  // TestFlight 1.4.0 (13) feedback (parity): "Searching" showed on every keystroke, and a name the
  // directory does not know must still offer a way forward.
  test('typing shows no "Searching" for a fast answer; no match offers the "as typed" row alone', async ({
    page,
    circleId,
  }) => {
    await page.route('**/api/drugs/search**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { drugs: [] } }) })
    );
    const dialog = await openAddMedication(page, circleId);
    const name = dialog.getByRole('combobox', { name: /Medication name/i });
    // Records whether the status line EVER appears while the caregiver types.
    await page.evaluate(() => {
      (window as unknown as { __sawSearching: boolean }).__sawSearching = false;
      new MutationObserver(() => {
        if (document.body.innerText.includes('Searching medications')) {
          (window as unknown as { __sawSearching: boolean }).__sawSearching = true;
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await name.pressSequentially('Tylon', { delay: 120 });
    const list = page.getByRole('listbox', { name: 'Medication suggestions' });
    await expect(list.getByRole('option')).toHaveCount(1);
    await expect(list.getByRole('option')).toHaveText('Use \u201CTylon\u201D as typed');
    expect(await page.evaluate(() => (window as unknown as { __sawSearching: boolean }).__sawSearching)).toBe(false);
    await list.getByRole('option').click();
    await expect(list).toHaveCount(0);
    await expect(name).toHaveValue('Tylon');
  });

  test('a SLOW answer shows "Searching" (clear still offered) until it lands', async ({ page, circleId }) => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route('**/api/drugs/search**', async (route) => {
      await held;
      await route.fulfill({ status: 200, contentType: 'application/json', body });
    });
    const dialog = await openAddMedication(page, circleId);
    const name = dialog.getByRole('combobox', { name: /Medication name/i });
    const request = page.waitForRequest('**/api/drugs/search**');
    await name.fill('ibu');
    await request;
    await expect(dialog.getByText('Searching medications')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Clear name' })).toBeVisible();
    release();
    await expect(page.getByRole('listbox', { name: 'Medication suggestions' }).getByRole('option')).toHaveCount(4);
    await expect(dialog.getByText('Searching medications')).toHaveCount(0);
  });
});
