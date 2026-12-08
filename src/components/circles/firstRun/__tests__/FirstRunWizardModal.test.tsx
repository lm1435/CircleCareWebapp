import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import {
  hasSeenOnboardingPaywall,
  markOnboardingPaywallPending,
  peekOnboardingPaywallPending,
} from '@/lib/onboardingPaywall';
import type { FirstRunSavedItem } from '@/components/calendar/AddEventModal';
import { readFirstRunVariant } from '@/lib/firstRunChoice';
import { isNextStepSnoozed } from '@/lib/todayCoaching';
import { FirstRunWizardModal } from '../FirstRunWizardModal';

// First run v2 (1.4.3): the wizard is the first item (the real form with its type switch; stubbed
// here, it has its own suites) and then All set. Positive and negative cases are named.

const CIRCLE_ID = 'circle-1';
// The viewer shares the recipient's zone (UTC), so times show bare (no dual-zone caption).
const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'UTC';
});
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const useCircleResult: { circle: Record<string, unknown> | undefined; canEdit: boolean } = {
  circle: { id: CIRCLE_ID, name: 'Rosa', recipient_name: 'Rosa', is_self_care: false },
  canEdit: true,
};
vi.mock('@/hooks/useCircle', () => ({
  useCircle: () => ({ circle: useCircleResult.circle, canEdit: useCircleResult.canEdit, isOwner: true }),
}));
const subscription = vi.hoisted(() => ({ tier: 'free' as string | undefined }));
vi.mock('@/hooks/useSubscriptionStatus', () => ({
  useSubscriptionStatus: () => ({ data: subscription.tier ? { tier: subscription.tier } : undefined }),
}));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
const invite = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock('@/hooks/useInvites', () => ({ useCreateInvite: () => invite }));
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
vi.mock('@/components/calendar/AddEventModal', () => ({
  AddEventModal: (props: {
    initialType?: string;
    firstRun?: boolean;
    firstRunTypeSwitch?: boolean;
    onFirstRunItemSaved?: (item: unknown) => void;
    onClose: () => void;
  }) => (
    <div
      data-testid="add-event-modal"
      data-type={props.initialType}
      data-first-run={String(!!props.firstRun)}
      data-type-switch={String(!!props.firstRunTypeSwitch)}
    >
      <button type="button" onClick={props.onClose}>
        stub-skip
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
  ),
}));

const MED: FirstRunSavedItem = {
  type: 'medication',
  title: 'Metformin',
  recipientTime: '08:00',
  scheduledDate: '2099-09-02',
  timezone: 'UTC',
  medication: {
    eventId: 'ev-1',
    name: 'Metformin',
    dosage: '500 mg',
    doses: [{ scheduledDate: '2099-09-02', scheduledTime: '08:00' }],
    timezone: 'UTC',
    recurrenceRule: 'daily',
    recurrenceDays: null,
    startsNextDose: false,
    startDate: '2099-09-02',
    today: '2099-09-02',
  },
};
const APPT: FirstRunSavedItem = {
  type: 'appointment',
  title: 'Doctor visit',
  recipientTime: '09:00',
  scheduledDate: '2099-09-02',
  timezone: 'UTC',
};
const TASK: FirstRunSavedItem = { ...APPT, type: 'task', title: 'Call pharmacy' };

let skipped: ReturnType<typeof vi.spyOn>;
let inviteAction: ReturnType<typeof vi.spyOn>;
let allSetViewed: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetFirstRunFunnelForTests();
  subscription.tier = 'free';
  useCircleResult.circle = { id: CIRCLE_ID, name: 'Rosa', recipient_name: 'Rosa', is_self_care: false };
  useCircleResult.canEdit = true;
  ITEM.value = MED;
  invite.mutateAsync.mockResolvedValue({ invite: { invite_code: 'ABCD2345', invite_url: 'https://my.circlecare.app/invite/ABCD2345' } });
  skipped = vi.spyOn(Analytics, 'firstRunSkipped').mockImplementation(() => {});
  inviteAction = vi.spyOn(Analytics, 'firstRunInviteAction').mockImplementation(() => {});
  allSetViewed = vi.spyOn(Analytics, 'firstRunAllSetViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
  vi.spyOn(Analytics, 'inviteLinkCopied').mockImplementation(() => {});
  vi.spyOn(Analytics, 'inviteLinkShared').mockImplementation(() => {});
  // No share sheet by default (desktop): "Copy invite link".
  Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});
afterEach(() => vi.restoreAllMocks());

function renderWizard() {
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <FirstRunWizardModal circleId={CIRCLE_ID} circleName="Rosa" onClose={onClose} />
    </MemoryRouter>
  );
  return { onClose };
}

async function saveFirstItem() {
  // fireEvent, not userEvent: userEvent.setup() installs its own clipboard over navigator.clipboard.
  fireEvent.click(screen.getByRole('button', { name: 'stub-save' }));
  return screen.findByTestId('first-run-all-set');
}

describe('FirstRunWizardModal v2: first item', () => {
  it('POSITIVE: opens straight on the real form in first-run mode with the type switch, on Medication', () => {
    renderWizard();
    const form = screen.getByTestId('add-event-modal');
    expect(form).toHaveAttribute('data-type', 'medication');
    expect(form).toHaveAttribute('data-first-run', 'true');
    expect(form).toHaveAttribute('data-type-switch', 'true');
    // No v1 chooser.
    expect(screen.queryByText(/circle is ready/)).not.toBeInTheDocument();
  });

  it('NEGATIVE: renders nothing while the circle cannot be written yet (no empty form)', () => {
    useCircleResult.canEdit = false;
    renderWizard();
    expect(screen.queryByTestId('add-event-modal')).not.toBeInTheDocument();
  });

  it('NEGATIVE: Skip for now closes to Today, records the skip, never shows All set, leaves the paywall owed', async () => {
    markOnboardingPaywallPending(CIRCLE_ID);
    const { onClose } = renderWizard();
    await userEvent.setup().click(screen.getByRole('button', { name: 'stub-skip' }));
    expect(skipped).toHaveBeenCalledWith(CIRCLE_ID, 'close');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('first-run-all-set')).not.toBeInTheDocument();
    expect(peekOnboardingPaywallPending()).toBe(CIRCLE_ID);
    expect(allSetViewed).not.toHaveBeenCalled();
  });
});

// first_run_step_skipped (owner 2026-11-22, mobile parity): the optional first item left unsaved, once per run.
describe('FirstRunWizardModal: first_run_step_skipped', () => {
  it('POSITIVE: Skip for now / x sends first_run_step_skipped {first_item, path} once, before Today ends the run', async () => {
    const stepSkipped = vi.spyOn(Analytics, 'firstRunStepSkipped').mockImplementation(() => {});
    renderWizard();
    await userEvent.setup().click(screen.getByRole('button', { name: 'stub-skip' }));
    expect(stepSkipped).toHaveBeenCalledTimes(1);
    expect(stepSkipped).toHaveBeenCalledWith('first_item', 'email');
  });

  it('NEGATIVE: a saved first item never reports a skip (and Go to Today afterwards does not either)', async () => {
    const stepSkipped = vi.spyOn(Analytics, 'firstRunStepSkipped').mockImplementation(() => {});
    renderWizard();
    await saveFirstItem();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(stepSkipped).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a second wizard in the same run (reopened) does not send a second skip', async () => {
    const stepSkipped = vi.spyOn(Analytics, 'firstRunStepSkipped').mockImplementation(() => {});
    const { firstRunFunnel } = await import('@/lib/firstRunFunnel');
    firstRunFunnel.viewed('first_item');
    firstRunFunnel.skipped('first_item');
    firstRunFunnel.skipped('first_item');
    expect(stepSkipped).toHaveBeenCalledTimes(1);
  });
});

describe('FirstRunWizardModal v2: All set', () => {
  it('POSITIVE: after a medication: the 8:00 AM title, three rows, the Optional invite block', async () => {
    renderWizard();
    await saveFirstItem();
    expect(screen.getByTestId('first-run-all-set-title')).toHaveTextContent("Rosa's 8:00 AM reminder is set.");
    expect(screen.getByTestId('first-run-all-set-row-circle')).toHaveTextContent("Rosa's circle");
    expect(screen.getByTestId('first-run-all-set-row-circle')).toHaveTextContent('Just you so far');
    expect(screen.getByTestId('first-run-all-set-row-item')).toHaveTextContent('Metformin · 8:00 AM');
    expect(screen.getByTestId('first-run-all-set-row-item')).toHaveTextContent('500 mg · every day');
    expect(screen.getByText('Optional')).toBeInTheDocument();
    expect(screen.getByText("Who's usually there with Rosa?")).toBeInTheDocument();
    expect(allSetViewed).toHaveBeenCalledWith({
      circleId: CIRCLE_ID,
      path: 'owner',
      remindersOn: false,
      firstItemType: 'medication',
    });
  });

  it('NEGATIVE (web): the reminders row never claims reminders are on here; it says they arrive on the phone', async () => {
    renderWizard();
    await saveFirstItem();
    const row = screen.getByTestId('first-run-all-set-row-reminders');
    expect(row).toHaveTextContent('Reminders arrive on your phone');
    expect(row).toHaveTextContent('In the CircleCare app, at 8:00 AM');
    expect(row).not.toHaveTextContent(/On, at/);
  });

  it('POSITIVE: an appointment first has its own title (no reminder time in it)', async () => {
    ITEM.value = APPT;
    renderWizard();
    await saveFirstItem();
    expect(screen.getByTestId('first-run-all-set-title')).toHaveTextContent("Rosa's appointment is saved.");
    expect(screen.getByTestId('first-run-all-set-row-item')).toHaveTextContent('Doctor visit · 9:00 AM');
    expect(screen.getByTestId('first-run-all-set-row-item')).toHaveTextContent('Appointment');
  });

  it('POSITIVE: a task first, self-care wording', async () => {
    ITEM.value = TASK;
    useCircleResult.circle = { id: CIRCLE_ID, name: 'Maria', recipient_name: 'Maria', is_self_care: true };
    renderWizard();
    await saveFirstItem();
    expect(screen.getByTestId('first-run-all-set-title')).toHaveTextContent('Your task is saved.');
    expect(screen.getByTestId('first-run-all-set-row-circle')).toHaveTextContent('Your circle');
    expect(screen.getByText('Who helps you out?')).toBeInTheDocument();
  });

  it('NEGATIVE: an item switched to Any time shows no time anywhere', async () => {
    ITEM.value = { ...APPT, recipientTime: null };
    renderWizard();
    await saveFirstItem();
    expect(screen.getByTestId('first-run-all-set-row-item')).not.toHaveTextContent('AM');
    expect(screen.getByTestId('first-run-all-set-row-reminders')).toHaveTextContent(/^Reminders arrive on your phoneIn the CircleCare app$/);
  });

  it('POSITIVE: Copy invite link (no share sheet) creates ONE link invite, copies it and fills the seat', async () => {
    renderWizard();
    await saveFirstItem();
    const button = screen.getByTestId('first-run-invite-link');
    expect(button).toHaveTextContent('Copy invite link');
    // fireEvent, not userEvent: userEvent installs its own clipboard over navigator.clipboard.
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByTestId('first-run-all-set-row-circle')).toHaveTextContent(
        'Invite link shared. Waiting for them to join.'
      )
    );
    expect(invite.mutateAsync).toHaveBeenCalledWith({ member_type: 'caregiver' });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      expect.stringContaining('/invite/ABCD2345')
    );
    expect(screen.getByTestId('circle-emblem-seat')).toHaveAttribute('data-filled', 'true');
    expect(inviteAction).toHaveBeenCalledWith({ circleId: CIRCLE_ID, method: 'share_link', completed: true });
  });

  it('NEGATIVE: two presses create ONE link invite (one seat held)', async () => {
    let resolve!: (v: unknown) => void;
    invite.mutateAsync.mockReturnValue(new Promise((r) => (resolve = r)));
    renderWizard();
    await saveFirstItem();
    const button = screen.getByTestId('first-run-invite-link');
    act(() => {
      button.click();
      button.click();
    });
    await act(async () => {
      resolve({ invite: { invite_code: 'ABCD2345' } });
    });
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());
    // A third press after it exists reuses it.
    fireEvent.click(button);
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2));
    expect(invite.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: the link is NOT created when All set opens, only on the press', async () => {
    renderWizard();
    await saveFirstItem();
    expect(invite.mutateAsync).not.toHaveBeenCalled();
  });

  it('POSITIVE: Share invite link uses the browser share sheet where there is one', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    renderWizard();
    await saveFirstItem();
    const button = screen.getByTestId('first-run-invite-link');
    expect(button).toHaveTextContent('Share invite link');
    await userEvent.setup().click(button);
    await waitFor(() => expect(share).toHaveBeenCalled());
    // The sentence is the text and the link its own item (Messages' preview card, owner 2026-12-01).
    expect(share.mock.calls[0][0].text).toBe('Join me on CircleCare to help coordinate care for Rosa.');
    expect(share.mock.calls[0][0].url).toEqual(expect.stringContaining('/invite/ABCD2345'));
    expect(share.mock.calls[0][0].text).not.toContain('/invite/');
    await waitFor(() =>
      expect(screen.getByTestId('circle-emblem-seat')).toHaveAttribute('data-filled', 'true')
    );
  });

  it('NEGATIVE: a dismissed share sheet never fills the seat', async () => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new DOMException('cancel', 'AbortError')),
    });
    renderWizard();
    await saveFirstItem();
    await userEvent.setup().click(screen.getByTestId('first-run-invite-link'));
    await waitFor(() =>
      expect(inviteAction).toHaveBeenCalledWith({ circleId: CIRCLE_ID, method: 'share_link', completed: false })
    );
    expect(screen.getByTestId('circle-emblem-seat')).toHaveAttribute('data-filled', 'false');
    expect(screen.getByTestId('first-run-all-set-row-circle')).toHaveTextContent('Just you so far');
  });

  it('POSITIVE: the All set heading reads from the left and Done is a text button; NEGATIVE: not centred or outlined', async () => {
    renderWizard();
    await saveFirstItem();
    const hero = screen.getByTestId('first-run-all-set-title').parentElement!;
    expect(hero).toHaveClass('items-start', 'text-left');
    expect(hero).not.toHaveClass('items-center', 'text-center');
    const done = screen.getByTestId('first-run-go-to-today');
    expect(done).toHaveTextContent('Done');
    expect(done).toHaveClass('bg-transparent');
    expect(done.className).not.toMatch(/(^| )border( |-)/);
  });

  it('POSITIVE: Go to Today with the paywall owed (first circle, free) shows it once, seen flag first', async () => {
    markOnboardingPaywallPending(CIRCLE_ID);
    const { onClose } = renderWizard();
    await saveFirstItem();
    await userEvent.setup().click(screen.getByTestId('first-run-go-to-today'));
    expect(hasSeenOnboardingPaywall()).toBe(true);
    expect(navigate).toHaveBeenCalledWith('/upgrade', expect.anything());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(inviteAction).toHaveBeenCalledWith({ circleId: CIRCLE_ID, method: 'later', completed: false });
  });

  it('NEGATIVE: Go to Today for a premium owner never goes to the paywall', async () => {
    subscription.tier = 'premium';
    markOnboardingPaywallPending(CIRCLE_ID);
    const { onClose } = renderWizard();
    await saveFirstItem();
    await userEvent.setup().click(screen.getByTestId('first-run-go-to-today'));
    expect(navigate).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a11y: the All set heading takes focus', async () => {
    renderWizard();
    await saveFirstItem();
    await waitFor(() => expect(screen.getByTestId('first-run-all-set-title')).toHaveFocus());
  });
});

describe('FirstRunWizardModal: first-run paywall variant choice', () => {
  it('POSITIVE: a saved medication records the medication variant for this circle', async () => {
    ITEM.value = MED;
    renderWizard();
    await saveFirstItem();
    expect(readFirstRunVariant(CIRCLE_ID)).toBe('medication');
  });

  it('POSITIVE: an invite link copied on All set leads the paywall with people, whatever was saved', async () => {
    ITEM.value = MED;
    markOnboardingPaywallPending(CIRCLE_ID);
    renderWizard();
    await saveFirstItem();
    fireEvent.click(screen.getByTestId('first-run-invite-link'));
    await waitFor(() =>
      expect(screen.getByTestId('circle-emblem-seat')).toHaveAttribute('data-filled', 'true')
    );
    await userEvent.setup().click(screen.getByTestId('first-run-go-to-today'));
    expect(readFirstRunVariant(CIRCLE_ID)).toBe('invite');
  });

  it('NEGATIVE: leaving All set without sharing keeps the saved item\'s variant', async () => {
    ITEM.value = MED;
    markOnboardingPaywallPending(CIRCLE_ID);
    renderWizard();
    await saveFirstItem();
    await userEvent.setup().click(screen.getByTestId('first-run-go-to-today'));
    expect(readFirstRunVariant(CIRCLE_ID)).toBe('medication');
  });

  it('POSITIVE: a saved appointment records the appointment variant', async () => {
    ITEM.value = APPT;
    renderWizard();
    await saveFirstItem();
    expect(readFirstRunVariant(CIRCLE_ID)).toBe('appointment');
  });

  it('NEGATIVE: a saved task records nothing (default paywall)', async () => {
    ITEM.value = TASK;
    renderWizard();
    await saveFirstItem();
    expect(readFirstRunVariant(CIRCLE_ID)).toBe('default');
  });

  it('NEGATIVE: Skip for now records nothing, and another circle is untouched', async () => {
    renderWizard();
    fireEvent.click(screen.getByRole('button', { name: 'stub-skip' }));
    expect(readFirstRunVariant(CIRCLE_ID)).toBe('default');
    expect(readFirstRunVariant('other-circle')).toBe('default');
  });
});


// 1.4.4 rework (owner 2026-11-28): "later" on All set keeps Today's invite step quiet for 48 hours.
describe('FirstRunWizardModal: the invite step is quiet for 48 hours after "later"', () => {
  const HOUR = 60 * 60 * 1000;

  it('POSITIVE: Go to Today without sharing -> the invite step is snoozed for 48 hours, then free again', async () => {
    renderWizard();
    await saveFirstItem();
    fireEvent.click(screen.getByTestId('first-run-go-to-today'));
    expect(isNextStepSnoozed(CIRCLE_ID, 'invite', Date.now() + 47 * HOUR)).toBe(true);
    expect(isNextStepSnoozed(CIRCLE_ID, 'invite', Date.now() + 49 * HOUR)).toBe(false);
    // no other step is touched, and no other circle
    expect(isNextStepSnoozed(CIRCLE_ID, 'reminders', Date.now() + HOUR)).toBe(false);
    expect(isNextStepSnoozed('another-circle', 'invite', Date.now() + HOUR)).toBe(false);
  });

  it('NEGATIVE: an invite link that was shared or copied does not start the quiet period', async () => {
    renderWizard();
    await saveFirstItem();
    fireEvent.click(screen.getByTestId('first-run-invite-link'));
    await waitFor(() => expect(inviteAction).toHaveBeenCalledWith({ circleId: CIRCLE_ID, method: 'share_link', completed: true }));
    fireEvent.click(screen.getByTestId('first-run-go-to-today'));
    expect(isNextStepSnoozed(CIRCLE_ID, 'invite', Date.now() + HOUR)).toBe(false);
  });
});
