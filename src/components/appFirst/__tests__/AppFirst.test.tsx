import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import '@/i18n';

vi.mock('@/api/pushTokens', () => ({ getDevicePlatforms: vi.fn() }));
vi.mock('@/api/users', async (orig) => ({
  ...(await orig<typeof import('@/api/users')>()),
  getCurrentUser: vi.fn(),
}));
vi.mock('@/lib/analytics', async () => {
  const actual = await vi.importActual<typeof import('@/lib/analytics')>('@/lib/analytics');
  return {
    ...actual,
    Analytics: {
      ...actual.Analytics,
      appFirstShown: vi.fn(),
      appFirstStoreTapped: vi.fn(),
      appFirstOpenAppTapped: vi.fn(),
      appFirstContinueWebTapped: vi.fn(),
      appFirstCodeCopied: vi.fn(),
      appFirstDismissed: vi.fn(),
      getAppPromptViewed: vi.fn(),
      getAppPromptTapped: vi.fn(),
    },
  };
});

import { getDevicePlatforms } from '@/api/pushTokens';
import { getCurrentUser } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { APP_FIRST_REPEAT_MS, readAppFirstDismissedAt, recordAppFirstDismissed } from '@/lib/appFirst';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { AppFirstBlock } from '../AppFirstBlock';
import { AppFirstPanel } from '../AppFirstPanel';
import { DesktopQrCard } from '../DesktopQrCard';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  unknown: 'Mozilla/5.0 (Mobile; rv:48.0) Gecko/48.0 Firefox/48.0',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
};
function useUserAgent(ua: string) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
}

const platforms = vi.mocked(getDevicePlatforms);
const getUser = vi.mocked(getCurrentUser);
const daysAgo = (d: number) => new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();
const requestPermission = vi.fn();

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 'u1' } as never });
  platforms.mockResolvedValue([]);
  getUser.mockResolvedValue({ id: 'u1', created_at: daysAgo(40) } as never);
  vi.stubGlobal('Notification', { permission: 'default', requestPermission });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AppFirstBlock (login, signup, post-join)', () => {
  it('POSITIVE: on an iPhone: the one reason and ONLY the App Store button; shown event once', () => {
    useUserAgent(UA.iphone);
    render(<AppFirstBlock surface="login" />);
    expect(screen.getByText('Reminders and alerts only reach you in the app.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download on the App Store' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Get it on Google Play' })).not.toBeInTheDocument();
    expect(Analytics.appFirstShown).toHaveBeenCalledTimes(1);
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'login', platform: 'ios' });
  });

  it('POSITIVE: on Android: ONLY Google Play, and a store tap is reported', async () => {
    useUserAgent(UA.android);
    render(<AppFirstBlock surface="signup" />);
    expect(screen.queryByRole('link', { name: 'Download on the App Store' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Get it on Google Play' }));
    expect(Analytics.appFirstStoreTapped).toHaveBeenCalledWith({ surface: 'signup', store: 'play' });
  });

  it('POSITIVE: platform unknown: both buttons', () => {
    useUserAgent(UA.unknown);
    render(<AppFirstBlock surface="login" />);
    expect(screen.getByRole('link', { name: 'Download on the App Store' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get it on Google Play' })).toBeInTheDocument();
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'login', platform: 'unknown' });
  });

  it('NEGATIVE: a desktop browser gets nothing from this block and no event', () => {
    useUserAgent(UA.desktop);
    const { container } = render(<AppFirstBlock surface="login" />);
    expect(container).toBeEmptyDOMElement();
    expect(Analytics.appFirstShown).not.toHaveBeenCalled();
  });

  it('NEGATIVE: the Play link in the login/signup block carries no referrer without an invite code', () => {
    useUserAgent(UA.android);
    render(<AppFirstBlock surface="login" />);
    expect(screen.getByRole('link', { name: 'Get it on Google Play' }).getAttribute('href')).not.toContain('referrer');
  });

  it('POSITIVE: with a pending invite code the Play link carries ONLY that code as the referrer', () => {
    useUserAgent(UA.android);
    render(<AppFirstBlock surface="signup" inviteCode="ABC12345" />);
    const href = screen.getByRole('link', { name: 'Get it on Google Play' }).getAttribute('href') ?? '';
    expect(new URL(href).searchParams.get('referrer')).toBe('invite_code=ABC12345');
  });
});

describe('AppFirstPanel on the first screen after a join or login', () => {
  const panel = (ui: ReactElement = <AppFirstPanel />) => render(ui);

  it('POSITIVE: a phone sees the panel; "Not now" hides it, reports it, and remembers it for a week', async () => {
    useUserAgent(UA.iphone);
    panel();
    expect(await screen.findByTestId('app-first-post_join')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('app-first-dismiss'));
    expect(screen.queryByTestId('app-first-post_join')).not.toBeInTheDocument();
    expect(Analytics.appFirstDismissed).toHaveBeenCalledWith({ surface: 'post_join' });
    expect(readAppFirstDismissedAt('u1')).not.toBeNull();
  });

  it('NEGATIVE: it does not reappear within a week of dismissal', async () => {
    useUserAgent(UA.iphone);
    recordAppFirstDismissed('u1', Date.now() - (APP_FIRST_REPEAT_MS - 60_000));
    panel();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByTestId('app-first-post_join')).not.toBeInTheDocument();
  });

  it('POSITIVE: it comes back once a week has passed', async () => {
    useUserAgent(UA.iphone);
    recordAppFirstDismissed('u1', Date.now() - APP_FIRST_REPEAT_MS - 1000);
    panel();
    expect(await screen.findByTestId('app-first-post_join')).toBeInTheDocument();
  });

  it('NEGATIVE: never when the account already has the app (an active push registration)', async () => {
    useUserAgent(UA.iphone);
    platforms.mockResolvedValue(['ios']);
    panel();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByTestId('app-first-post_join')).not.toBeInTheDocument();
  });

  it('NEGATIVE: a failed registration read (an old backend) never blocks the panel: it counts as no app yet', async () => {
    useUserAgent(UA.android);
    platforms.mockRejectedValue(new Error('404'));
    panel();
    expect(await screen.findByTestId('app-first-post_join')).toBeInTheDocument();
  });

  it('NEGATIVE: nothing flashes while the registration read is still pending', () => {
    useUserAgent(UA.iphone);
    platforms.mockReturnValue(new Promise(() => {}));
    panel();
    expect(screen.queryByTestId('app-first-post_join')).not.toBeInTheDocument();
  });

  it('desktop, OLD account (read from GET /users/me, not the login payload): no QR card', async () => {
    useUserAgent(UA.desktop);
    getUser.mockResolvedValue({ id: 'u1', created_at: daysAgo(40) } as never);
    panel(<AppFirstPanel />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('app-first-desktop-qr')).not.toBeInTheDocument();
  });

  it('desktop, YOUNG account: the QR card shows (the auth-store user has no created_at, the account read does)', async () => {
    useUserAgent(UA.desktop);
    useAuthStore.setState({ user: { id: 'u1' } as never });
    getUser.mockResolvedValue({ id: 'u1', created_at: daysAgo(2) } as never);
    panel(<AppFirstPanel />);
    expect(await screen.findByTestId('app-first-desktop-qr')).toBeInTheDocument();
  });

  it('NEGATIVE: the web NEVER asks for notification permission from any of these surfaces', async () => {
    useUserAgent(UA.iphone);
    render(
      <>
        <AppFirstBlock surface="login" />
        <AppFirstPanel />
        <DesktopQrCard />
      </>
    );
    await screen.findByTestId('app-first-post_join');
    await userEvent.click(screen.getByTestId('app-first-dismiss'));
    expect(requestPermission).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /turn on|allow|enable/i })).not.toBeInTheDocument();
  });
});

describe('DesktopQrCard', () => {
  it('POSITIVE: a locally drawn QR code with a label, the reason, and the shown event', () => {
    render(<DesktopQrCard />);
    expect(screen.getByRole('heading', { name: 'Get the app on your phone' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'QR code that opens the CircleCare download page' })).toBeInTheDocument();
    expect(screen.getByTestId('app-qr').querySelector('path')).not.toBeNull();
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'desktop_qr', platform: 'desktop' });
  });

  it('POSITIVE: shows the invite code beside the QR when there is one; omits it otherwise', () => {
    const { unmount } = render(<DesktopQrCard inviteCode="ABC12345" />);
    expect(screen.getByTestId('app-first-qr-code')).toHaveTextContent('ABC12345');
    unmount();
    render(<DesktopQrCard />);
    expect(screen.queryByTestId('app-first-qr-code')).not.toBeInTheDocument();
  });
});
