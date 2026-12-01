import type { Page } from '@playwright/test';
import { test, expect, uniqueLabel } from '../fixtures';
import { apiSession, type ApiSession } from '../unhappy';

// ===========================================================================
// EMERGENCY INFO "…" MENU (1.4.4) — each insurance / doctor / contact card has
// a per-item menu: Edit, Make primary (only while not primary), Delete (confirm
// first). Real backend; every step is read back from GET /emergency-info.
//   - Make primary on a non-primary plan / contact flips the primary flag and
//     clears the old one (single primary);
//   - Make primary on an additional doctor PATCHes the doctor and the old
//     primary is demoted (primary_doctor_name changes);
//   - the primary item has NO Make primary entry;
//   - Delete -> Cancel writes nothing; Delete -> confirm removes only that item;
//   - Edit from the menu opens the edit dialog;
//   - the card body: a plain click opens Edit, but a drag that SELECTS text
//     (copying a member ID) does not, and a click that only dismisses an open
//     "…" menu does not either.
// Records are seeded on this worker's isolated circle and the original arrays are
// PUT back in `finally`. Names are run-unique.
//
// FALSIFY: PW_FALSIFY=emergency-item-menu makes the cancel check also expect a
// removal, which must go red.
// ===========================================================================

const FALSIFY = new Set((process.env.PW_FALSIFY ?? '').split(',').filter(Boolean));

type Json = Record<string, unknown>;

async function readInfo(api: ApiSession, circleId: string): Promise<Json> {
  const res = await api.get(`/api/circles/${circleId}/emergency-info`);
  expect(res.ok(), `GET emergency-info → ${res.status()}`).toBe(true);
  const body = (await res.json()) as { data?: { emergency_info?: Json | null } };
  return body.data?.emergency_info ?? {};
}

async function putFields(api: ApiSession, circleId: string, fields: Json): Promise<void> {
  const res = await api.put(`/api/circles/${circleId}/emergency-info`, fields);
  expect(res.ok(), `PUT emergency-info → ${res.status()} ${await res.text()}`).toBe(true);
}

async function gotoEmergency(page: Page, circleId: string): Promise<void> {
  await page.goto(`/circles/${circleId}/emergency`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Emergency info' })).toBeVisible({ timeout: 20_000 });
}

const trigger = (page: Page, name: string) =>
  page.getByRole('button', { name: `Actions for ${name}`, exact: true });

const isEmergencyPut = (circleId: string) => (r: { request(): { method(): string }; url(): string }): boolean =>
  r.request().method() === 'PUT' && new URL(r.url()).pathname === `/api/circles/${circleId}/emergency-info`;

interface ArrayKind {
  field: 'insurance_plans' | 'emergency_contacts';
  key: 'carrier' | 'name';
  noun: 'insurance' | 'contact';
  make: (name: string, primary: boolean) => Json;
  removeTitle: string;
  editTitle: string;
}

const KINDS: ArrayKind[] = [
  {
    field: 'insurance_plans',
    key: 'carrier',
    noun: 'insurance',
    make: (carrier, primary) => ({ carrier, policy_number: 'P-1', is_primary: primary }),
    removeTitle: 'Remove insurance',
    editTitle: 'Edit insurance',
  },
  {
    field: 'emergency_contacts',
    key: 'name',
    noun: 'contact',
    make: (name, primary) => ({
      name,
      relationship: 'Daughter',
      phone: '(303) 555-0101',
      country_code: '+1',
      is_primary: primary,
    }),
    removeTitle: 'Remove contact',
    editTitle: 'Edit emergency contact',
  },
];

for (const kind of KINDS) {
  test(`${kind.noun}: menu hides Make primary on the primary, Make primary flips it, Cancel keeps, Delete removes`, async ({
    page,
    request,
    account,
    circleId,
  }) => {
    test.slow();
    const api = await apiSession(request, account);
    const tag = uniqueLabel(`Menu ${kind.noun}`);
    const first = `${tag} first`;
    const second = `${tag} second`;
    const original = ((await readInfo(api, circleId))[kind.field] as Json[] | null) ?? [];
    // Seed with every existing record demoted so exactly ONE record is primary.
    const seeded = [
      ...original.map((x) => ({ ...x, is_primary: false })),
      kind.make(first, true),
      kind.make(second, false),
    ];
    await putFields(api, circleId, { [kind.field]: seeded });
    const primaryOf = async (): Promise<string[]> =>
      (((await readInfo(api, circleId))[kind.field] as Json[]) ?? [])
        .filter((x) => x.is_primary)
        .map((x) => String(x[kind.key]));

    try {
      await gotoEmergency(page, circleId);

      // The primary has no Make primary; the other one has it.
      await trigger(page, first).click();
      await expect(page.getByRole('menu')).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Make primary' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(trigger(page, first)).toBeFocused();

      // Edit from the menu opens the dialog (no write).
      await trigger(page, second).click();
      await page.getByRole('menuitem', { name: `Edit ${kind.noun} ${second}`, exact: true }).click();
      await expect(page.getByRole('dialog', { name: kind.editTitle })).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });

      // Make primary: one PUT, then exactly the second record is primary.
      await trigger(page, second).click();
      const [made] = await Promise.all([
        page.waitForResponse(isEmergencyPut(circleId), { timeout: 20_000 }),
        page.getByRole('menuitem', { name: 'Make primary' }).click(),
      ]);
      expect(made.ok(), `Make primary → ${made.status()}`).toBe(true);
      expect(await primaryOf(), 'single primary, the second one').toEqual([second]);
      // The card that is now primary no longer offers it; the old primary does.
      await trigger(page, second).click();
      await expect(page.getByRole('menuitem', { name: 'Make primary' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await trigger(page, first).click();
      await expect(page.getByRole('menuitem', { name: 'Make primary' })).toBeVisible();
      await page.keyboard.press('Escape');

      // Delete -> Cancel: nothing written, both still there.
      const before = (await readInfo(api, circleId))[kind.field] as Json[];
      await trigger(page, first).click();
      await page.getByRole('menuitem', { name: `Delete ${kind.noun} ${first}`, exact: true }).click();
      const confirm = page.getByRole('dialog', { name: kind.removeTitle });
      await expect(confirm).toBeVisible({ timeout: 15_000 });
      await confirm.getByRole('button', { name: 'Cancel', exact: true }).last().click();
      await expect(confirm).toBeHidden({ timeout: 15_000 });
      const afterCancel = (await readInfo(api, circleId))[kind.field] as Json[];
      expect(JSON.stringify(afterCancel), 'Cancel wrote nothing').toBe(JSON.stringify(before));
      if (FALSIFY.has('emergency-item-menu')) {
        expect(afterCancel.map((x) => x[kind.key])).not.toContain(first);
      }
      await expect(trigger(page, first)).toBeVisible();

      // Delete -> confirm: only that record goes.
      await trigger(page, first).click();
      await page.getByRole('menuitem', { name: `Delete ${kind.noun} ${first}`, exact: true }).click();
      const confirm2 = page.getByRole('dialog', { name: kind.removeTitle });
      await expect(confirm2).toBeVisible({ timeout: 15_000 });
      const [deleted] = await Promise.all([
        page.waitForResponse(isEmergencyPut(circleId), { timeout: 20_000 }),
        confirm2.getByRole('button', { name: 'Delete', exact: true }).click(),
      ]);
      expect(deleted.ok(), `Delete → ${deleted.status()}`).toBe(true);
      await expect(trigger(page, first)).toHaveCount(0, { timeout: 20_000 });
      const names = (((await readInfo(api, circleId))[kind.field] as Json[]) ?? []).map((x) => x[kind.key]);
      expect(names).not.toContain(first);
      expect(names).toContain(second);
    } finally {
      await putFields(api, circleId, { [kind.field]: original });
    }
  });
}

test('doctor: the primary has no Make primary; Make primary on an additional doctor swaps the primary', async ({
  page,
  request,
  account,
  circleId,
}) => {
  test.slow();
  const api = await apiSession(request, account);
  const tag = uniqueLabel('Menu doctor');
  const chen = `${tag} primary`;
  const patel = `${tag} additional`;
  const base = `/api/circles/${circleId}/providers`;
  const before = await readInfo(api, circleId);
  const originalPrimaryId = (before.primary_doctor_id as string | null | undefined) ?? null;

  const a = await api.post(base, { name: chen, specialty: 'Cardiology', is_primary: true });
  expect(a.ok(), `POST provider → ${a.status()} ${await a.text()}`).toBe(true);
  const chenId = ((await a.json()) as { data: { provider: { id: string } } }).data.provider.id;
  const b = await api.post(base, { name: patel, specialty: 'Neurology', is_primary: false });
  expect(b.ok(), `POST provider → ${b.status()}`).toBe(true);
  const patelId = ((await b.json()) as { data: { provider: { id: string } } }).data.provider.id;

  try {
    await gotoEmergency(page, circleId);

    await trigger(page, chen).click();
    await expect(page.getByRole('menuitem', { name: 'Make primary' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await trigger(page, patel).click();
    const [patched] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `${base}/${patelId}`,
        { timeout: 20_000 }
      ),
      page.getByRole('menuitem', { name: 'Make primary' }).click(),
    ]);
    expect(patched.ok(), `PATCH provider → ${patched.status()}`).toBe(true);
    const after = await readInfo(api, circleId);
    expect(after.primary_doctor_name, 'the additional doctor is now the primary').toBe(patel);
    expect(JSON.stringify(after.additional_doctors ?? [])).toContain(chen);

    // The old primary now offers Make primary; the new one does not.
    await trigger(page, chen).click();
    await expect(page.getByRole('menuitem', { name: 'Make primary' })).toBeVisible();
    await page.keyboard.press('Escape');
    await trigger(page, patel).click();
    await expect(page.getByRole('menuitem', { name: 'Make primary' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Delete -> Cancel keeps the doctor (no archive call).
    let archived = false;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/archive')) archived = true;
    });
    await trigger(page, chen).click();
    await page.getByRole('menuitem', { name: `Delete doctor ${chen}`, exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Remove doctor' });
    await expect(confirm).toBeVisible({ timeout: 15_000 });
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    await expect(confirm).toBeHidden({ timeout: 15_000 });
    expect(archived, 'Cancel made no archive call').toBe(false);
    await expect(trigger(page, chen)).toBeVisible();
  } finally {
    if (originalPrimaryId) {
      await api.patch(`${base}/${originalPrimaryId}`, { is_primary: true });
    }
    await api.post(`${base}/${chenId}/archive`, {});
    await api.post(`${base}/${patelId}/archive`, {});
  }
});

test('insurance card body: selecting text or dismissing the menu does not open Edit; a plain click does', async ({
  page,
  request,
  account,
  circleId,
}) => {
  test.slow();
  const api = await apiSession(request, account);
  const carrier = uniqueLabel('Menu select');
  const policy = `SEL${Date.now().toString().slice(-8)}`;
  const original = ((await readInfo(api, circleId)).insurance_plans as Json[] | null) ?? [];
  await putFields(api, circleId, {
    insurance_plans: [...original, { carrier, policy_number: policy, is_primary: original.length === 0 }],
  });
  const editDialog = page.getByRole('dialog', { name: 'Edit insurance' });
  try {
    await gotoEmergency(page, circleId);
    const policyText = page.getByText(policy, { exact: true });
    await expect(policyText).toBeVisible({ timeout: 20_000 });

    // Drag across the member ID: the text is selected, Edit stays shut. (In view first: the mouse
    // works in viewport coordinates.)
    await policyText.scrollIntoViewIfNeeded();
    // Wait until the box stops moving (a smooth scroll / late layout would make the drag miss the text).
    let box = await policyText.boundingBox();
    await expect
      .poll(async () => {
        const next = await policyText.boundingBox();
        const still = !!box && !!next && box.x === next.x && box.y === next.y;
        box = next;
        return still;
      }, { timeout: 10_000, intervals: [150] })
      .toBe(true);
    expect(box, 'policy number is laid out').not.toBeNull();
    const y = box!.y + box!.height / 2;
    await page.mouse.move(box!.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2, y, { steps: 5 });
    await page.mouse.move(box!.x + box!.width - 1, y, { steps: 5 });
    await page.mouse.up();
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
    expect(selected, 'the drag selected the member ID').toContain(policy.slice(0, 6));
    await page.waitForTimeout(400);
    await expect(editDialog).toHaveCount(0);
    if (FALSIFY.has('emergency-item-menu-select')) {
      await expect(editDialog).toBeVisible({ timeout: 2_000 });
    }

    // Open the "…" menu, then click the card body to dismiss it: the menu closes, Edit stays shut.
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await trigger(page, carrier).click();
    await expect(page.getByRole('menu')).toBeVisible();
    // The card's title, at its left edge: the open menu covers the right side of the card.
    const title = page.getByText(carrier, { exact: true });
    await title.click({ position: { x: 4, y: 4 } });
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(editDialog).toHaveCount(0);

    // Positive control: a plain click on the same card body opens Edit.
    await title.click({ position: { x: 4, y: 4 } });
    await expect(editDialog).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await putFields(api, circleId, { insurance_plans: original });
  }
});
