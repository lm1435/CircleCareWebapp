import { describe, expect, it } from 'vitest';
import { classifyInviteRefusal, type InviteRefusalReason } from '../inviteRefusal';

const used = (detail?: string, extra: Record<string, unknown> = {}) => ({
  error: { code: 'INVITE_ALREADY_USED', ...(detail ? { detail } : {}), ...extra },
});

describe('classifyInviteRefusal', () => {
  it.each<[string, unknown, boolean, InviteRefusalReason]>([
    ['used, signed out', used('used'), false, 'used'],
    ['used, signed in (not a member)', used('used'), true, 'used_other_account'],
    ['cancelled', used('cancelled'), false, 'cancelled'],
    ['declined', used('declined'), true, 'declined'],
    ['detail expired', used('expired'), false, 'expired'],
    ['detail archived', used('archived'), false, 'deleted'],
    ['INVITE_EXPIRED', { error: { code: 'INVITE_EXPIRED' } }, false, 'expired'],
    ['INVITE_NOT_FOUND', { error: { code: 'INVITE_NOT_FOUND' } }, false, 'invalid'],
    ['INVALID_CODE', { error: { code: 'INVALID_CODE' } }, false, 'invalid'],
    ['INVALID_CODE_OR_EMAIL', { error: { code: 'INVALID_CODE_OR_EMAIL' } }, false, 'invalid'],
    ['INVITE_EMAIL_REQUIRED', { error: { code: 'INVITE_EMAIL_REQUIRED' } }, false, 'invalid'],
    ['CIRCLE_ARCHIVED', { error: { code: 'CIRCLE_ARCHIVED' } }, false, 'deleted'],
    ['CARE_RECIPIENT_EXISTS', { error: { code: 'CARE_RECIPIENT_EXISTS' } }, true, 'taken'],
    ['RATE_LIMIT code', { error: { code: 'RATE_LIMIT' } }, false, 'rate_limited'],
    ['HTTP 429 without envelope', { response: { status: 429 } }, false, 'rate_limited'],
  ])('POSITIVE %s -> reason', (_n, err, signedIn, reason) => {
    expect(classifyInviteRefusal(err, { signedIn }).reason).toBe(reason);
  });

  it('NEGATIVE old server (no detail) is the neutral reason, never used / cancelled', () => {
    expect(classifyInviteRefusal(used(), { signedIn: false }).reason).toBe('unspecified');
    expect(classifyInviteRefusal(used(), { signedIn: true }).reason).toBe('unspecified');
    expect(classifyInviteRefusal(used('something_new'), { signedIn: true }).reason).toBe('unspecified');
  });

  it.each([
    ['no response (ERR_NETWORK)', { isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' }],
    ['timeout', { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }],
    ['SERVER_ERROR envelope', { error: { code: 'SERVER_ERROR' } }],
    ['HTTP 503 without envelope', { response: { status: 503 } }],
  ])('NEGATIVE N3: %s is network, never invalid / used / expired', (_n, err) => {
    expect(classifyInviteRefusal(err, { signedIn: false }).reason).toBe('network');
  });

  it('POSITIVE a member (member_of) is already_member and the name comes only from member_of', () => {
    const r = classifyInviteRefusal(
      used('used', { member_of: { circle_id: 'c-1', circle_name: 'Rosa' } }),
      { signedIn: true }
    );
    expect(r.reason).toBe('already_member');
    expect(r.memberCircle).toEqual({ id: 'c-1', name: 'Rosa' });
  });

  it('NEGATIVE N4: a non-member never gets a circle name (no member_of -> none, even if the body carries a name)', () => {
    const r = classifyInviteRefusal(used('used', { circle_name: 'Rosa' }), { signedIn: true });
    expect(r.reason).toBe('used_other_account');
    expect(r.memberCircle).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain('Rosa');
  });

  it('NEGATIVE a signed-out caller is never told they are a member', () => {
    const r = classifyInviteRefusal(used('used', { member_of: { circle_id: 'c', circle_name: 'Rosa' } }), {
      signedIn: false,
    });
    expect(r.reason).toBe('used');
    expect(r.memberCircle).toBeUndefined();
  });

  it('an unrecognised answer is neutral, not expired or invalid', () => {
    expect(classifyInviteRefusal({ error: { code: 'WHO_KNOWS' } }, { signedIn: false }).reason).toBe('unspecified');
  });
});
