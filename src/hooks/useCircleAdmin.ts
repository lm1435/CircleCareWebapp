import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from '@tanstack/react-query';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createCircle,
  deleteCircle,
  updateCircle,
  type Circle,
  type CreateCircleRequest,
  type UpdateCircleRequest,
} from '@/api/circles';
import type { CircleDetail } from '@/api/circleMembers';
import { queryKeys } from '@/lib/queryKeys';
import { invalidateCircleAccessFlags } from '@/lib/circleAccessFlags';
import {
  failureContext,
  isPermissionDeniedError,
  isSubscriptionRequiredError,
  type FailureAction,
  isUnreportedFailure,
} from '@/lib/apiErrors';
import { useToast } from '@/components/ui';
import { usePremiumGate } from '@/hooks/usePremiumGate';
import { Analytics } from '@/lib/analytics';
import { newIdempotencyKey } from '@/lib/idempotentWrite';
import { isNoResponseFailure } from '@/lib/apiErrors';

// Plan Stage 8, Task 8.2 — owner-only circle edit/delete mutations.
//
// New file (does NOT collide with useCircle.ts / useCircles.ts /
// useCircleMembers.ts). Mirrors the SHIPPED mutation pattern in
// useMedConfirmation.ts / useCircleMembers.ts: mutationFn → onSuccess
// invalidates the same circle query families those hooks touch (reuse
// queryKeys — do NOT invent shapes) → onError distinguishes a 402/403
// rejection from a generic failure via the shared apiErrors helpers.
//
// Navigation is intentionally NOT wired here: deleteCircle resolves cleanly and
// the calling page navigates to the circle picker (the hook stays nav-agnostic
// so it's reusable + trivially testable).

/** Refresh the circle detail (members/recipient fields) + summary + list. */
function invalidateCircleQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  circleId: string
): void {
  void queryClient.invalidateQueries({ queryKey: queryKeys.circle(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.circleDetail(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.circles });
}

/** Refresh every query whose answer depends on the circle's time zone. */
function invalidateCircleZoneQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  circleId: string
): void {
  // `calendarEvents(circleId)` is the prefix of the range, presence and single
  // event keys, so one call covers them all.
  void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.shifts(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.medicationTodaySummary(circleId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.medicationConfirmations(circleId) });
}

/** Shared onError for circle-admin mutations (owner-gated → mostly 403). */
export function useCircleAdminOnError(
  circleId: string,
  action: FailureAction
): (error: unknown) => void {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  // Circle/seat quota rejections — CAPACITY, the bucket mobile uses for a hard
  // limit that an upgrade actually lifts. Circle-level (owner's tier):
  // owner-aware. `useCreateCircle` below is the viewer's OWN plan and is not.
  const { promptUpgrade } = usePremiumGate('capacity', { circleId });
  const { t } = useTranslation(['common', 'members']);

  return (error: unknown) => {
    // `error_occurred` for the admin digest: enums only, no circle_id.
    // A 402 SUBSCRIPTION_REQUIRED is a paywall moment (the upgrade prompt below), not an error.
    if (!isUnreportedFailure(error)) Analytics.errorOccurred('circle_edit', `circle_edit_${action}_failed`, failureContext('circle_edit', action, error));
    if (isSubscriptionRequiredError(error)) {
      promptUpgrade();
      invalidateCircleAccessFlags(queryClient, circleId);
    } else if ((error as { error?: { code?: string } } | null)?.error?.code === 'CIRCLE_ARCHIVED') {
      // The circle was archived since the page loaded: the same "inactive" message the member actions show.
      showToast(t('errors.circleInactive'), 'error');
      invalidateCircleQueries(queryClient, circleId);
    } else if (isPermissionDeniedError(error)) {
      showToast(t('errors.permissionDenied'), 'error');
      invalidateCircleAccessFlags(queryClient, circleId);
    } else {
      showToast(t('errors.saveFailed'), 'error');
    }
  };
}

/**
 * True for a 403 `CIRCLE_LIMIT_REACHED` rejection — the user already owns the
 * maximum of 5 circles and no upgrade can lift it (distinct from the free-tier
 * 402 `SUBSCRIPTION_REQUIRED` path, which CAN be lifted by upgrading). The
 * caller shows a "max 5 circles" message rather than "open the app to upgrade".
 *
 * apiErrors.ts is intentionally not extended for this single create-only code,
 * so it's classified inline here (same envelope shape: `{ error: { code } }`).
 */
function isCircleLimitReachedError(err: unknown): boolean {
  const code = (err as { error?: { code?: string } } | null)?.error?.code;
  return code === 'CIRCLE_LIMIT_REACHED';
}

/**
 * POST /circles — create a new care circle (plan Stage 8, Task 8.6b).
 *
 * On success, invalidates the circle list and resolves with the new `Circle`
 * so the caller can navigate to its calendar. Error handling distinguishes the
 * three freemium outcomes:
 *   - 402 SUBSCRIPTION_REQUIRED (free tier, ≥1 circle) → "open app to upgrade"
 *   - 403 CIRCLE_LIMIT_REACHED  (any tier, ≥5 circles) → "max 5 circles"
 *   - 403 view/read-only        → generic permission toast
 * The dedicated onError is local (not the shared `useCircleAdminOnError`) so it
 * can surface the distinct circle-limit message.
 */
export function useCreateCircle(): UseMutationResult<Circle, unknown, CreateCircleRequest> {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  // The free-tier circle limit on create — CAPACITY.
  const { promptUpgrade } = usePremiumGate('capacity');
  const { t } = useTranslation(['common', 'circles']);

  // ONE Idempotency-Key per form attempt (1.4.3 audit item 15): the in-call retries share it (the
  // API client reuses the request), and so does a manual re-tap of Create after a failure whose
  // response was lost, so a circle that DID land is returned, never doubled. A changed form (other
  // payload) is a new attempt; a success ends the attempt.
  const attempt = useRef<{ sig: string; key: string } | null>(null);

  return useMutation({
    mutationFn: (data: CreateCircleRequest) => {
      const sig = JSON.stringify(data);
      if (!attempt.current || attempt.current.sig !== sig) {
        attempt.current = { sig, key: newIdempotencyKey() };
      }
      return createCircle(data, { idempotencyKey: attempt.current.key });
    },
    onSuccess: () => {
      attempt.current = null;
      void queryClient.invalidateQueries({ queryKey: queryKeys.circles });
    },
    onError: (error: unknown) => {
      // A refusal (4xx) ends the attempt: only a failure with NO answer reuses the key. (POST /circles
      // keeps its own `findCircleByCreateKey` lookup and caches no answer per key, so this is just caution.)
      if (!isNoResponseFailure(error)) attempt.current = null;
      if (isSubscriptionRequiredError(error)) {
        promptUpgrade();
      } else if (isCircleLimitReachedError(error)) {
        showToast(t('circles:create.limitReached'), 'error');
      } else if (isPermissionDeniedError(error)) {
        showToast(t('common:errors.permissionDenied'), 'error');
      } else {
        // Create-specific reassurance copy — nothing was saved, safe to retry.
        showToast(t('circles:create.failed'), 'error');
      }
    },
  });
}

/** PATCH /circles/:circleId — owner edits recipient name / DOB / conditions. */
export function useUpdateCircle(
  circleId: string
): UseMutationResult<void, unknown, UpdateCircleRequest> {
  const queryClient = useQueryClient();
  const onError = useCircleAdminOnError(circleId, 'update');

  return useMutation({
    mutationFn: async (data: UpdateCircleRequest) => {
      const saved = await updateCircle(circleId, data);
      // A backend that predates the circle colour accepts the PATCH and drops the field. Do not call
      // that a save: the echoed circle must carry the value we sent (the failure path below still refetches).
      // Compare VALUES, not presence: a migrated backend still running old code echoes `null` for what we sent.
      if ('recipient_avatar_color' in data && saved?.recipient_avatar_color !== (data.recipient_avatar_color ?? null)) {
        throw { error: { code: 'COLOR_NOT_SAVED' } };
      }
    },
    onSuccess: (_result, data) => {
      Analytics.circleUpdated(circleId);
      // The shared recipient colour: write it into both caches now so every avatar changes without
      // waiting for the refetch (the invalidation below confirms it).
      if ('recipient_avatar_color' in data) {
        const color = data.recipient_avatar_color ?? null;
        queryClient.setQueryData<CircleDetail | undefined>(queryKeys.circleDetail(circleId), (old) =>
          old ? { ...old, recipient_avatar_color: color } : old
        );
        queryClient.setQueryData<Circle[] | undefined>(queryKeys.circles, (old) =>
          old?.map((c) => (c.id === circleId ? { ...c, recipient_avatar_color: color } : c))
        );
      }
      invalidateCircleQueries(queryClient, circleId);
      // A circle time-zone change moves "today", past-due and dose windows for
      // every schedule surface (times are stored naive-local in the circle
      // zone), so the calendar + medication caches are stale too.
      if (data && 'timezone' in data) invalidateCircleZoneQueries(queryClient, circleId);
    },
    onError: (error: unknown, data) => {
      onError(error);
      // The other fields of a mixed save may have landed: refresh either way.
      if (data && 'recipient_avatar_color' in data) invalidateCircleQueries(queryClient, circleId);
    },
  });
}

/**
 * DELETE /circles/:circleId — owner deletes (soft-archives) the circle.
 * On success the circle is gone from the list; the caller navigates to the
 * circle picker (this hook does not touch navigation).
 */
export function useDeleteCircle(
  circleId: string
): UseMutationResult<void, unknown, void> {
  const queryClient = useQueryClient();
  const onError = useCircleAdminOnError(circleId, 'delete');

  return useMutation({
    mutationFn: () => deleteCircle(circleId),
    onSuccess: () => {
      Analytics.circleDeleted(circleId);
      // The circle no longer exists — drop its detail and refresh the list so
      // the picker reflects the deletion immediately.
      void queryClient.invalidateQueries({ queryKey: queryKeys.circleDetail(circleId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.circles });
    },
    onError,
  });
}
