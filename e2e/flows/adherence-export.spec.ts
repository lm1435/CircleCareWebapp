import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  addDaysISO,
  circleTimezone,
  createDailyMedication,
  dateInTz,
  uniqueSuffix,
} from '../notesFirstClassShared';
import { countRequests, failRequest, holdRequest } from '../unhappy';
import { errorToast } from '../unhappy/writes/_helpers';
import {
  cookieLogin,
  createCircle,
  createScopedAccount,
  ownerApi,
  uniq,
  type ScopedAccount,
} from '../unhappy/auth-invites/_helpers';
import type { ApiSession } from '../unhappy';

// K15 (docs/plans/web-test-gaps-2026-09-29-reviewed.md): the doses-taken section of the report a
// caregiver hands to a clinician, now created from the unified "Report for the doctor" page
// (docs/plans/unified-doctor-report.md) with Doses ticked. The printed numbers must equal what the API
// says for the same period - compared to the API, never to a hard-coded
// denominator (memory project_adherence_denominator_fix.md: the window and the
// denominator have been wrong before).
//
// CAPTURE (same technique as flows/doctor-report.spec.ts):
// `window.print` is replaced in every frame, so the hidden srcdoc iframe
// printHtml.ts builds is never removed by `afterprint` and can be read.
//
// TIMEZONES: PW_E2E_TZ puts the BROWSER in a zone other than the recipient's
// (America/Denver for a scoped account). The report is built from API data and
// the recipient's zone; a viewer-frame slip changes the numbers.
if (process.env.PW_E2E_TZ) test.use({ timezoneId: process.env.PW_E2E_TZ });

async function armPrintCapture(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.print = () => {
      (window as unknown as { __ccPrinted?: boolean }).__ccPrinted = true;
    };
  });
}

const printIframes = (page: Page) => page.locator('iframe[aria-hidden="true"]');

interface PrintedReport {
  html: string;
  text: string;
  /** label -> value from the five `.stats` cells of the Doses taken section. */
  boxes: Record<string, string>;
  /** name -> [scheduled, taken, not marked, skipped, taken %] of the "By medication" row. */
  medRows: Record<string, string[]>;
}

async function readPrinted(page: Page): Promise<PrintedReport> {
  await expect(printIframes(page)).toHaveCount(1, { timeout: 25_000 });
  return page.evaluate(() => {
    const el = document.querySelector('iframe[aria-hidden="true"]') as HTMLIFrameElement | null;
    const doc = el?.contentDocument;
    if (!doc) throw new Error('print iframe not readable');
    const boxes: Record<string, string> = {};
    doc.querySelectorAll('.stats > div').forEach((b) => {
      const label = b.querySelector('.k')?.textContent?.trim() ?? '';
      const value = b.querySelector('.v')?.textContent?.trim() ?? '';
      boxes[label] = value;
    });
    const medRows: Record<string, string[]> = {};
    const byMedSection = Array.from(doc.querySelectorAll('section')).find(
      (sec) => sec.querySelector('h3')?.textContent?.trim() === 'By medication'
    );
    byMedSection?.querySelectorAll('tbody tr').forEach((tr) => {
      const cells = Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim() ?? '');
      medRows[cells[0]] = cells.slice(2);
    });
    return {
      html: doc.documentElement.outerHTML,
      text: doc.body.innerText ?? doc.body.textContent ?? '',
      boxes,
      medRows,
    };
  });
}

interface ApiReport {
  summary: {
    total_scheduled: number;
    taken: number;
    taken_late: number;
    not_marked: number;
    skipped: number;
    adherence_rate: number;
  };
  by_medication: { name: string; total: number; taken: number; not_marked: number; skipped: number; adherence_rate: number }[];
  start_date: string;
  end_date: string;
}

async function apiReport(api: ApiSession, circleId: string, period: string): Promise<ApiReport> {
  const res = await api.get(`/api/circles/${circleId}/medications/adherence-report?period=${period}`);
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { data: { report: ApiReport } }).data.report;
}

async function confirmDay(
  api: ApiSession,
  circleId: string,
  rootId: string,
  date: string,
  status: 'taken' | 'skipped'
): Promise<void> {
  const res = await api.post(`/api/circles/${circleId}/medications/confirm`, {
    event_id: date === '' ? rootId : `${rootId}_${date}`,
    status,
    scheduled_time: '08:00:00',
  });
  expect(res.ok(), `confirm ${date} ${status}: ${await res.text()}`).toBe(true);
}

async function openExport(page: Page, circleId: string): Promise<void> {
  // The History card's link is the entry point; it opens the report page with Doses ticked (Premium owner).
  await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: 'History' }).or(page.getByRole('button', { name: 'History', exact: true })).first().click();
  const link = page.getByRole('link', { name: 'Report for the doctor' });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click();
  await expect(page).toHaveURL(/\/report\?from=meds_history$/, { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Create report' })).toBeVisible({ timeout: 25_000 });
}

async function exportLast7(page: Page): Promise<void> {
  await page.getByTestId('report-period').selectOption('7d');
  const doses = page.getByRole('switch', { name: /^Doses taken/ });
  // Pre-ticked from Meds History on a Premium circle with doses.
  await expect(doses).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Create report' }).click();
}

test.describe('adherence report export', () => {
  test.setTimeout(120_000);
  let owner: ScopedAccount;
  let api: ApiSession;
  let circleId: string;
  let label: string;
  let tz: string;
  let medName: string;
  let rootId: string;

  // `page` is requested so the fixture that logs in the WORKER account has run
  // before cookieLogin replaces its session with the scoped owner's.
  test.beforeEach(async ({ page: _page, context, request, baseURL }) => {
    void _page;
    owner = await createScopedAccount('adh');
    api = await ownerApi(request, owner);
    label = uniq('adh');
    circleId = await createCircle(api, label);
    tz = await circleTimezone(api, circleId);
    medName = `ZZ_E2E_ADH_${uniqueSuffix()}`;
    const today = dateInTz(tz, 0);
    const day = (n: number) => addDaysISO(today, n);
    rootId = await createDailyMedication(api, circleId, medName, day(-6), { time: '08:00' });
    await confirmDay(api, circleId, rootId, day(-5), 'taken');
    await confirmDay(api, circleId, rootId, day(-4), 'skipped');
    await confirmDay(api, circleId, rootId, day(-3), 'taken');
    await cookieLogin(context, owner, baseURL);
  });

  test('the printed report equals the API report for the same period', async ({ page }) => {
    await armPrintCapture(page);
    await openExport(page, circleId);
    const before = await apiReport(api, circleId, '7d');
    // FALSIFICATION (done by hand, see the report): confirming one more dose HERE, between this
    // read and the export, must turn the tile assertions below red.
    // Not vacuous: what we confirmed is really in the numbers.
    expect(before.summary.taken).toBeGreaterThanOrEqual(2);
    expect(before.summary.skipped).toBe(1);
    expect(before.summary.total_scheduled).toBeGreaterThan(0);

    await exportLast7(page);
    const printed = await readPrinted(page);

    // Identity: recipient, medication, preparer.
    expect(printed.text).toContain(`E2E ${label}`);
    expect(printed.text).toContain(medName);
    expect(printed.text).toMatch(/Prepared .* by \S/);

    // The stat row is the API's numbers.
    const s = before.summary;
    expect(printed.boxes['Scheduled']).toBe(String(s.total_scheduled));
    expect(printed.boxes['Taken']).toBe(String(s.taken));
    expect(printed.boxes['Taken late']).toBe(String(s.taken_late));
    expect(printed.boxes['Not marked']).toBe(String(s.not_marked));
    expect(printed.boxes['Skipped']).toBe(String(s.skipped));
    // The sentence repeats them.
    expect(printed.text).toContain(`took ${s.taken} of ${s.total_scheduled} scheduled doses (${s.adherence_rate}%)`);
    // The by-medication row carries the same per-med counts.
    const med = before.by_medication.find((m) => m.name === medName);
    expect(med, 'the API lists the medication').toBeTruthy();
    expect(printed.medRows[medName]).toEqual([
      String(med!.total),
      String(med!.taken),
      String(med!.not_marked),
      String(med!.skipped),
      `${Math.round((med!.taken / med!.total) * 100)}%`,
    ]);
    // The period the report covers is the API's range, not the viewer's clock.
    expect(printed.html).toContain(before.start_date.slice(0, 4));
    // window.print() was really requested, on the iframe's own window.
    expect(
      await page.evaluate(() => {
        const el = document.querySelector('iframe[aria-hidden="true"]') as HTMLIFrameElement | null;
        return (el?.contentWindow as unknown as { __ccPrinted?: boolean } | null)?.__ccPrinted;
      })
    ).toBe(true);
  });

  test('a circle with nothing scheduled: the link is still reachable, Doses says so and cannot be ticked, nothing is printed unasked', async ({ page }) => {
    const emptyCircle = await createCircle(api, uniq('adhempty'));
    await armPrintCapture(page);
    await page.goto(`/circles/${emptyCircle}/meds`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: /'s meds$/, level: 1 }).first()).toBeVisible({ timeout: 25_000 });
    await page.getByRole('tab', { name: 'History' }).or(page.getByRole('button', { name: 'History', exact: true })).first().click();
    // The link is reachable even with no doses to show (mock 4: its own row under a divider).
    const link = page.getByRole('link', { name: 'Report for the doctor' });
    await expect(link).toBeVisible({ timeout: 25_000 });
    await expect(printIframes(page)).toHaveCount(0);
    await link.click();
    await expect(page.getByRole('button', { name: 'Create report' })).toBeVisible({ timeout: 25_000 });
    const doses = page.getByRole('switch', { name: /^Doses taken/ });
    await expect(doses).toBeDisabled({ timeout: 20_000 });
    await expect(doses).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByText('No doses scheduled in this period')).toBeVisible();
    // About + Current medications still produce a document (no blank, no doses section).
    await page.getByRole('button', { name: 'Create report' }).click();
    const printed = await readPrinted(page);
    expect(printed.text).not.toMatch(/scheduled doses/);
    expect(printed.boxes).toEqual({});
  });

  // WCAG 2.4.3: pressing Create must not natively disable it, or keyboard focus falls to <body> for the whole
  // wait. It is BUSY (aria-disabled, presses ignored) and focus stays on it.
  test('while generating, keyboard focus stays on Create and nothing can change the export', async ({ page }) => {
    await armPrintCapture(page);
    await openExport(page, circleId);
    await page.getByTestId('report-period').selectOption('7d');
    await expect(page.getByRole('switch', { name: /^Doses taken/ })).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
    // 7d is not cached: the report is fetched at Create time (the screen's own count read has it by now).
    const hold = await holdRequest(page, 'GET', '/api/circles/:id/emergency-info');
    const reads = countRequests(page, 'GET', '/api/circles/:id/emergency-info');
    try {
      const confirm = page.getByRole('button', { name: 'Create report' });
      await confirm.focus();
      await page.keyboard.press('Enter');
      await hold.waitForHeld(1, { timeoutMs: 15_000 });

      await expect(page.getByTestId('report-status')).toHaveText('Generating PDF...');
      await expect(confirm).toBeFocused();
      await expect(confirm).toHaveAttribute('aria-busy', 'true');
      await expect(confirm).toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByTestId('report-period')).toHaveAttribute('aria-disabled', 'true');
      await page.waitForTimeout(300);
      await expect(confirm).toBeFocused();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

      // Busy means inert: Enter again and a Period change change nothing (the controlled select snaps back).
      await page.keyboard.press('Enter');
      // Every other choice is a disabled <option>: it cannot be picked, with a pointer or the keyboard.
      // (Read the DOM property: Playwright's toBeDisabled/toBeEnabled also count the select's own aria-disabled.)
      const optionDisabled = (value: string): Promise<boolean> =>
        page.locator(`[data-testid="report-period"] option[value="${value}"]`).evaluate((o) => (o as HTMLOptionElement).disabled);
      expect(await optionDisabled('all')).toBe(true);
      expect(await optionDisabled('14d')).toBe(true);
      expect(await optionDisabled('7d')).toBe(false);
      // Playwright cannot pick a disabled option (it waits for it to become selectable, so the call times out).
      await expect(
        page.getByTestId('report-period').selectOption('all', { force: true, timeout: 1_500 })
      ).rejects.toThrow(/Timeout/);
      await expect(page.getByTestId('report-period')).toHaveValue('7d');
      await page.getByTestId('report-period').focus();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('report-period')).toHaveValue('7d');
      await confirm.focus();

      await hold.release();
      await readPrinted(page);
      // One document and one read: the second Enter while busy started no second export.
      await expect(printIframes(page)).toHaveCount(1);
      expect(reads.count).toBe(1);
    } finally {
      await hold.dispose();
    }
  });

  test('report fetch failure: error toast, nothing printed, the page stays usable and one click retries', async ({ page }) => {
    await armPrintCapture(page);
    await openExport(page, circleId);
    await page.getByTestId('report-period').selectOption('14d');
    await expect(page.getByRole('switch', { name: /^Doses taken/ })).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
    const fault = await failRequest(page, 'GET', '/api/circles/:id/emergency-info', { status: 500, times: 2 });
    await page.getByRole('button', { name: 'Create report' }).click();
    // queryClient's default `retry: 1`: a user-visible failure needs both attempts to fail.
    await fault.expectHits(2, { timeoutMs: 20_000 });
    await expect(errorToast(page, 'Failed to generate report. Please try again.')).toHaveCount(1, { timeout: 10_000 });
    await expect(printIframes(page)).toHaveCount(0);
    await expect(page.getByTestId('report-period')).toHaveValue('14d');
    await expect(page.getByRole('button', { name: 'Create report' })).toBeEnabled();
    // One click retries and prints.
    await page.getByRole('button', { name: 'Create report' }).click();
    await readPrinted(page);
  });

  // Day ratings: the report carries the period's Daily Care Note moods. Seeded
  // through the API (rated notes on recent days); the printed totals must
  // equal what was seeded, a note outside the 7-day window must not count.
  async function seedNote(day: string, mood: 'great' | 'good' | 'okay' | 'tough' | null, body?: string): Promise<void> {
    const res = await api.post(`/api/circles/${circleId}/care-notes`, {
      note_date: day,
      ...(mood ? { mood } : {}),
      ...(body ? { body } : {}),
    });
    expect(res.ok(), `seed note ${day}: ${await res.text()}`).toBe(true);
  }

  const dayRatingsTotals = (page: Page) =>
    page.evaluate(() => {
      const el = document.querySelector('iframe[aria-hidden="true"]') as HTMLIFrameElement | null;
      const doc = el?.contentDocument;
      const section = Array.from(doc?.querySelectorAll('section') ?? []).find(
        (sec) => sec.querySelector('h3')?.textContent?.trim() === 'Day ratings'
      );
      const table = section?.querySelector('table');
      if (!table) return null;
      const cells = Array.from(table.querySelectorAll('tbody tr:last-child td')).map((td) => td.textContent?.trim() ?? '');
      return cells;
    });

  test('POSITIVE: rated care notes in the period print a "Day ratings" section with the right totals', async ({ page }) => {
    const today = dateInTz(tz, 0);
    await seedNote(addDaysISO(today, -3), 'good');
    await seedNote(addDaysISO(today, -2), 'great');
    await seedNote(addDaysISO(today, -1), 'tough', `ZZ_E2E_BODY_${uniqueSuffix()}`);
    // OUTSIDE the 7-day window: must not be counted.
    await seedNote(addDaysISO(today, -20), 'tough');

    await armPrintCapture(page);
    await openExport(page, circleId);
    await exportLast7(page);
    const printed = await readPrinted(page);

    // (headings are upper-cased by CSS in innerText: read the markup)
    expect(printed.html).toContain('Day ratings');
    // Total row: label, then great, good, okay, tough.
    expect(await dayRatingsTotals(page)).toEqual(['Total', '1', '1', '0', '1']);
    // The note body never reaches the document.
    expect(printed.html).not.toContain('ZZ_E2E_BODY_');
  });

  test('NEGATIVE: no rated note in the period prints no "Day ratings" section', async ({ page }) => {
    const today = dateInTz(tz, 0);
    // A mood-less note inside the period and a rated one outside it.
    await seedNote(addDaysISO(today, -2), null, 'plain note, no rating');
    await seedNote(addDaysISO(today, -20), 'great');

    await armPrintCapture(page);
    await openExport(page, circleId);
    await exportLast7(page);
    const printed = await readPrinted(page);

    expect(printed.html).not.toContain('Day ratings');
    expect(await dayRatingsTotals(page)).toBeNull();
    // The rest of the report is intact.
    expect(printed.text).toContain(medName);
  });
});
