import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import '@/i18n';
import ProfilePage from '@/pages/ProfilePage';
import type { User, UnitPreferences } from '@/api/users';
import { setAnalyticsConsent, __resetAnalyticsConsentCache } from '@/lib/analyticsConsent';
import { clickTwice } from '@/test/doubleSubmit';

// Stage 7 Task 7.6 — ProfilePage tests. The Stage 7 hooks are unit-tested in
// useProfile.test.tsx; here we assert the PAGE wires them correctly: a toggle
// fires the right hook, the language radio fires useUpdateProfile({language}),
// and delete-account confirm runs the hook → clears the cache → signOut →
// redirect. Hooks + auth store + read api fns are mocked.

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

// Read api fns the page calls via useQuery.
const USER: User = {
  id: 'u1',
  email: 'sam@example.com',
  first_name: 'Sam',
  last_name: 'Doe',
  timezone: 'America/Denver',
  language: 'en',
  notification_preferences: {
    medication_confirmations: true,
    missed_medications: true,
    task_assignments: true,
    appointment_reminders: true,
    activity_updates: true,
    chat_messages: true,
    note_nudges: true,
  },
  quiet_hours_start: null,
  quiet_hours_end: null,
  email_digest_enabled: false,
  email_digest_day: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};
const UNITS: UnitPreferences = { weight_unit: 'lbs', glucose_unit: 'mg/dL' };

// Mutable so the quiet-hours tests can seed a user whose Postgres TIME columns
// come back WITH seconds. Reset to USER in beforeEach.
let currentUser: User = USER;

vi.mock('@/api/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/users')>();
  return {
    ...actual,
    getCurrentUser: vi.fn(() => Promise.resolve(currentUser)),
    getUnitPreferences: vi.fn(() => Promise.resolve(UNITS)),
    // PK10 helper read: nobody depends on the owner's zone in these tests.
    getTimezoneDependentCircles: vi.fn(() => Promise.resolve([])),
    // The name form's own save (inline error, no hook toast).
    updateProfile: (data: unknown) => mockUpdateProfileRequest(data),
  };
});
const mockUpdateProfileRequest = vi.fn();

// Mutation hooks — capture the mutate calls.
const updateProfile = vi.fn();
const updateNotif = vi.fn();
const updateQuiet = vi.fn();
const updateUnits = vi.fn();
const updateDigest = vi.fn();
const deleteAccount = vi.fn();
const deleteReset = vi.fn();
// Mutable so the delete-failure test can flip the mutation into its error state.
let deleteAccountState: { isError: boolean } = { isError: false };
vi.mock('@/hooks/useProfile', () => ({
  useUpdateProfile: () => ({ mutate: updateProfile, isPending: false }),
  useUpdateAvatarColor: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateNotificationPrefs: () => ({ mutate: updateNotif, isPending: false }),
  useUpdateQuietHours: () => ({ mutate: updateQuiet, isPending: false }),
  useUpdateUnitPrefs: () => ({ mutate: updateUnits, isPending: false }),
  useUpdateEmailDigest: () => ({ mutate: updateDigest, isPending: false }),
  useDeleteAccount: () => ({
    mutate: deleteAccount,
    isPending: false,
    isError: deleteAccountState.isError,
    reset: deleteReset,
  }),
}));

// Subscription tier read (drives the email-digest premium note visibility).
let subscriptionTier: 'free' | 'premium' = 'free';
vi.mock('@/hooks/useSubscriptionStatus', () => ({
  useSubscriptionStatus: () => ({ data: { tier: subscriptionTier } }),
}));

// Circles drive who sees the weekly-summary section (mobile parity).
let mockCircles: Array<{ role: 'owner' | 'member'; is_premium_circle: boolean }> = [
  { role: 'owner', is_premium_circle: false },
];
vi.mock('@/hooks/useCircles', () => ({
  useCircles: () => ({ data: mockCircles }),
}));
const promptUpgrade = vi.fn();
vi.mock('@/hooks/usePremiumGate', () => ({
  usePremiumGate: () => ({ promptUpgrade, promptLapsed: vi.fn() }),
}));

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

const signOut = vi.fn(() => Promise.resolve());
vi.mock('@/store/authStore', () => ({
  useAuthStore: (
    selector: (s: { signOut: () => Promise<void>; user: { id: string } | null }) => unknown
  ) => selector({ signOut, user: { id: 'u1' } }),
}));

// Analytics-consent server sync: assert the page calls it with the right
// (enabled, userId) pair without exercising the real network call.
const syncAnalyticsConsent = vi.fn((_enabled: boolean, _userId: string) => Promise.resolve());
vi.mock('@/lib/analyticsConsentSync', () => ({
  syncAnalyticsConsent: (enabled: boolean, userId: string) => syncAnalyticsConsent(enabled, userId),
}));

const mockGroupToggled = vi.fn();
const mockLanguageChanged = vi.fn();
const mockAccountDeleted = vi.fn();
vi.mock('@/lib/analytics', () => ({
  Analytics: {
    notificationGroupToggled: (...args: unknown[]) => mockGroupToggled(...args),
    languageChanged: (...args: unknown[]) => mockLanguageChanged(...args),
    accountDeleted: (...args: unknown[]) => mockAccountDeleted(...args),
    errorOccurred: vi.fn(),
    settingsSectionViewed: vi.fn(),
    themePreferenceChanged: vi.fn(),
    registerThemeProperties: vi.fn(),
  },
}));

// Design pass 2026-11-08: each settings block lives on its own page at
// `/profile/:section`; the list itself is `/profile` (ProfilePage.settingsList.test.tsx).
function renderPage(path = '/profile') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const clearSpy = vi.spyOn(queryClient, 'clear');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/profile" element={children} />
          <Route path="/profile/:section" element={children} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  render(<ProfilePage />, { wrapper });
  return { clearSpy };
}

beforeEach(() => {
  vi.clearAllMocks();
  deleteAccountState = { isError: false };
  subscriptionTier = 'free';
  mockCircles = [{ role: 'owner', is_premium_circle: false }];
  promptUpgrade.mockClear();
  currentUser = USER;
  localStorage.clear();
  __resetAnalyticsConsentCache();
});

describe('ProfilePage', () => {
  // Owner 2026-11-08 (mobile parity): "How does this work?" only while quiet hours are not set up.
  describe('quiet hours help link', () => {
    it('shows while quiet hours are off', async () => {
      renderPage('/profile/quietHours');
      expect(await screen.findByTestId('how-does-this-work-quiet-hours')).toBeInTheDocument();
    });

    it('hides once quiet hours are set', async () => {
      currentUser = { ...USER, quiet_hours_start: '22:00:00', quiet_hours_end: '07:00:00' };
      renderPage('/profile/quietHours');
      await screen.findByRole('heading', { level: 1 });
      expect(screen.queryByTestId('how-does-this-work-quiet-hours')).toBeNull();
    });
  });

  // Notification settings: 8 per-key switches -> groups
  // (docs/plans/notification-settings-4-groups.md). Storage is unchanged; a
  // group tap PATCHes every child key (+ the event_notes pin for Tasks).
  // 1.4.2: the Medications group is split into "Doses taken" (medication_confirmations)
  // and "Doses not marked" (missed_medications), each its own switch and its own key.
  describe('notification groups', () => {
    const GROUP_NAMES = [
      /^Doses taken/i,
      /^Doses not marked/i,
      /^Tasks & appointments/i,
      /^Notes/i,
      /^Daily update & tips/i,
    ];
    const TAKEN = GROUP_NAMES[0];
    const NOT_MARKED = GROUP_NAMES[1];
    const RETIRED = [
      /^Medications$/i,
      /Medication confirmations/i,
      /Unmarked medications/i,
      /Task assignments/i,
      /Appointment reminders/i,
      /Notes on events/i,
      /After-visit reminders/i,
      // Renamed for the daily update (plan §2.3): same key, new label.
      /^Tips & suggestions/i,
      /Daily care notes/i,
    ];
    const seed = (prefs: Record<string, boolean>) => {
      currentUser = {
        ...USER,
        notification_preferences: { ...USER.notification_preferences, ...prefs },
      };
    };

    it('renders the group switches in order (Doses taken, Doses not marked first), none of the retired labels', async () => {
      renderPage('/profile/alerts');
      await screen.findByRole('switch', { name: GROUP_NAMES[0] });
      const names = screen
        .getAllByRole('switch')
        .map((el) => el.getAttribute('aria-labelledby'))
        .map((id) => document.getElementById(id!)?.textContent ?? '');
      expect(names.slice(0, 5)).toEqual([
        'Doses taken',
        'Doses not marked',
        'Tasks & appointments',
        'Notes',
        'Daily update & tips',
      ]);
      for (const retired of RETIRED) {
        expect(screen.queryByRole('switch', { name: retired })).toBeNull();
      }
    });

    it('all groups ON when keys are absent (!== false), with no status line', async () => {
      seed({});
      currentUser = {
        ...USER,
        notification_preferences: {
          activity_updates: true,
          chat_messages: true,
        } as User['notification_preferences'],
      };
      renderPage('/profile/alerts');
      for (const name of GROUP_NAMES) {
        expect(await screen.findByRole('switch', { name })).toHaveAttribute('aria-checked', 'true');
      }
      expect(screen.queryByText('Some turned off')).toBeNull();
    });

    it('a group is OFF only when every child is false (fixes the old raw === true read)', async () => {
      seed({ event_notes: false, care_notes: false });
      renderPage('/profile/alerts');
      expect(await screen.findByRole('switch', { name: GROUP_NAMES[3] })).toHaveAttribute(
        'aria-checked',
        'false'
      );
      expect(screen.getByRole('switch', { name: GROUP_NAMES[2] })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(screen.queryByText('Some turned off')).toBeNull();
    });

    it('mixed fixture: group ON, "Some turned off" visible and inside the accessible description', async () => {
      seed({ care_notes: false });
      renderPage('/profile/alerts');
      const notes = await screen.findByRole('switch', { name: GROUP_NAMES[3] });
      expect(notes).toHaveAttribute('aria-checked', 'true');
      expect(screen.getAllByText('Some turned off')).toHaveLength(1);
      expect(notes).toHaveAccessibleDescription(/When someone adds a note/);
      expect(notes).toHaveAccessibleDescription(/Some turned off/);
      expect(screen.getByRole('switch', { name: TAKEN })).not.toHaveAccessibleDescription(
        /Some turned off/
      );
    });

    // P (split preserves old values): a user who had turned off ONLY the not-marked key keeps
    // exactly that — Doses taken ON, Doses not marked OFF, neither "mixed".
    it('P split: old values are preserved per key (missed_medications off -> Doses not marked off, Doses taken on)', async () => {
      seed({ missed_medications: false });
      renderPage('/profile/alerts');
      expect(await screen.findByRole('switch', { name: TAKEN })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('switch', { name: NOT_MARKED })).toHaveAttribute('aria-checked', 'false');
      expect(screen.queryByText('Some turned off')).toBeNull();
    });

    it('P split: old switch fully off -> both new switches off (never turns on what a user turned off)', async () => {
      seed({ medication_confirmations: false, missed_medications: false });
      renderPage('/profile/alerts');
      expect(await screen.findByRole('switch', { name: TAKEN })).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByRole('switch', { name: NOT_MARKED })).toHaveAttribute('aria-checked', 'false');
    });

    it('P split: Doses taken off saves ONLY medication_confirmations, with no confirm', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: TAKEN }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(updateNotif).toHaveBeenCalledTimes(1);
      expect(updateNotif.mock.calls[0][0]).toEqual({ medication_confirmations: false });
      expect(mockGroupToggled).toHaveBeenCalledWith({
        group: 'doses_taken',
        enabled: false,
        was_mixed: false,
      });
    });

    it('Doses not marked click opens the confirm; "Keep on" does not write and the switch stays ON', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      const notMarked = await screen.findByRole('switch', { name: NOT_MARKED });
      await user.click(notMarked);

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Turn off medication alerts?')).toBeInTheDocument();
      expect(
        within(dialog).getByText("You won't be told when a dose isn't marked. Turn off anyway?")
      ).toBeInTheDocument();
      // The confirm comes BEFORE any write.
      expect(updateNotif).not.toHaveBeenCalled();

      // The Modal's close X carries the cancel label as its aria-label too; the
      // footer button is the one with visible text.
      await user.click(within(dialog).getByText('Keep on', { selector: 'button' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(updateNotif).not.toHaveBeenCalled();
      expect(notMarked).toHaveAttribute('aria-checked', 'true');
      expect(mockGroupToggled).toHaveBeenCalledWith({
        group: 'doses_not_marked',
        enabled: false,
        was_mixed: false,
        confirmed: false,
      });
    });

    it('P split: Doses not marked "Turn off" saves ONLY missed_medications (Doses taken untouched)', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: NOT_MARKED }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Turn off' }));

      expect(updateNotif).toHaveBeenCalledTimes(1);
      expect(updateNotif.mock.calls[0][0]).toEqual({ missed_medications: false });
      expect(mockGroupToggled).toHaveBeenCalledWith({
        group: 'doses_not_marked',
        enabled: false,
        was_mixed: false,
        confirmed: true,
      });
    });

    it('turning Doses not marked ON never opens the confirm and saves only its key', async () => {
      seed({ missed_medications: false });
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: NOT_MARKED }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(updateNotif.mock.calls[0][0]).toEqual({ missed_medications: true });
    });

    it('Tasks off sends the 4-key body with event_notes pinned true (absent)', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[2] }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(updateNotif).toHaveBeenCalledTimes(1);
      expect(updateNotif.mock.calls[0][0]).toEqual({
        task_assignments: false,
        appointment_reminders: false,
        note_nudges: false,
        event_notes: true,
      });
    });

    it('Tasks off pins event_notes to its stored false', async () => {
      seed({ event_notes: false, care_notes: false });
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[2] }));
      expect(updateNotif.mock.calls[0][0]).toEqual({
        task_assignments: false,
        appointment_reminders: false,
        note_nudges: false,
        event_notes: false,
      });
    });

    it('Notes off sends exactly event_notes + care_notes, never note_nudges', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[3] }));
      expect(updateNotif).toHaveBeenCalledTimes(1);
      expect(updateNotif.mock.calls[0][0]).toEqual({ event_notes: false, care_notes: false });
      expect(Object.keys(updateNotif.mock.calls[0][0])).not.toContain('note_nudges');
    });

    it('a mixed Notes group tap turns the whole group off', async () => {
      seed({ care_notes: false });
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[3] }));
      expect(updateNotif.mock.calls[0][0]).toEqual({ event_notes: false, care_notes: false });
      expect(mockGroupToggled).toHaveBeenCalledWith({
        group: 'notes',
        enabled: false,
        was_mixed: true,
      });
    });

    it('Tips sends exactly one key', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[4] }));
      expect(updateNotif.mock.calls[0][0]).toEqual({ tips_and_suggestions: false });
    });

    it('Daily update & tips off reports notification_group_toggled with group=tips, enabled=false (no confirm)', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[4] }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mockGroupToggled).toHaveBeenCalledTimes(1);
      expect(mockGroupToggled).toHaveBeenCalledWith({ group: 'tips', enabled: false, was_mixed: false });
    });

    it('Daily update & tips back on reports enabled=true', async () => {
      seed({ tips_and_suggestions: false });
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[4] }));
      expect(mockGroupToggled).toHaveBeenCalledWith({ group: 'tips', enabled: true, was_mixed: false });
    });

    it('toasts success after a group write', async () => {
      const user = userEvent.setup();
      renderPage('/profile/alerts');
      await user.click(await screen.findByRole('switch', { name: GROUP_NAMES[4] }));
      act(() => updateNotif.mock.calls[0][1].onSuccess());
      expect(showToast).toHaveBeenCalledWith('Notification preferences updated.', 'success');
    });
  });

  it('offers all eight registry languages in picker order, each as its endonym', async () => {
    renderPage('/profile/language');
    const group = await screen.findByRole('radiogroup', { name: 'Language' });
    const names = within(group)
      .getAllByRole('radio')
      .map((r) => r.getAttribute('aria-label') ?? r.closest('label')?.textContent?.trim() ?? '');
    expect(names).toEqual([
      'English',
      'Español',
      'Français',
      'Français (Canada)',
      'Deutsch',
      'Italiano',
      'Português (Brasil)',
      'Português (Portugal)',
    ]);
  });

  it('picking Français (Canada) saves the exact variant code', async () => {
    const user = userEvent.setup();
    renderPage('/profile/language');
    await user.click(await screen.findByRole('radio', { name: 'Français (Canada)' }));
    expect(updateProfile.mock.calls[0][0]).toEqual({ language: 'fr-CA' });
  });

  it('fires useUpdateProfile({language}) when the language radio changes', async () => {
    const user = userEvent.setup();
    renderPage('/profile/language');

    const spanish = await screen.findByRole('radio', { name: 'Español' });
    await user.click(spanish);

    expect(updateProfile).toHaveBeenCalledTimes(1);
    expect(updateProfile.mock.calls[0][0]).toEqual({ language: 'es' });
  });

  it('fires Analytics.languageChanged on a successful language update', async () => {
    updateProfile.mockImplementation((_vars, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    const user = userEvent.setup();
    renderPage('/profile/language');

    const spanish = await screen.findByRole('radio', { name: 'Español' });
    await user.click(spanish);

    expect(mockLanguageChanged).toHaveBeenCalledWith('es');
  });

  it('delete-account confirm runs useDeleteAccount, clears cache, signs out, and redirects', async () => {
    const user = userEvent.setup();
    // Make the hook invoke its onSuccess so the cache-clear + signOut path runs.
    deleteAccount.mockImplementation((_vars, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    const { clearSpy } = renderPage('/profile/account');

    // Open the danger-zone confirm dialog.
    const cta = await screen.findByRole('button', { name: 'Delete my account' });
    await user.click(cta);

    // Confirm inside the dialog.
    const confirm = await screen.findByRole('button', { name: 'Delete account' });
    await user.click(confirm);

    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(clearSpy).toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/login', { replace: true }));

    // account_deleted must be queued BEFORE signOut() resets analytics.
    expect(mockAccountDeleted).toHaveBeenCalledTimes(1);
    expect(
      mockAccountDeleted.mock.invocationCallOrder[0]
    ).toBeLessThan(signOut.mock.invocationCallOrder[0]);
  });

  it('keeps the confirm dialog open with the failure visible when deletion errors', async () => {
    const user = userEvent.setup();
    // The mutation is in its error state (a delete attempt failed). The mocked
    // hook isn't reactive, so we seed the state before render. Also pin the
    // mutate implementation to a no-op — clearAllMocks does not undo the
    // previous test's onSuccess-invoking implementation.
    deleteAccount.mockImplementation(() => {});
    deleteAccountState = { isError: true };
    renderPage('/profile/account');

    await user.click(await screen.findByRole('button', { name: 'Delete my account' }));
    // Confirming while the mutation errors must NOT close the dialog.
    await user.click(screen.getByRole('button', { name: 'Delete account' }));

    expect(screen.getByRole('button', { name: 'Delete account' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't delete your account/i);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('free owner: the weekly summary is an upgrade row, not a switch the server would refuse', async () => {
    const user = userEvent.setup();
    renderPage('/profile/digest');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Weekly care summary' })
    ).toBeInTheDocument();
    expect(screen.getByText('Included with Premium.')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /weekly digest/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Upgrade' }));
    expect(promptUpgrade).toHaveBeenCalledTimes(1);
    expect(updateDigest).not.toHaveBeenCalled();
  });

  it('premium owner: the weekly summary switch shows, with no premium note', async () => {
    subscriptionTier = 'premium';
    renderPage('/profile/digest');
    await screen.findByRole('switch', { name: /weekly digest/i });
    expect(screen.queryByText('Included with Premium.')).not.toBeInTheDocument();
  });

  it('free member who owns no circle and is in no premium circle: no weekly summary section at all', async () => {
    mockCircles = [{ role: 'member', is_premium_circle: false }];
    // The page itself is gated too: a direct visit falls back to the list.
    renderPage('/profile/digest');
    await screen.findByTestId('settings-group-you');
    expect(screen.queryByTestId('settings-row-digest')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /weekly digest/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Weekly care summary')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade' })).not.toBeInTheDocument();
  });

  it('member of a premium circle: the switch shows', async () => {
    mockCircles = [{ role: 'member', is_premium_circle: true }];
    renderPage('/profile/digest');
    expect(await screen.findByRole('switch', { name: /weekly digest/i })).toBeInTheDocument();
  });

  it('toggling analytics OFF calls syncAnalyticsConsent(false, <userId>)', async () => {
    setAnalyticsConsent(true); // start ON so the click turns it off
    const user = userEvent.setup();
    renderPage('/profile/privacy');

    const toggle = await screen.findByRole('switch', { name: /Share usage data/i });
    await user.click(toggle);

    expect(syncAnalyticsConsent).toHaveBeenCalledWith(false, 'u1');
  });

  it('toggling analytics ON calls syncAnalyticsConsent(true, <userId>)', async () => {
    // Defaults OFF — click turns it on.
    const user = userEvent.setup();
    renderPage('/profile/privacy');

    const toggle = await screen.findByRole('switch', { name: /Share usage data/i });
    await user.click(toggle);

    expect(syncAnalyticsConsent).toHaveBeenCalledWith(true, 'u1');
  });

  /**
   * THE RESTORE DIRECTION. Someone who declined at SIGNUP now has
   * `analytics_consent_withdrawn_at` stamped (the signup surfaces queue that
   * decision — see signupAnalyticsConsentServerHalf.test.tsx), and stamping it
   * suppresses every server-side capture. If accepting later did not clear it,
   * they would stay server-suppressed for the life of the account while this
   * toggle reads ON — the same silent contradiction in the other direction.
   * `syncAnalyticsConsent(true, …)` routes to `restoreAnalyticsConsent`
   * (pinned in lib/__tests__/analyticsConsentSync.test.ts), which is what
   * clears the column.
   */
  it('a signup DECLINE followed by a Profile ACCEPT syncs the restore', async () => {
    setAnalyticsConsent(false); // the state a signup decline leaves behind
    const user = userEvent.setup();
    renderPage('/profile/privacy');

    const toggle = await screen.findByRole('switch', { name: /Share usage data/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);

    expect(syncAnalyticsConsent).toHaveBeenCalledWith(true, 'u1');
  });

  /**
   * ONE decision, ONE request. Both consent endpoints sit behind a per-user
   * rate limiter, and a toggle that fired twice per click would burn it — and
   * on a fast double-flip could deliver the two decisions out of order.
   */
  it('fires the server sync exactly once per toggle', async () => {
    const user = userEvent.setup();
    renderPage('/profile/privacy');

    const toggle = await screen.findByRole('switch', { name: /Share usage data/i });
    await user.click(toggle);

    expect(syncAnalyticsConsent).toHaveBeenCalledTimes(1);
  });

  it('points to the sign-in reset flow for password changes', async () => {
    renderPage('/profile/account');
    expect(
      await screen.findByText(
        "To change your password, sign out and choose 'Forgot password?' on the sign-in page."
      )
    ).toBeInTheDocument();
  });

  it('shows the WEB build version footer from the build-time constant (= package.json version)', async () => {
    renderPage();
    const pkg = (await import('../../../package.json')).default;
    expect(__APP_VERSION__).toBe(pkg.version);
    expect(await screen.findByText(`WEB · v${__APP_VERSION__}`)).toBeInTheDocument();
  });
});

// ── Quiet hours: Postgres TIME round-trip ────────────────────────────────
// quiet_hours_start/end are Postgres TIME columns, so the API hands them back
// WITH seconds ("22:00:00"). Editing ONE time field ships the OTHER field
// straight back out of local state, so hydrating the raw value meant the
// untouched field went to the API as "22:00:00" — which HH:MM-only validation
// rejected ("editing only the end time fails to save, editing both works").
// Compact identity header: avatar left, name + edit pencil, email under the
// name, and a labelled Premium chip on its own line for Premium accounts only.
// Owner 2026-11-07: fewer boxed cards. Sections are plain groups separated by spacing and the small
// uppercase labels; option lists lose their inner borders (selected-fill only). The destructive
// "Delete account" section keeps its outlined box.
describe('ProfilePage — plain grouped sections', () => {
  it('boxes only the delete-account section on the Account page', async () => {
    renderPage('/profile/account');
    await screen.findByRole('button', { name: 'Delete my account' });
    const boxed = Array.from(document.querySelectorAll<HTMLElement>('.rounded-xl')).filter((el) =>
      /\bborder\b/.test(el.className)
    );
    expect(boxed).toHaveLength(1);
    expect(boxed[0]).toHaveTextContent(/delete/i);
  });

  it('a settings page is named by its own heading, not a repeated section label', async () => {
    renderPage('/profile/units');
    await screen.findByRole('radiogroup', { name: 'Weight' });
    expect(screen.getByRole('heading', { level: 1, name: 'Units' })).toBeInTheDocument();
    expect(document.querySelectorAll('h2')).toHaveLength(0);
  });

  it('option rows (Language, Units) have no inner border; the selected one is a fill only', async () => {
    renderPage('/profile/units');
    const group = await screen.findByRole('radiogroup', { name: 'Weight' });
    const rows = Array.from(group.querySelectorAll('label'));
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(row.className).not.toMatch(/\bborder\b/);
    const checked = rows.find((r) => (r.querySelector('input') as HTMLInputElement).checked)!;
    expect(checked).toHaveClass('bg-bg-2');
  });
});

describe('ProfilePage — compact header', () => {
  afterEach(() => {
    subscriptionTier = 'free';
  });

  it('shows the name as the page heading with the email under it', async () => {
    renderPage();
    const header = await screen.findByTestId('profile-header');
    expect(within(header).getByRole('heading', { level: 1, name: 'Sam Doe' })).toBeInTheDocument();
    expect(within(header).getByText('sam@example.com')).toBeInTheDocument();
    expect(within(header).getByText('Settings')).toBeInTheDocument();
  });

  it('the pencil beside the name is its own button and opens the Account page name fields', async () => {
    const user = userEvent.setup();
    renderPage();
    const header = await screen.findByTestId('profile-header');
    const pencil = within(header).getByRole('button', { name: 'Edit name' });
    // Immediately beside the name: the heading and the pencil share one row.
    expect(pencil.parentElement).toBe(
      within(header).getByRole('heading', { level: 1 }).parentElement
    );
    await user.click(pencil);
    // Focus + open fields on arrival: ProfilePage.settingsList.test.tsx (real router).
    expect(navigate).toHaveBeenCalledWith('/profile/account', {
      state: { editName: true, focusManaged: true },
    });
  });

  it('the Account page has its own name pencil that opens the fields', async () => {
    const user = userEvent.setup();
    renderPage('/profile/account');
    const row = await screen.findByTestId('profile-account-name');
    expect(row).toHaveTextContent('Sam Doe');
    await user.click(within(row).getByRole('button', { name: 'Edit name' }));
    expect(screen.getByLabelText(/^First name/)).toHaveValue('Sam');
  });

  it('free account: no Premium line at all', async () => {
    subscriptionTier = 'free';
    renderPage();
    await screen.findByTestId('profile-header');
    expect(screen.queryByTestId('profile-premium-chip')).not.toBeInTheDocument();
  });

  // Owner 2026-11-09: no plan pill in the header; the Subscription row is the one place that shows
  // the plan (mobile parity).
  it('premium account: the header has no plan pill; the Subscription row says Premium', async () => {
    subscriptionTier = 'premium';
    renderPage();
    const header = await screen.findByTestId('profile-header');
    expect(within(header).queryByTestId('profile-premium-chip')).not.toBeInTheDocument();
    expect(within(header).queryByText('Premium')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('settings-row-subscription')).getByText('Premium')).toBeInTheDocument();
  });

  // Owner 2026-11-09: the list read sparse. Header → first label 24px (mt-6); end of one group →
  // next label 28px (gap-7); label → its card unchanged (mt-2). Mobile ProfileGrouping matches.
  it('spaces the list tightly: 24 under the header, 28 between groups, 8 label → card', async () => {
    renderPage();
    const first = await screen.findByTestId('settings-group-you');
    const list = first.parentElement!;
    expect(list).toHaveClass('mt-6', 'gap-7');
    expect(list).not.toHaveClass('mt-8');
    expect(list).not.toHaveClass('gap-6');
    for (const key of ['you', 'notifications', 'preferences', 'privacyAccount']) {
      const group = screen.getByTestId(`settings-group-${key}`);
      expect(group.parentElement).toBe(list);
      expect(within(group).getByRole('list')).toHaveClass('mt-2');
    }
  });
});

describe('ProfilePage — name form', () => {
  async function openNameForm() {
    const user = userEvent.setup();
    renderPage('/profile/account');
    // "Edit name", not a bare "Edit" (a11y audit 2026-09-29, WCAG 2.4.6).
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    const first = screen.getByLabelText(/^First name/);
    await user.clear(first);
    await user.type(first, 'Samantha');
    return user;
  }

  it('a failed name save is shown INLINE in the form (announced, no toast), and a retry clears it', async () => {
    const { Analytics } = await import('@/lib/analytics');
    mockUpdateProfileRequest.mockRejectedValueOnce({ error: { code: 'SERVER_ERROR' } });
    const user = await openNameForm();

    await user.click(screen.getByRole('button', { name: 'Save name' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't save your changes. Please try again.");
    // Next to the form it belongs to: in the same card as the name fields.
    expect(alert.parentElement).toContainElement(
      screen.getByLabelText(/^First name/)
    );
    expect(showToast).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(alert);
    // Input kept; the failure still counts for the digest (closed-set code).
    expect(screen.getByLabelText(/^First name/)).toHaveValue('Samantha');
    expect(Analytics.errorOccurred).toHaveBeenCalledWith(
      'profile',
      'profile_update_failed',
      expect.objectContaining({
        code: expect.any(String),
        source: 'profile',
        action: 'update',
        error_kind: expect.any(String),
        fatal: false,
      })
    );

    mockUpdateProfileRequest.mockResolvedValueOnce(USER);
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Name updated.', 'success'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockUpdateProfileRequest).toHaveBeenLastCalledWith({
      first_name: 'Samantha',
      last_name: 'Doe',
    });
  });

  // CLEARABLE ON EDIT (sweep 2026-11-08): the last name was sent as `trim() || undefined`, so an
  // emptied one was LEFT OUT and the old last name came back. It is sent trimmed now, '' included
  // (the backend stores ''; profileCircleClear.integration pins it). Mobile already sent ''.
  it('an emptied LAST name is sent as "" so it clears; the first name is unaffected', async () => {
    mockUpdateProfileRequest.mockResolvedValueOnce(USER);
    const user = await openNameForm();
    await user.clear(screen.getByLabelText(/^Last name/));
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(mockUpdateProfileRequest).toHaveBeenCalledTimes(1));
    expect(mockUpdateProfileRequest).toHaveBeenLastCalledWith({ first_name: 'Samantha', last_name: '' });
  });

  it('the last name is sent trimmed', async () => {
    mockUpdateProfileRequest.mockResolvedValueOnce(USER);
    const user = await openNameForm();
    await user.clear(screen.getByLabelText(/^Last name/));
    await user.type(screen.getByLabelText(/^Last name/), '  Smith  ');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(mockUpdateProfileRequest).toHaveBeenCalledTimes(1));
    expect(mockUpdateProfileRequest).toHaveBeenLastCalledWith({ first_name: 'Samantha', last_name: 'Smith' });
  });

  it('renders the inline name error in Spanish', async () => {
    const i18n = (await import('@/i18n')).default;
    await i18n.changeLanguage('es');
    try {
      mockUpdateProfileRequest.mockRejectedValueOnce(new Error('network'));
      const user = userEvent.setup();
      renderPage('/profile/account');
      await user.click(await screen.findByRole('button', { name: 'Editar nombre' }));
      await user.click(screen.getByRole('button', { name: 'Guardar nombre' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'No se pudieron guardar los cambios. Inténtalo de nuevo.'
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('ProfilePage quiet hours', () => {
  const WITH_SECONDS: User = {
    ...USER,
    quiet_hours_start: '22:00:00',
    quiet_hours_end: '07:00:00',
  };

  it('normalizes seconds-bearing TIME values before they reach the time inputs', async () => {
    currentUser = WITH_SECONDS;
    renderPage('/profile/quietHours');

    // `<input type="time">` expects HH:MM — a seconds-bearing value is handled
    // inconsistently across browsers for a control whose step implies minutes.
    expect(await screen.findByLabelText('Start time')).toHaveValue('22:00');
    expect(screen.getByLabelText(/^End time/)).toHaveValue('07:00');
  });

  it('sends canonical HH:MM for the UNTOUCHED start when only the end time is edited', async () => {
    currentUser = WITH_SECONDS;
    renderPage('/profile/quietHours');

    const end = await screen.findByLabelText(/^End time/);
    fireEvent.change(end, { target: { value: '08:30' } });

    expect(updateQuiet).toHaveBeenCalledTimes(1);
    // The regression: quiet_hours_start must NOT be "22:00:00" here.
    expect(updateQuiet.mock.calls[0][0]).toEqual({
      quiet_hours_start: '22:00',
      quiet_hours_end: '08:30',
    });
  });

  it('sends canonical HH:MM for the UNTOUCHED end when only the start time is edited', async () => {
    currentUser = WITH_SECONDS;
    renderPage('/profile/quietHours');

    const start = await screen.findByLabelText('Start time');
    fireEvent.change(start, { target: { value: '21:15' } });

    expect(updateQuiet).toHaveBeenCalledTimes(1);
    expect(updateQuiet.mock.calls[0][0]).toEqual({
      quiet_hours_start: '21:15',
      quiet_hours_end: '07:00',
    });
  });

  it('disables quiet hours with an explicit null/null payload', async () => {
    const user = userEvent.setup();
    currentUser = WITH_SECONDS;
    renderPage('/profile/quietHours');

    await user.click(await screen.findByRole('switch', { name: /Enable quiet hours/i }));

    expect(updateQuiet).toHaveBeenCalledTimes(1);
    expect(updateQuiet.mock.calls[0][0]).toEqual({
      quiet_hours_start: null,
      quiet_hours_end: null,
    });
  });

  it('re-enables quiet hours with the normalized HH:MM defaults', async () => {
    // No quiet hours stored → toggle ON sends the local defaults, not seconds.
    renderPage('/profile/quietHours');

    const user = userEvent.setup();
    await user.click(await screen.findByRole('switch', { name: /Enable quiet hours/i }));

    expect(updateQuiet).toHaveBeenCalledTimes(1);
    expect(updateQuiet.mock.calls[0][0]).toEqual({
      quiet_hours_start: '22:00',
      quiet_hours_end: '07:00',
    });
  });

  // UI-time warning (owner: "it should be a warning at UI time"). Never blocks.
  describe('almost-all-day warning', () => {
    const WARNING = /Quiet hours cover almost the whole day/;

    it('shows no warning for an ordinary overnight window (22:00 -> 07:00)', async () => {
      currentUser = WITH_SECONDS;
      renderPage('/profile/quietHours');
      await screen.findByLabelText('Start time');
      expect(screen.queryByTestId('quiet-hours-almost-all-day-warning')).toBeNull();
    });

    it('warns at 22:00 -> 21:59 (23 h 59 m across midnight), in the viewer hour cycle, and still saves', async () => {
      currentUser = WITH_SECONDS;
      renderPage('/profile/quietHours');
      const end = await screen.findByLabelText(/^End time/);
      const region = screen.getByTestId('quiet-hours-almost-all-day-region');
      expect(region).toHaveAttribute('role', 'status');
      expect(region).toBeEmptyDOMElement();
      fireEvent.change(end, { target: { value: '21:59' } });

      const warning = await screen.findByTestId('quiet-hours-almost-all-day-warning');
      expect(warning).toHaveTextContent(
        'Quiet hours cover almost the whole day, so notifications will be held until 9:59 PM.'
      );
      // Inside a live region that was already mounted before the text arrived.
      expect(warning.closest('[role="status"]')).toBe(region);
      // Not blocked: the save went out.
      expect(updateQuiet.mock.calls[0][0]).toEqual({
        quiet_hours_start: '22:00',
        quiet_hours_end: '21:59',
      });
    });

    it('warns for a same-day window that leaves < 1 h outside (00:00 -> 23:30)', async () => {
      currentUser = { ...USER, quiet_hours_start: '00:00:00', quiet_hours_end: '23:30:00' };
      renderPage('/profile/quietHours');
      expect(await screen.findByText(WARNING)).toBeInTheDocument();
    });

    it('does NOT warn at exactly 1 h outside (22:00 -> 21:00) or at start == end (empty window on the server)', async () => {
      currentUser = WITH_SECONDS;
      renderPage('/profile/quietHours');
      const end = await screen.findByLabelText(/^End time/);
      fireEvent.change(end, { target: { value: '21:00' } });
      expect(screen.queryByText(WARNING)).toBeNull();
      fireEvent.change(end, { target: { value: '22:00' } });
      expect(screen.queryByText(WARNING)).toBeNull();
    });

    it('is Spanish (and clears when the window is widened back out)', async () => {
      const i18n = (await import('@/i18n')).default;
      await i18n.changeLanguage('es');
      try {
        currentUser = { ...WITH_SECONDS, language: 'es' };
        renderPage('/profile/quietHours');
        const end = await screen.findByLabelText(/^Hora de fin/);
        fireEvent.change(end, { target: { value: '21:59' } });
        expect(await screen.findByTestId('quiet-hours-almost-all-day-warning')).toHaveTextContent(
          /cubren casi todo el día.*hasta las .* las notificaciones se retendrán/
        );
        fireEvent.change(end, { target: { value: '07:00' } });
        expect(screen.queryByTestId('quiet-hours-almost-all-day-warning')).toBeNull();
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });
});

// Regression — double submit. Account deletion is irreversible, and
// `confirmDisabled={deleteAccount.isPending}` lands a render after the press
// that would double-fire it. A second DELETE arrives after the first has torn
// the account down and leaves an error on screen for a deletion that worked.
describe('ProfilePage — double-delete guard', () => {
  it('fires the delete mutation exactly ONCE when Confirm is pressed twice in the same tick', async () => {
    const user = userEvent.setup();
    // In flight: no callback fires, so the guard is still held on the second
    // press. (clearAllMocks does not undo an earlier test's implementation.)
    deleteAccount.mockImplementation(() => {});
    renderPage('/profile/account');

    await user.click(await screen.findByRole('button', { name: 'Delete my account' }));
    await clickTwice(await screen.findByRole('button', { name: 'Delete account' }));

    expect(deleteAccount).toHaveBeenCalledTimes(1);
  });

  /**
   * THE PAGE'S OWN GUARD, isolated. The test above cannot tell it apart from
   * ConfirmDialog's: the shell wraps `onConfirm` in its own ref, so a same-tick
   * second press is refused there whatever this page does. But
   * `handleDeleteAccount` returns nothing (it calls `mutate`, not
   * `mutateAsync`), so the shell releases its ref on the very next microtask
   * while the DELETE is still in flight — and `isPending` does not reach the
   * button until React Query's batched notify has rendered. A second press
   * after that turn is refused by `deleteGuard` alone.
   */
  it('fires the delete mutation exactly ONCE when Confirm is pressed again a turn later, mid-request', async () => {
    const user = userEvent.setup();
    deleteAccount.mockImplementation(() => {});
    renderPage('/profile/account');

    await user.click(await screen.findByRole('button', { name: 'Delete my account' }));
    const confirm = await screen.findByRole('button', { name: 'Delete account' });

    await act(async () => {
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    expect(deleteAccount).toHaveBeenCalledTimes(1);
  });

  /**
   * …AND A FAILED DELETE HANDS THE GUARD BACK. The two tests above only prove
   * the guard is CLAIMED; nothing proved it is ever released. `onSettled` is
   * the only release, and without it the first failure leaves `deleteGuard`
   * held for the life of the page: the dialog stays open with the error
   * showing, inviting a retry, and every later Confirm returns at `claim()` —
   * a button that silently does nothing.
   *
   * React Query's callbacks are held until the "request" returns, as in
   * `InviteMemberModal`'s twin of this test: firing them inside `mutate()`
   * would release the guard before `mutate` came back, which is not the order
   * production runs in.
   */
  it('lets Confirm retry after a FAILED delete (onSettled releases the guard)', async () => {
    const user = userEvent.setup();
    type DeleteCallbacks = {
      onSuccess?: () => void;
      onError?: (error: unknown) => void;
      onSettled?: (data?: unknown, error?: unknown) => void;
    };
    let pending: DeleteCallbacks | undefined;
    deleteAccount.mockImplementation((_vars: unknown, opts?: DeleteCallbacks) => {
      pending = opts;
    });
    renderPage('/profile/account');

    await user.click(await screen.findByRole('button', { name: 'Delete my account' }));
    await user.click(await screen.findByRole('button', { name: 'Delete account' }));
    expect(deleteAccount).toHaveBeenCalledTimes(1);

    // The request fails.
    const failure = new Error('network down');
    const failed = pending;
    await act(async () => {
      failed?.onError?.(failure);
      failed?.onSettled?.(undefined, failure);
    });
    // Still in the dialog, still signed in: the retry is the user's next move.
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(deleteAccount).toHaveBeenCalledTimes(2);

    // And the retry is a real one: when it succeeds, the deletion completes.
    const retried = pending;
    await act(async () => {
      retried?.onSuccess?.();
      retried?.onSettled?.();
    });
    expect(signOut).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/login', { replace: true }));
  });
});

// ── Health units: temperature (1.2.3) ─────────────────────────────────────
describe('ProfilePage — temperature unit', () => {
  afterEach(() => {
    UNITS.weight_unit = 'lbs';
    delete UNITS.temperature_unit;
  });

  async function temperatureGroup() {
    return screen.findByRole('radiogroup', { name: 'Temperature' });
  }

  it('offers °F and °C after weight and glucose, and says so in the description', async () => {
    renderPage('/profile/units');
    const group = await temperatureGroup();
    expect(within(group).getAllByRole('radio')).toHaveLength(2);
    expect(within(group).getByRole('radio', { name: 'Fahrenheit (°F)' })).toBeInTheDocument();
    expect(within(group).getByRole('radio', { name: 'Celsius (°C)' })).toBeInTheDocument();
    expect(
      screen.getByText('Choose how weight, glucose, and temperature values are shown.')
    ).toBeInTheDocument();
    const groups = screen.getAllByRole('radiogroup');
    const weight = groups.indexOf(screen.getByRole('radiogroup', { name: 'Weight' }));
    expect(groups[weight + 1]).toBe(screen.getByRole('radiogroup', { name: 'Blood glucose' }));
    expect(groups[weight + 2]).toBe(group);
  });

  it('shows the saved unit as selected', async () => {
    UNITS.temperature_unit = '°C';
    renderPage('/profile/units');
    const group = await temperatureGroup();
    await waitFor(() =>
      expect(within(group).getByRole('radio', { name: 'Celsius (°C)' })).toBeChecked()
    );
    expect(within(group).getByRole('radio', { name: 'Fahrenheit (°F)' })).not.toBeChecked();
  });

  it('with no saved unit (older server) it follows the weight unit', async () => {
    UNITS.weight_unit = 'kg';
    renderPage('/profile/units');
    const group = await temperatureGroup();
    await waitFor(() =>
      expect(within(group).getByRole('radio', { name: 'Celsius (°C)' })).toBeChecked()
    );
  });

  it('saves temperature_unit alone, with the real degree sign, and confirms', async () => {
    updateUnits.mockImplementation((_vars, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    const user = userEvent.setup();
    renderPage('/profile/units');
    const group = await temperatureGroup();
    await waitFor(() =>
      expect(within(group).getByRole('radio', { name: 'Fahrenheit (°F)' })).toBeChecked()
    );
    await user.click(within(group).getByRole('radio', { name: 'Celsius (°C)' }));

    expect(updateUnits).toHaveBeenCalledTimes(1);
    expect(updateUnits.mock.calls[0][0]).toEqual({ temperature_unit: '\u00B0C' });
    expect(showToast).toHaveBeenCalledWith('Units updated.', 'success');
  });
});
