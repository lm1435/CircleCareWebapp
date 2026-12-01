import { useEffect, useState, type CSSProperties, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

/** The status line ("Loading...") stays hidden this long, so a quick boot never flashes it. */
export const BOOT_STATUS_DELAY_MS = 3000;
const BREATH_CYCLE_MS = 5200;
const WORDMARK_FADE_DELAY_MS = 150;

/*
 * The cold-start intro ("D2 then fade out", owner pick 2026-12-01; spec + renders in
 * docs/mocks-144/splash/README.md section D, numbers from design/splash-remotion
 * ConceptD.tsx; parity with mobile's utils/bootIntro.ts):
 *   0-133 ms    the mark alone at the viewport centre
 *   133-633     a moss ring (r 84, 2 px) draws in from 12 o'clock and fades in
 *   333-733     "CircleCare" rises in under it (8 px, 0.98 -> 1)
 *   466-866     "Caring together" the same, 133 ms later
 *   866-1233    read hold
 *   then        the overlay fades out (400 ms) onto whatever page loaded
 * The motion is CSS (`.cc-intro-*` in globals.css), so prefers-reduced-motion swaps the
 * draw and rises for a 250 ms cross-fade there.
 */
export const BOOT_INTRO_SHOWN_MS = 1233;
export const BOOT_INTRO_FADE_MS = 400;
/** A BootScreen that unmounted this recently may be handing over to another one. */
export const BOOT_INTRO_SETTLE_MS = 100;
/** Never cover the app longer than this (mobile's MAX_INIT_TIMEOUT). */
export const BOOT_INTRO_MAX_MS = 10_000;

/** Ring box: ring r 84 + a 2px stroke, with room to spare. The mark is centred in it. */
const RING_BOX = 176;
const RING_R = 84;

/*
 * ONE boot screen, possibly two instances: AuthGuard's while the session bootstraps, then
 * the Suspense fallback while the first lazy page chunk loads. The state below lives at
 * module level so both draw the same moment in time: the second does not fade the
 * wordmark in again, restart the breath, or restart the status timer. A session ends once
 * no instance has been mounted for BOOT_SESSION_GAP_MS, so a later, unrelated load starts
 * fresh. Same rule as mobile's LoadingScreen.
 */
export const BOOT_SESSION_GAP_MS = 1000;
let bootSessionStart: number | null = null;
let bootInstances = 0;
let bootLastUnmountAt = 0;
/** BootIntroOverlay listens: it lifts once nothing is booting any more. */
const bootListeners = new Set<() => void>();
/** The cold-start intro plays once per page load. */
let introPlayed = false;

function notifyBoot(): void {
  for (const l of Array.from(bootListeners)) l();
}

/** The start time an instance rendering at `now` belongs to. Pure: safe during render. */
function peekBootSessionStart(now: number): number {
  const live =
    bootSessionStart !== null &&
    (bootInstances > 0 || now - bootLastUnmountAt <= BOOT_SESSION_GAP_MS);
  return live ? (bootSessionStart as number) : now;
}

export function __resetBootSessionForTests(): void {
  bootSessionStart = null;
  bootInstances = 0;
  bootLastUnmountAt = 0;
  bootListeners.clear();
  introPlayed = false;
}

/** Is anything still booting (a BootScreen mounted, or one unmounted a moment ago)? */
function booting(now: number): boolean {
  return bootInstances > 0 || (bootLastUnmountAt > 0 && now - bootLastUnmountAt < BOOT_INTRO_SETTLE_MS);
}

/**
 * The lockup: the mark at the centre of a 176px box (so its centre is the viewport centre
 * when the box is pinned by its half), a moss ring around it, then "CircleCare" and the
 * "Caring together" tagline. The caller picks the motion classes for each piece.
 */
function Lockup({
  tagline,
  stageClass,
  stageStyle,
  ringClass,
  wordmarkClass,
  taglineClass,
  fadeStyle,
}: {
  tagline: string;
  stageClass: string;
  stageStyle?: CSSProperties;
  ringClass: string;
  wordmarkClass: string;
  taglineClass: string;
  fadeStyle?: CSSProperties;
}): ReactElement {
  const c = RING_BOX / 2;
  return (
    <>
      <div
        className={`relative flex h-[176px] w-[176px] items-center justify-center ${stageClass}`}
        style={stageStyle}
        data-testid="boot-mark-wrap"
      >
        {/* Decorative ring, drawn from 12 o'clock (pathLength 1: dash maths in CSS). */}
        <svg
          aria-hidden="true"
          focusable="false"
          width={RING_BOX}
          height={RING_BOX}
          viewBox={`0 0 ${RING_BOX} ${RING_BOX}`}
          className={`pointer-events-none absolute inset-0 ${ringClass}`}
          style={fadeStyle}
          data-testid="boot-ring"
        >
          <circle
            cx={c}
            cy={c}
            r={RING_R}
            fill="none"
            stroke="var(--color-moss)"
            strokeWidth={2}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray="1"
            transform={`rotate(-90 ${c} ${c})`}
            data-testid="boot-ring-circle"
          />
        </svg>
        <img
          src="/logo-mark-384.png"
          alt=""
          width={120}
          height={120}
          className="cc-logo-mark-light relative h-[120px] w-[120px]"
          data-testid="boot-mark-light"
        />
        <img
          src="/logo-mark-dark-384.png"
          alt=""
          width={120}
          height={120}
          className="cc-logo-mark-dark relative h-[120px] w-[120px]"
          data-testid="boot-mark-dark"
        />
      </div>
      {/* Wordmark centre 120px below the mark centre: 88 + 17 + 30/2. */}
      <p
        className={`mt-[17px] whitespace-nowrap text-lg font-medium leading-[30px] tracking-[0.4px] text-ink ${wordmarkClass}`}
        style={fadeStyle}
        data-testid="boot-wordmark"
      >
        CircleCare
      </p>
      {/* Tagline centre 30px below that: 135 + 4 + 22/2. Decorative: the region's label
          is the screen's name. */}
      <p
        aria-hidden="true"
        className={`mt-1 min-h-[22px] whitespace-nowrap text-md font-medium leading-[22px] text-ink-2 ${taglineClass}`}
        style={fadeStyle}
        data-testid="boot-tagline"
      >
        {tagline}
      </p>
    </>
  );
}

/**
 * The ONE full-page boot state: `AuthGuard` while the refresh-cookie bootstrap runs, and
 * the fallback of the app-wide `<Suspense>` in `App.tsx`. Mirrors mobile's
 * `LoadingScreen` (fullscreen): the brand mark at the viewport centre inside a moss ring,
 * the "CircleCare" wordmark and "Caring together" hanging below it, a slow breath
 * (1 -> 1.035, 2600 ms each way), and a status line that only appears after
 * `BOOT_STATUS_DELAY_MS`. No spinner or dots. The cold-start intro itself is
 * `BootIntroOverlay`; this shows the finished lockup (ring, name and tagline fade in as
 * the wordmark always did).
 *
 * `useSuspense: false` is load-bearing, exactly as in `Spinner`: this is a Suspense
 * `fallback`, and a fallback that itself suspends on a locale chunk can never paint.
 *
 * The wordmark is text in the app's own UI font (owner decision 2026-11-11: match the
 * app, not the marketing site's serif), at the same size, weight and tracking as mobile.
 * "CircleCare" is the product name and is never translated.
 *
 * Motion is CSS only (`.cc-boot-*` in globals.css), so the global
 * `prefers-reduced-motion` block stops it; the 3 s rule is the same either way.
 * Light/dark marks are switched by the `--logo-mark-*` role tokens (`data-theme`).
 */
export function BootScreen(): ReactElement {
  const { t, ready } = useTranslation('common', { useSuspense: false });
  const label = t('loading');
  // Everything is timed from the boot SESSION's start, not this instance's mount.
  const [boot] = useState(() => {
    const now = Date.now();
    const start = peekBootSessionStart(now);
    return { start, elapsed: now - start };
  });
  const [statusVisible, setStatusVisible] = useState(boot.elapsed >= BOOT_STATUS_DELAY_MS);

  useEffect(() => {
    if (bootInstances === 0) bootSessionStart = boot.start;
    bootInstances += 1;
    notifyBoot();
    return () => {
      bootInstances = Math.max(0, bootInstances - 1);
      if (bootInstances === 0) bootLastUnmountAt = Date.now();
      notifyBoot();
    };
  }, [boot.start]);

  useEffect(() => {
    if (statusVisible) return;
    const remaining = boot.start + BOOT_STATUS_DELAY_MS - Date.now();
    const timer = window.setTimeout(() => setStatusVisible(true), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
    // Scheduled once per instance, from the session start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A negative animation-delay starts a CSS animation part-way through, so a later
  // instance carries on where the previous one was instead of starting over.
  const continued = boot.elapsed > 0;
  const breathStyle = continued
    ? { animationDelay: `-${boot.elapsed % BREATH_CYCLE_MS}ms` }
    : undefined;
  const fadeStyle = continued
    ? { animationDelay: `${WORDMARK_FADE_DELAY_MS - boot.elapsed}ms` }
    : undefined;

  return (
    <main className="relative min-h-screen bg-bg">
      {/* Top edge at 50% minus half the 176px ring box (the mark is centred in it): the
          MARK's centre is the viewport centre, and everything else hangs below it. */}
      <div
        role="status"
        aria-label={label}
        data-testid="boot-lockup"
        className="absolute inset-x-0 top-1/2 -mt-[88px] flex flex-col items-center px-8"
      >
        <Lockup
          tagline={ready ? t('boot.tagline') : ''}
          stageClass="cc-boot-breath"
          stageStyle={breathStyle}
          ringClass="cc-boot-wordmark"
          wordmarkClass="cc-boot-wordmark"
          taglineClass="cc-boot-wordmark"
          fadeStyle={fadeStyle}
        />
        {statusVisible && (
          // The region's aria-label already says this; do not read it twice.
          <p
            aria-hidden="true"
            className="cc-boot-status mt-2 text-center text-md leading-[22px] text-ink-2"
          >
            {label}
          </p>
        )}
      </div>
    </main>
  );
}

/**
 * The cold-start intro, once per page load: a fixed layer over the whole app (rendered once
 * at the App root, outside the Suspense boundary) that plays the D2 intro, then fades out
 * (400 ms) onto whatever page loaded underneath.
 *
 * It lifts when BOTH the intro has shown (BOOT_INTRO_SHOWN_MS) AND nothing is booting (no
 * BootScreen mounted: auth bootstrap and the first lazy chunk are done). A ready app is
 * gone ~1.6 s after the first paint; a slower one stays on the finished lockup until it is
 * ready; after BOOT_INTRO_MAX_MS it lifts regardless (onto the identical BootScreen, if
 * one is still up). Hidden from assistive tech and click-through: the app below is the
 * real page, and a BootScreen still booting carries the "Loading" status.
 */
export function BootIntroOverlay(): ReactElement | null {
  const { t, ready } = useTranslation('common', { useSuspense: false });
  const [phase, setPhase] = useState<'intro' | 'out' | 'done'>(() =>
    introPlayed ? 'done' : 'intro'
  );
  // The clock survives StrictMode's effect re-run.
  const [start] = useState(() => Date.now());

  useEffect(() => {
    if (phase !== 'intro') return;
    let settleTimer: number | undefined;
    const tryLift = () => {
      const now = Date.now();
      if (now - start < BOOT_INTRO_SHOWN_MS) return;
      if (booting(now)) {
        if (bootInstances === 0 && settleTimer === undefined) {
          settleTimer = window.setTimeout(() => {
            settleTimer = undefined;
            tryLift();
          }, BOOT_INTRO_SETTLE_MS - (now - bootLastUnmountAt));
        }
        return;
      }
      setPhase('out');
    };
    const shownTimer = window.setTimeout(tryLift, Math.max(0, start + BOOT_INTRO_SHOWN_MS - Date.now()));
    const maxTimer = window.setTimeout(
      () => setPhase('out'),
      Math.max(0, start + BOOT_INTRO_MAX_MS - Date.now())
    );
    bootListeners.add(tryLift);
    return () => {
      window.clearTimeout(shownTimer);
      window.clearTimeout(maxTimer);
      if (settleTimer !== undefined) window.clearTimeout(settleTimer);
      bootListeners.delete(tryLift);
    };
  }, [phase, start]);

  useEffect(() => {
    if (phase !== 'out') return;
    introPlayed = true;
    const timer = window.setTimeout(() => setPhase('done'), BOOT_INTRO_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === 'done') return null;
  return (
    <div
      aria-hidden="true"
      data-testid="boot-intro"
      data-phase={phase}
      className={`cc-boot-overlay pointer-events-none fixed inset-0 z-[1000] bg-bg ${
        phase === 'out' ? 'cc-boot-overlay-out' : ''
      }`}
    >
      <div className="absolute inset-x-0 top-1/2 -mt-[88px] flex flex-col items-center px-8">
        <Lockup
          tagline={ready ? t('boot.tagline') : ''}
          stageClass=""
          ringClass="cc-intro-ring"
          wordmarkClass="cc-intro-rise"
          taglineClass="cc-intro-rise cc-intro-rise-late"
        />
      </div>
    </div>
  );
}
