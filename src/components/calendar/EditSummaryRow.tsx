import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon, type IconName } from '@/components/ui';
import { OPEN_CARD_PANEL, OPEN_CARD_PANEL_CHANGED, OPEN_CARD_ROW, fieldShell } from '@/components/ui/inputStyles';
import type { TipTargetId } from '@/tips/guides';
import { tipTargetProps } from '@/tips/targets';

/**
 * EDIT MEDICATION, FOLDED SECTIONS (1.4.6, owner approval 12-05, docs/mocks-146/edit-times/12-*). "When?" and
 * "What time?" fold into a summary row like the Reminders row (`RemindersSummaryRow`): an icon, the question,
 * the value lines and a moss "Change >"; tapping it expands the section inline under it and folds it again.
 * Mobile twin: `EditSummaryRow`.
 *
 *   - Changed (an unsaved change, folded or not): a "Changed" label with a pencil, a heavier border, and the old
 *     value after "Was:". Readable without colour; the button's name says "Changed" too.
 *   - The value lines WRAP (the Reminders row truncates); a pending Discontinue or a new time is one of them, so
 *     it cannot be saved unseen.
 *   - The panel stays MOUNTED while folded (`hidden`), so `aria-controls` always points at a real element and the
 *     fields keep their ids (error focus, end-to-end specs).
 */
export interface EditSummaryRowProps {
  testId: string;
  icon: IconName;
  title: string;
  /** The summary, one line each ("Editing 8:00 AM", "Also 12:00 PM, 6:00 PM"). The first one is emphasised when `leadStrong`. */
  lines: string[];
  leadStrong?: boolean;
  changed: boolean;
  /** The old value, shown as "Was: …" while changed. */
  was?: string | null;
  expanded: boolean;
  panelId: string;
  onPress: () => void;
  children: ReactNode;
  /** The page tip that points at this row (the folded form has no chips for it to point at). */
  tipTarget?: TipTargetId;
}

export function EditSummaryRow({
  testId,
  icon,
  title,
  lines,
  leadStrong = false,
  changed,
  was,
  expanded,
  panelId,
  onPress,
  children,
  tipTarget,
}: EditSummaryRowProps): ReactElement {
  const { t } = useTranslation('calendar');
  const wasLine = changed && was ? t('editMedication.was', { value: was }) : null;
  const label = [title, changed ? t('editMedication.changed') : null, ...lines, wasLine].filter(Boolean).join('. ');
  return (
    <div className={`flex flex-col ${expanded ? 'gap-0' : 'gap-3'}`} data-testid={testId} data-open={expanded ? 'true' : 'false'}>
      <button
        type="button"
        {...(tipTarget ? tipTargetProps(tipTarget) : {})}
        data-testid={`${testId}-row`}
        data-changed={changed ? 'true' : 'false'}
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onPress}
        className={fieldShell({
          extra: `w-full cursor-pointer py-2 text-left outline-none${changed ? ' border-2 border-ink!' : ''}${expanded ? ` rounded-b-none${changed ? '' : ` ${OPEN_CARD_ROW}`}` : ''}`,
        })}
      >
        <span className="shrink-0 text-ink-2" aria-hidden="true">
          <Icon name={icon} size="inline" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col" aria-hidden="true">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-ink">{title}</span>
            {changed && (
              <span
                data-testid={`${testId}-changed`}
                className="inline-flex items-center gap-1 rounded-full bg-ink px-2 py-px text-xs font-semibold text-cream"
              >
                <Icon name="pencil-outline" size={12} />
                {t('editMedication.changed')}
              </span>
            )}
          </span>
          {lines.map((line, i) => (
            <span
              key={i}
              data-testid={`${testId}-line`}
              className={`text-sm [overflow-wrap:anywhere] ${leadStrong && i === 0 ? 'font-semibold text-ink' : 'text-ink-2'}`}
            >
              {line}
            </span>
          ))}
          {wasLine && (
            <span data-testid={`${testId}-was`} className="text-sm text-ink-3">
              {wasLine}
            </span>
          )}
        </span>
        {expanded ? (
          <span data-testid={`${testId}-collapse`} className="flex shrink-0 text-moss" aria-hidden="true">
            <Icon name="chevron-down" size="inline" className="rotate-180" />
          </span>
        ) : (
          <span className="flex shrink-0 items-center gap-1 text-sm font-semibold text-moss-deep" aria-hidden="true">
            {t('addEvent.reminders.summary.change')}
            <Icon name="chevron-forward" size="inline" />
          </span>
        )}
      </button>
      <div
        id={panelId}
        data-testid={`${testId}-panel`}
        hidden={!expanded}
        className={`flex flex-col gap-3 ${expanded ? (changed ? OPEN_CARD_PANEL_CHANGED : OPEN_CARD_PANEL) : ''}`.trim()}
      >
        {children}
      </div>
    </div>
  );
}
