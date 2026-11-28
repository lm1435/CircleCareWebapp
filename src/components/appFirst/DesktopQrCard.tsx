import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { APP_QR_TARGET_URL } from '@/lib/appFirst';
import { QrCode } from './QrCode';

/**
 * Desktop and laptop: the web flow is unchanged; this card only offers a way to get the app onto the phone.
 * The QR code (drawn locally) opens the site's smart link, which sends the phone to its own store. The invite
 * code, when there is one, is shown beside it: the QR carries no code (the link is the same for everyone).
 */
export function DesktopQrCard({
  inviteCode,
  onDismiss,
}: {
  inviteCode?: string;
  onDismiss?: () => void;
}): ReactElement {
  const { t } = useTranslation('common');
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    Analytics.appFirstShown({ surface: 'desktop_qr', platform: 'desktop' });
  }, []);
  return (
    <Card
      as="section"
      variant="filled"
      padding="sm"
      aria-labelledby="app-first-qr-title"
      data-testid="app-first-desktop-qr"
      className="flex flex-col gap-3 sm:flex-row sm:items-center"
    >
      <QrCode value={APP_QR_TARGET_URL} label={t('appFirst.qrAlt')} />
      <div className="flex min-w-0 flex-col gap-2">
        <h2 id="app-first-qr-title" className="m-0 text-md font-semibold text-ink">
          {t('appFirst.qrTitle')}
        </h2>
        <p className="m-0 text-sm text-ink-2">{t('appFirst.reason')}</p>
        <p className="m-0 text-sm text-ink-2">{t('appFirst.qrBody')}</p>
        {inviteCode ? (
          <p className="m-0 text-sm text-ink-2">
            {t('appFirst.codeLabel')}{' '}
            <span className="select-all font-mono font-semibold text-ink" data-testid="app-first-qr-code">
              {inviteCode}
            </span>
          </p>
        ) : null}
        {onDismiss ? (
          <Button
            variant="ghost"
            tone="neutral"
            size="sm"
            className="self-start"
            onClick={() => {
              Analytics.appFirstDismissed({ surface: 'desktop_qr' });
              onDismiss();
            }}
            data-testid="app-first-dismiss"
          >
            {t('appFirst.dismiss')}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
