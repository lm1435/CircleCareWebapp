import { describe, it, expect, beforeEach } from 'vitest';
import { paywallCircleFrom, pickPaywallCircleId } from '@/hooks/usePaywallCircle';
import { forgetViewedCircle, peekViewedCircle, rememberViewedCircle } from '@/lib/lastViewedCircle';
import type { CircleMember } from '@/api/circleMembers';

const member = (id: string, first: string | null, extra: Partial<CircleMember> = {}): CircleMember => ({
  id,
  email: `${id}@example.com`,
  first_name: first,
  last_name: null,
  role: 'member',
  is_care_recipient: false,
  is_medication_responsible: false,
  joined_at: '2026-01-01',
  timezone: null,
  ...extra,
});
const circle = (o: Partial<{ recipient_name: string; is_self_care: boolean; is_care_recipient: boolean }> = {}) => ({
  recipient_name: 'Mom',
  is_self_care: false,
  is_care_recipient: false,
  ...o,
});
const FIVE = [
  member('o', 'Maria', { role: 'owner', avatar_color: 'moss' }),
  member('m', 'Jorge', { role: 'manager' }),
  member('r', 'Rosa', { is_care_recipient: true }),
  member('c1', 'Ana'),
  member('c2', null),
];

describe('paywallCircleFrom', () => {
  it('P: first three members in order, the rest as +N, with saved colours', () => {
    const r = paywallCircleFrom(circle(), FIVE, 'o');
    expect(r.avatars.map((a) => a.id)).toEqual(['o', 'm', 'r']);
    expect(r.avatars[0]).toEqual({ id: 'o', name: 'Maria', colorKey: 'moss' });
    expect(r.more).toBe(2);
    expect(r.recipientName).toBe('Mom');
  });

  it('P: a member without a name falls back to the email for the initial', () => {
    const r = paywallCircleFrom(circle(), [member('a', 'A'), member('b', null)], 'a');
    expect(r.avatars[1]!.name).toBe('b@example.com');
    expect(r.more).toBe(0);
  });

  it('N: one member (the owner alone) or none draws no avatars', () => {
    expect(paywallCircleFrom(circle(), [member('o', 'Maria')], 'o').avatars).toEqual([]);
    expect(paywallCircleFrom(circle(), [], 'o')).toEqual({ recipientName: 'Mom', avatars: [], more: 0 });
    expect(paywallCircleFrom(undefined, FIVE, 'o')).toEqual({ recipientName: null, avatars: [], more: 0 });
  });

  it('N: no name for self-care, for the recipient viewing, or for a blank name', () => {
    expect(paywallCircleFrom(circle({ is_self_care: true }), FIVE, 'o').recipientName).toBeNull();
    expect(paywallCircleFrom(circle({ is_care_recipient: true }), FIVE, 'r').recipientName).toBeNull();
    // The member flag alone (list field absent/false) also marks the viewer as the recipient.
    expect(paywallCircleFrom(circle(), FIVE, 'r').recipientName).toBeNull();
    expect(paywallCircleFrom(circle({ recipient_name: '   ' }), FIVE, 'o').recipientName).toBeNull();
    expect(paywallCircleFrom(circle({ recipient_name: '  Dad ' }), FIVE, 'o').recipientName).toBe('Dad');
  });
});

describe('pickPaywallCircleId', () => {
  const list = [{ id: 'a' }, { id: 'b' }];
  it('P: preferred, then last viewed, then the only circle', () => {
    expect(pickPaywallCircleId(list, 'b', 'a')).toBe('b');
    expect(pickPaywallCircleId(list, null, 'a')).toBe('a');
    expect(pickPaywallCircleId([{ id: 'x' }], null, null)).toBe('x');
  });
  it('N: ids not in the list never count; several circles and none open = no circle', () => {
    expect(pickPaywallCircleId(list, 'zzz', 'yyy')).toBeNull();
    expect(pickPaywallCircleId(list, null, null)).toBeNull();
    expect(pickPaywallCircleId(undefined, 'a', 'a')).toBeNull();
    expect(pickPaywallCircleId([], 'a', 'a')).toBeNull();
  });
});

describe('lastViewedCircle', () => {
  beforeEach(() => forgetViewedCircle());
  it('remembers and forgets', () => {
    expect(peekViewedCircle()).toBeNull();
    rememberViewedCircle('c1');
    expect(peekViewedCircle()).toBe('c1');
    rememberViewedCircle('');
    expect(peekViewedCircle()).toBe('c1');
    forgetViewedCircle();
    expect(peekViewedCircle()).toBeNull();
  });
});
