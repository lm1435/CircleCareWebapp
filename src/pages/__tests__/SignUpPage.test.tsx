import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import SignUpPage from '@/pages/SignUpPage';
import { apiClient } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { clickTwice, neverSettles, submitFormTwice } from '@/test/doubleSubmit';
import { peekPendingSignupEmail, setPendingSignupEmail } from '@/lib/pendingSignupEmail';
import { clearFirstRun, setFirstRunDraft, setFirstRunItem } from '@/lib/firstRunDraft';

// 1.4.6: the questions come first (SignUpPage.firstRun.test.tsx), then the account page (Apple / Google / "Use email
// instead" and the required 18+/Terms box), then the email form. These suites start with the questions answered, so
// the page opens on the account page; `toEmailForm` ticks the box and opens the email form.
beforeEach(() => {
  clearFirstRun();
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
  setFirstRunItem(null);
});

// Mirrors LoginPage.test.tsx mocking style: `@/lib/api` + `@/lib/supabase` are
// mocked by the global setup; here we assert the page calls authApi.signup with
// the right body (including timezone + language + termsAccepted) and routes to
// /verify-email with the email in router STATE (never in query params).

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockedPost = vi.mocked(apiClient.post);

// AuthGuard redirects with `replace`, so /login can be history entry 0 —
// `useAuthBack` reads the real `window.history.length` (not MemoryRouter's
// own stack), so these tests stub that getter directly.
function mockHistoryLength(length: number): () => void {
  const original = Object.getOwnPropertyDescriptor(window.history, 'length');
  Object.defineProperty(window.history, 'length', { configurable: true, get: () => length });
  return () => {
    if (original) Object.defineProperty(window.history, 'length', original);
  };
}

const VALID = {
  firstName: 'Pat',
  email: 'pat@example.com',
  password: 'Secret#123',
};

function renderSignUp() {
  return render(
    <MemoryRouter initialEntries={['/signup']}>
      <SignUpPage />
    </MemoryRouter>
  );
}

// Anchored regex, never an exact string: the label renders <a> children (Terms
// of Service / Privacy Policy links) via Trans, and exact accessible-name
// matches break on composed content (same gotcha as RequiredMarker labels).
function termsCheckbox() {
  return screen.getByRole('checkbox', { name: /^I am 18 or older/ });
}

function submitButton() {
  return screen.getByRole('button', { name: 'Create account' });
}

/** The account page -> the email form (the 18+/Terms box ticked). */
async function toEmailForm(user: ReturnType<typeof userEvent.setup>) {
  if (!screen.queryByTestId('signup-email-form')) {
    if (!(termsCheckbox() as HTMLInputElement).checked) await user.click(termsCheckbox());
    await user.click(screen.getByTestId('fr-account-email'));
  }
}

async function fillValidForm(
  user: ReturnType<typeof userEvent.setup>,
  overrides: Partial<typeof VALID> & { acceptTerms?: boolean } = {}
) {
  const values = {
    ...VALID,
    acceptTerms: true,
    ...overrides,
  };
  if (values.acceptTerms) await toEmailForm(user);
  // Labels carry a RequiredMarker (" * (required)") now that the fields pass
  // `required`, so match the leading label text rather than the exact string.
  // 1.4.6: no last name.
  await user.type(screen.getByLabelText(/^First Name/), values.firstName);
  await user.type(screen.getByLabelText(/^Email/), values.email);
  await user.type(screen.getByLabelText(/^Password/), values.password);
}

describe('SignUpPage', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockedPost.mockReset();
    // A successful signup parks the address; never let it leak into the next test.
    sessionStorage.clear();
    // The answered questions live in sessionStorage (1.4.6): put them back.
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    setFirstRunItem(null);
  });

  it('renders the consent checkbox UNCHECKED by default; Apple, Google and email only say what is missing', async () => {
    const user = userEvent.setup();
    renderSignUp();

    expect(termsCheckbox()).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /Continue with Apple/ }));
    expect(screen.getByTestId('signup-consent-error')).toHaveTextContent(
      'Please confirm you are 18 or older and agree to the Terms of Service and Privacy Policy.'
    );
    await user.click(screen.getByRole('button', { name: /Continue with Google/ }));
    await user.click(screen.getByTestId('fr-account-email'));
    expect(vi.mocked(supabase.auth.signInWithOAuth)).not.toHaveBeenCalled();
    expect(screen.queryByTestId('signup-email-form')).not.toBeInTheDocument();
  });

  it('once ticked the error clears and the email form opens; unticked again blocks again', async () => {
    const user = userEvent.setup();
    renderSignUp();

    await user.click(screen.getByTestId('fr-account-email'));
    expect(screen.getByTestId('signup-consent-error')).toBeInTheDocument();
    await user.click(termsCheckbox());
    expect(termsCheckbox()).toBeChecked();
    expect(screen.queryByTestId('signup-consent-error')).not.toBeInTheDocument();
    await user.click(termsCheckbox());
    await user.click(screen.getByTestId('fr-account-email'));
    expect(screen.queryByTestId('signup-email-form')).not.toBeInTheDocument();
    await user.click(termsCheckbox());
    await user.click(screen.getByTestId('fr-account-email'));
    expect(screen.getByTestId('signup-email-form')).toBeInTheDocument();
  });

  it('is keyboard operable: Space toggles the checkbox', async () => {
    const user = userEvent.setup();
    renderSignUp();

    termsCheckbox().focus();
    expect(termsCheckbox()).toHaveFocus();
    await user.keyboard(' ');
    expect(termsCheckbox()).toBeChecked();
    await user.keyboard(' ');
    expect(termsCheckbox()).not.toBeChecked();
  });

  it('is a native checkbox: pressing Enter does not submit the form', async () => {
    const user = userEvent.setup();
    renderSignUp();

    // A native <input type="checkbox"> only toggles on Space, never submits
    // its form on Enter — confirmed here by asserting no signup request ever
    // goes out.
    expect(termsCheckbox()).toHaveAttribute('type', 'checkbox');

    termsCheckbox().focus();
    await user.keyboard('{Enter}');

    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('toggles when the sentence text (not just the icon) is clicked, mirroring mobile\'s whole-row tap target', async () => {
    const user = userEvent.setup();
    renderSignUp();

    // Click on plain text within the label's sentence, not the checkbox
    // itself or one of the nested links.
    await user.click(screen.getByText(/I am 18 or older and I agree to the/));

    expect(termsCheckbox()).toBeChecked();
  });

  it('keeps the Terms of Service link functional (href intact) inside the label', () => {
    renderSignUp();

    // OAuthButtons renders its own "Terms of Service" legal caption above this
    // row, so scope the query to the consent checkbox's own <label>.
    const label = termsCheckbox().closest('label');
    expect(label).not.toBeNull();
    const termsLink = within(label as HTMLElement).getByRole('link', {
      name: 'Terms of Service',
    });
    expect(termsLink).toHaveAttribute('href');
    expect(termsLink.getAttribute('href')).not.toBe('');
  });

  it('marks the new account email as USERNAME (type stays email) and the password as new-password', async () => {
    renderSignUp();
    await toEmailForm(userEvent.setup());
    const email = document.getElementById('email');
    expect(email).toHaveAttribute('autocomplete', 'username');
    expect(email).toHaveAttribute('type', 'email');
    const passwords = Array.from(document.querySelectorAll('input[type="password"]'));
    // First run v2 (owner, locked): ONE password field, no "Confirm password".
    expect(passwords).toHaveLength(1);
    for (const p of passwords) expect(p).toHaveAttribute('autocomplete', 'new-password');
  });

  it('validates locally and never calls the API with an empty form', async () => {
    const user = userEvent.setup();
    renderSignUp();

    await toEmailForm(user);
    await user.click(submitButton());

    expect(await screen.findByText('First name is required.')).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('blocks submit on a weak password', async () => {
    const user = userEvent.setup();
    renderSignUp();

    await fillValidForm(user, { password: 'weak'});
    await user.click(submitButton());

    expect(
      await screen.findByText(
        'Password must be at least 8 characters with an uppercase letter, a lowercase letter, a number, and a special character.'
      )
    ).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('NEGATIVE: has no "Confirm password" field, and a valid form signs up without one (first run v2)', async () => {
    mockedPost.mockResolvedValueOnce({ success: true, data: { user: { id: 'u1' } } } as never);
    const user = userEvent.setup();
    renderSignUp();

    expect(screen.queryByLabelText(/^Confirm Password/i)).not.toBeInTheDocument();
    await fillValidForm(user);
    await user.click(submitButton());

    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1));
    expect(mockedPost.mock.calls[0][1]).not.toHaveProperty('confirmPassword');
  });

  // GoTrue rejects passwords over 72 UTF-8 BYTES (bcrypt's limit, not a
  // character count) — verified against the local stack: 72 chars → 200, 73
  // chars → 400, and a 72-JS-character/140-byte accented password → 400. A
  // client that admits either case is looser than the server, so signup fails
  // with an opaque upstream error after every other field already validated.
  it('blocks submit on a 73-character password (over the 72-byte server cap)', async () => {
    const user = userEvent.setup();
    renderSignUp();
    const password = 'Aa1!' + 'x'.repeat(73 - 4);
    expect(password).toHaveLength(73);

    await fillValidForm(user, { password});
    await user.click(submitButton());

    expect(await screen.findByText('Password must be 72 characters or fewer.')).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('blocks submit on a 72-character password that is over 72 UTF-8 bytes (accented)', async () => {
    const user = userEvent.setup();
    renderSignUp();
    // 'Aa1!' (4 ASCII bytes) + 68 'é' (2 bytes each) = 72 chars, 140 bytes.
    const password = 'Aa1!' + 'é'.repeat(68);
    expect(password).toHaveLength(72);

    await fillValidForm(user, { password});
    await user.click(submitButton());

    expect(await screen.findByText('Password must be 72 characters or fewer.')).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('accepts a 72-character ASCII password (exactly at the server cap)', async () => {
    mockedPost.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u1', email: VALID.email, first_name: 'Pat', last_name: 'Rivera' },
        message: 'sent',
      },
    } as never);
    const user = userEvent.setup();
    renderSignUp();
    const password = 'Aa1!' + 'x'.repeat(72 - 4);
    expect(password).toHaveLength(72);

    await fillValidForm(user, { password});
    await user.click(submitButton());

    await waitFor(() => expect(mockedPost).toHaveBeenCalled());
    expect(mockNavigate).toHaveBeenCalledWith('/verify-email', { state: { email: VALID.email } });
  });

  it('NEGATIVE: the email form has no last-name field and the body never carries last_name', async () => {
    mockedPost.mockResolvedValueOnce({ success: true, data: { user: { id: 'u1' } } } as never);
    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    expect(screen.queryByLabelText(/^Last Name/)).not.toBeInTheDocument();
    await user.click(submitButton());
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1));
    expect(mockedPost.mock.calls[0][1]).not.toHaveProperty('last_name');
  });

  it("registers an es-MX browser as language 'es', never 'en' (resolvedLanguage, not the raw tag)", async () => {
    // nonExplicitSupportedLngs keeps `i18n.language` at the RAW tag ('es-MX')
    // while the UI renders from the base 'es' bundle, so a strict
    // `i18n.language === 'es'` silently registered LatAm users as 'en'
    // (English emails + push for a user looking at a Spanish app).
    mockedPost.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u1', email: VALID.email, first_name: 'Pat', last_name: 'Rivera' },
        message: 'sent',
      },
    } as never);

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await i18n.changeLanguage('es-MX');
    try {
      // The trap this test pins: the raw tag is NOT 'es', only the resolved one is.
      expect(i18n.language).toBe('es-MX');
      expect(i18n.resolvedLanguage).toBe('es');

      await user.click(screen.getByRole('button', { name: /Create account|Crear cuenta/ }));

      await waitFor(() =>
        expect(mockedPost).toHaveBeenCalledWith(
          '/auth/signup',
          expect.objectContaining({ language: 'es' })
        )
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  // A language the registry does not ship (ja) must register as 'en': the UI
  // falls back to English, and the payload must agree with what the user sees.
  it("registers a ja browser (not shipped) as language 'en'", async () => {
    mockedPost.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u1', email: VALID.email, first_name: 'Pat', last_name: 'Rivera' },
        message: 'sent',
      },
    } as never);

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await i18n.changeLanguage('ja');
    try {
      await user.click(screen.getByRole('button', { name: /Create account|Crear cuenta/ }));
      await waitFor(() =>
        expect(mockedPost).toHaveBeenCalledWith(
          '/auth/signup',
          expect.objectContaining({ language: 'en' })
        )
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  // A registered VARIANT registers as itself (1.2.2): a fr-CA browser is 'fr-CA', not
  // its base fr and not 'en'.
  it("registers a fr-CA browser as language 'fr-CA'", async () => {
    mockedPost.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u1', email: VALID.email, first_name: 'Pat', last_name: 'Rivera' },
        message: 'sent',
      },
    } as never);

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    const submit = screen.getByRole('button', { name: /Create account|Crear cuenta/ });
    await i18n.changeLanguage('fr-CA');
    try {
      await user.click(submit);
      await waitFor(() =>
        expect(mockedPost).toHaveBeenCalledWith(
          '/auth/signup',
          expect.objectContaining({ language: 'fr-CA' })
        )
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('signs up with the full body (timezone + language + termsAccepted) and routes to /verify-email with email in state', async () => {
    mockedPost.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u1', email: VALID.email, first_name: 'Pat', last_name: 'Rivera' },
        message: 'sent',
      },
    } as never);

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/auth/signup', {
        email: VALID.email,
        password: VALID.password,
        first_name: 'Pat',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        language: 'en',
        termsAccepted: true,
        signup_source: 'web',
        signup_source_detail: {},
      })
    );
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/verify-email', {
        state: { email: VALID.email },
      })
    );
  });

  it('shows an inline "email exists" alert and does not navigate when the account is taken', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'USER_EXISTS', message: 'User already registered' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'An account with this email already exists. Please sign in instead.'
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('EMAIL_RATE_LIMIT (address already sent a code: unverified / re-submitted signup) routes to the code page, not a dead end', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'EMAIL_RATE_LIMIT', message: 'Too many attempts.' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/verify-email', {
        state: { email: VALID.email, notice: 'rateLimited' },
      })
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('our own RATE_LIMIT still stays on the form with the wait copy (not routed)', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'RATE_LIMIT', message: 'Too many requests' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('parks the address in sessionStorage on a successful signup', async () => {
    mockedPost.mockResolvedValueOnce({
      success: true,
      data: { user: { id: 'u1', email: VALID.email }, message: 'sent' },
    } as never);

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    expect(peekPendingSignupEmail()).toBeNull();
    await user.click(submitButton());

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(peekPendingSignupEmail()).toBe(VALID.email);
  });

  it('parks the address on EMAIL_RATE_LIMIT too (the account exists, a code is in the inbox)', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'EMAIL_RATE_LIMIT', message: 'Too many attempts.' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(peekPendingSignupEmail()).toBe(VALID.email);
  });

  it('does NOT park the address when signup fails', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'SIGNUP_FAILED', message: 'nope' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    await screen.findByRole('alert');
    expect(peekPendingSignupEmail()).toBeNull();
  });

  it('redirects to /verify-email (replace, parked email in state) on arrival by history when an email is parked, and renders no form', () => {
    setPendingSignupEmail(VALID.email);
    renderSignUp(); // MemoryRouter initial entry is a POP, like browser-back

    expect(mockNavigate).toHaveBeenCalledWith('/verify-email', {
      replace: true,
      state: { email: VALID.email },
    });
    expect(screen.queryByLabelText(/^First Name/)).toBeNull();
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('shows the normal page and does not redirect when nothing is parked', () => {
    renderSignUp();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('fr-account-email')).toBeInTheDocument();
  });

  it('does not redirect a deliberate in-app visit (PUSH), so a mistyped address can sign up again', async () => {
    setPendingSignupEmail(VALID.email);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<Link to="/signup">go</Link>} />
          <Route path="/signup" element={<SignUpPage />} />
        </Routes>
      </MemoryRouter>
    );
    await user.click(screen.getByRole('link', { name: 'go' }));

    expect(await screen.findByTestId('fr-account-email')).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('EMAIL_QUOTA_EXCEEDED shows the "try again in a few minutes" copy, stays on the form, parks nothing', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'EMAIL_QUOTA_EXCEEDED', message: 'quota' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We can't send a verification email right now. Please try again in a few minutes."
    );
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(peekPendingSignupEmail()).toBeNull();
  });

  it('AUTH_RATE_LIMITED shows the generic "too many requests" copy and stays on the form', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'AUTH_RATE_LIMITED', message: 'slow down' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests right now. Please try again in a moment.'
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('an unknown error code still falls back to the generic failure copy', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'SOMETHING_NEW', message: 'x' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We couldn't create your account. Please try again."
    );
  });

  it('SIGNUP_FAILED shows the neutral rejection copy (PK2+, mobile wording) and not "email exists"', async () => {
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'SIGNUP_FAILED', message: 'Unable to create account. Please try again.' },
    });

    const user = userEvent.setup();
    renderSignUp();
    await fillValidForm(user);
    await user.click(submitButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "We couldn't create your account. If you already have one, try signing in instead."
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  describe('back navigation (falls back to /welcome, 1.4.6)', () => {
    // The page's FIRST step ("Who are you caring for?") owns the leave-the-page Back; the account
    // step's Back returns to the question (SignUpPage.firstRun.test.tsx).
    beforeEach(() => clearFirstRun());
    it('navigates to /login when there is no prior history', async () => {
      const restore = mockHistoryLength(1);
      try {
        const user = userEvent.setup();
        renderSignUp();
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(mockNavigate).toHaveBeenCalledWith('/welcome');
      } finally {
        restore();
      }
    });

    it('navigates through history when history is available', async () => {
      const restore = mockHistoryLength(3);
      try {
        const user = userEvent.setup();
        renderSignUp();
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(mockNavigate).toHaveBeenCalledWith(-1);
      } finally {
        restore();
      }
    });
  });
});

// Regression — double submit (same class as the LoginPage one). /auth/signup
// sits on the 5-per-5-minutes `authRateLimit` bucket, and the second request
// 400s USER_EXISTS against the account the first one just created.
describe('SignUpPage — double-submit guard', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockedPost.mockReset();
    vi.mocked(supabase.auth.signInWithOAuth).mockClear();
  });

  it('sends exactly ONE /auth/signup when the form is submitted twice in the same tick', async () => {
    mockedPost.mockImplementation((() => neverSettles()) as never);
    const user = userEvent.setup();
    const { container } = renderSignUp();

    await fillValidForm(user);
    await submitFormTwice(container.querySelector('form') as HTMLFormElement);

    expect(mockedPost).toHaveBeenCalledTimes(1);
  });

  it('is still submittable after a validation failure (the guard releases, it does not latch)', async () => {
    const user = userEvent.setup();
    const { container } = renderSignUp();
    await toEmailForm(user);

    // Empty form: Zod fails and the handler returns before isSubmitting is set.
    await submitFormTwice(container.querySelector('form') as HTMLFormElement);
    expect(mockedPost).not.toHaveBeenCalled();

    mockedPost.mockImplementation((() => neverSettles()) as never);
    await fillValidForm(user);
    await user.click(submitButton());

    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1));
  });

  it('starts exactly ONE OAuth handshake when a provider button is pressed twice in the same tick', async () => {
    const signInWithOAuth = vi.mocked(supabase.auth.signInWithOAuth);
    signInWithOAuth.mockImplementation((() => neverSettles()) as never);
    const user = userEvent.setup();
    renderSignUp();

    // The consent checkbox gates OAuth on this page: tick it first.
    await user.click(termsCheckbox());
    await clickTwice(screen.getByRole('button', { name: /Continue with Google/ }));

    expect(signInWithOAuth).toHaveBeenCalledTimes(1);
  });
});
