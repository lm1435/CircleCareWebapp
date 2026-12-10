import {
  forwardRef,
  type ComponentPropsWithRef,
  type ComponentPropsWithoutRef,
  type ElementType,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Spinner } from './Spinner';
import { useIsOffline } from '@/hooks/useIsOffline';
import { explainOfflineWrite, type OfflineWriteKind } from '@/lib/offlineWrite';

/** Canonical variants (spec §4.5 — mobile parity). */
export type ButtonVariant = 'primary' | 'outline' | 'outlineNeutral' | 'dangerOutline' | 'secondary' | 'ghost' | 'danger' | 'dangerFilled' | 'dangerGhost';

export type ButtonSize = 'sm' | 'md' | 'lg';

const BASE =
  'inline-flex items-center justify-center gap-2 font-semibold ' +
  'transition-[transform,background-color,box-shadow] duration-fast ease-spring ' +
  'active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none ' +
  'whitespace-nowrap select-none';

const VARIANT = {
  // One accent (owner 2026-11-07): moss in BOTH themes, and the ONLY moss fill on a screen. Every
  // state steps along the moss ramp (globals.css `--color-primary-fill-*`); the focus ring is moss
  // too (>= 3:1 on page and card); disabled is BASE's opacity over the same fill.
  primary:
    'bg-primary-fill text-on-primary shadow-md hover:bg-primary-fill-hover active:bg-primary-fill-active focus-visible:outline-primary-fill',
  // The SECOND-tier primary: a later row's Taken / Done (NextUp). Moss border + moss label on no
  // fill, so only the first row's action reads as filled. Text >= 4.5:1 in both themes.
  outline:
    'bg-transparent text-primary-outline border-[1.5px] border-primary-outline hover:bg-moss-soft focus-visible:outline-primary-fill',
  // Detail-screen manage row (Edit / Assign / Discontinue): the outline geometry with a NEUTRAL edge
  // (`line-strong`, the 3:1 control edge) and the body ink. Mobile `outlineNeutral`.
  outlineNeutral:
    'bg-transparent text-ink border-[1.5px] border-line-strong hover:bg-bg-2 focus-visible:outline-primary-fill',
  // Detail-screen Delete: no fill, edge + label in terracotta-deep, the accessible danger TEXT token
  // (never base terracotta; see web ADA audit). Mobile `dangerOutline`.
  dangerOutline:
    'bg-transparent text-terracotta-deep border-[1.5px] border-terracotta-deep hover:bg-terracotta-soft',
  // `secondary` and `danger` are aliases of the outline looks (owner 1.4.3: every tinted button is outline).
  ghost: 'bg-transparent text-moss hover:bg-moss-soft',
  // `tone="neutral"` ghost: a quiet "Done" / "Cancel" text button under a filled primary (one-accent rule).
  ghostNeutral: 'bg-transparent text-ink-2 hover:bg-bg-2',
  // Quiet destructive text button, far left of the detail actions row (detail Delete): no fill, no
  // edge, terracotta-deep label. Mobile `dangerGhost`.
  dangerGhost: 'bg-transparent text-terracotta-deep hover:bg-terracotta-soft',
  // Destructive CONFIRM inside a dialog: the old tinted fill, kept so the final step stands out.
  dangerFilled:
    'bg-terracotta-soft text-terracotta-deep hover:bg-[color-mix(in_oklab,var(--color-terracotta-soft),black_6%)]',
} as const;

const SIZE = {
  // sm r16, not r12 (owner TestFlight 1.4.1 (5)): at 44px tall r12 read square next to the r20 lg and cards.
  sm: 'min-h-[44px] px-4 py-2 rounded-lg text-sm',
  md: 'min-h-[48px] px-6 py-3 rounded-lg text-md',
  lg: 'min-h-[56px] px-8 py-4 rounded-xl text-md',
} as const;

/** Every accepted variant name → its class set. */
const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: VARIANT.primary,
  outline: VARIANT.outline,
  secondary: VARIANT.outlineNeutral,
  ghost: VARIANT.ghost,
  danger: VARIANT.dangerOutline,
  dangerFilled: VARIANT.dangerFilled,
  dangerGhost: VARIANT.dangerGhost,
  outlineNeutral: VARIANT.outlineNeutral,
  dangerOutline: VARIANT.dangerOutline,
};

type ButtonOwnProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Swaps the label for a Spinner, sets `aria-busy`, and disables the control. */
  loading?: boolean;
  /**
   * An action is in flight: presses are ignored but the button STAYS
   * focusable (`aria-disabled`, no native `disabled`). A native `disabled` on
   * the focused button drops keyboard focus to <body> (WCAG 2.4.3). With
   * `loading` it keeps the spinner and `aria-busy` but not the native disable.
   * Use `disabled` only when the action is unavailable.
   */
  busy?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  fullWidth?: boolean;
  /**
   * Owned rather than forwarded: on a non-`button` element it becomes
   * `aria-disabled` + `tabIndex={-1}`, since anchors reject `disabled`.
   */
  disabled?: boolean;
  /**
   * This button WRITES. While the browser is offline it renders
   * `aria-disabled` (dimmed, still focusable) and a press explains once
   * ("You're offline. Connect to save this.") instead of running `onClick` or
   * submitting its form — the form's input stays as typed. See
   * lib/offlineWrite.ts. Online it is an ordinary button.
   */
  offlineKind?: OfflineWriteKind;
  /**
   * `neutral`: a `ghost` button's label in the body ink instead of moss (mobile `tone`). Other variants ignore it.
   */
  tone?: 'accent' | 'neutral';
};

/**
 * Props for `Button`. Generic over the rendered element so `as={Link}` accepts
 * `Link`'s props (`to`) while a plain `<Button>` accepts `<button>`'s. Bare
 * `ButtonProps` still means the `<button>` case, so existing imports of the
 * type are unaffected.
 */
export type ButtonProps<E extends ElementType = 'button'> = ButtonOwnProps & {
  as?: E;
} & Omit<ComponentPropsWithoutRef<E>, keyof ButtonOwnProps | 'as'>;

/**
 * Inner shape — the exported generic signature below is the one callers are
 * checked against. No index signature here: `forwardRef`'s `PropsWithoutRef`
 * collapses any props type that has one down to the index signature alone,
 * which erases every declared prop.
 */
type InnerProps = ButtonOwnProps & {
  as?: ElementType;
  className?: string;
  children?: ReactNode;
  type?: 'button' | 'submit' | 'reset';
  'aria-busy'?: boolean | 'true' | 'false';
};

const SPINNER_PX: Record<ButtonSize, number> = { sm: 16, md: 18, lg: 20 };

/**
 * The one button primitive (spec §4.5). Mobile-parity shapes (r16/16/20), a
 * minimum heights 44 (sm) / 48 (md) / 56 (lg) so zoomed text grows the button, and `type="button"` by default so
 * a button inside a form never submits by accident.
 *
 * Icon-only usage MUST pass an `aria-label`.
 */
const ButtonInner = forwardRef<HTMLButtonElement, InnerProps>(function Button(props, ref) {
  const {
    variant = 'primary',
    size = 'md',
    loading = false,
    busy = false,
    leftIcon,
    rightIcon,
    fullWidth = false,
    as,
    className,
    children,
    disabled,
    type,
    'aria-busy': ariaBusy,
    onClick,
    offlineKind,
    tone = 'accent',
    // Everything the caller passed for the underlying element (onClick, href,
    // `to`, aria-*, form, …). The cast only widens the rest bucket — the
    // declared props above keep their real types.
    ...rest
  } = props as InnerProps & Record<string, unknown>;

  const Component = (as ?? 'button') as ElementType;
  const isNativeButton = Component === 'button';
  // `busy` swaps the native disable for aria-disabled so focus survives.
  const isDisabled = Boolean(disabled) || (loading && !busy);
  const isBusy = busy && !disabled;
  const offline = useIsOffline();
  // Offline-refused: same treatment as busy (aria-disabled, focus kept), but
  // the press explains. A native `disabled` would swallow the press silently.
  const isOfflineBlocked = offlineKind != null && offline && !isDisabled;

  const classes = [
    BASE,
    variant === 'ghost' && tone === 'neutral'
      ? VARIANT.ghostNeutral
      : (VARIANT_CLASSES[variant] ?? VARIANT_CLASSES.primary),
    SIZE[size],
    fullWidth ? 'w-full' : null,
    // Positioning context for the loading overlay. Kept out of BASE because
    // BASE is the spec's literal, unconditional class list.
    loading ? 'relative' : null,
    // `:disabled` never matches an <a>, so a disabled link needs the dim and
    // the pointer-event kill applied unconditionally instead.
    !isNativeButton && isDisabled ? 'opacity-50 pointer-events-none' : null,
    // A busy button without its spinner dims like a disabled one (it is one,
    // to assistive tech) but keeps pointer events so focus is not stolen.
    (isBusy || isOfflineBlocked) && !loading ? 'opacity-50 cursor-not-allowed' : null,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  // Anchors reject `type` and `disabled`; they get the ARIA equivalents.
  const elementProps = isNativeButton
    ? { type: type ?? 'button', disabled: isDisabled }
    : isDisabled
      ? { 'aria-disabled': true as const, tabIndex: -1 }
      : {};

  const handleClick = isOfflineBlocked
    ? (event: { preventDefault: () => void }) => {
        // preventDefault stops a submit button (and Enter's implicit
        // submission, which clicks it) from submitting its form.
        event.preventDefault();
        explainOfflineWrite(offlineKind);
      }
    : isBusy
      ? (event: { preventDefault: () => void }) => {
          // Ignored while busy; preventDefault also stops a submit button
          // from submitting its form.
          event.preventDefault();
        }
      : (onClick as ((...args: unknown[]) => unknown) | undefined);

  return (
    <Component
      ref={ref}
      className={classes}
      aria-busy={loading ? true : ariaBusy}
      {...elementProps}
      {...(isBusy ? { 'aria-disabled': true as const } : {})}
      {...rest}
      // After `rest`: a caller's own `aria-disabled={false}` must not undo it.
      {...(isOfflineBlocked ? { 'aria-disabled': true as const, 'data-offline-disabled': true } : {})}
      onClick={handleClick}
    >
      {loading ? (
        <>
          {/* The label (and icons) stay IN FLOW so the button keeps its exact
              resting width while busy — `sr-only` would collapse the box and
              make the button snap to spinner-plus-padding mid-action.
              `visibility: hidden` also drops the node from the accessibility
              tree, hence the sr-only copy below. */}
          <span aria-hidden="true" className="invisible inline-flex items-center gap-2">
            {leftIcon}
            {children}
            {rightIcon}
          </span>
          <span className="sr-only">{children}</span>
          {/* Centred over the hidden label rather than replacing it. */}
          <span className="absolute inset-0 grid place-items-center">
            {/* `decorative`: the button already announces `aria-busy`, and a
                role="status" here would splice "Loading…" into the accessible
                name and fire a live region on every press. */}
            <Spinner decorative size={SPINNER_PX[size]} />
          </span>
        </>
      ) : (
        <>
          {leftIcon}
          {children}
          {rightIcon}
        </>
      )}
    </Component>
  );
});

export const Button = ButtonInner as unknown as <E extends ElementType = 'button'>(
  props: ButtonProps<E> & { ref?: ComponentPropsWithRef<E>['ref'] }
) => ReactElement | null;
