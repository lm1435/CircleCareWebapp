import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * 1.4.6 onboarding progress (contract "Page order"): ONE thin bar that fills, no segments and no numbers, on the
 * pages before the account and the email pages (pages vary by path, so "step x of y" would lie). A screen reader
 * hears "Setup progress" and the percent (mobile parity). The fill animates its width (`cc-fr-segment` honours prefers-reduced-motion).
 *
 * Web steps: who 1, their name 2, time zone 3, birthday 4, need 5, first item 6, account 7. Self-care skips the name and the time zone (of 5).
 */
/** 1.4.6: who, name, time zone, birthday, need, item, account = 1/7 each; the account and email pages are full. */
export const WEB_FIRST_RUN_STEPS = 7;

export interface FlowProgressProps {
  /** 1-based step being shown. */
  current: number;
  total?: number;
}

export function FlowProgress({ current, total = WEB_FIRST_RUN_STEPS }: FlowProgressProps): ReactElement {
  const { t, i18n } = useTranslation('circles');
  const pct = Math.max(0, Math.min(100, Math.round((current / Math.max(1, total)) * 100)));
  let label = `${pct}%`;
  try {
    label = new Intl.NumberFormat(i18n.language || 'en', { style: 'percent' }).format(pct / 100);
  } catch {
    // Keep the plain form.
  }
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={label}
      aria-label={t('firstRun.v146.progressLabel')}
      className="h-1 w-full max-w-[150px] overflow-hidden rounded-full bg-line-2"
      data-testid="first-run-progress"
      data-percent={pct}
    >
      <span
        aria-hidden="true"
        className="cc-fr-segment block h-full origin-left rounded-full bg-moss"
        style={{ transform: `scaleX(${pct / 100})` }}
      />
    </div>
  );
}
