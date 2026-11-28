import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { markFirstRunRequired, readFirstRunRequired } from '@/lib/firstRunRequired';
import { useAuthStore } from '@/store/authStore';
import type { FirstRunSavedItem } from '@/components/calendar/AddEventModal';
import { FirstRunWizardModal } from '../FirstRunWizardModal';

// REQUIRED first run (owner 2026-11-28, "force first item"). P = positive, N = negative.
// The non-required wizard keeps FirstRunWizardModal.test.tsx, unchanged.

const CIRCLE_ID = 'circle-1';
const useCircleResult: { circle: Record<string, unknown> | undefined; canEdit: boolean } = {
  circle: { id: CIRCLE_ID, name: 'Rosa', recipient_name: 'Rosa', is_self_care: false },
  canEdit: true,
};
vi.mock('@/hooks/useCircle', () => ({
  useCircle: () => ({ circle: useCircleResult.circle, canEdit: useCircleResult.canEdit, isOwner: true }),
}));
vi.mock('@/hooks/useSubscriptionStatus', () => ({ useSubscriptionStatus: () => ({ data: { tier: 'free' } }) }));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
vi.mock('@/hooks/useInvites', () => ({ useCreateInvite: () => ({ mutateAsync: vi.fn() }) }));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => toast };
});
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

const ITEM = vi.hoisted(() => ({ value: null as unknown }));
const mounts = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/components/calendar/AddEventModal', async () => {
  const React = await import('react');
  return {
    AddEventModal: (props: {
      initialType?: string;
      firstRunRequired?: boolean;
      firstRunHeaderAction?: React.ReactNode;
      onFirstRunRequiredReset?: () => void;
      onFirstRunItemSaved?: (item: unknown) => void;
      onClose: () => void;
    }) => {
      React.useEffect(() => {
        mounts.count += 1;
      }, []);
      return (
        <div data-testid="add-event-modal" data-type={props.initialType} data-required={String(!!props.firstRunRequired)}>
          {props.firstRunHeaderAction}
          <button type="button" onClick={props.onClose}>
            stub-close
          </button>
          <button type="button" onClick={() => props.onFirstRunRequiredReset?.()}>
            stub-reset
          </button>
          <button
            type="button"
            onClick={() => {
              props.onFirstRunItemSaved?.(ITEM.value);
              props.onClose();
            }}
          >
            stub-save
          </button>
        </div>
      );
    },
  };
});

const item = (type: 'medication' | 'appointment' | 'task'): FirstRunSavedItem =>
  type === 'medication'
    ? {
        type,
        title: 'Metformin',
        recipientTime: '08:00',
        scheduledDate: '2099-09-02',
        timezone: 'UTC',
        medication: {
          eventId: 'ev-1',
          name: 'Metformin',
          dosage: '',
          doses: [{ scheduledDate: '2099-09-02', scheduledTime: '08:00' }],
          timezone: 'UTC',
          recurrenceRule: 'daily',
          recurrenceDays: null,
          startsNextDose: false,
          startDate: '2099-09-02',
          today: '2099-09-02',
        },
      }
    : { type, title: 'Visit', recipientTime: '09:00', scheduledDate: '2099-09-02', timezone: 'UTC' };

let skipped: ReturnType<typeof vi.spyOn>;
let stepSkipped: ReturnType<typeof vi.spyOn>;
let signOutTapped: ReturnType<typeof vi.spyOn>;
const signOut = vi.fn(async () => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetFirstRunFunnelForTests();
  useAuthStore.setState({ user: { id: 'u1' } as never, signOut } as never);
  markFirstRunRequired(CIRCLE_ID);
  skipped = vi.spyOn(Analytics, 'firstRunSkipped').mockImplementation(() => {});
  stepSkipped = vi.spyOn(Analytics, 'firstRunStepSkipped').mockImplementation(() => {});
  signOutTapped = vi.spyOn(Analytics, 'firstRunSignOutTapped').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunActionSelected').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunAllSetViewed').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function renderWizard(over: Record<string, unknown> = {}) {
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <FirstRunWizardModal circleId={CIRCLE_ID} circleName="Rosa" onClose={onClose} required {...over} />
    </MemoryRouter>
  );
  return { onClose };
}

describe('required first run (web): the form IS the choice', () => {
  it('P: opens on the real form in required mode, on Medication, with the type switch as the choice', () => {
    renderWizard();
    const form = screen.getByTestId('add-event-modal');
    expect(form).toHaveAttribute('data-required', 'true');
    expect(form).toHaveAttribute('data-type', 'medication');
  });

  it('N: a close from the unsaved form does NOT end the run (no Today, no skip events, still owed, no All set)', () => {
    const { onClose } = renderWizard();
    fireEvent.click(screen.getByRole('button', { name: 'stub-close' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(skipped).not.toHaveBeenCalled();
    expect(stepSkipped).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-event-modal')).toBeInTheDocument();
    expect(screen.queryByTestId('first-run-all-set')).not.toBeInTheDocument();
    expect(readFirstRunRequired()).toBe(CIRCLE_ID);
  });

  it('P: a confirmed "Discard changes?" starts the form over (remounts it) and stays on the run', () => {
    const before = mounts.count;
    const { onClose } = renderWizard();
    expect(mounts.count).toBe(before + 1);
    fireEvent.click(screen.getByRole('button', { name: 'stub-reset' }));
    expect(mounts.count).toBe(before + 2);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-event-modal')).toBeInTheDocument();
  });

  it.each(['medication', 'appointment', 'task'] as const)(
    'P: saving a first %s completes the run (All set) and clears the marker',
    async (kind) => {
      ITEM.value = item(kind);
      renderWizard();
      fireEvent.click(screen.getByRole('button', { name: 'stub-save' }));
      expect(await screen.findByTestId('first-run-all-set')).toBeInTheDocument();
      expect(readFirstRunRequired()).toBeNull();
    }
  );

  it('P: Sign out is the quiet link in the header action: asks, fires first_run_sign_out_tapped, signs out, keeps the marker', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('first-run-sign-out'));
    expect(signOutTapped).toHaveBeenCalledWith(CIRCLE_ID);
    expect(signOut).not.toHaveBeenCalled();
    const confirm = await screen.findAllByRole('button', { name: 'Sign out' });
    fireEvent.click(confirm[confirm.length - 1]);
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenCalledWith('/login');
    expect(readFirstRunRequired()).toBe(CIRCLE_ID);
  });

  it('N: cancelling the sign-out confirm keeps the person on the form', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('first-run-sign-out'));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(signOut).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-event-modal')).toBeInTheDocument();
  });

  it('N: not required (a second circle) - the form has no sign-out link and a close still ends the run as a skip', () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <FirstRunWizardModal circleId={CIRCLE_ID} circleName="Rosa" onClose={onClose} />
      </MemoryRouter>
    );
    expect(screen.queryByTestId('first-run-sign-out')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'stub-close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(skipped).toHaveBeenCalledWith(CIRCLE_ID, 'close');
  });
});
