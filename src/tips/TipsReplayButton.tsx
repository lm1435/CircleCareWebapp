import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import type { GuideId } from './guides';
import { replayGuide, useGuideHostTips } from './TipsProvider';
import { TIP_CHROME_TEXT } from './textScale';
import { tipsForcedOff, useTipsStore } from './tipsStore';

/**
 * "REPLAY TIPS" (owner 2026-11-29, twin of mobile/src/tips/TipsReplayButton.tsx): an outlined pill button on each page that
 * has a guide (Today, Care, the add / edit forms) while the 14-day period runs (`tips_row_until` is its end).
 * Tapping it starts THIS page's guide from tip 1 now, whatever was seen. Local only: no server write. The Tips on/off
 * switch lives only in Settings.
 *
 * Shown only when tips are supported and ON (mode `on`: a person in `ask` gets the question instead, `off` said no), tips are not forced off in this browser, and this page offers a guide with at least one tip for this
 * viewer's role (so it can actually start).
 */
export function useReplayVisible(guide: GuideId): boolean {
  const supported = useTipsStore((s) => s.supported);
  const enabled = useTipsStore((s) => s.enabled);
  const mode = useTipsStore((s) => s.mode);
  const tips = useGuideHostTips(guide);
  // While a guide runs there is nothing to replay: the button is gone, so it cannot double start.
  const busy = useTipsStore((s) => s.active !== null);
  if (busy) return false;
  if (!supported || !enabled || mode !== 'on' || tipsForcedOff()) return false;
  return tips > 0;
}

export function TipsReplayButton({
  surface,
  guide,
  className = '',
}: {
  surface: 'today' | 'care' | 'form';
  guide: GuideId;
  className?: string;
}): ReactElement | null {
  const { t } = useTranslation('common');
  const visible = useReplayVisible(guide);
  if (!visible) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-testid={`tips-replay-${surface}`}
      data-replay-guide={guide}
      // An outlined pill (owner 2026-11-30: as plain text it was "kinda lost on the page"); twin of mobile.
      className={`min-h-[44px] rounded-full bg-cream font-semibold ${TIP_CHROME_TEXT} ${className}`}
      onClick={() => {
        // Counted only when a replay really starts (a blocked tap measures nothing).
        void replayGuide(guide).then((started) => {
          if (started) Analytics.tipsReplayTapped({ surface, guide });
        });
      }}
    >
      {t('tips.replay')}
    </Button>
  );
}
