import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { resetLargeTextReports } from '@/lib/largeText';
import { findTipTarget, measureElement } from '@/tips/targets';
import { AddEventModal } from '../AddEventModal';

// Tip highlights must HUG the control (owner rule, 1.4.4; mobile AddEventTipTargetsHug): appt_when / task_when
// point at the date tiles only, never at the tiles plus the error text under them.

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/Denver';
});
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const CIRCLE_ID = 'circle-1';
vi.mock('../DoseQuietHoursNote', () => ({ DoseQuietHoursNote: () => null }));
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [], isSuccess: true }) }));
vi.mock('@/hooks/useCalendarEvents', () => ({
  useCreateEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCachedCircleEvents: () => [],
  // The complete roster the edit form's linked note reads (same rows as the cache here).
  useMedicationRoster: () => ({ data: [], events: [], fetchStatus: 'idle' }),
}));
vi.mock('@/hooks/useSeriesRoot', () => ({
  useSeriesRoot: (_c: string, event: unknown) => ({ root: event ?? null }),
}));
const useCircleResult = {
  circle: undefined,
  circleSummary: undefined,
  timezone: 'America/New_York',
  members: [] as never[],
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
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast: vi.fn() }) };
});

beforeEach(() => {
  vi.clearAllMocks();
  resetLargeTextReports();
  for (const m of ['entryFormOpened', 'entryFormStepCompleted', 'entrySaveTapped', 'largeTextLayout', 'timeChipSelected'] as const) {
    vi.spyOn(Analytics, m).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** jsdom has no layout: give the tiles grid its own box and every other element a bigger one, so an overshoot shows. */
function layout(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const grid = this.getAttribute('data-testid') === 'when-date-tiles';
    const r = grid ? { x: 10, y: 100, width: 300, height: 56 } : { x: 0, y: 0, width: 400, height: 900 };
    return { ...r, top: r.y, left: r.x, right: r.x + r.width, bottom: r.y + r.height, toJSON: () => ({}) } as DOMRect;
  });
}

const cases = [
  ['appt_when', 'appointment', /^Title/],
  ['task_when', 'task', /^Title/],
] as const;

describe.each(cases)('%s is the date tiles, not the error text', (id, type, titleName) => {
  it(`POSITIVE: ${id} resolves to the tiles grid and its measured box is the grid's box`, () => {
    render(<AddEventModal circleId={CIRCLE_ID} initialType={type} onClose={vi.fn()} />);
    layout();
    const grid = screen.getByTestId('when-date-tiles');
    expect(findTipTarget(id)).toBe(grid);
    expect(measureElement(findTipTarget(id))).toEqual({ x: 10, y: 100, width: 300, height: 56 });
  });

  it(`NEGATIVE: with the "Please choose a date." error showing, ${id} still excludes the error, which stays in the DOM and readable`, async () => {
    const user = userEvent.setup();
    render(<AddEventModal circleId={CIRCLE_ID} initialType={type} onClose={vi.fn()} />);
    await user.type(screen.getByRole('textbox', { name: titleName }), 'Checkup');
    fireEvent.change(screen.getByLabelText(/^Starts/, { selector: 'input' }), { target: { value: '' } });
    await user.click(screen.getByTestId('add-event-save'));
    const error = await screen.findByText('Please choose a date.');
    await waitFor(() => expect(screen.getByTestId('starts-tile')).toHaveAttribute('aria-invalid', 'true'));
    layout();
    const target = findTipTarget(id)!;
    expect(target).toBe(screen.getByTestId('when-date-tiles'));
    expect(target.contains(error)).toBe(false);
    expect(target.contains(screen.getByTestId('starts-tile'))).toBe(true);
    expect(error).toBeVisible();
    expect(error).toHaveAttribute('role', 'alert');
    // Only one element carries the id: the wrapper around tiles + error is not a second target.
    expect(document.querySelectorAll(`[data-tip-target="${id}"]`)).toHaveLength(1);
  });
});
