import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import SignUpPage from '@/pages/SignUpPage';
import LoginPage from '@/pages/LoginPage';
import { clearFirstRun, setFirstRunDraft } from '@/lib/firstRunDraft';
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

// Sign-up marketing-email consent box (1.4.4). Europe only; never pre-ticked; gates nothing.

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

const box = (): HTMLElement => screen.getByRole('checkbox', { name: 'Send me tips on using CircleCare and news about Premium.' });
const queryBox = (): HTMLElement | null =>
  screen.queryByRole('checkbox', { name: 'Send me tips on using CircleCare and news about Premium.' });

function renderSignUp(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={['/signup']}>
      <SignUpPage />
    </MemoryRouter>
  );
}

async function createAccount(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(screen.getByLabelText(/^First Name/), 'Pat');
  await user.type(screen.getByLabelText(/^Last Name/), 'Rivera');
  await user.type(screen.getByLabelText(/^Email/), 'pat@example.com');
  await user.type(screen.getByLabelText(/^Password/), 'Secret#123');
  await user.click(screen.getByRole('checkbox', { name: /^I am 18 or older/ }));
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
}

let shownSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clearFirstRun();
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
  clearPendingInviteCode();
  mockNavigate.mockReset();
  post.mockReset();
  put.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  clearEmailPreferences();
  __resetAnalyticsConsentCache();
  shownSpy = vi.spyOn(Analytics, 'marketingConsentShown').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the box on the sign-up page', () => {
  it('P: in Europe it renders ONE real checkbox, unticked, above the create-account buttons', () => {
    europe();
    renderSignUp();
    expect(box()).toHaveAttribute('type', 'checkbox');
    expect(box()).not.toBeChecked();
    expect(box()).not.toHaveAttribute('aria-required', 'true');
    expect(screen.getAllByRole('checkbox', { name: /Send me tips/ })).toHaveLength(1);
    const google = screen.getByRole('button', { name: /Continue with Google/ });
    expect(box().compareDocumentPosition(google) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(box().compareDocumentPosition(screen.getByRole('button', { name: 'Create account' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('P: it is keyboard operable, and ticking it gates nothing', async () => {
    europe();
    const user = userEvent.setup();
    renderSignUp();
    box().focus();
    await user.keyboard(' ');
    expect(box()).toBeChecked();
    await user.keyboard(' ');
    expect(box()).not.toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /^I am 18 or older/ }));
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
  });

  it('P: on the invited path (a parked invite code) it renders unticked and reports path invited', () => {
    europe();
    setPendingInviteCode('ABCD1234');
    renderSignUp();
    expect(box()).not.toBeChecked();
    expect(shownSpy).toHaveBeenCalledWith('invited');
  });

  it('P: shown fires once per visit with path email', () => {
    europe();
    const { rerender } = renderSignUp();
    rerender(
      <MemoryRouter initialEntries={['/signup']}>
        <SignUpPage />
      </MemoryRouter>
    );
    expect(shownSpy).toHaveBeenCalledTimes(1);
    expect(shownSpy).toHaveBeenCalledWith('email');
  });

  it('N: outside Europe nothing renders and nothing is reported', () => {
    usa();
    renderSignUp();
    expect(queryBox()).toBeNull();
    expect(screen.queryByTestId('marketing-consent')).toBeNull();
    expect(shownSpy).not.toHaveBeenCalled();
  });

  it('N: the sign-in page never shows it, even in Europe', () => {
    europe();
    render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>
    );
    expect(queryBox()).toBeNull();
    expect(shownSpy).not.toHaveBeenCalled();
  });
});

describe('saving the answer', () => {
  it('P: Europe, ticked: email sign-up queues consent true, sent once the account signs in', async () => {
    europe();
    post.mockResolvedValue(SIGNUP_OK as never);
    put.mockResolvedValue({ data: { signup_region: 'europe', marketing_consent: true } } as never);
    const user = userEvent.setup();
    renderSignUp();
    await user.click(box());
    await createAccount(user);
    // Nothing is sent before the account is authenticated (no session yet at /verify-email).
    expect(put).not.toHaveBeenCalled();
    await act(async () => flushEmailPreferences('new-user-1'));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith('/users/me/email-preferences', { signup_region: 'europe', marketing_consent: true });
  });

  it('P: Europe, left unticked: sends europe / false', async () => {
    europe();
    post.mockResolvedValue(SIGNUP_OK as never);
    put.mockResolvedValue({ data: {} } as never);
    const user = userEvent.setup();
    renderSignUp();
    await createAccount(user);
    await act(async () => flushEmailPreferences('new-user-1'));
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
    europe();
    post.mockRejectedValue({ response: { status: 409, data: { error: { code: 'USER_EXISTS' } } } });
    const user = userEvent.setup();
    renderSignUp();
    await user.click(box());
    await user.type(screen.getByLabelText(/^First Name/), 'Pat');
    await user.type(screen.getByLabelText(/^Last Name/), 'Rivera');
    await user.type(screen.getByLabelText(/^Email/), 'pat@example.com');
    await user.type(screen.getByLabelText(/^Password/), 'Secret#123');
    await user.click(screen.getByRole('checkbox', { name: /^I am 18 or older/ }));
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByRole('alert');
    await act(async () => flushEmailPreferences('new-user-1'));
    expect(put).not.toHaveBeenCalled();
  });

  it('P: Apple/Google park the answer before the redirect (path = provider), nothing is sent from the page', async () => {
    europe();
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({ data: {}, error: null } as never);
    const user = userEvent.setup();
    renderSignUp();
    await user.click(box());
    await user.click(screen.getByRole('checkbox', { name: /^I am 18 or older/ }));
    await user.click(screen.getByRole('button', { name: /Continue with Apple/ }));
    await waitFor(() => expect(supabase.auth.signInWithOAuth).toHaveBeenCalled());
    expect(put).not.toHaveBeenCalled();
    expect(consumeEmailPreferencesIntent()).toEqual({ region: 'europe', consent: true, path: 'apple' });
  });

  it('N: an OAuth handshake that fails before the redirect un-parks the answer', async () => {
    europe();
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({ data: {}, error: new Error('x') } as never);
    const user = userEvent.setup();
    renderSignUp();
    await user.click(screen.getByRole('checkbox', { name: /^I am 18 or older/ }));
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
