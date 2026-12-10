import type { Page } from '@playwright/test';

// Shared by how-to-emails.spec.ts and how-to-emails.view-only.spec.ts.

type Patch = { tips_email_question?: 'ask' | 'expired' | null; tips_emails_enabled?: boolean };

export async function patchMe(page: Page, patch: Patch): Promise<{ posted: string[] }> {
  const seen = { posted: [] as string[] };
  await page.route('**/api/users/me', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = await response.json();
    // GET /users/me answers { data: { user } }.
    Object.assign(body.data.user, patch);
    return route.fulfill({ response, json: body });
  });
  await page.route('**/api/users/me/tips-email-question', async (route) => {
    const { action } = route.request().postDataJSON() as { action: string };
    seen.posted.push(action);
    return route.fulfill({
      json: { success: true, data: { recorded: true, tips_email_question: null, tips_emails_enabled: action === 'yes' } },
    });
  });
  await page.route('**/api/users/me/tips-emails', async (route) => {
    const { enabled } = route.request().postDataJSON() as { enabled: boolean };
    return route.fulfill({
      json: { success: true, data: { recorded: true, tips_email_question: null, tips_emails_enabled: enabled } },
    });
  });
  return seen;
}
