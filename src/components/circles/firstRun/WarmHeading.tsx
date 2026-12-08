import { forwardRef, type ReactNode } from 'react';
import { TEXT_CLASS } from '@/components/ui';

/**
 * A first-run step's heading (1.4.6): the serif question and its one supporting line, in the same place and style
 * on every step. The ref and id land on the <h1> (a step change moves focus there).
 */
export const WarmHeading = forwardRef<
  HTMLHeadingElement,
  { id?: string; subtitle?: ReactNode; children: ReactNode }
>(function WarmHeading({ id, subtitle, children }, ref) {
  return (
    <div>
      <h1 ref={ref} id={id} tabIndex={-1} className={`${TEXT_CLASS.pageTitle} cc-warm-title m-0 outline-none`}>
        {children}
      </h1>
      {subtitle ? (
        <p className="m-0 mt-2 text-base text-ink-2" data-testid="first-run-subtitle">
          {subtitle}
        </p>
      ) : null}
    </div>
  );
});
