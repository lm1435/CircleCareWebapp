import { createElement, type ButtonHTMLAttributes, type ElementType, type ReactElement } from 'react';

export interface WarmCardProps extends ButtonHTMLAttributes<HTMLElement> {
  as?: ElementType;
  /** A choice tile (plan picker): heavier border, and a white ring when `selected`. */
  selected?: boolean;
}

/**
 * The see-through card on warm photo screens (CLAUDE.md section 6). Use only inside `.cc-warm`, where
 * `bg-cream` and `border-line` are re-pointed to the translucent whites. Working screens use `Card`.
 */
export function WarmCard({ as = 'div', selected, className, children, ...rest }: WarmCardProps): ReactElement {
  const surface =
    selected === undefined
      ? 'rounded-2xl border border-line bg-cream backdrop-blur-sm'
      : `rounded-xl border-2 bg-cream text-ink ${selected ? 'border-white ring-1 ring-white' : 'border-line'}`;
  return createElement(as, { className: [surface, className].filter(Boolean).join(' '), ...rest }, children);
}
