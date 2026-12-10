import { useId, type ReactNode } from 'react';
import { Text } from './Text';
import { INPUT_SHELL_DISABLED } from './inputStyles';

export interface ToggleProps {
  /** Controlled on/off state. */
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label text — supply an i18n string. */
  label: ReactNode;
  /** Optional helper text below the label (referenced by aria-describedby). */
  hint?: ReactNode;
  disabled?: boolean;
  /**
   * A save is in flight: the switch ignores presses but STAYS focusable
   * (`aria-disabled`, not `disabled`). A native `disabled` on the focused switch
   * drops keyboard focus to <body>, so the next Tab restarts at the top of the
   * page (WCAG 2.4.3). Use `disabled` only for a switch that is unavailable.
   */
  busy?: boolean;
  /** Optional explicit id; auto-generated otherwise. */
  id?: string;
  /**
   * Compact two-line row: label and hint on the left (tight spacing), the switch vertically centred against the
   * whole block.
   */
  compact?: boolean;
}

/**
 * Accessible switch — `role="switch"` + `aria-checked`, toggled by click or
 * Space/Enter, ≥44px touch target, labelled by a clickable label, disabled
 * state. No copy is hardcoded.
 *
 * The track carries no focus classes of its own: the global `*:focus-visible`
 * ring lands on the button (spec §4.1), and a second, hand-rolled ring on the
 * inner span was drawing a different focus language from the rest of the app.
 */
export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled = false,
  busy = false,
  id,
  compact = false,
}: ToggleProps): ReactNode {
  const generatedId = useId();
  const switchId = id ?? generatedId;
  const labelId = `${switchId}-label`;
  const hintId = `${switchId}-hint`;

  return (
    <div className={`flex justify-between gap-4 ${compact ? 'items-center' : 'items-start'}`}>
      <div className="min-w-0 flex-1">
        <label
          id={labelId}
          htmlFor={switchId}
          className={disabled || busy ? `block ${INPUT_SHELL_DISABLED}` : 'block'}
        >
          <Text variant="label" as="span">
            {label}
          </Text>
        </label>
        {hint ? (
          <Text variant="caption" id={hintId} className={compact ? 'mt-0' : 'mt-0.5'}>
            {hint}
          </Text>
        ) : null}
      </div>
      <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hint ? hintId : undefined}
        disabled={disabled}
        aria-disabled={busy && !disabled ? true : undefined}
        onClick={() => {
          if (!busy) onChange(!checked);
        }}
        className={`group inline-flex shrink-0 items-center rounded-full py-2.5 disabled:cursor-not-allowed aria-disabled:cursor-not-allowed ${
          disabled || busy ? INPUT_SHELL_DISABLED : ''
        }`}
      >
        {/* Transparent py-2.5 keeps a ≥44px touch target; the VISIBLE track is a
            slim h-6 switch (not a fat lozenge). */}
        <span
          aria-hidden="true"
          data-switch-track=""
          className={`relative block h-6 w-11 rounded-full transition-colors duration-fast ${
            // Off track: `line-strong` (3.58:1 on cream), not `line` (1.33:1) —
            // the track is the switch's only visible boundary (WCAG 1.4.11).
            checked ? 'bg-selected-fill' : 'bg-line-strong'
          }`}
        >
          <span
            data-switch-knob=""
            className={`absolute left-0.5 top-0.5 block h-5 w-5 rounded-full bg-cream shadow-btn transition-transform duration-fast ease-spring ${
              checked ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </span>
      </button>
    </div>
  );
}
