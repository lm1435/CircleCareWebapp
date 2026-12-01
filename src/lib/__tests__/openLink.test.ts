import { describe, expect, it } from 'vitest';
import {
  OPEN_LINK_TARGETS,
  parseOpenLink,
  resolveOpenLink,
  sanitizeOpenSrc,
  type OpenLinkRoute,
} from '../openLink';
import { isSafeReturnPath } from '../returnPath';

const C = 'c1_ABC-9';
const go = (target: string | undefined, search: string): OpenLinkRoute => resolveOpenLink(parseOpenLink(target, search));

describe('openLink: every target maps to the matching web page of circle c', () => {
  const TABLE: Array<[string, string]> = [
    ['today', `/circles/${C}`],
    ['meds', `/circles/${C}/meds`],
    ['history', `/circles/${C}/meds?tab=history`],
    ['report', `/circles/${C}/report?from=today`],
    ['vitals', `/circles/${C}/vitals`],
    ['calendar', `/circles/${C}/calendar`],
    ['tasks', `/circles/${C}/tasks`],
    ['notes', `/circles/${C}/notes`],
    ['emergency', `/circles/${C}/emergency`],
    ['documents', `/circles/${C}/documents`],
    ['members', `/circles/${C}/members`],
    ['activity', `/circles/${C}/activity`],
  ];

  it.each(TABLE)('P: %s -> %s', (target, path) => {
    expect(go(target, `?c=${C}&src=welcome`)).toEqual({ kind: 'circle', circleId: C, path });
  });

  it('P: the table covers every target except new-circle', () => {
    expect(TABLE.map(([t]) => t).sort()).toEqual(OPEN_LINK_TARGETS.filter((t) => t !== 'new-circle').sort());
  });

  it('P: new-circle needs no circle', () => {
    expect(go('new-circle', '')).toEqual({ kind: 'new_circle' });
    expect(go('new-circle', `?c=${C}`)).toEqual({ kind: 'new_circle' });
  });

  it('P: the target is case-insensitive', () => {
    expect(go('MEDS', `?c=${C}`)).toMatchObject({ path: `/circles/${C}/meds` });
  });

  it('N: no destination ever carries the src tag (never forwarded anywhere)', () => {
    for (const [t] of TABLE) {
      const r = go(t, `?c=${C}&src=weekly_digest`);
      expect(JSON.stringify(r)).not.toContain('weekly_digest');
      expect(JSON.stringify(r)).not.toContain('src');
    }
  });
});

describe('openLink: unknown target, missing or malformed circle', () => {
  it('P: an unknown target is that circle\'s Today, and parses as `unknown`', () => {
    expect(parseOpenLink('settings', `?c=${C}`).target).toBe('unknown');
    expect(go('settings', `?c=${C}`)).toEqual({ kind: 'circle', circleId: C, path: `/circles/${C}` });
    expect(go(undefined, `?c=${C}`)).toEqual({ kind: 'circle', circleId: C, path: `/circles/${C}` });
  });

  it('N: a missing c is the circle list, for every target', () => {
    for (const t of OPEN_LINK_TARGETS.filter((x) => x !== 'new-circle')) expect(go(t, '')).toEqual({ kind: 'circle_list' });
    expect(go('settings', '')).toEqual({ kind: 'circle_list' });
  });

  it.each([
    ['path traversal', '?c=../../x'],
    ['encoded traversal', '?c=..%2F..%2Fx'],
    ['slash', '?c=a/b'],
    ['empty', '?c='],
    ['spaces', '?c=a%20b'],
    ['too long', `?c=${'a'.repeat(65)}`],
    ['query injection', '?c=a%26b%3Dc'],
    ['two different values', `?c=${C}&c=other`],
  ])('N: a malformed c (%s) is the circle list, never a path', (_n, search) => {
    expect(go('meds', search)).toEqual({ kind: 'circle_list' });
  });

  it('N: a repeated c with the SAME value is fine', () => {
    expect(go('meds', `?c=${C}&c=${C}`)).toMatchObject({ kind: 'circle' });
  });

  it('N: an enormous query string is ignored, not parsed', () => {
    expect(go('meds', `?c=${C}&x=${'a'.repeat(3000)}`)).toEqual({ kind: 'circle_list' });
  });
});

describe('openLink: the src tag', () => {
  it.each([
    ['welcome', 'welcome'],
    ['Drip_D1', 'drip_d1'],
    ['a b<c>', 'abc'],
    ['', 'none'],
    ['!!!', 'none'],
    ['x'.repeat(60), 'x'.repeat(40)],
    ['"><script>alert(1)</script>', 'scriptalert1script'.slice(0, 40)],
  ])('sanitises %j -> %j', (raw, expected) => {
    expect(sanitizeOpenSrc(raw)).toBe(expected);
  });

  it('N: absent, repeated-different or non-string src is "none"', () => {
    expect(parseOpenLink('meds', `?c=${C}`).src).toBe('none');
    expect(parseOpenLink('meds', '?src=a&src=b').src).toBe('none');
    expect(sanitizeOpenSrc(undefined)).toBe('none');
    expect(sanitizeOpenSrc(42)).toBe('none');
  });

  it('P: the parsed src matches the token pattern, always', () => {
    for (const raw of ['ok', 'UP', 'a-b', '日本語', '%00', '__']) {
      expect(parseOpenLink('meds', `?src=${encodeURIComponent(raw)}`).src).toMatch(/^([a-z0-9_]{1,40}|none)$/);
    }
  });
});

describe('openLink: sign-in return path (AuthGuard parks the location; LoginPage returns to it)', () => {
  it('P: an /open URL with target, c and src is a safe return path', () => {
    expect(isSafeReturnPath(`/open/meds?c=${C}&src=weekly_digest`)).toBe(true);
    expect(isSafeReturnPath('/open')).toBe(true);
  });
  it('N: a protocol-relative lookalike is not', () => {
    expect(isSafeReturnPath('//open/meds')).toBe(false);
  });
});
