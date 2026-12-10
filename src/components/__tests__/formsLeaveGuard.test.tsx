import { useState, type ReactElement } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import '@/i18n';
import { AddEventModal } from '@/components/calendar/AddEventModal';
import { NoteFormModal } from '@/components/notes/NoteFormModal';
import { EMPTY_NOTE_DRAFT, type NoteDraft } from '@/components/notes/noteDraft';
import { ShiftFormModal } from '@/components/shifts/ShiftFormModal';
import { ToastProvider } from '@/components/ui';

// Browser Back / a route change over the Add event, Add note and Add shift forms (1.4.6 build 6): typed input
// asks "Discard changes?" first; an untouched form never does.

vi.mock('@/components/calendar/DoseQuietHoursNote', () => ({ DoseQuietHoursNote: () => null }));
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [], isSuccess: true }) }));
vi.mock('@/hooks/useCalendarEvents', () => ({
  useCreateEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCachedCircleEvents: () => [],
  useMedicationRoster: () => ({ data: [], events: [], fetchStatus: 'idle' }),
}));
vi.mock('@/hooks/useSeriesRoot', () => ({
  useSeriesRoot: (_c: string, event: unknown) => ({ root: event ?? null }),
}));
const circle = {
  circle: { id: 'c', recipient_name: 'Rosa', owner_id: 'u-me' },
  timezone: 'America/New_York',
  members: [],
  canEdit: true,
  canManageMembers: true,
  viewerRole: 'owner',
  isPremiumCircle: true,
  isOwner: true,
  hasShifts: true,
  viewOnly: false,
  readOnly: false,
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
};
vi.mock('@/hooks/useCircle', () => ({ useCircle: () => circle }));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));

const onClose = vi.fn();

function Note(): ReactElement {
  const [draft, setDraft] = useState<NoteDraft>(EMPTY_NOTE_DRAFT);
  return (
    <NoteFormModal
      mode="new"
      draft={draft}
      onChange={setDraft}
      onSubmit={() => {}}
      onClose={onClose}
      today="2026-03-15"
      formatDay={(d) => d}
    />
  );
}

const forms: Array<[string, () => ReactElement, () => HTMLElement]> = [
  [
    'Add event',
    () => <AddEventModal circleId="c" initialType="appointment" onClose={onClose} />,
    () => document.getElementById('title')!,
  ],
  ['Add note', () => <Note />, () => document.querySelector('textarea')!],
  [
    'Add shift',
    () => <ShiftFormModal circleId="c" onClose={onClose} />,
    () => document.getElementById('shift_name')!,
  ],
];

function open(form: () => ReactElement) {
  const router = createMemoryRouter(
    [
      { path: '/today', element: <p>Today page</p> },
      { path: '/form', element: form() },
    ],
    { initialEntries: ['/today', '/form'], initialIndex: 1 }
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  );
  return router;
}

const back = async (router: ReturnType<typeof open>) => {
  await act(async () => {
    await router.navigate(-1);
  });
};
const question = () => screen.queryByText('Discard changes?');

describe.each(forms)('%s: leaving the page', (_name, form, field) => {
  it('POSITIVE: typed input asks; Keep editing stays with the text', async () => {
    const router = open(form);
    fireEvent.change(field(), { target: { value: 'Half typed' } });
    await back(router);
    expect(question()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toBe('/form');
    expect((field() as HTMLInputElement).value).toBe('Half typed');
  });

  it('POSITIVE: Discard completes the Back', async () => {
    const router = open(form);
    fireEvent.change(field(), { target: { value: 'Half typed' } });
    await back(router);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/today'));
  });

  it('NEGATIVE: an untouched form leaves at once', async () => {
    const router = open(form);
    await back(router);
    expect(question()).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/today');
  });

  it('NEGATIVE: typed then emptied again does not ask', async () => {
    const router = open(form);
    const empty = (field() as HTMLInputElement).value;
    fireEvent.change(field(), { target: { value: 'x' } });
    fireEvent.change(field(), { target: { value: empty } });
    await back(router);
    expect(question()).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/today');
  });
});

describe('Add shift: Cancel', () => {
  beforeEach(() => onClose.mockClear());

  it('POSITIVE: typed input asks before closing', () => {
    open(forms[2][1]);
    fireEvent.change(forms[2][2](), { target: { value: 'Morning' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(question()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('NEGATIVE: untouched closes at once', () => {
    open(forms[2][1]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Add event: the x', () => {
  beforeEach(() => onClose.mockClear());
  const x = () => fireEvent.click(screen.getAllByRole('button', { name: /^(Close|Cancel)$/ })[0]);

  it('POSITIVE: typed input asks before closing', () => {
    open(forms[0][1]);
    fireEvent.change(forms[0][2](), { target: { value: 'Dentist' } });
    x();
    expect(question()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('NEGATIVE: untouched closes at once', () => {
    open(forms[0][1]);
    x();
    expect(question()).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
