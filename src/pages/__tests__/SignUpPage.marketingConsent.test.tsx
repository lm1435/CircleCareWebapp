import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import SignUpPage from '@/pages/SignUpPage';
import LoginPage from '@/pages/LoginPage';
import { clearFirstRun, setFirstRunDraft, setFirstRunItem } from '@/lib/firstRunDraft';
import { setPendingInviteCode, clearPendingInviteCode } from '@/lib/pendingInviteCode';
import { apiClient } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { Analytics } from '@/lib/analytics';
import { __resetAnalyticsConsentCache } from '@/lib/analyticsConsent';
import {
  clearEmailPreferences,
  consumeEmailPreferencesIntent,
  flushEmailPreferences,
  setEmailPreferencesIntent,
} from '@/lib/emailPreferencesSync';

// Marketing email at sign-up. 1.4.6 (contract decision 4): NO box is shown; the answer is recorded as not agreed
// (region kept), the same way the old unticked box recorded it.

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const post = vi.mocked(apiClient.post);
const put = vi.mocked(apiClient.put);
const SIGNUP_OK = {
  success: true,
  data: { user: { id: 'new-user-1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Rivera' }, message: 'ok' },
};

function setDevice(timeZone: string, language: string): void {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone } as never);
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([language]);
}
const europe = (): void => setDevice('Europe/Paris', 'fr-FR');
const usa = (): void => setDevice('America/Denver', 'en-US');

const queryBox = (): HTMLElement | null =>
  screen.queryByRole('checkbox', { name: 'Send me tips on using CircleCare and news about Premium.' });

function renderSignUp(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={['/signup']}>
      <SignUpPage />
    </MemoryRouter>
  );
}

/** The account page: tick the required boxes (Terms; in Europe also health). */
async function tickRequired(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('checkbox', { name: /^I am 18 or older/ }));
  const health = screen.queryByRole('checkbox', { name: /health information/ });
  if (health) await user.click(health);
}

async function createAccount(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await tickRequired(user);
  await user.click(screen.getByTestId('fr-account-email'));
  await user.type(screen.getByLabelText(/^First Name/), 'Pat');
  await user.type(screen.getByLabelText(/^Email/), 'pat@example.com');
  await user.type(screen.getByLabelText(/^Password/), 'Secret#123');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
}

let shownSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clearFirstRun();
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
  setFirstRunItem(null);
  clearPendingInviteCode();
  mockNavigate.mockReset();
  post.mockReset();
  put.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  // The answered questions live in sessionStorage (1.4.6): put them back.
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
  setFirstRunItem(null);
  clearEmailPreferences();
  __resetAnalyticsConsentCache();
  shownSpy = vi.spyOn(Analytics, 'marketingConsentShown').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('no marketing box (1.4.6)', () => {
  it('N: in Europe no marketing box renders and nothing is reported as shown', () => {
    europe();
    renderSignUp();
    expect(queryBox()).toBeNull();
    expect(shownSpy).not.toHaveBeenCalled();
  });

  it('N: on the invited path no marketing box renders either', () => {
    europe();
    setPendingInviteCode('ABCD2345');
    renderSignUp();
    expect(queryBox()).toBeNull();
  });

  it('N: outside Europe nothing renders', () => {
    usa();
    renderSignUp();
    expect(queryBox()).toBeNull();
  });
});

describe('saving the answer (not agreed)', () => {
  it('P: Europe: email sign-up queues europe / false, sent once the account signs in', async () => {
    europe();
    post.mockResolvedValue(SIGNUP_OK as never);
    put.mockResolvedValue({ data: {} } as never);
    const user = userEvent.setup();
    renderSignUp();
    await createAccount(user);
    expect(put).not.toHaveBeenCalled();
    await act(async () => flushEmailPreferences('new-user-1'));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith('/users/me/email-preferences', { signup_region: 'europe', marketing_consent: false });
  });

  it('P: outside Europe sends other / false', async () => {
    usa();
    post.mockResolvedValue(SIGNUP_OK as never);
    put.mockResolvedValue({ data: {} } as never);
    const user = userEvent.setup();
    renderSignUp();
    await createAccount(user);
    await act(async () => flushEmailPreferences('new-user-1'));
    expect(put).toHaveBeenCalledWith('/users/me/email-preferences', { signup_region: 'other', marketing_consent: false });
  });

  it('N: a failed sign-up queues nothing (no account, no answer)', async () => {
    usa();
    post.mockRejectedValue({ response: { status: 409, data: { error: { code: 'USER_EXISTS' } } } });
    const user = userEvent.setup();
    renderSignUp();
    await tickRequired(user);
    await user.click(screen.getByTestId('fr-account-email'));
    await user.type(screen.getByLabelText(/^First Name/), 'Pat');
    await user.type(screen.getByLabelText(/^Email/), 'pat@example.com');
    await user.type(screen.getByLabelText(/^Password/), 'Secret#123');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByRole('alert');
    await act(async () => flushEmailPreferences('new-user-1'));
    expect(put).not.toHaveBeenCalled();
  });

  it('P: Apple/Google park "not agreed" before the redirect (path = provider), nothing is sent from the page', async () => {
    europe();
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({ data: {}, error: null } as never);
    const user = userEvent.setup();
    renderSignUp();
    await tickRequired(user);
    await user.click(screen.getByRole('button', { name: /Continue with Apple/ }));
    await waitFor(() => expect(supabase.auth.signInWithOAuth).toHaveBeenCalled());
    expect(put).not.toHaveBeenCalled();
    expect(consumeEmailPreferencesIntent()).toEqual({ region: 'europe', consent: false, path: 'apple' });
  });

  it('N: an OAuth handshake that fails before the redirect un-parks the answer', async () => {
    usa();
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({ data: {}, error: new Error('x') } as never);
    const user = userEvent.setup();
    renderSignUp();
    await tickRequired(user);
    await user.click(screen.getByRole('button', { name: /Continue with Google/ }));
    await screen.findByRole('alert');
    expect(consumeEmailPreferencesIntent()).toBeNull();
  });

  it('N: opening the sign-in page drops an answer an abandoned sign-up left parked', () => {
    setEmailPreferencesIntent({ region: 'europe', consent: true, path: 'google' });
    render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>
    );
    expect(consumeEmailPreferencesIntent()).toBeNull();
  });
});
