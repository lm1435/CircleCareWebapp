import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleButton } from '@/components/ui';
import { FlowProgress } from './FlowProgress';

/**
 * The 1.4.6 first-run page header (mocks 03 / 10-web): the round back arrow and the one thin progress bar, on the
 * pages before the account and the email pages. `onBack` omitted: a spacer (the own-name page has no back).
 */
export function FirstRunTopBar({
  onBack,
  step,
  total,
}: {
  onBack?: () => void;
  step?: number;
  /** Self-care skips the name page: 4 steps (mock 07). */
  total?: number;
}): ReactElement {
  const { t } = useTranslation('common');
  return (
    <div className="mb-7 flex items-center gap-6" data-testid="first-run-topbar">
      {onBack ? (
        <CircleButton name="arrow-back" label={t('nav.back')} shadow={false} onClick={onBack} />
      ) : (
        <div className="w-11" aria-hidden="true" />
      )}
      {step !== undefined ? (
        <div className="flex flex-1 justify-center">
          <FlowProgress current={step} total={total} />
        </div>
      ) : (
        <div className="flex-1" />
      )}
      <div className="w-11" aria-hidden="true" />
    </div>
  );
}
