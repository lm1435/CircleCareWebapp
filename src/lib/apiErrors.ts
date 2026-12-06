// Shared API error classification for the web companion.
//
// The apiClient response interceptor (src/lib/api.ts) rejects with the backend
// envelope (`{ success: false, error: { code, message } }`), NOT an AxiosError:
//   - 402 Payment Required → `error.response.data` (envelope) — purchase flow is
//     mobile-only, so the web caller shows "open the app to upgrade".
//   - 403 / other failures → `error.response.data` (envelope) via the final
//     `Promise.reject(error.response?.data || error)`.
// So every write hook can classify a rejection by reading `err.error.code`.
//
// This generalizes the `isPermissionDeniedError` helper that originally lived in
// src/api/medicationConfirmations.ts so all write hooks classify 402/403 the
// same way and can distinguish "subscription required" (open app to upgrade)
// from "no permission" (view/read-only).

interface ApiErrorEnvelope {
  success?: boolean;
  error?: { code?: string; message?: string; details?: unknown };
}

/**
 * 402 Payment Required codes — the user must upgrade to perform this write.
 * Web cannot transact (RevenueCat is mobile-SDK-only), so the caller shows an
 * "open the CircleCare app to upgrade" affordance.
 */
export const SUBSCRIPTION_ERROR_CODES = new Set(['SUBSCRIPTION_REQUIRED', 'PAYMENT_REQUIRED']);

/**
 * 403 Forbidden codes — the user does not have edit permission on this circle.
 * The caller shows a "you don't have permission" toast and refetches circle
 * flags via `invalidateCircleAccessFlags`.
 *
 * THESE ARE THE CODES THE SERVER SENDS, NOT PLAUSIBLE NAMES FOR THEM. The
 * backend's entire 403 access vocabulary is three strings (verified by
 * `grep -rhoE "code: '[A-Z_]+'" backend/src/routes backend/src/middleware`):
 *
 *   VIEW_ONLY          membership-level view-only seat — `rejectIfViewOnlySeat`
 *                      and friends. No purchase by this member lifts it; only
 *                      the owner handing them a full seat does.
 *   FORBIDDEN          not a member of the circle at all, or not the resource's
 *                      owner/uploader.
 *   READ_ONLY_MEMBER   the FROZEN-circle refusal: a free-tier owner's
 *                      NON-SELECTED circle, where `view_only` is false and
 *                      `can_edit` is false. Emitted from exactly three places —
 *                      `backend/src/routes/documents.ts:673` and
 *                      `backend/src/routes/upload.ts:328` / `:487`.
 *
 * `READ_ONLY_MEMBER` MATTERS MORE THAN ITS ONE CALL SITE SUGGESTS.
 * `documents.ts` was widened so a frozen circle's member is now refused on
 * document upload / rename / delete — writes that used to succeed. Because
 * every write hook classifies through `isPermissionDeniedError` /
 * `isAccessDeniedError`, a code missing from this set does not fail loudly: it
 * falls to the caller's generic branch, which shows "couldn't save" (wrong —
 * nothing was wrong with the save) AND skips the flag refetch, so both gating
 * caches stay stale and the Edit / Delete / Upload affordances keep being
 * offered on a circle the server refuses every write on.
 *
 * `READ_ONLY` (no `_MEMBER`) WAS A PHANTOM AND HAS BEEN DROPPED. No backend
 * revision ever emitted it: `git log --all -S'READ_ONLY' -- src` over
 * `backend/` finds the single commit that introduced `READ_ONLY_MEMBER`, and no
 * commit's tree contains a bare `READ_ONLY` under `backend/src`. It was a
 * guessed name that happened to describe this exact frozen-circle case while
 * matching nothing that arrives. Pinned by
 * `src/lib/__tests__/apiErrors.test.ts` ("the backend 403 vocabulary, exactly")
 * so the set cannot drift back to names nobody sends.
 */
export const ACCESS_ERROR_CODES = new Set(['VIEW_ONLY', 'FORBIDDEN', 'READ_ONLY_MEMBER']);

/**
 * 413 Payload Too Large codes — the PREMIUM circle has hit its hard storage cap
 * (1GB) and no upgrade can lift it (unlike the free-tier 402 path). The caller
 * shows "storage full", NOT "open the app to upgrade". Backend emits this from
 * the documents upload route (backend/src/routes/documents.ts) once a premium
 * circle exceeds PREMIUM_STORAGE_BYTES.
 */
export const STORAGE_FULL_ERROR_CODES = new Set(['STORAGE_LIMIT_EXCEEDED']);

/**
 * Union of all 402/403 access-rejection codes from `requireCircleEditAccess`
 * and friends. Kept verbatim from the original medicationConfirmations helper
 * so nothing that imported it changes behavior.
 */
export const PERMISSION_ERROR_CODES = new Set([
  ...SUBSCRIPTION_ERROR_CODES,
  ...ACCESS_ERROR_CODES,
]);

/** Extract the backend error code from an apiClient rejection, if present. */
function errorCode(err: unknown): string | undefined {
  const code = (err as ApiErrorEnvelope | null)?.error?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * True when the rejection is any 402/403 access rejection — the caller cannot
 * perform this write. Prefer `isSubscriptionRequiredError` /
 * `isAccessDeniedError` when the UI needs to distinguish the two.
 */
export function isPermissionDeniedError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && PERMISSION_ERROR_CODES.has(code);
}

/**
 * True for the PK5 409 `EMERGENCY_INFO_CHANGED` refusal: another caregiver changed
 * the section being saved. `fields` are the conflicting top-level field names.
 */
export function getEmergencyInfoConflict(err: unknown): { fields: string[] } | null {
  if (errorCode(err) !== 'EMERGENCY_INFO_CHANGED') return null;
  const details = (err as ApiErrorEnvelope).error?.details as { fields?: unknown } | undefined;
  const fields = Array.isArray(details?.fields)
    ? details.fields.filter((f): f is string => typeof f === 'string')
    : [];
  return { fields };
}

/**
 * True for a 402 `SUBSCRIPTION_REQUIRED` / `PAYMENT_REQUIRED` rejection — the
 * write is premium-gated and the user must upgrade. Web shows "open the app to
 * upgrade" (no web purchase flow).
 */
export function isSubscriptionRequiredError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && SUBSCRIPTION_ERROR_CODES.has(code);
}

/**
 * PAYWALL MOMENTS ARE NOT ERRORS (1.4.2). A 402 SUBSCRIPTION_REQUIRED (invite cap, make manager,
 * shifts, a free circle's storage, the email digest...) is the server saying "this needs Premium";
 * the hooks answer it with the upgrade prompt. Counting it as `error_occurred` put paywall hits in
 * the admin digest's ERRORS. The rejection callers receive is the UNWRAPPED body (no HTTP status),
 * so `lib/api.ts` marks the 402 body and the hooks skip `error_occurred` for a marked one. A 403
 * SUBSCRIPTION_REQUIRED (a lapsed, read-only circle) is NOT marked and still reports.
 * A WeakSet: nothing a handler reads changes. Mobile twin: mobile/src/utils/paywallRefusal.ts.
 */
const paywallRefusals = new WeakSet<object>();

/** Called by the API client for a 402 response. Only SUBSCRIPTION_REQUIRED bodies are marked. */
export function markPaywallRefusal(rejected: unknown): void {
  try {
    if (rejected !== null && typeof rejected === 'object' && errorCode(rejected) === 'SUBSCRIPTION_REQUIRED') {
      paywallRefusals.add(rejected);
    }
  } catch {
    // Bookkeeping only: never change what the caller receives.
  }
}

/** True for a 402 SUBSCRIPTION_REQUIRED rejection the API client saw. Never throws. */
export function isPaywallRefusal(err: unknown): boolean {
  return err !== null && typeof err === 'object' && paywallRefusals.has(err);
}

/**
 * A write the client backstop refused because the browser is offline (code OFFLINE, nothing was
 * sent, the person already got the "You're offline" copy). Never throws.
 */
export function isOfflineRejection(err: unknown): boolean {
  return errorCode(err) === 'OFFLINE';
}

/**
 * True when the request got NO answer at all: an axios error without a response (offline, DNS, CORS
 * preflight, a dropped connection, ERR_NETWORK, ERR_REQUEST_UNKNOWN-style codes), a timeout, or the
 * fetch-level phrasings the browsers and supabase-js use. 1.4.3 audit R1.
 */
export function isNoResponseFailure(err: unknown): boolean {
  try {
    const code = classifyFailureCode(err);
    if (code === 'network_error' || code === 'timeout') return true;
    if (err === null || typeof err !== 'object') return false;
    const e = err as { isAxiosError?: unknown; response?: unknown; name?: unknown; message?: unknown };
    if (e.isAxiosError === true && !e.response) return true;
    if (e.name === 'AuthRetryableFetchError') return true;
    const message = typeof e.message === 'string' ? e.message.toLowerCase() : '';
    return /failed to fetch|load failed|networkerror when attempting to fetch/.test(message);
  } catch {
    return false;
  }
}

/**
 * The `error` property of `login_failed` / `signup_failed`: the backend's own code when there is one,
 * `network_error` / `timeout` when nothing answered (so the digest does not count a dropped connection
 * as a login bug), else the stable fallback. Never a message.
 */
export function authFailureCode(err: unknown, backendCode: string | undefined, fallback: string): string {
  if (backendCode) return backendCode;
  if (!isNoResponseFailure(err)) return fallback;
  return classifyFailureCode(err) === 'timeout' ? 'timeout' : 'network_error';
}

/**
 * True when a failed write must NOT fire `error_occurred` (1.4.3 audit item 10): a paywall moment
 * (402) or an offline refusal. The shared web `onError` hooks gate on this.
 */
export function isUnreportedFailure(err: unknown): boolean {
  return isPaywallRefusal(err) || isOfflineRejection(err);
}

/**
 * True for a 403 view-only / read-only rejection — the user lacks edit
 * permission on this circle. Web shows "no permission" and refetches flags.
 */
export function isAccessDeniedError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && ACCESS_ERROR_CODES.has(code);
}

/**
 * True for the FROZEN-CIRCLE refusal specifically — a free-tier owner's
 * non-selected circle, where `view_only` is false and `can_edit` is false.
 *
 * A NARROWER TEST THAN `isAccessDeniedError`, AND WHY IT HAS TO EXIST. The
 * three codes in `ACCESS_ERROR_CODES` share exactly one property: the caller
 * cannot buy their way past them. That is a fact about what the CLIENT should
 * not offer next (no paywall), not about the REMEDY — and any surface that
 * words its message in terms of the remedy has to tell them apart. "Ask the
 * circle owner for full access" is right for `VIEW_ONLY` (a seat) and wrong
 * for `READ_ONLY_MEMBER`, which no seat change fixes: the circle is frozen
 * until a subscription covers it.
 *
 * Use it AFTER `isAccessDeniedError` has decided nothing may be sold, never
 * instead of it.
 */
export function isFrozenCircleError(err: unknown): boolean {
  return errorCode(err) === 'READ_ONLY_MEMBER';
}

// ---------------------------------------------------------------------------
// Invite caregiver-cap detail (402 SUBSCRIPTION_REQUIRED on the invite paths)
// ---------------------------------------------------------------------------
// Both POST /circles/:circleId/invites and POST /invites/:inviteId/resend
// reject a free-tier circle with 402 SUBSCRIPTION_REQUIRED, but the reason
// splits in two and the UI must NOT treat them alike:
//   - `members_full`         — every caregiver seat is taken by a real member.
//                              Nothing to free; the only way forward is Premium.
//   - `pending_invite_seat`  — a still-pending invite to somebody ELSE is
//                              holding the last seat. Cancelling that invite
//                              frees it, so a paywall is the wrong message.
// `error.details` is ADDITIVE and OPTIONAL: a web build can reach a backend
// that predates it, so a missing/unrecognized payload must fall back to the
// original upgrade prompt.

/** Why a free-tier invite/resend was refused. */
export type InviteCapReason = 'pending_invite_seat' | 'members_full';

/** The pending invite occupying the last free caregiver seat. */
export interface BlockingInvite {
  id: string;
  /** null when the seat is held by a shared-link invite (1.4.3). */
  invited_email: string | null;
}

export interface InviteCapDetails {
  reason: InviteCapReason;
  active_caregivers?: number;
  caregiver_limit?: number;
  /** null when `reason` is `members_full` — nothing is blocking, the seats are used. */
  blocking_invite?: BlockingInvite | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Parse the optional `error.details` payload off a 402 invite rejection.
 * Returns null when this is not a subscription rejection, when `details` is
 * absent (older backend), or when `reason` is not one we understand — every one
 * of those cases must behave exactly like the pre-`details` upgrade prompt.
 */
export function getInviteCapDetails(err: unknown): InviteCapDetails | null {
  if (!isSubscriptionRequiredError(err)) return null;
  const details = (err as ApiErrorEnvelope | null)?.error?.details;
  if (!isRecord(details)) return null;
  const reason = details.reason;
  if (reason !== 'pending_invite_seat' && reason !== 'members_full') return null;

  const blocking = isRecord(details.blocking_invite) ? details.blocking_invite : null;
  return {
    reason,
    active_caregivers:
      typeof details.active_caregivers === 'number' ? details.active_caregivers : undefined,
    caregiver_limit:
      typeof details.caregiver_limit === 'number' ? details.caregiver_limit : undefined,
    blocking_invite:
      blocking != null &&
      typeof blocking.id === 'string' &&
      (typeof blocking.invited_email === 'string' || blocking.invited_email === null)
        ? { id: blocking.id, invited_email: blocking.invited_email }
        : null,
  };
}

/**
 * Non-null when the free caregiver seat is held by a PENDING invite the user
 * can cancel (`reason === 'pending_invite_seat'`) — i.e. "you already used your
 * invite", not "you hit the cap". `email` is null when the backend did not name
 * the blocking invite, so callers still have a message to show.
 *
 * Every other 402 (including a `details`-less one from an older backend)
 * returns null and stays on the upgrade path.
 */
export function getPendingInviteSeat(
  err: unknown
): { email: string | null; link: boolean } | null {
  const details = getInviteCapDetails(err);
  if (details === null || details.reason !== 'pending_invite_seat') return null;
  const email = details.blocking_invite?.invited_email;
  return {
    email: typeof email === 'string' && email.trim().length > 0 ? email : null,
    // 1.4.3: the seat is held by a SHARED LINK (a named invite with no
    // address) -- say so, rather than the unnamed "another pending invite".
    link: details.blocking_invite != null && details.blocking_invite.invited_email === null,
  };
}

/**
 * 409 Conflict codes from the medication write paths
 * (backend/src/routes/calendarEvents.ts + medication confirm):
 *   - `DOSE_ALREADY_LOGGED` — a PATCH tried to change the time of a confirmed
 *     child dose; edit history is immutable, so the time can't move.
 *   - `MEDICATION_DISCONTINUED` — a confirm targeted an inactive medication;
 *     it must be reactivated before doses can be logged.
 *   - `OCCURRENCE_REMOVED` — a confirm / note targeted a single dose that was
 *     removed from the schedule; it can never be logged.
 * All are state conflicts, not failures — the caller shows a specific message
 * instead of the generic "try again" retry copy.
 */
export const CONFLICT_ERROR_CODES = new Set([
  'DOSE_ALREADY_LOGGED',
  'MEDICATION_DISCONTINUED',
  'OCCURRENCE_REMOVED',
]);

/**
 * True for any 409 medication-state conflict. Prefer the specific helpers when
 * the UI needs to distinguish the two messages.
 */
export function isMedicationConflictError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && CONFLICT_ERROR_CODES.has(code);
}

/**
 * True for a 409 `DOSE_ALREADY_LOGGED` rejection — an edit tried to change the
 * time of a dose that was already confirmed. The caller explains that a logged
 * dose's time can't be changed (mobile parity).
 */
export function isDoseAlreadyLoggedError(err: unknown): boolean {
  return errorCode(err) === 'DOSE_ALREADY_LOGGED';
}

/**
 * True for a 409 `MEDICATION_DISCONTINUED` rejection — a confirm targeted an
 * inactive (discontinued) medication. The caller points at reactivation instead
 * of offering a retry that can never succeed.
 */
export function isMedicationDiscontinuedError(err: unknown): boolean {
  return errorCode(err) === 'MEDICATION_DISCONTINUED';
}

/**
 * True for a 409 `OCCURRENCE_REMOVED` rejection — a confirm or note targeted a
 * single dose that was removed from the schedule. Not retryable.
 */
export function isOccurrenceRemovedError(err: unknown): boolean {
  return errorCode(err) === 'OCCURRENCE_REMOVED';
}

/**
 * 400 `INVALID_OCCURRENCE_DATE` — the `scheduled_date` posted alongside a
 * series root is not an occurrence of that series
 * (`backend/src/routes/calendarEvents.ts`, the complete route's on-pattern
 * check). Emitted only after the row was drawn, so it is a STALE-SNAPSHOT
 * condition, not user error: another member shortening `recurrence_end_date` or
 * editing the pattern while this tab holds its 60s-stale calendar is enough.
 *
 * It has to be distinguished from a generic failure because the request can
 * never succeed — retrying re-posts the same off-pattern date — so the caller
 * must say what happened and refetch, not offer "try again".
 */
export function isInvalidOccurrenceDateError(err: unknown): boolean {
  return errorCode(err) === 'INVALID_OCCURRENCE_DATE';
}

/**
 * 400 `RECURRENCE_DAYS_EXCLUDE_START` — a PATCH set `recurrence_days` on a
 * weekly series without the weekday of its (post-edit) start date. The backend
 * refuses it because an off-pattern anchor makes the WHOLE series invisible and
 * inert in the reminder crons. The event form locks that weekday's chip, so this
 * should be unreachable from the UI; it still gets its own copy rather than a
 * "try again" that can never succeed.
 */
export function isRecurrenceDaysExcludeStartError(err: unknown): boolean {
  return errorCode(err) === 'RECURRENCE_DAYS_EXCLUDE_START';
}

/**
 * 404 `NOT_FOUND` — the addressed row is gone. Same shape as the above: the
 * client is holding a snapshot of something another member has deleted, so the
 * answer is "it no longer exists" plus a refetch, never a retry.
 */
export function isNotFoundError(err: unknown): boolean {
  return errorCode(err) === 'NOT_FOUND';
}

/**
 * Providers (doctors), docs/plans/notes-by-doctor.md + PROVIDERS_API_CONTRACT.md.
 * All are state conflicts or limits the user can act on, never "try again":
 *
 *  - 400 `PROVIDER_LIMIT_REACHED` — a circle holds at most 50 active doctors.
 *  - 409 `PROVIDER_CONFLICT`      — a concurrent caregiver change collided on the
 *                                    one-primary rule: reload, then retry.
 *  - `PROVIDER_ARCHIVED`          — 409 editing a removed doctor, or 400 linking an
 *                                    appointment to one.
 *  - 400 `PROVIDER_NOT_FOUND`     — the linked doctor id is unknown / another circle's.
 *  - 400 `PROVIDER_NOT_ALLOWED`   — only appointments take a doctor.
 */
export function isProviderLimitReachedError(err: unknown): boolean {
  return errorCode(err) === 'PROVIDER_LIMIT_REACHED';
}

export function isProviderConflictError(err: unknown): boolean {
  return errorCode(err) === 'PROVIDER_CONFLICT';
}

export function isProviderArchivedError(err: unknown): boolean {
  return errorCode(err) === 'PROVIDER_ARCHIVED';
}

export function isProviderNotFoundError(err: unknown): boolean {
  return errorCode(err) === 'PROVIDER_NOT_FOUND';
}

export function isProviderNotAllowedError(err: unknown): boolean {
  return errorCode(err) === 'PROVIDER_NOT_ALLOWED';
}

/**
 * 400 `INVALID_MESSAGE` — the AI chat route's prompt-injection detector
 * refused the message (`backend/src/routes/ai.ts`, `detectPromptInjection`).
 * Terminal for that exact text: sending it again produces the same 400, so the
 * assistant must ask for a rephrase rather than offering a retry.
 */
export function isInvalidMessageError(err: unknown): boolean {
  return errorCode(err) === 'INVALID_MESSAGE';
}

/**
 * 429 Too Many Requests codes — the express rate limiters
 * (backend/src/middleware/rateLimit.ts) all reject with `RATE_LIMIT`; the
 * alternates are kept defensively for per-route limiters. E.g. the GDPR data
 * export allows 5 downloads/day — the caller shows "try again tomorrow"
 * rather than a generic failure.
 */
export const RATE_LIMIT_ERROR_CODES = new Set(['RATE_LIMIT', 'RATE_LIMITED', 'TOO_MANY_REQUESTS']);

/**
 * True for the backend's `EMAIL_RATE_LIMIT` (429): Supabase's own per-address
 * send cooldown on /signup and /resend-otp — NOT our limiter (that is
 * `RATE_LIMIT`, see `isRateLimitError`). It means a code was sent to that address
 * a moment ago, so the right move is "go enter it", not "try again".
 */
export function isEmailRateLimitError(err: unknown): boolean {
  return errorCode(err) === 'EMAIL_RATE_LIMIT';
}

/**
 * True for the backend's `EMAIL_QUOTA_EXCEEDED` (429, signup): the project-wide
 * hourly outbound-email quota is spent. No verification code was sent and
 * nothing the user did caused it, so the copy says "try again in a few minutes".
 * Deliberately NOT in RATE_LIMIT_ERROR_CODES — that set drives the generic
 * "too many attempts" copy on every surface.
 */
export function isEmailQuotaExceededError(err: unknown): boolean {
  return errorCode(err) === 'EMAIL_QUOTA_EXCEEDED';
}

/**
 * True for the backend's `AUTH_RATE_LIMITED` (429, signup AND login): the
 * generic auth rate limit. Kept out of RATE_LIMIT_ERROR_CODES so only the auth
 * pages that opt in show its own copy; other surfaces are unchanged.
 */
export function isAuthRateLimitedError(err: unknown): boolean {
  return errorCode(err) === 'AUTH_RATE_LIMITED';
}

/**
 * True for a 429 rate-limit rejection — the user has exhausted a per-user or
 * per-IP quota and should retry later (the UI says when, per endpoint).
 */
export function isRateLimitError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && RATE_LIMIT_ERROR_CODES.has(code);
}

/**
 * True for a 413 `STORAGE_LIMIT_EXCEEDED` rejection — a PREMIUM circle has hit
 * its 1GB hard cap. Distinct from `isSubscriptionRequiredError` (the free-tier
 * 402 path): there is nothing to upgrade to, so the caller shows "storage full"
 * rather than "open the app to upgrade".
 */
export function isStorageFullError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && STORAGE_FULL_ERROR_CODES.has(code);
}

/**
 * PK19: the document-upload 400s (code VALIDATION_ERROR) that mean "this
 * file's type is unsupported or its bytes are damaged". The backend names them
 * in `error.details.reason` (additive; routes/documents.ts). Same set on mobile.
 */
export const UNSUPPORTED_UPLOAD_REASONS = new Set([
  'UNSUPPORTED_TYPE',
  'INVALID_EXTENSION',
  'CONTENT_MISMATCH',
]);

export function isUnsupportedUploadError(err: unknown): boolean {
  const details = (err as ApiErrorEnvelope | null)?.error?.details as
    | { reason?: unknown }
    | null
    | undefined;
  const reason = details?.reason;
  return typeof reason === 'string' && UNSUPPORTED_UPLOAD_REASONS.has(reason);
}

// ─────────────────────────────────────────────────────────────────────────────
// FAILURE CODE CLASSIFICATION (for analytics `error` properties)
// ─────────────────────────────────────────────────────────────────────────────
//
// MIRRORED ON MOBILE. An identical implementation lives at
// `mobile/src/utils/apiError.ts` (`classifyFailureCode`, same vocabulary, same
// ordering, same `ANALYTICS_CODE_SHAPE`). The two trees are separate npm
// projects with no shared package, so the copy is deliberate — change BOTH or
// the admin daily digest, which groups `circle_creation_failed` by
// `properties.error` across platforms (backend/src/services/adminDigestService.ts),
// splits one bucket in two.

/**
 * The CLOSED fallback vocabulary — every value `classifyFailureCode` can return
 * that is NOT a backend error code and NOT `http_<status>`.
 *
 * Derived from what `src/lib/api.ts` can actually reject with. Its interceptor
 * rejects `error.response?.data || error`, exactly as mobile's does, so the
 * shapes — and therefore this list — are the same on both platforms:
 *
 *  - 'timeout'           — axios `ECONNABORTED` / `ETIMEDOUT` (the `API_TIMEOUT`
 *                          fired), or a fetch-adapter `AbortError`. No response,
 *                          so there is no status to report.
 *  - 'network_error'     — axios `ERR_NETWORK`: offline, DNS failure, TLS
 *                          refused, or a CORS rejection (the browser reports
 *                          those as a network failure with no status readable
 *                          from script).
 *  - 'api_error_no_code' — the backend envelope arrived but named no usable
 *                          code, or `error.code` was prose rather than a
 *                          constant. Our API failed in a way we did not name.
 *  - 'non_json_response' — the rejection is a bare STRING: the interceptor
 *                          rejects `response.data` whenever it is truthy, so an
 *                          edge error page (LiteSpeed/Cloudflare HTML, a
 *                          text/plain 502) arrives as its body with the status
 *                          discarded. An infrastructure signal.
 *  - 'client_error'      — an `Error` thrown by our own code, no response and no
 *                          envelope (a storage failure, a TypeError in the
 *                          success path).
 *  - 'unknown_error'     — the residual: `null`, `undefined`, a number, an
 *                          object with nothing readable.
 *
 * 'unknown_error' matches the value MOBILE has been sending for this event since
 * it shipped, so the digest's existing series continues rather than restarting.
 * Web previously sent `'CIRCLE_CREATE_FAILED'` as its own codeless fallback
 * (CreateCircleModal.tsx); that value is retired — it named the ACTION, not the
 * failure, and could not be compared with anything mobile sent.
 */
export const FAILURE_FALLBACK_CODES = [
  'timeout',
  'network_error',
  'api_error_no_code',
  'non_json_response',
  'client_error',
  'unknown_error',
] as const;

export type FailureFallbackCode = (typeof FAILURE_FALLBACK_CODES)[number];

/**
 * What `classifyFailureCode` returns: a backend error code, `http_<status>`, or
 * a fallback category. Typed as `string` because the backend's code space is
 * open — but the VALUE is always bounded.
 */
export type FailureCode = FailureFallbackCode | string;

/**
 * A CODE IS A SHOUTED CONSTANT — anything else is prose wearing a code's field
 * name. `error.code` is not a field we control; a proxy, an SDK or a future
 * backend handler can put anything in it, and an analytics grouping dimension
 * has to be a closed set. Kept identical to mobile's copy (and to
 * `CODE_SHAPE` in `mobile/src/lib/oauth.ts`, where an unbounded version once
 * sent a user's email address to PostHog as a property).
 *
 * WHAT THIS BOUNDS IS THE SHAPE, NOT THE CONTENT. Free text and any multi-token
 * identifier become unforwardable — no whitespace, no `@`, no `.`, no `://`,
 * nothing over 64 characters — which is the class the leak above belonged to.
 * It does not inspect meaning: a lone token like `Lisinopril` or `Margaret`
 * matches and passes through verbatim (pinned in
 * `__tests__/failureCodeIsBounded.test.ts`, describe 6b). The remaining space is
 * safe because of the backend, not this regex: every `code` in the envelope is
 * an app-authored SHOUTED literal, never interpolated from request input.
 */
const ANALYTICS_CODE_SHAPE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

function asBoundedCode(value: unknown): string | undefined {
  return typeof value === 'string' && ANALYTICS_CODE_SHAPE.test(value) ? value : undefined;
}

/** A real HTTP status off either rejection shape, or undefined. */
function httpStatusOf(err: object): number | undefined {
  const candidate = err as { status?: unknown; response?: { status?: unknown } | null };
  const status =
    typeof candidate.response?.status === 'number'
      ? candidate.response.status
      : typeof candidate.status === 'number'
        ? candidate.status
        : undefined;
  // Bounded on purpose: `http_${status}` is a grouping value, so it must never
  // become `http_NaN` or an arbitrary number off a foreign object.
  if (status === undefined || !Number.isInteger(status) || status < 100 || status > 599) {
    return undefined;
  }
  return status;
}

/** True when the value looks like the backend's `{ success, error: {...} }` body. */
function hasErrorEnvelope(err: object): boolean {
  const candidate = err as { success?: unknown; error?: unknown };
  return (
    candidate.success === false || (typeof candidate.error === 'object' && candidate.error !== null)
  );
}

/**
 * Turn a caught API failure into a BOUNDED analytics value.
 *
 * Resolution order, and why:
 *   1. The backend CODE, from the unwrapped envelope or (defensively) from a
 *      raw AxiosError that bypassed the interceptor. Already an app-authored
 *      literal and the most useful signal, so it wins over everything.
 *   2. Explicit transport codes — only an AxiosError carries these, and only
 *      when there was no response at all.
 *   3. `http_<status>`, when a response exists but named no code — a 502 with an
 *      empty body is an EDGE failure and must not read as an app bug.
 *   4. Message heuristics for adapters that report a timeout/network failure
 *      without a code. Deliberately AFTER the status check so a status-bearing
 *      error is never reclassified by a word in its message.
 *   5. Envelope-but-no-code, then our own thrown Error, then the residual.
 *
 * NEVER returns free text, and never throws — it is called from `onError`
 * handlers, so it must not become the reason a failure handler fails.
 */
export function classifyFailureCode(err: unknown): FailureCode {
  try {
    // A bare string is `response.data` from a non-JSON error body. It is NOT
    // returned — only its existence is.
    if (typeof err === 'string') {
      return err.trim().length > 0 ? 'non_json_response' : 'unknown_error';
    }
    if (err === null || typeof err !== 'object') return 'unknown_error';

    const candidate = err as {
      code?: unknown;
      name?: unknown;
      message?: unknown;
      response?: { data?: unknown } | null;
    };

    // 1. The backend's own code.
    const envelopeCode =
      asBoundedCode((err as ApiErrorEnvelope).error?.code) ??
      asBoundedCode((candidate.response?.data as ApiErrorEnvelope | undefined)?.error?.code);
    if (envelopeCode) return envelopeCode;

    // 2. Transport codes axios sets on the error itself, never in a body.
    const transportCode = typeof candidate.code === 'string' ? candidate.code : '';
    if (transportCode === 'ECONNABORTED' || transportCode === 'ETIMEDOUT') return 'timeout';
    if (transportCode === 'ERR_NETWORK') return 'network_error';
    const name = typeof candidate.name === 'string' ? candidate.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';

    // 3. A response reached us but named no code.
    const status = httpStatusOf(err);
    if (status !== undefined) return `http_${status}`;

    // 4. Codeless transport failures, by message.
    const message = typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '';
    if (message.includes('timeout') || message.includes('timed out')) return 'timeout';
    if (message === 'network error' || message.includes('network request failed')) {
      return 'network_error';
    }

    // 5. An envelope with no usable code, then our own throw, then the residual.
    if (hasErrorEnvelope(err)) return 'api_error_no_code';
    if (err instanceof Error) return 'client_error';

    return 'unknown_error';
  } catch {
    return 'unknown_error';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FAILURE KIND (for the `error_kind` property of `error_occurred`)
// ─────────────────────────────────────────────────────────────────────────────
//
// MIRRORED ON MOBILE: `classifyFailure` in `mobile/src/utils/apiError.ts`, SAME
// closed vocabulary and the same code → category table, so a cross-platform
// breakdown by `error_kind` does not split into two series. Where
// `classifyFailureCode` keeps the precise backend code, this answers the funnel
// question (network / permissions / input / server) and can never carry PHI.

export type FailureKind =
  | 'network'
  | 'timeout'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'server'
  | 'unknown';

const CODE_KINDS: Readonly<Record<string, FailureKind>> = {
  FORBIDDEN: 'forbidden',
  UNAUTHORIZED: 'forbidden',
  NOT_AUTHENTICATED: 'forbidden',
  SUBSCRIPTION_REQUIRED: 'forbidden',
  CIRCLE_ARCHIVED: 'forbidden',
  RATE_LIMIT: 'forbidden',
  RATE_LIMIT_EXCEEDED: 'forbidden',
  EMAIL_RATE_LIMIT: 'forbidden',
  NOT_FOUND: 'not_found',
  INVITE_NOT_FOUND: 'not_found',
  ALREADY_MEMBER: 'conflict',
  INVITE_ALREADY_USED: 'conflict',
  CARE_RECIPIENT_EXISTS: 'conflict',
  CARE_RECIPIENT_INVITE_PENDING: 'conflict',
  PENDING_INVITE: 'conflict',
  USER_EXISTS: 'conflict',
  MEDICATION_DISCONTINUED: 'conflict',
  OCCURRENCE_REMOVED: 'conflict',
  VALIDATION_ERROR: 'validation',
  BAD_REQUEST: 'validation',
  NO_FIELDS_TO_UPDATE: 'validation',
  EMAIL_MISMATCH: 'validation',
  INVITE_EXPIRED: 'validation',
  RECURRENCE_END_BEFORE_START: 'validation',
  RECURRENCE_START_OFF_PATTERN: 'validation',
  UNSUPPORTED_SCOPE: 'validation',
  SERVER_ERROR: 'server',
  INTERNAL_ERROR: 'server',
  DATABASE_ERROR: 'server',
  // CARE SHIFTS (backend/src/constants/shiftErrorCodes.ts), each by the HTTP status the backend
  // answers it with. Before 1.4.3 most fell through the shape rules ('SHIFT_ENDED' matches none),
  // so a handled shift-task refusal reached the digest as error_kind 'unknown'.
  SHIFT_ALREADY_TAKEN: 'conflict', // 409
  SHIFT_ASSIGN_FORBIDDEN: 'forbidden', // 403
  SHIFT_DROP_FORBIDDEN: 'forbidden', // 403
  SHIFT_EDIT_FORBIDDEN: 'forbidden', // 403
  SHIFT_NOT_ASSIGNED: 'conflict', // 409
  SHIFT_NOT_FOUND: 'not_found', // 404
  SHIFT_INVALID_DATE: 'validation', // 400
  SHIFT_ENDED: 'conflict', // 409
  SHIFT_TASK_OUTSIDE_SHIFT: 'validation', // 400
  SHIFT_TASK_TIME_UNSUPPORTED: 'validation', // 400
  RESCHEDULE_REQUIRED: 'conflict', // 409
  INVALID_START: 'validation', // 400
  INVALID_ASSIGNEE: 'validation', // 400
  SERVICE_UNAVAILABLE: 'server', // 503

  // Other write-path codes that matched no shape rule (same gap, audited 1.4.3), by status.
  VIEW_ONLY: 'forbidden', // 403, middleware/circleAccess.ts: every write by a view-only seat
  READ_ONLY_MEMBER: 'forbidden', // 403, documents
  FEATURE_DISABLED: 'forbidden', // 403
  CIRCLE_LIMIT_REACHED: 'forbidden', // 403
  EMERGENCY_INFO_CHANGED: 'conflict', // 409
  IDEMPOTENCY_IN_PROGRESS: 'conflict', // 409
  IDEMPOTENCY_KEY_REUSED: 'validation', // 422
  VOICE_TRY_USED: 'conflict', // 409
  AS_NEEDED_IMMUTABLE: 'validation', // 400
  AS_NEEDED_UNSCHEDULED: 'validation', // 400
  RECURRENCE_DAYS_EXCLUDE_START: 'validation', // 400
  OCCURRENCE_DATE_MISMATCH: 'validation', // 400
  NOT_SCHEDULED: 'validation', // 400
  NOT_SUPPORTED: 'validation', // 400
  RANGE_TOO_LARGE: 'validation', // 400
  DATE_OUT_OF_RANGE: 'validation', // 400
  NOTE_DATE_IN_FUTURE: 'validation', // 400
  PAYLOAD_TOO_LARGE: 'validation', // 413
  STORAGE_LIMIT_EXCEEDED: 'validation', // 413
  STORAGE_ERROR: 'server', // 500
  PARTIAL_FAILURE: 'server', // 500
  UPSTREAM_TIMEOUT: 'timeout', // 504
};

function kindFromCodeShape(code: string): FailureKind | undefined {
  if (
    code.includes('RATE_LIMIT') ||
    code.startsWith('FORBIDDEN') ||
    code.endsWith('_FORBIDDEN') ||
    code.startsWith('UNAUTHORIZED')
  ) {
    return 'forbidden';
  }
  if (code.endsWith('_NOT_FOUND')) return 'not_found';
  if (code.endsWith('_EXISTS') || code.startsWith('ALREADY_') || code.includes('_ALREADY_')) {
    return 'conflict';
  }
  if (code.startsWith('INVALID') || code.endsWith('_INVALID') || code.startsWith('MISSING_')) {
    return 'validation';
  }
  return undefined;
}

function kindFromStatus(status: number): FailureKind {
  if (status === 408 || status === 504) return 'timeout';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 401 || status === 402 || status === 403 || status === 429) return 'forbidden';
  if (status >= 500) return 'server';
  if (status >= 400) return 'validation';
  return 'unknown';
}

/** Total: anything unreadable answers 'unknown' rather than throwing. */
export function classifyFailure(err: unknown): FailureKind {
  try {
    if (err === null || typeof err !== 'object') return 'unknown';
    const candidate = err as {
      code?: unknown;
      name?: unknown;
      message?: unknown;
      status?: unknown;
      response?: { status?: unknown } | null;
    };
    const transportCode = typeof candidate.code === 'string' ? candidate.code : '';
    if (transportCode === 'ECONNABORTED' || transportCode === 'ETIMEDOUT') return 'timeout';
    if (transportCode === 'ERR_NETWORK') return 'network';
    if (candidate.name === 'AbortError' || candidate.name === 'TimeoutError') return 'timeout';
    if (typeof candidate.message === 'string') {
      const message = candidate.message.toLowerCase();
      if (message.includes('timeout') || message.includes('timed out')) return 'timeout';
      if (message === 'network error' || message.includes('network request failed')) {
        return 'network';
      }
    }
    const status = httpStatusOf(err);
    if (status !== undefined) return kindFromStatus(status);
    const code =
      (err as ApiErrorEnvelope).error?.code ??
      (candidate.response as { data?: ApiErrorEnvelope } | null | undefined)?.data?.error?.code;
    if (typeof code === 'string' && code.length > 0) {
      return CODE_KINDS[code] ?? kindFromCodeShape(code) ?? 'unknown';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export type FailureAction = 'create' | 'update' | 'delete';

/**
 * The shared `error_occurred` context for a failed save/delete: enums and a
 * bounded code only — no circle_id, no message, no user content. Spread it into
 * `Analytics.errorOccurred(...)`'s context.
 *
 * `handled` (1.4.3, mirrors mobile `reportMutationFailure`): true when the
 * surface answers this refusal with its own specific copy (e.g. SHIFT_ENDED on
 * the shift-task form), false when it falls back to generic handling. Omitted
 * when the caller does not assess it, so every other event keeps its shape.
 */
export function failureContext(
  source: string,
  action: FailureAction,
  err: unknown,
  extra?: { handled?: boolean }
) {
  return {
    source,
    action,
    error_kind: classifyFailure(err),
    code: classifyFailureCode(err),
    fatal: false,
    ...(typeof extra?.handled === 'boolean' ? { handled: extra.handled } : {}),
  } as const;
}

/** The HTTP status off a rejection, when it carries one (bounded 100-599). */
export function apiErrorStatus(err: unknown): number | undefined {
  try {
    return err !== null && typeof err === 'object' ? httpStatusOf(err) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A refusal Retry can never fix: a 4xx business / permission answer (400, 403, 404, 409, 422 ...), or an error
 * envelope carrying a backend code that is not a server fault. Retry stays for network errors, timeouts, 5xx,
 * 408 and 429 (and for failures that carry no status and no code at all).
 */
const SERVER_FAULT_CODES = new Set([
  'SERVER_ERROR',
  'INTERNAL_ERROR',
  'INTERNAL_SERVER_ERROR',
  'SERVICE_UNAVAILABLE',
  'TIMEOUT',
  'OFFLINE',
  'SERVICE_BUSY',
  'RATE_LIMITED',
]);
/** The clients reject with the body only (no status), so transient failures are told apart by their code. */
const TRANSIENT_CODE = /RATE_LIMIT|TIMEOUT|UNAVAILABLE/;
export function isNonRetryableRefusal(err: unknown): boolean {
  const status = apiErrorStatus(err);
  if (status !== undefined) return status >= 400 && status < 500 && status !== 408 && status !== 429;
  const code = errorCode(err);
  return code !== undefined && !SERVER_FAULT_CODES.has(code) && !TRANSIENT_CODE.test(code);
}
