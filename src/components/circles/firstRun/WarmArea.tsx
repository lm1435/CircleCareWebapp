import type { ReactElement, ReactNode } from 'react';
import { currentWarmPhoto, warmFocusFor } from './warm';

/**
 * The photo and its shade behind a warm page: decoration only (`aria-hidden`, empty alt). Styles in globals.css
 * (`.cc-warm-bg`): a page with a text box blurs it, "reduce transparency" drops it.
 */
export function WarmBackground({ fill = false }: { fill?: boolean }): ReactElement {
  const photo = currentWarmPhoto();
  return (
    <div
      aria-hidden="true"
      className={fill ? 'cc-warm-bg cc-warm-bg-fill' : 'cc-warm-bg'}
      data-testid="warm-background"
    >
      <img src={photo} alt="" style={{ objectPosition: warmFocusFor(photo) }} />
    </div>
  );
}

/**
 * Turns a page area warm: `.cc-warm` re-points the colour tokens for everything inside, so the shared buttons,
 * fields and tiles are unchanged elsewhere. Off, it is `display: contents` and changes nothing. The tree shape is
 * the same either way, so switching it never remounts the page. Dialogs must render OUTSIDE it.
 */
export function WarmArea({
  on = true,
  className = '',
  children,
}: {
  on?: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={on ? `cc-warm ${className}` : 'contents'} data-testid={on ? 'warm-area' : undefined}>
      {on ? <WarmBackground /> : null}
      {children}
    </div>
  );
}

/** Back to the app's own look for one card on a warm page (mobile `OutsideWarm`). No effect elsewhere. */
export function WarmOutside({ children }: { children: ReactNode }): ReactElement {
  return <div className="cc-warm-outside">{children}</div>;
}
