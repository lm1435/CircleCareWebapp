import {
  circleLinkSource,
  decideCircleLinkNotMember,
  isLinkableCircleRoute,
  openLinkNotMemberState,
  readCircleLinkNotMember,
  type CircleLinkInput,
} from '@/lib/circleLinkNotMember';

const ID = '3f2b8c1e-9a4d-4e6b-8f10-2c7d5a9b0e44';
const OTHER = '11111111-2222-4333-8444-555555555555';

const base: CircleLinkInput = {
  circleId: ID,
  pathname: `/circles/${ID}/calendar`,
  accessLost: 'FORBIDDEN',
  seenThisSession: false,
  online: true,
  list: { isSuccess: true, isPending: false, ids: [OTHER] },
};
const decide = (over: Partial<CircleLinkInput> = {}) =>
  decideCircleLinkNotMember({ ...base, ...over });

describe('decideCircleLinkNotMember', () => {
  it('POSITIVE: list read OK and circle not in it -> show (FORBIDDEN)', () => {
    expect(decide()).toBe('show');
  });
  it('POSITIVE: NOT_FOUND shows too, on the bare circle home and on a nested route', () => {
    expect(decide({ accessLost: 'NOT_FOUND' })).toBe('show');
    expect(decide({ pathname: `/circles/${ID}` })).toBe('show');
    expect(decide({ pathname: `/circles/${ID}/providers/abc` })).toBe('show');
  });
  it('POSITIVE: an empty (but successfully read) list shows', () => {
    expect(decide({ list: { isSuccess: true, isPending: false, ids: [] } })).toBe('show');
  });
  it('NEGATIVE: the circle IS in the list -> no', () => {
    expect(decide({ list: { isSuccess: true, isPending: false, ids: [OTHER, ID] } })).toBe('no');
  });
  it('NEGATIVE: the circle read was not refused -> no', () => {
    expect(decide({ accessLost: null })).toBe('no');
  });
  it('NEGATIVE: list still loading -> wait (never show)', () => {
    expect(decide({ list: { isSuccess: false, isPending: true, ids: undefined } })).toBe('wait');
  });
  it('NEGATIVE: list read failed -> no', () => {
    expect(decide({ list: { isSuccess: false, isPending: false, ids: undefined } })).toBe('no');
    expect(decide({ list: { isSuccess: false, isPending: false, ids: [OTHER] } })).toBe('no');
  });
  it('NEGATIVE: offline -> no', () => {
    expect(decide({ online: false })).toBe('no');
  });
  it('NEGATIVE: malformed circle id (not a UUID) -> no', () => {
    expect(decide({ circleId: 'c1', pathname: '/circles/c1/calendar' })).toBe('no');
    expect(decide({ circleId: '../../x', pathname: '/circles/..%2F..%2Fx/notes' })).toBe('no');
  });
  it('NEGATIVE: unknown route shape -> no', () => {
    expect(decide({ pathname: `/circles/${ID}/nonsense` })).toBe('no');
    expect(decide({ pathname: `/other/${ID}/calendar` })).toBe('no');
  });
  it('NEGATIVE: invite / join flow route (welcome) -> no', () => {
    expect(decide({ pathname: `/circles/${ID}/welcome` })).toBe('no');
  });
  it('NEGATIVE: a circle lost while it was open (seen this session) -> no (access-removed state)', () => {
    expect(decide({ seenThisSession: true })).toBe('no');
  });
});

describe('isLinkableCircleRoute', () => {
  it('requires the param to match the path', () => {
    expect(isLinkableCircleRoute(ID, `/circles/${OTHER}/calendar`)).toBe(false);
    expect(isLinkableCircleRoute(undefined, '/circles')).toBe(false);
  });
});

describe('circleLinkSource', () => {
  it('?src= is an email link; otherwise a deep link', () => {
    expect(circleLinkSource('?src=weekly_digest')).toBe('email_link');
    expect(circleLinkSource('?date=2026-01-01')).toBe('deep_link');
    expect(circleLinkSource('')).toBe('deep_link');
  });
});

describe('readCircleLinkNotMember', () => {
  it('reads only the two known values', () => {
    expect(readCircleLinkNotMember({ circleLinkNotMember: 'email_link' })).toBe('email_link');
    expect(readCircleLinkNotMember({ circleLinkNotMember: 'x' })).toBeNull();
    expect(readCircleLinkNotMember(null)).toBeNull();
    expect(readCircleLinkNotMember({ fromSwitcher: true })).toBeNull();
  });
});

describe('openLinkNotMemberState (/open/<target>?c=)', () => {
  const open = (over: Partial<Parameters<typeof openLinkNotMemberState>[0]> = {}) =>
    openLinkNotMemberState({
      target: 'meds',
      circleId: ID,
      src: 'coach_meds',
      online: true,
      ids: [OTHER],
      ...over,
    });
  it('POSITIVE: not in the list -> email_link with src, deep_link without', () => {
    expect(open()).toEqual({ circleLinkNotMember: 'email_link' });
    expect(open({ src: 'none' })).toEqual({ circleLinkNotMember: 'deep_link' });
  });
  it('POSITIVE: an unrecognised target for a foreign circle still says why (same as mobile)', () => {
    expect(open({ target: 'unknown' })).not.toBeNull();
  });
  it('NEGATIVE: circle is mine, list unread, offline, no/malformed id, new-circle', () => {
    expect(open({ ids: [ID] })).toBeNull();
    expect(open({ ids: undefined })).toBeNull();
    expect(open({ online: false })).toBeNull();
    expect(open({ circleId: null })).toBeNull();
    expect(open({ circleId: 'abc' })).toBeNull();
    expect(open({ target: 'new-circle' })).toBeNull();
  });
});
