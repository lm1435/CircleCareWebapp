import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import SignUpPage from '@/pages/SignUpPage';
import { authApi } from '@/api/auth';
import { supabase } from '@/lib/supabase';
import { getCircles, createCircle } from '@/api/circles';
import { createEvent } from '@/api/calendarEvents';
import { isEuropeanBrowser } from '@/lib/marketingRegion';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, peekFirstRunDraft, setFirstRunDraft, setFirstRunItem, updateFirstRunDraft } from '@/lib/firstRunDraft';
import { clearPendingInviteCode, setPendingInviteCode } from '@/lib/pendingInviteCode';
import { consumePendingHealthConsent } from '@/lib/pendingHealthConsent';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';

// 1.4.6 first run on /signup: who > their name > need > first item > account (Apple / Google / email, the required
// 18+/Terms box, the Europe-only health box) > email form (no last name). Positive and negative cases, named.

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});
vi.mock('@/lib/marketingRegion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/marketingRegion')>();
  return { ...actual, isEuropeanBrowser: vi.fn(() => false) };
});
vi.mock('@/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/auth')>();
  return { ...actual, authApi: { ...actual.authApi, signup: vi.fn() } };
});
vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { signInWithOAuth: vi.fn(async () => ({ error: null })) } },
}));
vi.mock('@/api/circles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/circles')>();
  return { ...actual, getCircles: vi.fn(), createCircle: vi.fn() };
});
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return { ...actual, createEvent: vi.fn() };
});

const mockSignup = vi.mocked(authApi.signup);
const mockOAuth = vi.mocked(supabase.auth.signInWithOAuth);
const mockEurope = vi.mocked(isEuropeanBrowser);

beforeEach(() => {
  clearFirstRun();
  clearPendingInviteCode();
  resetFirstRunFunnelForTests();
  sessionStorage.clear();
  mockNavigate.mockReset();
  mockSignup.mockReset();
  mockOAuth.mockClear();
  mockEurope.mockReturnValue(false);
});

function renderSignUp(state?: unknown) {
  // The app wraps every page in React Query (the item page reads the hour cycle through it).
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[{ pathname: '/signup', state }]}>
        <SignUpPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

/** A finished question set (an appointment), so the page opens on the account page. */
function answered(name = 'Rosa'): void {
  setFirstRunDraft({ recipientName: name, isSelfCare: false, relationship: 'parent' });
  updateFirstRunDraft({ need: 'appointment' });
  setFirstRunItem({
    type: 'appointment',
    title: 'Dr. Lee',
    date: '2030-01-02',
    times: ['10:30'],
    reminders: { notifications_enabled: true, reminder_at_due: true, reminder_24h: false, reminder_1h: false, reminder_30m: false, reminder_15m: false },
  });
}

describe('SignUpPage 1.4.6 first run', () => {
  it('POSITIVE: who > name > time zone > birthday > need > item, in order, with the thin progress bar, then the account page', async () => {
    renderSignUp();
    const u = userEvent.setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Who are you caring for?' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    await u.click(screen.getByTestId('fr-who-parent'));
    expect(screen.getByRole('heading', { level: 1, name: 'What is their first name?' })).toBeInTheDocument();
    await u.type(screen.getByTestId('fr-name-input'), 'Rosa{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Where does Rosa live?' })).toBeInTheDocument();
    expect(screen.getByTestId('first-run-progress')).toHaveAttribute('data-percent', '43');
    await u.click(screen.getByTestId('fr-tz-continue'));
    await u.click(await screen.findByTestId('fr-dob-skip'));
    expect(screen.getByRole('heading', { level: 1, name: 'What do you need to keep track of first?' })).toBeInTheDocument();
    await u.click(screen.getByTestId('fr-need-task'));
    expect(screen.getByRole('heading', { level: 1, name: 'What needs doing?' })).toBeInTheDocument();
    await u.click(screen.getByTestId('fr-item-skip'));
    expect(screen.getByRole('heading', { level: 1, name: "Save Rosa's circle" })).toBeInTheDocument();
    expect(peekFirstRunDraft()).toMatchObject({ recipientName: 'Rosa', need: 'task', itemSkipped: true });
  });

  it('POSITIVE: "It\'s for me" skips the name page and the account page says "Save your circle"', async () => {
    renderSignUp();
    const u = userEvent.setup();
    await u.click(screen.getByTestId('fr-who-self'));
    await u.click(await screen.findByTestId('fr-dob-skip'));
    expect(screen.getByRole('heading', { level: 1, name: 'What do you need to keep track of first?' })).toBeInTheDocument();
    await u.click(screen.getByTestId('fr-need-medication'));
    await u.click(screen.getByTestId('fr-item-skip'));
    expect(screen.getByRole('heading', { level: 1, name: 'Save your circle' })).toBeInTheDocument();
  });

  it('NEGATIVE: medication "Add" is disabled with "Pick a time to add it." until a time is picked (no default time)', async () => {
    renderSignUp();
    const u = userEvent.setup();
    await u.click(screen.getByTestId('fr-who-self'));
    await u.click(await screen.findByTestId('fr-dob-skip'));
    await u.click(screen.getByTestId('fr-need-medication'));
    await u.type(screen.getByTestId('fr-item-title'), 'Metformin');
    expect(screen.getByTestId('fr-item-add')).toBeDisabled();
    expect(screen.getByTestId('fr-item-pick-time')).toHaveTextContent('Pick a time to add it.');
    // No chip starts selected.
    const chips = within(screen.getByTestId('first-run-item')).queryAllByRole('checkbox', { checked: true });
    expect(chips).toHaveLength(0);
    await u.click(screen.getByRole('checkbox', { name: /Morning/ }));
    expect(screen.getByTestId('fr-item-add')).toBeEnabled();
    expect(screen.queryByTestId('fr-item-pick-time')).not.toBeInTheDocument();
  });

  it('NEGATIVE: the terms box blocks every method (Apple, Google, email) until ticked', async () => {
    answered();
    renderSignUp();
    const u = userEvent.setup();
    await u.click(screen.getByTestId('fr-account-apple'));
    expect(screen.getByTestId('signup-consent-error')).toBeInTheDocument();
    await u.click(screen.getByTestId('fr-account-google'));
    await u.click(screen.getByTestId('fr-account-email'));
    expect(mockOAuth).not.toHaveBeenCalled();
    expect(screen.queryByTestId('signup-email-form')).not.toBeInTheDocument();
    // Ticked: every method works.
    await u.click(screen.getByRole('checkbox', { name: /18 or older/ }));
    expect(screen.queryByTestId('signup-consent-error')).not.toBeInTheDocument();
    await u.click(screen.getByTestId('fr-account-google'));
    expect(mockOAuth).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google' }));
  });

  it('POSITIVE: the terms box starts unticked, and there is no marketing or usage-data box', () => {
    answered();
    renderSignUp();
    expect(screen.getByRole('checkbox', { name: /18 or older/ })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /email/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /usage|analytics/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });

  it('POSITIVE (Europe): the health box shows, is required, and the email sign-up sends healthDataConsent: true', async () => {
    mockEurope.mockReturnValue(true);
    mockSignup.mockResolvedValue({ data: { user: { id: 'u1' } } } as never);
    const shown = vi.spyOn(Analytics, 'signupHealthConsentShown');
    answered();
    renderSignUp();
    const u = userEvent.setup();
    expect(screen.getByTestId('fr-health-box')).toBeInTheDocument();
    expect(shown).toHaveBeenCalledTimes(1);
    await u.click(screen.getByRole('checkbox', { name: /18 or older/ }));
    await u.click(screen.getByTestId('fr-account-email'));
    // Health box still unticked: blocked.
    expect(screen.getByTestId('signup-consent-error')).toBeInTheDocument();
    await u.click(screen.getByRole('checkbox', { name: /health information/ }));
    await u.click(screen.getByTestId('fr-account-email'));
    await u.type(screen.getByLabelText(/^First name/i), 'Ana');
    await u.type(screen.getByLabelText(/^Email/i), 'ana@example.com');
    await u.type(screen.getByLabelText(/^Password/), 'Abcdef1!x');
    await u.click(screen.getByRole('button', { name: 'Create account' }));
    expect(mockSignup).toHaveBeenCalledWith(
      expect.objectContaining({ first_name: 'Ana', termsAccepted: true, healthDataConsent: true })
    );
    expect(mockSignup.mock.calls[0][0]).not.toHaveProperty('last_name');
  });

  it('NEGATIVE (outside Europe): no health box, and healthDataConsent is never sent (never false)', async () => {
    mockSignup.mockResolvedValue({ data: { user: { id: 'u1' } } } as never);
    answered();
    renderSignUp();
    const u = userEvent.setup();
    expect(screen.queryByTestId('fr-health-box')).not.toBeInTheDocument();
    await u.click(screen.getByRole('checkbox', { name: /18 or older/ }));
    await u.click(screen.getByTestId('fr-account-email'));
    await u.type(screen.getByLabelText(/^First name/i), 'Ana');
    await u.type(screen.getByLabelText(/^Email/i), 'ana@example.com');
    await u.type(screen.getByLabelText(/^Password/), 'Abcdef1!x');
    await u.click(screen.getByRole('button', { name: 'Create account' }));
    expect(mockSignup).toHaveBeenCalledTimes(1);
    expect(mockSignup.mock.calls[0][0]).not.toHaveProperty('healthDataConsent');
  });

  it('POSITIVE (Europe, OAuth): the ticked health box is parked across the redirect; outside Europe it is not', async () => {
    mockEurope.mockReturnValue(true);
    answered();
    const { unmount } = renderSignUp();
    const u = userEvent.setup();
    await u.click(screen.getByRole('checkbox', { name: /18 or older/ }));
    await u.click(screen.getByRole('checkbox', { name: /health information/ }));
    await u.click(screen.getByTestId('fr-account-apple'));
    expect(consumePendingHealthConsent()).toBe(true);
    unmount();
    mockEurope.mockReturnValue(false);
    renderSignUp();
    await u.click(screen.getByRole('checkbox', { name: /18 or older/ }));
    await u.click(screen.getByTestId('fr-account-apple'));
    expect(consumePendingHealthConsent()).toBe(false);
  });

  it('NEGATIVE: the email form has no last-name field', async () => {
    answered();
    renderSignUp();
    const u = userEvent.setup();
    await u.click(screen.getByRole('checkbox', { name: /18 or older/ }));
    await u.click(screen.getByTestId('fr-account-email'));
    expect(screen.getByLabelText(/^First name/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Last name/)).not.toBeInTheDocument();
  });

  it('NEGATIVE: no circles or events call is made before a session exists (whole flow, item added)', async () => {
    renderSignUp();
    const u = userEvent.setup();
    await u.click(screen.getByTestId('fr-who-parent'));
    await u.type(screen.getByTestId('fr-name-input'), 'Rosa{Enter}');
    await u.click(await screen.findByTestId('fr-tz-continue'));
    await u.click(await screen.findByTestId('fr-dob-skip'));
    await u.click(screen.getByTestId('fr-need-task'));
    await u.type(screen.getByTestId('fr-item-title'), 'Groceries');
    await u.click(screen.getByTestId('fr-item-add'));
    expect(screen.getByRole('heading', { level: 1, name: "Save Rosa's circle" })).toBeInTheDocument();
    expect(vi.mocked(getCircles)).not.toHaveBeenCalled();
    expect(vi.mocked(createCircle)).not.toHaveBeenCalled();
    expect(vi.mocked(createEvent)).not.toHaveBeenCalled();
    expect(peekFirstRunDraft()?.item).toMatchObject({ type: 'task', title: 'Groceries' });
  });

  it('NEGATIVE: an invited person skips the questions, any stored answer is deleted, and there is no progress bar', () => {
    answered();
    setPendingInviteCode('ABCD2345');
    renderSignUp();
    expect(screen.queryByRole('heading', { name: 'Who are you caring for?' })).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('fr-terms-box')).toBeInTheDocument();
    expect(peekFirstRunDraft()).toBeNull();
  });

  it('POSITIVE: "I have an invite code" from the landing opens the code page', () => {
    renderSignUp({ stage: 'code' });
    expect(screen.getByTestId('signup-invite-code')).toBeInTheDocument();
  });

  it('NEGATIVE: the names typed are never put in router state or the URL', async () => {
    renderSignUp();
    const u = userEvent.setup();
    await u.click(screen.getByTestId('fr-who-parent'));
    await u.type(screen.getByTestId('fr-name-input'), 'Rosa{Enter}');
    expect(JSON.stringify(mockNavigate.mock.calls)).not.toContain('Rosa');
    expect(window.location.href).not.toContain('Rosa');
  });
});
