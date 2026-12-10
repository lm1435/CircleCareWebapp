import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import type { CircleLinkSource } from '@/lib/circleLinkNotMember';
import { handOffFocusSoon } from '@/lib/focusHandoff';

/**
 * Calm notice at the top of the circle list: a link pointed at a circle this
 * account is not in. role="status" announces it once, politely; the text wraps
 * (no fixed widths) so it holds at 200% zoom. Fires `circle_link_not_member`
 * once per mount (never the circle id). Close removes itself, so it hands focus
 * to the page heading instead of letting it fall to <body> (WCAG 2.4.3).
 */
export function CircleLinkNotMemberNotice({
  source,
  onDismiss,
}: {
  source: CircleLinkSource;
  onDismiss: () => void;
}): ReactElement {
  const { t } = useTranslation(['circles', 'common']);
  const firedRef = useRef(false);
  useEffect(() => {
    if (firedRef.current) return;
    firedRef.current = true;
    Analytics.circleLinkNotMember({ source });
  }, [source]);
  return (
    <Card
      variant="filled"
      padding="sm"
      role="status"
      data-testid="circle-link-not-member"
      className="mb-6 flex flex-wrap items-center justify-between gap-3"
    >
      <p className="min-w-0 flex-1 basis-64 text-sm text-ink-2">{t('circles:linkNotMember.body')}</p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          onDismiss();
          handOffFocusSoon();
        }}
      >
        {t('common:close')}
      </Button>
    </Card>
  );
}
