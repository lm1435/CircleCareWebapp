import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type TransitionEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/ui';
import { OPEN_CARD_PANEL, OPEN_CARD_ROW, fieldShell } from '@/components/ui/inputStyles';
import { SETTLE_FALLBACK_SLACK_MS, longestTransitionMs } from '@/components/ui/Accordion';

// A collapsed row that expands in place ("More details", "Doctor  Add", ...).
// The panel stays MOUNTED while collapsed, so field state, ids and error focus keep working; the
// parent opens it when a hidden field errors. It opens with the Accordion's grid-rows transition
// (design pass 1.4.4): `inert` keeps the closed panel out of the tab order and the a11y tree,
// `motion-reduce:transition-none` snaps for reduced motion. Unlike Accordion there is NO print-open: this row
// only lives in the Add-event and shift forms (modals, never printed), and before this work a closed
// panel was `hidden`, so it stayed closed in print; that is kept.

export interface DisclosureRowProps {
  id: string;
  title: string;
  /** Right-hand text while collapsed: "Add", a short value, or a hint line. */
  summary?: string;
  /** Test id on the collapsed summary text (the shift form's reminder / repeat-end line). */
  summaryTestId?: string;
  /** Let a long summary wrap onto more lines instead of truncating (large text must never be cut). */
  wrapSummary?: boolean;
  /**
   * The CARD form (owner 2026-12-09): the row is one of the form's bordered cards (Reminders / When? / What time?):
   * icon, title over an always-visible hint line, a down chevron that turns over when open. Only
   * `MoreDetailsCard` sets it; the panel keeps all the behaviour above.
   */
  card?: boolean;
  open: boolean;
  onToggle: (next: boolean) => void;
  children: ReactNode;
}

export function DisclosureRow({
  id,
  title,
  summary,
  summaryTestId,
  wrapSummary = false,
  card = false,
  open,
  onToggle,
  children,
}: DisclosureRowProps): ReactElement {
  const { t } = useTranslation('calendar');
  const panelId = `${id}-panel`;
  const titleId = useId();
  // Clip only while closed or moving (as Accordion does): an open panel must not cut off a popover.
  const [settled, setSettled] = useState(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!open) {
      setSettled(false);
      return;
    }
    if (!opening) return;
    const panel = panelRef.current;
    const ms = panel ? longestTransitionMs(window.getComputedStyle(panel)) : 0;
    if (ms <= 0) {
      setSettled(true);
      return;
    }
    const timer = window.setTimeout(() => setSettled(true), ms + SETTLE_FALLBACK_SLACK_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  const onPanelTransitionDone = (event: TransitionEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (event.propertyName !== 'grid-template-rows') return;
    if (open) setSettled(true);
  };
  const clip = !(open && settled);
  const panel = (
      <div
        ref={panelRef}
        id={panelId}
        role="group"
        aria-labelledby={titleId}
        // `inert` is the empty string, not `true` (React 18 would write inert="false").
        {...(open ? {} : ({ inert: '' } as Record<string, string>))}
        onTransitionEnd={onPanelTransitionDone}
        className={`grid transition-[grid-template-rows] duration-normal ease-spring motion-reduce:transition-none ${
          open ? '[grid-template-rows:1fr]' : '[grid-template-rows:0fr]'
        }`}
      >
        <div className={clip ? 'min-h-0 overflow-hidden' : 'min-h-0'}>
          <div className={card ? `flex flex-col gap-4 ${open ? OPEN_CARD_PANEL : ''}`.trim() : 'flex flex-col gap-4 pb-4'}>{children}</div>
        </div>
      </div>
  );
  if (card) {
    return (
      <div className="flex flex-col" data-testid="more-details-card" data-open={open ? 'true' : 'false'}>
        <button
          id={id}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => onToggle(!open)}
          data-testid="more-details-toggle"
          className={fieldShell({ extra: `w-full cursor-pointer py-2 text-left outline-none${open ? ` ${OPEN_CARD_ROW}` : ''}` })}
        >
          <span className="shrink-0 text-ink-2" aria-hidden="true">
            <Icon name="ellipsis-horizontal" size="inline" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span id={titleId} className="text-sm font-medium text-ink">
              {title}
            </span>
            {summary ? (
              <span data-testid={summaryTestId ?? 'more-details-hint'} className="text-sm [overflow-wrap:anywhere] text-ink-2">
                {summary}
              </span>
            ) : null}
          </span>
          {open ? (
            <span data-testid="more-details-collapse" className="flex shrink-0 text-moss" aria-hidden="true">
              <Icon name="chevron-down" size="inline" className="rotate-180" />
            </span>
          ) : (
            <span
              data-testid="more-details-change"
              className="flex shrink-0 items-center gap-1 text-sm font-semibold text-moss-deep"
              aria-hidden="true"
            >
              {t('addEvent.reminders.summary.change')}
              <Icon name="chevron-forward" size="inline" />
            </span>
          )}
        </button>
        {panel}
      </div>
    );
  }
  return (
    <div className="border-b border-line-2 last:border-b-0">
      <button
        id={id}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onToggle(!open)}
        className="flex min-h-[54px] w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-0 py-2 text-left text-base text-ink"
      >
        <span id={titleId} className="font-medium">
          {title}
        </span>
        <span className="flex min-w-0 items-center gap-1 text-sm font-semibold text-moss-deep">
          {!open && summary ? (
            <span data-testid={summaryTestId} className={wrapSummary ? 'text-right' : 'truncate'}>
              {summary}
            </span>
          ) : null}
          <Icon
            name="chevron-forward"
            size="inline"
            className={`transition-transform duration-normal ease-spring motion-reduce:transition-none print:hidden ${
              open ? 'rotate-90' : ''
            }`.trim()}
          />
        </span>
      </button>
      {panel}
    </div>
  );
}
