import {
  TERMS_ASK_PENDING_KEY,
  clearNewAccountAsk,
  forgetNewAccountAskMemoryForTests,
  newAccountAskFor,
  resetNewAccountAskForTests,
  setNewAccountAsk,
} from '@/lib/newAccountAsk';

describe('new-account Terms ask survives a closed tab (1.4.6, mobile twin terms_ask_pending)', () => {
  beforeEach(() => {
    resetNewAccountAskForTests();
    localStorage.clear();
  });

  it('POSITIVE: stores ONLY account id + provider, and a fresh page (memory gone) asks again for that account', () => {
    setNewAccountAsk({ userId: 'u-1', provider: 'google' });
    expect(localStorage.getItem(TERMS_ASK_PENDING_KEY)).toBe('u-1:google');
    forgetNewAccountAskMemoryForTests();
    expect(newAccountAskFor('u-1')).toEqual({ userId: 'u-1', provider: 'google' });
  });

  it('NEGATIVE: a different account never gets the ask, and its arrival clears it', () => {
    setNewAccountAsk({ userId: 'u-1', provider: 'apple' });
    forgetNewAccountAskMemoryForTests();
    expect(newAccountAskFor('u-2')).toBeNull();
    expect(localStorage.getItem(TERMS_ASK_PENDING_KEY)).toBeNull();
    expect(newAccountAskFor('u-1')).toBeNull();
  });

  it('NEGATIVE: once recorded (or signed out) it is gone from memory and storage', () => {
    setNewAccountAsk({ userId: 'u-1', provider: 'apple' });
    clearNewAccountAsk();
    expect(localStorage.getItem(TERMS_ASK_PENDING_KEY)).toBeNull();
    expect(newAccountAskFor('u-1')).toBeNull();
  });

  it('NEGATIVE: no signed-in account, or a malformed value, asks nothing', () => {
    setNewAccountAsk({ userId: 'u-1', provider: 'apple' });
    expect(newAccountAskFor(undefined)).toBeNull();
    resetNewAccountAskForTests();
    localStorage.setItem(TERMS_ASK_PENDING_KEY, 'u-1:facebook');
    expect(newAccountAskFor('u-1')).toBeNull();
  });
});
