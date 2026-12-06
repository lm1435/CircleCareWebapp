import { describe, expect, it } from 'vitest';
import { fullName } from '@/lib/personName';
import { fullNameOf } from '@/lib/asNeeded';
import { getLoggedByLabel } from '@/components/vitals/loggedBy';
import { eventAssigneeName } from '@/components/calendar/eventChipMeta';
import { memberDisplayName } from '@/components/members/useCareTeamManager';

const BLANKS = [null, undefined, '', '  '];

const builders: Array<[string, (first: string, last: string | null | undefined) => string | null]> = [
  ['fullName', (f, l) => fullName(f, l)],
  ['fullNameOf', (f, l) => fullNameOf({ first_name: f, last_name: l })],
  [
    'getLoggedByLabel',
    (f, l) => getLoggedByLabel({ users: { first_name: f, last_name: l } } as never, 'System'),
  ],
  [
    'eventAssigneeName',
    (f, l) => eventAssigneeName({ assigned_to_user: { first_name: f, last_name: l } } as never),
  ],
  ['memberDisplayName', (f, l) => memberDisplayName({ first_name: f, last_name: l } as never)],
];

describe.each(builders)('%s: a blank last name is never drawn', (_name, build) => {
  it.each(BLANKS)('last_name %j leaves the first name alone', (last) => {
    const out = build('Maria', last);
    expect(out).toBe('Maria');
    expect(out).not.toMatch(/null|undefined|\s$/);
  });

  it('draws a real last name after one space', () => {
    expect(build('Maria', 'Lopez')).toBe('Maria Lopez');
  });
});

describe('fullName', () => {
  it('keeps a lone last name with no leading space and returns empty for no name', () => {
    expect(fullName(null, ' Lopez ')).toBe('Lopez');
    expect(fullName('  ', null)).toBe('');
  });
});

describe('getLoggedByLabel fallback', () => {
  it('falls back to the system label when both parts are blank', () => {
    expect(getLoggedByLabel({ users: { first_name: '', last_name: null } } as never, 'System')).toBe(
      'System'
    );
  });
});
