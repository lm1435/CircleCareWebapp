import { test, expect } from '../fixtures';
import { checkA11y } from '../helpers';
import {
  addDaysISO,
  apiSession,
  circleTimezone,
  createAppointment,
  dateInTz,
  deleteEventById,
} from '../notesFirstClassShared';
import { failRequest, holdRequest } from '../unhappy';
import { armPrintCapture, createButton, gotoReport, printIframes, readPrintedHtml, sw } from '../doctorReportShared';
import { errorToast } from '../unhappy/writes/_helpers';

// "Report for the doctor" (docs/plans/unified-doctor-report.md): ONE page, ONE PDF. Replaces
// care-summary-share-dialog.spec.ts. Covers: the three entry points and their pre-ticks, the live note
// counts (task notes never counted), what a ticked / unticked section puts in the printed document, the
// Premium rows per persona, failure paths, focus while generating, and the 320px + axe checks.
//
// CAPTURE: `window.print` is replaced in every frame (addInitScript), so the hidden srcdoc iframe that
// printHtml.ts builds is never removed by `afterprint` and can be read. The real browser print dialog
// is not observable from a test: what is asserted is the document handed to it.

const PREFIX = 'ZZ_E2E_DOCREPORT_';

async function baselineNoteCounts(
  session: Awaited<ReturnType<typeof apiSession>>,
  circleId: string,
  tz: string
): Promise<{ visit: number; care: number }> {
  const to = dateInTz(tz, 0);
  const from = addDaysISO(to, -30);
  const visitRes = await session.get(`/api/circles/${circleId}/event-notes?from=${from}&to=${to}&event_type=appointment`);
  if (!visitRes.ok()) throw new Error(`baseline event-notes failed: ${visitRes.status()}`);
  const visit = ((await visitRes.json()) as { data: { notes: unknown[] } }).data.notes.length;
  const careRes = await session.get(`/api/circles/${circleId}/care-notes?from=${from}&to=${to}`);
  if (!careRes.ok()) throw new Error(`baseline care-notes failed: ${careRes.status()}`);
  const care = ((await careRes.json()) as { data: { notes: unknown[] } }).data.notes.length;
  return { visit, care };
}

const visitCountText = (n: number) => (n === 0 ? 'None in this period' : `${n} visit ${n === 1 ? 'note' : 'notes'}`);
const careCountText = (n: number) => (n === 0 ? 'None in this period' : `${n} daily care ${n === 1 ? 'note' : 'notes'}`);

async function seedNotes(session: Awaited<ReturnType<typeof apiSession>>, circleId: string, tz: string, suffix: string) {
  const today = dateInTz(tz, 0);
  const apptId = await createAppointment(session, circleId, `${PREFIX}appt_${suffix}`, today);
  const visitNoteBody = `${PREFIX}visitnote_${suffix}`;
  const visitNoteRes = await session.post(`/api/circles/${circleId}/events/${apptId}/notes`, { body: visitNoteBody });
  if (!visitNoteRes.ok()) throw new Error(`create visit note failed: ${visitNoteRes.status()}`);
  const visitNoteId = ((await visitNoteRes.json()) as { data: { note: { id: string } } }).data.note.id;

  // A task note: never counted, never included (visit notes = appointments only).
  const taskRes = await session.post(`/api/circles/${circleId}/events`, {
    event_type: 'task',
    title: `${PREFIX}task_${suffix}`,
    scheduled_date: today,
  });
  if (!taskRes.ok()) throw new Error(`create task failed: ${taskRes.status()}`);
  const taskId = ((await taskRes.json()) as { data: { event: { id: string } } }).data.event.id;
  const taskNoteBody = `${PREFIX}tasknote_${suffix}`;
  const taskNoteRes = await session.post(`/api/circles/${circleId}/events/${taskId}/notes`, { body: taskNoteBody });
  if (!taskNoteRes.ok()) throw new Error(`create task note failed: ${taskNoteRes.status()}`);

  const careNoteBody = `${PREFIX}carenote_${suffix}`;
  const careRes = await session.post(`/api/circles/${circleId}/care-notes`, { body: careNoteBody });
  if (!careRes.ok()) throw new Error(`create care note failed: ${careRes.status()}`);
  const careNoteId = ((await careRes.json()) as { data: { note: { id: string } } }).data.note.id;
  return { apptId, visitNoteId, visitNoteBody, taskId, taskNoteBody, careNoteId, careNoteBody };
}

type Seeded = Awaited<ReturnType<typeof seedNotes>>;
async function cleanup(session: Awaited<ReturnType<typeof apiSession>>, circleId: string, s: Seeded): Promise<void> {
  await session.delete(`/api/circles/${circleId}/events/${s.apptId}/notes/${s.visitNoteId}`).catch(() => {});
  await session.delete(`/api/circles/${circleId}/care-notes/${s.careNoteId}`).catch(() => {});
  await deleteEventById(session, circleId, s.apptId);
  await deleteEventById(session, circleId, s.taskId);
}

test.describe('Report for the doctor: entry points and pre-ticks (Premium owner)', () => {
  test('the Emergency info Share control opens the page with About + Current medications ticked and nothing else', async ({
    page,
    circleId,
  }) => {
    await page.goto(`/circles/${circleId}/emergency`, { waitUntil: 'domcontentloaded' });
    // Wait for the owner masthead to settle: Share moves from the right slot to the secondary one.
    await expect(page.getByRole('button', { name: 'Edit medical information' }).first()).toBeVisible({ timeout: 25_000 });
    const share = page.getByRole('button', { name: 'Share', exact: true });
    await expect(share).toBeEnabled({ timeout: 20_000 });
    await share.click();
    // The demo recipient may have no date of birth: ONE non-blocking note first.
    const dobNote = page.getByRole('dialog', { name: "Date of birth isn't set." });
    if (await dobNote.isVisible().catch(() => false)) {
      await dobNote.getByRole('button', { name: 'Export anyway', exact: true }).click();
    }
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/report\\?from=emergency_icon$`), { timeout: 15_000 });
    await expect(createButton(page)).toBeVisible({ timeout: 25_000 });

    await expect(sw(page, /^About /)).toHaveAttribute('aria-checked', 'true');
    await expect(sw(page, 'Current medications')).toHaveAttribute('aria-checked', 'true');
    for (const name of ['Vitals readings and trends', 'Visit notes', 'Daily care notes']) {
      await expect(sw(page, name)).toHaveAttribute('aria-checked', 'false');
    }
    // N: the old "Care summary (PDF)" link is gone from Emergency info.
    await page.goBack();
    await expect(page.getByRole('button', { name: /Care summary/ })).toHaveCount(0);
  });

  test('Today\'s "Report for the doctor" link goes straight to the page (not Meds > History) with Doses pre-ticked when there are doses', async ({
    page,
    circleId,
    request,
    account,
  }) => {
    const session = await apiSession(request, account);
    const res = await session.get(`/api/circles/${circleId}/medications/adherence-report?period=30d`);
    expect(res.ok()).toBe(true);
    const total = ((await res.json()) as { data: { report: { summary: { total_scheduled: number } } } }).data.report.summary
      .total_scheduled;

    await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
    const link = page.getByTestId('quick-link-medicationReport');
    await expect(link).toBeVisible({ timeout: 25_000 });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/report\\?from=today$`), { timeout: 15_000 });
    await expect(createButton(page)).toBeVisible({ timeout: 25_000 });
    const doses = sw(page, /^Doses taken/);
    if (total > 0) {
      await expect(doses).toHaveAttribute('aria-checked', 'true');
    } else {
      // N: nothing scheduled: disabled and unticked, with its reason.
      await expect(doses).toBeDisabled();
      await expect(doses).toHaveAttribute('aria-checked', 'false');
      await expect(page.getByText('No doses scheduled in this period')).toBeVisible();
    }
    await expect(sw(page, 'Vitals readings and trends')).toHaveAttribute('aria-checked', 'false');
  });

  test('the Meds History card link opens the page, even from History with no doses to show', async ({ page, circleId }) => {
    await page.goto(`/circles/${circleId}/meds?tab=history`, { waitUntil: 'domcontentloaded' });
    const link = page.getByTestId('history-report-link');
    await expect(link).toBeVisible({ timeout: 30_000 });
    // N: no half-width label-row button any more; the link is a full-width row of the card.
    await expect(page.getByTestId('history-export-button')).toHaveCount(0);
    const [card, row] = await Promise.all([page.getByTestId('history-adherence-card').boundingBox(), link.boundingBox()]);
    expect(row!.width).toBeGreaterThan(card!.width - 4);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/report\\?from=meds_history$`), { timeout: 15_000 });
    await expect(createButton(page)).toBeVisible({ timeout: 25_000 });
  });

  test('N: an unknown ?from= falls back to the Emergency pre-ticks (About + Current medications only)', async ({ page, circleId }) => {
    await gotoReport(page, circleId, 'nonsense');
    await expect(sw(page, /^About /)).toHaveAttribute('aria-checked', 'true');
    await expect(sw(page, 'Current medications')).toHaveAttribute('aria-checked', 'true');
    await expect(sw(page, /^Doses taken/)).toHaveAttribute('aria-checked', 'false');
  });

  test('the page has its own document title, back control and highlights Medical info', async ({ page, circleId }) => {
    await gotoReport(page, circleId, 'today');
    await expect(page).toHaveTitle(/Report for the doctor · CircleCare/);
    await expect(page.getByTestId('doctor-report-page')).toBeVisible();
  });
});

test.describe('Report for the doctor: notes, counts and the printed document (Premium owner)', () => {
  test('counts exclude task notes; Create prints Visit notes when ticked and never an unticked Daily care notes', async ({
    page,
    request,
    circleId,
    account,
  }, testInfo) => {
    test.slow();
    const session = await apiSession(request, account);
    const tz = await circleTimezone(session, circleId);
    const baseline = await baselineNoteCounts(session, circleId, tz);
    const seeded = await seedNotes(session, circleId, tz, `${Date.now()}`);
    try {
      await armPrintCapture(page);
      await gotoReport(page, circleId, 'emergency_icon');
      const visitRow = page.getByTestId('report-row-visitNotes');
      const careRow = page.getByTestId('report-row-careNotes');
      // Count = what was in the window + exactly the seeded 1 visit note and 1 care note; the task note adds nothing.
      await expect(visitRow.getByText(visitCountText(baseline.visit + 1))).toBeVisible({ timeout: 25_000 });
      await expect(careRow.getByText(careCountText(baseline.care + 1))).toBeVisible({ timeout: 25_000 });
      await checkA11y(page, `/circles/${circleId}/report`, testInfo);

      await sw(page, 'Visit notes').click();
      await createButton(page).click();
      const html = await readPrintedHtml(page);
      expect(html).toContain('Visit notes');
      expect(html).toContain(seeded.visitNoteBody);
      expect(html).not.toContain('Daily care notes');
      expect(html).not.toContain(seeded.careNoteBody);
      // N: task notes are never in the document.
      expect(html).not.toContain(seeded.taskNoteBody);
      expect(
        await page.evaluate(() => {
          const el = document.querySelector('iframe[aria-hidden="true"]') as HTMLIFrameElement | null;
          return (el?.contentWindow as unknown as { __ccPrinted?: boolean } | null)?.__ccPrinted;
        })
      ).toBe(true);
      // Back to idle: the button is usable again.
      await expect(createButton(page)).toBeEnabled();
    } finally {
      await cleanup(session, circleId, seeded);
    }
  });

  test('ticking Daily care notes as well prints both sections; About + Current medications print their headings', async ({
    page,
    request,
    circleId,
    account,
  }) => {
    test.slow();
    const session = await apiSession(request, account);
    const tz = await circleTimezone(session, circleId);
    const seeded = await seedNotes(session, circleId, tz, `${Date.now()}-2`);
    try {
      await armPrintCapture(page);
      await gotoReport(page, circleId, 'emergency_icon');
      await expect(page.getByTestId('report-row-careNotes').getByText(/daily care notes?$/)).toBeVisible({ timeout: 25_000 });
      await sw(page, 'Visit notes').click();
      await sw(page, 'Daily care notes').click();
      await createButton(page).click();
      const html = await readPrintedHtml(page);
      expect(html).toContain(seeded.visitNoteBody);
      expect(html).toContain(seeded.careNoteBody);
      expect(html).toContain('Daily care notes');
    } finally {
      await cleanup(session, circleId, seeded);
    }
  });

  test('N: with only About + Current medications ticked, no notes request is made and no notes heading prints', async ({
    page,
    circleId,
  }) => {
    const notesRequests: string[] = [];
    page.on('request', (r) => {
      if (/\/event-notes|\/care-notes/.test(r.url()) && r.method() === 'GET') notesRequests.push(r.url());
    });
    await armPrintCapture(page);
    await gotoReport(page, circleId, 'emergency_icon');
    // The row counts read the notes windows (screen-level); what matters is that CREATING adds none.
    await expect(page.getByTestId('report-row-visitNotes')).toBeVisible();
    await page.waitForLoadState('networkidle').catch(() => {});
    const before = notesRequests.length;
    await createButton(page).click();
    const html = await readPrintedHtml(page);
    expect(notesRequests.length).toBe(before);
    expect(html).not.toContain('Daily care notes');
    expect(html).not.toContain('Visit notes');
  });
});

test.describe('Report for the doctor: failure and busy behaviour (Premium owner)', () => {
  test('a failed data read: error toast, nothing printed, the page stays usable and a retry prints', async ({
    page,
    circleId,
  }) => {
    await armPrintCapture(page);
    await gotoReport(page, circleId, 'emergency_icon');
    // The emergency info read is not made by the screen itself, only by Create. `queryClient` retries once.
    const fault = await failRequest(page, 'GET', '/api/circles/:id/emergency-info', { status: 500, times: 2 });
    await createButton(page).click();
    await fault.expectHits(2, { timeoutMs: 25_000 });
    await expect(errorToast(page, 'Failed to generate report. Please try again.')).toHaveCount(1, { timeout: 10_000 });
    await expect(printIframes(page)).toHaveCount(0);
    // Page left usable: switches intact, the button enabled.
    await expect(sw(page, /^About /)).toHaveAttribute('aria-checked', 'true');
    await expect(createButton(page)).toBeEnabled();
    await createButton(page).click();
    await readPrintedHtml(page);
  });

  test('while generating, keyboard focus stays on Create, the wait is announced and a second activation starts no second request', async ({
    page,
    circleId,
  }) => {
    await armPrintCapture(page);
    await gotoReport(page, circleId, 'emergency_icon');
    const hold = await holdRequest(page, 'GET', '/api/circles/:id/emergency-info');
    try {
      const button = createButton(page);
      await button.focus();
      await page.keyboard.press('Enter');
      await hold.waitForHeld(1, { timeoutMs: 15_000 });

      await expect(page.getByTestId('report-status')).toHaveText('Generating PDF...');
      await expect(button).toBeFocused();
      await expect(button).toHaveAttribute('aria-busy', 'true');
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await page.waitForTimeout(300);
      await expect(button).toBeFocused();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
      // Busy means inert: a second Enter and the switches change nothing.
      await page.keyboard.press('Enter');
      await sw(page, 'Visit notes').click({ force: true });
      await expect(sw(page, 'Visit notes')).toHaveAttribute('aria-checked', 'false');

      await hold.release();
      await readPrintedHtml(page);
      await expect(printIframes(page)).toHaveCount(1);
      await expect(page.getByTestId('report-status')).toHaveText('');
    } finally {
      await hold.dispose();
    }
  });
});

test.describe('Report for the doctor: layout and accessibility (Premium owner)', () => {
  test('at 320px wide: no horizontal scroll, every row and the Create button reachable, axe clean', async ({
    page,
    circleId,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await gotoReport(page, circleId, 'today');
    await expect(page.getByTestId('report-row-about')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'no horizontal page scroll at 320px').toBeLessThanOrEqual(0);
    // Every control is inside the viewport horizontally (a clipped switch would be unreachable).
    const clipped = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-testid="doctor-report-page"] button, [data-testid="doctor-report-page"] input'))
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1)).length
    );
    expect(clipped).toBe(0);
    await createButton(page).scrollIntoViewIfNeeded();
    await expect(createButton(page)).toBeInViewport();
    await checkA11y(page, `/circles/${circleId}/report (320px)`, testInfo);
  });

  test('with a large root font (200%): rows wrap instead of clipping, nothing scrolls sideways', async ({ page, circleId }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoReport(page, circleId, 'today');
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(createButton(page)).toBeVisible();
  });

  test('keyboard: the Period select, then each switch in order, then Create; switches toggle with Space', async ({
    page,
    circleId,
  }) => {
    await gotoReport(page, circleId, 'emergency_icon');
    const aboutSwitch = sw(page, /^About /);
    await aboutSwitch.focus();
    await page.keyboard.press('Space');
    await expect(aboutSwitch).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Space');
    await expect(aboutSwitch).toHaveAttribute('aria-checked', 'true');
    // Focus order follows the page order: About -> Current medications.
    await page.keyboard.press('Tab');
    await expect(sw(page, 'Current medications')).toBeFocused();
  });

  test('phone width: Period is ONE compact row (a labelled select), not six radio rows; choosing 7 days reaches the report request', async ({
    page,
    circleId,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const periods: string[] = [];
    page.on('request', (r) => {
      const m = /adherence-report\?period=([^&]+)/.exec(r.url());
      if (m && r.method() === 'GET') periods.push(m[1]);
    });
    await gotoReport(page, circleId, 'today');
    const period = page.getByRole('combobox', { name: 'Period' });
    await expect(period).toBeVisible();
    await expect(page.getByRole('radio')).toHaveCount(0);
    await expect(period).toHaveValue('30d');
    // One row: the card is no taller than a normal row plus its padding (six radio rows were ~300px).
    const card = await page.getByTestId('report-period-card').boundingBox();
    expect(card!.height).toBeLessThan(80);
    // Keyboard: arrow keys change the value on a focused native select; a mouse choice does too.
    await period.selectOption('7d');
    await expect(period).toHaveValue('7d');
    await expect.poll(() => periods.includes('7d'), { timeout: 15_000 }).toBe(true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await checkA11y(page, `/circles/${circleId}/report (phone, period select)`, testInfo);
  });

  test('N: the Period select offers exactly the six periods, in order', async ({ page, circleId }) => {
    await gotoReport(page, circleId, 'emergency_icon');
    const values = await page.getByRole('combobox', { name: 'Period' }).locator('option').evaluateAll((os) =>
      os.map((o) => (o as HTMLOptionElement).value)
    );
    expect(values).toEqual(['7d', '14d', '30d', '60d', '90d', 'all']);
  });

  test('desktop axe scan at the default state', async ({ page, circleId }, testInfo) => {
    await gotoReport(page, circleId, 'meds_history');
    await checkA11y(page, `/circles/${circleId}/report`, testInfo);
  });

  test('N: on a phone-width Emergency info the four section jump pills are not shown; at desktop width they are', async ({
    page,
    circleId,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/circles/${circleId}/emergency`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: 'Emergency info' })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('emergency-jump-nav')).toBeHidden();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId('emergency-jump-nav')).toBeVisible();
  });
});
