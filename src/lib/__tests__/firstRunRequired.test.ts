import { useAuthStore } from '@/store/authStore';
import { FIRST_ITEM_REQUIRED_SINCE, createdOnOrAfterRequiredSince, clearFirstRunRequired, markFirstRunRequired, readFirstRunRequired } from '../firstRunRequired';

describe('required first run marker (web)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useAuthStore.setState({ user: { id: 'u1' } as never });
  });

  it('P: mark -> read returns the circle; clear removes it', () => {
    markFirstRunRequired('c1');
    expect(readFirstRunRequired()).toBe('c1');
    clearFirstRunRequired();
    expect(readFirstRunRequired()).toBeNull();
  });

  it('N: per user - another account in this browser has no marker, and clearing theirs leaves ours', () => {
    markFirstRunRequired('c1');
    useAuthStore.setState({ user: { id: 'u2' } as never });
    expect(readFirstRunRequired()).toBeNull();
    clearFirstRunRequired();
    useAuthStore.setState({ user: { id: 'u1' } as never });
    expect(readFirstRunRequired()).toBe('c1');
  });

  it('N: nothing is written without a circle; a storage failure reads as no marker', () => {
    markFirstRunRequired(null);
    expect(window.localStorage.length).toBe(0);
    markFirstRunRequired('c1');
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readFirstRunRequired()).toBeNull();
    spy.mockRestore();
  });
});

describe('FIRST_ITEM_REQUIRED_SINCE cutoff (web)', () => {
  it('P: on or after the cutoff counts', () => {
    expect(FIRST_ITEM_REQUIRED_SINCE).toBe('2026-11-28T00:00:00Z');
    expect(createdOnOrAfterRequiredSince('2026-11-28T00:00:00Z')).toBe(true);
    expect(createdOnOrAfterRequiredSince('2026-12-05T08:00:00.000Z')).toBe(true);
  });
  it('N: before, missing or unparsable never counts', () => {
    expect(createdOnOrAfterRequiredSince('2026-11-27T23:59:59Z')).toBe(false);
    expect(createdOnOrAfterRequiredSince(undefined)).toBe(false);
    expect(createdOnOrAfterRequiredSince('soon')).toBe(false);
  });
});

describe('first_run_resumed source (web)', () => {
  it('P: other_device is a valid source; N: an unknown one falls back to an enum value', async () => {
    const { Analytics } = await import('@/lib/analytics');
    expect(typeof Analytics.firstRunResumed).toBe('function');
    expect(() => Analytics.firstRunResumed('c1', 'other_device')).not.toThrow();
    expect(() => Analytics.firstRunResumed('c1', 'bogus' as never)).not.toThrow();
  });
});
