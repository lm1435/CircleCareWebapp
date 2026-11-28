import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type TransitionEvent,
} from 'react';
import { Icon } from '@/components/ui';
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
  open,
  onToggle,
  children,
}: DisclosureRowProps): ReactElement {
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
          <div className="flex flex-col gap-4 pb-4">{children}</div>
        </div>
      </div>
    </div>
  );
}
