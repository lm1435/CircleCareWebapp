import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

// Shared helpers of the doctor-report specs (one file per persona: `persona` is a worker option and cannot be set in a describe).

export async function armPrintCapture(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.print = () => {
      (window as unknown as { __ccPrinted?: boolean }).__ccPrinted = true;
    };
  });
}

export const printIframes = (page: Page) => page.locator('iframe[aria-hidden="true"]');

export async function readPrintedHtml(page: Page): Promise<string> {
  await expect(printIframes(page)).toHaveCount(1, { timeout: 25_000 });
  let html = '';
  await expect
    .poll(
      async () => {
        html = await page.evaluate(() => {
          const el = document.querySelector('iframe[aria-hidden="true"]') as HTMLIFrameElement | null;
          const doc = el?.contentDocument;
          if (!doc || doc.URL !== 'about:srcdoc' || doc.readyState === 'loading') return '';
          return doc.documentElement?.outerHTML ?? '';
        });
        return html.length > 0;
      },
      { timeout: 20_000, message: 'print iframe srcdoc document readable' }
    )
    .toBe(true);
  return html;
}

export const sw = (page: Page, name: string | RegExp) => page.getByRole('switch', { name });
export const createButton = (page: Page) => page.getByRole('button', { name: 'Create report' });

/** The page, settled: the Create button and the switches are laid out. */
export async function gotoReport(page: Page, circleId: string, from: string | null): Promise<void> {
  await page.goto(`/circles/${circleId}/report${from ? `?from=${from}` : ''}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: 'Report for the doctor' })).toBeVisible({ timeout: 25_000 });
  await expect(createButton(page)).toBeVisible({ timeout: 25_000 });
}

