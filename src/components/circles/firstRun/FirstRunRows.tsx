import type { CSSProperties, ReactElement } from 'react';
import { Icon, type IconProps } from '@/components/ui';
import { IconTile, type IconTileTone } from '@/components/ui/IconTile';

/**
 * Tap-to-answer rows (1.4.6 pages 2 and 4, mock 03): one question, the rows ARE the answer, no Continue (so no
 * filled button on the page). Each row is one real <button> named by its text; a chevron says it moves on.
 */
export interface FirstRunRowOption {
  id: string;
  label: string;
  sub?: string;
  icon?: IconProps['name'];
  /** The section colour (Medications / Appointments / Tasks keep their colours). */
  tone?: IconTileTone;
  /** Tile size: 40 on the need rows, 36 for "It's for me" (mock 03). */
  iconSize?: 36 | 40;
  testId: string;
}

export function FirstRunRows({
  options,
  onPick,
  labelledBy,
  glide = true,
}: {
  options: FirstRunRowOption[];
  onPick: (id: string) => void;
  labelledBy: string;
  /** Rows glide in staggered (--fr-i 1..); Reduce Motion drops it in the animate-fr-glide-rise utility. */
  glide?: boolean;
}): ReactElement {
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0" aria-labelledby={labelledBy}>
      {options.map((o, i) => (
        <li
          key={o.id}
          className={glide ? 'animate-fr-glide-rise' : undefined}
          style={glide ? ({ '--fr-i': i + 1 } as CSSProperties) : undefined}
        >
          <button
            type="button"
            data-testid={o.testId}
            onClick={() => onPick(o.id)}
            // card-shell-ok: a choice row (mock 03: a soft card, light edge, card-row radius), not a pill
            className="flex min-h-[60px] w-full cursor-pointer items-center gap-3.5 rounded-xl border border-line bg-cream px-4 py-2.5 text-left text-ink transition-[color,background-color,border-color,transform] duration-fast hover:bg-bg-2 active:scale-[0.975] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-moss"
            data-row-shape="card"
          >
            {o.icon ? <IconTile tone={o.tone ?? 'neutral'} name={o.icon} size={o.iconSize ?? 40} /> : null}
            <span className="min-w-0 flex-1">
              <span className="block text-base font-medium">{o.label}</span>
              {o.sub ? <span className="mt-0.5 block text-sm text-ink-2">{o.sub}</span> : null}
            </span>
            <Icon name="chevron-forward" size="inline" className="shrink-0 text-ink-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}
