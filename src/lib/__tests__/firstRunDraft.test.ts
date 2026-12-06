import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CREATE_KEY_RE,
  FIRST_RUN_DRAFT_KEY,
  FIRST_RUN_DRAFT_TTL_MS,
  bindFirstRunDraft,
  clearFirstRun,
  isFirstRunStarted,
  peekFirstRunDraft,
  setFirstRunDraft,
  setFirstRunItem,
  takeFirstRunDraft,
  updateFirstRunDraft,
  type FirstRunItemDraft,
} from '../firstRunDraft';
import { DEFAULT_REMINDERS } from '../firstRunItem';

// 1.4.6 (contract decision 5): the first run's answers live in sessionStorage `cc.firstRun.draft` so they survive
// the Apple / Google full-page redirect and a reload; 7-day TTL; deleted after send, on sign-out, on the invite
// path and when the account already has a circle.

const MED: FirstRunItemDraft = {
  type: 'medication',
  title: 'Metformin',
  repeat: 'daily',
  date: '2026-12-05',
  times: ['08:00', '21:00'],
  reminders: DEFAULT_REMINDERS,
};

beforeEach(() => {
  clearFirstRun();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('firstRunDraft (1.4.6 sessionStorage draft)', () => {
  it('POSITIVE: a name is kept (trimmed) and read once on take', () => {
    setFirstRunDraft({ recipientName: '  Rosa ', isSelfCare: false });
    expect(peekFirstRunDraft()).toMatchObject({ recipientName: 'Rosa', isSelfCare: false });
    expect(takeFirstRunDraft()).toMatchObject({ recipientName: 'Rosa' });
    expect(peekFirstRunDraft()).toBeNull();
  });

  it('POSITIVE: the draft survives a redirect (it is in sessionStorage under cc.firstRun.draft, re-read fresh)', () => {
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false, relationship: 'parent' });
    updateFirstRunDraft({ need: 'medication' });
    setFirstRunItem(MED);
    const raw = window.sessionStorage.getItem(FIRST_RUN_DRAFT_KEY);
    expect(raw).not.toBeNull();
    // Simulate the page reload: only storage remains.
    const reread = peekFirstRunDraft();
    expect(reread).toMatchObject({
      v: 2,
      recipientName: 'Rosa',
      relationship: 'parent',
      need: 'medication',
      item: { title: 'Metformin', times: ['08:00', '21:00'] },
    });
    expect(window.localStorage.length).toBe(0);
  });

  it('POSITIVE: each answer mints a valid Idempotency-Key; a new answer gets a new key, the same answer keeps it', () => {
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    const first = peekFirstRunDraft()!.createKey;
    expect(first).toMatch(CREATE_KEY_RE);
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    expect(peekFirstRunDraft()!.createKey).toBe(first);
    setFirstRunDraft({ recipientName: 'Ana', isSelfCare: false });
    expect(peekFirstRunDraft()!.createKey).not.toBe(first);
  });

  it('POSITIVE: an item gets one stable key per request (one per medication time)', () => {
    setFirstRunItem(MED);
    const keys = peekFirstRunDraft()!.itemKeys;
    expect(keys).toHaveLength(2);
    keys.forEach((k) => expect(k).toMatch(CREATE_KEY_RE));
    expect(new Set(keys).size).toBe(2);
    // Reading again never changes them.
    expect(peekFirstRunDraft()!.itemKeys).toEqual(keys);
  });

  it('POSITIVE: Skip for now marks the item skipped, with no keys', () => {
    setFirstRunItem(null);
    expect(peekFirstRunDraft()).toMatchObject({ item: null, itemSkipped: true, itemKeys: [] });
  });

  it('POSITIVE: "It\'s for me" stores self-care with no name and relationship self', () => {
    setFirstRunDraft({ recipientName: null, isSelfCare: true });
    expect(peekFirstRunDraft()).toMatchObject({ recipientName: null, isSelfCare: true, relationship: 'self' });
  });

  it('NEGATIVE: an empty or whitespace-only name is never stored', () => {
    setFirstRunDraft({ recipientName: '', isSelfCare: false });
    expect(peekFirstRunDraft()).toBeNull();
    setFirstRunDraft({ recipientName: '   ', isSelfCare: false });
    expect(peekFirstRunDraft()).toBeNull();
  });

  it('NEGATIVE: nothing goes to localStorage (a shared device keeps nothing after the tab closes)', () => {
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    setFirstRunItem(MED);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('Rosa');
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('Metformin');
    expect(isFirstRunStarted()).toBe(true);
  });

  it('NEGATIVE: a draft older than 7 days is dropped on read, and deleted from storage', () => {
    const t0 = 1_000_000;
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false }, t0);
    expect(peekFirstRunDraft(t0 + FIRST_RUN_DRAFT_TTL_MS)).not.toBeNull();
    expect(peekFirstRunDraft(t0 + FIRST_RUN_DRAFT_TTL_MS + 1)).toBeNull();
    expect(window.sessionStorage.getItem(FIRST_RUN_DRAFT_KEY)).toBeNull();
    expect(peekFirstRunDraft(t0)).toBeNull();
  });

  it('NEGATIVE: a malformed or old-version draft is deleted, never used', () => {
    window.sessionStorage.setItem(FIRST_RUN_DRAFT_KEY, JSON.stringify({ v: 1, recipientName: 'Rosa' }));
    expect(peekFirstRunDraft()).toBeNull();
    expect(window.sessionStorage.getItem(FIRST_RUN_DRAFT_KEY)).toBeNull();
    window.sessionStorage.setItem(FIRST_RUN_DRAFT_KEY, '{not json');
    expect(peekFirstRunDraft()).toBeNull();
  });

  it('NEGATIVE: a draft bound to another account (shared browser) is deleted at sign-in', () => {
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    bindFirstRunDraft('user-a');
    expect(peekFirstRunDraft()?.userId).toBe('user-a');
    bindFirstRunDraft('user-a');
    expect(peekFirstRunDraft()).not.toBeNull();
    bindFirstRunDraft('user-b');
    expect(peekFirstRunDraft()).toBeNull();
  });

  it('NEGATIVE: clearFirstRun drops the draft and the started marker', () => {
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    clearFirstRun();
    expect(peekFirstRunDraft()).toBeNull();
    expect(isFirstRunStarted()).toBe(false);
  });

  it('NEGATIVE: sign-out clears it (authStore local teardown calls clearFirstRun) - source guard', () => {
    const src = readFileSync(join(__dirname, '../../store/authStore.ts'), 'utf8');
    const teardown = src.slice(src.indexOf('function clearLocalSession'));
    expect(teardown.slice(0, 3000)).toContain('clearFirstRun();');
  });

  it('NEGATIVE: the invite path clears it (InviteLandingPage sign-up and sign-in) - source guard', () => {
    const src = readFileSync(join(__dirname, '../../pages/InviteLandingPage.tsx'), 'utf8');
    const create = src.slice(src.indexOf('const handleCreateAccount'));
    expect(create.slice(0, 400)).toContain('clearFirstRun();');
    const signIn = src.slice(src.indexOf('const handleSignIn'));
    expect(signIn.slice(0, 400)).toContain('clearFirstRun();');
  });
});
