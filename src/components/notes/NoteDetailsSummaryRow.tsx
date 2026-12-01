import { useId, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/ui';
import { fieldShell } from '@/components/ui/inputStyles';

/**
 * The "What kind of day?" row of the note form: ONE summary of the date, mood and categories that
 * expands inline into the controls under it, exactly like the medication form's Reminders summary
 * row (RemindersSummaryRow). Mobile parity: mobile NoteDetailsSummaryRow.
 *
 *   title  the note's date ("Today", "Yesterday" or the formatted date)
 *   value  "Good day · Meal", or "Add a mood or categories" when nothing is chosen
 *   "Change >" while folded, a chevron-up while open (the one moss accent).
 *
 * The whole row is one button named "What kind of day? Today, Good day · Meal", an accordion trigger
 * (aria-expanded, aria-controls). The panel stays MOUNTED while folded (`hidden`) so aria-controls
 * always points at a real element and the controls keep their state.
 */
export function NoteDetailsSummaryRow({
  title,
  value,
  expanded,
  panelId,
  onPress,
  children,
}: {
  title: string;
  /** '' when no mood or category is chosen. */
  value: string;
  expanded: boolean;
  panelId: string;
  onPress: () => void;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation(['notes', 'calendar']);
  const hintId = useId();
  const valueText = value || t('notes:detailsEmpty');
  return (
    <div className="flex flex-col gap-3" data-testid="note-details">
      <button
        type="button"
        id={`${panelId}-trigger`}
        data-testid="note-details-row"
        aria-label={`${t('notes:detailsLabel')} ${title}, ${valueText}`}
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-describedby={hintId}
        onClick={onPress}
        className={fieldShell({ extra: 'w-full cursor-pointer py-2 text-left outline-none' })}
      >
        <span className="shrink-0 text-ink-2">
          <Icon name="calendar-outline" size="inline" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span data-testid="note-details-title" className="text-sm font-medium text-ink">
            {title}
          </span>
          <span data-testid="note-details-value" className="truncate text-sm text-ink-2">
            {valueText}
          </span>
        </span>
        <span id={hintId} hidden>
          {t('notes:detailsHint')}
        </span>
        {expanded ? (
          <span data-testid="note-details-collapse" className="flex shrink-0 text-moss-deep">
            <Icon name="chevron-down" size="inline" className="rotate-180" />
          </span>
        ) : (
          <span
            data-testid="note-details-change"
            className="flex shrink-0 items-center gap-1 text-sm font-semibold text-moss-deep"
          >
            {t('calendar:addEvent.reminders.summary.change')}
            <Icon name="chevron-forward" size="inline" />
          </span>
        )}
      </button>
      <div id={panelId} data-testid="note-details-panel" hidden={!expanded}>
        {children}
      </div>
    </div>
  );
}
