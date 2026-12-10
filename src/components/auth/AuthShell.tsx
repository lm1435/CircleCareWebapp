import { useMemo, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Text } from '@/components/ui';
import { WarmBackground } from '@/components/circles/firstRun/WarmArea';
import { warmFocusFor } from '@/components/circles/firstRun/warm';

export interface AuthShellProps {
  children: ReactNode;
  /**
   * 'top' (1.4.6 first run, mocks 03-05 / 10-web): the form column starts at a FIXED top inset, so the back arrow and
   * the progress bar sit at the same y on every page whatever the page's height. 'center' (default): as before.
   */
  align?: 'center' | 'top';
  /** The photo caption's value-prop list (default true). The first-run pages show headline + tagline only (mock 10). */
  heroValueProps?: boolean;
  /** 1.4.6 first-run path: the warm photo fills the page instead of the paper split (CLAUDE.md section 6). */
  warm?: boolean;
}

// Family hero photos (copied from mobile assets → /public). Mirrors mobile's
// WelcomeScreen, which picks one at random on each mount rather than animating.
const HERO_IMAGES = [
  { src: '/family-1.webp', altKey: 'authHero.imageAlt1' },
  { src: '/family-2.webp', altKey: 'authHero.imageAlt2' },
  { src: '/family-3.webp', altKey: 'authHero.imageAlt3' },
] as const;

// Order mirrors the table in the W5 task — meds, calendar, accountability.
const VALUE_PROP_KEYS = [
  'authHero.valueProps.meds',
  'authHero.valueProps.calendar',
  'authHero.valueProps.accountability',
] as const;

/**
 * Split layout shared by every signed-out screen. On large screens (≥1024px) a
 * full-height family hero (mirrors the mobile WelcomeScreen imagery) sits
 * beside the form column; below that it collapses to the form filling the
 * page on plain paper. Unlike the old version, this component owns ONLY the
 * split — the top bar, heading and body are composed by each page from
 * `AuthTopBar` / `AuthHeader`, exactly like mobile's per-screen composition.
 */
export function AuthShell({
  children,
  align = 'center',
  heroValueProps = true,
  warm = false,
}: AuthShellProps): ReactElement {
  const { t } = useTranslation('common');

  // Pick one hero photo at random per mount (matches mobile WelcomeScreen).
  const hero = useMemo(() => HERO_IMAGES[Math.floor(Math.random() * HERO_IMAGES.length)], []);

  if (warm) {
    return (
      <main className="cc-warm min-h-dvh" data-testid="warm-area">
        <WarmBackground />
        <div className="cc-warm-fade mx-auto flex w-full max-w-[448px] flex-col px-6 pt-6 pb-8 md:pt-24" data-align={align}>
          {children}
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen bg-bg">
      {/* Hero panel — ≥1024px only. Image lives in /public (copied from mobile).
          Sticky at the viewport (h-dvh): when the form column overflows a short
          window, the page scroll moves the FORM only — the photo and its
          caption stay fully in view instead of panning off-screen. */}
      <aside className="relative hidden w-1/2 overflow-hidden xl:sticky xl:top-0 xl:block xl:h-dvh">
        <img
          src={hero.src}
          alt={t(hero.altKey)}
          className="absolute inset-0 h-full w-full object-cover [filter:var(--photo-filter)]"
          style={{ objectPosition: warmFocusFor(hero.src) }}
        />
        {/* Gradient overlay — mirrors mobile WelcomeScreen: ramps from 0.95
            opacity at the bottom 10% to 0.55 at 55% (the stops below), so the
            cream headline/tagline/value-prop list keep AA contrast on any
            photo. */}
        <div className="absolute inset-0 bg-gradient-to-t from-photo-scrim/95 from-10% via-photo-scrim/55 via-55% to-photo-scrim/25" />
        <div className="absolute inset-x-0 bottom-0 p-10">
          {/* The wordmark only — the editorial face stops here (spec §6.1). */}
          <p className="m-0 text-xl text-on-photo" style={{ fontFamily: 'var(--font-serif)' }}>
            {t('appName')}
          </p>
          {/* A <p>, not <h2> — the form column's <h1> (the actual page
              heading) renders after this in the DOM, so an <h2> here would
              put an h2 before the page's h1 and break heading order. Sans
              type scale (`pageTitle`), not the serif face. */}
          <Text variant="pageTitle" as="p" className="mt-6 max-w-md text-on-photo!">
            {t('authHero.headline')}
          </Text>
          <Text variant="caption" className="m-0 mt-3 max-w-md text-on-photo/90!">
            {t('authHero.tagline')}
          </Text>
          {heroValueProps ? (
            <ul role="list" className="m-0 mt-5 flex max-w-md list-none flex-col gap-2 p-0">
              {VALUE_PROP_KEYS.map((key) => (
                <li key={key} className="flex items-start gap-2">
                  <Text variant="caption" className="text-on-photo/90!">
                    {t(key)}
                  </Text>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </aside>

      {/* Form column — sits directly on paper, no card border. */}
      <div
        className={
          align === 'top'
            ? 'mx-auto flex w-full max-w-[448px] flex-1 flex-col justify-start px-6 pt-6 pb-8 md:pt-24'
            : 'mx-auto flex w-full max-w-[448px] flex-1 flex-col justify-center px-6 py-8'
        }
        data-align={align}
      >
        {children}
      </div>
    </main>
  );
}
