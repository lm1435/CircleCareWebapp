import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, Toggle } from '@/components/ui';
import { readFirstRunRequired } from '@/lib/firstRunRequired';
import { setTipsEnabled, tipsForcedOff, useTipsStore } from './tipsStore';
import { TipsOffer } from './TipsOffer';

/** Is the Today "Tips" row still due? Pure, so the day-30 rule is testable with a fixed clock. */
export function tipsRowVisible(p: { supported: boolean; rowUntil: string | null; now: number }): boolean {
  if (!p.supported || !p.rowUntil) return false;
  const until = Date.parse(p.rowUntil);
  return Number.isFinite(until) && p.now < until;
}

/**
 * The compact "Tips" row with a switch under Today's title, for the account's first 30 days
 * (`tips_row_until` from the backend). After that the switch lives only in Settings. Hidden when the backend does
 * not support tips (the fields are absent).
 */
export function TipsRow({ now = Date.now() }: { now?: number }): ReactElement | null {
  const { t } = useTranslation('common');
  const supported = useTipsStore((s) => s.supported);
  const enabled = useTipsStore((s) => s.enabled);
  const rowUntil = useTipsStore((s) => s.rowUntil);
  const asking = useTipsStore((s) => s.mode === 'ask' && !s.answered);
  if (tipsForcedOff() || !tipsRowVisible({ supported, rowUntil, now })) return null;
  // `ask` mode, not answered yet: the question takes the switch's place (same row, same alignment).
  // While the REQUIRED first run is open, its item form owns the question (Today is only behind it): never twice.
  if (asking && readFirstRunRequired() !== null) return null;
  if (asking) return <TipsOffer surface="today" className="mx-5 mb-5" />;
  return (
    <Card variant="filled" padding="none" data-testid="tips-row" className="mx-5 mb-5 flex min-h-[64px] items-center px-4 py-1.5">
      <div className="w-full">
        <Toggle
          id="today-tips-switch"
          checked={enabled}
          onChange={(next) => setTipsEnabled(next, 'today')}
          label={t('tips.switch.label')}
          hint={t('tips.switch.hint')}
          compact
        />
      </div>
    </Card>
  );
}
