import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { StoreBadges } from '@/components/layout/StoreBadges';
import { Button, Card } from '@/components/ui';
import { useDeviceKind } from '@/hooks/useDeviceKind';
import { Analytics, type AppFirstSurface } from '@/lib/analytics';
import { playStoreUrlFor } from '@/lib/appFirst';

export interface AppFirstBlockProps {
  surface: Exclude<AppFirstSurface, 'invite' | 'desktop_qr' | 'reminders_qr'>;
  /** Present on a post-join panel for an invite: the Android install referrer carries it. */
  inviteCode?: string;
  /** Post-join panel: a "Not now" that hides it for a week. */
  onDismiss?: () => void;
}

/**
 * The compact "Get the app" block for a PHONE or TABLET browser: the one reason, and the store button for the
 * detected platform (both when the platform is unknown). Never blocks anything: it sits above or beside the form
 * or page it belongs to. Renders nothing on a desktop.
 */
export function AppFirstBlock({ surface, inviteCode, onDismiss }: AppFirstBlockProps): ReactElement | null {
  const { t } = useTranslation('common');
  const device = useDeviceKind();
  const shown = useRef(false);
  const isPhoneOrTablet = device.kind !== 'desktop';
  useEffect(() => {
    if (!isPhoneOrTablet || shown.current) return;
    shown.current = true;
    Analytics.appFirstShown({ surface, platform: device.platform });
  }, [isPhoneOrTablet, surface, device.platform]);
  if (!isPhoneOrTablet) return null;
  const only = device.platform === 'ios' || device.platform === 'android' ? device.platform : undefined;
  const headingId = `app-first-${surface}`;
  return (
    <Card
      as="section"
      variant="filled"
      padding="sm"
      aria-labelledby={headingId}
      data-testid={`app-first-${surface}`}
      className="flex flex-col gap-3"
    >
      <h2 id={headingId} className="m-0 text-md font-semibold text-ink">
        {t('appFirst.getApp')}
      </h2>
      <p className="m-0 text-sm text-ink-2">{t('appFirst.reason')}</p>
      <StoreBadges
        layout="row"
        only={only}
        playHref={playStoreUrlFor(inviteCode)}
        onStoreClick={(store) =>
          Analytics.appFirstStoreTapped({ surface, store: store === 'android' ? 'play' : 'app_store' })
        }
      />
      {onDismiss ? (
        <Button
          variant="ghost"
          tone="neutral"
          size="sm"
          className="self-start"
          onClick={() => {
            Analytics.appFirstDismissed({ surface });
            onDismiss();
          }}
          data-testid="app-first-dismiss"
        >
          {t('appFirst.dismiss')}
        </Button>
      ) : null}
    </Card>
  );
}
