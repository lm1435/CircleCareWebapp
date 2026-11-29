import { PageMasthead } from '@/components/layout/PageMasthead';
import { HowDoesThisWork } from '@/components/help/HowDoesThisWork';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCurrentUser,
  getUnitPreferences,
  updateProfile as updateProfileRequest,
  type NotificationPreferences,
  type UpdateProfileRequest,
} from '@/api/users';
import { queryKeys } from '@/lib/queryKeys';
import { parseHue } from '@/lib/avatarHue';
import { browserDefaultUnits, resolveTemperatureUnit } from '@/lib/vitals';
import { failureContext, isUnreportedFailure } from '@/lib/apiErrors';
import { getAnalyticsConsent } from '@/lib/analyticsConsent';
import { recordAnalyticsConsentDecision } from '@/lib/analyticsConsentDecision';
import { syncAnalyticsConsent } from '@/lib/analyticsConsentSync';
import { Analytics } from '@/lib/analytics';
import {
  NOTIFICATION_GROUP_ORDER,
  groupMixed,
  groupOn,
  groupPatchBody,
  type NotificationGroup,
  type NotificationPrefs,
} from '@/lib/notificationGroups';
import {
  normalizeTimeOfDay,
  formatTimeOfDay,
  getTimezoneLabel,
} from '@/utils/timezone';
import { quietHoursCoverAlmostAllDay } from '@/utils/quietHours';
import { useHourCycle } from '@/hooks/useHourCycle';
import type { HourCycle } from '@/utils/hourCycle';
import { useAuthStore } from '@/store/authStore';
import { supportedLanguages, type SupportedLanguage } from '@/i18n';
import {
  useUpdateProfile,
  useUpdateAvatarColor,
  useUpdateNotificationPrefs,
  useUpdateQuietHours,
  useUpdateUnitPrefs,
  useUpdateEmailDigest,
  useDeleteAccount,
} from '@/hooks/useProfile';
import { AvatarColorPicker } from '@/components/profile/AvatarColorPicker';
import { SubscriptionSection } from '@/components/profile/SubscriptionSection';
import { DataExportSection } from '@/components/profile/DataExportSection';
import { ThemePreferenceSelector } from '@/components/profile/ThemePreferenceSelector';
import { SettingsList, type SettingsListGroup } from '@/components/profile/SettingsList';
import { isSettingsPage, settingsPath, type SettingsPage } from '@/lib/settingsSections';
import { setTipsEnabled, useTipsStore } from '@/tips/tipsStore';
import { useTipsAccountFeed } from '@/tips/TipsProvider';
import { isDarkModeEnabled, useThemeStore } from '@/lib/theme';
import { useSubscriptionStatus } from '@/hooks/useSubscriptionStatus';
import { useEffectivePremium } from '@/hooks/useEffectivePremium';
import { useCircles } from '@/hooks/useCircles';
import { usePremiumGate } from '@/hooks/usePremiumGate';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  Eyebrow,
  Icon,
  RadioGroup,
  Select,
  SheetRow,
  Skeleton,
  Text,
  TextField,
  TimeField,
  Toggle,
  useToast,
  type SelectOption,
} from '@/components/ui';
import pkg from '../../package.json';
import { blockOfflineWrite } from '@/lib/offlineWrite';
import { clearParkedNoteDrafts } from '@/lib/parkedNoteDraft';

// Stage 7, Task 7.3 — Profile & settings page. Built only on Stage 0 primitives
// + the Stage 7 data layer (src/hooks/useProfile.ts + src/api/users.ts). Mirrors
// mobile/src/screens/profile/ProfileScreen.tsx field-for-field for the editable,
// non-mobile-only settings: name, time zone, language, notification prefs, quiet
// hours, units, email digest, and account deletion.
//
// The current user + unit prefs are read with direct useQuery calls keyed by the
// pre-mirrored queryKeys (the mutation hooks invalidate the same keys), since no
// shared read-hook exists yet for either.

// Notification settings are four GROUPS over the per-key stored prefs (spec:
// docs/plans/notification-settings-4-groups.md). The pure group logic lives in
// `@/lib/notificationGroups` (twin of mobile's utils/notificationGroups.ts).

/**
 * Form-like settings section. Plain group, no box (owner 2026-11-07, fewer cards): the small uppercase
 * label and 32px of space separate it from its neighbours.
 */
function SettingsCard({
  title,
  description,
  children,
}: {
  /** Omitted on a settings page of its own, whose `<h1>` already names it. */
  title?: string;
  description?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section className={title ? 'mt-8' : undefined}>
      {title ? (
        <Text variant="sectionLabel" as="h2">
          {title}
        </Text>
      ) : null}
      {description ? (
        <Text variant="caption" className={title ? 'mt-1' : undefined}>
          {description}
        </Text>
      ) : null}
      <div className="mt-4 flex flex-col gap-5">{children}</div>
    </section>
  );
}

/** Grouped toggle/select rows: a plain list under its label (no Sheet box). */
function SettingsSheetSection({
  title,
  description,
  children,
}: {
  /** Omitted on a settings page of its own, whose `<h1>` already names it. */
  title?: string;
  description?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={title ? 'mt-8' : undefined}>
      {title ? (
        <Text variant="sectionLabel" as="h2">
          {title}
        </Text>
      ) : null}
      {description ? (
        <Text variant="caption" className={title ? 'mt-1' : undefined}>
          {description}
        </Text>
      ) : null}
      {/* Rows keep their hairline separators; the outer box is gone. */}
      <div className="mt-2">{children}</div>
    </div>
  );
}

/** "HH:MM" quiet-hours value -> the viewer's 12h/24h display string. */
function formatQuietEnd(value: string, cycle: HourCycle): string {
  const [h, m] = value.split(':');
  return formatTimeOfDay(Number(h), Number(m), cycle);
}

export default function ProfilePage(): ReactElement {
  const { t } = useTranslation('profile');
  const { t: tCommon } = useTranslation('common');
  // The Profile pages are standalone (outside AppLayout's TipsProvider): feed the tips store here too, so a fresh load
  // of /profile/tips has the account's state.
  useTipsAccountFeed();
  const tipsSupported = useTipsStore((st) => st.supported);
  const tipsOn = useTipsStore((st) => st.enabled);
  const navigate = useNavigate();
  const location = useLocation();
  // Arriving from Today's "Tips are in Settings now" note: bring the Tips switch into view and focus it.
  const focusTipsSwitch = (location.state as { focusTipsSwitch?: boolean } | null)?.focusTipsSwitch === true;
  useEffect(() => {
    if (!focusTipsSwitch) return;
    const id = window.setTimeout(() => {
      const el = document.getElementById('profile-tips-switch');
      el?.scrollIntoView({ block: 'center' });
      el?.focus();
    }, 50);
    return () => window.clearTimeout(id);
  }, [focusTipsSwitch, tipsSupported]);
  // Design pass 2026-11-08: `/profile` is the header + four grouped lists of rows;
  // `/profile/:section` is one row's page (lib/settingsSections.ts). One component
  // serves both so every control keeps its handlers, state and testIDs unchanged.
  const { section: rawSection } = useParams<{ section?: string }>();
  const section: SettingsPage | null = isSettingsPage(rawSection) ? rawSection : null;
  const unknownSection = rawSection !== undefined && section === null;
  const themePreference = useThemeStore((s) => s.preference);
  // One `settings_section_viewed` per page opened (mobile parity; enum only).
  useEffect(() => {
    if (section) Analytics.settingsSectionViewed(section);
  }, [section]);
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const signOut = useAuthStore((s) => s.signOut);
  // Fallback for the analytics-consent sync below: userQuery may not have
  // resolved yet at the instant the toggle is flipped, but the auth store's
  // in-memory user is populated the moment a session exists.
  const authUserId = useAuthStore((s) => s.user?.id);

  const userQuery = useQuery({ queryKey: queryKeys.currentUser, queryFn: getCurrentUser });
  const unitsQuery = useQuery({
    queryKey: queryKeys.unitPreferences,
    queryFn: getUnitPreferences,
  });
  const user = userQuery.data;
  // Same cached query SubscriptionSection reads — no extra request.
  // PREMIUM = backend tier OR an active entitlement (1.4.3 item 2): the digest row below sells
  // Premium, so it is hidden for a user RevenueCat says is paying. The toggle itself is still
  // gated by the backend (402) until the re-sync (run by SubscriptionSection) catches up.
  const { data: subscription } = useSubscriptionStatus();
  const { isPremium } = useEffectivePremium({ surface: 'digest_row' });
  // Weekly summary: same visibility rules as mobile (ProfileScreen). It is a Premium
  // feature of circles you own or belong to, so a free member with no circle of their
  // own never sees it (they cannot buy it), and a free owner sees an upgrade row
  // instead of a switch the server would refuse (402).
  const { data: circles } = useCircles();
  const ownsAnyCircle = circles?.some((c) => c.role === 'owner') ?? false;
  const inAnyPremiumCircle = circles?.some((c) => c.is_premium_circle) ?? false;
  const showDigestSection = ownsAnyCircle || inAnyPremiumCircle;
  const { promptUpgrade: promptDigestUpgrade } = usePremiumGate('feature');

  const updateProfile = useUpdateProfile();
  const updateAvatarColor = useUpdateAvatarColor();
  const updateNotif = useUpdateNotificationPrefs();
  const updateQuiet = useUpdateQuietHours();
  const hourCycle = useHourCycle();
  const updateUnits = useUpdateUnitPrefs();
  const updateDigest = useUpdateEmailDigest();
  const deleteAccount = useDeleteAccount();
  const deleteGuard = useSubmitGuard();

  // ── Name (inline edit) ────────────────────────────────────────────────
  // The header pencil (on the list) opens the Account page with the name fields
  // open, and moves focus to them: it says so in router state, which is also how
  // RouteFocus knows to leave focus alone (`focusManaged`).
  const editNameRequested =
    section === 'account' &&
    Boolean((location.state as { editName?: boolean } | null)?.editName);
  const [editingName, setEditingName] = useState(editNameRequested);
  const focusNameOnEdit = useRef(editNameRequested);
  // Also when the list and the page share one mounted instance (same element on
  // both routes): open the fields on each such navigation.
  useEffect(() => {
    if (!editNameRequested) return;
    focusNameOnEdit.current = true;
    setEditingName(true);
  }, [editNameRequested, location.key]);
  // The fields only render once the user has loaded, so wait for that too.
  const userLoaded = Boolean(userQuery.data);
  useEffect(() => {
    if (!editingName || !focusNameOnEdit.current || !userLoaded) return;
    focusNameOnEdit.current = false;
    document.getElementById('profile-first-name')?.focus();
  }, [editingName, userLoaded]);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  // A FAILED NAME SAVE IS SHOWN INLINE IN THE FORM, NOT AS A TOAST.
  //
  // At 360x640 the name form's Save sits so low that, scrolled just far enough
  // to reach it, the "Manage subscription" button above the form is inside the
  // phone toast band (120-186px) — the error for this form's own submit covered
  // another control (e2e/unhappy/writes/toast-page-overlap.spec.ts). Inline,
  // `role="alert"`, it is announced without moving focus and sits next to the
  // Save the user retries with. Same copy as the toast it replaces
  // (common:errors.saveFailed). `useUpdateProfile` toasts on EVERY error at the
  // hook level, so this form uses its own mutation over the same request, the
  // same `currentUser` invalidation, and the same closed-set error report;
  // timezone and language keep the hook and its toast.
  const [nameError, setNameError] = useState<string | null>(null);
  const saveName = useMutation({
    mutationFn: (data: UpdateProfileRequest) => updateProfileRequest(data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
    },
    onError: (error) => {
      if (!isUnreportedFailure(error)) Analytics.errorOccurred('profile', 'profile_update_failed',
        failureContext('profile', 'update', error)
      );
    },
  });

  // ── Quiet hours local state (start/end live behind an enable toggle) ────
  const [quietStart, setQuietStart] = useState('22:00');
  const [quietEnd, setQuietEnd] = useState('07:00');

  const [showDelete, setShowDelete] = useState(false);

  // Medications ON -> OFF waits here for the confirm answer (hooks must stay
  // above the loading early-return).
  const [pendingMedicationsOff, setPendingMedicationsOff] = useState<{
    wasMixed: boolean;
  } | null>(null);

  // PK10: a time-zone change that would move dose times waits here for the
  // user's answer. `zone` is the zone they picked; `names` the recipients whose
  // reminders follow the owner's zone. Cancel drops it: nothing was written.
  // "Color updated." live-region confirmation after a colour save lands.
  const [colorSaved, setColorSaved] = useState(false);
  // Seed local state from the loaded user once.
  useEffect(() => {
    if (!user) return;
    setFirstName(user.first_name ?? '');
    setLastName(user.last_name ?? '');
    // quiet_hours_* are Postgres TIME columns — the API hands them back WITH
    // seconds ("22:00:00"). Normalize at this boundary so only canonical HH:MM
    // ever reaches local state: `<input type="time">` wants HH:MM, and editing
    // only ONE field ships the other straight back from this state.
    if (user.quiet_hours_start) setQuietStart(normalizeTimeOfDay(user.quiet_hours_start));
    if (user.quiet_hours_end) setQuietEnd(normalizeTimeOfDay(user.quiet_hours_end));
    // Depend on the FIELDS read, never on `user` itself. This effect calls four
    // setState functions, so an unstable `user` identity re-runs it on every
    // render and the component never settles — an infinite render loop that
    // hangs rather than errors. It is safe today only because React Query's
    // structural sharing happens to return the same object when the fetched
    // content is unchanged; a `select` transform, a manually-assembled user, or
    // structural sharing being turned off would each be enough to break that,
    // with no warning at the call site. Depending on the primitives makes the
    // effect insensitive to identity, and it also re-runs LESS: only when a
    // value this effect actually reads has changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.first_name, user?.last_name, user?.quiet_hours_start, user?.quiet_hours_end]);

  // MUST sit above the loading early-return below: a hook declared after a
  // conditional return runs on some renders and not others, which React
  // rejects outright ("Rendered more hooks than during the previous render").
  const [analyticsEnabled, setAnalyticsEnabledState] = useState<boolean>(() =>
    getAnalyticsConsent(),
  );

  if (unknownSection) return <Navigate to="/profile" replace />;
  // Rows the list hides have no page either (same gates as the list below).
  if (section === 'appearance' && !isDarkModeEnabled()) return <Navigate to="/profile" replace />;
  if (section === 'digest' && circles && !showDigestSection) {
    return <Navigate to="/profile" replace />;
  }

  if (userQuery.isLoading || !user) {
    return (
      <section className="mx-auto w-full max-w-2xl p-6 md:p-8">
        <Skeleton className="h-10 w-64" />
        <Card padding="lg" className="mt-6">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="mt-4 h-11 w-full" />
          <Skeleton className="mt-3 h-11 w-full" />
        </Card>
      </section>
    );
  }

  // ── Handlers ───────────────────────────────────────────────────────────
  const handleSaveName = (): void => {
    // Offline: explain, never queue; the typed name stays (lib/offlineWrite.ts).
    if (blockOfflineWrite('save')) return;
    if (saveName.isPending) return;
    // A retry replaces the previous failure; a new alert mounts (and is
    // announced again) if this attempt fails too.
    setNameError(null);
    // The LAST name is sent trimmed, '' included: an emptied last name clears it
    // (it was `|| undefined`, i.e. no key, so the old one came back). The first
    // name is required server-side (min 1), so an empty one is still left out.
    const first = firstName.trim();
    saveName.mutate(
      { ...(first ? { first_name: first } : {}), last_name: lastName.trim() },
      {
        onSuccess: () => {
          showToast(t('account.nameSuccess'), 'success');
          setEditingName(false);
        },
        onError: () => setNameError(t('common:errors.saveFailed')),
      }
    );
  };

  const handleLanguage = (lang: string): void => {
    if (blockOfflineWrite('save')) return;
    updateProfile.mutate(
      { language: lang as SupportedLanguage },
      {
        onSuccess: () => {
          Analytics.languageChanged(lang);
          showToast(t('language.success'), 'success');
        },
      }
    );
  };

  // Spread: the `NotificationPreferences` interface has no index signature.
  const savedPrefs = (): NotificationPrefs => ({ ...user.notification_preferences });

  // `prefs` is the latest SAVED value: the React Query cache, which
  // `useUpdateNotificationPrefs` updates on success (the Tasks pin reads it).
  const writeNotifGroup = (group: NotificationGroup, next: boolean): void => {
    const body = groupPatchBody(savedPrefs(), group, next);
    updateNotif.mutate(body as Partial<NotificationPreferences>, {
      onSuccess: () => showToast(t('notifications.success'), 'success'),
    });
  };

  const handleNotifGroup = (group: NotificationGroup, next: boolean): void => {
    if (blockOfflineWrite('save')) return;
    const prefs = savedPrefs();
    const wasMixed = groupMixed(prefs, group);
    // Doses not marked ON -> OFF asks first, BEFORE any write: it is the safety alert
    // ("you won't be told when a dose isn't marked"). Turning on, Doses taken, and every
    // other group never ask.
    if (group === 'doses_not_marked' && !next) {
      setPendingMedicationsOff({ wasMixed });
      return;
    }
    Analytics.notificationGroupToggled({ group, enabled: next, was_mixed: wasMixed });
    writeNotifGroup(group, next);
  };

  const confirmMedicationsOff = (): void => {
    const wasMixed = pendingMedicationsOff?.wasMixed ?? false;
    setPendingMedicationsOff(null);
    Analytics.notificationGroupToggled({
      group: 'doses_not_marked',
      enabled: false,
      was_mixed: wasMixed,
      confirmed: true,
    });
    writeNotifGroup('doses_not_marked', false);
  };

  const cancelMedicationsOff = (): void => {
    Analytics.notificationGroupToggled({
      group: 'doses_not_marked',
      enabled: false,
      was_mixed: pendingMedicationsOff?.wasMixed ?? false,
      confirmed: false,
    });
    setPendingMedicationsOff(null);
  };

  const handleAnalyticsToggle = (next: boolean): void => {
    // The CLIENT half — tear down before persisting (PostHog batches, and the
    // queue built up before someone opts out is the worst possible one to
    // transmit), persist, then re-init and re-identify on an opt-in — now
    // lives in `recordAnalyticsConsentDecision`, shared with the signup
    // consent moment so the two surfaces cannot drift on a sequence whose
    // every failure is silent. The current user is passed so an opt-in
    // re-attaches the identity immediately: `identifyUser` runs from the auth
    // store on sign-in, which for a visitor who had analytics OFF was refused
    // by the `identifyAllowed` gate, and the teardown deliberately resets the
    // distinct id.
    const current = userQuery.data;
    recordAnalyticsConsentDecision(
      next,
      current?.id ? { id: current.id } : undefined
    );
    setAnalyticsEnabledState(next);
    // Tell the SERVER half of this decision too. Stopping local collection is
    // only half of honouring a withdrawal — the privacy policy promises that
    // turning analytics off "deletes the usage data previously collected from
    // you", and only the backend can do that (it stamps
    // `analytics_consent_withdrawn_at`, which also suppresses every
    // server-side capture, and deletes the PostHog person + events).
    // Fire-and-forget: the toggle above already reflects the choice, and
    // `syncAnalyticsConsent` persists a retry marker if this fails.
    const userId = userQuery.data?.id ?? authUserId;
    if (userId) void syncAnalyticsConsent(next, userId);
  };

  const handleQuietEnabledToggle = (next: boolean): void => {
    if (blockOfflineWrite('save')) return;
    if (next) {
      updateQuiet.mutate(
        { quiet_hours_start: quietStart, quiet_hours_end: quietEnd },
        { onSuccess: () => showToast(t('quietHours.success'), 'success') }
      );
    } else {
      updateQuiet.mutate(
        { quiet_hours_start: null, quiet_hours_end: null },
        { onSuccess: () => showToast(t('quietHours.success'), 'success') }
      );
    }
  };

  const handleQuietTime = (start: string, end: string): void => {
    if (blockOfflineWrite('save')) return;
    setQuietStart(start);
    setQuietEnd(end);
    updateQuiet.mutate(
      { quiet_hours_start: start, quiet_hours_end: end },
      {
        onSuccess: () => showToast(t('quietHours.success'), 'success'),
        // A failed save must not leave the pickers showing a time that was never stored (the
        // seed effect will not re-run: the server value did not change). Back to what is saved.
        onError: () => {
          setQuietStart(user?.quiet_hours_start ? normalizeTimeOfDay(user.quiet_hours_start) : '22:00');
          setQuietEnd(user?.quiet_hours_end ? normalizeTimeOfDay(user.quiet_hours_end) : '07:00');
        },
      }
    );
  };

  const handleWeightUnit = (value: string): void => {
    if (blockOfflineWrite('save')) return;
    updateUnits.mutate(
      { weight_unit: value as 'lbs' | 'kg' },
      { onSuccess: () => showToast(t('units.success'), 'success') }
    );
  };

  const handleTemperatureUnit = (value: string): void => {
    if (blockOfflineWrite('save')) return;
    updateUnits.mutate(
      { temperature_unit: value as '°F' | '°C' },
      { onSuccess: () => showToast(t('units.success'), 'success') }
    );
  };

  const handleGlucoseUnit = (value: string): void => {
    if (blockOfflineWrite('save')) return;
    updateUnits.mutate(
      { glucose_unit: value as 'mg/dL' | 'mmol/L' },
      { onSuccess: () => showToast(t('units.success'), 'success') }
    );
  };

  const handleDigestEnabled = (next: boolean): void => {
    if (blockOfflineWrite('save')) return;
    updateDigest.mutate(
      { enabled: next, day: user.email_digest_day ?? 0 },
      { onSuccess: () => showToast(t('emailDigest.success'), 'success') }
    );
  };

  const handleDigestDay = (day: number): void => {
    if (blockOfflineWrite('save')) return;
    updateDigest.mutate(
      { enabled: true, day },
      { onSuccess: () => showToast(t('emailDigest.success'), 'success') }
    );
  };

  // Account deletion is irreversible, so the confirm button gets a real guard
  // and not just `confirmDisabled={deleteAccount.isPending}` — that state lands
  // a render after the press that would double-fire it (see
  // `useGuardedSubmit`). A second DELETE would land after the first has already
  // torn the account down and would leave the dialog showing an error for a
  // deletion that succeeded.
  const handleDeleteAccount = (): void => {
    if (deleteAccount.isPending || !deleteGuard.claim()) return;
    deleteAccount.mutate(undefined, {
      onSuccess: () => {
        // Best-effort: posthog-js batches captures, and signOut() below resets
        // analytics (clears the distinct id) — fire this FIRST so it has a
        // chance to be queued/flushed before that reset.
        Analytics.accountDeleted();
        showToast(t('delete.success'), 'success');
        setShowDelete(false);
        queryClient.clear();
        clearParkedNoteDrafts();
        void signOut().finally(() => navigate('/login', { replace: true }));
      },
      // On error the dialog stays OPEN with the failure shown inline (plus the
      // hook's toast), so the failure is never silently swallowed.
      onSettled: () => deleteGuard.release(),
    });
  };

  // ── Derived display values ─────────────────────────────────────────────
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ');
  const quietEnabled = Boolean(user.quiet_hours_start && user.quiet_hours_end);
  const quietWarning = quietEnabled && quietHoursCoverAlmostAllDay(quietStart, quietEnd);
  // Shown while the units load (or if the read fails): the browser region's, not a hardcoded lbs.
  const regionUnits = browserDefaultUnits();
  const weightUnit = unitsQuery.data?.weight_unit ?? regionUnits.weight_unit;
  const glucoseUnit = unitsQuery.data?.glucose_unit ?? regionUnits.glucose_unit;
  const temperatureUnit = resolveTemperatureUnit(unitsQuery.data, regionUnits.temperature_unit);

  const dayOptions: SelectOption[] = Array.from({ length: 7 }, (_, i) => ({
    value: String(i),
    label: t(`emailDigest.days.${i}`),
  }));

  // ── Settings list (rows + their current values; mobile ProfileScreen twin) ──
  // Literal keys (not template strings) so the key-coverage scan can resolve them.
  const pageTitles: Record<SettingsPage, string> = {
    subscription: t('subscription.title'),
    color: t('avatarColor.label'),
    alerts: t('settingsList.rows.alerts'),
    quietHours: t('sections.quietHours'),
    digest: t('emailDigest.premiumFeature'),
    appearance: t('appearance.title'),
    language: t('sections.language'),
    units: t('settingsList.rows.units'),
    timezone: t('account.timezone'),
    tips: tCommon('tips.switch.label'),
    privacy: t('settingsList.rows.privacySecurity'),
    data: t('dataExport.cta'),
    account: t('sections.account'),
  };
  const offLabel = t('settingsList.values.off');
  const colorNames: Record<string, string> = {
    moss: t('avatarColor.names.moss'),
    coral: t('avatarColor.names.coral'),
    dusk: t('avatarColor.names.dusk'),
    clay: t('avatarColor.names.clay'),
    forest: t('avatarColor.names.forest'),
    amber: t('avatarColor.names.amber'),
    sea: t('avatarColor.names.sea'),
    indigo: t('avatarColor.names.indigo'),
    plum: t('avatarColor.names.plum'),
    berry: t('avatarColor.names.berry'),
    rust: t('avatarColor.names.rust'),
    ochre: t('avatarColor.names.ochre'),
    olive: t('avatarColor.names.olive'),
    slate: t('avatarColor.names.slate'),
  };
  const alertsValue = (() => {
    const prefs = savedPrefs();
    const fullyOn = NOTIFICATION_GROUP_ORDER.every(
      (g) => groupOn(prefs, g) && !groupMixed(prefs, g)
    );
    if (fullyOn) return t('settingsList.values.allOn');
    const allOff = NOTIFICATION_GROUP_ORDER.every((g) => !groupOn(prefs, g));
    return allOff ? t('settingsList.values.allOff') : t('settingsList.values.someOff');
  })();
  // The SAVED window (the server's), not an edit still on its way.
  const quietValue =
    user.quiet_hours_start && user.quiet_hours_end
      ? `${formatQuietEnd(normalizeTimeOfDay(user.quiet_hours_start), hourCycle)} – ${formatQuietEnd(
          normalizeTimeOfDay(user.quiet_hours_end),
          hourCycle
        )}`
      : offLabel;
  // A free owner sees an upgrade row on the page, so the row says Premium (mobile parity).
  const digestValue =
    ownsAnyCircle && !isPremium
      ? t('header.premium')
      : user.email_digest_enabled
        ? dayOptions[user.email_digest_day ?? 0]?.label
        : offLabel;
  const appearanceValue =
    themePreference === 'dark'
      ? t('appearance.themeDark')
      : themePreference === 'light'
        ? t('appearance.themeLight')
        : t('appearance.themeSystem');
  const languageCode = (user.language as SupportedLanguage) ?? 'en';
  // One lookup for the row value and the picker (endonyms, e.g. "Deutsch").
  const languageName = (code: SupportedLanguage): string => t(`language.names.${code}`);
  const timezoneValue = getTimezoneLabel(user.timezone ?? '') || t('timezoneAuto.otherZone');

  const settingsGroups: SettingsListGroup[] = [
    {
      key: 'you',
      title: t('settingsList.groups.you'),
      rows: [
        {
          id: 'subscription',
          label: pageTitles.subscription,
          value: subscription
            ? isPremium
              ? t('header.premium')
              : t('settingsList.values.free')
            : undefined,
          to: settingsPath('subscription'),
        },
        {
          id: 'circles',
          label: t('settingsList.rows.myCircles'),
          value: circles ? String(circles.length) : undefined,
          to: '/circles',
        },
        {
          id: 'color',
          label: pageTitles.color,
          value: user.avatar_color
            ? (colorNames[user.avatar_color] ??
              (parseHue(user.avatar_color) !== null ? t('avatarColor.custom') : undefined))
            : undefined,
          to: settingsPath('color'),
        },
      ],
    },
    {
      key: 'notifications',
      title: t('settingsList.groups.notifications'),
      rows: [
        { id: 'alerts', label: pageTitles.alerts, value: alertsValue, to: settingsPath('alerts') },
        {
          id: 'quietHours',
          label: pageTitles.quietHours,
          value: quietValue,
          to: settingsPath('quietHours'),
        },
        ...(showDigestSection
          ? [
              {
                id: 'digest' as const,
                label: pageTitles.digest,
                value: digestValue,
                to: settingsPath('digest'),
              },
            ]
          : []),
      ],
    },
    {
      key: 'preferences',
      title: t('settingsList.groups.preferences'),
      rows: [
        ...(isDarkModeEnabled()
          ? [
              {
                id: 'appearance' as const,
                label: pageTitles.appearance,
                value: appearanceValue,
                to: settingsPath('appearance'),
              },
            ]
          : []),
        {
          id: 'language',
          label: pageTitles.language,
          // An endonym, in its own language (WCAG 3.1.2).
          value: <span lang={languageCode}>{languageName(languageCode)}</span>,
          to: settingsPath('language'),
        },
        {
          id: 'units',
          label: pageTitles.units,
          value: `${weightUnit} · ${temperatureUnit}`,
          to: settingsPath('units'),
        },
        {
          id: 'timezone',
          label: pageTitles.timezone,
          value: timezoneValue,
          to: settingsPath('timezone'),
        },
        ...(tipsSupported
          ? [
              {
                id: 'tips' as const,
                label: pageTitles.tips,
                value: tipsOn ? undefined : offLabel,
                to: settingsPath('tips'),
              },
            ]
          : []),
      ],
    },
    {
      key: 'privacyAccount',
      title: t('settingsList.groups.privacyAccount'),
      rows: [
        { id: 'privacy', label: pageTitles.privacy, to: settingsPath('privacy') },
        { id: 'data', label: pageTitles.data, to: settingsPath('data') },
        // The existing help center; the hub reports `help_center_opened` with this source.
        {
          id: 'help',
          label: t('settingsList.rows.help'),
          to: '/help',
          state: { helpSource: 'profile' },
        },
        { id: 'account', label: pageTitles.account, to: settingsPath('account') },
      ],
    },
  ];

  // Confirm dialogs, rendered on whichever page raised them.
  const dialogs = (
    <>
      {pendingMedicationsOff ? (
        <ConfirmDialog
          offlineKind="save"
          variant="confirm"
          title={t('notifications.confirmMedicationsOff.title')}
          message={t('notifications.confirmMedicationsOff.message')}
          confirmLabel={t('notifications.confirmMedicationsOff.confirm')}
          cancelLabel={t('notifications.confirmMedicationsOff.cancel')}
          onConfirm={confirmMedicationsOff}
          onCancel={cancelMedicationsOff}
        />
      ) : null}

      {showDelete ? (
        <ConfirmDialog
          offlineKind="change"
          title={t('delete.confirmTitle')}
          message={
            <>
              <p className="m-0">{t('delete.confirmBody')}</p>
              {deleteAccount.isError ? (
                <p role="alert" className="m-0 mt-3 text-sm font-medium text-terracotta-deep">
                  {t('delete.error')}
                </p>
              ) : null}
            </>
          }
          confirmLabel={t('delete.confirm')}
          cancelLabel={t('delete.keep')}
          destructive
          confirmDisabled={deleteAccount.isPending}
          onConfirm={handleDeleteAccount}
          onCancel={() => setShowDelete(false)}
        />
      ) : null}
    </>
  );

  // ── The list: header + four groups + version footer ───────────────────
  if (!section) {
    return (
      <section className="mx-auto w-full max-w-2xl p-6 md:p-8">
        {/* Compact identity header (mobile ProfileScreen's): avatar LEFT, the
            name with its edit pencil immediately beside it, the email under the
            name. No plan pill (owner 2026-11-09): the Subscription row under YOU
            is the one place that shows the plan. The page's old title moves to
            the eyebrow. The row is NOT one pressable: the pencil is its own
            button, so nothing swallows it. */}
        <header className="flex items-center gap-4" data-testid="profile-header">
          <Avatar
            size="lg"
            name={fullName || user.email}
            colorKey={user.avatar_color}
            className="h-15! w-15!"
          />
          <div className="min-w-0 flex-1">
            <Eyebrow as="p" className="mb-0.5">
              {t('settingsList.title')}
            </Eyebrow>
            <div className="flex items-center gap-1">
              <Text variant="sheetTitle" as="h1" className="min-w-0">
                {fullName || t('account.namePlaceholder')}
              </Text>
              <button
                type="button"
                aria-label={t('account.editNameLabel')}
                onClick={() =>
                  navigate(settingsPath('account'), {
                    state: { editName: true, focusManaged: true },
                  })
                }
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors duration-fast hover:bg-bg-2 hover:text-ink"
              >
                <Icon name="pencil-outline" size="row" />
              </button>
            </div>
            <p className="m-0 break-all text-xs text-ink-2">{user.email}</p>
          </div>
        </header>

        <SettingsList groups={settingsGroups} />

        {dialogs}

        <Eyebrow as="p" className="mt-8 text-center">
          {t('footer.version', { version: pkg.version })}
        </Eyebrow>
      </section>
    );
  }

  // ── One settings page ──────────────────────────────────────────────────
  return (
    <section
      className="mx-auto w-full max-w-2xl pb-6 md:pb-8"
      data-testid={`settings-page-${section}`}
    >
      <PageMasthead
        section={t('settingsList.title')}
        tone="ink-3"
        title={pageTitles[section]}
        backTo="/profile"
      />

      <div className="px-5">
        {/* ── Subscription ──────────────────────────────────────────────── */}
        {section === 'subscription' ? <SubscriptionSection hideTitle /> : null}

        {/* ── Account ───────────────────────────────────────────────────── */}
        {section === 'account' ? (
          <>
            <SettingsCard>
              <div>
                <p className="m-0 text-sm font-medium text-ink-2">{t('account.email')}</p>
                <p className="m-0 mt-1 text-base text-ink">{user.email}</p>
              </div>

              {editingName ? (
                <>
                  <TextField
                    id="profile-first-name"
                    label={t('account.firstName')}
                    autoComplete="given-name"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    maxLength={50}
                  />
                  <TextField
                    id="profile-last-name"
                    label={t('account.lastName')}
                    autoComplete="family-name"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    maxLength={50}
                  />
                  {nameError ? (
                    <p role="alert" className="m-0 text-sm text-terracotta-deep text-balance">
                      {nameError}
                    </p>
                  ) : null}
                  <div className="flex gap-3">
                    <Button
                      size="sm"
                      onClick={handleSaveName}
                      offlineKind="save"
                      disabled={saveName.isPending || updateProfile.isPending}
                    >
                      {t('account.saveName')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setFirstName(user.first_name ?? '');
                        setLastName(user.last_name ?? '');
                        setNameError(null);
                        setEditingName(false);
                      }}
                    >
                      {t('account.cancel')}
                    </Button>
                  </div>
                </>
              ) : (
                // The name, with its pencil right beside it (the list's header
                // pencil lands here with the fields already open).
                <div className="flex items-center gap-1" data-testid="profile-account-name">
                  <p className="m-0 min-w-0 break-words text-base text-ink">
                    {fullName || t('account.namePlaceholder')}
                  </p>
                  <button
                    type="button"
                    aria-label={t('account.editNameLabel')}
                    onClick={() => setEditingName(true)}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors duration-fast hover:bg-bg-2 hover:text-ink"
                  >
                    <Icon name="pencil-outline" size="row" />
                  </button>
                </div>
              )}

              {/* Password changes happen through the sign-in reset flow — point there. */}
              <Text variant="caption">{t('account.changePasswordHint')}</Text>
            </SettingsCard>

            {/* ── Danger zone ───────────────────────────────────────────── */}
            <Card variant="outlined" padding="lg" className="mt-8 border-terracotta-deep/30">
              <Text variant="sectionLabel" as="h2">
                {t('delete.title')}
              </Text>
              <Text variant="caption" className="mt-1">
                {t('delete.description')}
              </Text>
              <Button
                variant="dangerFilled"
                className="mt-5"
                onClick={() => {
                  // Clear any stale error from a previous attempt before re-opening.
                  deleteAccount.reset();
                  setShowDelete(true);
                }}
                disabled={deleteAccount.isPending}
              >
                {t('delete.cta')}
              </Button>
            </Card>
          </>
        ) : null}

        {/* ── Time zone (read-only, follows the browser) ───────────────── */}
        {section === 'timezone' ? (
          <div data-testid="profile-timezone">
            <div className="flex items-baseline justify-between gap-4">
              <Text variant="label" as="p" id="profile-timezone-label">
                {t('account.timezone')}
              </Text>
              <Text variant="body" as="p" id="profile-timezone-value">
                {timezoneValue}
              </Text>
            </div>
            <Text variant="caption" className="mt-1">
              {t('timezoneAuto.helper')}
            </Text>
          </div>
        ) : null}

        {/* ── Your colour (member avatar) ──────────────────────────────── */}
        {section === 'color' ? (
          <SettingsCard description={t('avatarColor.hint')}>
            <AvatarColorPicker
              value={user.avatar_color}
              name={fullName || user.email}
              onChange={(value) => {
                if (value === user.avatar_color) return;
                if (blockOfflineWrite('save')) return;
                setColorSaved(false);
                updateAvatarColor.mutate(value, { onSuccess: () => setColorSaved(true) });
              }}
              busy={updateAvatarColor.isPending}
            />
            <p
              role="status"
              data-testid="avatar-color-saved"
              className="m-0 min-h-5 text-sm font-medium text-moss-deep"
            >
              {colorSaved ? t('avatarColor.saved') : ''}
            </p>
          </SettingsCard>
        ) : null}

        {/* ── Language ──────────────────────────────────────────────────── */}
        {section === 'language' ? (
          <SettingsCard description={t('language.description')}>
            <RadioGroup
              plain
              label={t('sections.language')}
              value={languageCode}
              onChange={handleLanguage}
              busy={updateProfile.isPending || saveName.isPending}
              options={(Object.keys(supportedLanguages) as SupportedLanguage[]).map((code) => ({
                value: code,
                // Endonyms ("Deutsch", "Français"): each is in its own language (WCAG 3.1.2).
                label: <span lang={code}>{languageName(code)}</span>,
              }))}
            />
          </SettingsCard>
        ) : null}

        {/* ── Alerts (the notification groups) ─────────────────────────── */}
        {section === 'alerts' ? (
          <SettingsSheetSection description={t('notifications.description')}>
            {NOTIFICATION_GROUP_ORDER.map((group) => {
              const prefs = savedPrefs();
              const mixed = groupMixed(prefs, group);
              // Literal keys (not template strings) so the key-coverage scan can resolve them.
              const copy: Record<NotificationGroup, { title: string; desc: string }> = {
                doses_taken: {
                  title: t('notifications.groups.dosesTaken'),
                  desc: t('notifications.groups.dosesTakenDesc'),
                },
                doses_not_marked: {
                  title: t('notifications.groups.dosesNotMarked'),
                  desc: t('notifications.groups.dosesNotMarkedDesc'),
                },
                tasks: {
                  title: t('notifications.groups.tasks'),
                  desc: t('notifications.groups.tasksDesc'),
                },
                notes: {
                  title: t('notifications.groups.notes'),
                  desc: t('notifications.groups.notesDesc'),
                },
                tips: {
                  title: t('notifications.groups.tips'),
                  desc: t('notifications.groups.tipsDesc'),
                },
                shifts: {
                  title: t('notifications.groups.shifts'),
                  desc: t('notifications.groups.shiftsDesc'),
                },
              };
              return (
                <SheetRow key={group}>
                  <div className="w-full">
                    <Toggle
                      checked={groupOn(prefs, group)}
                      onChange={(next) => handleNotifGroup(group, next)}
                      busy={updateNotif.isPending}
                      label={copy[group].title}
                      hint={
                        <>
                          {copy[group].desc}
                          {mixed ? (
                            <span className="mt-0.5 block font-medium">
                              {t('notifications.someTurnedOff')}
                            </span>
                          ) : null}
                        </>
                      }
                    />
                  </div>
                </SheetRow>
              );
            })}
          </SettingsSheetSection>
        ) : null}

        {/* ── Quiet hours ───────────────────────────────────────────────── */}
        {section === 'quietHours' ? (
          <SettingsSheetSection description={t('quietHours.description')}>
            <SheetRow>
              <div className="w-full">
                <Toggle
                  checked={quietEnabled}
                  onChange={handleQuietEnabledToggle}
                  busy={updateQuiet.isPending}
                  label={t('quietHours.enable')}
                />
              </div>
            </SheetRow>
            {/* Help only while quiet hours are not set up (owner 2026-11-08, mobile parity). */}
            {!quietEnabled ? (
              <SheetRow>
                <HowDoesThisWork slug="quiet-hours" />
              </SheetRow>
            ) : null}
            {quietEnabled ? (
              <SheetRow>
                <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2">
                  <TimeField
                    id="profile-quiet-start"
                    label={t('quietHours.start')}
                    value={quietStart}
                    onChange={(e) => handleQuietTime(e.target.value, quietEnd)}
                    busy={updateQuiet.isPending}
                  />
                  <TimeField
                    id="profile-quiet-end"
                    label={t('quietHours.end')}
                    value={quietEnd}
                    onChange={(e) => handleQuietTime(quietStart, e.target.value)}
                    busy={updateQuiet.isPending}
                  />
                </div>
              </SheetRow>
            ) : null}
            {/* The live region is ALWAYS mounted and only its content comes and goes:
                a region inserted together with its text is often not announced
                (WCAG 4.1.3). Polite: a non-blocking warning should not cut off the
                time field's own announcement. The wrapper carries the row's divider,
                since the row inside it is a first child and drops its own. */}
            <div
              role="status"
              data-testid="quiet-hours-almost-all-day-region"
              className={quietWarning ? 'border-t border-line-2' : undefined}
            >
              {quietWarning ? (
                <SheetRow>
                  <p
                    data-testid="quiet-hours-almost-all-day-warning"
                    className="m-0 text-sm text-amber-deep text-balance"
                  >
                    {t('quietHours.almostAllDayWarning', {
                      endTime: formatQuietEnd(quietEnd, hourCycle),
                    })}
                  </p>
                </SheetRow>
              ) : null}
            </div>
          </SettingsSheetSection>
        ) : null}

        {/* ── Units ─────────────────────────────────────────────────────── */}
        {section === 'units' ? (
          <SettingsCard description={t('units.description')}>
            <RadioGroup
              plain
              label={t('units.weight')}
              value={weightUnit}
              onChange={handleWeightUnit}
              busy={updateUnits.isPending}
              options={[
                { value: 'lbs', label: t('units.lbs') },
                { value: 'kg', label: t('units.kg') },
              ]}
            />
            <RadioGroup
              plain
              label={t('units.glucose')}
              value={glucoseUnit}
              onChange={handleGlucoseUnit}
              busy={updateUnits.isPending}
              options={[
                { value: 'mg/dL', label: t('units.mgdl') },
                { value: 'mmol/L', label: t('units.mmoll') },
              ]}
            />
            <RadioGroup
              plain
              label={t('units.temperature')}
              value={temperatureUnit}
              onChange={handleTemperatureUnit}
              busy={updateUnits.isPending}
              options={[
                { value: '°F', label: t('units.fahrenheit') },
                { value: '°C', label: t('units.celsius') },
              ]}
            />
          </SettingsCard>
        ) : null}

        {/* ── Tips (first-time pointers; the same switch as Today's Tips row) ─────── */}
        {section === 'tips' && tipsSupported ? (
          <SettingsSheetSection>
            <SheetRow>
              <div className="w-full">
                <Toggle
                  id="profile-tips-switch"
                  checked={tipsOn}
                  onChange={(next) => setTipsEnabled(next, 'settings')}
                  label={tCommon('tips.switch.label')}
                  hint={tCommon('tips.switch.hint')}
                />
              </div>
            </SheetRow>
          </SettingsSheetSection>
        ) : null}

        {/* ── Appearance (System / Light / Dark) ─────────────────────────── */}
        {section === 'appearance' ? <ThemePreferenceSelector hideTitle /> : null}

        {/* ── Privacy ───────────────────────────────────────────────────── */}
        {/*
          The opt-in the privacy policy has always described, and the place to
          CHANGE an answer — the signup flow is where it is first asked
          (pages/SignUpPage.tsx). Both write through
          `recordAnalyticsConsentDecision`, so this toggle always reflects
          whatever the signup checkbox recorded. Defaults OFF: web does not
          grandfather an unasked visitor into full analytics — see
          `GRANDFATHER_UNASKED_WEB_USERS` in lib/analyticsMode.
        */}
        {section === 'privacy' ? (
          <SettingsSheetSection description={t('analytics.description')}>
            <SheetRow>
              <div className="w-full">
                <Toggle
                  checked={analyticsEnabled}
                  onChange={handleAnalyticsToggle}
                  label={t('analytics.enable')}
                  hint={t('analytics.hint')}
                />
              </div>
            </SheetRow>
          </SettingsSheetSection>
        ) : null}

        {/* ── Weekly care summary (email digest) ────────────────────────── */}
        {section === 'digest' && showDigestSection ? (
          <SettingsSheetSection description={t('emailDigest.description')}>
            {/* Turning it OFF is always allowed, so an owner whose Premium lapsed with the
                summary still on keeps the switch. */}
            {ownsAnyCircle && !isPremium && !user.email_digest_enabled ? (
              <SheetRow>
                <div className="flex w-full items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <Text variant="label" as="p">
                      {t('emailDigest.premiumFeature')}
                    </Text>
                    <Text variant="caption" className="mt-0.5">
                      {t('emailDigest.premiumNote')}
                    </Text>
                  </div>
                  <Button variant="secondary" onClick={() => promptDigestUpgrade()}>
                    {t('emailDigest.upgrade')}
                  </Button>
                </div>
              </SheetRow>
            ) : (
              <SheetRow>
                <div className="w-full">
                  <Toggle
                    checked={Boolean(user.email_digest_enabled)}
                    onChange={handleDigestEnabled}
                    busy={updateDigest.isPending}
                    label={t('emailDigest.enable')}
                  />
                </div>
              </SheetRow>
            )}
            {user.email_digest_enabled ? (
              <SheetRow>
                <div className="w-full">
                  <Select
                    id="profile-digest-day"
                    label={t('emailDigest.day')}
                    options={dayOptions}
                    value={String(user.email_digest_day ?? 0)}
                    onChange={(e) => handleDigestDay(Number(e.target.value))}
                    busy={updateDigest.isPending}
                  />
                </div>
              </SheetRow>
            ) : null}
          </SettingsSheetSection>
        ) : null}

        {/* ── Your data (GDPR export) ───────────────────────────────────── */}
        {section === 'data' ? <DataExportSection hideTitle /> : null}
      </div>

      {dialogs}
    </section>
  );
}
