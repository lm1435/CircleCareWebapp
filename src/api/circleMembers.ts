import { apiClient } from '@/lib/api';
import type { CircleRole, ViewerPermission } from '@/api/circles';

// GET /circles/:circleId — circle detail including the members array.
// Members are NOT included in the GET /circles list response, so this module
// exists per plan Task 36. Shape verified against backend/src/routes/circles.ts
// (GET /:circleId handler). The apiClient response interceptor unwraps axios'
// `response.data`, so the value resolves to the `{ success, data }` envelope.

export interface CircleMember {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  /** 'manager' only while the backend's manager switch is on. */
  role: CircleRole;
  is_care_recipient: boolean;
  is_medication_responsible: boolean;
  /** ISO timestamp (timestamptz) or date-only string — format defensively. */
  joined_at: string;
  timezone: string | null;
  /** The member's chosen palette key (users.avatar_color); null = name-derived. */
  avatar_color?: string | null;
  /**
   * Membership-level view-only flag (freemium caregiver cap).
   * NOTE: the backend currently does NOT return this per member on
   * GET /circles/:circleId (only the requester's own `view_only` at the
   * circle level). Optional so the UI indicator lights up if/when the
   * backend adds it to the members select.
   */
  view_only?: boolean;
  /**
   * Whether this member can receive push reminders (has a registered push
   * token). Returned by GET /circles/:circleId to viewers who can manage
   * members (the owner, and managers).
   * OPTIONAL for staged-rollout safety: older backends and non-owner
   * requesters omit it, and `undefined` must render nothing — only an explicit
   * `false` means "notifications off".
   */
  push_reachable?: boolean;
}

/**
 * A pending invite returned on the circle detail (`pending_invites`). Only the
 * inviter/owner perspective — shape from backend/src/routes/circles.ts GET
 * /:circleId (`select('id, invited_email, created_at, expires_at')`).
 */
/** A declined invite on the circle detail (`declined_invites`, 1.4.3). */
export interface DeclinedCircleInvite {
  id: string;
  /** null for a declined shared-link invite (1.4.3): render "Shared link", Remove only. */
  invited_email: string | null;
  member_type: 'caregiver' | 'care_recipient';
  created_at: string;
  status: 'declined';
  /** When it was declined; null when unknown (render "Declined" without a date). */
  declined_at: string | null;
}

export interface PendingCircleInvite {
  id: string;
  /** null for a shared-link invite (1.4.3): render "Shared link", never the raw value. */
  invited_email: string | null;
  created_at: string;
  expires_at: string;
  /**
   * Server-computed expiry flag (backend/src/routes/circles.ts GET /:circleId).
   * Expired invites are INCLUDED in `pending_invites`, so this is the only way
   * to tell them apart. OPTIONAL for staged-rollout safety: a web build can
   * reach a backend that predates the field, so consumers must fall back to
   * `isPendingInviteExpired()` rather than treating `undefined` as "live".
   */
  is_expired?: boolean;
  /**
   * Role the invitee will join as. OPTIONAL for the same staged-rollout
   * reason: an older backend omits it, so consumers must fall back to
   * 'caregiver' (the invite modal's default).
   */
  member_type?: 'care_recipient' | 'caregiver';
  /**
   * Shareable join link for this invite. Returned to the owner and managers by
   * GET /circles/:circleId. OPTIONAL (older backend → absent): consumers must
   * offer "Copy link" only when it is present.
   */
  invite_url?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How close to `expires_at` an invite has to be before we warn the owner. */
export const INVITE_EXPIRING_SOON_MS = 3 * DAY_MS;

/**
 * Lifecycle of a pending invite from the owner's point of view.
 *  - `expired` — lapsed; nobody can join through it any more.
 *  - `soon`    — still usable, but lapses in under 3 days.
 *  - `live`    — comfortably in date (or the deadline is unknown).
 */
export type InviteExpiryState = 'expired' | 'soon' | 'live';

export interface InviteExpiry {
  state: InviteExpiryState;
  /**
   * Whole days remaining, floor 1 (an invite with 4 hours left reads as
   * "1 day", never "0 days"). `null` when there is nothing honest to show:
   * the invite has already expired, `expires_at` is missing/unparseable, or
   * the server says the invite is live while the local clock says otherwise.
   */
  daysLeft: number | null;
}

/**
 * The ONE place the pending-invite expiry rule lives. Prefers the
 * server-computed `is_expired` (the two clocks can disagree); falls back to
 * comparing `expires_at` against the browser clock when the backend has not
 * shipped the field yet. An absent or unparseable `expires_at` is treated as
 * live — a formatting problem must never make a usable invite look dead.
 *
 * `daysLeft` is a DURATION (plain ms arithmetic), not a calendar date, so it
 * deliberately does not go through any date/timezone helper.
 */
export function getInviteExpiryState(invite: PendingCircleInvite): InviteExpiry {
  const expiresAtMs = new Date(invite.expires_at).getTime();
  // NaN for a missing/garbage `expires_at`; every comparison below is false,
  // which lands on `live` with an unknown countdown.
  const msUntilExpiry = expiresAtMs - Date.now();

  const expired =
    typeof invite.is_expired === 'boolean' ? invite.is_expired : msUntilExpiry <= 0;
  if (expired) return { state: 'expired', daysLeft: null };

  const daysLeft = msUntilExpiry > 0 ? Math.max(1, Math.ceil(msUntilExpiry / DAY_MS)) : null;
  if (msUntilExpiry > 0 && msUntilExpiry < INVITE_EXPIRING_SOON_MS) {
    return { state: 'soon', daysLeft };
  }
  return { state: 'live', daysLeft };
}

/**
 * True when a pending invite has lapsed. Thin wrapper over
 * `getInviteExpiryState` so the rule is never duplicated.
 */
export function isPendingInviteExpired(invite: PendingCircleInvite): boolean {
  return getInviteExpiryState(invite).state === 'expired';
}

/** Which link of the circle-timezone chain produced the effective zone. */
export type CircleTimezoneSource = 'circle' | 'recipient' | 'owner' | 'default';

export interface CircleDetail {
  id: string;
  name: string;
  recipient_name: string;
  recipient_photo_url: string | null;
  /** Shared recipient avatar colour (key or `hue:N`). Optional: an older backend omits it (= null). */
  recipient_avatar_color?: string | null;
  recipient_dob: string | null;
  // Backend stores this as an array of condition strings (circles route:
  // recipient_conditions = z.array(z.string())), NOT a free-text string.
  recipient_conditions: string[] | null;
  owner_id: string;
  created_at: string;
  is_self_care: boolean;
  /**
   * The EFFECTIVE scheduling zone: circle override → recipient account's device
   * zone → owner's device zone → America/New_York. Every date/time consumer
   * reads this one.
   */
  care_recipient_timezone: string;
  /**
   * The owner's explicit override (`care_circles.timezone`), `null` = automatic.
   * Optional: a backend older than the circle-timezone feature omits it.
   */
  circle_timezone?: string | null;
  /** Which link of the chain produced `care_recipient_timezone`. Optional (older backend). */
  circle_timezone_source?: CircleTimezoneSource;
  members: CircleMember[];
  /** Pending invites for this circle. Optional — only returned to viewers who
   *  can manage members (owner, managers); consumers default to []. */
  pending_invites?: PendingCircleInvite[];
  /**
   * ADDITIVE (1.4.3 invite decline): invites the invitee declined. Owner and
   * current managers only; ABSENT when there are none and on an older backend
   * (read as `declined_invites ?? EMPTY`). Holds no seat; never Resend / Copy link.
   */
  declined_invites?: DeclinedCircleInvite[];
  // Subscription-aware access info (requester's perspective)
  access_level: 'full' | 'edit' | 'view';
  is_premium_circle: boolean;
  can_edit: boolean;
  view_only: boolean;
  /** The viewer's role / permissions. Optional (older backend) — see `Circle`. */
  viewer_role?: CircleRole;
  viewer_permissions?: ViewerPermission[];
  /**
   * ADDITIVE (1.4.4): the viewer may edit the recipient's name + date of birth (the owner, or the
   * care recipient themself) and the circle is writable for them. Absent on an older backend =
   * false (fails closed).
   */
  viewer_can_edit_recipient_details?: boolean;
  /**
   * ADDITIVE (care shifts, lapsed Premium): a FREE circle that still holds live shift
   * rows serves `true`. Omitted on a premium circle, a view-only seat and an older
   * backend: absent means false.
   */
  has_shifts?: boolean;
}

interface CircleDetailEnvelope {
  success: boolean;
  data: { circle: CircleDetail };
}

export async function getCircleDetail(circleId: string): Promise<CircleDetail> {
  const response = (await apiClient.get(
    `/circles/${circleId}`
  )) as unknown as CircleDetailEnvelope;
  return response.data.circle;
}

// ===========================================================================
// Member-management WRITE functions (plan Stage 5, Task 5.1)
// ---------------------------------------------------------------------------
// Mirrors mobile/src/api/circles.ts (removeMember, leaveCircle) + mobile's
// useSetMedicationResponsible hook. Backend contracts verified against
// backend/src/routes/circles.ts:
//   - DELETE /circles/:circleId/members/:userId  (requireAuth, owner kicks).
//   - POST   /circles/:circleId/leave            (requireAuth, owner blocked).
//   - PUT    /circles/:circleId/medication-responsible (requireAuth, owner)
//       body { userId: uuid | null } — null clears the assignment.
// All return the `{ success, data }` envelope (unwrapped by the interceptor);
// these write helpers don't need the payload, so they resolve to void.
// ===========================================================================

/** DELETE /circles/:circleId/members/:userId — owner removes a member. */
export async function removeMember(circleId: string, userId: string): Promise<void> {
  await apiClient.delete(`/circles/${circleId}/members/${userId}`);
}

/** POST /circles/:circleId/leave — current member voluntarily leaves (owner blocked). */
export async function leaveCircle(circleId: string): Promise<void> {
  await apiClient.post(`/circles/${circleId}/leave`);
}

/**
 * PUT /circles/:circleId/medication-responsible — owner sets or clears the
 * medication-responsible member. Pass `null` to clear the assignment.
 */
export async function setMedicationResponsible(
  circleId: string,
  userId: string | null
): Promise<void> {
  await apiClient.put(`/circles/${circleId}/medication-responsible`, { userId });
}

/** The role a member can be given or taken back to via PATCH …/role. */
export type AssignableRole = 'manager' | 'member';

export interface SetMemberRoleResult {
  user_id: string;
  role: AssignableRole;
  /** False when the member already had that role (nothing was written). */
  changed: boolean;
}

/**
 * PATCH /circles/:circleId/members/:userId/role — owner makes a member a
 * manager or takes the role back. Errors (`err.error.code`): 403
 * FEATURE_DISABLED (switch off), 402 SUBSCRIPTION_REQUIRED (promoting on a free
 * owner's circle), 400 CARE_RECIPIENT_CANNOT_MANAGE / VIEW_ONLY_CANNOT_MANAGE /
 * CIRCLE_ARCHIVED / INVALID_REQUEST, 403 FORBIDDEN, 404 NOT_FOUND, 503.
 */
export async function setMemberRole(
  circleId: string,
  userId: string,
  role: AssignableRole
): Promise<SetMemberRoleResult> {
  const response = (await apiClient.patch(`/circles/${circleId}/members/${userId}/role`, {
    role,
  })) as unknown as { success: boolean; data: SetMemberRoleResult };
  return response.data;
}
