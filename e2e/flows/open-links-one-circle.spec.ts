import { test, expect } from '../fixtures';
import { countRequests, dbQuery, sqlStr } from '../unhappy';

// Email deep links for a viewer with EXACTLY ONE circle (freeOwner persona). Companion of open-links.spec.ts
// (persona is per file).
//
// Designed behaviour (OpenLinkPage + resolveOpenLink + CirclePickerPage): a link WITHOUT a usable `c` resolves to
// the circle list, and the list auto-enters a lone circle. So no `c` (or a malformed `c`) lands on that
// circle's TODAY, not on the target page: only a `c` naming the circle opens the target itself. A well-formed
// foreign `c` stays on the list, which says why (flows/circle-link-not-member).

test.use({ persona: 'freeOwner' });

test.describe('open links: one circle', () => {
  test('P: no c -> lands in my only circle (its Today, by design: the list auto-enters it)', async ({
    page,
    circleId,
    account,
  }) => {
    expect(account.circleIds).toHaveLength(1);
    await page.goto('/open/meds?src=coach_meds', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}$`), { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Today for /, { timeout: 25_000 });
  });

  test('P: c=<my circle> still opens the target itself', async ({ page, circleId }) => {
    await page.goto(`/open/vitals?c=${circleId}&src=coach_vitals`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}/vitals$`), { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Vitals', { timeout: 25_000 });
  });

  test('N: a foreign c stays on the list with the "not in this circle" notice, never the foreign one', async ({ page, account }) => {
    const [foreign] = dbQuery<{ id: string }>(
      `select c.id::text as id from care_circles c where c.archived_at is null and not exists ` +
        `(select 1 from circle_memberships m where m.circle_id = c.id and m.user_id = ${sqlStr(account.userId)}) ` +
        `order by c.created_at limit 1`
    );
    expect(foreign?.id).toBeTruthy();
    const hits = countRequests(page, 'GET', new RegExp(foreign.id));
    await page.goto(`/open/emergency?c=${foreign.id}&src=coach_emergency`, { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByText(
        "That link is for a circle this account isn't in. Sign in with the account that got the email."
      )
    ).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/circles$/);
    expect(page.url()).not.toContain(foreign.id);
    await hits.expectCount(0);
    hits.dispose();
  });

  test('N: a malformed c lands in my circle\'s Today, not the target', async ({ page, circleId }) => {
    await page.goto('/open/documents?c=..%2F..%2Fadmin&src=x', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/circles/${circleId}$`), { timeout: 30_000 });
  });
});
