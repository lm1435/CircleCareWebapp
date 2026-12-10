import { useEffect, useMemo, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, TEXT_CLASS, Text } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { firstRunFunnel, setFirstRunPath } from '@/lib/firstRunFunnel';
import { useAuth } from '@/hooks/useAuth';
import { WARM_HERO_FOCUS, WARM_HERO_IMAGES, pickWarmPhoto } from '@/components/circles/firstRun/warm';

/**
 * 1.4.6 page 1 (mock 02, left): the landing for a visitor who never signed in on this browser. "Care for them
 * together." and three choices: "Get started" (the one filled button, to the first run on /signup), "I already
 * have an account" (Sign in) and "I have an invite code". Someone signed in here before lands on Sign in instead
 * (AuthGuard, lib/signedInBefore). No pricing line and no "See how it works" (owner: as mocked).
 *
 * Layout = mobile WelcomeScreen: the approved family photo (one of the same three, picked per mount) fills the page,
 * the warm shade rises behind the headline, tagline and the three choices at the bottom (build 5 warm look).
 * Desktop: the same full-bleed photo; the content column stays 480 wide, bottom-centred (owner 12-05).
 */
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

  // The pick is shared: the same photo carries through the steps that follow.
  const heroIndex = useMemo(() => pickWarmPhoto(), []);
  // Literal keys (the translation-key guard resolves each statically).
  const heroAlt =
    heroIndex === 0
      ? t('common:authHero.imageAlt1')
      : heroIndex === 1
        ? t('common:authHero.imageAlt2')
        : t('common:authHero.imageAlt3');

  return (
    <main className="cc-welcome-page relative flex min-h-dvh flex-col overflow-hidden bg-photo-scrim xl:flex-row xl:bg-bg" data-testid="welcome-page">
      <img
        src={WARM_HERO_IMAGES[heroIndex]}
        alt={heroAlt}
        data-testid="welcome-hero-photo"
        className="cc-welcome-photo absolute inset-0 h-full w-full object-cover [filter:var(--photo-filter)] xl:right-auto xl:w-1/2"
        style={{ objectPosition: WARM_HERO_FOCUS[heroIndex] }}
      />
      {/* Desktop (xl, as AuthShell): the photo is the left half, the welcome sits in the right half on the page colour.
          Below xl the words carry the warm shade with them (`.cc-welcome`), wherever the viewport height puts them. */}
      <div className="cc-welcome relative mt-auto w-full px-6 pt-48 pb-10 md:pb-16 xl:my-auto xl:ml-[50%] xl:w-1/2 xl:py-16">
        <div className="mx-auto flex w-full max-w-[480px] flex-col items-start text-left">
          <h1 className={`${TEXT_CLASS.pageTitle} cc-warm-title m-0 max-w-[320px] text-on-photo! md:max-w-none xl:text-ink!`}>
            {t('common:authHero.headline')}
          </h1>
          <Text variant="body" className="m-0 mt-3 max-w-[320px] text-base! leading-6! text-on-photo! xl:text-ink-2!">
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
