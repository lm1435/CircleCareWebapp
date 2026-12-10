import { useEffect, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { HowDoesThisWork } from '@/components/help/HowDoesThisWork';
import { Button } from './Button';
import { Eyebrow } from './Eyebrow';
import { Text } from './Text';
import { Analytics, type StartHereSurface } from '@/lib/analytics';

export interface StartHereExample {
  title: string;
  meta?: string;
  /** Left rule colour: a section tone token. */
  tone: 'moss' | 'clay' | 'dusk' | 'terracotta';
}

export interface StartHereProps {
  title: string;
  /** The sentence for someone who can act. */
  body: string;
  /** The sentence for a view-only member. */
  viewOnlyBody?: string;
  viewOnly?: boolean;
  examples?: StartHereExample[];
  cta?: { label: string; onClick: () => void; testId?: string };
  /** Replaces the "Start here" eyebrow (e.g. "All caught up"). */
  eyebrow?: string;
  helpSlug?: string;
  /** Extra links under the button; hidden from view-only members. */
  children?: ReactNode;
  testId?: string;
  /** Analytics surface (closed enum): start_here_viewed once per mount, start_here_action_tapped on the button. */
  surface?: StartHereSurface;
  className?: string;
}

const RULE: Record<StartHereExample['tone'], string> = {
  moss: 'bg-moss',
  clay: 'bg-clay',
  dusk: 'bg-dusk',
  terracotta: 'bg-terracotta',
};

/**
 * The one shared empty state (1.4.6; docs/mocks-146): "Start here" eyebrow, title, one sentence, a dashed
 * Example row drawn like the page's real row, ONE filled moss button, links. View-only members get the grey
 * "Nothing here yet" eyebrow, the "...will show up here" sentence and no button. Mirrors mobile's StartHere.
 */
export function StartHere({
  title,
  body,
  viewOnlyBody,
  viewOnly = false,
  examples,
  cta,
  eyebrow,
  helpSlug,
  children,
  testId = 'start-here',
  surface,
  className,
}: StartHereProps): ReactElement {
  const { t } = useTranslation('common');
  const showButton = !viewOnly && cta != null;
  useEffect(() => {
    if (surface) Analytics.startHereViewed?.(surface, !!viewOnly);
    // once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <section
      data-testid={testId}
      className={`rounded-xl border border-line bg-card p-6 md:p-8${className ? ` ${className}` : ''}`}
    >
      <div className="flex flex-col gap-6 md:flex-row md:items-center md:gap-10">
        <div className="flex-1">
          <Eyebrow color={viewOnly ? 'ink-3' : 'moss'} className="block mb-1.5">
            {viewOnly ? t('startHere.nothingYet') : (eyebrow ?? t('startHere.eyebrow'))}
          </Eyebrow>
          <Text variant="sheetTitle" as="h2">
            {title}
          </Text>
          <p className="m-0 mt-1.5 max-w-[440px] text-md leading-6 text-ink-2">
            {viewOnly ? (viewOnlyBody ?? body) : body}
          </p>
          {showButton || (!viewOnly && children) || helpSlug ? (
            <div className="mt-4 flex flex-col items-start gap-1">
              {showButton ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    if (surface) Analytics.startHereActionTapped?.(surface);
                    cta!.onClick();
                  }}
                  offlineKind="change"
                  data-testid={cta!.testId ?? 'start-here-cta'}
                >
                  {cta!.label}
                </Button>
              ) : null}
              {!viewOnly ? children : null}
              {helpSlug ? <HowDoesThisWork slug={helpSlug} /> : null}
            </div>
          ) : null}
        </div>
        {examples && examples.length > 0 ? (
          <div
            data-testid="start-here-example"
            className="rounded-lg border-[1.5px] border-dashed border-line px-4 py-3 md:w-[320px] md:shrink-0"
          >
            <Eyebrow className="block mb-1">
              {examples.length > 1 ? t('startHere.forExample') : t('startHere.example')}
            </Eyebrow>
            {examples.map((ex, i) => (
              <div
                key={ex.title}
                className={`flex items-center gap-3 py-2${i > 0 ? ' border-t border-line' : ''}`}
              >
                <span aria-hidden="true" className={`w-[3px] self-stretch rounded-full ${RULE[ex.tone]}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-base font-semibold text-ink">{ex.title}</div>
                  {ex.meta ? <div className="text-sm text-ink-2">{ex.meta}</div> : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
