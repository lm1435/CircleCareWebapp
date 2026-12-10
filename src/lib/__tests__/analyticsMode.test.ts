import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  analyticsCollectionAllowed,
  collectionAllowed,
  currentAnalyticsMode,
  identifyAllowed,
} from '../analyticsMode';

/**
 * 1.4.6 (owner decision 2026-12-05): there is no usage-data consent. The client
 * is anonymous for EVERYONE, including accounts that had agreed before. Every
 * case here turns red under mutation (flip identifyAllowed or the mode).
 */
describe('analytics mode (anonymous for everyone)', () => {
  it('P: the only mode is anonymous and it collects events', () => {
    expect(currentAnalyticsMode()).toBe('anonymous');
    expect(collectionAllowed('anonymous')).toBe(true);
    expect(analyticsCollectionAllowed()).toBe(true);
  });

  it('N: never identifies. identify() is what joins data to a named account', () => {
    expect(identifyAllowed('anonymous')).toBe(false);
    expect(identifyAllowed(currentAnalyticsMode())).toBe(false);
  });

  it('N: a legacy "agreed" value left in localStorage by an older build changes nothing', () => {
    localStorage.setItem('cc_analytics_enabled', 'true');
    localStorage.setItem('analytics_consent_owner', 'user-1');
    expect(currentAnalyticsMode()).toBe('anonymous');
    expect(identifyAllowed(currentAnalyticsMode())).toBe(false);
  });
});

describe('unreadable storage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('N: a localStorage that throws cannot make the client identify', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(currentAnalyticsMode()).toBe('anonymous');
    expect(identifyAllowed(currentAnalyticsMode())).toBe(false);
  });
});
