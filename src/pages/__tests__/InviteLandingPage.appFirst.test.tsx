import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import { apiClient } from '@/lib/api';
import { ToastProvider } from '@/components/ui';
import InviteLandingPage from '@/pages/InviteLandingPage';
import { Analytics } from '@/lib/analytics';
import { setPendingInviteCode } from '@/lib/pendingInviteCode';
import { PLAY_STORE_URL } from '@/lib/storeLinks';

// Signed out and done bootstrapping: the state a first-time invitee is in (the page waits on `isBootstrapping`).
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: false, isBootstrapping: false }),
}));

const mockedPost = vi.mocked(apiClient.post);
const requestPermission = vi.fn();

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  unknown: 'Mozilla/5.0 (Mobile; rv:48.0) Gecko/48.0 Firefox/48.0',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
};

const valid = {
  success: true,
  data: {
    invite: {
      member_type: 'caregiver',
      circle: { name: "Rose's Care Team", recipient_name: 'Rose' },
      invited_by_name: 'Sarah',
      expires_at: '2026-07-01T00:00:00.000Z',
    },
  },
};

function renderPage(code = 'ABC12345') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/invite/${code}`]}>
            <Routes>
              <Route path="/invite/:code" element={<InviteLandingPage />} />
              <Route path="/signup" element={<p>signup page</p>} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>
    </HelmetProvider>
  );
}

function useUserAgent(ua: string) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
}

describe('InviteLandingPage: app first on a phone or tablet', () => {
  beforeEach(() => {
    mockedPost.mockReset();
    mockedPost.mockResolvedValue(valid);
    window.sessionStorage.clear();
    vi.spyOn(Analytics, 'appFirstShown').mockImplementation(() => {});
    vi.spyOn(Analytics, 'appFirstStoreTapped').mockImplementation(() => {});
    vi.spyOn(Analytics, 'appFirstOpenAppTapped').mockImplementation(() => {});
    vi.spyOn(Analytics, 'appFirstContinueWebTapped').mockImplementation(() => {});
    vi.spyOn(Analytics, 'appFirstCodeCopied').mockImplementation(() => {});
    requestPermission.mockClear();
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await i18n.changeLanguage('en');
  });

  it('POSITIVE: an iPhone sees "Get the app to join", the App Store only, the code large, and the invitation details', async () => {
    useUserAgent(UA.iphone);
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Get the app to join' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Sarah invited you to help care for Rose' })).toBeInTheDocument();
    expect(screen.getByText("Rose's Care Team")).toBeInTheDocument();
    expect(screen.getByText('Reminders and alerts only reach you in the app.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download on the App Store' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Get it on Google Play' })).not.toBeInTheDocument();
    expect(screen.getByTestId('invite-app-first-code')).toHaveTextContent('ABC12345');
    expect(screen.getByText('Open the app and choose “I have an invite code”.')).toBeInTheDocument();
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'invite', platform: 'ios' });
    expect(Analytics.appFirstShown).toHaveBeenCalledTimes(1);
  });

  it('POSITIVE: the web join is NOT the primary action: no "Create an account to join" until the person chooses the browser', async () => {
    useUserAgent(UA.iphone);
    renderPage();
    await screen.findByRole('heading', { name: 'Get the app to join' });
    expect(screen.queryByRole('button', { name: 'Create an account to join' })).not.toBeInTheDocument();
  });

  it('POSITIVE: "Copy code" copies the code and reports it', async () => {
    useUserAgent(UA.iphone);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPage();
    await userEvent.click(await screen.findByTestId('invite-app-first-copy'));
    expect(writeText).toHaveBeenCalledWith('ABC12345');
    expect(Analytics.appFirstCodeCopied).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Code copied', { selector: 'button' })).toBeInTheDocument();
  });

  it('POSITIVE: Android sees Google Play only, and its link carries the invite code as the install referrer', async () => {
    useUserAgent(UA.android);
    renderPage('ABC12345');
    const play = await screen.findByRole('link', { name: 'Get it on Google Play' });
    expect(screen.queryByRole('link', { name: 'Download on the App Store' })).not.toBeInTheDocument();
    expect(play.getAttribute('href')).toBe(`${PLAY_STORE_URL}&referrer=invite_code%3DABC12345`);
    // NEGATIVE inside the positive: the referrer is the invite code and nothing else.
    expect(new URL(play.getAttribute('href') ?? '').searchParams.get('referrer')).toBe('invite_code=ABC12345');
    await userEvent.click(play);
    expect(Analytics.appFirstStoreTapped).toHaveBeenCalledWith({ surface: 'invite', store: 'play' });
  });

  it('POSITIVE: an unknown phone platform gets both buttons (the Play one with the referrer)', async () => {
    useUserAgent(UA.unknown);
    renderPage('ABC123');
    expect(await screen.findByRole('link', { name: 'Download on the App Store' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get it on Google Play' }).getAttribute('href')).toContain(
      'referrer=invite_code%3DABC123'
    );
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'invite', platform: 'unknown' });
  });

  it('POSITIVE: "Open the app" opens the installed app with the code and is reported', async () => {
    useUserAgent(UA.iphone);
    renderPage();
    const open = await screen.findByTestId('invite-open-app');
    expect(open).toHaveAttribute('href', 'circlecare://invite/ABC12345');
    fireEvent.click(open);
    expect(Analytics.appFirstOpenAppTapped).toHaveBeenCalledWith({ surface: 'invite' });
  });

  it('POSITIVE: "Continue in the browser instead" reaches the existing web join (and nothing blocks it)', async () => {
    useUserAgent(UA.iphone);
    renderPage();
    await userEvent.click(await screen.findByTestId('invite-continue-browser'));
    expect(Analytics.appFirstContinueWebTapped).toHaveBeenCalledWith({ surface: 'invite' });
    expect(await screen.findByRole('button', { name: 'Create an account to join' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I already have an account' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Get the app to join' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create an account to join' }));
    expect(await screen.findByText('signup page')).toBeInTheDocument();
  });

  it('NEGATIVE: someone who already chose the browser on this invite (a parked code) never meets the app step again', async () => {
    useUserAgent(UA.iphone);
    setPendingInviteCode('ABC12345');
    renderPage('ABC12345');
    expect(await screen.findByRole('button', { name: 'Create an account to join' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Get the app to join' })).not.toBeInTheDocument();
    expect(Analytics.appFirstShown).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a DESKTOP invite page is not app-first: the web join stays primary; a QR card is added', async () => {
    useUserAgent(UA.desktop);
    renderPage();
    expect(await screen.findByRole('button', { name: 'Create an account to join' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Get the app to join' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('invite-app-first')).not.toBeInTheDocument();
    expect(screen.getByTestId('app-first-desktop-qr')).toBeInTheDocument();
    expect(Analytics.appFirstShown).toHaveBeenCalledTimes(1);
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'desktop_qr', platform: 'desktop' });
  });

  it('NEGATIVE: an invalid or expired invite keeps its existing error state with download buttons, and never shows a code or the app-first block', async () => {
    useUserAgent(UA.android);
    mockedPost.mockRejectedValue({ success: false, error: { code: 'INVITE_EXPIRED', message: 'expired' } });
    renderPage('ABC12345');
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download on the App Store' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get it on Google Play' })).toBeInTheDocument();
    expect(screen.queryByTestId('invite-app-first')).not.toBeInTheDocument();
    expect(screen.queryByText('ABC12345')).not.toBeInTheDocument();
    // No referrer either: there is no usable code to carry.
    expect(screen.getByRole('link', { name: 'Get it on Google Play' }).getAttribute('href')).not.toContain('referrer');
    expect(Analytics.appFirstShown).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a malformed code never reaches the preview or shows a code', async () => {
    useUserAgent(UA.android);
    renderPage('ABC1234');
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByTestId('invite-app-first-code')).not.toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('NEGATIVE: nothing on this page asks for notification permission', async () => {
    useUserAgent(UA.iphone);
    renderPage();
    await userEvent.click(await screen.findByTestId('invite-continue-browser'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create an account to join' })).toBeInTheDocument());
    expect(requestPermission).not.toHaveBeenCalled();
  });
});
