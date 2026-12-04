import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { countRequests, dbQuery, sqlStr } from '../unhappy';

// ===========================================================================
// Email deep links, full matrix: https://my.circlecare.app/open/<target>?c=<circleId>&src=<tag>
// (backend/src/services/coachingEmailSender.ts builds them; src/lib/openLink.ts parses + resolves;
// src/pages/OpenLinkPage.tsx adds sign-in, the membership gate and analytics).
//
// Default persona (premiumOwner): TWO circles, so the circle list never auto-enters one, and the second
// circle proves `c` is honoured (not "whichever circle is first").
//
// Designed behaviours asserted here (read from OpenLinkPage / resolveOpenLink, not invented):
//   - each of the 13 targets with c=<mine> lands on that page (URL + the page's h1 / dialog);
//   - the landing URL never carries `src` and replaces /open in history (Back does not bounce to /open);
//   - target is case-insensitive; /open/<target>/<extra> resolves as <target>;
//   - unknown target + c=<mine> -> that circle's Today; unknown target or bare /open without c -> circle list;
//   - c=<a real circle I am not in>, a random uuid, a malformed c, or c repeated with DIFFERENT values ->
//     circle list, never a circle path from the link, and no request for the foreign circle is ever sent;
//   - new-circle ignores c entirely and opens the Create circle dialog on the list;
//   - signed out -> /login (no circle in the URL), then back to the SAME link's target after sign-in;
//     a foreign c still ends on the circle list after sign-in.
// The one-circle case (no c -> that circle) needs a single-circle persona: open-links-one-circle.spec.ts.
// ===========================================================================

type Expect = { url: (c: string) => RegExp; h1: RegExp | null; extra?: (page: Page) => Promise<void> };

const TARGETS: Record<string, Expect> = {
  today: { url: (c) => new RegExp(`/circles/${c}$`), h1: /^Today for / },
  meds: { url: (c) => new RegExp(`/circles/${c}/meds$`), h1: /meds$/ },
  history: {
    url: (c) => new RegExp(`/circles/${c}/meds\\?tab=history$`),
    h1: /meds$/,
    extra: async (page) =>
      expect(page.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true', {
        timeout: 20_000,
      }),
  },
  report: { url: (c) => new RegExp(`/circles/${c}/report\\?from=today$`), h1: /^Report for the doctor$/ },
  vitals: { url: (c) => new RegExp(`/circles/${c}/vitals$`), h1: /^Vitals$/ },
  calendar: { url: (c) => new RegExp(`/circles/${c}/calendar$`), h1: /^Calendar$/ },
  tasks: { url: (c) => new RegExp(`/circles/${c}/tasks$`), h1: /^Tasks$/ },
  notes: { url: (c) => new RegExp(`/circles/${c}/notes$`), h1: /^Notes$/ },
  emergency: { url: (c) => new RegExp(`/circles/${c}/emergency$`), h1: /^Emergency info$/ },
  documents: { url: (c) => new RegExp(`/circles/${c}/documents$`), h1: /^Documents$/ },
  members: { url: (c) => new RegExp(`/circles/${c}/members$`), h1: /^Care team$/ },
  activity: { url: (c) => new RegExp(`/circles/${c}/activity$`), h1: /^Activity$/ },
  'new-circle': {
    url: () => /\/circles$/,
    h1: null,
    extra: async (page) =>
      expect(page.getByRole('dialog').getByRole('heading', { name: 'New care circle' })).toBeVisible({
        timeout: 20_000,
      }),
  },
};

async function expectLanded(page: Page, target: string, circleId: string): Promise<void> {
  const e = TARGETS[target];
  await expect(page).toHaveURL(e.url(circleId), { timeout: 30_000 });
  if (e.h1) await expect(page.getByRole('heading', { level: 1 })).toHaveText(e.h1, { timeout: 25_000 });
  if (e.extra) await e.extra(page);
  expect(page.url()).not.toContain('src=');
  expect(page.url()).not.toContain('/open');
}

/** The circle list (both of the viewer's circles listed), and nothing from the link in the URL. */
async function expectCircleList(page: Page, circleId: string, secondCircleId: string): Promise<void> {
  await expect(page).toHaveURL(/\/circles$/, { timeout: 30_000 });
  await expect(page.locator(`a[href="/circles/${circleId}"]`).first()).toBeVisible({ timeout: 25_000 });
  await expect(page.locator(`a[href="/circles/${secondCircleId}"]`).first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** A live circle in this database that the viewer is NOT a member of and whose name differs from theirs. */
function foreignCircle(userId: string): { id: string; name: string } {
  const rows = dbQuery<{ id: string; name: string }>(
    `select c.id::text as id, c.name from care_circles c where c.archived_at is null ` +
      `and not exists (select 1 from circle_memberships m where m.circle_id = c.id and m.user_id = ${sqlStr(userId)}) ` +
      `and c.name not in (select c2.name from care_circles c2 join circle_memberships m2 on m2.circle_id = c2.id ` +
      `where m2.user_id = ${sqlStr(userId)}) order by c.created_at limit 1`
  );
  if (rows.length !== 1) throw new Error('precondition: no foreign circle in the local DB');
  return rows[0];
}

test.describe('open links: every target, signed in', () => {
  for (const target of Object.keys(TARGETS)) {
    test(`P: /open/${target}?c=<mine>&src=coach_* lands on ${target}`, async ({ page, circleId }) => {
      await page.goto(`/open/${target}?c=${circleId}&src=coach_${target.replace('-', '_')}`, {
        waitUntil: 'domcontentloaded',
      });
      await expectLanded(page, target, circleId);
    });
  }

  test('P: c=<my SECOND circle> opens that circle, not the first one', async ({ page, circleId, secondCircleId }) => {
    await page.goto(`/open/tasks?c=${secondCircleId}&src=coach_tasks`, { waitUntil: 'domcontentloaded' });
    await expectLanded(page, 'tasks', secondCircleId);
    expect(page.url()).not.toContain(circleId);
  });

  test('P: the landing replaces /open in history (Back returns to the previous page, not the link)', async ({
    page,
    circleId,
    secondCircleId,
  }) => {
    await page.goto('/circles', { waitUntil: 'domcontentloaded' });
    await expectCircleList(page, circleId, secondCircleId);
    await page.goto(`/open/notes?c=${circleId}&src=coach_notes`, { waitUntil: 'domcontentloaded' });
    await expectLanded(page, 'notes', circleId);
    await page.goBack();
    await expectCircleList(page, circleId, secondCircleId);
  });

  test('P: target is case-insensitive and a trailing path segment is ignored', async ({ page, circleId }) => {
    await page.goto(`/open/VITALS?c=${circleId}`, { waitUntil: 'domcontentloaded' });
    await expectLanded(page, 'vitals', circleId);
    await page.goto(`/open/calendar/extra/bits?c=${circleId}`, { waitUntil: 'domcontentloaded' });
    await expectLanded(page, 'calendar', circleId);
  });

  test('P: a repeated identical c is still that circle', async ({ page, circleId }) => {
    await page.goto(`/open/documents?c=${circleId}&c=${circleId}&src=a`, { waitUntil: 'domcontentloaded' });
    await expectLanded(page, 'documents', circleId);
  });

  test('P: src with odd characters never breaks the landing and never reaches the URL', async ({ page, circleId }) => {
    const odd = [
      '%3Cscript%3Ealert(1)%3C%2Fscript%3E',
      'coach_x%26c%3D00000000-0000-4000-8000-000000000000',
      'CoAcH-Streak.%F0%9F%92%8A',
      'a'.repeat(500),
      '',
      '%00%0A%0D',
      'coach_meds&src=other',
    ];
    for (const src of odd) {
      await page.goto(`/open/meds?c=${circleId}&src=${src}`, { waitUntil: 'domcontentloaded' });
      await expectLanded(page, 'meds', circleId);
      expect(page.url()).not.toMatch(/script|alert|coach|aaaa/i);
    }
  });

  test('N: unknown target with c=<mine> falls back to that circle\'s Today', async ({ page, circleId }) => {
    for (const t of ['nonsense', 'admin', '..%2F..%2Fprofile', '%3Cscript%3E']) {
      await page.goto(`/open/${t}?c=${circleId}&src=coach_x`, { waitUntil: 'domcontentloaded' });
      await expectLanded(page, 'today', circleId);
      expect(page.url()).not.toMatch(/admin|profile|script/);
    }
  });

  test('N: unknown target or bare /open without c -> circle list', async ({ page, circleId, secondCircleId }) => {
    for (const path of ['/open/nonsense?src=coach_x', '/open', '/open?src=coach_x']) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expectCircleList(page, circleId, secondCircleId);
    }
  });

  test('N: no c with TWO circles -> circle list (never guesses a circle)', async ({ page, circleId, secondCircleId }) => {
    await page.goto('/open/meds?src=coach_meds', { waitUntil: 'domcontentloaded' });
    await expectCircleList(page, circleId, secondCircleId);
  });

  test('N: c=<a real circle I am not in> -> circle list; the foreign circle is never requested or shown', async ({
    page,
    account,
    circleId,
    secondCircleId,
  }) => {
    const foreign = foreignCircle(account.userId);
    const foreignHits = countRequests(page, 'GET', new RegExp(foreign.id));
    for (const target of ['meds', 'today', 'emergency', 'documents', 'members']) {
      await page.goto(`/open/${target}?c=${foreign.id}&src=coach_${target}`, { waitUntil: 'domcontentloaded' });
      await expectCircleList(page, circleId, secondCircleId);
      expect(page.url()).not.toContain(foreign.id);
      await expect(page.getByTestId('circle-link-not-member')).toBeVisible();
      await expect(page.getByText(foreign.name, { exact: false })).toHaveCount(0);
    }
    await foreignHits.expectCount(0);
    foreignHits.dispose();
  });

  test('N: a random (non-existent) circle uuid -> circle list', async ({ page, circleId, secondCircleId }) => {
    await page.goto('/open/vitals?c=00000000-0000-4000-8000-00000000c1c1&src=x', { waitUntil: 'domcontentloaded' });
    await expectCircleList(page, circleId, secondCircleId);
    expect(page.url()).not.toContain('c1c1');
  });

  test('N: c repeated with DIFFERENT values (mine + foreign) is unusable -> circle list', async ({
    page,
    account,
    circleId,
    secondCircleId,
  }) => {
    const foreign = foreignCircle(account.userId);
    for (const q of [`c=${circleId}&c=${foreign.id}`, `c=${foreign.id}&c=${circleId}`, `c=${circleId}&c=${secondCircleId}`]) {
      await page.goto(`/open/meds?${q}&src=x`, { waitUntil: 'domcontentloaded' });
      await expectCircleList(page, circleId, secondCircleId);
    }
  });

  test('N: a malformed c is ignored safely (circle list, never a path built from it)', async ({
    page,
    circleId,
    secondCircleId,
  }) => {
    const bad = [
      '',
      '..%2F..%2Fadmin',
      'a%2Fb',
      `${circleId}%2Fmembers`,
      `${circleId}%3Fx%3D1`,
      '%27%3B%20drop%20table%20care_circles%3B--',
      'x'.repeat(3000),
      `${circleId.toUpperCase()}x`,
      'javascript:alert(1)',
    ];
    for (const c of bad) {
      await page.goto(`/open/vitals?c=${c}&src=x`, { waitUntil: 'domcontentloaded' });
      await expectCircleList(page, circleId, secondCircleId);
      expect(page.url()).not.toMatch(/admin|a\/b|vitals|members|drop|javascript/i);
    }
  });

  test('N: new-circle ignores c (even a foreign one) and opens Create on the list', async ({ page, account }) => {
    const foreign = foreignCircle(account.userId);
    await page.goto(`/open/new-circle?c=${foreign.id}&src=coach_new_circle`, { waitUntil: 'domcontentloaded' });
    await expectLanded(page, 'new-circle', '');
    expect(page.url()).not.toContain(foreign.id);
  });
});

test.describe('open links: signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  async function signIn(page: Page, email: string, password: string): Promise<void> {
    await page.getByLabel(/^Email/).fill(email);
    await page.getByLabel(/^Password/).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }

  test('P: sign-in first (no circle in the URL), then the SAME link\'s target', async ({ page, circleId, account }) => {
    await page.goto(`/open/report?c=${circleId}&src=coach_report`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 });
    expect(page.url()).not.toContain(circleId);
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(/Report for the doctor/);
    await signIn(page, account.email, account.password);
    await expectLanded(page, 'report', circleId);
  });

  test('N: signed out with a foreign c -> after sign-in, the circle list, never that circle', async ({
    page,
    account,
    circleId,
    secondCircleId,
  }) => {
    const foreign = foreignCircle(account.userId);
    await page.goto(`/open/meds?c=${foreign.id}&src=coach_meds`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 });
    await signIn(page, account.email, account.password);
    await expectCircleList(page, circleId, secondCircleId);
    expect(page.url()).not.toContain(foreign.id);
    await expect(page.getByText(foreign.name, { exact: false })).toHaveCount(0);
  });
});
