import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';

vi.mock('@/api/pushTokens', () => ({ getDevicePlatforms: vi.fn() }));
vi.mock('@/lib/analytics', async () => {
  const actual = await vi.importActual<typeof import('@/lib/analytics')>('@/lib/analytics');
  return {
    ...actual,
    Analytics: { ...actual.Analytics, appFirstShown: vi.fn(), appFirstStoreTapped: vi.fn() },
  };
});

import { getDevicePlatforms } from '@/api/pushTokens';
import { Analytics } from '@/lib/analytics';
import { APP_QR_TARGET_URL } from '@/lib/appFirst';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { RemindersAppBox } from '../RemindersAppBox';

/**
 * "Get reminders on your phone" under the Reminders line (owner 2026-12-01). Shown ONLY when the signed-in user is
 * KNOWN to have no phone with the app (GET /push-tokens/platforms answered []). QR on desktop, store badges on a
 * phone-width window or a touch browser.
 */

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  desktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
};
const platforms = vi.mocked(getDevicePlatforms);

function setUserAgent(ua: string): void {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
}

/** matchMedia: `coarse` answers the touch query, `narrow` the phone-width one. */
function setMedia({ coarse = false, narrow = false }: { coarse?: boolean; narrow?: boolean }): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('pointer') ? coarse : query.includes('max-width') ? narrow : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }))
  );
}

beforeEach(() => {
  queryClient.clear();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 'u1' } as never });
  setUserAgent(UA.desktop);
  setMedia({});
  platforms.mockResolvedValue([]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('RemindersAppBox', () => {
  it('POSITIVE: desktop, no phone with the app: the QR (same smart link as Today), no store badges; shown once', async () => {
    render(<RemindersAppBox />);
    const box = await screen.findByTestId('reminders-app-box');
    expect(box).toHaveAttribute('data-presentation', 'qr');
    expect(box).toHaveTextContent('Get reminders on your phone');
    expect(screen.getByRole('img', { name: 'QR code that opens the CircleCare download page' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Download on the App Store' })).toBeNull();
    expect(APP_QR_TARGET_URL).toMatch(/^https:\/\/circlecare\.app\/get\?/);
    expect(Analytics.appFirstShown).toHaveBeenCalledTimes(1);
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'reminders_qr', platform: 'desktop' });
  });

  it('POSITIVE: a touch browser gets the store badges, never a QR it cannot scan', async () => {
    setMedia({ coarse: true });
    render(<RemindersAppBox />);
    const box = await screen.findByTestId('reminders-app-box');
    expect(box).toHaveAttribute('data-presentation', 'badges');
    expect(screen.queryByTestId('app-qr')).toBeNull();
    expect(screen.getByRole('link', { name: 'Download on the App Store' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get it on Google Play' })).toBeInTheDocument();
  });

  it('POSITIVE: a phone-width window gets the badges too', async () => {
    setMedia({ narrow: true });
    render(<RemindersAppBox />);
    expect(await screen.findByTestId('reminders-app-box')).toHaveAttribute('data-presentation', 'badges');
    expect(screen.queryByTestId('app-qr')).toBeNull();
  });

  it('POSITIVE: on an iPhone only the App Store badge; a tap is reported with the enum surface', async () => {
    setUserAgent(UA.iphone);
    setMedia({ coarse: true });
    render(<RemindersAppBox />);
    const link = await screen.findByRole('link', { name: 'Download on the App Store' });
    expect(screen.queryByRole('link', { name: 'Get it on Google Play' })).toBeNull();
    expect(Analytics.appFirstShown).toHaveBeenCalledWith({ surface: 'reminders_qr', platform: 'ios' });
    link.addEventListener('click', (e) => e.preventDefault());
    await userEvent.setup().click(link);
    expect(Analytics.appFirstStoreTapped).toHaveBeenCalledWith({ surface: 'reminders_qr', store: 'app_store' });
  });

  it('NEGATIVE: hidden when the user already has the app on a phone; no shown event', async () => {
    platforms.mockResolvedValue(['ios']);
    render(<RemindersAppBox />);
    await waitFor(() => expect(platforms).toHaveBeenCalled());
    await waitFor(() => expect(queryClient.getQueryState(['devicePlatforms', 'u1'])?.status).toBe('success'));
    expect(screen.queryByTestId('reminders-app-box')).toBeNull();
    expect(Analytics.appFirstShown).not.toHaveBeenCalled();
  });

  it('NEGATIVE: hidden while the read is pending, and when it fails (never a false "no app")', async () => {
    platforms.mockReturnValue(new Promise(() => {}));
    const { unmount } = render(<RemindersAppBox />);
    expect(screen.queryByTestId('reminders-app-box')).toBeNull();
    unmount();
    queryClient.clear();
    platforms.mockRejectedValue(new Error('404'));
    render(<RemindersAppBox />);
    await waitFor(() => expect(queryClient.getQueryState(['devicePlatforms', 'u1'])?.status).toBe('error'));
    expect(screen.queryByTestId('reminders-app-box')).toBeNull();
    expect(Analytics.appFirstShown).not.toHaveBeenCalled();
  });

  it('NEGATIVE: signed out: nothing is read and nothing shows', () => {
    useAuthStore.setState({ user: null });
    render(<RemindersAppBox />);
    expect(platforms).not.toHaveBeenCalled();
    expect(screen.queryByTestId('reminders-app-box')).toBeNull();
  });
});
