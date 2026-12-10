import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { APIRequestContext, BrowserContext, Locator, Page, Request } from '@playwright/test';
import { expect } from './fixtures';
import { sqlExec } from './db';
import { apiSession, dbQuery, sqlStr, type ApiSession } from './unhappy';
import { cookieLogin, createCircle, createScopedAccount, uniq } from './unhappy/auth-invites/_helpers';
import { openEditMedicationRows } from './helpers';

// ===========================================================================
// 1.4.6 schedule periods: shared by flows/medication-repeat-history*.spec.ts.
//
// Every test gets its OWN account and EMPTY circle (America/Denver = the suite's browser zone), so every
// number in the calendar, history, adherence and doctor-report reads belongs to the medications it seeded.
// "Past" = every day before today. Times: 00:05 has passed today, 23:55 is still to come.
// ===========================================================================

export const TZ = 'America/Denver';
export const PASSED = '00:05';
export const AHEAD = '23:55';

export const todayDay = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export function day(offset: number, from = todayDay()): string {
  const d = new Date(`${from}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
export const dow = (iso: string): number => new Date(`${iso}T12:00:00Z`).getUTCDay();
export const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const range = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => day(from + i));
export const longDate = (iso: string): string =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${iso}T12:00:00Z`)
  );

export interface World {
  api: ApiSession;
  circleId: string;
  userId: string;
  email: string;
}

export async function newWorld(
  context: BrowserContext,
  request: APIRequestContext,
  baseURL: string | undefined,
  label: string
): Promise<World> {
  const owner = await createScopedAccount(label);
  const api = await apiSession(request, owner);
  const circleId = await createCircle(api, uniq(label));
  sqlExec(
    `update users set timezone = ${sqlStr(TZ)} where id = ${sqlStr(owner.userId)}::uuid;
     update care_circles set timezone = ${sqlStr(TZ)} where id = ${sqlStr(circleId)}::uuid;`
  );
  await cookieLogin(context, owner, baseURL);
  return { api, circleId, userId: owner.userId, email: owner.email };
}

export async function createMed(
  w: World,
  name: string,
  opts: { start: string; time?: string; rule?: string | null; days?: number[]; dose?: string; end?: string; group?: string }
): Promise<string> {
  const res = await w.api.post(`/api/circles/${w.circleId}/events`, {
    event_type: 'medication',
    title: name,
    medication_name: name,
    medication_dosage: opts.dose ?? '10mg',
    scheduled_date: opts.start,
    scheduled_time: opts.time ?? PASSED,
    ...(opts.rule === null ? {} : { recurrence_rule: opts.rule ?? 'daily' }),
    ...(opts.days ? { recurrence_days: opts.days } : {}),
    ...(opts.end ? { recurrence_end_date: opts.end } : {}),
    notifications_enabled: false,
    ...(opts.group ? { refill_group_id: opts.group, track_refills: false } : {}),
  });
  expect(res.status(), `create ${name} ${opts.time}: ${await res.text()}`).toBe(201);
  return ((await res.json()) as { data: { event: { id: string } } }).data.event.id;
}

export async function mark(w: World, rootId: string, date: string, time = PASSED, status = 'taken'): Promise<void> {
  const res = await w.api.post(`/api/circles/${w.circleId}/medications/confirm`, {
    event_id: `${rootId}_${date}`,
    status,
    scheduled_time: `${time}:00`,
  });
  expect(res.ok(), `mark ${status} ${date}: ${await res.text()}`).toBe(true);
}

/** The usual past: taken -5, -3, -2, -1; skipped -4; every other day since the start not marked. */
export async function usualPast(w: World, rootId: string, time = PASSED): Promise<void> {
  for (const n of [-5, -3, -2, -1]) await mark(w, rootId, day(n), time);
  await mark(w, rootId, day(-4), time, 'skipped');
}

/** The hourly job is database-wide, so a row purged by a neighbour mid-run can fail it once: retry. */
export const materialize = (): void => {
  try {
    sqlExec('select materialize_recurring_instances();');
  } catch {
    sqlExec('select materialize_recurring_instances();');
  }
};

/**
 * The rows the hourly job leaves behind for a medication that has really been running: one per past day. (A
 * medication added with a back-dated start has none; the materializer only mints today and the next two days.)
 */
export function pastRows(rootId: string): void {
  const id = `${sqlStr(rootId)}::uuid`;
  sqlExec(
    `insert into calendar_events (circle_id, parent_event_id, event_type, title, medication_name, medication_dosage,
                                  scheduled_date, scheduled_time, created_by)
     select e.circle_id, e.id, e.event_type, e.title, e.medication_name, e.medication_dosage, d::date, e.scheduled_time,
            e.created_by
       from calendar_events e,
            generate_series(e.scheduled_date + 1, ${sqlStr(day(-1))}::date, interval '1 day') d
      where e.id = ${id}
        and not exists (select 1 from calendar_events c where c.parent_event_id = e.id and c.scheduled_date = d::date);`
  );
}

// --- Stored rows -------------------------------------------------------------

export interface RootRow {
  id: string;
  scheduled_date: string;
  scheduled_time: string;
  medication_dosage: string | null;
  medication_name: string;
  recurrence_rule: string | null;
  recurrence_days: number[] | null;
  recurrence_end_date: string | null;
  recurrence_anchor_date: string | null;
  recurrence_history: Array<{ from: string; to: string; rule: string; days: number[] | null; end: string | null }> | null;
}

export function root(rootId: string): RootRow {
  return dbQuery<RootRow>(
    `select id, scheduled_date::text, to_char(scheduled_time,'HH24:MI') as scheduled_time, medication_dosage,
            medication_name, recurrence_rule, recurrence_days, recurrence_end_date::text,
            recurrence_anchor_date::text, recurrence_history
       from calendar_events where id = ${sqlStr(rootId)}::uuid`
  )[0];
}

/** Everything stored for the circle that a save could touch: "writes nothing" compares this. */
export function storedState(circleId: string): unknown {
  const c = `${sqlStr(circleId)}::uuid`;
  return {
    events: dbQuery(
      `select id, parent_event_id, scheduled_date::text, scheduled_time::text, medication_name, medication_dosage,
              recurrence_rule, recurrence_days, recurrence_end_date::text, recurrence_anchor_date::text,
              recurrence_history, completed_at::text, removed_at::text, deleted_at::text, updated_at::text
         from calendar_events where circle_id = ${c} order by id`
    ),
    records: dbQuery(
      `select mc.* from medication_confirmations mc join calendar_events e on e.id = mc.event_id
        where e.circle_id = ${c} order by mc.id`
    ),
    feed: dbQuery(`select count(*)::int as n from activity_feed where circle_id = ${c}`),
  };
}

export const feedUpdates = (circleId: string): number =>
  dbQuery<{ n: number }>(
    `select count(*)::int as n from activity_feed where circle_id = ${sqlStr(circleId)}::uuid and action_type = 'medication_updated'`
  )[0].n;

// --- API reads ---------------------------------------------------------------

type Json = Record<string, any>;
async function data(w: World, p: string): Promise<Json> {
  const res = await w.api.get(`/api/circles/${w.circleId}${p}`);
  expect(res.ok(), `GET ${p}: ${res.status()} ${await res.text()}`).toBe(true);
  return ((await res.json()) as { data: Json }).data;
}

export async function calendar(w: World, from: string, to: string): Promise<Json[]> {
  return (await data(w, `/events?start_date=${from}&end_date=${to}&includeDiscontinued=true`)).events as Json[];
}

/** Dates on which the series has a dose in [from, to], per the calendar API (duplicates kept). */
export async function datesOf(w: World, rootId: string, from: string, to: string): Promise<string[]> {
  return (await calendar(w, from, to))
    .filter((e) => (e.id === rootId || e.parent_event_id === rootId || String(e.id).startsWith(`${rootId}_`)) && !e.removed_at)
    .map((e) => String(e.scheduled_date))
    .sort();
}

/** Everything the app reads about the days BEFORE today. */
export async function pastReads(w: World, rootIds: string[]): Promise<Json> {
  const today = todayDay();
  const events = await calendar(w, day(-30), day(-1));
  const cal = events
    .filter((e) => String(e.scheduled_date) < today)
    .map((e) =>
      [
        e.scheduled_date,
        String(e.scheduled_time ?? '').slice(0, 5),
        e.medication_name,
        e.recorded_dosage ?? e.medication_dosage,
        e.confirmation?.status ?? e.confirmation_status ?? e.latest_confirmation?.status ?? '-',
        e.completed_at ? 'done' : '-',
      ].join(' ')
    )
    .sort();
  const records = ((await data(w, '/medications/confirmations')).confirmations as Json[])
    .map((c) =>
      [
        c.id,
        c.status,
        c.confirmed_at,
        c.event?.scheduled_date ?? c.scheduled_date,
        String(c.event?.scheduled_time ?? c.scheduled_time ?? '').slice(0, 5),
        c.event?.medication_name ?? c.medication_name,
        c.event?.medication_dosage ?? c.medication_dosage,
      ].join(' ')
    )
    .sort();
  const adherence: Json = {};
  for (const id of rootIds) {
    const a = (await data(w, `/medications/${id}/adherence?days=30`)).adherence as Json;
    adherence[id] = {
      scheduled: a.scheduled,
      taken: a.taken,
      skipped: a.skipped,
      not_marked: a.not_marked,
      rate: a.adherence_rate,
    };
  }
  const r = (await data(w, '/medications/adherence-report?period=30d')).report as Json;
  const report = {
    end: r.end_date,
    summary: r.summary,
    byMedication: (r.by_medication as Json[])
      .map((m) => ({ id: m.id, taken: m.taken, skipped: m.skipped, not_marked: m.not_marked, total: m.total }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    daily: r.daily_breakdown,
    times: r.time_breakdown,
  };
  return { cal, records, adherence, report };
}

// --- Screens -----------------------------------------------------------------

export async function openDay(page: Page, circleId: string, offset: number): Promise<void> {
  await page.goto(`/circles/${circleId}/calendar`, { waitUntil: 'domcontentloaded' });
  const tabs = page.getByRole('tablist', { name: 'Calendar view' });
  await expect(tabs).toBeVisible({ timeout: 20_000 });
  await tabs.getByRole('tab', { name: 'Day' }).click();
  await expect(page.getByTestId('day-view').or(page.getByTestId('calendar-start-here'))).toBeVisible({ timeout: 20_000 });
  const button = page.getByRole('button', { name: offset < 0 ? 'Previous day' : 'Next day' });
  for (let i = 0; i < Math.abs(offset); i += 1) await button.click();
}

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();

async function dayRows(page: Page, name: string): Promise<string[]> {
  await page.waitForLoadState('networkidle');
  return (await page.getByTestId('day-event').filter({ hasText: name }).allInnerTexts()).map(clean).sort();
}

/** What the SCREEN shows about the past: calendar day rows of -1..-6 and the Meds History tab. */
export async function pastScreens(page: Page, w: World, name: string): Promise<Json> {
  const days: Json = {};
  await openDay(page, w.circleId, 0);
  for (let back = 1; back <= 6; back += 1) {
    await page.getByRole('button', { name: 'Previous day' }).click();
    days[`-${back}`] = await dayRows(page, name);
  }
  await page.goto(`/circles/${w.circleId}/meds?tab=history`, { waitUntil: 'domcontentloaded' });
  const rows = page.getByTestId('history-confirmation-row').or(page.getByTestId('history-dose-row'));
  await page.waitForLoadState('networkidle');
  const history = (await rows.allInnerTexts()).map(clean);
  return { days, history };
}

// --- The edit form -----------------------------------------------------------

export async function openEdit(page: Page, circleId: string, name: string, clock?: string): Promise<Locator> {
  await page.goto(`/circles/${circleId}/meds`, { waitUntil: 'domcontentloaded' });
  let row = page.getByTestId('med-time-row').filter({ hasText: name });
  if (clock) row = row.filter({ has: page.getByText(clock, { exact: true }) });
  await expect(row).toHaveCount(1, { timeout: 25_000 });
  await row.getByRole('button', { name: `More actions for ${name}` }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit medication' });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByTestId('edit-times-row')).toBeVisible({ timeout: 20_000 });
  await expect(dialog.locator('#medication_dosage')).not.toHaveValue('', { timeout: 20_000 });
  await openEditMedicationRows(dialog);
  return dialog;
}

export type Repeat = 'Every day' | 'Every week' | 'Every other day' | 'Days on / off' | 'Some days' | 'Once';

export async function chooseRepeat(dialog: Locator, repeat: Repeat): Promise<void> {
  if (repeat !== 'Every day' && repeat !== 'Every week') {
    const panel = dialog.getByTestId('repeat-custom-panel');
    if (!(await panel.isVisible())) await dialog.getByTestId('repeat-custom').click();
    await panel.getByRole('radio', { name: repeat, exact: true }).click();
    return;
  }
  await dialog.getByRole('radio', { name: repeat, exact: true }).click();
}

/** "Some days": leaves exactly `days` checked, as far as the picker allows (a locked chip stays on). */
export async function chooseWeekdays(dialog: Locator, days: number[]): Promise<void> {
  await chooseRepeat(dialog, 'Some days');
  // Check the wanted ones first so the set is never empty, then clear the rest.
  for (const wanted of [true, false]) {
    for (let d = 0; d < 7; d += 1) {
      if (days.includes(d) !== wanted) continue;
      const box = dialog.getByRole('checkbox', { name: WEEKDAY[d], exact: true });
      if ((await box.getAttribute('aria-checked')) === String(wanted)) continue;
      if ((await box.getAttribute('aria-disabled')) === 'true') continue;
      await box.click();
      await expect(box).toHaveAttribute('aria-checked', String(wanted));
    }
  }
}

export interface ScheduleCall {
  dry: boolean;
  body: Json;
}

export function watchWrites(page: Page): { schedule: ScheduleCall[]; patches: Json[] } {
  const seen = { schedule: [] as ScheduleCall[], patches: [] as Json[] };
  page.on('request', (r: Request) => {
    if (r.method() === 'POST' && /\/medications\/[^/]+\/schedule$/.test(new URL(r.url()).pathname)) {
      const body = r.postDataJSON() as Json;
      seen.schedule.push({ dry: body.dry_run === true, body });
    }
    if (r.method() === 'PATCH' && /\/api\/circles\/[^/]+\/events\//.test(r.url())) seen.patches.push(r.postDataJSON() as Json);
  });
  return seen;
}

/** Save, accepting the "Time already passed" notice when the form shows it. */
export async function pressSave(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId('add-event-save').click();
  await passedNotice(page);
}
export async function passedNotice(page: Page): Promise<void> {
  const notice = page.getByRole('dialog', { name: 'Time already passed' });
  if (await notice.waitFor({ state: 'visible', timeout: 1_500 }).then(() => true).catch(() => false)) {
    await notice.getByRole('button', { name: 'Save anyway' }).click();
  }
}

export async function saveAndClose(page: Page, dialog: Locator): Promise<void> {
  await pressSave(page, dialog);
  await expect(dialog).toBeHidden({ timeout: 25_000 });
}

export const question = (page: Page): Locator =>
  page.getByRole('dialog').filter({ has: page.getByTestId('linked-edit-question') });

export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PW_SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(2_500); // let the launch splash and dialog fades finish
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}
