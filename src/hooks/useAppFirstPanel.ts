import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getDevicePlatforms } from '@/api/pushTokens';
import { queryClient } from '@/lib/queryClient';
import { useDeviceKind } from '@/hooks/useDeviceKind';
import { getCurrentUser } from '@/api/users';
import { queryKeys } from '@/lib/queryKeys';
import { appFirstPanelDue, isYoungAccount, readAppFirstDismissedAt, recordAppFirstDismissed } from '@/lib/appFirst';
import type { DeviceInfo } from '@/lib/deviceKind';
import { useAuthStore } from '@/store/authStore';

export interface AppFirstPanelState {
  show: boolean;
  /** The account is under 14 days old (read from `GET /users/me`: the login payload has no `created_at`). */
  young: boolean;
  device: DeviceInfo;
  dismiss: () => void;
}

/**
 * Should the "Get the app" panel show now? Rules (owner 2026-11-28):
 *  - never once the account has an ACTIVE MOBILE PUSH REGISTRATION: the client already knows this from
 *    `GET /push-tokens/platforms` (`useDevicePlatforms`); no backend field was added. While that read is still
 *    pending the panel waits (no flash for someone who has the app); a failed read (an old backend) counts as
 *    "no app yet" because that is what the endpoint's own contract says.
 *  - a dismissal hides it for a week.
 */
export function useAppFirstPanel(): AppFirstPanelState {
  const userId = useAuthStore((s) => s.user?.id);
  const device = useDeviceKind();
  // Same cache entry as `useDevicePlatforms` (the store-review banner reads it too), read through the shared client so
  // the panel never depends on where a QueryClientProvider sits.
  const platforms = useQuery(
    {
      queryKey: ['devicePlatforms', userId],
      queryFn: getDevicePlatforms,
      enabled: !!userId,
      staleTime: 1000 * 60 * 60 * 24,
      retry: false,
    },
    queryClient
  );
  const [dismissedNow, setDismissedNow] = useState(false);
  const account = useQuery(
    { queryKey: queryKeys.currentUser, queryFn: getCurrentUser, enabled: !!userId, staleTime: 60_000 },
    queryClient
  );
  const young = isYoungAccount(account.data?.created_at);
  const hasApp = (platforms.data?.length ?? 0) > 0;
  // Disabled (no user yet) reports pending forever: the panel needs a signed-in user anyway.
  const known = !platforms.isPending;
  const due = appFirstPanelDue(readAppFirstDismissedAt(userId));
  const dismiss = useCallback(() => {
    recordAppFirstDismissed(userId);
    setDismissedNow(true);
  }, [userId]);
  return { young, show: !!userId && known && !hasApp && due && !dismissedNow, device, dismiss };
}
