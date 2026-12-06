// 1.4.6 "one invite per person": ONE place that turns a refused invite (look-up, preview, accept) into a
// closed reason, so every web surface shows the same screen and logs the same enum. Mobile mirrors it
// (mobile/src/utils/inviteRefusal.ts). Pure; no codes, emails or names ever leave this module except the
// circle name the server itself returned for a signed-in MEMBER (`error.member_of`).
import { isNoResponseFailure } from '@/lib/apiErrors';

export const INVITE_REFUSAL_REASONS = [
  'used',
  'used_other_account',
  'already_member',
  'cancelled',
  'declined',
  'expired',
  'invalid',
  'network',
  'rate_limited',
  'deleted',
  'taken',
  'unspecified',
] as const;
export type InviteRefusalReason = (typeof INVITE_REFUSAL_REASONS)[number];

export type InviteRefusalSurface = 'invite_page' | 'join_dialog' | 'pending_invites' | 'invited_signup';

export interface InviteRefusal {
  reason: InviteRefusalReason;
  /** Only for `already_member`, and only from the server's `member_of`. Never inferred. */
  memberCircle?: { id: string; name: string };
}

interface RefusalEnvelope {
  error?: {
    code?: string;
    detail?: unknown;
    member_of?: { circle_id?: unknown; circle_name?: unknown } | null;
  };
  response?: { status?: number };
  status?: number;
}

function httpStatus(err: RefusalEnvelope): number | undefined {
  return err.response?.status ?? err.status;
}

/** Map a rejected invite call to a refusal. `signedIn` only decides used vs used_other_account. */
export function classifyInviteRefusal(err: unknown, opts: { signedIn: boolean }): InviteRefusal {
  const e = (err && typeof err === 'object' ? err : {}) as RefusalEnvelope;
  const code = e.error?.code;
  const status = httpStatus(e);

  if (code === 'RATE_LIMIT' || status === 429) return { reason: 'rate_limited' };

  switch (code) {
    case 'INVITE_ALREADY_USED': {
      const memberOf = e.error?.member_of;
      if (opts.signedIn && memberOf && typeof memberOf.circle_name === 'string') {
        return {
          reason: 'already_member',
          memberCircle: {
            id: typeof memberOf.circle_id === 'string' ? memberOf.circle_id : '',
            name: memberOf.circle_name,
          },
        };
      }
      switch (e.error?.detail) {
        case 'used':
          return { reason: opts.signedIn ? 'used_other_account' : 'used' };
        case 'cancelled':
          return { reason: 'cancelled' };
        case 'declined':
          return { reason: 'declined' };
        case 'expired':
          return { reason: 'expired' };
        case 'archived':
          return { reason: 'deleted' };
        default:
          // Old server (no `detail`): never guess "used" or "cancelled".
          return { reason: 'unspecified' };
      }
    }
    case 'INVITE_EXPIRED':
      return { reason: 'expired' };
    case 'INVITE_NOT_FOUND':
    case 'INVALID_CODE':
    case 'INVALID_CODE_OR_EMAIL':
    case 'INVITE_EMAIL_REQUIRED':
      return { reason: 'invalid' };
    case 'CIRCLE_ARCHIVED':
      return { reason: 'deleted' };
    case 'CARE_RECIPIENT_EXISTS':
      return { reason: 'taken' };
    case 'SERVER_ERROR':
      return { reason: 'network' };
  }

  // No server answer at all, or a 5xx without our envelope: the invite may be perfectly fine.
  if (!code && (isNoResponseFailure(err) || (status !== undefined && status >= 500))) {
    return { reason: 'network' };
  }
  if (typeof status === 'number' && status >= 500) return { reason: 'network' };
  // An answer we do not recognise says nothing about the invite: neutral, never "expired" or "invalid".
  return { reason: 'unspecified' };
}
