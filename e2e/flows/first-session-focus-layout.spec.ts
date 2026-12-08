import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openNoteComposer, openNoteDetails, checkA11y } from '../helpers';

// 1.2.3 "first session focus", sections E + F — the parts jsdom cannot see.
//
//   F. Compact headers: the avatar sits LEFT of the name, in one row, on Home,
//      Profile and Circle settings; the name is never truncated.
//   E. Save always visible: the event form's Save is pinned in the dialog
//      footer (disabled until the required fields are filled) and the last
//      field scrolls fully clear of it; the Notes composer's Post row is a
//      sticky footer that stays above the floating nav pill.
//
// Non-destructive: nothing is saved.

const NAV_TIMEOUT = 20_000;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  expect(b, 'element has a layout box').not.toBeNull();
  return b!;
}

/** `avatar` is left of `name`, and the two share a row (their boxes overlap vertically). */
async function expectAvatarLeftOfName(avatar: Locator, name: Locator): Promise<void> {
  const a = await box(avatar);
  const n = await box(name);
  expect(a.x + a.width, 'avatar ends before the name starts').toBeLessThanOrEqual(n.x);
  const overlap = Math.min(a.y + a.height, n.y + n.height) - Math.max(a.y, n.y);
  expect(overlap, 'avatar and name are on the same row').toBeGreaterThan(0);
}

/** Nothing is cut off: the element shows all of its text. */
async function expectNotTruncated(el: Locator): Promise<void> {
  const clipped = await el.evaluate(
    (node) => // Height slack: a 32px title in a 35px line box reports scrollHeight +2 from the
    // font ascent/descent while overflow is visible and nothing is cut.
    node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 6
  );
  expect(clipped, 'text is not clipped').toBe(false);
  expect(await el.evaluate((node) => getComputedStyle(node).textOverflow)).not.toBe('ellipsis');
}

for (const viewport of [
  { label: 'desktop', width: 1280, height: 800 },
  { label: 'phone', width: 360, height: 740 },
]) {
  test.describe(`compact headers [${viewport.label}]`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('Today: the date eyebrow sits above the title, the title is never truncated, the header stays compact', async ({ page, circleId }) => {
      await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
      const hero = page.getByTestId('overview-hero');
      const name = hero.getByRole('heading', { level: 1 });
      await expect(name).toBeVisible({ timeout: NAV_TIMEOUT });
      await expect(name).toContainText(/^Today for /);
      await expectNotTruncated(name);
      const fontSize = await name.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(fontSize).toBeGreaterThanOrEqual(24);

      // "WEDNESDAY, OCTOBER 28" eyebrow, directly above the title and left-aligned with it.
      const eyebrow = hero.locator('p').first();
      await expect(eyebrow).toBeVisible();
      const n = await box(name);
      const e = await box(eyebrow);
      expect(e.y + e.height, 'the date eyebrow sits above the title').toBeLessThanOrEqual(n.y + 1);
      expect(Math.abs(e.x - n.x), 'and is left-aligned with it').toBeLessThanOrEqual(2);
      // No avatar / "Cared for by" stack any more: the whole header stays compact.
      await expect(hero.getByText('Cared for by')).toHaveCount(0);
      // The shared masthead: 44px chrome strip + a 32/38 title that may wrap to two lines on a phone.
      expect((await box(hero)).height).toBeLessThanOrEqual(170);
    });

    test('Profile: avatar left; name with its pencil beside it; email under; tight list; no page overflow', async ({
      page,
    }) => {
      await page.goto('/profile', { waitUntil: 'domcontentloaded' });
      const header = page.getByTestId('profile-header');
      const name = header.getByRole('heading', { level: 1 });
      await expect(name).toBeVisible({ timeout: NAV_TIMEOUT });
      const avatar = header.locator(':scope > span').first();
      await expectAvatarLeftOfName(avatar, name);
      await expectNotTruncated(name);

      const pencil = header.getByRole('button', { name: 'Edit name', exact: true });
      const n = await box(name);
      const p = await box(pencil);
      expect(p.x, 'pencil is right beside the name').toBeGreaterThanOrEqual(n.x + n.width - 1);
      expect(p.x - (n.x + n.width)).toBeLessThanOrEqual(12);
      expect(p.width).toBeGreaterThanOrEqual(44);
      expect(p.height).toBeGreaterThanOrEqual(44);

      // No plan pill in the header (owner 2026-11-09): the Subscription row shows the plan.
      await expect(header.getByTestId('profile-premium-chip')).toHaveCount(0);
      await expect(header.getByText('Premium', { exact: true })).toHaveCount(0);

      // Tight list (owner 2026-11-09): 24px from the header to the first group label, 28px from
      // the end of one group's card to the next label, 8px from a label to its card.
      const h = await box(header);
      const groupKeys = ['you', 'notifications', 'preferences', 'privacyAccount'];
      let prevBottom = h.y + h.height;
      for (const [i, key] of groupKeys.entries()) {
        const group = page.getByTestId(`settings-group-${key}`);
        const label = await box(group.getByRole('heading', { level: 2 }));
        const card = await box(group.getByRole('list'));
        expect(Math.abs(label.y - prevBottom - (i === 0 ? 24 : 28)), `gap above ${key}`).toBeLessThanOrEqual(1);
        expect(Math.abs(card.y - (label.y + label.height) - 8), `${key} label → card`).toBeLessThanOrEqual(1);
        prevBottom = card.y + card.height;
      }

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, 'no horizontal page scroll').toBeLessThanOrEqual(0);

      // The pencil opens the name fields (on the Account sub-page) and moves focus into them.
      await pencil.click();
      await expect(page).toHaveURL(/\/profile\/account$/);
      await expect(page.locator('#profile-first-name')).toBeFocused();
    });

    test('Circle settings: photo left of "Edit {{name}}", in the title row', async ({ page, circleId }) => {
      await page.goto(`/circles/${circleId}/settings`, { waitUntil: 'domcontentloaded' });
      const title = page.getByRole('heading', { level: 1, name: /^Edit / });
      await expect(title).toBeVisible({ timeout: NAV_TIMEOUT });
      const photo = page.getByTestId('edit-circle-photo');
      await expectAvatarLeftOfName(photo, title);
      await expectNotTruncated(title);
      // 64px: a little larger than Home's.
      expect((await box(photo)).width).toBeGreaterThanOrEqual(62);
      // The form starts right under the row — no big centred avatar in the card. Since 1.4.4 the owner can change the
      // photo on web too: one compact photo row (small avatar + "Change photo") sits between the title row and the
      // name field, so the name field is within 120px of that row and within 200px of the title.
      const field = page.locator('#recipient_name');
      const change = page.getByRole('button', { name: 'Change photo', exact: true });
      await expect(change).toBeVisible();
      const formTop = (await box(field)).y;
      const titleBottom = (await box(title)).y + (await box(title)).height;
      const changeBottom = (await box(change)).y + (await box(change)).height;
      expect(formTop - changeBottom).toBeLessThanOrEqual(120);
      expect(formTop - titleBottom).toBeLessThanOrEqual(200);
    });
  });
}

async function openNewEntry(page: Page, circleId: string, item: string): Promise<Locator> {
  await page.goto(`/circles/${circleId}`, { waitUntil: 'domcontentloaded' });
  const trigger = page.locator('aside').getByRole('button', { name: 'New', exact: true });
  await expect(trigger).toBeVisible({ timeout: NAV_TIMEOUT });
  await trigger.click();
  // The create menu labels its options Med / Appt / Task / Note.
  const label = ({ Medication: 'Med', Appointment: 'Appt' } as Record<string, string>)[item] ?? item;
  await page.getByRole('menuitem', { name: label, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  return dialog;
}

test.describe('Save is always visible on the add form', () => {
  // Wide enough for the sidebar's "New", and SHORT, so the form must scroll.
  test.use({ viewport: { width: 1280, height: 560 } });

  for (const item of ['Medication', 'Appointment', 'Task']) {
    test(`${item}: Save is pinned in the footer and always solid`, async ({
      page,
      circleId,
    }) => {
      const dialog = await openNewEntry(page, circleId, item);
      const save = dialog.getByTestId('add-event-save');
      const form = dialog.locator('#add-event-form');
      const scroller = form.locator('xpath=..');

      // On screen without scrolling, and solid (enabled, not aria-disabled)
      // even while the form is empty.
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect(save).toBeEnabled();
      await expect(save).not.toHaveAttribute('aria-disabled', 'true');
      expect(
        await scroller.evaluate((el) => el.scrollHeight > el.clientHeight),
        'the form is taller than the dialog body, so the footer has something to stay above'
      ).toBe(true);

      // Scrolled to the very end, the LAST field is fully clear of the footer
      // and Save has not moved.
      const before = await box(save);
      await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      const after = await box(save);
      // Sub-pixel slack: the dialog's open animation is still settling. A footer
      // that scrolled with the form would move by hundreds of px.
      expect(Math.abs(after.y - before.y)).toBeLessThan(2);
      const footerTop = (await box(dialog.locator('[data-modal-footer]'))).y;
      // A collapsed "More details" panel is `inert` and clipped to zero height (design pass 1.4.4: it
      // animates open instead of `hidden`), so its fields are not on screen: skip anything inside one.
      const lastField = form
        .locator(
          'input:visible:not([inert] *), textarea:visible:not([inert] *), select:visible:not([inert] *), button:visible:not([inert] *)'
        )
        .last();
      const last = await box(lastField);
      expect(last.y + last.height, 'last control ends above the footer').toBeLessThanOrEqual(footerTop);

      // Filling the required fields keeps it enabled, wherever the form is scrolled.
      await dialog.locator(item === 'Medication' ? '#medication_name' : '#title').fill('Layout check');
      if (item === 'Medication') {
        // a medication also needs its time; Save stays solid either way
        await expect(save).not.toHaveAttribute('aria-disabled', 'true');
        await dialog.getByRole('checkbox', { name: /Morning$/ }).click();
      }
      await expect(save).toBeEnabled();
      await expect(save).toBeInViewport({ ratio: 1 });

      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('button', { name: 'Discard' }).click(); // something was entered: Cancel asks
      await expect(dialog).toBeHidden({ timeout: 10_000 });
    });
  }
});

test.describe('Save is solid; pressing it with a field missing takes you to that field', () => {
  test.use({ viewport: { width: 1280, height: 560 } });

  test('Appointment: pressing Create focuses the empty title, shows its error and saves nothing', async ({
    page,
    circleId,
  }, testInfo) => {
    const dialog = await openNewEntry(page, circleId, 'Appointment');
    const save = dialog.getByTestId('add-event-save');
    const title = dialog.locator('#title');

    // Solid primary: enabled, no aria-disabled, no hint line, no error yet.
    await expect(save).not.toHaveAttribute('aria-disabled', 'true');
    await expect(save).toBeEnabled();
    await expect(dialog.getByTestId('add-event-save-missing')).toHaveCount(0);
    await expect(title).not.toHaveAttribute('aria-invalid', 'true');
    const look = await save.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, h: (el as HTMLElement).offsetHeight };
    });
    expect(look.bg, 'not the light paper fill').not.toBe('rgb(243, 239, 230)');
    // The standard md <Button>: 48.
    expect(look.h).toBeGreaterThanOrEqual(48);
    expect(look.h).toBeLessThan(56);

    // Scroll the form away from the title, then press Create.
    const scroller = dialog.locator('#add-event-form').locator('xpath=..');
    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await save.click();
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport();
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(title).toHaveAccessibleDescription(/Please enter a title\./);
    await expect(dialog.getByText('Please enter a title.')).toBeVisible();
    // Nothing was saved and the dialog is still open; Save is still solid.
    await expect(dialog).toBeVisible();
    await expect(save).not.toHaveAttribute('aria-disabled', 'true');

    await checkA11y(page, 'add-event-missing-title-error', testInfo);

    // Fixing the field clears the error.
    await title.fill('Missing field check');
    await expect(title).not.toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByText('Please enter a title.')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Discard' }).click(); // something was entered: Cancel asks
    await expect(dialog).toBeHidden({ timeout: 10_000 });
  });

  test('Medication: Add medication goes to the name, then to the time chips, each with its error', async ({
    page,
    circleId,
  }) => {
    const dialog = await openNewEntry(page, circleId, 'Medication');
    const save = dialog.getByTestId('add-event-save');
    await save.click();
    await expect(dialog.locator('#medication_name')).toBeFocused();
    await expect(dialog.locator('#medication_name')).toHaveAttribute('aria-invalid', 'true');
    await dialog.locator('#medication_name').fill('Missing field check');
    await expect(dialog.locator('#medication_name')).not.toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByText('Medications need a scheduled time.')).toHaveCount(0);
    await save.click();
    // The simple form's time is the chips (and "Other…", a picker): focus goes to the first time chip.
    await expect(dialog.getByRole('checkbox', { name: /Morning$/ })).toBeFocused();
    await expect(dialog.getByText('Medications need a scheduled time.')).toBeVisible();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Discard' }).click(); // something was entered: Cancel asks
    await expect(dialog).toBeHidden({ timeout: 10_000 });
  });

  test('footer Save and Cancel are the standard md Button: one height, at least 48px, also at 150% text', async ({
    page,
    circleId,
  }) => {
    // Design pass 2026-11-08 (f598891): the footer uses the standard <Button> (sm/md/lg, md min 48) with no
    // py-[10px]!/min-h-[48px]! overrides, so its padding scales with the text like every other Button.
    const dialog = await openNewEntry(page, circleId, 'Appointment');
    const save = dialog.getByTestId('add-event-save');
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    const height = (el: Locator) => el.evaluate((node) => (node as HTMLElement).offsetHeight);
    for (const rootSize of [null, '24px']) {
      if (rootSize) {
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size; // 150% text size
        }, rootSize);
      }
      const [s, c] = [await height(save), await height(cancel)];
      expect(s).toBeGreaterThanOrEqual(48);
      expect(s, 'Save and Cancel are one height').toBe(c);
      await expect(save).toBeInViewport();
    }
    await cancel.click();
  });
});

test.describe('New note form: Post is pinned in the dialog footer', () => {
  // The form with its "What kind of day?" row open is taller than what is left of a 360x520 viewport.
  test.use({ viewport: { width: 360, height: 520 } });

  test('Post stays on screen while the form (details open) is taller than the viewport', async ({
    page,
    circleId,
  }) => {
    await page.goto(`/circles/${circleId}/notes`, { waitUntil: 'domcontentloaded' });
    const body = await openNoteComposer(page);
    await openNoteDetails(page);
    const dialog = page.getByRole('dialog', { name: 'New note' });
    const post = dialog.getByRole('button', { name: 'Post', exact: true });
    await expect(post).toBeDisabled();
    await expect(post).toBeInViewport({ ratio: 1 });
    // Narrow: Post is the ONLY pinned button; Cancel is the end of the scrolling body (never two pinned).
    const pinned = dialog.locator('[data-modal-footer]:not([data-modal-footer="inline"])');
    await expect(pinned.getByRole('button')).toHaveCount(1);
    await expect(dialog.locator('[data-modal-footer="inline"]').getByRole('button', { name: 'Cancel' })).toHaveCount(1);
    expect(await post.evaluate((el) => (el as HTMLElement).offsetHeight)).toBeGreaterThanOrEqual(48);

    // The panel fits the viewport (the body scrolls UNDER the footer, never the footer off screen).
    const panel = await box(dialog);
    expect(panel.y + panel.height).toBeLessThanOrEqual(520 + 1);
    // Scroll the end of the details into view: Post is still on screen, and not over the field typed in.
    await dialog.getByRole('group', { name: 'Categories' }).scrollIntoViewIfNeeded();
    await expect(post).toBeInViewport({ ratio: 1 });
    const p = await box(post);
    const b = await box(body);
    expect(p.y).toBeGreaterThanOrEqual(b.y);

    await body.fill('Pinned footer check');
    await expect(post).toBeEnabled();
    await body.fill('');
  });
});
