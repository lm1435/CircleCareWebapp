import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import enAuth from '@/i18n/en/auth.json';
import esAuth from '@/i18n/es/auth.json';
import enProfile from '@/i18n/en/profile.json';
import esProfile from '@/i18n/es/profile.json';
import { SETTINGS_PAGES, SETTINGS_ROWS } from '../settingsSections';

/**
 * 1.4.6 (owner decision 2026-12-05): the usage-data consent is removed. No
 * question, no Settings switch, analytics anonymous for EVERYONE (accounts that
 * had agreed included). Health-data and marketing consent are different things
 * and stay. Behaviour (never identifies, ids stripped, memory persistence) is
 * pinned in analyticsMode.test.ts, identifyNoPersonTraits.test.ts,
 * posthogConsentIntegration.test.ts and posthogUrlRedaction.test.ts.
 */
const SRC = join(__dirname, '../..');
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');

describe('no screen asks for or stores usage-data consent', () => {
  it.each([
    'lib/analyticsConsent.ts',
    'lib/analyticsConsentSync.ts',
    'lib/analyticsConsentDecision.ts',
    'lib/analyticsConsentServerReconcile.ts',
    'lib/pendingAnalyticsConsent.ts',
    'components/auth/AnalyticsConsentBox.tsx',
  ])('P: %s no longer exists', (rel) => {
    expect(existsSync(join(SRC, rel))).toBe(false);
  });

  it('N: no EN or ES copy asks the question (sign-up checkbox or Settings switch)', () => {
    expect((enAuth as any).signup.analytics).toBeUndefined();
    expect((esAuth as any).signup.analytics).toBeUndefined();
    expect((enProfile as any).analytics).toBeUndefined();
    expect((esProfile as any).analytics).toBeUndefined();
  });

  it('N: there is no Privacy settings row or page (it only held the usage-data switch)', () => {
    expect(SETTINGS_ROWS as readonly string[]).not.toContain('privacy');
    expect(SETTINGS_PAGES as readonly string[]).not.toContain('privacy');
  });

  it.each(['pages/ProfilePage.tsx', 'pages/SignUpPage.tsx', 'pages/LoginPage.tsx', 'pages/AuthCallbackPage.tsx', 'store/authStore.ts'])(
    'N: %s never reads, records or syncs a usage-data answer',
    (rel) => {
      const code = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code).not.toMatch(/AnalyticsConsent|analyticsConsent|withdraw-analytics|restore-analytics/);
    },
  );

  it('N: the API client no longer calls the withdraw / restore routes', () => {
    expect(read('api/users.ts')).not.toMatch(/analytics-consent|analytics_consent/);
  });
});

describe('health and marketing consent are unchanged', () => {
  it('P: the sign-up boxes still carry the health-data box for Europe', () => {
    expect(read('components/auth/SignupConsentBoxes.tsx')).toMatch(/fr-health-box/);
  });

  it('P: the sign-up page still queues the marketing answer for the new account', () => {
    expect(read('pages/SignUpPage.tsx')).toMatch(/queueEmailPreferencesForSignup/);
  });
});
