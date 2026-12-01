import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAnalyticsConsent, __resetAnalyticsConsentCache } from '../analyticsConsent';

// note_screen_opened / note_details_toggled / note_sheet_opened (owner 2026-11-30): enums and booleans
// only, never note text. Same names + props as mobile (docs/mocks-144/notes-composer/strings.md).

const capture = vi.fn();
vi.mock('posthog-js', () => ({
  default: {
    init: vi.fn(),
    register: vi.fn(),
    capture,
    identify: vi.fn(),
    reset: vi.fn(),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    captureException: vi.fn(),
  },
}));

async function load() {
  vi.resetModules();
  vi.doMock('@/lib/env', () => ({
    env: {
      VITE_SUPABASE_URL: 'https://test.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'anon',
      VITE_API_URL: 'http://localhost:3000',
      VITE_POSTHOG_KEY: 'phc_test',
    },
  }));
  const posthogModule = await import('posthog-js');
  const loader = await import('@/lib/posthogLoader');
  loader.__primePosthogForTests(posthogModule.default);
  return (await import('@/lib/analytics')).Analytics;
}

beforeEach(() => {
  capture.mockClear();
  __resetAnalyticsConsentCache();
  setAnalyticsConsent(true);
});
afterEach(() => {
  vi.doUnmock('@/lib/env');
});

describe('Analytics.note screen / details / sheet', () => {
  it('P: the three events carry exactly the documented properties', async () => {
    const A = await load();
    A.noteScreenOpened({ mode: 'edit', from: 'sheet' });
    A.noteScreenOpened({ mode: 'new', from: 'deep_link' });
    A.noteDetailsToggled({ expanded: true });
    A.noteSheetOpened({ from: 'ellipsis', canEdit: true, canDelete: false });
    expect(capture.mock.calls).toEqual([
      ['note_screen_opened', { mode: 'edit', from: 'sheet' }],
      ['note_screen_opened', { mode: 'new', from: 'deep_link' }],
      ['note_details_toggled', { expanded: true }],
      ['note_sheet_opened', { from: 'ellipsis', can_edit: true, can_delete: false }],
    ]);
  });

  it('N: a stray value never reaches PostHog as free text', async () => {
    const A = await load();
    A.noteScreenOpened({ mode: 'Mom fell today' as never, from: 'a@b.com' as never });
    A.noteSheetOpened({ from: 'free text' as never, canEdit: 'yes' as never, canDelete: 1 as never });
    A.noteDetailsToggled({ expanded: 'maybe' as never });
    expect(capture.mock.calls).toEqual([
      ['note_screen_opened', { mode: 'new', from: 'entry_line' }],
      ['note_sheet_opened', { from: 'card', can_edit: false, can_delete: false }],
      ['note_details_toggled', { expanded: false }],
    ]);
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/fell|@/);
  });
});
