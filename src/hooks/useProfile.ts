import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  deleteAccount,
  updateEmailDigest,
  updateNotificationPrefs,
  updateProfile,
  updateQuietHours,
  updateUnitPreferences,
  type UnitPreferences,
  type UpdateEmailDigestRequest,
  type UpdateNotificationPreferencesRequest,
  type UpdateProfileRequest,
  type UpdateQuietHoursRequest,
  type UpdateUnitPreferencesRequest,
  type User,
} from '@/api/users';
import { queryKeys } from '@/lib/queryKeys';
import { clearSignedInBefore } from '@/lib/signedInBefore';
import { failureContext, isSubscriptionRequiredError, type FailureAction, isUnreportedFailure } from '@/lib/apiErrors';
import { Analytics } from '@/lib/analytics';
import { parseHue } from '@/lib/avatarHue';
import { useToast } from '@/components/ui';
import { usePremiumGate } from '@/hooks/usePremiumGate';
import i18n from '@/i18n';

// Stage 7, Task 7.2 — profile & settings mutation hooks. Mirror the shipped
// mutation pattern in useMedConfirmation.ts: mutationFn → onSuccess invalidates
// the relevant query family → onError surfaces a toast.
//
// The backend routes live in backend/src/routes/users.ts; the api functions in
// src/api/users.ts. These are USER-scoped (PATCH/PUT/DELETE /users/me/*), so the
// only invalidation needed is queryKeys.currentUser (and unitPreferences for the
// units PUT, which returns the bare prefs payload rather than a full user).

/**
 * Every profile/settings mutation's onError counts the failure for the admin
 * digest as `error_occurred` (mobile parity). USER-scoped, so there is no
 * circle_id; `code` is the closed-set `classifyFailureCode` value — never the
 * submitted values (name, timezone) and never the toast copy.
 */
function reportProfileError(error: unknown, action: FailureAction = 'update'): void {
  // A 402 SUBSCRIPTION_REQUIRED is a paywall moment (the upgrade prompt below), not an error.
  if (!isUnreportedFailure(error)) Analytics.errorOccurred('profile', `profile_${action}_failed`, failureContext('profile', action, error));
}

/**
 * PATCH /users/me — name / timezone / language. When `language` changes, also
 * switch the live i18n instance so the UI re-renders in the new locale
 * immediately (mirrors mobile ProfileScreen which calls i18n.changeLanguage on
 * language select). We import the CONFIGURED instance from '@/i18n'.
 */
export function useUpdateProfile(): UseMutationResult<User, unknown, UpdateProfileRequest> {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { t } = useTranslation('common');

  return useMutation({
    mutationFn: (data: UpdateProfileRequest) => updateProfile(data),
    onSuccess: (_user, variables) => {
      if (variables.language && variables.language !== i18n.language) {
        void i18n.changeLanguage(variables.language);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
    },
    onError: (error) => {
      reportProfileError(error);
      showToast(t('errors.saveFailed'), 'error');
    },
  });
}

/**
 * Member colour (`users.avatar_color`). Optimistic: the picker, the header
 * avatar and the Profile preview repaint on the click, and an error puts the
 * previous value back and toasts `profile:avatarColor.saveFailed`. Other
 * members see the colour through the circle detail's members embed, so every
 * cached circle is invalidated once the save settles.
 */
export function useUpdateAvatarColor(): UseMutationResult<
  User,
  unknown,
  string,
  { previous: User | undefined }
> {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { t } = useTranslation('profile');

  return useMutation({
    mutationFn: (avatar_color: string) => updateProfile({ avatar_color }),
    onMutate: async (avatar_color) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.currentUser });
      const previous = queryClient.getQueryData<User>(queryKeys.currentUser);
      queryClient.setQueryData<User>(queryKeys.currentUser, (old) =>
        old ? { ...old, avatar_color } : old
      );
      return { previous };
    },
    onSuccess: (_user, avatar_color) => {
      // Enum only: the quick-pick key, or 'custom_hue' (never the raw hue).
      Analytics.avatarColorChanged(parseHue(avatar_color) !== null ? 'custom_hue' : avatar_color);
    },
    onError: (error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.currentUser, context.previous);
      }
      reportProfileError(error);
      showToast(t('avatarColor.saveFailed'), 'error');
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
      void queryClient.invalidateQueries({ queryKey: queryKeys.circles });
      void queryClient.invalidateQueries({ queryKey: ['circle'] });
    },
  });
}

/** PATCH /users/me/notification-preferences — partial boolean flags. */
export function useUpdateNotificationPrefs(): UseMutationResult<
  User,
  unknown,
  UpdateNotificationPreferencesRequest
> {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { t } = useTranslation('common');

  return useMutation({
    mutationFn: (data: UpdateNotificationPreferencesRequest) => updateNotificationPrefs(data),
    onSuccess: (user) => {
      // ProfilePage renders each switch straight from the currentUser query
      // (no local state) and re-enables them when this mutation settles. With
      // invalidate alone the switches came back ENABLED but still showing the
      // PRE-toggle value until the refetch landed, so a second click in that
      // window re-sent the value just saved (the toggle never turned back) and
      // `handleNotif`'s event_notes pin read the stale value too. Write the
      // PATCH response's preferences into the cache first — this callback is
      // awaited before `isPending` clears, so the switches re-enable already
      // showing the saved state — then refetch to reconcile.
      if (user?.notification_preferences) {
        queryClient.setQueryData<User>(queryKeys.currentUser, (old) =>
          old ? { ...old, notification_preferences: user.notification_preferences } : old
        );
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
    },
    onError: (error) => {
      reportProfileError(error);
      showToast(t('errors.saveFailed'), 'error');
    },
  });
}

/** PATCH /users/me/quiet-hours — both values nullable to disable quiet hours. */
export function useUpdateQuietHours(): UseMutationResult<
  User,
  unknown,
  UpdateQuietHoursRequest
> {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { t } = useTranslation('common');

  return useMutation({
    mutationFn: (data: UpdateQuietHoursRequest) => updateQuietHours(data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
    },
    onError: (error) => {
      reportProfileError(error);
      showToast(t('errors.saveFailed'), 'error');
    },
  });
}

/**
 * PUT /users/me/unit-preferences. The route returns the bare prefs (not a full
 * user), so we seed the cache directly AND invalidate the shared
 * queryKeys.unitPreferences key (reused — do NOT mint a new key).
 */
export function useUpdateUnitPrefs(): UseMutationResult<
  UnitPreferences,
  unknown,
  UpdateUnitPreferencesRequest
> {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { t } = useTranslation('common');

  return useMutation({
    mutationFn: (data: UpdateUnitPreferencesRequest) => updateUnitPreferences(data),
    onSuccess: (prefs) => {
      queryClient.setQueryData(queryKeys.unitPreferences, prefs);
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences });
    },
    onError: (error) => {
      reportProfileError(error);
      showToast(t('errors.saveFailed'), 'error');
    },
  });
}

/**
 * PATCH /users/me/email-digest — Premium feature. Enabling on a FREE tier
 * rejects with 402 SUBSCRIPTION_REQUIRED; the web cannot transact, so we surface
 * "open the app to upgrade". Disabling is always allowed.
 */
export function useUpdateEmailDigest(): UseMutationResult<
  User,
  unknown,
  UpdateEmailDigestRequest
> {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  // Email digest is a premium feature, not a quota — FEATURE.
  const { promptUpgrade } = usePremiumGate('feature');
  const { t } = useTranslation('common');

  return useMutation({
    mutationFn: (data: UpdateEmailDigestRequest) => updateEmailDigest(data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
    },
    onError: (error) => {
      reportProfileError(error);
      if (isSubscriptionRequiredError(error)) {
        promptUpgrade();
      } else {
        showToast(t('errors.saveFailed'), 'error');
      }
    },
  });
}

/**
 * DELETE /users/me — account deletion (soft-delete server-side). On success the
 * CALLER clears the React Query cache + signs out (we do not wire navigation or
 * cache-clear here — it is exposed cleanly for the ProfilePage danger zone).
 */
export function useDeleteAccount(): UseMutationResult<void, unknown, void> {
  const { showToast } = useToast();
  const { t } = useTranslation('profile');

  return useMutation({
    mutationFn: async () => {
      await deleteAccount();
      // The account is gone: this browser lands on the new first run again (1.4.6), not on Sign in.
      clearSignedInBefore();
    },
    onError: (error) => {
      reportProfileError(error, 'delete');
      // Deletion failing is scarier than a settings save — say explicitly that
      // the account is unchanged and where to get help.
      showToast(t('delete.error'), 'error');
    },
  });
}
