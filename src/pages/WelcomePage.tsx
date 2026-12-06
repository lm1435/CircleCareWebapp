import { useEffect, useMemo, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, TEXT_CLASS, Text } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { firstRunFunnel, setFirstRunPath } from '@/lib/firstRunFunnel';
import { useAuth } from '@/hooks/useAuth';

/**
 * 1.4.6 page 1 (mock 02, left): the landing for a visitor who never signed in on this browser. "Care for them
 * together." and three choices: "Get started" (the one filled button, to the first run on /signup), "I already
 * have an account" (Sign in) and "I have an invite code". Someone signed in here before lands on Sign in instead
 * (AuthGuard, lib/signedInBefore). No pricing line and no "See how it works" (owner: as mocked).
 *
 * Layout = mobile WelcomeScreen: the approved family photo (one of the same three, picked per mount) fills the page,
 * a dark scrim ramps up from the middle, and the headline, tagline and the three choices sit on it at the bottom.
 * Desktop: the same full-bleed photo; the content column stays 480 wide, bottom-centred (owner 12-05).
 */
const HERO_IMAGES = ['/family-1.webp', '/family-2.webp', '/family-3.webp'] as const;

export default function WelcomePage(): ReactElement {
  const { t } = useTranslation(['circles', 'common', 'auth']);
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, isBootstrapping } = useAuth();

  useEffect(() => {
    if (!isBootstrapping && isAuthenticated) navigate('/circles', { replace: true });
  }, [isAuthenticated, isBootstrapping, navigate]);

  useEffect(() => {
    Analytics.firstRunLandingViewed('new');
    firstRunFunnel.viewed('welcome');
  }, []);

  const heroIndex = useMemo(() => Math.floor(Math.random() * HERO_IMAGES.length), []);
  // Literal keys (the translation-key guard resolves each statically).
  const heroAlt =
    heroIndex === 0
      ? t('common:authHero.imageAlt1')
      : heroIndex === 1
        ? t('common:authHero.imageAlt2')
        : t('common:authHero.imageAlt3');

  return (
    <main className="relative flex min-h-dvh flex-col overflow-hidden bg-photo-scrim xl:flex-row xl:bg-bg" data-testid="welcome-page">
      <img
        src={HERO_IMAGES[heroIndex]}
        alt={heroAlt}
        data-testid="welcome-hero-photo"
        className="absolute inset-0 h-full w-full object-cover object-[center_30%] [filter:var(--photo-filter)] xl:right-auto xl:w-1/2"
      />
      {/* The mock 02 scrim: clear at the top, 0.8 by 55%, 0.95 by 70%, so the white type keeps AA on any photo. */}
      <div
        aria-hidden="true"
        className="absolute inset-0 xl:hidden bg-[linear-gradient(to_bottom,transparent_0%,color-mix(in_srgb,var(--color-photo-scrim)_20%,transparent)_30%,color-mix(in_srgb,var(--color-photo-scrim)_80%,transparent)_55%,color-mix(in_srgb,var(--color-photo-scrim)_95%,transparent)_70%)]"
      />
      {/* Desktop (xl, as AuthShell): the photo is the left half, the welcome sits in the right half on the page colour. */}
      <div className="relative mt-auto w-full px-6 pt-48 pb-10 md:pb-16 xl:my-auto xl:ml-[50%] xl:w-1/2 xl:py-16">
        <div className="mx-auto flex w-full max-w-[480px] flex-col items-center text-center">
          <h1 className={`${TEXT_CLASS.pageTitle} m-0 max-w-[280px] text-on-photo! md:max-w-none xl:text-ink!`}>
            {t('common:authHero.headline')}
          </h1>
          <Text variant="body" className="m-0 mt-3 max-w-[320px] text-base! leading-6! text-on-photo/85! xl:text-ink-2!">
            {t('common:authHero.tagline')}
          </Text>
          <div className="mt-7 flex w-full flex-col gap-1">
            <Button
              size="lg"
              fullWidth
              data-testid="welcome-start-circle"
              onClick={() => {
                firstRunFunnel.completed('welcome');
                navigate('/signup');
              }}
            >
              {t('circles:firstRun.v146.landing.getStarted')}
            </Button>
            <Button
              as={Link}
              to="/login"
              state={location.state}
              variant="ghost"
              size="md"
              fullWidth
              className="text-on-photo! hover:bg-on-photo/10! xl:text-moss! xl:hover:bg-moss/10!"
              data-testid="welcome-sign-in"
            >
              {t('circles:firstRun.v146.landing.haveAccount')}
            </Button>
            <Button
              variant="ghost"
              size="md"
              fullWidth
              className="text-on-photo! hover:bg-on-photo/10! xl:text-moss! xl:hover:bg-moss/10!"
              data-testid="welcome-invite-button"
              onClick={() => {
                setFirstRunPath('invited');
                navigate('/signup', { state: { stage: 'code' } });
              }}
            >
              {t('auth:signup.inviteCode.haveCode')}
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
