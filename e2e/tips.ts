import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';
import { sqlExec, sqlStr } from './db';
import { apiSession } from './unhappy';
import type { APIRequestContext } from '@playwright/test';

/**
 * Helpers for the TIPS specs (src/tips). Every spec in the suite runs with tips forced OFF (the `tipsOff` option in
 * e2e/fixtures.ts); a tips spec calls `test.use({ tipsOff: false })` and then `enableTips`.
 *
 * LOCAL DB ONLY: `resetTips` writes `users.tips_seen` / `tips_enabled` through the e2e database helper, which refuses
 * a non-local target (e2e/db.ts). The API route cannot downgrade a `done` guide, so a repeatable spec resets the
 * account's progress in the database and then switches tips on through the real route.
 */

export const GUIDE_ORDER = ['form_medication', 'form_appointment', 'form_task', 'today', 'menu_bar', 'care_nav'] as const;

/** Clear this account's tip progress and set the switch to `enabled` (default on), then confirm through the API. */
export async function resetTips(
  request: APIRequestContext,
  account: { email: string; password: string; userId: string },
  enabled = true
): Promise<void> {
  sqlExec(
    `update public.users set tips_seen = '{}'::jsonb, tips_enabled = ${enabled ? 'true' : 'false'} where id = ${sqlStr(account.userId)}::uuid;`
  );
  const api = await apiSession(request, account);
  const res = await api.get('/api/users/me');
  expect(res.ok(), 'GET /users/me').toBe(true);
  const body = (await res.json()) as { data: { user?: Record<string, unknown> } & Record<string, unknown> };
  const user = (body.data.user ?? body.data) as { tips_enabled?: boolean; tips_seen?: Record<string, string> };
  expect(user.tips_enabled, 'backend serves tips_enabled').toBe(enabled);
  expect(user.tips_seen ?? {}, 'tips_seen was reset').toEqual({});
}

/** What the account says about tips right now (through the real API). */
export async function tipsState(
  request: APIRequestContext,
  account: { email: string; password: string }
): Promise<{ enabled: boolean; seen: Record<string, string> }> {
  const api = await apiSession(request, account);
  const res = await api.get('/api/users/me');
  const body = (await res.json()) as { data: { user?: Record<string, unknown> } & Record<string, unknown> };
  const user = (body.data.user ?? body.data) as { tips_enabled: boolean; tips_seen: Record<string, string> };
  return { enabled: user.tips_enabled, seen: user.tips_seen ?? {} };
}

export const tipCard = (page: Page): Locator => page.getByTestId('tip-card');
export const tipProgress = (page: Page): Locator => page.getByTestId('tip-progress');
export const tipTitle = (page: Page): Locator => page.getByTestId('tip-title');
export const tipBody = (page: Page): Locator => page.getByTestId('tip-body');
export const tipNext = (page: Page): Locator => page.getByTestId('tip-next');
export const tipSkip = (page: Page): Locator => page.getByTestId('tip-skip');
export const tipOverlay = (page: Page): Locator => page.locator('[data-tip-overlay]');

/** The element a tip currently points at (the app marks it with `data-tip-target`). */
export const tipTarget = (page: Page, id: string): Locator => page.locator(`[data-tip-target="${id}"]`);

/** Wait until a guide is on screen and return its tip count ("1 of N"). */
export async function waitForGuide(page: Page, guide: string, timeout = 20_000): Promise<number> {
  await expect(page.locator(`[data-tip-overlay][data-tip-guide="${guide}"]`)).toBeVisible({ timeout });
  await expect(tipProgress(page)).toHaveText(/^1 of \d+$/);
  const text = (await tipProgress(page).textContent()) ?? '';
  return Number(/of (\d+)/.exec(text)![1]);
}

/**
 * On every tip the highlighted CONTROL itself must be visible inside the window: a drawn outline alone passed while the
 * control inside it was empty / invisible (the dark-theme Notifications bug on mobile). Checks the control is laid out, drawn
 * (visible, not transparent), inside the outline, and that the element under its centre is the control or part of it.
 */
export async function expectControlVisibleInWindow(page: Page): Promise<void> {
  const overlay = page.locator('[data-tip-overlay][data-tip-target-id]');
  const id = await overlay.getAttribute('data-tip-target-id');
  expect(id, 'the overlay names its target').toBeTruthy();
  const outline = await page.getByTestId('tip-outline').boundingBox();
  expect(outline, 'the window outline is drawn').not.toBeNull();
  const result = await page.evaluate(
    ([targetId, ox, oy, ow, oh]) => {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(`[data-tip-target="${targetId}"]`));
      for (const node of nodes) {
        const el = node.hasAttribute('data-tip-field')
          ? (node.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, select') ?? node)
          : node;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cs = getComputedStyle(el);
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        const under = Array.from(document.elementsFromPoint(cx, cy)).find((n) => !n.closest('[data-tip-overlay]'));
        return {
          found: true,
          visible: cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.5,
          inside: cx >= ox && cx <= ox + ow && cy >= oy && cy <= oy + oh,
          reachable: !!under && (under === el || el.contains(under) || under.contains(el)),
          // An icon-only control must actually draw its icon: some svg / img / text with a size.
          drawn: Array.from(el.querySelectorAll('svg, img, span, p')).some((c) => (c as HTMLElement).getBoundingClientRect().width > 0) || (el.textContent ?? '').trim().length > 0,
        };
      }
      return { found: false, visible: false, inside: false, reachable: false, drawn: false };
    },
    [id as string, outline!.x, outline!.y, outline!.width, outline!.height] as const
  );
  expect(result, `the control "${id}" is visible inside its window`).toEqual({ found: true, visible: true, inside: true, reachable: true, drawn: true });
}

/** Press Next until the guide ends; returns every tip title seen, in order. */
export async function walkGuide(page: Page): Promise<string[]> {
  const titles: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    await expect(tipCard(page)).toBeVisible();
    await expectControlVisibleInWindow(page);
    titles.push(((await tipTitle(page).textContent()) ?? '').trim());
    const label = ((await tipNext(page).textContent()) ?? '').trim();
    await tipNext(page).click();
    if (label === 'Done') break;
  }
  await expect(tipOverlay(page)).toHaveCount(0);
  return titles;
}

/** Count of times the page asked for the Notification API (the web must never). */
export async function installNotificationSpy(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __notifCalls: number; Notification?: unknown };
    w.__notifCalls = 0;
    const Original = w.Notification as undefined | { requestPermission?: (...a: unknown[]) => unknown };
    if (Original && typeof Original.requestPermission === 'function') {
      const orig = Original.requestPermission.bind(Original);
      Original.requestPermission = (...a: unknown[]) => {
        w.__notifCalls += 1;
        return orig(...a);
      };
    }
  });
  return () => page.evaluate(() => (window as unknown as { __notifCalls: number }).__notifCalls ?? 0);
}
