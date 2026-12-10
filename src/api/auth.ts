import { apiClient } from '@/lib/api';
import { getSignupAttribution } from '@/lib/signupAttribution';
import type { SupportedLanguage } from '@/i18n/locales';

// PORT of mobile/src/api/auth.ts adapted for the web cookie-mode contract
// (backend/src/routes/auth.ts):
// - The apiClient request interceptor adds `X-Session-Mode: cookie` +
//   `withCredentials` to every /auth/* call, so the backend sets/rotates the
//   refresh token as an httpOnly cookie and OMITS it from response bodies for
//   login / refresh / oauth-session.
// - verify-otp is the one endpoint that still returns a refresh_token in the
//   body (no cookie mode on that route). Web immediately exchanges that
//   session via oauthSession() and discards the refresh token — it must NEVER
//   be persisted anywhere JS-readable.

export interface AuthSession {
  access_token: string;
  /** Unix seconds. May be absent on oauth-session when the JWT exp can't be decoded. */
  expires_at?: number;
}

export interface AuthUser {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
}

export interface SessionEnvelope {
  success: boolean;
  data: {
    session: AuthSession;
    user: AuthUser;
    /**
     * oauth-session only: whether this provider sign-in CREATED the account
     * (backend utils/authUserNewness.ts). OPTIONAL on purpose — login omits it,
     * and so does a backend that predates the field. Anything but `true` must
     * be read as a RETURNING user (see AuthCallbackPage).
     */
    is_new_user?: boolean;
  };
}

/** verify-otp responds in body mode — session includes a refresh_token (see header note). */
export interface VerifyOtpEnvelope {
  success: boolean;
  data: {
    session: AuthSession & { refresh_token: string };
    user: AuthUser;
  };
}

export interface MessageEnvelope {
  success: boolean;
  data: { message: string };
}

/**
 * /auth/session-established response. `skipped` is the common case: the
 * endpoint short-circuits once the account's language is determined and the
 * welcome email has gone, so only the very first call reports the rest.
 */
export interface SessionEstablishedEnvelope {
  success: boolean;
  data: {
    skipped: boolean;
    language?: SupportedLanguage;
    welcomeSent?: boolean;
  };
}

/** Error envelope shape rejected by the apiClient response interceptor. */
export interface ApiErrorEnvelope {
  success: false;
  error: {
    code?: string;
    message?: string;
    /** EMAIL_NOT_VERIFIED (403) extras */
    requiresVerification?: boolean;
    email?: string;
  };
}

/** Safely extract the `{ code, email, ... }` error payload from a rejected API call. */
export function getApiError(err: unknown): ApiErrorEnvelope['error'] | undefined {
  if (typeof err === 'object' && err !== null && 'error' in err) {
    const candidate = (err as { error?: unknown }).error;
    if (typeof candidate === 'object' && candidate !== null) {
      return candidate as ApiErrorEnvelope['error'];
    }
  }
  return undefined;
}

export interface LoginData {
  email: string;
  password: string;
}

export interface SignUpData {
  email: string;
  password: string;
  first_name: string;
  /** Optional since 1.4.6 (not asked at sign-up; backend `last_name` optional). Omitted when blank. */
  last_name?: string;
  /** IANA timezone (e.g. America/New_York). Defaults backend-side when omitted. */
  timezone?: string;
  /** UI language for the verification email — a registry locale code. */
  language?: string;
  /**
   * Explicit ToS/Privacy consent from the required signup checkbox. The form
   * cannot submit unchecked, so this is always `true` — typed as the literal
   * so a `false` can never be sent (the backend 400s TERMS_NOT_ACCEPTED on
   * present-but-false).
   */
  termsAccepted: true;
  /**
   * 1.4.6: the European health-data consent box was shown AND ticked. Sent ONLY then; outside Europe the key is
   * absent. Never false (contract decision 3).
   */
  healthDataConsent?: true;
}

/** /auth/signup creates the user + sends an OTP email — returns NO session. */
export interface SignUpEnvelope {
  success: boolean;
  data: {
    user: AuthUser;
    message: string;
  };
}

export interface OAuthSessionData {
  access_token: string;
  refresh_token: string;
  /**
   * Relayed signup consent for OAuth SIGNUPS only: SignUpPage gates its OAuth
   * buttons on the consent checkbox and parks acceptance in sessionStorage
   * across the provider redirect (lib/pendingTermsConsent.ts); the callback
   * sends it here so the backend can record users.terms_accepted_at. Omitted
   * for OAuth logins from LoginPage (returning users aren't signing up).
   */
  termsAccepted?: true;
  /** 1.4.6: European health-data consent, relayed from the sign-up page like `termsAccepted`. Never false. */
  healthDataConsent?: true;
}

export interface VerifyOtpData {
  email: string;
  otp: string;
}

export interface ResendOtpData {
  email: string;
}

export interface ForgotPasswordData {
  email: string;
}

export interface ResetPasswordData {
  email: string;
  otp: string;
  new_password: string;
}

export const authApi = {
  /**
   * Create an email/password account. Sends a 6-digit OTP to the email and
   * returns NO session — the caller routes to /verify-email to finish sign-up.
   */
  signup: async (data: SignUpData): Promise<SignUpEnvelope> => {
    return (await apiClient.post('/auth/signup', {
      ...data,
      ...getSignupAttribution(),
    })) as unknown as SignUpEnvelope;
  },

  /** Cookie mode: Set-Cookie cc_refresh (httpOnly); body has NO refresh_token. */
  login: async (data: LoginData): Promise<SessionEnvelope> => {
    return (await apiClient.post('/auth/login', data)) as unknown as SessionEnvelope;
  },

  /**
   * Exchange OAuth-broker (or verify-otp) tokens for a cookie session.
   * The refresh token passed here is discarded client-side afterwards.
   */
  oauthSession: async (data: OAuthSessionData): Promise<SessionEnvelope> => {
    // Fill-only + 7-day guarded backend-side, so sending on every exchange is safe.
    return (await apiClient.post('/auth/oauth-session', {
      ...data,
      ...getSignupAttribution(),
    })) as unknown as SessionEnvelope;
  },

  /**
   * Report the browser locale at the first authenticated moment the backend
   * owns, so a brand-new account's welcome email is sent in that language
   * (OAuth signups carry no locale claim, so the backend cannot infer it).
   * Requires a session — call it only once the access token is in place.
   *
   * Safe to call on every sign-in: the endpoint short-circuits once the
   * language is determined and the welcome email has gone.
   */
  sessionEstablished: async (language: SupportedLanguage): Promise<SessionEstablishedEnvelope> => {
    return (await apiClient.post('/auth/session-established', {
      language,
    })) as unknown as SessionEstablishedEnvelope;
  },

  /**
   * 1.4.6: an account created from the LOGIN page (Apple / Google) ticks the 18+/Terms box, and in Europe the
   * health-data box, on the signed-in first run. Fill-only on the backend (an existing timestamp is never moved).
   * The health consent rides along only when it was given (never false). Mobile twin: authApi.acceptTerms.
   */
  acceptTerms: async (opts?: { healthDataConsent?: boolean }): Promise<{ success: boolean }> => {
    return (await apiClient.post(
      '/auth/accept-terms',
      opts?.healthDataConsent === true ? { healthDataConsent: true } : {}
    )) as unknown as { success: boolean };
  },

  /** Clears the httpOnly cookie. Idempotent — always 200, safe unauthenticated. */
  logout: async (): Promise<{ success: boolean }> => {
    return (await apiClient.post('/auth/logout', {})) as unknown as { success: boolean };
  },

  verifyOtp: async (data: VerifyOtpData): Promise<VerifyOtpEnvelope> => {
    return (await apiClient.post('/auth/verify-otp', data)) as unknown as VerifyOtpEnvelope;
  },

  resendOtp: async (data: ResendOtpData): Promise<MessageEnvelope> => {
    return (await apiClient.post('/auth/resend-otp', data)) as unknown as MessageEnvelope;
  },

  /** Always succeeds (no account enumeration) — sends a 6-digit recovery OTP. */
  forgotPassword: async (data: ForgotPasswordData): Promise<MessageEnvelope> => {
    return (await apiClient.post('/auth/forgot-password', data)) as unknown as MessageEnvelope;
  },

  /** `{ email, otp, new_password }` — does NOT sign the user in; redirect to login. */
  resetPassword: async (data: ResetPasswordData): Promise<MessageEnvelope> => {
    return (await apiClient.post('/auth/reset-password', data)) as unknown as MessageEnvelope;
  },
};
