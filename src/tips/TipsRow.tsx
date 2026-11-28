import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, Toggle } from '@/components/ui';
import { setTipsEnabled, tipsForcedOff, useTipsStore } from './tipsStore';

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
  if (tipsForcedOff() || !tipsRowVisible({ supported, rowUntil, now })) return null;
  return (
    <Card variant="filled" padding="none" data-testid="tips-row" className="mx-5 mb-5 px-4 py-2">
      <Toggle
        id="today-tips-switch"
        checked={enabled}
        onChange={(next) => setTipsEnabled(next, 'today')}
        label={t('tips.switch.label')}
        hint={t('tips.switch.hint')}
      />
    </Card>
  );
}
