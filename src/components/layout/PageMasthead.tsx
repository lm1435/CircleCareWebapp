import type { ReactElement, ReactNode } from 'react';
import { tipTargetProps } from '@/tips/targets';
import type { TipTargetId } from '@/tips/guides';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, CircleButton, Eyebrow, Icon, Text, type IconName } from '@/components/ui';
import { useIsOffline } from '@/hooks/useIsOffline';
import {
  guardOfflineWrite,
  offlineDisabledProps,
  type OfflineWriteKind,
} from '@/lib/offlineWrite';

/**
 * The section colours a masthead eyebrow can take (spec §5.4). A subset of
 * `EyebrowColor` — `ink-2` is body chrome, never a section.
 */
export type MastheadTone = 'moss' | 'clay' | 'dusk' | 'terracotta' | 'coral' | 'ink-3';

export interface MastheadAction {
  name: IconName;
  /** The action's name. Labels the round control below xl and the button at xl. */
  label: string;
  onClick?: () => void;
  to?: string;
  /**
   * Disables both renderings of the action (e.g. a storage-full upload entry
   * point). `title`, when given, becomes a native tooltip explaining why —
   * pass the same storage-full copy shown elsewhere on the page.
   */
  disabled?: boolean;
  title?: string;
  /**
   * The action is in progress (an export being generated): the labelled
   * button shows its spinner (`loading`), the round control is `aria-busy`,
   * and both are disabled. Distinct from `disabled` so a screen reader hears
   * "busy" rather than an unexplained dead control.
   */
  busy?: boolean;
  /** The labelled desktop button's look. `outline` while a page's own Start here block carries the one filled button. */
  variant?: 'primary' | 'outline';
  /**
   * The action WRITES or opens a create/edit flow (Add, Edit, Upload, Invite):
   * while offline both renderings are `aria-disabled` and a press explains with
   * this sentence instead of running `onClick` (lib/offlineWrite.ts). Only for
   * `onClick` actions — a `to` link just navigates.
   */
  offlineKind?: OfflineWriteKind;
  /** Tips: the guide control this action is (both renderings carry it; the laid-out one is found). */
  tipTarget?: TipTargetId;
  /** Tips: a state the tip's copy reads (`data-tip-state`), e.g. the Care Add control while the calendar is in Shifts mode. */
  tipState?: 'shifts';
}

/** `onClick` + offline props for one action (see `MastheadAction.offlineKind`). */
function useActionGuard(): (action: MastheadAction) => {
  onClick?: () => void;
  'aria-disabled'?: true;
  'data-offline-disabled'?: true;
} {
  const offline = useIsOffline();
  return (action) =>
    action.offlineKind && !action.to
      ? {
          onClick: guardOfflineWrite(action.onClick, action.offlineKind),
          ...offlineDisabledProps(offline),
        }
      : { onClick: action.onClick };
}

/** A round link control that exists only in the chrome strip below xl (no labelled xl twin). */
export interface MastheadChromeLink {
  name: IconName;
  /** The control's accessible name (the glyph is decorative). */
  label: string;
  to: string;
  onClick?: () => void;
  testId?: string;
}

export interface PageMastheadProps {
  /** Translated section name for the eyebrow (e.g. "Care", "Health"). Empty renders no eyebrow. */
  section: string;
  tone: MastheadTone;
  title: string;
  subtitle?: string;
  /** Renders the back control below xl (the sidebar is the way back at xl). */
  backTo?: string;
  rightAction?: MastheadAction;
  /**
   * A second, lesser action (e.g. Print beside Edit). Renders next to
   * `rightAction` at both widths: a second round control in the chrome strip
   * below xl, a `secondary` button before the primary at xl. Ignored without
   * a `rightAction` — a lone secondary action is just the right action.
   */
  secondaryAction?: MastheadAction;
  /**
   * Round link controls for the chrome strip BELOW xl only, left to right (Today: account Settings,
   * Care team). At xl the sidebar is the way to those pages, so nothing renders there. Combines
   * with `rightAction` (its slot widens to fit them all).
   */
  chromeLinks?: readonly MastheadChromeLink[];
  /** Calendar header density: reserves the subtitle's lines so swapping text never moves the controls. */
  tight?: boolean;
  /**
   * Rendered LEFT of the title, in the same row — the person's avatar on a
   * page that is about one person (Circle settings, Profile). The title wraps
   * beside it and is never truncated.
   */
  leading?: ReactNode;
  /** Rendered beneath the subtitle — the Care/Health `SegmentedControl`. */
  children?: ReactNode;
}

/**
 * A fixed 44×44 slot on each end of row 1. It stays even when its control is
 * hidden (`xl:hidden`) or absent, because the eyebrow is centred by having
 * equal weight on both sides — an empty end would slide it off centre.
 */
const SPACER = 'flex h-11 w-11 shrink-0 items-center justify-center';
/**
 * The end slots when the strip holds TWO round controls: both ends widen to
 * the same 44+8+44 so the eyebrow stays centred between equal weights.
 */
const SPACER_WIDE = 'flex h-11 w-[96px] shrink-0 items-center gap-2';

/** Three round controls: 3 x 44 + 2 x 8. */
const SPACER_WIDER = 'flex h-11 w-[148px] shrink-0 items-center gap-2';

/**
 * The page header every interior page wears (spec §5.4; mobile `Shell`'s top
 * bar plus its editorial header).
 *
 * Row 1 is the 44-tall chrome strip: back · section eyebrow · right action.
 * Row 2 is the editorial block: 32/600 `pageTitle`, then the 16/500 `pageSubtitle`.
 *
 * The right action renders TWICE by design. Below xl it is mobile's icon-only
 * `CircleButton` in the chrome strip; from xl up that same action reappears on
 * the title row as a labelled `primary` button, because a mouse user reading a
 * wide page needs the action named, not guessed from a glyph (spec §5.4). Only
 * one is ever visible.
 */
export function PageMasthead({
  section,
  tone,
  title,
  subtitle,
  backTo,
  rightAction,
  secondaryAction: secondaryActionProp,
  chromeLinks,
  tight = false,
  leading,
  children,
}: PageMastheadProps): ReactElement {
  const { t } = useTranslation('common');
  const secondaryAction = rightAction ? secondaryActionProp : undefined;
  const chromeCount = chromeLinks?.length ?? 0;
  const controlCount = chromeCount + (rightAction ? 1 : 0) + (secondaryAction ? 1 : 0);
  const endSlot =
    controlCount > 2 ? SPACER_WIDER : controlCount === 2 ? SPACER_WIDE : SPACER;
  const guard = useActionGuard();

  return (
    <header>
      {/* Mobile Shell.topBar: 12 above (past the status bar), 4 below. On web
          the 60px app header sits directly above this strip, so without the
          12 the eyebrow row hugged its rule while the title block below kept
          its full 28 — the row read as jammed against the header. */}
      <div className="flex min-h-[44px] items-center justify-between px-5 pb-1 pt-3">
        {backTo && (
          <span className={`${endSlot} mr-2 justify-start xl:hidden`}>
            <CircleButton
              name="arrow-back"
              label={t('nav.back')}
              to={backTo}
              className="xl:hidden"
            />
          </span>
        )}

        {/* One accent (owner 2026-11-07): the eyebrow is decoration, so it is muted ink in every
            section; `tone` no longer paints it (kept on the API so callers name their section).
            Left-aligned (flex-1) so it sits over the left-aligned title; no dot. */}
        {section ? (
          <Eyebrow as="p" data-tone={tone} className="min-w-0 flex-1 text-left">
            {section}
          </Eyebrow>
        ) : (
          <span className="flex-1" />
        )}

        {/* `data-print-hide`: actions are chrome, never part of a printed
            sheet (spec §6.6) — print.css hides the whole header anyway, the
            attribute makes the intent explicit and testable. */}
        <span
          className={`${endSlot} ${controlCount > 1 ? 'justify-end' : ''} ${
            // Only chrome links (all xl:hidden) and no right/secondary action: nothing shows at
            // xl, so drop the reserved slot instead of leaving an empty 44-148px gap.
            chromeCount > 0 && !rightAction && !secondaryAction ? 'xl:hidden' : ''
          }`}
          data-print-hide
        >
          {chromeLinks?.map((link) => (
            <CircleButton
              key={link.to + link.name}
              name={link.name}
              label={link.label}
              to={link.to}
              onClick={link.onClick}
              data-testid={link.testId}
              className="xl:hidden"
            />
          ))}
          {secondaryAction && (
            <CircleButton
              name={secondaryAction.name}
              label={secondaryAction.label}
              {...(secondaryAction.to
                ? { to: secondaryAction.to }
                : guard(secondaryAction))}
              disabled={secondaryAction.disabled || secondaryAction.busy}
              aria-busy={secondaryAction.busy || undefined}
              title={secondaryAction.title}
              className="xl:hidden"
            />
          )}
          {rightAction && (
            <CircleButton
              name={rightAction.name}
              label={rightAction.label}
              {...(rightAction.to ? { to: rightAction.to } : guard(rightAction))}
              disabled={rightAction.disabled || rightAction.busy}
              aria-busy={rightAction.busy || undefined}
              title={rightAction.title}
              {...(rightAction.tipTarget ? tipTargetProps(rightAction.tipTarget) : {})}
              {...(rightAction.tipState ? { 'data-tip-state': rightAction.tipState } : {})}
              className="xl:hidden"
            />
          )}
        </span>
      </div>

      {/* 16 above the title, not mobile's 28: the chrome strip above is a
          44px row with the eyebrow centred in it, so its own slack already
          separates the two — the full 28 read as a hole between them.
          px-5, the gutter every masthead page pads its content with: at px-7
          the title and the labelled action sat 8px inside the content edges. */}
      <div className="px-5 pt-2 pb-4">
        <div className="flex items-start justify-between gap-4">
          {leading ? (
            <div className="flex min-w-0 items-center gap-4">
              <span className="shrink-0">{leading}</span>
              <Text variant="pageTitle" className="min-w-0">
                {title}
              </Text>
            </div>
          ) : (
            <Text variant="pageTitle">{title}</Text>
          )}
          {/* Labelled desktop action. The `hidden` lives on a WRAPPER: on the Button
              itself it lost the cascade to Button's own `inline-flex` (Tailwind emits
              `.hidden` first), so both actions showed at phone width. */}
          {rightAction && (
            <span className="hidden gap-3 xl:inline-flex" data-print-hide>
            {secondaryAction &&
              (secondaryAction.to ? (
                <Button
                  as={Link}
                  to={secondaryAction.to}
                  variant="secondary"
                  size="sm"
                  leftIcon={<Icon name={secondaryAction.name} size="row" />}
                  disabled={secondaryAction.disabled}
                  title={secondaryAction.title}
                >
                  {secondaryAction.label}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  {...guard(secondaryAction)}
                  leftIcon={<Icon name={secondaryAction.name} size="row" />}
                  disabled={secondaryAction.disabled}
                  loading={secondaryAction.busy}
                  title={secondaryAction.title}
                >
                  {secondaryAction.label}
                </Button>
              ))}
            {rightAction.to ? (
              <Button
                as={Link}
                to={rightAction.to}
                variant="primary"
                size="sm"
                leftIcon={<Icon name={rightAction.name} size="row" />}
                disabled={rightAction.disabled}
                title={rightAction.title}
              >
                {rightAction.label}
              </Button>
            ) : (
              <Button
                variant={rightAction.variant ?? 'primary'}
                size="sm"
                {...guard(rightAction)}
                {...(rightAction.tipTarget ? tipTargetProps(rightAction.tipTarget) : {})}
              {...(rightAction.tipState ? { 'data-tip-state': rightAction.tipState } : {})}
                leftIcon={<Icon name={rightAction.name} size="row" />}
                disabled={rightAction.disabled}
                loading={rightAction.busy}
                title={rightAction.title}
              >
                {rightAction.label}
              </Button>
            )}
            </span>
          )}
        </div>
        {subtitle && (
          <Text
            variant="pageSubtitle"
            data-testid="page-subtitle"
            className={`mt-1 ${tight ? 'min-h-[44px] min-[560px]:min-h-[22px]' : ''}`}
          >
            {subtitle}
          </Text>
        )}
      </div>

      {children}
    </header>
  );
}
