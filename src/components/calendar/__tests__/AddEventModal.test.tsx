import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { neverSettles, submitFormTwice } from '@/test/doubleSubmit';
import '@/i18n';
import type { CalendarEvent } from '@/api/calendarEvents';
import { AddEventModal } from '../AddEventModal';

/** An edit uses the simple layout (owner 1.4.0): its date, repeat and reminders sit under More details. */
function openMoreDetails(): void {
  const toggle = document.getElementById('more-details');
  if (toggle && toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
}
/** The simple forms' Reminders card is the summary row's accordion (owner 2026-11-10), outside More details. */
function expandRemindersRow(): void {
  const row = screen.queryByTestId('reminders-summary-row');
  if (row && row.getAttribute('aria-expanded') === 'false') fireEvent.click(row);
}

// This file PINS the device zone, unconditionally — including under
// scripts/run-unit-timezones.sh.
//
// Deliberate, and the one place in the suite where that is right: these cases
// assert SPECIFIC viewer->recipient conversions ("11 PM Denver is 1 AM
// next-day New York"), and an expected value like that is only meaningful
// against a known viewer zone. Running them under ten zones would not test ten
// things — it would make the expectations wrong nine times.
//
// The conversion logic itself IS swept, where a sweep can say something:
// src/utils/__tests__/recipientEventDate.fixture.test.ts runs 2,025
// Postgres-derived cases and resolves its ground-truth row from whatever zone
// the process is in. This file tests that the COMPONENT wires that logic up;
// that file tests that the logic is right.
const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/Denver';
});
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const RECIPIENT_TZ = 'America/New_York';
const CIRCLE_ID = 'circle-1';

// ── Hook mocks ──────────────────────────────────────────────────────────────
const mutateCreate = vi.fn();
const mutateUpdate = vi.fn();
// Cached-events snapshot feeding the title quick-fill chips (QP6) — tests
// assign fixtures; the factory reads it lazily.
let cachedEventsMock: CalendarEvent[] = [];

// RxNorm lookups never leave the test: `[]` keeps the medication-name field a
// plain input for every existing case; the rxcui case below overrides it.
// The quiet-hours note reads the current user over React Query; these suites have no
// QueryClient and are not about it (see DoseQuietHoursNote.test.tsx).
vi.mock('../DoseQuietHoursNote', () => ({ DoseQuietHoursNote: () => null }));
vi.mock('@/api/drugs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/drugs')>();
  return { ...actual, searchDrugs: vi.fn().mockResolvedValue([]) };
});

// The appointment form's Doctor row reads the circle's doctors over React Query; this
// suite mounts no QueryClient and is not about it (AddEventModal.doctor.test.tsx).
vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: [], isSuccess: true }),
}));

vi.mock('@/hooks/useCalendarEvents', () => ({
  useCreateEvent: () => ({ mutateAsync: mutateCreate, isPending: false }),
  useUpdateEvent: () => ({ mutateAsync: mutateUpdate, isPending: false }),
  useCachedCircleEvents: () => cachedEventsMock,
  // The complete roster the edit form's linked note reads (same rows as the cache here).
  useMedicationRoster: () => ({ data: cachedEventsMock, events: cachedEventsMock, fetchStatus: 'idle' }),
}));

// Series-root resolution (hooks/useSeriesRoot) runs a React Query fetch, and
// this file mounts no QueryClient — so it is replaced by its contract: the
// event itself when it IS a root, and for an occurrence whatever
// `seriesRootOverride` says (`{ root: undefined }` = still resolving), else a
// root on the occurrence's own date (the pre-hook behavior, so every existing
// occurrence case below keeps its meaning). The real resolution order is
// pinned in hooks/__tests__/useSeriesRoot.test.tsx.
//
// STABLE IDENTITY per event, like the real hook's (a cached row or
// `query.data`): the form's hydration effects key on the root object, and a
// fresh object every render would re-hydrate forever.
let seriesRootOverride: { root: Partial<CalendarEvent> | null | undefined } | null = null;
const derivedRoots = new WeakMap<CalendarEvent, { root: CalendarEvent }>();
vi.mock('@/hooks/useSeriesRoot', () => ({
  useSeriesRoot: (_circleId: string, event: CalendarEvent | null | undefined) => {
    if (!event) return { root: null };
    if (!event.parent_event_id) return { root: event };
    if (seriesRootOverride) return seriesRootOverride;
    let derived = derivedRoots.get(event);
    if (!derived) {
      derived = { root: { ...event, id: event.parent_event_id, parent_event_id: null } };
      derivedRoots.set(event, derived);
    }
    return derived;
  },
}));

const useCircleResult = {
  circle: undefined as { recipient_name?: string; is_self_care?: boolean } | undefined,
  circleSummary: undefined,
  timezone: RECIPIENT_TZ,
  members: [] as Array<{
    id: string;
    email: string;
    first_name: string | null;
    is_care_recipient: boolean;
  }>,
  canEdit: true,
  accessLevel: 'full' as const,
  viewOnly: false,
  readOnly: false,
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
};
vi.mock('@/hooks/useCircle', () => ({
  useCircle: () => useCircleResult,
}));

// The dual-timezone hint renders a real clock, so the modal now reads the
// viewer's 12h/24h preference. Pinned to 12h so the hint's text is assertable.
vi.mock('@/hooks/useHourCycle', () => ({
  useHourCycle: () => '12h',
}));

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

/**
 * The simple appointment form's From | To (build 11, owner 2026-11-10) sit under "What time?" once "Pick a time"
 * is the answer (an edit with a time opens on it): value tiles that ARE the time picker, over hidden inputs
 * (`#scheduled_time` "From", `#endTime` "To") on the CIRCLE's clock. Choose "Pick a time" if it is not the answer
 * yet, so a test can read / set the times. A no-op on the full layout.
 */
function unfoldApptTimes(): void {
  const pick = screen.queryByRole('radio', { name: 'Pick a time' });
  if (pick && pick.getAttribute('aria-checked') !== 'true') fireEvent.click(pick);
}

type NewType = 'medication' | 'appointment' | 'task';

/** A NEW entry: one simple form per type (`initialType` is required; no type switch). */
function renderNew(type: NewType, props: Partial<React.ComponentProps<typeof AddEventModal>> = {}) {
  return render(<AddEventModal circleId={CIRCLE_ID} initialType={type} onClose={vi.fn()} {...props} />);
}
function renderEdit(event: CalendarEvent, props: Partial<React.ComponentProps<typeof AddEventModal>> = {}) {
  return render(<AddEventModal circleId={CIRCLE_ID} event={event} onClose={vi.fn()} {...props} />);
}
/** The pinned footer's primary button ("Add medication" / "Add appointment" / "Add task"). */
const createBtn = (): HTMLElement => screen.getByTestId('add-event-save');
const titleField = (): HTMLInputElement =>
  screen.getByLabelText(/^Title( \*)?( \(required\))?$/) as HTMLInputElement;
/** The "Starts" tile's hidden input (the tile is the date picker; the input carries the value). */
const startsInput = (): HTMLInputElement =>
  screen.getByLabelText(/^Starts/, { selector: 'input' }) as HTMLInputElement;
/** A new medication's TIME-FIRST dose chips (multi-select checkboxes, the circle's clock). */
const doseChip = (name: RegExp): HTMLElement =>
  within(screen.getByRole('group', { name: 'Common dose times' })).getByRole('checkbox', { name });
/** "Other…": the time picker itself, over the hidden input named "Other time" (the circle's clock). */
const otherTime = (): HTMLInputElement =>
  screen.getByLabelText('Other time', { selector: 'input' }) as HTMLInputElement;
/** "Pick a time" on a task / appointment (a no-op once the From | To tiles show). */
async function pickTime(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const radio = screen.getByRole('radio', { name: 'Pick a time' });
  if (radio.getAttribute('aria-checked') !== 'true') await user.click(radio);
}
/** The From tile's hidden input (the circle's clock, "From") / the To tile's ("To"). */
const fromInput = (): HTMLInputElement =>
  screen.getByLabelText('From', { selector: 'input' }) as HTMLInputElement;
const toInput = (): HTMLInputElement =>
  screen.getByLabelText('To', { selector: 'input' }) as HTMLInputElement;
/** Give a new task / appointment a time (the circle's clock), then the Reminders row applies. */
async function setTime(user: ReturnType<typeof userEvent.setup>, time: string): Promise<void> {
  await pickTime(user);
  fireEvent.change(fromInput(), { target: { value: time } });
}

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ev-1',
    circle_id: CIRCLE_ID,
    event_type: 'appointment',
    title: 'Checkup',
    scheduled_date: '2026-06-15',
    scheduled_time: '14:00:00',
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...overrides,
  };
}

/**
 * An event carrying the reminder flags. They live on the single-event detail
 * response, not on the calendar-list `CalendarEvent` type the modal is typed
 * against — the modal reads them defensively, so the fixture asserts the same.
 */
/**
 * `reminders` is typed as the REAL fields, not a local restatement of them, and
 * the return is NOT cast. A cast here would re-open the hole the type on
 * `CalendarEvent` exists to close: a flag dropped from the read type would keep
 * compiling in this file and every reminder-hydration test would go on passing
 * against an event that no longer carries it.
 *
 * Omit a key to model a row written before that column existed — the hydration
 * fallbacks (`?? true` for the anchor and the mute) are what that exercises.
 */
function makeReminderEvent(
  overrides: Partial<CalendarEvent>,
  reminders: Pick<
    CalendarEvent,
    | 'notifications_enabled'
    | 'reminder_at_due'
    | 'reminder_24h'
    | 'reminder_1h'
    | 'reminder_30m'
    | 'reminder_15m'
  >
): CalendarEvent {
  return { ...makeEvent(overrides), ...reminders };
}

beforeEach(() => {
  vi.clearAllMocks();
  useCircleResult.canEdit = true;
  useCircleResult.members = [];
  // Reset between tests: a self-care circle set by one case must not leak into
  // the next, where the escalation copy would silently change under it.
  useCircleResult.circle = undefined;
  cachedEventsMock = [];
  seriesRootOverride = null;
  mutateCreate.mockResolvedValue(makeEvent());
  mutateUpdate.mockResolvedValue(makeEvent());
});

describe('AddEventModal', () => {
  // Save lives in the dialog's pinned footer and is ALWAYS the solid primary
  // button. With a required field missing a press does not save: it focuses the
  // field and shows its inline error (title; date; a medication's time).
  describe('Save with a required field missing', () => {
    const save = (name?: string): HTMLElement =>
      name ? screen.getByRole('button', { name }) : createBtn();
    const titleInput = titleField;
    const solid = (el: HTMLElement): void => {
      expect(el).not.toHaveAttribute('aria-disabled');
      expect(el).toBeEnabled();
      expect(el.className).toContain('bg-primary-fill');
      expect(el.className).toContain('text-on-primary');
      expect(el.className).not.toContain('bg-bg-2');
      expect(el.className).not.toContain('text-moss-mid');
    };

    it('appointment: solid and not aria-disabled with the title missing, in the footer', () => {
      renderNew('appointment');
      solid(save());
      expect(save()).toHaveAttribute('data-testid', 'add-event-save');
      expect(save()).toHaveTextContent('Add appointment');
      expect(save().closest('[data-modal-footer]')).not.toBeNull();
      expect(save().closest('form')).toBeNull();
    });

    it('medication: solid with the time missing too', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      await user.type(screen.getByRole('combobox', { name: /Medication name/ }), 'Metformin');
      solid(save());
    });

    it('shows no hint line and no field error before a click', () => {
      renderNew('appointment');
      expect(screen.queryByTestId('add-event-save-missing')).toBeNull();
      expect(screen.queryByText('Please enter a title.')).toBeNull();
      expect(save()).not.toHaveAttribute('aria-describedby');
      expect(titleInput()).not.toHaveAttribute('aria-invalid');
    });

    it('click with the title missing: focuses it, shows the error linked by aria-describedby, never saves', async () => {
      const user = userEvent.setup();
      renderNew('appointment');
      await user.click(save());
      expect(titleInput()).toHaveFocus();
      expect(titleInput()).toHaveAttribute('aria-invalid', 'true');
      expect(titleInput()).toHaveAccessibleDescription(/Please enter a title\./);
      const msg = screen.getByText('Please enter a title.');
      expect(msg.closest('[data-modal-footer]')).toBeNull();
      expect(screen.queryByTestId('add-event-save-missing')).toBeNull();
      expect(mutateCreate).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      // Still the solid button afterwards.
      solid(save());
    });

    it('the error clears as soon as the title is filled, and the next missing field shows nothing until the next click', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      await user.click(save());
      const name = screen.getByRole('combobox', { name: /Medication name/ });
      expect(name).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Please enter a medication name.')).toBeInTheDocument();

      await user.type(name, 'Metformin');
      expect(name).not.toHaveAttribute('aria-invalid');
      expect(screen.queryByText('Please enter a medication name.')).toBeNull();
      // The time is still missing, but no error appears for it yet.
      expect(screen.queryByText('Medications need a scheduled time.')).toBeNull();

      await user.click(save());
      // The first dose chip takes focus and the message names the missing time.
      expect(doseChip(/Morning/)).toHaveFocus();
      expect(screen.getByText('Medications need a scheduled time.')).toBeInTheDocument();
      expect(mutateCreate).not.toHaveBeenCalled();

      await user.click(doseChip(/Morning/));
      expect(screen.queryByText('Medications need a scheduled time.')).toBeNull();
      solid(save());
    });

    it('clearing the field again after fixing it does not resurrect the old error', async () => {
      const user = userEvent.setup();
      renderNew('appointment');
      await user.click(save());
      await user.type(titleInput(), 'A');
      await user.clear(titleInput());
      expect(titleInput()).not.toHaveAttribute('aria-invalid');
    });

    it('does not submit the form (the click default is cancelled)', () => {
      renderNew('appointment');
      const onSubmit = vi.fn();
      document.getElementById('add-event-form')?.addEventListener('submit', onSubmit);
      // fireEvent.click returns false when preventDefault was called.
      expect(fireEvent.click(save())).toBe(false);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(mutateCreate).not.toHaveBeenCalled();
    });

    it('a title of only spaces still counts as missing', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await user.type(titleInput(), '   ');
      await user.click(save());
      expect(titleInput()).toHaveAttribute('aria-invalid', 'true');
      expect(mutateCreate).not.toHaveBeenCalled();
    });

    it('focuses the date when it is the empty one, and shows its error', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await user.type(titleInput(), 'Call pharmacy');
      fireEvent.change(startsInput(), { target: { value: '' } });
      await user.click(save());
      // The Starts tile is the picker; its hidden input is out of the tab order.
      const tile = screen.getByTestId('starts-tile');
      await waitFor(() => expect(tile).toHaveFocus());
      expect(tile).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Please choose a date.')).toBeInTheDocument();
      expect(mutateCreate).not.toHaveBeenCalled();
    });

    it('is reachable by keyboard and Enter does the same as a click', async () => {
      const user = userEvent.setup();
      renderNew('appointment');
      save().focus();
      expect(save()).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(titleInput()).toHaveFocus();
      expect(titleInput()).toHaveAttribute('aria-invalid', 'true');
      expect(mutateCreate).not.toHaveBeenCalled();
    });

    it('filled: the same solid button saves', async () => {
      const user = userEvent.setup();
      renderNew('appointment');
      await user.type(titleInput(), 'Cardiology');
      solid(save());
      await user.click(save());
      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    });

    // Owner 2026-11-08: the footer pair is the standard <Button> md (44px floor), no ad-hoc
    // padding / height overrides.
    it('the footer pair is the standard md Button, no padding or height override', () => {
      renderNew('appointment');
      for (const button of [save(), screen.getByRole('button', { name: 'Cancel' })]) {
        expect(button.className).toContain('min-h-[44px]');
        expect(button.className).toContain('rounded-lg');
        expect(button.className).not.toMatch(/py-\[10px\]!|min-h-\[48px\]!/);
      }
    });

    describe('truly disabled', () => {
      it('while the recipient timezone is unresolved (blocked by setup)', async () => {
        const user = userEvent.setup();
        const zone = useCircleResult.timezone;
        (useCircleResult as { timezone: string | null }).timezone = null;
        try {
          renderNew('appointment');
          expect(save()).toBeDisabled();
          await user.click(save());
          expect(screen.getByRole('dialog')).toBeInTheDocument();
          expect(titleInput()).not.toHaveAttribute('aria-invalid');
          expect(mutateCreate).not.toHaveBeenCalled();
        } finally {
          useCircleResult.timezone = zone;
        }
      });
    });

    it('edit: an existing entry opens with Save enabled', () => {
      renderEdit(makeEvent());
      expect(save('Save changes')).toBeEnabled();
    });
  });

  it('blocks submit and shows + focuses the title error when title is empty', async () => {
    renderNew('appointment');

    // Save is disabled with the title empty, so this is the submit that does
    // not go through the button (a programmatic `requestSubmit`).
    fireEvent.submit(document.getElementById('add-event-form') as HTMLFormElement);
    await waitFor(() => expect(screen.getAllByText('Please enter a title.')).toHaveLength(1));

    expect(mutateCreate).not.toHaveBeenCalled();
    const titleInput = titleField();
    expect(titleInput).toHaveAttribute('aria-invalid', 'true');
    expect(titleInput).toHaveFocus();
  });

  it('builds the payload in the RECIPIENT frame, a late time stays on its own date', async () => {
    const user = userEvent.setup();
    renderNew('appointment');

    await user.type(titleField(), 'Eye exam');
    // The simple form's tiles ARE the circle's clock (New York): nothing is converted on the way
    // out, so 11:00 PM typed is 23:00 stored on the date typed (the viewer is in Denver).
    fireEvent.change(startsInput(), { target: { value: '2026-06-15' } });
    await setTime(user, '23:00');
    fireEvent.change(toInput(), { target: { value: '23:30' } });

    await user.click(createBtn());

    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    const payload = mutateCreate.mock.calls[0][0];
    expect(payload.scheduled_date).toBe('2026-06-15');
    expect(payload.scheduled_time).toBe('23:00');
    expect(payload.event_type).toBe('appointment');
    expect(payload.title).toBe('Eye exam');
    // 30-minute appointment → duration carried through.
    expect(payload.duration_minutes).toBe(30);
  });

  // ── THE ROUND TRIP ────────────────────────────────────────────────────────
  //
  // These are the tests that actually keep stored data still. An exact-wall-
  // clock assertion can be satisfied by a form that converts consistently in
  // one direction; only IDEMPOTENCE catches a hydration that is not the
  // inverse of its save, which is the shape the real bug had.
  describe('hydrate -> save is the identity (stored data does not move)', () => {
    it('re-saving an UNTOUCHED event reproduces the stored values exactly', async () => {
      const user = userEvent.setup();
      const stored = makeEvent({
        event_type: 'medication',
        title: 'Metformin',
        medication_name: 'Metformin',
        scheduled_date: '2026-06-15',
        // 8 PM — the dose the old conversion moved to 22:00 the same day for a
        // Denver device, and across midnight for a device further west.
        scheduled_time: '20:00:00',
      });

      render(
        <AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />
      );

      // Touch NOTHING. Save.
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { data } = mutateUpdate.mock.calls[0][0];
      expect(data.scheduled_date).toBe('2026-06-15');
      expect(data.scheduled_time).toBe('20:00');
    });

    it('stays put across REPEATED open-and-save cycles (no drift)', async () => {
      // The old bug COMPOUNDED: hydration read the stored value verbatim while
      // the save converted it again, so each no-op save shifted the dose by
      // another (recipientOffset - deviceOffset). Two cycles is what tells a
      // one-time offset apart from an accumulating one.
      let current = makeEvent({
        event_type: 'medication',
        title: 'Metformin',
        medication_name: 'Metformin',
        scheduled_date: '2026-06-15',
        scheduled_time: '20:00:00',
      });

      for (let cycle = 0; cycle < 3; cycle += 1) {
        const user = userEvent.setup();
        const { unmount } = render(
          <AddEventModal circleId={CIRCLE_ID} event={current} onClose={vi.fn()} />
        );
        await user.click(screen.getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(cycle + 1));
        const { data } = mutateUpdate.mock.calls[cycle][0];
        expect(data.scheduled_date).toBe('2026-06-15');
        expect(data.scheduled_time).toBe('20:00');
        // Feed the saved values back in, exactly as a refetch would.
        current = makeEvent({
          ...current,
          scheduled_date: data.scheduled_date,
          scheduled_time: `${data.scheduled_time}:00`,
        });
        unmount();
      }
    });

    it('tells the user reminders go to phones with the app (owner 2026-12-01: never "delivered to the app")', async () => {
      // The web app has no push and never registers a token; the backend's
      // notificationService returns `no_token` and stops, with no email
      // fallback. Without this line the section is configuration for something
      // a web-only caregiver will never receive.
      const user = userEvent.setup();
      renderNew('medication');
      await user.click(doseChip(/Morning/));
      expandRemindersRow();

      expect(screen.getByText('Reminders go to phones with the CircleCare app.')).toBeInTheDocument();
      // NEGATIVE: the old line promised delivery to an app the person may not have.
      expect(screen.queryByText(/delivered to the CircleCare mobile app/)).toBeNull();
      // NEGATIVE: whether this user has the app is unknown here (the platforms read has no answer), so the
      // "Get reminders on your phone" box stays out: it shows only on a KNOWN no-app.
      expect(screen.queryByTestId('reminders-app-box')).toBeNull();
    });

    it('does not silently truncate a midnight-crossing duration', async () => {
      // REGRESSION. Hydrating the end time with `addMinutesToTimeStr` (which
      // clamps at 23:59) turned a 22:00 + 180min appointment into 22:00-23:59,
      // which PASSES the end>start check — so an untouched Save rewrote
      // duration_minutes from 180 to 119. A three-hour appointment became
      // 1h59m with nothing on screen.
      //
      // Rolling over gives 01:00, which fails validation loudly. That is the
      // correct behaviour while the form has one date field: this event cannot
      // be expressed here, so it must refuse rather than corrupt.
      const user = userEvent.setup();
      const stored = makeEvent({
        event_type: 'appointment',
        title: 'Night shift handover',
        scheduled_date: '2026-06-15',
        scheduled_time: '22:00:00',
        duration_minutes: 180,
      });

      render(<AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />);
      unfoldApptTimes();

      // Denver device, New York recipient: 22:00 NY hydrates to 20:00 MT, and
      // 20:00 + 180 rolls to 23:00 — still same-day, so this one SAVES and must
      // round-trip its duration exactly. The simple form's To names the CIRCLE's
      // clock (build 11): 22:00 + 180 is 01:00 the next day in New York.
      expect((screen.getByLabelText('To', { selector: 'input' }) as HTMLInputElement).value).toBe('01:00');
      expect(screen.getByTestId('appt-to-tile')).toHaveTextContent('1:00 AM next day');

      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(mutateUpdate.mock.calls[0][0].data.duration_minutes).toBe(180);
    });

    it('SAVES a span that crosses midnight, counted the way mobile counts it (PK21)', async () => {
      // Was a refusal while web compared clock minutes. Mobile reads an end at
      // or before the start as the NEXT day (`resolveEndTime`), so the two apps
      // now agree: 23:00 NY hydrates to 21:00 MT; +240 rolls to 01:00 = 240 min.
      const user = userEvent.setup();
      const stored = makeEvent({
        event_type: 'appointment',
        title: 'Night shift handover',
        scheduled_date: '2026-06-15',
        scheduled_time: '23:00:00',
        duration_minutes: 240,
      });

      render(<AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />);
      unfoldApptTimes();
      // On the circle's clock (build 11): 23:00 NY + 240 is 03:00 the next day.
      expect((screen.getByLabelText('To', { selector: 'input' }) as HTMLInputElement).value).toBe('03:00');

      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(mutateUpdate.mock.calls[0][0].data.duration_minutes).toBe(240);
      expect(screen.getByTestId('appt-to-tile')).not.toHaveAttribute('aria-invalid', 'true');
    });

    it('keeps scheduled_date and recurrence_end_date in the SAME frame', async () => {
      // The backend compares these two directly
      // (backend/src/utils/adherenceSchedule.ts: `if (current >
      // recurrence_end_date) break`), so expressing them in different frames
      // silently drops the last occurrence of an evening series. The start date
      // used to be converted device->recipient while the end date was sent
      // verbatim; now neither is converted, so a series that ends on its start
      // date still contains that day.
      const user = userEvent.setup();
      const stored = makeEvent({
        event_type: 'medication',
        title: 'Metformin',
        medication_name: 'Metformin',
        scheduled_date: '2026-06-15',
        scheduled_time: '20:00:00',
        recurrence_rule: 'daily',
        recurrence_end_date: '2026-06-15',
      });

      render(
        <AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />
      );
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { data } = mutateUpdate.mock.calls[0][0];
      expect(data.scheduled_date).toBe('2026-06-15');
      expect(data.recurrence_end_date).toBe('2026-06-15');
      // The invariant the backend actually enforces.
      expect(data.recurrence_end_date >= data.scheduled_date).toBe(true);
    });
  });

  // ── THE LOAD RACE ─────────────────────────────────────────────────────────
  describe('the circle query resolving AFTER mount', () => {
    it('re-hydrates through the RESOLVED zone, so an untouched save is still a no-op', async () => {
      // The dangerous shape: hydrate in one frame, save in another.
      //
      // `useCircle` reports 'America/New_York' until the circle detail lands,
      // and the hydration useState runs ONCE — hooks execute even on the
      // renders where the modal returns null for !canEdit. Without the resync
      // the fields still hold values converted out of NEW YORK while the save
      // converts them back into TOKYO, and the difference is written to a dose
      // the user only looked at.
      //
      // Asserted as IDEMPOTENCE rather than an exact wall clock, so the
      // expectation does not depend on which device zone the sweep is running
      // under — and so a stale hydration cannot satisfy it by converting
      // consistently in one direction.
      const user = userEvent.setup();
      const stored = makeEvent({
        event_type: 'medication',
        title: 'Metformin',
        medication_name: 'Metformin',
        scheduled_date: '2026-06-15',
        scheduled_time: '20:00:00',
      });

      useCircleResult.timezone = 'America/New_York';
      useCircleResult.canEdit = false;
      const { rerender } = render(
        <AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />
      );

      // Circle resolves to a zone far from the fallback.
      useCircleResult.timezone = 'Asia/Tokyo';
      useCircleResult.canEdit = true;
      rerender(<AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />);

      await user.click(await screen.findByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { data } = mutateUpdate.mock.calls[0][0];
      expect(data.scheduled_date).toBe('2026-06-15');
      expect(data.scheduled_time).toBe('20:00');
    });

    it('does NOT clobber a date the user already picked', async () => {
      try {
        useCircleResult.timezone = 'America/New_York';
        const { rerender } = renderNew('medication');

        fireEvent.change(startsInput(), { target: { value: '2026-07-04' } });

        useCircleResult.timezone = 'Pacific/Kiritimati';
        rerender(
          <AddEventModal circleId={CIRCLE_ID} initialType="medication" onClose={vi.fn()} />
        );

        expect(startsInput().value).toBe('2026-07-04');
      } finally {
        useCircleResult.timezone = RECIPIENT_TZ;
      }
    });
  });

  // ── entry_source (1.2.3): how the entry was added ──────────────────────────
  //
  // The web form is always typed (voice add and the label scan are mobile-only),
  // so every create says 'form'. It is set once: an edit never sends it, even
  // for an entry that was added by voice on the phone.
  describe('entry_source', () => {
    it.each(['appointment', 'task'] as const)('a new %s sends entry_source "form"', async (type) => {
      const user = userEvent.setup();
      renderNew(type);
      await user.type(titleField(), 'Eye exam');
      await user.click(createBtn());
      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      expect(mutateCreate.mock.calls[0][0].entry_source).toBe('form');
    });

    it('an EDIT never sends it, even for an entry that was added by voice', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeEvent({ event_type: 'task', title: 'Refill Rx', scheduled_time: null, entry_source: 'voice' })}
          onClose={vi.fn()}
        />
      );
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(Object.keys(mutateUpdate.mock.calls[0][0].data)).not.toContain('entry_source');
      expect(mutateCreate).not.toHaveBeenCalled();
    });
  });

  it('edit mode targets the PARENT series id and prefills', async () => {
    const user = userEvent.setup();
    render(
      <AddEventModal
        circleId={CIRCLE_ID}
        event={makeEvent({
          id: 'instance-9',
          parent_event_id: 'parent-7',
          event_type: 'task',
          title: 'Refill Rx',
          scheduled_time: null,
        })}
        onClose={vi.fn()}
      />
    );

    // Prefilled title from the instance.
    expect(titleField()).toHaveValue('Refill Rx');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    const args = mutateUpdate.mock.calls[0][0];
    // Edits ALWAYS target parent_event_id || id — never the instance id.
    expect(args.eventId).toBe('parent-7');
    expect(args.data.title).toBe('Refill Rx');
    expect(mutateCreate).not.toHaveBeenCalled();
  });

  it('renders nothing when the user cannot edit', () => {
    useCircleResult.canEdit = false;
    const { container } = render(
      <AddEventModal circleId={CIRCLE_ID} initialType="task" onClose={vi.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // ── Past-time notice (mobile GAP #4 parity) ───────────────────────────────
  // Two copy variants, selected on create-vs-edit. Creating: the backend rolls
  // the med's start forward to its next real occurrence, so NOTHING lands on
  // today — the notice must not promise/deny a reminder for today. Editing: the
  // row stays on today and only today's reminder is lost.
  const CREATE_PAST_TIME_MESSAGE =
    'This time has already passed today, so nothing will be recorded for today. This medication will start with its next scheduled dose.';
  const EDIT_PAST_TIME_MESSAGE =
    "This time has already passed today — no reminder will be sent for today's dose.";

  // Only Date is faked (timers stay real so userEvent works). Frozen instant:
  // 2026-06-15T18:00:00Z → 14:00 in New York (recipient), 12:00 in Denver
  // (device). A 10:00 Denver pick = 12:00 New York = already past there.
  describe('past-time notice for today\'s medications', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-06-15T18:00:00Z'));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    // Only Date is faked; the Starts date defaults to the recipient's today (2026-06-15).
    // The simple form's times are the CIRCLE's clock (New York): "Other…" 12:00 is 2h past.
    async function fillMedication(time: string, submit = true): Promise<ReturnType<typeof userEvent.setup>> {
      const user = userEvent.setup();
      await user.type(screen.getByLabelText(/^Medication name/), 'Metformin');
      fireEvent.change(startsInput(), { target: { value: '2026-06-15' } });
      await user.click(screen.getByTestId('time-chip-other'));
      fireEvent.change(otherTime(), { target: { value: time } });
      if (submit) await user.click(createBtn());
      return user;
    }

    it('CREATE: a passed time shows the inline note, raises NO dialog, and Save proceeds', async () => {
      renderNew('medication');

      const user = await fillMedication('12:00', false); // 12:00 New York — 2h in the past there.

      // Live, before any save: an announced status region carries the note.
      const note = screen.getByTestId('dose-past-time-note');
      expect(note).toHaveTextContent('Starts with the next dose. 12:00 PM has already passed today.');
      expect(note.closest('[role="status"]')).not.toBeNull();

      await user.click(createBtn());

      // No prompt of any kind; the save goes straight through.
      expect(screen.queryByRole('dialog', { name: 'Starts with the next dose' })).not.toBeInTheDocument();
      expect(screen.queryByText(CREATE_PAST_TIME_MESSAGE)).not.toBeInTheDocument();
      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.event_type).toBe('medication');
      expect(payload.scheduled_date).toBe('2026-06-15');
      expect(payload.scheduled_time).toBe('12:00');
    });

    it('CREATE: the note is live — it disappears when the time moves to the future', async () => {
      renderNew('medication');

      await fillMedication('12:00', false);
      expect(screen.getByTestId('dose-past-time-note')).toBeInTheDocument();

      fireEvent.change(otherTime(), { target: { value: '20:00' } }); // 8 PM New York — upcoming.
      expect(screen.queryByTestId('dose-past-time-note')).not.toBeInTheDocument();
    });

    it('EDITING a med onto a passed time keeps the reminder-focused copy', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeEvent({
            id: 'med-3',
            event_type: 'medication',
            title: 'Metformin',
            medication_name: 'Metformin',
            scheduled_date: '2026-06-15',
            scheduled_time: '20:00:00',
          })}
          onClose={vi.fn()}
        />
      );

      // The simple form's "Other…" time picker (build 11), over its hidden input, on the recipient's clock.
      await user.click(screen.getByTestId('time-chip-other'));
      fireEvent.change(screen.getByLabelText('Other time', { selector: 'input' }), {
        target: { value: '12:00' },
      }); // the recipient's (New York) clock — already past.
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      // No roll on the edit path: the row stays on today, only the reminder is
      // lost — so the ORIGINAL copy, not the create-path "next dose" copy.
      expect(mutateUpdate).not.toHaveBeenCalled();
      expect(screen.getByText(EDIT_PAST_TIME_MESSAGE)).toBeInTheDocument();
      expect(screen.queryByText(CREATE_PAST_TIME_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByTestId('dose-past-time-note')).not.toBeInTheDocument();
      expect(
        screen.getByRole('dialog', { name: 'Time already passed' })
      ).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Save anyway' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      // The client never rolls the date — it sends what the user picked.
      expect(mutateUpdate.mock.calls[0][0].data.scheduled_date).toBe('2026-06-15');
      expect(mutateUpdate.mock.calls[0][0].data.scheduled_time).toBe('12:00');
    });

    it('saves a still-upcoming med time directly, with no notice', async () => {
      renderNew('medication');

      await fillMedication('20:00'); // 8 PM New York — still upcoming there.

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      expect(screen.queryByText(CREATE_PAST_TIME_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByTestId('dose-past-time-note')).not.toBeInTheDocument();
    });
  });

  describe('quick-pick chips (Round 3)', () => {
    it('appointment title chip fills the title, and the chips go once it has one', async () => {
      const user = userEvent.setup();
      renderNew('appointment');

      await user.click(screen.getByRole('radio', { name: 'Doctor visit' }));

      expect(titleField()).toHaveValue('Doctor visit');
      // The simple form drops the suggestions once the title has text.
      expect(screen.queryByRole('radiogroup', { name: 'Title suggestions' })).not.toBeInTheDocument();
    });

    it('title chips surface the circle history (cached events) ahead of generics', () => {
      cachedEventsMock = [
        makeEvent({ id: 'h1', title: 'Cardiology follow-up', scheduled_date: '2026-06-10' }),
        makeEvent({ id: 'h2', title: 'cardiology follow-up', scheduled_date: '2026-06-20' }),
      ];
      renderNew('appointment');

      const group = screen.getByRole('radiogroup', { name: 'Title suggestions' });
      const chips = within(group).getAllByRole('radio');
      // History first (deduped case-insensitively, most recent casing), then generics, at most 3.
      expect(chips[0]).toHaveTextContent('cardiology follow-up');
      expect(chips).toHaveLength(3);
    });

    it('scopes the chip rows: dose-time chips are medication-only, title chips are appt/task-only', () => {
      const { unmount } = renderNew('medication');
      expect(
        screen.queryByRole('radiogroup', { name: 'Title suggestions' })
      ).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Common dose times' })).toBeInTheDocument();
      unmount();

      for (const type of ['appointment', 'task'] as const) {
        const view = renderNew(type);
        expect(screen.queryByRole('group', { name: 'Common dose times' })).not.toBeInTheDocument();
        expect(screen.getByRole('radiogroup', { name: 'Title suggestions' })).toBeInTheDocument();
        view.unmount();
      }
    });
  });

  // ── Medication dose-time chips (replace the old schedule-preset strip) ────
  // A chip is the CIRCLE's clock: 8:00 AM Morning stores 08:00 for a New York recipient whatever the
  // caregiver's zone, and the default How often? (Every day) supplies the daily rule.
  describe('dose-time chips', () => {
    it('tapping a chip sets the time and the default daily recurrence in one gesture', async () => {
      const user = userEvent.setup();
      renderNew('medication');

      expect(doseChip(/Morning/)).not.toBeChecked();
      await user.click(doseChip(/Morning/));

      expect(doseChip(/Morning/)).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Every day' })).toBeChecked();
    });

    it('untapping the selected chip returns the time to unset', async () => {
      const user = userEvent.setup();
      renderNew('medication');

      await user.click(doseChip(/Morning/));
      await user.click(doseChip(/Morning/));

      expect(doseChip(/Morning/)).not.toBeChecked();
      await user.type(screen.getByRole('combobox', { name: /Medication name/ }), 'Metformin');
      await user.click(createBtn());
      expect(screen.getByText('Medications need a scheduled time.')).toBeInTheDocument();
      expect(mutateCreate).not.toHaveBeenCalled();
    });

    it('the saved payload carries the chip time (circle clock) + daily rule', async () => {
      const user = userEvent.setup();
      renderNew('medication');

      await user.type(screen.getByLabelText(/^Medication name/), 'Metformin');
      // A future date so the past-time note can't interpose.
      fireEvent.change(startsInput(), { target: { value: '2027-01-05' } });
      await user.click(doseChip(/Morning/));

      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.recurrence_rule).toBe('daily');
      // "8:00 AM" is 8 AM on the CIRCLE's clock (BC-8, owner decision): 08:00 for New York.
      expect(payload.scheduled_time).toBe('08:00');
      expect(payload.scheduled_date).toBe('2027-01-05');
    });
  });

  // ── Reminder gating + duration presets + assignee clearing ────────────────

  describe('reminders', () => {
    it('hides the reminders section for a task with no time', async () => {
      renderNew('task');
      // Nothing to fire against: the cron filters scheduled_time IS NOT NULL.
      expect(screen.queryByText('Enable notifications')).not.toBeInTheDocument();
    });

    it('shows the reminders section once a time is set', async () => {
      const user = userEvent.setup();
      renderNew('task');

      await setTime(user, '14:00');
      expandRemindersRow();

      expect(screen.getByText('Enable notifications')).toBeInTheDocument();
    });

    it('always shows reminders for a medication', () => {
      renderNew('medication');
      expandRemindersRow();
      expect(screen.getByText('Enable notifications')).toBeInTheDocument();
    });

    it('clears every reminder on a timeless task: never a reminder without a time (owner 2026-11-16)', async () => {
      // A timeless task's flags cannot fire (every reminder function filters `scheduled_time IS NOT NULL`),
      // and the owner's rule is that none is stored. The old reason to keep them (adding a time later gave a
      // silent task) is closed by the form re-arming the defaults when an untimed row gets a time
      // (AddEventModal.taskSimple.test.tsx).
      const user = userEvent.setup();
      renderNew('task');

      await user.type(titleField(), 'Refill this week');
      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.scheduled_time).toBeUndefined();
      // All five are SENT, as explicit false (an absent key would leave a stored one on).
      expect(payload.reminder_at_due).toBe(false);
      expect(payload.reminder_15m).toBe(false);
      expect(payload.reminder_30m).toBe(false);
      expect(payload.reminder_1h).toBe(false);
      expect(payload.reminder_24h).toBe(false);
      // The per-entry mute is a different switch and is left as it was.
      expect(payload.notifications_enabled).toBe(true);
    });
  });

  // ── Reminder messaging (display only) ─────────────────────────────────────
  // Backend semantics are asymmetric: a medication notifies at the dose time and
  // escalates off notifications_enabled ALONE, while a task/appointment gets its
  // at-time alert from reminder_at_due and has no escalation chain. What both
  // now share is that they DO speak at the scheduled time — which is why no
  // earlier reminder is pre-selected for either.
  // These assert the UI says so, and that saying so changes nothing that saves.
  describe('reminder messaging', () => {
    /** Give a task a time so the reminders fieldset renders at all. */
    async function setTaskTime(user: ReturnType<typeof userEvent.setup>): Promise<void> {
      await setTime(user, '14:00');
      expandRemindersRow();
    }

    it('shows the at-time anchor as a real checkbox, on, + escalation for a medication', () => {
      renderNew('medication');
      expandRemindersRow();

      // It used to be a locked statement of fact ("Always on for medications.").
      // `reminder_at_due` makes that sentence false — it is a control now, and a
      // CHECKBOX rather than a switch: the one switch here is the master, and
      // everything under it picks WHICH alerts, exactly as mobile splits them.
      const anchor = screen.getByRole('checkbox', { name: 'At the scheduled time' });
      expect(anchor).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByText("The main alert, sent when it's due.")).toBeInTheDocument();
      expect(screen.queryByText('Always on for medications.')).not.toBeInTheDocument();
      // The escalation chain hangs off notifications_enabled, and is medication-only.
      expect(
        screen.getByText(/we follow up: a follow-up reminder after 15 minutes/)
      ).toBeInTheDocument();
    });

    it('names the reader, not "the care recipient", on a self-care circle', () => {
      // The one place in the webapp that was still blind to `is_self_care`.
      // Mobile has branched this line since the escalation chain shipped.
      useCircleResult.circle = { is_self_care: true };
      renderNew('medication');
      expandRemindersRow();

      expect(screen.getByText(/we follow up: you after 15 minutes/)).toBeInTheDocument();
      expect(
        screen.queryByText(/we follow up: a follow-up reminder/)
      ).not.toBeInTheDocument();
    });

    it('keeps "the care recipient" when the circle is not self-care', () => {
      // FALSIFY BY: dropping the ternary and always rendering `escalationSelf`.
      useCircleResult.circle = { is_self_care: false };
      renderNew('medication');
      expandRemindersRow();

      expect(
        screen.getByText(/we follow up: a follow-up reminder after 15 minutes/)
      ).toBeInTheDocument();
    });

    it('tells a medication with the anchor off and nothing earlier that the first alert is the LATE one', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      expandRemindersRow();

      const anchor = screen.getByRole('checkbox', { name: 'At the scheduled time' });
      await user.click(anchor);

      // `atTimeOff` would point at "the earlier reminders you pick below" with
      // none picked. A medication never reaches `showNoneSelectedWarning`
      // (that is `!isMedication`, and correctly so — the escalation chain still
      // fires), so without this the state had no honest description at all.
      expect(anchor).toHaveAttribute('aria-checked', 'false');
      expect(
        screen.getByText(/the first alert would be the follow-up that it hasn't been marked yet/)
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/only the earlier reminders you pick below/)
      ).not.toBeInTheDocument();
      // Still inside the anchor's own description — not carried by color.
      const describedBy = anchor.getAttribute('aria-describedby');
      expect(document.getElementById(describedBy as string)).toContainElement(
        screen.getByText(/the first alert would be the follow-up that it hasn't been marked yet/)
      );
    });

    // FOLLOW-UP ALERTS ONLY (owner 2026-11-09, copy locked, mobile parity).
    // Master ON + at-due OFF + all four earlier OFF reads as "fully off" but the
    // 15 / 30 / 60 minute chain still fires. Exactly that state, nothing else.
    describe('follow-up-only warning', () => {
      const TITLE = 'Reminders are off — follow-up alerts are not';
      const BODY =
        "If a dose isn't marked as taken, CircleCare still alerts the circle: after 15 minutes, 30 minutes, and 1 hour. Turn off Notifications above to silence everything for this medication.";
      const warning = () => screen.queryByTestId('reminders-follow-up-only-warning');

      function renderMed(reminders: Parameters<typeof makeReminderEvent>[1]): void {
        render(
          <AddEventModal
            circleId={CIRCLE_ID}
            event={makeReminderEvent({ event_type: 'medication', medication_name: 'Lisinopril' }, reminders)}
            onClose={vi.fn()}
          />
        );
        openMoreDetails();
      }

      const SILENT_ISH = {
        notifications_enabled: true,
        reminder_at_due: false,
        reminder_24h: false,
        reminder_1h: false,
        reminder_30m: false,
        reminder_15m: false,
      };

      it('shows the prominent warning in exactly that state (edit)', () => {
        renderMed(SILENT_ISH);
        const note = warning();
        expect(note).not.toBeNull();
        expect(note).toHaveAttribute('role', 'note');
        expect(note).toHaveAccessibleName(TITLE);
        expect(note).toHaveTextContent(BODY);
        // ADA: never terracotta as text.
        expect(note!.innerHTML).not.toMatch(/text-terracotta/);
      });

      it('appears when the user reaches the state on a new medication', async () => {
        const user = userEvent.setup();
        renderNew('medication');
      expandRemindersRow();
        expect(warning()).toBeNull();
        await user.click(screen.getByRole('checkbox', { name: 'At the scheduled time' }));
        expect(warning()).not.toBeNull();
      });

      it('absent when the master switch is off', () => {
        renderMed({ ...SILENT_ISH, notifications_enabled: false });
        expect(warning()).toBeNull();
      });

      it('absent when "at the scheduled time" is on', () => {
        renderMed({ ...SILENT_ISH, reminder_at_due: true });
        expect(warning()).toBeNull();
      });

      it.each(['reminder_24h', 'reminder_1h', 'reminder_30m', 'reminder_15m'] as const)(
        'absent when %s is on',
        (flag) => {
          renderMed({ ...SILENT_ISH, [flag]: true });
          expect(warning()).toBeNull();
        }
      );

      it('never on a task or an appointment', () => {
        for (const event_type of ['task', 'appointment'] as const) {
          const { unmount } = render(
            <AddEventModal
              circleId={CIRCLE_ID}
              event={makeReminderEvent({ event_type, duration_minutes: 30 }, SILENT_ISH)}
              onClose={vi.fn()}
            />
          );
          openMoreDetails();
          expect(warning()).toBeNull();
          unmount();
        }
      });
    });

    it('reverts to the ordinary off-notice once an earlier reminder is picked', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      expandRemindersRow();

      await user.click(screen.getByRole('checkbox', { name: 'At the scheduled time' }));
      await user.click(screen.getByRole('checkbox', { name: '1 hour before' }));

      expect(
        screen.getByText(/only the earlier reminders you pick below/)
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/the first alert would be the follow-up that it hasn't been marked yet/)
      ).not.toBeInTheDocument();
    });

    it('shows the same at-time anchor for a task, without the medication escalation', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      // A task DOES get an at-time alert now — that is the whole feature. What
      // stays medication-only is the missed-dose escalation chain.
      const anchor = screen.getByRole('checkbox', { name: 'At the scheduled time' });
      expect(anchor).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByText('Earlier reminders')).toBeInTheDocument();
      expect(screen.queryByText(/we follow up: a follow-up reminder/)).not.toBeInTheDocument();
    });

    it('warns only once the at-due anchor is switched OFF — the genuinely silent state', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      const anchor = screen.getByRole('checkbox', { name: 'At the scheduled time' });
      expect(
        screen.queryByText(/Nothing will be sent at the scheduled time/)
      ).not.toBeInTheDocument();

      await user.click(anchor);

      expect(anchor).toHaveAttribute('aria-checked', 'false');
      // Inside the checkbox's own description, so the consequence is announced
      // with the control rather than carried by color alone.
      const describedBy = anchor.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy as string)).toContainElement(
        screen.getByText(/Nothing will be sent at the scheduled time/)
      );
      // Turning the anchor off must NOT drag the master down with it — the four
      // earlier reminders are still armed (15m is on for a fresh task).
      expect(screen.getByRole('switch', { name: 'Enable notifications' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });

    it('warns about the missed-dose alert when a medication has reminders off', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      expandRemindersRow();

      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      await user.click(master);

      const warning = screen.getByText(
        "No one will be notified when this dose is due, and no one will be alerted if it hasn't been marked."
      );
      // Not color-only: the consequence is inside the switch's own description.
      const describedBy = master.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy as string)).toContainElement(warning);
      // Master off hides the earlier-reminders group entirely.
      expect(screen.queryByText('Earlier reminders')).not.toBeInTheDocument();
    });

    it('keeps the legend naming the fieldset, with the explainer trigger outside it', () => {
      renderNew('medication');
      expandRemindersRow();

      // FALSIFY BY: wrapping the `<legend>` in a flex row with the button. A
      // legend that is not the fieldset's first child stops naming the group,
      // and nesting the button inside it instead appends "How notifications
      // work" to the name every control in the fieldset inherits.
      expect(screen.getByRole('group', { name: 'Reminders' })).toBeInTheDocument();
      expect(
        screen.queryByRole('group', { name: /How notifications work/ })
      ).not.toBeInTheDocument();
    });

    it('opens the "How notifications work" explainer, escalation section included', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      expandRemindersRow();

      await user.click(screen.getByRole('button', { name: 'How notifications work' }));

      const dialog = screen.getByRole('dialog', { name: 'How notifications work' });
      expect(dialog).toBeInTheDocument();
      // Reworded for web on purpose: mobile promises "You'll receive a
      // notification", which contradicts this section's own "the web app cannot
      // send them" a few lines above.
      expect(
        within(dialog).getByText('A notification is sent at the scheduled time, to the CircleCare mobile app.')
      ).toBeInTheDocument();
      expect(within(dialog).getByText('If nobody marks the dose')).toBeInTheDocument();
      expect(within(dialog).getByText('Early reminders')).toBeInTheDocument();
    });

    it('omits the escalation section of the explainer for a task', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      await user.click(screen.getByRole('button', { name: 'How notifications work' }));

      const dialog = screen.getByRole('dialog', { name: 'How notifications work' });
      // There is no missed-dose chain for a task, so there is nothing to explain.
      expect(within(dialog).queryByText('If nobody marks the dose')).not.toBeInTheDocument();
      expect(within(dialog).getByText('Scheduled reminders')).toBeInTheDocument();
    });

    it('carries the self-care wording into the explainer too', async () => {
      // One sentence, one place to keep true: the explainer reuses the inline
      // escalation string rather than holding a second copy of it, which is how
      // mobile's now-dead `escalationInfo` drifted to 15 min / 1 hr / 2 hrs.
      useCircleResult.circle = { is_self_care: true };
      const user = userEvent.setup();
      renderNew('medication');
      expandRemindersRow();

      await user.click(screen.getByRole('button', { name: 'How notifications work' }));

      const dialog = screen.getByRole('dialog', { name: 'How notifications work' });
      expect(
        within(dialog).getByText(/we follow up: you after 15 minutes/)
      ).toBeInTheDocument();
    });

    it('shows the neutral off note for a task with reminders off', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      await user.click(screen.getByRole('switch', { name: 'Enable notifications' }));

      expect(screen.getByText('No one will be reminded about this — not you, and not anyone else in the circle.')).toBeInTheDocument();
      expect(
        screen.queryByText(/No one will be notified when this dose is due/)
      ).not.toBeInTheDocument();
    });

    // ── One-way sync of the four boxes with the master toggle (task/appt only).
    // The boxes can take the master down (rule 2, and only into real silence);
    // the master never touches a box (rule 1 is gone). See
    // nextReminderControlState.

    it('rule 2 does NOT fire while the at-due anchor is armed', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      const fifteen = screen.getByRole('checkbox', { name: '15 minutes before' });
      expect(master).toHaveAttribute('aria-checked', 'true');
      // Nothing in "Earlier reminders" is pre-selected any more, so this test
      // has to ARM the box it is about to take away.
      expect(fifteen).toHaveAttribute('aria-checked', 'false');
      await user.click(fifteen);
      expect(fifteen).toHaveAttribute('aria-checked', 'true');

      await user.click(fifteen);

      // This used to take the master down with it, because "no earlier
      // reminders" meant "silent". It no longer does: the anchor still fires at
      // the scheduled time, and flipping the master would discard an alert the
      // user never asked to lose.
      expect(master).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('checkbox', { name: 'At the scheduled time' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(screen.getByRole('group', { name: 'Earlier reminders' })).toBeInTheDocument();
      // Not silent, so no warning.
      expect(
        screen.queryByText('Select at least one time, or no reminder will be sent.')
      ).not.toBeInTheDocument();
    });

    it('rule 2 — unchecking the LAST earlier reminder with the anchor OFF switches the master off', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      // Arm 15m first — it is no longer pre-selected — then reach real silence:
      // the anchor off, and only then is "no earlier reminders" the same
      // statement as "master off".
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));
      await user.click(screen.getByRole('checkbox', { name: 'At the scheduled time' }));
      expect(master).toHaveAttribute('aria-checked', 'true');

      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));

      expect(master).toHaveAttribute('aria-checked', 'false');
      // Master off collapses the group, so the honest-state copy is the off note.
      expect(screen.queryByRole('group', { name: 'Earlier reminders' })).not.toBeInTheDocument();
      expect(screen.getByText('No one will be reminded about this — not you, and not anyone else in the circle.')).toBeInTheDocument();
    });

    it('rule 2 does NOT fire while another earlier reminder is still checked', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      // Two boxes on, then one back off: the master must not follow it down
      // while another earlier reminder is still armed.
      await user.click(screen.getByRole('checkbox', { name: '24 hours before' }));
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));

      expect(screen.getByRole('switch', { name: 'Enable notifications' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(screen.getByRole('checkbox', { name: '24 hours before' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });

    it('rule 1 is GONE — the master back on with nothing selected checks NOTHING', async () => {
      // This used to re-check "15 minutes before" on the way back up, on the
      // grounds that a master reading "on" over an entry that cannot speak is a
      // lie. It is — but the fix is to SAY SO, not to tick a box the user never
      // tapped. `showNoneSelectedWarning` covers exactly this state, and it is
      // already the only thing standing behind the same state on the edit form,
      // which must not auto-correct a hydrated row.
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      // Reach real silence: 15m armed, the anchor off, THEN the only box
      // unchecked. Rule 2 takes the master down once nothing is left to fire.
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));
      await user.click(screen.getByRole('checkbox', { name: 'At the scheduled time' }));
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));
      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      expect(master).toHaveAttribute('aria-checked', 'false');

      await user.click(master);

      expect(master).toHaveAttribute('aria-checked', 'true');
      for (const name of [
        '24 hours before',
        '1 hour before',
        '30 minutes before',
        '15 minutes before',
      ]) {
        expect(screen.getByRole('checkbox', { name })).toHaveAttribute('aria-checked', 'false');
      }
      // The anchor is still off, so this state IS silent — and the user is told
      // rather than quietly corrected.
      expect(screen.getByRole('checkbox', { name: 'At the scheduled time' })).toHaveAttribute(
        'aria-checked',
        'false'
      );
      expect(
        screen.getByText('Select at least one time, or no reminder will be sent.')
      ).toBeInTheDocument();
    });

    /**
     * THE MUTE BUTTON IS A MUTE BUTTON.
     *
     * "Anchor armed, all four earlier boxes off" is now the DEFAULT state of a
     * fresh task, and it is also the state rule 2 leaves behind when the last
     * earlier reminder is unchecked. An off→on cycle of the master used to
     * re-check "15 minutes before" from it — silently arming an early push on an
     * entry the user had only muted and unmuted.
     *
     * `reminderFlagsForSave` saves the selection verbatim, so that re-check went
     * straight to the wire: a toggle that is supposed to mean "mute / unmute"
     * shipped a 15-minute-early push nobody asked for.
     */
    it('a master off→on cycle invents nothing', async () => {
      const user = userEvent.setup();
      renderNew('task');
      await setTaskTime(user);

      // The fresh state, untouched: the anchor carries the task and no earlier
      // reminder is selected.
      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      expect(master).toHaveAttribute('aria-checked', 'true');

      await user.click(master);
      expect(master).toHaveAttribute('aria-checked', 'false');
      await user.click(master);
      expect(master).toHaveAttribute('aria-checked', 'true');

      // Nothing was invented: the anchor still carries the entry, and the box
      // the user unchecked stays unchecked.
      expect(screen.getByRole('checkbox', { name: 'At the scheduled time' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      for (const name of [
        '24 hours before',
        '1 hour before',
        '30 minutes before',
        '15 minutes before',
      ]) {
        expect(screen.getByRole('checkbox', { name })).toHaveAttribute('aria-checked', 'false');
      }
      // Not silent — the anchor fires — so no warning either.
      expect(
        screen.queryByText('Select at least one time, or no reminder will be sent.')
      ).not.toBeInTheDocument();
    });

    it('a master off→on cycle with the anchor armed saves the selection unchanged', async () => {
      // The wire half of the test above. `reminderFlagsForSave` is verbatim now,
      // so anything the sync rules invent is persisted.
      const user = userEvent.setup();
      renderNew('task');

      await user.type(titleField(), 'Refill the water jug');
      await setTaskTime(user);
      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      await user.click(master);
      await user.click(master);
      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.notifications_enabled).toBe(true);
      expect(payload.reminder_at_due).toBe(true);
      expect(payload.reminder_15m).toBe(false);
      expect(payload.reminder_30m).toBe(false);
      expect(payload.reminder_1h).toBe(false);
      expect(payload.reminder_24h).toBe(false);
    });

    it('rule 3 — a manual off then on restores the previous selection, not the default', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeReminderEvent(
            { event_type: 'task', duration_minutes: 30 },
            { notifications_enabled: true, reminder_24h: true, reminder_15m: false }
          )}
          onClose={vi.fn()}
        />
      );

      expandRemindersRow();
      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      await user.click(master);
      expect(master).toHaveAttribute('aria-checked', 'false');

      await user.click(master);

      // The four values are never cleared and the master never writes to them,
      // so the user's 24h choice comes back exactly as it was.
      expect(screen.getByRole('checkbox', { name: '24 hours before' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(screen.getByRole('checkbox', { name: '15 minutes before' })).toHaveAttribute(
        'aria-checked',
        'false'
      );
    });

    it('sends the at-due anchor ON for an ordinary timed task nobody touched', async () => {
      // The default path, and the one an omitted key would break QUIETLY: the
      // column default is TRUE, so a payload missing `reminder_at_due` still
      // produces the right row on CREATE and silently keeps the old value on a
      // partial-patch UPDATE. Only an explicit `true` proves the control is
      // actually wired through to the API.
      const user = userEvent.setup();
      renderNew('task');

      await user.type(titleField(), 'Pick up prescription');
      await setTaskTime(user);
      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.reminder_at_due).toBe(true);
      expect(payload.notifications_enabled).toBe(true);
    });

    /**
     * THE ANCHOR OFF WHILE EVERYTHING ELSE STAYS ON — the one state that proves
     * the switch reaches the wire.
     *
     * `reminderFlagsForSave` no longer rewrites anything, so the ONLY way a
     * `reminder_at_due: false` reaches a payload is a control the user touched.
     * That was not always so: it used to zero the whole set on master-off or a
     * missing scheduled_time, and every other `false` in this file came from
     * there — none of them could tell "the user switched the anchor off" apart
     * from "the anchor was never sent", and hardwiring the payload field to a
     * literal `true` left the entire suite green.
     *
     * Here the master stays ON and 15m stays checked — rule 2 deliberately does
     * not fire for the anchor itself — so the only thing that can make this
     * `false` is the control the user actually touched. Silently re-arming it
     * would send a push at the exact moment the user asked for silence.
     */
    it('saves the anchor OFF while the rest of the entry stays on', async () => {
      const user = userEvent.setup();
      renderNew('task');

      await user.type(titleField(), 'Call the pharmacy');
      await setTaskTime(user);
      // 15m is no longer on by default, so the user arms it here — it is what
      // keeps the master up while the anchor comes down (rule 2 needs REAL
      // silence), and it makes the anchor the only thing that changed.
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));
      await user.click(screen.getByRole('checkbox', { name: 'At the scheduled time' }));
      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.reminder_at_due).toBe(false);
      // The state that makes the assertion above meaningful: nothing else was
      // switched off, so nothing else could have zeroed the set.
      expect(payload.notifications_enabled).toBe(true);
      expect(payload.reminder_15m).toBe(true);
    });

    it('a task turned fully off saves nothing on — the sync never re-arms a flag', async () => {
      const user = userEvent.setup();
      renderNew('task');

      await user.type(titleField(), 'Water the plants');
      await setTaskTime(user);
      // 15m on, anchor off, 15m back off — rule 2 then takes the master down.
      // (The box has to be armed first: nothing in the group starts selected.)
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));
      await user.click(screen.getByRole('checkbox', { name: 'At the scheduled time' }));
      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));
      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.notifications_enabled).toBe(false);
      // `reminder_at_due` is NOT NULL DEFAULT TRUE — omitting it would have the
      // row come back with the one alert the user just switched off.
      expect(payload.reminder_at_due).toBe(false);
      expect(payload.reminder_15m).toBe(false);
      expect(payload.reminder_30m).toBe(false);
      expect(payload.reminder_1h).toBe(false);
      expect(payload.reminder_24h).toBe(false);
    });

    // ── Medication is NEVER coupled: notifications_enabled alone drives the
    // at-dose-time push and the escalation chain, so the four boxes are genuinely
    // optional extras and linking them would either invent a pre-reminder or
    // silence the missed-dose alerts.

    it('medication — unchecking the last earlier reminder leaves the master ON (rule 2 skipped)', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      expandRemindersRow();

      // 15m starts OFF for every type now — every event alerts at its scheduled
      // time on its own, so nothing earlier is pre-selected. Turn it ON first so
      // this still exercises what it is named for: unchecking the LAST earlier
      // reminder must not flip the master off.
      const fifteenMed = screen.getByRole('checkbox', { name: '15 minutes before' });
      expect(fifteenMed).toHaveAttribute('aria-checked', 'false');
      await user.click(fifteenMed);
      expect(fifteenMed).toHaveAttribute('aria-checked', 'true');

      await user.click(fifteenMed);

      expect(screen.getByRole('switch', { name: 'Enable notifications' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(screen.getByRole('checkbox', { name: '15 minutes before' })).toHaveAttribute(
        'aria-checked',
        'false'
      );
      // The dose-time push and escalation chain are unaffected.
      expect(screen.getByText('At the scheduled time')).toBeInTheDocument();
    });

    it('medication — turning the master on with nothing selected checks NOTHING', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeReminderEvent(
            { event_type: 'medication', medication_name: 'Lisinopril' },
            { notifications_enabled: false, reminder_15m: false }
          )}
          onClose={vi.fn()}
        />
      );

      expandRemindersRow();
      await user.click(screen.getByRole('switch', { name: 'Enable notifications' }));

      for (const name of [
        '24 hours before',
        '1 hour before',
        '30 minutes before',
        '15 minutes before',
      ]) {
        expect(screen.getByRole('checkbox', { name })).toHaveAttribute('aria-checked', 'false');
      }
    });

    it('medication — a manual off then on leaves the four flags exactly as they were (rule 3 parity)', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeReminderEvent(
            { event_type: 'medication', medication_name: 'Lisinopril' },
            { notifications_enabled: true, reminder_1h: true, reminder_15m: false }
          )}
          onClose={vi.fn()}
        />
      );

      expandRemindersRow();
      const master = screen.getByRole('switch', { name: 'Enable notifications' });
      await user.click(master);
      await user.click(master);

      expect(screen.getByRole('checkbox', { name: '1 hour before' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(screen.getByRole('checkbox', { name: '15 minutes before' })).toHaveAttribute(
        'aria-checked',
        'false'
      );
    });

    it('a LEGACY task with all four flags off is NOT silent — the anchor hydrates ON', async () => {
      // This row was written before `reminder_at_due` existed, so the response
      // simply omits the key. The column is NOT NULL DEFAULT TRUE, so the server
      // WILL send the at-time alert: hydrating the switch to off would show a
      // state the backend disagrees with, and an untouched Save would then write
      // that disagreement back as fact.
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeReminderEvent(
            { event_type: 'task', duration_minutes: 30 },
            {
              notifications_enabled: true,
              reminder_24h: false,
              reminder_1h: false,
              reminder_30m: false,
              reminder_15m: false,
            }
          )}
          onClose={vi.fn()}
        />
      );

      expandRemindersRow();
      expect(screen.getByRole('checkbox', { name: 'At the scheduled time' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      // The old "you have selected nothing, this will be silent" warning would
      // now be crying wolf — the entry alerts at its scheduled time.
      expect(
        screen.queryByText('Select at least one time, or no reminder will be sent.')
      ).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Earlier reminders' })).not.toHaveAttribute(
        'aria-describedby'
      );
    });

    it('an explicit at-due opt-out with nothing else on hydrates into the warning, NOT auto-corrected', async () => {
      // The companion state: the user deliberately turned the anchor off and has
      // no earlier reminders either. That IS silence, and it is the only way to
      // reach it. Auto-fixing on hydrate would silently mutate an entry the user
      // never touched, so the warning is the safety net.
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeReminderEvent(
            { event_type: 'task', duration_minutes: 30 },
            {
              notifications_enabled: true,
              reminder_at_due: false,
              reminder_24h: false,
              reminder_1h: false,
              reminder_30m: false,
              reminder_15m: false,
            }
          )}
          onClose={vi.fn()}
        />
      );

      expandRemindersRow();
      const warning = screen.getByText('Select at least one time, or no reminder will be sent.');
      const group = screen.getByRole('group', { name: 'Earlier reminders' });
      expect(group).toHaveAttribute('aria-describedby', warning.id);
      // Nothing was flipped for the user: the state is reported, not repaired.
      expect(screen.getByRole('switch', { name: 'Enable notifications' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(screen.getByRole('checkbox', { name: 'At the scheduled time' })).toHaveAttribute(
        'aria-checked',
        'false'
      );
      for (const name of [
        '24 hours before',
        '1 hour before',
        '30 minutes before',
        '15 minutes before',
      ]) {
        expect(screen.getByRole('checkbox', { name })).toHaveAttribute('aria-checked', 'false');
      }
    });

    it('never shows the none-selected warning for a medication (baseline still fires)', async () => {
      const user = userEvent.setup();
      renderNew('medication');
      expandRemindersRow();

      await user.click(screen.getByRole('checkbox', { name: '15 minutes before' }));

      expect(
        screen.queryByText('Select at least one time, or no reminder will be sent.')
      ).not.toBeInTheDocument();
      expect(screen.getByText('At the scheduled time')).toBeInTheDocument();
    });

    it('saves exactly the chosen flags — the messaging changes no payload', async () => {
      const user = userEvent.setup();
      renderNew('task');

      await user.type(titleField(), 'Water the plants');
      await setTaskTime(user);
      // Pick 24h and nothing else — no box starts checked, so the master is
      // never taken down and the payload is purely the user's choice.
      await user.click(screen.getByRole('checkbox', { name: '24 hours before' }));
      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      const payload = mutateCreate.mock.calls[0][0];
      expect(payload.notifications_enabled).toBe(true);
      expect(payload.reminder_24h).toBe(true);
      expect(payload.reminder_15m).toBe(false);
      expect(payload.reminder_30m).toBe(false);
      expect(payload.reminder_1h).toBe(false);
    });
  });

  describe('appointment end time', () => {
    it('prefills a 30-minute end time when a start time is picked', async () => {
      const user = userEvent.setup();
      renderNew('appointment');

      await setTime(user, '14:00');

      expect(toInput()).toHaveValue('14:30');
    });
  });

  // "Who's doing it?" is a radiogroup of tiles in the simple task form (Anyone, Me, then members).
  const OWNER_ID = '11111111-1111-4111-8111-111111111111';
  const RECIPIENT_ID = '22222222-2222-4222-8222-222222222222';
  const CAREGIVER_ID = '33333333-3333-4333-8333-333333333333';
  const MEMBERS = [
    { id: OWNER_ID, first_name: 'Tess', email: 't@example.com', is_care_recipient: false },
    { id: RECIPIENT_ID, first_name: 'Ray', email: 'r@example.com', is_care_recipient: true },
    { id: CAREGIVER_ID, first_name: null, email: 'cara@example.com', is_care_recipient: false },
  ];
  const whoGroup = (): HTMLElement => screen.getByRole('radiogroup', { name: "Who's doing it?" });

  describe('assignee', () => {
    it('sends an explicit null when an assigned task is set back to Anyone', async () => {
      const user = userEvent.setup();
      useCircleResult.members = MEMBERS;

      renderEdit(makeEvent({ event_type: 'task', assigned_to: OWNER_ID, duration_minutes: 30 }));

      // Clear the assignee — this used to be dropped from the payload, so the
      // previous assignee survived the save.
      await user.click(within(whoGroup()).getByRole('radio', { name: 'Anyone' }));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const args = mutateUpdate.mock.calls[0][0];
      expect(args.data.assigned_to).toBeNull();
    });
  });

  // An independent care recipient with their own phone can OWN a task (e.g.
  // meal-time reminders): the backend accepts them as `assigned_to` and sends
  // the reminder only to the assignee. The picker used to filter them out.
  describe('assignee — the care recipient is assignable', () => {
    afterEach(async () => {
      const { default: i18n } = await import('@/i18n');
      if (i18n.language !== 'en') await i18n.changeLanguage('en');
    });

    const labels = (group: HTMLElement = whoGroup()): string[] =>
      within(group)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('aria-label') ?? r.textContent ?? '');

    it('lists Anyone first, then every member in order with the recipient captioned (EN)', () => {
      useCircleResult.members = MEMBERS;
      renderNew('task');

      expect(labels()).toEqual(['Anyone', 'Tess', 'Ray, Care recipient', 'cara']);
      // Default stays "Anyone" (unassigned).
      expect(within(whoGroup()).getByRole('radio', { name: 'Anyone' })).toBeChecked();
    });

    it('captions the recipient in Spanish', async () => {
      const { default: i18n } = await import('@/i18n');
      await i18n.changeLanguage('es');
      useCircleResult.members = MEMBERS;
      renderNew('task');

      const group = screen.getByRole('radiogroup', { name: '¿Quién lo hace?' });
      expect(labels(group)).toContain('Ray, Persona cuidada');
      expect(labels(group)).toContain('Tess');
    });

    it('creates a task assigned to the recipient (his user_id is sent as assigned_to)', async () => {
      const user = userEvent.setup();
      useCircleResult.members = MEMBERS;
      renderNew('task');

      await user.type(titleField(), 'Lunch');
      await setTime(user, '12:00');
      await user.click(within(whoGroup()).getByRole('radio', { name: /^Ray/ }));
      expect(within(whoGroup()).getByRole('radio', { name: /^Ray/ })).toBeChecked();

      await user.click(createBtn());
      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
      expect(mutateCreate.mock.calls[0][0].assigned_to).toBe(RECIPIENT_ID);
    });

    it('hydrates a recipient-assigned task on edit and keeps him (not reset to Anyone)', async () => {
      const user = userEvent.setup();
      useCircleResult.members = MEMBERS;
      renderEdit(makeEvent({ event_type: 'task', assigned_to: RECIPIENT_ID, duration_minutes: 30 }));

      // The validity effect drops an assignee missing from the options' source
      // list — a recipient must survive it.
      expect(within(whoGroup()).getByRole('radio', { name: /^Ray/ })).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(mutateUpdate.mock.calls[0][0].data.assigned_to).toBe(RECIPIENT_ID);
    });

    it('reassigns an existing task from a caregiver to the recipient', async () => {
      const user = userEvent.setup();
      useCircleResult.members = MEMBERS;
      renderEdit(makeEvent({ event_type: 'task', assigned_to: OWNER_ID, duration_minutes: 30 }));

      await user.click(within(whoGroup()).getByRole('radio', { name: /^Ray/ }));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(mutateUpdate.mock.calls[0][0].data.assigned_to).toBe(RECIPIENT_ID);
    });
  });
});

/**
 * The "15 minutes before" DEFAULT — OFF for EVERY type, matching mobile's
 * `defaultReminder15mFor`.
 *
 * Every event now alerts at its scheduled time on its own: a medication off
 * `notifications_enabled` (plus the escalation chain), a task or appointment off
 * `reminder_at_due`, which `process_task_reminders()` reads for exactly those
 * two types. Nothing in "Earlier reminders" is therefore pre-selected — an
 * earlier push is a second notification, and a second notification is a choice.
 *
 * THESE RENDER THE MODAL. An earlier version of this block re-implemented the
 * default as a local `defaultFor` arrow and asserted against that, which would
 * have stayed green through any change to the component whatsoever.
 */
describe('AddEventModal — the 15-minute default', () => {
  /** The reminders fieldset needs a time for anything but a medication. */
  async function openReminders(
    user: ReturnType<typeof userEvent.setup>,
    type: 'medication' | 'task' | 'appointment'
  ): Promise<void> {
    if (type !== 'medication') await setTime(user, '14:00');
    expandRemindersRow();
  }

  it.each(['medication', 'task', 'appointment'] as const)('is OFF for a new %s', async (type) => {
    const user = userEvent.setup();
    render(<AddEventModal circleId={CIRCLE_ID} initialType={type} onClose={vi.fn()} />);
    await openReminders(user, type);

    expect(screen.getByRole('checkbox', { name: '15 minutes before' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    // Off is not silent: the anchor is what carries every fresh entry now.
    expect(screen.getByRole('checkbox', { name: 'At the scheduled time' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  /**
   * `??` not `||`, and hydration NEVER re-derives the default.
   *
   * A task created under the old task/appointment default really does hold
   * `reminder_15m = true` — that is what the cron will send — so the edit form
   * has to show it. Rewriting it to the new default on open would mutate a
   * notification the user never touched, and `reminderFlagsForSave` would write
   * the mutation back on the next save.
   */
  it('shows a stored TRUE on a task written under the old default', () => {
    render(
      <AddEventModal
        circleId={CIRCLE_ID}
         
        event={makeReminderEvent(
          { event_type: 'task', duration_minutes: 30 },
          { notifications_enabled: true, reminder_15m: true }
        )}
        onClose={vi.fn()}
      />
    );
    expandRemindersRow();
    expect(screen.getByRole('checkbox', { name: '15 minutes before' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it('shows a stored FALSE on a medication the user deliberately unticked', () => {
    render(
      <AddEventModal
        circleId={CIRCLE_ID}
        event={makeReminderEvent(
          { event_type: 'medication', medication_name: 'Lisinopril' },
          { notifications_enabled: true, reminder_15m: false }
        )}
        onClose={vi.fn()}
      />
    );
    expandRemindersRow();
    expect(screen.getByRole('checkbox', { name: '15 minutes before' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });
});

describe('AddEventModal RxNorm lookup (mobile parity)', () => {
  it('sends the picked drug\'s rxcui, and drops it once the name is hand-edited', async () => {
    const { searchDrugs } = await import('@/api/drugs');
    vi.mocked(searchDrugs).mockResolvedValue([
      { rxcui: '6809', name: 'Metformin', strength: null, dosageForm: null },
    ]);
    const user = userEvent.setup();
    renderNew('medication');

    const name = screen.getByRole('combobox', { name: /^Medication name/ });
    await user.type(name, 'metf');
    await user.click(await screen.findByRole('option', { name: 'Metformin' }));
    expect(name).toHaveValue('Metformin');

    // A far-future date, so the past-time confirm never intervenes.
    fireEvent.change(startsInput(), { target: { value: '2099-01-01' } });
    await user.click(doseChip(/Morning/));
    await user.click(createBtn());

    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0]).toMatchObject({ medication_name: 'Metformin', rxcui: '6809' });
  });

  it('a name the directory does not know saves as typed with no warning (non-US brand names)', async () => {
    const { searchDrugs } = await import('@/api/drugs');
    vi.mocked(searchDrugs).mockResolvedValue([]);
    const user = userEvent.setup();
    renderNew('medication');

    await user.type(screen.getByRole('combobox', { name: /^Medication name/ }), 'Doliprane');
    await waitFor(() => expect(searchDrugs).toHaveBeenCalled());
    expect(screen.queryByText(/not found|not recogni[sz]ed|check (the )?spelling|couldn.t find/i)).toBeNull();
    // Onboarding 1.3.1: the only row is "Use ... as typed" (an unknown drug never blocks).
    const list = await screen.findByRole('listbox', { name: 'Medication suggestions' });
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByTestId('drug-use-as-typed')).toBeInTheDocument();
    fireEvent.change(startsInput(), { target: { value: '2099-01-01' } });
    await user.click(doseChip(/Morning/));
    await user.click(createBtn());

    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0]).toMatchObject({ medication_name: 'Doliprane' });
    expect(mutateCreate.mock.calls[0][0]).not.toHaveProperty('rxcui');
  });

  it('sends no rxcui for a typed name', async () => {
    const user = userEvent.setup();
    renderNew('medication');

    await user.type(screen.getByRole('combobox', { name: /^Medication name/ }), 'Metformin');
    fireEvent.change(startsInput(), { target: { value: '2099-01-01' } });
    await user.click(doseChip(/Morning/));
    await user.click(createBtn());

    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0]).not.toHaveProperty('rxcui');
  });
  // ──────────────────────────────────────────────────────────────────────────
  // DOUBLE SUBMIT — a duplicated MEDICATION SERIES is a care record, not a
  // cosmetic glitch: two series means two reminder schedules and two
  // dose-confirmation streams for one drug, which doubles the denominator of
  // the adherence figure a clinician reads.
  //
  // `if (!canEdit || isPending) return` cannot stop it. `isPending` is React
  // Query state, committed a render AFTER the event that started the request,
  // so a second submit dispatched in the SAME tick re-enters the handler with
  // the flag still false — and `disabled` on the button is not consulted at all
  // by implicit form submission (Enter in a field) or a synthetic
  // `requestSubmit()`. See `useGuardedSubmit`'s docstring, which was written
  // about exactly this shape.
  //
  // These use `submitFormTwice`, NOT two awaited `userEvent.click`s: userEvent
  // awaits between interactions, so React commits the first render and a
  // state-flag "fix" would pass while the real bug shipped.
  // ──────────────────────────────────────────────────────────────────────────
  describe('double submit', () => {
    async function fillFutureMedication(): Promise<HTMLFormElement> {
      const user = userEvent.setup();
      await user.type(screen.getByRole('combobox', { name: /^Medication name/ }), 'Metformin');
      fireEvent.change(startsInput(), { target: { value: '2099-01-01' } });
      await user.click(doseChip(/Morning/));
      const form = document.getElementById('add-event-form');
      if (!(form instanceof HTMLFormElement)) throw new Error('add-event-form not found');
      return form;
    }

    it('creates ONE medication series when the form is submitted twice in one tick', async () => {
      // Never settles: the request is still in flight when the second submit
      // arrives, which is the only state in which the guard is under test. A
      // `vi.fn()` returning undefined would resolve on the next microtask and
      // legitimately free the guard.
      mutateCreate.mockImplementation(() => neverSettles());
      renderNew('medication');

      const form = await fillFutureMedication();
      await submitFormTwice(form);

      expect(mutateCreate).toHaveBeenCalledTimes(1);
    });

    it('still saves on a genuine RESUBMIT after the first attempt failed', async () => {
      // The guard must be released on the rejection path too — otherwise a
      // failed save latches the form shut for the rest of its life.
      mutateCreate.mockRejectedValueOnce(new Error('500'));
      renderNew('medication');

      const form = await fillFutureMedication();
      await submitFormTwice(form);
      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));

      mutateCreate.mockResolvedValueOnce({ id: 'e-1' });
      await submitFormTwice(form);
      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(2));
    });

    it('a validation failure does not latch the form — the corrected submit goes through', async () => {
      const user = userEvent.setup();
      renderNew('appointment');

      const form = document.getElementById('add-event-form');
      if (!(form instanceof HTMLFormElement)) throw new Error('add-event-form not found');

      // Empty title → the handler returns before any request.
      await submitFormTwice(form);
      expect(mutateCreate).not.toHaveBeenCalled();

      await user.type(titleField(), 'Eye exam');
      fireEvent.change(startsInput(), { target: { value: '2099-01-01' } });
      await user.click(createBtn());

      await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    });
  });
});

// ── Days of the week (docs/plans/weekly-days-of-week.md, Task 25) ────────────
//
// "Today" is frozen at 2026-06-15T18:00:00Z = Monday 14:00 in New York (the
// recipient's zone). Only Date is faked, so userEvent's timers stay real.
// Weekdays used below (0=Sun): 06-01 Mon, 06-15 Mon, 06-16 Tue, 06-17 Wed,
// 06-23 Tue, 06-25 Thu. Every case is an ALL-DAY task/appointment, so the
// viewer and recipient dates are the same string and nothing here depends on
// the zone conversion (which has its own suite above).
describe('AddEventModal — days of the week', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T18:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const chip = (name: string): HTMLElement => screen.getByRole('checkbox', { name });
  const repeatGroup = (): HTMLElement => screen.getByRole('group', { name: 'Repeat on' });

  /** A series ROOT, all-day, so no end-time validation gets in the way. */
  function makeSeries(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return makeEvent({
      id: 'root-1',
      event_type: 'task',
      title: 'Physio exercises',
      scheduled_time: null,
      recurrence_rule: 'weekly',
      ...overrides,
    });
  }

  /** How often? > Custom… > Some days: the day chips open inline under the grid. */
  async function chooseSomeDays(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await user.click(screen.getByTestId('task-repeat-custom'));
    await user.click(
      within(screen.getByTestId('task-repeat-custom-panel')).getByRole('radio', { name: 'Some days' })
    );
  }

  async function createTaskOn(date: string): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup();
    renderNew('task');
    await user.type(titleField(), 'Physio exercises');
    fireEvent.change(startsInput(), { target: { value: date } });
    return user;
  }

  it('reveals the chips inline in week order and pre-selects the start date weekday', async () => {
    const user = await createTaskOn('2026-06-16'); // Tuesday
    await chooseSomeDays(user);

    const names = within(repeatGroup())
      .getAllByRole('checkbox')
      .map((el) => el.getAttribute('aria-label'));
    // EN weeks start on Sunday; full names are the accessible names.
    expect(names).toEqual([
      'Sunday',
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
    ]);
    expect(chip('Tuesday')).toHaveAttribute('aria-checked', 'true');
    expect(chip('Monday')).toHaveAttribute('aria-checked', 'false');
    // Short visible names; the summary line under the chips.
    expect(chip('Tuesday')).toHaveTextContent('Tue');
    expect(within(repeatGroup().parentElement!.parentElement!).getByText('Tue', { selector: 'p' }))
      .toBeInTheDocument();
    // Nothing moves — the start day is selected — and nothing is locked on a create.
    expect(screen.queryByText(/^First time:/)).not.toBeInTheDocument();
    expect(chip('Tuesday')).not.toHaveAttribute('aria-disabled');
  });

  it('creates weekly + the chosen days and moves the start to the first selected day', async () => {
    const user = await createTaskOn('2026-06-16'); // Tuesday
    await chooseSomeDays(user);
    await user.click(chip('Tuesday')); // off
    await user.click(chip('Friday'));
    await user.click(chip('Monday'));
    await user.click(chip('Wednesday'));

    expect(screen.getByText('Mon, Wed, Fri')).toBeInTheDocument();
    // Tuesday is not selected: the series cannot start there.
    expect(screen.getByText('First time: Wed, Jun 17')).toBeInTheDocument();

    await user.click(createBtn());
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    const payload = mutateCreate.mock.calls[0][0];
    expect(payload.recurrence_rule).toBe('weekly');
    expect(payload.recurrence_days).toEqual([1, 3, 5]);
    expect(payload.scheduled_date).toBe('2026-06-17');
  });

  it('a single day is weekly + [that day], with the start left where it is', async () => {
    const user = await createTaskOn('2026-06-16');
    await chooseSomeDays(user);
    await user.click(createBtn());

    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    const payload = mutateCreate.mock.calls[0][0];
    expect(payload.recurrence_rule).toBe('weekly');
    expect(payload.recurrence_days).toEqual([2]);
    expect(payload.scheduled_date).toBe('2026-06-16');
  });

  it('refuses to save with no day selected: inline error, focus on the chips, no request', async () => {
    const user = await createTaskOn('2026-06-16');
    await chooseSomeDays(user);
    await user.click(chip('Tuesday')); // now empty

    await user.click(createBtn());

    expect(mutateCreate).not.toHaveBeenCalled();
    const error = screen.getByText('Choose at least one day');
    // The error is among the descriptions (the PK23 zone note may follow it).
    expect(repeatGroup().getAttribute('aria-describedby')!.split(' ')).toContain(error.closest('p')!.id);
    expect(repeatGroup()).toHaveFocus();

    // Picking a day clears the error and the save goes through.
    await user.click(chip('Thursday'));
    expect(screen.queryByText('Choose at least one day')).not.toBeInTheDocument();
    await user.click(createBtn());
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
  });

  it('all seven days are saved as Daily, with no day list', async () => {
    const user = await createTaskOn('2026-06-16');
    await chooseSomeDays(user);
    for (const day of ['Sunday', 'Monday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']) {
      await user.click(chip(day));
    }

    await user.click(createBtn());
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    const payload = mutateCreate.mock.calls[0][0];
    expect(payload.recurrence_rule).toBe('daily');
    expect(payload).not.toHaveProperty('recurrence_days');
    expect(payload.scheduled_date).toBe('2026-06-16');
  });

  it('Space toggles a focused chip (keyboard parity with a click)', async () => {
    const user = await createTaskOn('2026-06-16');
    await chooseSomeDays(user);
    chip('Thursday').focus();
    await user.keyboard(' ');
    expect(chip('Thursday')).toHaveAttribute('aria-checked', 'true');
  });

  describe('editing a series that has STARTED', () => {
    it('hydrates the stored days and locks the anchor weekday on with the note', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeSeries({ scheduled_date: '2026-06-01', recurrence_days: [5, 1, 3] })}
          onClose={vi.fn()}
        />
      );

      expect(screen.getByRole('radio', { name: 'Some days' })).toBeChecked();
      expect(chip('Monday')).toHaveAttribute('aria-checked', 'true');
      expect(chip('Wednesday')).toHaveAttribute('aria-checked', 'true');
      expect(chip('Friday')).toHaveAttribute('aria-checked', 'true');

      const note = screen.getByText(
        'Started on Monday. To remove Monday, end this series and add a new one.'
      );
      expect(chip('Monday')).toHaveAttribute('aria-disabled', 'true');
      expect(chip('Monday')).toHaveAttribute('aria-describedby', note.id);
      // Only the anchor is locked.
      expect(chip('Wednesday')).not.toHaveAttribute('aria-disabled');

      // Neither a click nor Space removes it.
      await user.click(chip('Monday'));
      chip('Monday').focus();
      await user.keyboard(' ');
      expect(chip('Monday')).toHaveAttribute('aria-checked', 'true');

      await user.click(chip('Wednesday')); // off
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { eventId, data } = mutateUpdate.mock.calls[0][0];
      expect(eventId).toBe('root-1');
      expect(data.recurrence_rule).toBe('weekly');
      expect(data.recurrence_days).toEqual([1, 5]);
      // The anchor never moves on a started series.
      expect(data.scheduled_date).toBe('2026-06-01');
    });

    it('locks the ROOT anchor weekday, not the weekday of the occurrence that was opened', async () => {
      // The Calendar opens the form with a VIRTUAL occurrence (Wed 06-17): it
      // carries the rule but neither the root's date nor its days.
      seriesRootOverride = {
        root: {
          id: 'root-1',
          scheduled_date: '2026-06-01', // Monday
          scheduled_time: null,
          recurrence_rule: 'weekly',
          recurrence_days: [1, 3],
          recurrence_end_date: null,
        },
      };
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeSeries({
            id: 'root-1_2026-06-17',
            parent_event_id: 'root-1',
            is_virtual: true,
            scheduled_date: '2026-06-17',
          })}
          onClose={vi.fn()}
        />
      );

      expect(screen.getByRole('radio', { name: 'Some days' })).toBeChecked();
      expect(chip('Monday')).toHaveAttribute('aria-disabled', 'true');
      expect(chip('Wednesday')).not.toHaveAttribute('aria-disabled');
      // The form edits the SERIES, so it shows the series' start date.
      expect(startsInput()).toHaveValue('2026-06-01');

      await user.click(chip('Wednesday')); // off — allowed, it is not the anchor
      await user.click(chip('Thursday'));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { eventId, data } = mutateUpdate.mock.calls[0][0];
      expect(eventId).toBe('root-1');
      expect(data.recurrence_days).toEqual([1, 4]);
      // Never the occurrence's date written onto the root.
      expect(data.scheduled_date).toBe('2026-06-01');
    });

    it('refuses to save while the series root is still being resolved', async () => {
      seriesRootOverride = { root: undefined };
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeSeries({
            id: 'root-1_2026-06-17',
            parent_event_id: 'root-1',
            is_virtual: true,
            scheduled_date: '2026-06-17',
          })}
          onClose={vi.fn()}
        />
      );

      // HYDRATION GATE: no form at all while the root resolves — so neither
      // the occurrence's date nor its (possibly stale) title can be shown,
      // typed over, or saved onto the series.
      expect(screen.getByTestId('series-root-loading')).toBeInTheDocument();
      expect(screen.queryByLabelText(/^Starts/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
      await user.keyboard('{Enter}');
      expect(mutateUpdate).not.toHaveBeenCalled();
    });
  });

  describe('leaving a days series', () => {
    it('switching back to plain Weekly sends recurrence_days: null (clears the set)', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeSeries({ scheduled_date: '2026-06-01', recurrence_days: [1, 3, 5] })}
          onClose={vi.fn()}
        />
      );
      await user.click(screen.getByRole('radio', { name: 'Every week' }));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { data } = mutateUpdate.mock.calls[0][0];
      expect(data.recurrence_rule).toBe('weekly');
      expect(data).toHaveProperty('recurrence_days', null);
    });

    it('switching to Daily also clears the set explicitly', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeSeries({ scheduled_date: '2026-06-01', recurrence_days: [1, 3, 5] })}
          onClose={vi.fn()}
        />
      );
      await user.click(screen.getByRole('radio', { name: 'Every day' }));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { data } = mutateUpdate.mock.calls[0][0];
      expect(data.recurrence_rule).toBe('daily');
      expect(data).toHaveProperty('recurrence_days', null);
    });

    it('an untouched plain Weekly series never writes a day list, null or otherwise', async () => {
      const user = userEvent.setup();
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
         
          event={makeSeries({ scheduled_date: '2026-06-01', recurrence_days: null })}
          onClose={vi.fn()}
        />
      );
      expect(screen.getByRole('radio', { name: 'Every week' })).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(mutateUpdate.mock.calls[0][0].data).not.toHaveProperty('recurrence_days');
    });
  });

  it('a series that has NOT started moves its start to the first selected day, unlocked', async () => {
    const user = userEvent.setup();
    render(
      <AddEventModal
        circleId={CIRCLE_ID}
       
        event={makeSeries({ scheduled_date: '2026-06-23', recurrence_days: null })} // Tue, future
        onClose={vi.fn()}
      />
    );
    await chooseSomeDays(user);
    expect(chip('Tuesday')).toHaveAttribute('aria-checked', 'true');
    expect(chip('Tuesday')).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(/^Started on/)).not.toBeInTheDocument();

    await user.click(chip('Tuesday')); // off — allowed before the series starts
    await user.click(chip('Thursday'));
    expect(screen.getByText('First time: Thu, Jun 25')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    const { data } = mutateUpdate.mock.calls[0][0];
    expect(data.recurrence_days).toEqual([4]);
    expect(data.scheduled_date).toBe('2026-06-25');
  });
});

// ── B9b: PK21 start/end + PK23 zone note ─────────────────────────────────────
describe('PK21: moving the start moves the end', () => {
  // The full layout's "Time" / "End time"; the simple appointment's "From" / "To" (build 11, the circle's clock).
  const timeInput = () =>
    screen.getByLabelText(/^(Time|From)(\s|$)/, { selector: 'input' }) as HTMLInputElement;
  const endInput = () =>
    screen.getByLabelText(/^(End time|To)(\s|$)/, { selector: 'input' }) as HTMLInputElement;

  it('keeps the duration when the start changes (edit: 14:00 NY = 12:00 MT, 60 min)', async () => {
    const user = userEvent.setup();
    const stored = makeEvent({ scheduled_time: '14:00:00', duration_minutes: 60 });
    render(<AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />);
    unfoldApptTimes();
    // From | To name the CIRCLE's clock (New York), 14:00 – 15:00.
    expect(timeInput().value).toBe('14:00');
    expect(endInput().value).toBe('15:00');

    fireEvent.change(timeInput(), { target: { value: '15:30' } });
    expect(endInput().value).toBe('16:30');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(mutateUpdate.mock.calls[0][0].data.duration_minutes).toBe(60);
  });

  it('wraps past midnight instead of clamping at 23:59 (22:00-23:00 moved to 23:30 ends 00:30)', async () => {
    const user = userEvent.setup();
    renderNew('appointment');
    await user.type(titleField(), 'Late visit');
    await pickTime(user);
    fireEvent.change(timeInput(), { target: { value: '22:00' } });
    fireEvent.change(endInput(), { target: { value: '23:00' } });
    fireEvent.change(timeInput(), { target: { value: '23:30' } });
    expect(endInput().value).toBe('00:30');

    await user.click(createBtn());
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0].duration_minutes).toBe(60);
  });

  it('a hand-typed midnight-crossing end saves as the next-day span (23:45 -> 00:15 = 30)', async () => {
    const user = userEvent.setup();
    renderNew('appointment');
    await user.type(titleField(), 'Night call');
    await pickTime(user);
    fireEvent.change(timeInput(), { target: { value: '23:45' } });
    fireEvent.change(endInput(), { target: { value: '00:15' } });
    await user.click(createBtn());
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0].duration_minutes).toBe(30);
  });

  it('a NEW entry still gets the 30-minute default end', async () => {
    const user = userEvent.setup();
    renderNew('appointment');
    await pickTime(user);
    fireEvent.change(timeInput(), { target: { value: '09:00' } });
    expect(endInput().value).toBe('09:30');
  });
});

describe('PK21: editing a row stored without a duration', () => {
  it('opens with no end, does not require one, and saves without duration_minutes', async () => {
    const user = userEvent.setup();
    const stored = makeEvent({ scheduled_time: '14:00:00' }); // no duration_minutes
    render(<AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />);
    unfoldApptTimes();
    const end = screen.getByLabelText('To', { selector: 'input' }) as HTMLInputElement;
    expect(end.value).toBe('');
    expect(end).not.toBeRequired();
    expect(screen.getByTestId('appt-to-tile')).toHaveTextContent('Choose a time');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(mutateUpdate.mock.calls[0][0].data.duration_minutes).toBeUndefined();
    expect(screen.getByTestId('appt-to-tile')).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('endTime-error')).toBeNull();
  });

  it('moving its start does not invent an end', async () => {
    const stored = makeEvent({ scheduled_time: '14:00:00' });
    render(<AddEventModal circleId={CIRCLE_ID} event={stored} onClose={vi.fn()} />);
    unfoldApptTimes();
    fireEvent.change(screen.getByLabelText('From', { selector: 'input' }), { target: { value: '16:00' } });
    expect((screen.getByLabelText('From', { selector: 'input' }) as HTMLInputElement).value).toBe('16:00');
    expect((screen.getByLabelText('To', { selector: 'input' }) as HTMLInputElement).value).toBe('');
  });
});

describe('PK23: the weekday chips name the recipient zone only when it differs', () => {
  afterEach(() => {
    useCircleResult.timezone = RECIPIENT_TZ;
  });

  async function openDays() {
    const user = userEvent.setup();
    renderNew('task');
    await user.click(screen.getByTestId('task-repeat-custom'));
    await user.click(
      within(screen.getByTestId('task-repeat-custom-panel')).getByRole('radio', { name: 'Some days' })
    );
    return screen.getByRole('group', { name: 'Repeat on' });
  }

  it('viewer (Denver) vs recipient (New York): the note shows and describes the group', async () => {
    useCircleResult.circle = { recipient_name: 'Rosa' };
    const group = await openDays();
    const note = screen.getByText(/^Days are in Rosa's time zone/);
    expect(note).toBeInTheDocument();
    expect(group.getAttribute('aria-describedby')).toContain(note.id);
  });

  it('no recipient name: the generic note', async () => {
    await openDays();
    expect(screen.getByText(/^Days are in their time zone/)).toBeInTheDocument();
  });

  it('same zone: no note at all', async () => {
    useCircleResult.timezone = 'America/Denver';
    useCircleResult.circle = { recipient_name: 'Rosa' };
    const group = await openDays();
    expect(screen.queryByText(/^Days are in /)).not.toBeInTheDocument();
    expect(group.getAttribute('aria-describedby')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// OWNER DECISION 2026-10-10 — a recurring task is editable from EVERY
// occurrence, completed and past ones included, and the edit is always to the
// SERIES. The backend freezes a completed/past occurrence into its own row that
// KEEPS that day's title/time, so the form must hydrate from the ROOT: an
// occurrence snapshot saved back would push the day's stale values onto the
// whole series. What the client controls is asserted here: the PATCH targets
// the root id (never the occurrence), carries the root's values, and never
// carries completion state.
// ─────────────────────────────────────────────────────────────────────────────
describe('AddEventModal — editing a recurring TASK series from any occurrence', () => {
  // The series as it stands NOW (renamed and re-timed after day one).
  const ROOT = {
    id: 'root-1',
    circle_id: CIRCLE_ID,
    event_type: 'task' as const,
    title: 'Water the plants',
    description: 'Both balconies',
    location: 'Home',
    assigned_to: null,
    notifications_enabled: true,
    reminder_at_due: true,
    reminder_24h: false,
    reminder_1h: true,
    reminder_30m: false,
    reminder_15m: false,
    scheduled_date: '2026-06-15',
    scheduled_time: '09:00:00',
    duration_minutes: null,
    recurrence_rule: 'daily',
    recurrence_days: null,
    recurrence_end_date: null,
  };

  // Day one, COMPLETED, frozen with the values it had then.
  const completedOccurrence = makeEvent({
    id: 'child-0615',
    parent_event_id: 'root-1',
    event_type: 'task',
    title: 'Old title',
    description: 'Old notes',
    location: 'Old place',
    scheduled_date: '2026-06-15',
    scheduled_time: '07:00:00',
    recurrence_rule: null,
    reminder_1h: false,
    completed_at: '2026-06-15T12:00:00Z',
    completed_by: 'u-1',
  });

  // Tomorrow, NOT completed — a virtual occurrence of the current series.
  const upcomingOccurrence = makeEvent({
    id: 'root-1_2026-06-16',
    parent_event_id: 'root-1',
    is_virtual: true,
    event_type: 'task',
    title: 'Water the plants',
    description: 'Both balconies',
    location: 'Home',
    scheduled_date: '2026-06-16',
    scheduled_time: '09:00:00',
    recurrence_rule: 'daily',
    completed_at: null,
  });

  const titleInput = (): HTMLInputElement =>
    titleField() as HTMLInputElement;

  describe.each([
    ['A — from an UPCOMING (not completed) occurrence', upcomingOccurrence],
    ['B — from a COMPLETED occurrence', completedOccurrence],
  ] as const)('Scenario %s', (_label, occurrence) => {
    it('hydrates from the ROOT, shows the series note, and saves the edit to the ROOT', async () => {
      seriesRootOverride = { root: ROOT };
      const user = userEvent.setup();
      render(<AddEventModal circleId={CIRCLE_ID} event={occurrence} onClose={vi.fn()} />);

      // The SERIES' values, never the occurrence's snapshot.
      expect(titleInput()).toHaveValue('Water the plants');
      // The simple task form's "Starts" tile (build 11), the series' start.
      expect(screen.getByLabelText(/^Starts/, { selector: 'input' })).toHaveValue('2026-06-15');
      const note = screen.getByTestId('series-edit-note');
      expect(note).toHaveTextContent('Applies to upcoming tasks only.');
      // The simple task form carries it in the footer, beside Save (no notice card on top).
      expect(note.closest('[data-modal-footer]')).not.toBeNull();
      expect(document.getElementById('add-event-form')).toHaveAttribute(
        'aria-describedby',
        note.id
      );

      await user.clear(titleInput());
      await user.type(titleInput(), 'Water the garden');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { eventId, data } = mutateUpdate.mock.calls[0][0];
      expect(eventId).toBe('root-1');
      expect(eventId).not.toBe(occurrence.id);
      expect(data.title).toBe('Water the garden');
      // Untouched TEXT is left out (utils/editPatch, sweep 2026-11-08), so the ROOT keeps its own
      // 'Both balconies' / 'Home' — and the occurrence's snapshot is never sent. The schedule
      // fields are the ROOT's, round-tripped unchanged.
      // (The key may be present as `undefined` on the object; JSON drops it, so nothing is sent.)
      expect(data.description).toBeUndefined();
      expect(data.location).toBeUndefined();
      expect(data.scheduled_date).toBe('2026-06-15');
      expect(data.scheduled_time).toBe('09:00');
      expect(data.recurrence_rule).toBe('daily');
      expect(data.reminder_1h).toBe(true);
      // An edit never writes completion state.
      expect(data).not.toHaveProperty('completed_at');
      expect(data).not.toHaveProperty('completed_by');
      expect(showToast).toHaveBeenCalledWith('Series updated', 'success');
    });

    it('an UNTOUCHED save writes the root back as it is — never the occurrence values', async () => {
      seriesRootOverride = { root: ROOT };
      const user = userEvent.setup();
      render(<AddEventModal circleId={CIRCLE_ID} event={occurrence} onClose={vi.fn()} />);

      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      const { eventId, data } = mutateUpdate.mock.calls[0][0];
      expect(eventId).toBe('root-1');
      expect(data.title).toBe('Water the plants');
      expect(data.title).not.toBe('Old title');
      // Untouched text is left out, so the root keeps 'Both balconies' (never the occurrence's).
      // (The key may be present as `undefined` on the object; JSON drops it, so nothing is sent.)
      expect(data.description).toBeUndefined();
      expect(data.location).toBeUndefined();
      expect(data.scheduled_time).toBe('09:00');
    });
  });

  it('a completed ROOT (day one IS the root) is edited as the series itself', async () => {
    const completedRoot = makeEvent({ ...ROOT, completed_at: '2026-06-15T12:00:00Z' });
    const user = userEvent.setup();
    render(<AddEventModal circleId={CIRCLE_ID} event={completedRoot} onClose={vi.fn()} />);

    expect(screen.getByTestId('series-edit-note')).toBeInTheDocument();
    await user.clear(titleInput());
    await user.type(titleInput(), 'Water the garden');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    const { eventId, data } = mutateUpdate.mock.calls[0][0];
    expect(eventId).toBe('root-1');
    expect(data.title).toBe('Water the garden');
    expect(data).not.toHaveProperty('completed_at');
  });

  it('a failed root fetch falls back to the occurrence (never locks the user out)', () => {
    // The real hook resolves a failed fetch to the occurrence itself.
    seriesRootOverride = { root: upcomingOccurrence };
    render(<AddEventModal circleId={CIRCLE_ID} event={upcomingOccurrence} onClose={vi.fn()} />);
    expect(titleInput()).toHaveValue('Water the plants');
  });

  describe('the series note: one line above Save on every recurring edit, in that type\'s words', () => {
    it('absent on a one-off task edit', () => {
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeEvent({ event_type: 'task', title: 'Call pharmacy' })}
          onClose={vi.fn()}
        />
      );
      expect(titleInput()).toHaveValue('Call pharmacy');
      expect(screen.queryByTestId('series-edit-note')).toBeNull();
      expect(document.getElementById('add-event-form')).not.toHaveAttribute('aria-describedby');
    });

    it('a recurring APPOINTMENT edit: "Applies to upcoming appointments only.", no notice card', () => {
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeEvent({ event_type: 'appointment', recurrence_rule: 'weekly' })}
          onClose={vi.fn()}
        />
      );
      expect(screen.getByLabelText(/^Starts/, { selector: 'input' })).toBeInTheDocument();
      expect(screen.getByTestId('series-edit-note')).toHaveTextContent('Applies to upcoming appointments only.');
      expect(screen.getAllByTestId('series-edit-note')).toHaveLength(1);
      expect(screen.queryByRole('note')).toBeNull();
      expect(screen.queryByText(/This event repeats/)).toBeNull();
      expect(document.getElementById('add-event-form')).toHaveAttribute('aria-describedby', 'series-edit-note');
    });

    it('a one-off APPOINTMENT edit has no note', () => {
      render(<AddEventModal circleId={CIRCLE_ID} event={makeEvent({ event_type: 'appointment' })} onClose={vi.fn()} />);
      expect(screen.queryByTestId('series-edit-note')).toBeNull();
    });

    it('a recurring MEDICATION edit: "Applies to upcoming doses only."', () => {
      render(
        <AddEventModal
          circleId={CIRCLE_ID}
          event={makeEvent({
            event_type: 'medication',
            title: 'Metformin',
            medication_name: 'Metformin',
            recurrence_rule: 'daily',
          })}
          onClose={vi.fn()}
        />
      );
      expect(screen.getByTestId('simple-medication-form')).toBeInTheDocument();
      expect(screen.getByTestId('series-edit-note')).toHaveTextContent('Applies to upcoming doses only.');
      expect(screen.queryByRole('note')).toBeNull();
    });

    it('absent when creating a task', () => {
      renderNew('task');
      expect(titleInput()).toBeInTheDocument();
      expect(screen.queryByTestId('series-edit-note')).toBeNull();
    });
  });
});
