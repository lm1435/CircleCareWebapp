import type { MouseEvent } from 'react';

/**
 * THE canonical field appearance (spec §4.5), ported from
 * `mobile/src/components/ui/inputStyles.ts` + `Field.tsx`.
 *
 * Mobile numbers, verbatim: white ground, 1px hair border (`line-2`), radius 12
 * (`rounded-md`), padding 14 horizontal / 12 vertical, min-height 44, gap 10
 * between the text and an icon slot. Value type is 18/500 (= CHOICE_TILE_LABEL, owner 2026-11-07). Focus animates the border to
 * `moss-light` over 200ms — on mobile that is an `Animated.Value`; here it is
 * `focus-within` + `transition-colors`, which is why the bordered box is a
 * `<div>` wrapping the native control rather than the control itself. The
 * global `*:focus-visible` ring is suppressed on `input/textarea/select`
 * (globals.css) precisely so this border IS the focus affordance.
 *
 * Error wins over focus (mobile: `error ? INPUT_ERROR_BORDER : interpolate(...)`),
 * which is why `INPUT_SHELL_ERROR` also pins `focus-within`.
 *
 * Anything that renders a text-entry control imports FROM HERE. If a field
 * needs to look different, change it here and let every form move together.
 */

/**
 * Everything the bordered box is except its border COLOR and its cross-axis
 * alignment — the two things a state or a variant swaps.
 *
 * Split out rather than layered because two utilities that set the same
 * property in one class string are resolved by the order Tailwind emits them,
 * not the order they are written: `border-terracotta` after `border-line-2`
 * wins today only because `--color-line-2` happens to be declared first in the
 * `@theme` block. `fieldShell` picks ONE, so re-ordering the palette can never
 * silently un-error a field.
 */
const SHELL_BOX =
  'gap-2.5 bg-cream border rounded-md px-3.5 min-h-[44px] transition-colors duration-fast';

/**
 * The resting/focus border pair — mobile's `INPUT_RESTING_BORDER` → `INPUT_FOCUSED_BORDER`.
 *
 * WCAG (a11y audit 2026-09-29): the white field sits on a near-white page, so
 * its border is the ONLY thing that shows where the field is, and 1.4.11 wants
 * that boundary at 3:1 — `line-2` was 1.17:1. `line-strong` is 3.58:1. With a
 * darker resting edge, a 1px moss-light focus border (3.47:1, the same weight
 * and nearly the same lightness) would no longer read as a change, so focus is
 * now a 2px moss edge (1px border + 1px inset-free shadow, no layout shift).
 */
export const FOCUS_EDGE = 'focus-within:border-moss focus-within:shadow-[0_0_0_1px_var(--color-moss)]';
const SHELL_RESTING = `border-line-strong ${FOCUS_EDGE}`;

/** The bordered box. Wraps the native control; never applied TO it. */
export const INPUT_SHELL = `flex items-center ${SHELL_BOX} ${SHELL_RESTING}`;

/** Multiline variant (mobile `containerMultiline`): text starts at the top. */
export const INPUT_SHELL_MULTILINE = `flex items-start ${SHELL_BOX} ${SHELL_RESTING}`;

/**
 * The error border. REPLACES the resting pair (see `fieldShell`) — on mobile
 * the error color short-circuits the focus interpolation entirely, so focusing
 * an invalid field must not turn it moss.
 */
export const INPUT_SHELL_ERROR =
  // The 1px terracotta shadow is the errored field's focus cue: the border
  // colour cannot change on focus (error wins), and without it focusing an
  // invalid field showed no change at all (WCAG 2.4.7).
  'border-terracotta focus-within:border-terracotta focus-within:shadow-[0_0_0_1px_var(--color-terracotta)]';

/** Spec §4.5: disabled is 50% opacity everywhere. */
export const INPUT_SHELL_DISABLED = 'opacity-50';

/**
 * A field box that cannot be used yet (the Reminders summary before a time is picked): the
 * same geometry as the field, the softer `line` edge on the page tone, no focus edge.
 */
export const FIELD_BOX_OFF =
  'flex items-center gap-2.5 rounded-md border border-line bg-bg px-3.5 min-h-[44px] py-2';

export interface FieldShellOptions {
  error?: boolean;
  disabled?: boolean;
  /** Top-aligns the content for a textarea. */
  multiline?: boolean;
  /** Extra classes for the box (e.g. `relative` for the date/time overlay). */
  extra?: string;
}

/**
 * `onMouseDown` for a field shell: a press on the shell's own padding (the
 * 14px side insets, the gap beside a trailing icon) focuses the control inside
 * instead of landing on dead space — the same fix mobile got for "tapping the
 * box's padding doesn't focus the input" (a11y audit 2026-09-29). Presses on
 * the control itself, or on a trailing button, are left alone.
 */
export function focusControlOnShellPress(event: MouseEvent<HTMLElement>): void {
  if (event.target !== event.currentTarget) return;
  const control = event.currentTarget.querySelector<HTMLElement>('input, textarea, select');
  if (!control || (control as HTMLInputElement).disabled) return;
  event.preventDefault();
  control.focus();
}

/** The shell for one field, in one state. Every §4.5 control builds its box here. */
export function fieldShell({ error, disabled, multiline, extra }: FieldShellOptions = {}): string {
  return [
    multiline ? 'flex items-start' : 'flex items-center',
    SHELL_BOX,
    error ? INPUT_SHELL_ERROR : SHELL_RESTING,
    disabled ? INPUT_SHELL_DISABLED : null,
    extra ?? null,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The native control inside the shell. `border-0 m-0` + `outline-none` because
 * the box around it owns the border/background/focus animation; `min-w-0` so
 * a long value shrinks instead of pushing the trailing icon out of the box.
 *
 * `self-stretch py-3` (not the shell's `py-3`, see `SHELL_BOX`) is why a click
 * anywhere in the shell now lands ON this element: the shell contributes NO
 * vertical padding of its own, so its content-box height IS this control's
 * box (self-stretch matches whatever the row's tallest sibling — e.g. a
 * trailing icon button — needs), and there is no dead space between the
 * shell's border and the control for a click to get lost in. `px-0` keeps the
 * shell's own `px-3.5` as the only horizontal inset.
 */
export const INPUT_TEXT =
  'flex-1 min-w-0 self-stretch bg-transparent border-0 px-0 py-3 m-0 text-base font-medium leading-6 text-ink placeholder:text-placeholder placeholder:font-medium outline-none';

/**
 * Chat-style free-text surfaces (AI chat, notes composer) keep the compact 16/400 reading size (owner 2026-11-07:
 * only FORM VALUES share the tile's 18/500). `!` so they beat INPUT_TEXT regardless of emit order.
 */
export const INPUT_TEXT_CHAT = 'text-md! font-normal! placeholder:font-normal!';

/**
 * The trailing 44×44 slot (mobile `INPUT_TRAILING_SLOT`). Only the horizontal
 * margin cancels the shell's own `px-3.5` so the touch target reaches the
 * box's right edge — there is no vertical padding left on the shell to cancel
 * (see `INPUT_TEXT`), so no `-my-*` here; `items-center` on the shell centers
 * this slot against whatever height the control establishes.
 */
export const INPUT_TRAILING =
  'min-w-[44px] min-h-[44px] -mr-3.5 inline-flex items-center justify-center text-ink-2';

/**
 * For `<input type="date">` / `type="time"`: keep the browser's own picker
 * button, but make it invisible and stretch it over the trailing icon slot, so
 * the app's `calendar-outline`/`time-outline` glyph is what you SEE while the
 * native control is what you CLICK. Hiding the indicator outright would make
 * the picker unreachable with a mouse (typing still works, and so does
 * Alt+Down), and leaving it visible would draw two glyphs side by side.
 *
 * The pseudo-element is positioned against the shell (the input itself is a
 * static flex child), which is why both date fields add `relative` to it.
 * WebKit/Blink only; Firefox draws no indicator of its own.
 *
 * UNUSED AGAIN, AND KEPT AGAIN — THE SECOND TIME ROUND, SO READ THIS BEFORE
 * DELETING IT.
 *
 * It went unused once when `TimeField` and then `DateField` grew their own
 * popovers and moved to {@link PICKER_INDICATOR_HIDDEN}, and was kept for the
 * next native-dropdown input that arrives without a replacement popover behind
 * it (`type="month"`, `type="week"`, `type="datetime-local"`). It then came
 * back into service as the touch half of the coarse-pointer gate — the fields
 * rendered no popover on a phone and needed the native picker to stay
 * clickable. That gate is gone (the popover is now the picker on every device;
 * see `pickerPopover.tsx` for the three defects that had to be solved first),
 * so the constant is unused a second time and the ORIGINAL reason to keep it is
 * the reason again. Twice now this exact code has been wanted back within a
 * release of being written off; re-deriving the `w-11` overlay geometry from
 * scratch is the cost of being wrong a third time.
 */
export const PICKER_INDICATOR_OVERLAY =
  '[&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:right-0 [&::-webkit-calendar-picker-indicator]:top-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-11 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0';

/**
 * The OPPOSITE bargain, for `<input type="time">` AND `type="date"`: take the
 * browser's picker button OUT of the tree entirely.
 *
 * `PICKER_INDICATOR_OVERLAY` above keeps the indicator alive so the native
 * dropdown stays mouse-reachable, which is the right trade only while there is
 * nothing to reach instead. Chrome's time wheel is a system-blue selection bar
 * over a 60-row minute column; its calendar is a system-blue selected day under
 * system-blue "Clear"/"Today" links. Both are drawn by the browser chrome,
 * unstyleable by any selector, and visibly from a different app than everything
 * around them. `TimeField` ships `TimePickerPanel` and `DateField` ships
 * `DatePickerPanel`, so neither native dropdown is a fallback any more — each
 * is a second, conflicting picker on the same field, one click away.
 *
 * `hidden` (`display: none`), not `opacity-0`: a transparent indicator is
 * still a hit target, which is exactly how the wheel would keep appearing from
 * under our own trigger button. Removing it also removes the click path that
 * opens the dropdown at all — Chrome only opens it from the indicator, and from
 * Alt+ArrowDown/F4, which both fields intercept and route to their popover
 * (`opensNativePicker`, in `pickerField.ts`).
 *
 * `::-webkit-inner-spin-button` goes with it: WebKit draws spinners on some
 * `type="time"` builds, and they would sit beside our trigger glyph.
 *
 * Firefox draws no picker button for `type="time"` at all (it has no dropdown
 * to suppress), and exposes no `-moz-` pseudo-element for one — so there is
 * deliberately no Firefox rule here. If a future Firefox grows one, add it
 * here rather than at the call site.
 *
 * CHROMIUM ONLY, MEASURED — AND THAT IS WHY IT IS NOT THE WHOLE ANSWER. The
 * paragraph above ("removing it also removes the click path") is true of Blink
 * and FALSE of WebKit: applying this class moves an input's intrinsic width
 * 148px -> 128px in Chromium and 97px -> 97px in WebKit, i.e. WebKit never laid
 * out an indicator to remove — and it opens its date/time UI from the FOCUSED
 * INPUT, not from a button, so there is no click path here to close. On iOS
 * this class therefore suppresses nothing on its own.
 *
 * APPLIED ON EVERY POINTER CLASS ALL THE SAME, and paired with `readOnly` on
 * the input where the pointer is coarse. The two close one route each and
 * neither closes both: this class takes away Chromium's indicator, `readOnly`
 * takes away WebKit's focus route (iOS does not summon a picker for an input it
 * cannot edit). The fields used to hand touch back to
 * {@link PICKER_INDICATOR_OVERLAY} instead, which was the honest answer while
 * there was no popover on touch to conflict with; there is one now. The width
 * measurement above is pinned per engine in `e2e/coarse-pointer.spec.ts` and
 * matters MORE than it did — it is the evidence that `readOnly` is not
 * optional.
 */
export const PICKER_INDICATOR_HIDDEN =
  '[&::-webkit-calendar-picker-indicator]:hidden [&::-webkit-inner-spin-button]:hidden [&::-webkit-inner-spin-button]:appearance-none';

/** Wraps `<Text variant="label">`: 8px below the label (spec §4.5). */
export const INPUT_LABEL = 'block mb-2 ml-1';

/** Wraps `<Text variant="caption">`: 4px above, 4px left inset (spec §4.5). */
export const INPUT_HINT = 'mt-1 ml-1';

/** The error line: same 4px offsets, plus the `alert-circle-outline` glyph. */
export const INPUT_ERROR =
  'mt-1 ml-1 flex items-center gap-1 text-sm text-terracotta';

/**
 * Chips (ChipSelect, TagInput suggestions/pills) minus their border color —
 * same reason `SHELL_BOX` omits it: `border-ink` and `border-line` in one class
 * string are resolved by Tailwind's emit order, and `--color-line` is declared
 * AFTER `--color-ink`, so the selected chip would have quietly kept the
 * hairline border. Pill radius, 44 tall, and the press-scale mobile gets from
 * `Pressable`.
 */
const CHIP_BOX =
  'min-h-[44px] px-4 rounded-full border text-sm font-medium inline-flex items-center gap-1.5 transition-[transform,background-color] duration-fast ease-spring active:scale-[0.97]';

/** The unselected chip's full class string. */
export const CHIP_BASE = `${CHIP_BOX} border-line-strong`;

/** Selected chip — ink is the interactive language (decision 2026-09-04). */
export const CHIP_SELECTED = 'bg-ink text-cream border-ink';

/** Unselected chip. */
export const CHIP_UNSELECTED = 'border-line-strong text-ink hover:bg-bg-2';

export function chipClass(selected: boolean): string {
  return `${CHIP_BOX} ${selected ? CHIP_SELECTED : CHIP_UNSELECTED}`;
}

/**
 * The choice TILE of the simple add/edit forms (owner 1.4.0, mobile StackedChoice tile parity): the "When?"
 * time chips, "Other time" and the "How often?" answers. A rounded rect sized to its content, never wider
 * than its row (its text wraps inside it instead), 48 tall (design 2026-11-07, was 56) so a one-line answer lines up with the two-line
 * time chips. Border color excluded (see CHIP_BOX); pair with CHIP_SELECTED / CHIP_UNSELECTED.
 */
export const CHOICE_TILE_BOX =
  'flex min-h-[48px] max-w-full min-w-[44px] flex-col items-start justify-center gap-px rounded-2xl border px-3.5 py-2 text-left transition-colors duration-fast';

/** A choice tile's label line ("Morning", "Every day") and second line ("8:00 AM"). */
// A single long word ("Personalizado…") wraps inside its tile instead of running into the border
// (hyphenated where the browser knows the page language, else broken anywhere as a last resort).
export const CHOICE_TILE_LABEL = 'max-w-full text-base font-medium hyphens-auto [overflow-wrap:anywhere]';
export function choiceTileSubClass(selected: boolean): string {
  return `max-w-full text-sm ${selected ? 'text-cream/80' : 'text-ink-2'}`;
}

export function choiceTileClass(selected: boolean): string {
  return `${CHOICE_TILE_BOX} ${selected ? CHIP_SELECTED : CHIP_UNSELECTED}`;
}

/**
 * A radio/checkbox option row (RadioGroup), border color excluded for the same
 * reason as the chip. `py-2` is not extra height — the row's 44 is a FLOOR, and
 * an option carrying a hint is two lines that would otherwise sit flush against
 * the border.
 */
const OPTION_BOX = 'min-h-[44px] rounded-md border px-4 py-2 flex items-center gap-3';

/** The unselected, enabled option row's full class string. */
export const OPTION_ROW = `${OPTION_BOX} border-line-2 cursor-pointer`;

/** The selected option row. */
export const OPTION_ROW_SELECTED = 'border-ink bg-bg-2';

/**
 * One option row, in one state.
 *
 * The cursor is PICKED, not layered, for the same reason the border color is:
 * Tailwind emits `.cursor-not-allowed` before `.cursor-pointer`, so a disabled
 * row carrying both would still show the pointer — the exact opposite of what
 * the disabled branch exists to say.
 */
export function optionRow(selected: boolean, disabled?: boolean, plain?: boolean): string {
  if (plain) {
    // Borderless (Profile): the selected row is a soft fill, the rest sit on the page.
    return [
      'min-h-[44px] rounded-md px-3 py-2 flex items-center gap-3',
      selected ? 'bg-bg-2' : 'hover:bg-bg-2/60',
      disabled ? `cursor-not-allowed ${INPUT_SHELL_DISABLED}` : 'cursor-pointer',
    ].join(' ');
  }
  return [
    OPTION_BOX,
    selected ? OPTION_ROW_SELECTED : 'border-line-2',
    disabled ? `cursor-not-allowed ${INPUT_SHELL_DISABLED}` : 'cursor-pointer',
  ].join(' ');
}

/**
 * The simple forms' VALUE TILES (owner 2026-11-10, build 11: "Starts | Repeats until", "From | To"): an outlined
 * tile that is its picker, the label small over the value (`VALUE_TILE_LABEL`, in ChoiceTileButton: the
 * `hierarchy="value"` caption size). With an in-tile clear (Fix13) the outline moves to
 * `VALUE_TILE_CLEARABLE_BOX` and the picker body (`VALUE_TILE_CLEARABLE_BODY`) shares it with a 44px "×"
 * (`VALUE_TILE_CLEAR_BUTTON`).
 */
export const VALUE_TILE_CLEARABLE_BOX =
  'flex min-h-[48px] w-full min-w-0 flex-1 items-center rounded-2xl border transition-colors duration-fast';
export const VALUE_TILE_CLEARABLE_BODY =
  'flex min-h-[48px] min-w-0 flex-1 cursor-pointer flex-col items-start justify-center gap-px rounded-2xl border-0 bg-transparent py-2 pr-1 pl-3.5 text-left text-ink hover:bg-bg-2';
export const VALUE_TILE_CLEAR_BUTTON =
  'mr-0.5 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent text-ink-2 hover:bg-bg-2 hover:text-ink';
/** A custom dose chip (Fix13): the lit chip's box holding its picker body and its 44px "×". */
export const DOSE_CHIP_BOX = `flex max-w-full items-center rounded-2xl border ${CHIP_SELECTED}`;
export const DOSE_CHIP_BODY =
  'flex min-h-[48px] min-w-[44px] cursor-pointer flex-col items-start justify-center gap-px rounded-2xl border-0 bg-transparent py-2 pr-1 pl-3.5 text-left text-cream';
export const DOSE_CHIP_REMOVE =
  'mr-0.5 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent text-cream/80 hover:text-cream';

/**
 * The OPEN state shared by every expandable card in the form group (Reminders, When?, What time?, More details;
 * owner 2026-12-09): a moss border and square bottom corners on the card, and the body in a quiet container attached
 * under it (same edges, the card's radius at the bottom, `bg-bg-2`, padding 12px). A changed card keeps its heavier
 * ink border instead (the card never takes the open border then). Mobile twin: `openCardStyles`.
 */
export const OPEN_CARD_ROW = 'border-moss! rounded-b-none';
export const OPEN_CARD_PANEL = 'rounded-b-md border border-t-0 border-moss bg-bg-2 p-3';
export const OPEN_CARD_PANEL_CHANGED = 'rounded-b-md border-2 border-t-0 border-ink! bg-bg-2 p-3';
