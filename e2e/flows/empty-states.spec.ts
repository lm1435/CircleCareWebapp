import { test, expect } from '../fixtures';
import { checkA11y } from '../helpers';

// Empty-state coverage WITHOUT creating a real circle.
//
// Why stub instead of a real empty circle: stubbing each list endpoint to an
// empty (but valid) envelope on this worker's cloned circle is deterministic and
// renders the exact empty states a brand-new circle would show, without the
// create/delete round-trip (circle-lifecycle.spec.ts owns that). We verify the
// empty state renders + passes axe, and — on the calendar and meds pages, whose
// empty states carry their OWN add CTA next to the masthead's — that the
// empty-state CTA specifically opens the create modal.
//
// Every "Something went wrong" absence is checked AFTER the empty state has
// rendered; checked before, it passes on a page that has not rendered anything.

const TODAY = '2026-06-20';
const TZ = 'America/New_York';

function emptyJson(body: unknown) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify(body) };
}

test.describe('empty states (list endpoints stubbed empty)', () => {
  test('empty tasks renders its empty state + a11y', async ({ page, circleId }, testInfo) => {
    await page.route(/\/api\/circles\/[^/]+\/tasks(\?|$)/, (r) =>
      r.fulfill(emptyJson({ success: true, data: { tasks: [], today: TODAY, timezone: TZ } }))
    );
    const path = `/circles/${circleId}/tasks`;
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('tasks-start-here')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await checkA11y(page, path, testInfo);
  });

  test('empty vitals renders its empty state + a11y', async ({ page, circleId }, testInfo) => {
    await page.route(/\/api\/circles\/[^/]+\/vitals(\?|$)/, (r) =>
      r.fulfill(emptyJson({ success: true, data: { vitals: [] } }))
    );
    // The page also reads the latest reading PER TYPE to choose its empty
    // story ("No readings yet" vs "nothing in this range, your last was…").
    // Unstubbed, it hits the real server, where the isolated account has old
    // readings, and the page (correctly) shows the range story. A circle that
    // has never logged anything answers every type with null.
    await page.route(/\/api\/circles\/[^/]+\/vitals\/latest(\?|$)/, (r) =>
      r.fulfill(
        emptyJson({
          success: true,
          data: { latest: { blood_pressure: null, heart_rate: null, glucose: null, weight: null } },
        })
      )
    );
    const path = `/circles/${circleId}/vitals`;
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('vitals-start-here')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await checkA11y(page, path, testInfo);
  });

  test('empty documents renders its empty state + a11y', async ({ page, circleId }, testInfo) => {
    await page.route(/\/api\/circles\/[^/]+\/documents(\?|$)/, (r) =>
      r.fulfill(
        emptyJson({
          success: true,
          data: { documents: [], storage: { used: 0, limit: 1_073_741_824 } },
        })
      )
    );
    const path = `/circles/${circleId}/documents`;
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    // An editor gets the starter kit (mobile 1.1.11 parity); a viewer, or a
    // full store, keeps the generic empty state.
    await expect(
      page.getByRole('heading', { name: /Start with these four|No documents yet/ })
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await checkA11y(page, path, testInfo);
  });

  test('empty calendar: add-event CTA opens the create modal from empty', async ({
    page,
    circleId,
  }, testInfo) => {
    await page.route(/\/api\/circles\/[^/]+\/events(\?|$)/, (r) =>
      r.fulfill(emptyJson({ success: true, data: { events: [] } }))
    );
    await page.route(/\/api\/circles\/[^/]+\/events\/presence(\?|$)/, (r) =>
      r.fulfill(emptyJson({ success: true, data: { medication: false, appointment: false, task: false } }))
    );
    const path = `/circles/${circleId}/calendar`;
    await page.goto(path, { waitUntil: 'domcontentloaded' });

    // 1.4.6: a circle with nothing scheduled ANYWHERE (GET /events/presence, a wide window) shows the Start here
    // block, not the per-week empty card. The title-row Add hides while it shows: ONE "Add event" button.
    await expect(page.getByTestId('calendar-start-here')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('grid')).toHaveCount(0);
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    const addBtn = page.getByTestId('calendar-start-here').getByRole('button', { name: 'Add event' });
    await expect(page.getByRole('button', { name: 'Add event' })).toHaveCount(1);
    await expect(addBtn).toBeVisible();
    // The CTA opens the New menu (owner 2026-11-08, mobile parity), not a form; Escape closes it.
    await addBtn.click();
    const menu = page.getByRole('menu', { name: 'New' });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(menu.getByRole('menuitem')).toHaveText(['Med', 'Appt', 'Task', 'Note', 'Shift']);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden({ timeout: 10_000 });

    await checkA11y(page, path, testInfo);
  });

  // `useMedicationRoster` (src/hooks/useCalendarEvents.ts) fetches the SAME
  // GET /circles/:id/events endpoint the calendar uses, just with
  // `includeDiscontinued=true` appended — the shared `/events` stub (path
  // only, ignoring query string) empties the meds roster exactly like it
  // empties the calendar above. An editor on a circle with zero medications
  // gets the starter kit (mobile 1.1.11 parity), not the plain "No
  // medications yet" empty state.
  test('empty medications renders its empty state + a11y, and the add CTA opens the create modal', async ({
    page,
    circleId,
  }, testInfo) => {
    // `useMedicationRoster` (src/hooks/useCalendarEvents.ts) fetches the SAME
    // GET /circles/:id/events endpoint the calendar uses, just with
    // `includeDiscontinued=true` appended — the shared `/events` stub (path
    // only, ignoring query string) empties the meds roster exactly like it
    // empties the calendar above.
    await page.route(/\/api\/circles\/[^/]+\/events(\?|$)/, (r) =>
      r.fulfill(emptyJson({ success: true, data: { events: [] } }))
    );
    const path = `/circles/${circleId}/meds`;
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    // The masthead summary line also reads "No medications yet." (d0f033c), so name the heading.
    await expect(page.getByTestId('meds-start-here')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText('Something went wrong')).toHaveCount(0);

    // 1.4.6: the Start here block carries the ONE "Add medication" button; the title-row Add hides while it
    // shows (a second filled button would break the one-filled-button rule). It opens the full AddEventModal.
    const addButtons = page.getByRole('button', { name: 'Add medication' });
    await expect(addButtons).toHaveCount(1);
    await expect(page.getByTestId('meds-start-here').getByTestId('meds-empty-add')).toBeVisible();
    await addButtons.first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Cancel' }).first().click();
    await expect(dialog).toBeHidden({ timeout: 10_000 });

    await checkA11y(page, path, testInfo);
  });
});
