import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { StartHere } from '@/components/ui';

export interface ShiftsEmptyStateProps {
  /** Present only for editors; read-only viewers see the copy without the button. */
  onAdd?: () => void;
}

/** Premium circle, no shifts yet: the shared Start here block with one example shift (1.4.6). */
export function ShiftsEmptyState({ onAdd }: ShiftsEmptyStateProps): ReactElement {
  const { t } = useTranslation(['shifts', 'common']);
  return (
    <div data-testid="shifts-empty-state">
      <StartHere
        testId="shifts-start-here"
        surface="shifts"
        helpSlug="care-shifts"
        title={t('shifts:empty.title')}
        body={t('shifts:empty.description')}
        viewOnlyBody={t('common:startHere.shifts.viewBody')}
        viewOnly={!onAdd}
        examples={[
          { title: t('common:startHere.shifts.exTitle'), meta: t('common:startHere.shifts.exMeta'), tone: 'moss' },
        ]}
        cta={onAdd ? { label: t('shifts:empty.cta'), testId: 'shifts-empty-add', onClick: onAdd } : undefined}
      />
    </div>
  );
}
