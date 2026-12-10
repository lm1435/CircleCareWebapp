import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DisclosureRow } from './DisclosureRow';

/**
 * THE "More details" card (1.4.6, owner 2026-12-09): one card, identical on every form that has the section
 * (medication add / edit, appointment, task, shift). The same bordered card the Reminders / When? / What time?
 * rows use (icon, title, the form's hint as the value line, a chevron that turns over when open), with the
 * `DisclosureRow` panel under it. Forms pass only their own hint, the open state and the body.
 * Mobile twin: `MoreDetailsCard`.
 */
export interface MoreDetailsCardProps {
  /** The form's own hint (or summary) line under the title. */
  hint: string;
  /** Test id on the hint line (the shift form's summary). */
  hintTestId?: string;
  open: boolean;
  onToggle: (next: boolean) => void;
  /** Element id of the toggle (its panel is `${id}-panel`). Defaults to `more-details`. */
  id?: string;
  children: ReactNode;
}

export function MoreDetailsCard({
  hint,
  hintTestId,
  open,
  onToggle,
  id = 'more-details',
  children,
}: MoreDetailsCardProps): ReactElement {
  const { t } = useTranslation('calendar');
  return (
    <DisclosureRow
      card
      id={id}
      title={t('addEvent.simple.moreDetails')}
      summary={hint}
      summaryTestId={hintTestId}
      open={open}
      onToggle={onToggle}
    >
      {children}
    </DisclosureRow>
  );
}
