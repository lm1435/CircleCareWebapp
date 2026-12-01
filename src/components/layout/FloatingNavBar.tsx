import { useEffect, type ReactElement } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Icon, type IconName } from '@/components/ui';
import type { AiNavState } from '@/lib/aiAccess';
import { useIsOffline } from '@/hooks/useIsOffline';
import { useKeyboardOpen } from '@/hooks/useKeyboardOpen';
import { blockOfflineWrite, offlineDisabledProps } from '@/lib/offlineWrite';
import { tipTargetProps } from '@/tips/targets';
import { trackActionTap, trackMainTap } from '@/lib/navTracking';
import type { TipTargetId } from '@/tips/guides';

/**
 * Mobile `FLOATING_NAVBAR_HEIGHT` (64 phone / 72 tablet). Published to the
 * document as `--nav-h` so `<main>`'s bottom padding and the AddMenu's `bottom`
 * offset both read ONE number — mobile's `useNavBarBottomPadding` invariant:
 * if the bar's height and the reservation ever disagree, the last row of every
 * list slides under the pill.
 */
const NAV_HEIGHT_PHONE = '64px';
const NAV_HEIGHT_TABLET = '72px';
/** Mobile's `isTablet` boundary for the bar's height (spec §4.5). */
const TABLET_QUERY = '(min-width: 600px)';

/** Sections that light the CARE cell (spec §5.3 — mobile's Care top tabs). */
const CARE_SECTIONS = ['calendar', 'meds', 'tasks', 'notes'];
/** Sections that light the HEALTH cell (Emergency · Documents). */
// `providers` = a doctor's Visits & notes page, reached from Medical Info.
const HEALTH_SECTIONS = ['emergency', 'documents', 'providers', 'report'];

/** `/circles/:id/:section` → `section`, or '' for the overview index route. */
function sectionOf(pathname: string): string {
  return pathname.split('/').filter(Boolean)[2] ?? '';
}

const PILL =
  'fixed inset-x-5 bottom-[var(--nav-inset)] z-30 flex h-16 items-center ' +
  'rounded-full border-[1.5px] border-nav-pill-line bg-nav-pill px-2 ' +
  // Reflow (WCAG 1.4.10): at 320px the five German labels (HEUTE PFLEGE NEU GESUNDHEIT FRAGEN) are
  // wider than the pill, and the last cell painted past the viewport. Below 360px the pill takes
  // narrower side margins and inner padding; LABEL drops most of its tracking.
  'max-[359px]:inset-x-3 max-[359px]:px-1 ' +
  'shadow-xl backdrop-blur-[12px] min-[600px]:h-[72px] xl:hidden ' +
  // Fixed, so showing and hiding never moves anything else. Hidden = slid down and faded, then `invisible`
  // (out of the Tab order and the accessibility tree) once the slide ends; no motion under reduced motion.
  'transition-[transform,opacity,visibility] duration-fast ease-out motion-reduce:transition-none';

/** On-screen keyboard up (touch only): the pill steps out of the way of the form. */
const PILL_HIDDEN = 'pointer-events-none invisible translate-y-4 opacity-0';

/** Mobile `styles.tabItem`: flex 1, centred column, 44 min, 2px gap. */
const CELL =
  'flex flex-1 flex-col items-center justify-center gap-0.5 min-h-[44px] py-1 relative no-underline';

/** Mobile `styles.tabLabel`: 12/400 uppercase, tracking 1.2, 2px above. */
const LABEL = 'mt-0.5 text-xs uppercase tracking-[1.2px] max-[359px]:tracking-[0.2px]';

/** Mobile `styles.activeDot`: a 4×4 ink disc pinned to the cell's top edge. */
const ACTIVE_DOT = 'absolute top-0 h-1 w-1 rounded-full bg-ink';

interface TabCellProps {
  to: string;
  active: boolean;
  icon: IconName;
  iconActive: IconName;
  label: string;
  tip?: TipTargetId;
  /** The person clicked this cell (never fired by a route change). */
  onTap?: () => void;
}

function TabCell({ to, active, icon, iconActive, label, tip, onTap }: TabCellProps): ReactElement {
  return (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      className={CELL}
      onClick={onTap}
      {...(tip ? tipTargetProps(tip) : {})}
    >
      {active && <span aria-hidden="true" className={ACTIVE_DOT} />}
      <Icon name={active ? iconActive : icon} size="chrome" />
      <span className={`${LABEL} ${active ? 'text-ink' : 'text-ink-2'}`}>{label}</span>
    </Link>
  );
}

export interface FloatingNavBarProps {
  circleId: string;
  /** Read-only members cannot create; NEW stays visible but inert (mobile parity). */
  canCreate?: boolean;
  /** AddMenu visibility — drives `aria-expanded` and the "+" 45° rotation. */
  addOpen: boolean;
  onToggleAdd: () => void;
  /** AIChatModal visibility — the AI cell reads as active while it is up. */
  assistantOpen?: boolean;
  onOpenAssistant: () => void;
  /**
   * The AI cell's state (`resolveAiNav`, src/lib/aiAccess.ts). The cell is ALWAYS
   * rendered (mobile parity: five cells, never absent):
   *  - 'allowed': live.
   *  - 'pending' (access still resolving) and 'hidden' (resolved: no access):
   *    the SAME dimmed, inert cell — `disabled` + `aria-disabled`, same box and
   *    same accessible name as live. No paywall, no "ask the owner" copy, no
   *    handler: a member is never sold (or pointed at) a door that is not theirs
   *    to open. `data-ai-state` keeps the two apart for tests only.
   * Defaults 'hidden': a gate that has not been told anything fails closed
   * (inert, not absent).
   */
  assistantAccess?: AiNavState;
}

/**
 * The bottom nav pill (spec §4.5 "FloatingNavBar"; mobile `FloatingNavBar`).
 *
 * Five cells: HOME · CARE · NEW · HEALTH · AI. HOME/CARE/HEALTH are routes;
 * NEW toggles the AddMenu and AI opens the assistant modal, so both are
 * buttons, not links. Rendered below 1024px only — the sidebar owns navigation
 * from `xl` up.
 *
 * NEW is content-sized (mobile's `createBtn` has no `flex: 1`), so the four tab
 * cells split what is left, four ways — the same geometry mobile measures its
 * label widths against.
 */
export function FloatingNavBar({
  circleId,
  canCreate = false,
  addOpen,
  onToggleAdd,
  assistantOpen = false,
  onOpenAssistant,
  assistantAccess = 'hidden',
}: FloatingNavBarProps): ReactElement {
  const { t } = useTranslation('common');
  const { pathname } = useLocation();
  const section = sectionOf(pathname);
  const base = `/circles/${circleId}`;
  const offline = useIsOffline();
  // Anything but 'allowed' is the same dimmed, non-interactive cell.
  const inert = assistantAccess !== 'allowed';
  // The phone keyboard is up: hide the pill so it cannot float over the field being typed in.
  const keyboardUp = useKeyboardOpen();

  // Publish the bar's height so <main> can reserve it. jsdom ships no
  // `matchMedia`, so the phone height is the fallback rather than a crash.
  useEffect(() => {
    const root = document.documentElement;
    const apply = (): void => {
      const tablet =
        typeof window.matchMedia === 'function' && window.matchMedia(TABLET_QUERY).matches;
      root.style.setProperty('--nav-h', tablet ? NAV_HEIGHT_TABLET : NAV_HEIGHT_PHONE);
    };
    apply();
    window.addEventListener('resize', apply);
    return () => {
      window.removeEventListener('resize', apply);
      root.style.removeProperty('--nav-h');
    };
  }, []);

  return (
    <nav
      aria-label={t('nav.label')}
      data-testid="floating-nav"
      data-app-chrome
      className={keyboardUp ? `${PILL} ${PILL_HIDDEN}` : PILL}
      data-keyboard-hidden={keyboardUp ? 'true' : undefined}
      aria-hidden={keyboardUp ? true : undefined}
      // `inert` takes the subtree out of focus order and the a11y tree; React 18 has no typed prop for it.
      {...(keyboardUp ? ({ inert: '' } as Record<string, string>) : {})}
    >
      <TabCell
        to={base}
        active={section === ''}
        icon="today-outline"
        iconActive="today"
        label={t('nav.home')}
        onTap={() => trackMainTap('today', pathname)}
      />
      <TabCell
        to={`${base}/calendar`}
        active={CARE_SECTIONS.includes(section)}
        icon="clipboard-outline"
        iconActive="clipboard"
        label={t('nav.careShort')}
        tip="tab_care"
        onTap={() => trackMainTap('care', pathname)}
      />

      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={addOpen}
        aria-disabled={!canCreate}
        disabled={!canCreate}
        {...tipTargetProps('tab_new')}
        // Offline: the menu does not open; a press explains (lib/offlineWrite.ts).
        onClick={() => {
          if (!addOpen && blockOfflineWrite('change')) return;
          if (!addOpen) trackActionTap('new', pathname);
          onToggleAdd();
        }}
        {...offlineDisabledProps(offline && canCreate)}
        className={`flex min-w-[52px] flex-col items-center justify-center gap-0.5 min-h-[44px] px-2 py-1 text-ink${
          canCreate ? '' : ' opacity-50'
        }`}
      >
        <Icon
          name="add-outline"
          size="fab"
          className={`transition-transform duration-normal ease-spring motion-reduce:transition-none ${
            addOpen ? 'rotate-45' : ''
          }`.trim()}
        />
        <span className={LABEL}>{t('nav.new')}</span>
      </button>

      <TabCell
        to={`${base}/emergency`}
        active={HEALTH_SECTIONS.includes(section)}
        icon="medical-outline"
        iconActive="medical"
        label={t('nav.healthShort')}
        tip="tab_health"
        onTap={() => trackMainTap('health', pathname)}
      />

      {/* The assistant is a modal, not a route, so it can never be the router's
          active match — its "active" state is the modal being open. The sparkle
          is the plain nav ink like every other cell (one accent, owner 2026-11-07:
          the coral mark was decoration).

          Dimmed + inert (never absent) when the viewer has no AI access or access
          is still resolving — see `assistantAccess` above. */}
      <button
        type="button"
        onClick={
          inert
            ? undefined
            : () => {
                trackActionTap('ask', pathname);
                onOpenAssistant();
              }
        }
        aria-expanded={assistantOpen}
        aria-disabled={inert}
        disabled={inert}
        data-ai-state={assistantAccess}
        {...tipTargetProps('tab_ask')}
        className={`${CELL}${inert ? ' opacity-50' : ''}`}
      >
        {assistantOpen && <span aria-hidden="true" className={ACTIVE_DOT} />}
        <Icon
          name={assistantOpen ? 'sparkles' : 'sparkles-outline'}
          size="chrome"
          className={inert ? 'text-ink-2' : undefined}
        />
        <span className={`${LABEL} ${assistantOpen ? 'text-ink' : 'text-ink-2'}`}>
          {t('nav.aiShort')}
        </span>
      </button>
    </nav>
  );
}
