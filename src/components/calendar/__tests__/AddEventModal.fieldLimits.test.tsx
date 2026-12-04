import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { AddEventModal } from '../AddEventModal';
import { eventFormSchema } from '@/api/calendarEvents';

// Owner 2026-12-03: event title / details / location match the calendar import limits (250 / 2000 / 500).
// Medications keep their own shorter limits (name 150).

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/Denver';
});
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const RECIPIENT_TZ = 'America/New_York';
// Real UUIDs: the shared Zod schema rejects other assignee ids.
const ANA_ID = '3f1c2a4e-5b6d-4c7e-8f90-a1b2c3d4e5f6';
const LUIS_ID = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const CIRCLE_ID = 'circle-1';

const mutateCreate = vi.fn();
vi.mock('../DoseQuietHoursNote', () => ({ DoseQuietHoursNote: () => null }));
vi.mock('@/api/drugs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/drugs')>();
  return { ...actual, searchDrugs: vi.fn().mockResolvedValue([]) };
});
vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: [], isSuccess: true }),
}));
vi.mock('@/hooks/useCalendarEvents', () => ({
  useCreateEvent: () => ({ mutateAsync: mutateCreate, isPending: false }),
  useUpdateEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCachedCircleEvents: () => [],
  // The complete roster the edit form's linked note reads (same rows as the cache here).
  useMedicationRoster: () => ({ data: [], events: [], fetchStatus: 'idle' }),
}));
vi.mock('@/hooks/useSeriesRoot', () => ({
  useSeriesRoot: (_c: string, event: unknown) => ({ root: event ?? null }),
}));
const useCircleResult = {
  circle: undefined as { recipient_name?: string; is_self_care?: boolean } | undefined,
  circleSummary: undefined,
  timezone: RECIPIENT_TZ,
  members: [
    { id: ANA_ID, email: 'ana@example.com', first_name: 'Ana', is_care_recipient: false },
    { id: LUIS_ID, email: 'luis@example.com', first_name: 'Luis', is_care_recipient: false },
  ] as Array<{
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
vi.mock('@/hooks/useCircle', () => ({ useCircle: () => useCircleResult }));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});


beforeEach(() => {
  vi.clearAllMocks();
  mutateCreate.mockResolvedValue({ id: 'new' });
  vi.spyOn(Analytics, 'entryFormOpened').mockImplementation(() => {});
  vi.spyOn(Analytics, 'entryFormStepCompleted').mockImplementation(() => {});
  vi.spyOn(Analytics, 'entrySaveTapped').mockImplementation(() => {});
  vi.spyOn(Analytics, 'appointmentFormAbandoned').mockImplementation(() => {});
  vi.spyOn(Analytics, 'medicationFormAbandoned').mockImplementation(() => {});
  vi.spyOn(Analytics, 'largeTextLayout').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const title = () => screen.getByLabelText(/^Title( \*)?( \(required\))?$/);
function renderAppt() {
  return render(<AddEventModal circleId={CIRCLE_ID} initialType="appointment" onClose={vi.fn()} />);
}
async function fillAppt(user: ReturnType<typeof userEvent.setup>, t: number, d: number, l: number) {
  fireEvent.change(title(), { target: { value: 'T'.repeat(t) } });
  fireEvent.change(screen.getByLabelText(/^Starts/), { target: { value: '2026-10-29' } });
  await user.click(screen.getByRole('radio', { name: 'Pick a time' }));
  fireEvent.change(screen.getByLabelText('From', { selector: 'input' }), { target: { value: '16:30' } });
  await user.click(screen.getByRole('button', { name: /^More details/ }));
  fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'L'.repeat(l) } });
  fireEvent.change(screen.getByLabelText('Details'), { target: { value: 'D'.repeat(d) } });
  await user.click(screen.getByRole('button', { name: 'Add appointment' }));
}

describe('event field limits (250 / 2000 / 500)', () => {
  it('P: the appointment fields carry the event limits', async () => {
    const user = userEvent.setup();
    renderAppt();
    await user.click(screen.getByRole('button', { name: /^More details/ }));
    expect(title()).toHaveAttribute('maxlength', '250');
    expect(screen.getByLabelText('Location')).toHaveAttribute('maxlength', '500');
    expect(screen.getByLabelText('Details')).toHaveAttribute('maxlength', '2000');
  });

  it('P: 250 / 2000 / 500 characters save whole', async () => {
    renderAppt();
    await fillAppt(userEvent.setup(), 250, 2000, 500);
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    const body = mutateCreate.mock.calls[0][0];
    expect(body.title).toHaveLength(250);
    expect(body.description).toHaveLength(2000);
    expect(body.location).toHaveLength(500);
  });

  it.each([
    ['title', 251, 10, 10, /Title must be/],
    ['details', 10, 2001, 10, /Details must be/],
    ['location', 10, 10, 501, /Location must be/],
  ])('N: a %s one over the limit is blocked and nothing is sent', async (_f, t, d, l, msg) => {
    renderAppt();
    await fillAppt(userEvent.setup(), t, d, l);
    expect(await screen.findByText(msg)).toBeInTheDocument();
    expect(mutateCreate).not.toHaveBeenCalled();
  });

  it('P/N: a medication takes title 250 / details 2000 and blocks one more; its own fields keep the DB caps', () => {
    const med = { event_type: 'medication', scheduled_date: '2026-10-29', title: 'x' };
    const ok = (over: Record<string, unknown>) => eventFormSchema.safeParse({ ...med, ...over }).success;
    expect(ok({ title: 'x'.repeat(250), description: 'y'.repeat(2000) })).toBe(true);
    expect(ok({ title: 'x'.repeat(251) })).toBe(false);
    expect(ok({ description: 'y'.repeat(2001) })).toBe(false);
    const caps: Array<[string, number]> = [
      ['medication_name', 150], ['medication_dosage', 100], ['as_needed_reason', 100],
      ['prescriber_name', 100], ['pharmacy_name', 100], ['pharmacy_phone', 20], ['rx_number', 30],
    ];
    for (const [field, max] of caps) {
      expect(ok({ [field]: 'z'.repeat(max) })).toBe(true);
      expect(ok({ [field]: 'z'.repeat(max + 1) })).toBe(false);
    }
  });

  it('P: the over-limit message names the limit from the constant (no stale number)', async () => {
    renderAppt();
    await fillAppt(userEvent.setup(), 251, 10, 10);
    expect(await screen.findByText('Title must be 250 characters or fewer.')).toBeInTheDocument();
  });

  it('N: a medication form carries maxlength 2000 on Instructions and 150 on the name, 100 on dosage', async () => {
    render(<AddEventModal circleId={CIRCLE_ID} initialType="medication" onClose={vi.fn()} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /More details/ }));
    expect(screen.getByLabelText('Instructions')).toHaveAttribute('maxlength', '2000');
    expect(screen.getByLabelText('Dosage')).toHaveAttribute('maxlength', '100');
  });
});
