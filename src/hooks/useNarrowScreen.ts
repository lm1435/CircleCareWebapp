import { useEffect, useState } from 'react';

/** The width below which a dialog stacks its footer buttons (`max-[479px]` in Modal). */
export const NARROW_SCREEN_QUERY = '(max-width: 479.98px)';

function readNarrow(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(NARROW_SCREEN_QUERY).matches
  );
}

/** Phone-width viewport, followed live (rotation, window resize). Missing `matchMedia` (jsdom) is wide. */
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(readNarrow);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(NARROW_SCREEN_QUERY);
    const apply = (): void => setNarrow(list.matches);
    apply();
    list.addEventListener?.('change', apply);
    return () => list.removeEventListener?.('change', apply);
  }, []);

  return narrow;
}
