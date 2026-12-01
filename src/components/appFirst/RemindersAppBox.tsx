import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { getDevicePlatforms } from '@/api/pushTokens';
import { StoreBadges } from '@/components/layout/StoreBadges';
import { Card } from '@/components/ui';
import { useCoarsePointer } from '@/hooks/useCoarsePointer';
import { useDeviceKind } from '@/hooks/useDeviceKind';
import { Analytics } from '@/lib/analytics';
import { APP_QR_TARGET_URL } from '@/lib/appFirst';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { QrCode } from './QrCode';

/** Below Tailwind's `sm`: a phone-width window gets the store badges, never a QR it cannot scan with itself. */
export const PHONE_WIDTH_QUERY = '(max-width: 639px)';

function readMatch(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/**
 * "Get reminders on your phone" under the add / edit form's Reminders line (owner 2026-12-01). Reminders go only
 * to phones with the CircleCare app, so a person with NO phone registered is shown how to get it there:
 *  - desktop (fine pointer, wide window): the QR from Today (same smart link, it sends each phone to its store);
 *  - a phone-width window or a touch browser: the store badges (the visitor's own store when it is known).
 *
 * WHO HAS THE APP: `GET /push-tokens/platforms`, the signed-in user's OWN active push registrations, open to every
 * role (the same cache entry Today's app-first panel and the store-review banner read). Shown ONLY when that read
 * succeeded with no platform: while it is pending, or when it failed, nothing shows (never a false "you don't have
 * the app"). Coverage caveat from the endpoint: someone with the app who never allowed notifications has no row, so
 * reads as no app; for them the box is still true (no reminder reaches that phone).
 */
export function RemindersAppBox(): ReactElement | null {
  const { t } = useTranslation(['calendar', 'common']);
  const userId = useAuthStore((s) => s.user?.id);
  const device = useDeviceKind();
  const coarse = useCoarsePointer();
  const [narrow] = useState(() => readMatch(PHONE_WIDTH_QUERY));
  const titleId = useId();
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
  const knownNoApp = !!userId && platforms.isSuccess && Array.isArray(platforms.data) && platforms.data.length === 0;
  const badges = coarse || narrow || device.kind !== 'desktop';
  const platform = badges ? device.platform : 'desktop';

  const shown = useRef(false);
  useEffect(() => {
    if (!knownNoApp || shown.current) return;
    shown.current = true;
    Analytics.appFirstShown({ surface: 'reminders_qr', platform });
  }, [knownNoApp, platform]);

  if (!knownNoApp) return null;

  const only = device.platform === 'ios' || device.platform === 'android' ? device.platform : undefined;
  return (
    <Card
      as="section"
      variant="filled"
      padding="sm"
      aria-labelledby={titleId}
      data-testid="reminders-app-box"
      data-presentation={badges ? 'badges' : 'qr'}
      className="flex flex-col gap-3 sm:flex-row sm:items-center"
    >
      {badges ? null : <QrCode value={APP_QR_TARGET_URL} label={t('common:appFirst.qrAlt')} size={96} />}
      <div className="flex min-w-0 flex-col gap-2">
        <p id={titleId} className="m-0 text-md font-semibold text-ink">
          {t('addEvent.reminders.getOnPhone')}
        </p>
        {badges ? (
          <StoreBadges
            layout="row"
            only={only}
            onStoreClick={(store) =>
              Analytics.appFirstStoreTapped({ surface: 'reminders_qr', store: store === 'android' ? 'play' : 'app_store' })
            }
          />
        ) : (
          <p className="m-0 text-sm text-ink-2">{t('common:appFirst.qrBody')}</p>
        )}
      </div>
    </Card>
  );
}
