import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from '@/i18n';
import {
  WhatsNewNotice,
  WHATS_NEW_FORCE_KEY,
  WHATS_NEW_VERSION,
  whatsNewSeenKey,
} from '@/components/WhatsNewNotice';
import { useAuthStore } from '@/store/authStore';

const DAY_MS = 24 * 60 * 60 * 1000;
const USER_ID = 'user-1';

let createdAt: string | undefined;
vi.mock('@/api/users', () => ({
  getCurrentUser: vi.fn(async () => ({ id: 'user-1', created_at: createdAt })),
}));

const analytics = vi.hoisted(() => ({
  whatsNewShown: vi.fn(),
  whatsNewDismissed: vi.fn(),
  whatsNewPrivacyLinkTapped: vi.fn(),
}));
vi.mock('@/lib/analytics', () => ({ Analytics: analytics }));

const daysAgo = (n: number): string => new Date(Date.now() - n * DAY_MS).toISOString();

function signIn(): void {
  useAuthStore.setState({
    isAuthenticated: true,
    isBootstrapping: false,
    user: { id: USER_ID, email: 'a@b.c', first_name: 'A', last_name: null },
  });
}

function renderNotice() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <WhatsNewNotice />
    </QueryClientProvider>
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  window.localStorage.clear();
  createdAt = daysAgo(400);
  useAuthStore.setState({ isAuthenticated: false, user: null });
  await i18n.changeLanguage('en');
});

describe('WhatsNewNotice (web twin of the mobile 1.4.6 note)', () => {
  it('P: shows once to an established signed-in account: three items in order, then the privacy line', async () => {
    signIn();
    renderNotice();
    expect(await screen.findByTestId('whats-new-notice')).toBeInTheDocument();
    const titles = screen
      .getAllByRole('listitem')
      .map((li) => li.querySelector('p')?.textContent);
    expect(titles).toEqual([
      'Edit all times in one place',
      'Dose changes in the doctor report',
      'Switch vitals faster',
    ]);
    expect(
      screen.getByText('We updated our Privacy Policy, including change history and usage data.')
    ).toBeInTheDocument();
    expect(screen.getByText(`New in ${WHATS_NEW_VERSION}`)).toBeInTheDocument();
    expect(analytics.whatsNewShown).toHaveBeenCalledTimes(1);
    expect(analytics.whatsNewShown).toHaveBeenCalledWith('1.4.6');
  });

  it('P: "Got it" closes it, reports the route, and stamps it seen for this account', async () => {
    signIn();
    renderNotice();
    fireEvent.click(await screen.findByRole('button', { name: 'Got it' }));
    expect(screen.queryByTestId('whats-new-notice')).toBeNull();
    expect(analytics.whatsNewDismissed).toHaveBeenCalledWith('got_it');
    expect(window.localStorage.getItem(whatsNewSeenKey(USER_ID))).toBe('true');
  });

  it('N: not shown twice: after dismissal a fresh mount (reload) stays closed and sends no second `shown`', async () => {
    signIn();
    const first = renderNotice();
    fireEvent.click(await screen.findByRole('button', { name: 'Got it' }));
    first.unmount();
    renderNotice();
    await waitFor(() => expect(screen.queryByTestId('whats-new-notice')).toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('whats-new-notice')).toBeNull();
    expect(analytics.whatsNewShown).toHaveBeenCalledTimes(1);
  });

  it('N: not shown to an account created 3 days ago (stamped seen, no `shown` event)', async () => {
    createdAt = daysAgo(3);
    signIn();
    renderNotice();
    await waitFor(() => expect(window.localStorage.getItem(whatsNewSeenKey(USER_ID))).toBe('true'));
    expect(screen.queryByTestId('whats-new-notice')).toBeNull();
    expect(analytics.whatsNewShown).not.toHaveBeenCalled();
  });

  it('P: an account created 8 days ago is shown it', async () => {
    createdAt = daysAgo(8);
    signIn();
    renderNotice();
    expect(await screen.findByTestId('whats-new-notice')).toBeInTheDocument();
  });

  it('N: not shown to a signed-out visitor, and nothing is read or written', async () => {
    renderNotice();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('whats-new-notice')).toBeNull();
    expect(analytics.whatsNewShown).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
  });

  it('N: another account on the same browser has its own flag (A seen does not hide it from B)', async () => {
    window.localStorage.setItem(whatsNewSeenKey('someone-else'), 'true');
    signIn();
    renderNotice();
    expect(await screen.findByTestId('whats-new-notice')).toBeInTheDocument();
  });

  it('N: the e2e override keeps it away', async () => {
    window.localStorage.setItem(WHATS_NEW_FORCE_KEY, 'off');
    signIn();
    renderNotice();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('whats-new-notice')).toBeNull();
  });

  it('P: the privacy link opens the policy in the app language in a new tab, reports the tap, and keeps the note up', async () => {
    signIn();
    renderNotice();
    const link = await screen.findByTestId('whats-new-privacy-link');
    expect(link).toHaveAttribute('href', 'https://circlecare.app/privacy');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    fireEvent.click(link);
    expect(analytics.whatsNewPrivacyLinkTapped).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('whats-new-notice')).toBeInTheDocument();
    expect(analytics.whatsNewDismissed).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(whatsNewSeenKey(USER_ID))).toBeNull();
  });

  it('P: the policy link and every line follow Spanish', async () => {
    await i18n.changeLanguage('es');
    signIn();
    renderNotice();
    const link = await screen.findByTestId('whats-new-privacy-link');
    expect(link).toHaveAttribute('href', 'https://circlecare.app/es/privacy');
    expect(screen.getByText('Edita todos los horarios en un solo lugar')).toBeInTheDocument();
  });

  it('N: never opens over another dialog; waits until it closes, then opens (once)', async () => {
    const other = document.createElement('div');
    other.setAttribute('role', 'dialog');
    other.setAttribute('aria-modal', 'true');
    document.body.appendChild(other);
    signIn();
    renderNotice();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('whats-new-notice')).toBeNull();
    expect(analytics.whatsNewShown).not.toHaveBeenCalled();
    other.remove();
    expect(await screen.findByTestId('whats-new-notice')).toBeInTheDocument();
    expect(analytics.whatsNewShown).toHaveBeenCalledTimes(1);
  });
});
