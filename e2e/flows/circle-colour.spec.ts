import type { Page, Route } from '@playwright/test';
import { test, expect } from '../fixtures';

// Circle colour: the owner and managers pick the care recipient's shared avatar colour. The backend
// field (`recipient_avatar_color`) may not be deployed where this runs, so the circle reads and the PATCH
// are answered here (route.fetch + a patched JSON body); nothing is written to the database.
//
//   owner:   the colour sits in the Edit circle form and rides its Save with the other fields.
//   manager: Edit circle shows ONLY the photo and the colour (own Save); the colour PATCH body is exactly that field,
//            and the photo goes through the photo routes (upload-url / DELETE), never the PATCH.
//
// Mobile twin: .maestro flow for the circle colour.

interface Seen {
  patches: Record<string, unknown>[];
}

/** Rewrite GET /api/circles and GET /api/circles/:id: serve the colour, and optionally the manager role. */
async function mockCircleReads(
  page: Page,
  circleId: string,
  state: { color: string | null; photo?: string | null },
  asManager: boolean,
  seen: Seen
): Promise<void> {
  const patch = (circle: Record<string, unknown>): Record<string, unknown> => ({
    ...circle,
    recipient_avatar_color: state.color,
    ...(state.photo !== undefined ? { recipient_photo_url: state.photo } : {}),
    ...(asManager
      ? {
          owner_id: '00000000-0000-4000-8000-000000000001',
          role: 'manager',
          viewer_role: 'manager',
          viewer_permissions: ['manage_members'],
          can_edit: true,
          view_only: false,
          // The fixture account is its own circle's care recipient on the real server: say it is not, or the page offers name / date of birth.
          viewer_can_edit_recipient_details: false,
        }
      : {}),
  });
  await page.route(/\/api\/circles(\/[^/?]+)?(\?.*)?$/, async (route: Route) => {
    const req = route.request();
    if (req.method() === 'PATCH') {
      const body = req.postDataJSON() as Record<string, unknown>;
      seen.patches.push(body);
      if ('recipient_avatar_color' in body) state.color = body.recipient_avatar_color as string | null;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { circle: { id: circleId, recipient_avatar_color: state.color } } }),
      });
      return;
    }
    if (req.method() !== 'GET') return route.fallback();
    // A read still in flight when the test ends (the page closes under it) is not a failure of the page.
    try {
      const response = await route.fetch();
      const json = (await response.json()) as { data?: { circle?: Record<string, unknown>; circles?: Record<string, unknown>[] } };
      if (json.data?.circle) json.data.circle = patch(json.data.circle);
      if (json.data?.circles) json.data.circles = json.data.circles.map(patch);
      await route.fulfill({ response, json });
    } catch {
      /* page closed */
    }
  });
}

test.describe('circle colour', () => {
  test('POSITIVE: the owner picks a colour in Edit circle, saves it, and clears it back to automatic', async ({
    page,
    circleId,
  }) => {
    const seen: Seen = { patches: [] };
    const state = { color: null as string | null };
    await mockCircleReads(page, circleId, state, false, seen);
    await page.goto(`/circles/${circleId}/settings`, { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Circle color' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Everyone in this circle sees it.')).toBeVisible();
    await page.getByTestId('avatar-color-plum').click();
    await expect(page.getByTestId('avatar-color-plum')).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Circle updated.')).toBeVisible({ timeout: 20_000 });
    expect(seen.patches.at(-1)).toMatchObject({ recipient_avatar_color: 'plum' });

    await page.getByRole('button', { name: 'Use automatic color' }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => seen.patches.length, { timeout: 15_000 }).toBe(2);
    expect(seen.patches[1]).toMatchObject({ recipient_avatar_color: null });
  });

  test('POSITIVE: a manager sees only the colour, and the PATCH carries only that field', async ({
    page,
    circleId,
  }) => {
    const seen: Seen = { patches: [] };
    const state = { color: null as string | null };
    await mockCircleReads(page, circleId, state, true, seen);
    await page.goto(`/circles/${circleId}/settings`, { waitUntil: 'domcontentloaded' });

    await expect(page.getByTestId('circle-color-section')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel('Care recipient name')).toHaveCount(0);
    await expect(page.getByLabel('Date of birth', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Time zone', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Danger zone')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Delete circle/ })).toHaveCount(0);

    // Keyboard: focus a swatch, arrow to the next, choose with Space, save with the button.
    await page.getByTestId('avatar-color-moss').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await page.getByTestId('circle-color-save').click();
    await expect(page.getByText('Circle updated.')).toBeVisible({ timeout: 20_000 });
    expect(seen.patches).toHaveLength(1);
    expect(Object.keys(seen.patches[0]!)).toEqual(['recipient_avatar_color']);
  });

  test('POSITIVE: a manager adds, then removes the photo; no PATCH is sent and the helper line follows the photo', async ({
    page,
    circleId,
  }) => {
    const seen: Seen = { patches: [] };
    const state = { color: 'plum' as string | null, photo: null as string | null };
    await mockCircleReads(page, circleId, state, true, seen);
    const photoCalls: string[] = [];
    await page.route(/\/api\/circles\/[^/?]+\/photo(\/upload-url)?(\?.*)?$/, async (route: Route) => {
      const req = route.request();
      photoCalls.push(`${req.method()} ${new URL(req.url()).pathname.replace(/^.*\/photo/, '/photo')}`);
      if (req.method() === 'POST') {
        // The route saves the photo itself; uploadUrl null = nothing to PUT (local dev shape).
        state.photo =
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { uploadUrl: null, token: null, path: 'circle/photo.png' } }),
        });
        return;
      }
      state.photo = null;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
    });
    await page.goto(`/circles/${circleId}/settings`, { waitUntil: 'domcontentloaded' });

    await expect(page.getByTestId('circle-photo-field')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('circle-color-photo-note')).toHaveCount(0);
    await page.getByTestId('circle-photo-input').setInputFiles({
      name: 'rose.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64'
      ),
    });
    await expect(page.getByTestId('circle-color-photo-note')).toHaveText('The color shows when there is no photo.');
    await page.getByTestId('circle-color-save').click();
    await expect.poll(() => photoCalls, { timeout: 15_000 }).toEqual(['POST /photo/upload-url']);
    expect(seen.patches).toHaveLength(0);

    await page.getByTestId('circle-photo-remove').click();
    await expect(page.getByTestId('circle-color-photo-note')).toHaveCount(0);
    await page.getByTestId('circle-color-save').click();
    await expect.poll(() => photoCalls, { timeout: 15_000 }).toEqual(['POST /photo/upload-url', 'DELETE /photo']);
    expect(seen.patches).toHaveLength(0);
  });

  test('NEGATIVE: a plain helper sees no colour editor', async ({ page, circleId }) => {
    const seen: Seen = { patches: [] };
    await page.route(/\/api\/circles\/[^/?]+(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const json = (await response.json()) as { data?: { circle?: Record<string, unknown> } };
      if (json.data?.circle) {
        json.data.circle = {
          ...json.data.circle,
          owner_id: '00000000-0000-4000-8000-000000000001',
          viewer_role: 'member',
          viewer_permissions: [],
          viewer_can_edit_recipient_details: false,
        };
      }
      await route.fulfill({ response, json });
    });
    await page.goto(`/circles/${circleId}/settings`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Only the circle owner can edit this')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('circle-color-section')).toHaveCount(0);
    expect(seen.patches).toHaveLength(0);
  });
});
