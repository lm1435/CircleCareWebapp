import type { Page } from '@playwright/test';
import { expect } from './fixtures';

/**
 * First run helpers (1.4.6) for specs that pass THROUGH the first run on the way to what they test.
 * Language-agnostic: ids and test ids, never copy.
 *
 *   /welcome        the landing (never signed in on this browser): Get started -> /signup
 *   /signup         who > their first name (not for self-care) > time zone (not for self-care) > birthday (optional) > need > first item (or Skip) > account page
 *                   (Apple / Google / "Use email instead" + the required 18+/Terms box) > email form
 *   /circles empty  the same questions when signed in -> the circle forms (and the item is sent) -> Today
 *
 * The item is typed BEFORE the account; Today opens with no first-run wizard. The Create circle FORM is only the
 * header's "Create circle", for a further circle.
 */

export type FirstRunNeed = 'medication' | 'appointment' | 'task';

export interface FirstRunAnswers {
  /** null = "It's for me" (self-care, no name page). */
  name?: string | null;
  need?: FirstRunNeed;
  /** Item title; omitted = Skip for now. */
  item?: string;
}

/** A zone to pick under "Somewhere else": what to type in the search and the option to click (en-US, "City (GMT+x)"). */
export interface FirstRunZonePick {
  search: string;
  option: string | RegExp;
}
/** Phoenix never changes its offset (no DST), so its label is stable all year. */
export const PHOENIX: FirstRunZonePick = { search: 'Phoenix', option: 'Phoenix (GMT-7)' };

/**
 * The time zone page after the name (1.4.6, not for self-care): Continue on the browser's zone (automatic, no
 * `timezone` key on the create) unless a zone is given: "Somewhere else", search, pick, Continue.
 */
export async function answerTimezone(page: Page, pick?: FirstRunZonePick): Promise<void> {
  await expect(page.getByTestId('first-run-timezone')).toBeVisible();
  if (pick) {
    await page.getByTestId('fr-tz-elsewhere').click();
    const field = page.getByRole('combobox');
    await expect(field).toBeFocused();
    await field.fill(pick.search);
    await page.getByRole('option', { name: pick.option }).click();
  } else {
    await expect(page.getByTestId('fr-tz-browser')).toHaveAttribute('aria-checked', 'true');
  }
  await expect(page.getByTestId('fr-tz-continue')).toBeEnabled();
  await page.getByTestId('fr-tz-continue').click();
}

/** The birthday page after the name (after "Who" for self-care): "Skip for now" unless a date is given. */
export async function answerDob(page: Page, dob?: string): Promise<void> {
  await expect(page.getByTestId('first-run-dob')).toBeVisible();
  await expect(page.getByTestId('fr-dob-continue')).toBeDisabled();
  if (!dob) {
    await page.getByTestId('fr-dob-skip').click();
    return;
  }
  await page.locator('#fr-dob').fill(dob);
  await page.getByTestId('fr-dob-continue').click();
}

/** Who (+ their first name), their time zone (not self-care) and the birthday. */
export async function answerWho(
  page: Page,
  name: string | null = 'E2E Rosa',
  dob?: string,
  zone?: FirstRunZonePick
): Promise<void> {
  await expect(page.getByTestId('first-run-who')).toBeVisible({ timeout: 20_000 });
  if (name === null) {
    await page.getByTestId('fr-who-self').click();
    await answerDob(page, dob);
    return;
  }
  await page.getByTestId('fr-who-parent').click();
  await page.getByTestId('fr-name-input').fill(name);
  await page.getByTestId('fr-name-continue').click();
  await answerTimezone(page, zone);
  await answerDob(page, dob);
}

/** Need + the first item (a task at 09:00, a medication at Morning, an appointment at 10:00) or Skip for now. */
export async function answerNeedAndItem(page: Page, need: FirstRunNeed = 'task', item?: string): Promise<void> {
  await expect(page.getByTestId('first-run-need')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId(`fr-need-${need}`).click();
  await expect(page.getByTestId('first-run-item')).toBeVisible();
  if (!item) {
    await page.getByTestId('fr-item-skip').click();
    return;
  }
  await page.getByTestId('fr-item-title').fill(item);
  if (need === 'medication') {
    await page.locator('[data-testid="first-run-item"] [role="checkbox"]').first().click();
  } else if (need === 'appointment') {
    await page.locator('#fr-item-time').fill('10:00');
  }
  await expect(page.getByTestId('fr-item-add')).toBeEnabled();
  await page.getByTestId('fr-item-add').click();
}

/** Pages 2-5 in one go (default: E2E Rosa, a task, skipped). */
export async function answerFirstRunQuestion(page: Page, name: string | null = 'E2E Rosa', answers: FirstRunAnswers = {}): Promise<void> {
  await answerWho(page, name);
  await answerNeedAndItem(page, answers.need ?? 'task', answers.item);
}

/** Page 6 to the email form: tick the 18+/Terms box (and the health box when shown), then "Use email instead". */
export async function acceptAndUseEmail(page: Page): Promise<void> {
  await page.locator('#termsAccepted').check({ force: true });
  const health = page.locator('#healthDataConsent');
  if (await health.count()) await health.check({ force: true });
  await page.getByTestId('fr-account-email').click();
  await expect(page.getByTestId('signup-email-form')).toBeVisible();
}

/** Build 6: after the circle and first item are saved, the payoff holds the page until Continue. */
export async function passPayoff(page: Page): Promise<void> {
  await page.getByTestId('first-run-payoff-continue').click({ timeout: 30_000 });
}

/** The circle id in the URL once the moment has handed over to the new circle's Today. */
export async function waitForNewCircle(page: Page): Promise<string> {
  await page.waitForURL(/\/circles\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  return /\/circles\/([0-9a-f-]{36})$/.exec(page.url())![1];
}

/**
 * Signed in, /circles with NO circle -> the questions (Skip for now unless an item is given) -> the circle forms ->
 * the new circle. A free owner may be shown the onboarding paywall on the way (see `leavePaywallIfShown`).
 * Returns the new circle id.
 */
export async function startFirstCircle(page: Page, name: string | null = 'E2E Rosa', answers: FirstRunAnswers = {}): Promise<string> {
  await page.goto('/circles', { waitUntil: 'domcontentloaded' });
  await answerFirstRunQuestion(page, name, answers);
  await passPayoff(page);
  await page.waitForURL(/\/(circles\/[0-9a-f-]{36}|upgrade)/, { timeout: 30_000 });
  if (/\/upgrade/.test(page.url())) {
    // The paywall parks the circle; read it from Today after leaving.
    await leavePaywallIfShown(page);
  }
  return waitForNewCircle(page);
}

/** The onboarding paywall (free owner, first circle): "Continue free" (top corner, replaces the X), back to Today. */
export async function leavePaywallIfShown(page: Page): Promise<void> {
  if (!/\/upgrade/.test(page.url())) return;
  await page.getByTestId('upgrade-continue-free').click();
}

/**
 * Kept for specs written for 1.4.4/1.4.5: the first item is now asked BEFORE the circle exists, so there is no
 * first-item form on Today. A no-op that asserts no wizard is open.
 */
export async function completeFirstItem(page: Page): Promise<void> {
  await expect(page.getByTestId('first-run-all-set')).toHaveCount(0);
}
