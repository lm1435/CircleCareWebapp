import { useEffect, useRef, useState, type ReactElement } from 'react';
import { NavLink, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { StoreBadges } from '@/components/layout/StoreBadges';
import { AddMenu, type AddMenuType } from '@/components/layout/AddMenu';
import { Button, Eyebrow, Icon, Sheet, Text, type IconName } from '@/components/ui';
import { tipTargetProps } from '@/tips/targets';
import { trackActionTap, trackSidebarTap } from '@/lib/navTracking';
import type { TipTargetId } from '@/tips/guides';

/**
 * ONE active treatment for every item (owner 2026-11-07, "one accent"): a neutral fill with ink
 * text, never a per-section dusk/clay/terracotta tint. The icon stays its outline glyph whether
 * active or not, so the rail has a single icon weight.
 */
const ACTIVE = 'bg-bg-2 text-ink';

const LINK_BASE =
  'flex min-h-[44px] items-center gap-3 rounded-full px-4 py-2 text-md font-medium no-underline transition-colors duration-fast';
const LINK_INACTIVE = 'text-ink-2 hover:bg-bg-2 hover:text-ink';

interface NavItem {
  /** Path segment appended to `/circles/:id` — empty string is the index route. */
  segment: string;
  labelKey: string;
  icon: IconName;
  /** The menu-bar tip that points at this item (Care and Health point at their first item). */
  tip?: TipTargetId;
}

// Tips: the Care GROUP is deliberately NOT the `care_tabs` target. On a wide screen the sidebar already lists Calendar,
// Medications, Tasks and Notes, and the person is on one of them, so a tip saying "Calendar, Meds, Tasks, Notes: tap to
// switch" points at nothing new (owner 1.4.4). `care_tabs` is only the in-page switcher (SectionTabs, below xl), where
// it is the only way between those pages; with no target drawn here the Care guide drops that tip and counts one less.
interface NavGroup {
  /** `common` key for the eyebrow, or `null` for the unlabelled middle group. */
  labelKey: string | null;
  items: NavItem[];
}

/** Mobile's nav pill, grouped (spec §5.2). */
const GROUPS: readonly NavGroup[] = [
  {
    labelKey: 'nav.home',
    items: [
      {
        segment: '',
        labelKey: 'nav.home',
        icon: 'today-outline',
      },
    ],
  },
  {
    labelKey: 'nav.careShort',
    items: [
      {
        segment: 'calendar',
        labelKey: 'nav.calendar',
        icon: 'calendar-outline',
        tip: 'tab_care',
      },
      { segment: 'meds', labelKey: 'nav.meds', icon: 'medkit-outline' },
      {
        segment: 'tasks',
        labelKey: 'nav.tasks',
        icon: 'checkbox-outline',
      },
      {
        segment: 'notes',
        labelKey: 'nav.notes',
        icon: 'document-text-outline',
      },
    ],
  },
  {
    labelKey: 'nav.healthShort',
    items: [
      {
        segment: 'emergency',
        labelKey: 'nav.emergency',
        icon: 'medical-outline',
        tip: 'tab_health',
      },
      {
        segment: 'documents',
        labelKey: 'nav.documents',
        icon: 'document-text-outline',
      },
    ],
  },
  {
    labelKey: null,
    items: [
      { segment: 'activity', labelKey: 'nav.activity', icon: 'pulse-outline' },
      { segment: 'vitals', labelKey: 'nav.vitals', icon: 'heart-outline' },
      {
        segment: 'members',
        labelKey: 'nav.members',
        icon: 'people-outline',
      },
      {
        segment: 'settings',
        labelKey: 'nav.settings',
        icon: 'settings-outline',
      },
    ],
  },
];

export interface SidebarProps {
  /** Static left column, hidden below xl (1024px) — the only layout AppLayout renders. */
  variant?: 'desktop';
  /** Called when a nav link is activated. */
  onNavigate?: () => void;
  /** Opens the AI assistant modal (mounted by AppLayout). */
  onOpenAssistant?: () => void;
  /** Access pending OR resolved-hidden: the entry renders dimmed + inert (nav parity). */
  assistantDisabled?: boolean;
  /** Why it is disabled: `pending` (access still resolving) lets the tips guide wait for it. */
  assistantState?: 'allowed' | 'pending' | 'hidden';
  /** Opens a create flow (modal mounted by AppLayout). When omitted, New is hidden. */
  onCreate?: (kind: AddMenuType) => void;
  /** Requester can create calendar/med/task/note items (editable circle). */
  canCreate?: boolean;
}

const DESKTOP_CLASS =
  // Sticky under the (sticky, 60px) header, exactly one viewport tall, with
  // its own scroll: the rail stays put while <main> scrolls, so the AI entry
  // and the store badges at its foot are reachable from anywhere on a long
  // page without scrolling the page back up. `self-start` keeps the grid from
  // stretching it to the row (a stretched sticky child never sticks); the
  // fixed height keeps its right-hand rule running the full window and lets
  // a rail taller than the window scroll inside itself.
  'hidden xl:flex w-[272px] shrink-0 flex-col gap-6 border-r border-line bg-bg p-4 xl:sticky xl:top-[60px] xl:self-start xl:h-[calc(100vh-60px)] xl:overflow-y-auto';

export function Sidebar({
  onNavigate,
  onOpenAssistant,
  assistantDisabled = false,
  assistantState,
  onCreate,
  canCreate = false,
}: SidebarProps = {}): ReactElement {
  const { t } = useTranslation('common');
  const { circleId } = useParams<{ circleId: string }>();
  // A doctor's Visits & notes page (`/providers/:id`) belongs to Medical Info:
  // that item stays lit while it is open. So does the Report for the doctor page (a health document).
  const { pathname } = useLocation();
  const onDoctorVisits = /\/providers\/[^/]+/.test(pathname) || /\/report\/?$/.test(pathname);
  const [addOpen, setAddOpen] = useState(false);
  // A circle change (browser back/forward) closes the type menu: the create
  // flow belongs to the circle it was opened in (AppLayout's `createFor`).
  useEffect(() => {
    setAddOpen(false);
  }, [circleId]);
  /** The New button's box — the AddMenu pill is fixed off its measured rect. */
  const addAnchorRef = useRef<HTMLDivElement>(null);
  const base = `/circles/${circleId}`;

  return (
    <aside className={DESKTOP_CLASS}>
      {onCreate && (
        // The AddMenu's `sidebar` anchor: the pill is portalled to <body> and
        // fixed off this box's right edge. It cannot live inside the rail —
        // the rail's `overflow-y-auto` clips it and its `sticky` stacking
        // context puts the scrim under the header (see AddMenu).
        <div ref={addAnchorRef}>
          <Button
            variant="primary"
            fullWidth
            leftIcon={<Icon name="add-outline" size="row" />}
            aria-haspopup="menu"
            aria-expanded={addOpen}
            aria-disabled={!canCreate}
            disabled={!canCreate}
            {...tipTargetProps('tab_new')}
            onClick={() => {
              if (!addOpen) trackActionTap('new', pathname);
              setAddOpen((prev) => !prev);
            }}
            offlineKind="change"
          >
            {t('nav.new')}
          </Button>
          <AddMenu
            anchor="sidebar"
            anchorRef={addAnchorRef}
            open={addOpen}
            canCreate={canCreate}
            onClose={() => setAddOpen(false)}
            onSelect={(kind: AddMenuType) => onCreate(kind)}
          />
        </div>
      )}

      <nav aria-label={t('nav.label')} className="flex flex-col">
        {GROUPS.map((group) => {
          const label = group.labelKey ? t(group.labelKey) : undefined;
          return (
            <div key={group.labelKey ?? 'more'}>
              {label && (
                <Eyebrow as="p" className="px-4 pb-1 pt-4">
                  {label}
                </Eyebrow>
              )}
              <ul
                aria-label={label}
                className={`m-0 flex list-none flex-col gap-1 p-0 ${label ? '' : 'pt-4'}`}
              >
                {group.items.map((item) => (
                  <li key={item.segment || 'index'}>
                    <NavLink
                      to={item.segment ? `${base}/${item.segment}` : base}
                      end={item.segment === ''}
                      {...(item.tip ? tipTargetProps(item.tip) : {})}
                      onClick={() => {
                        trackSidebarTap(item.segment, pathname);
                        onNavigate?.();
                      }}
                      className={({ isActive }) =>
                        `${LINK_BASE} ${
                          isActive || (item.segment === 'emergency' && onDoctorVisits)
                            ? ACTIVE
                            : LINK_INACTIVE
                        }`
                      }
                    >
                      <>
                        <Icon name={item.icon} size="row" />
                        {t(item.labelKey)}
                      </>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}

        {onOpenAssistant && (
          <div>
            <Eyebrow as="p" className="px-4 pb-1 pt-4">
              {t('nav.aiShort')}
            </Eyebrow>
            <ul aria-label={t('nav.aiShort')} className="m-0 flex list-none flex-col gap-1 p-0">
              <li>
                <button
                  type="button"
                  disabled={assistantDisabled}
                  aria-disabled={assistantDisabled}
                  data-ai-state={assistantState}
                  {...tipTargetProps('tab_ask')}
                  onClick={() => {
                    if (assistantDisabled) return;
                    trackActionTap('ask', pathname);
                    onOpenAssistant();
                    onNavigate?.();
                  }}
                  // One accent (owner 2026-11-07): the inactive nav colour, never coral.
                  className={`${LINK_BASE} w-full border-0 bg-transparent text-left ${
                    assistantDisabled ? 'text-ink-2 opacity-50' : LINK_INACTIVE
                  }`}
                >
                  <Icon name="sparkles-outline" size="row" />
                  {t('nav.assistant')}
                </button>
              </li>
            </ul>
          </div>
        )}
      </nav>

      {/* Promotional download card — styled like a heading but intentionally NOT
          an <h*>: the sidebar (<aside>) precedes <main> in the DOM, so a heading
          here would be the document's first heading (an h2 before the page's h1),
          tripping WCAG 1.3.1 heading-order. It's chrome in a complementary
          landmark, not a content section, so a styled <p> is the correct element. */}
      <Sheet padding="sm">
        <Text variant="h3" as="p">
          {t('downloadApp.title')}
        </Text>
        <Text variant="caption" className="mb-3 mt-1">
          {t('downloadApp.subtitle')}
        </Text>
        <StoreBadges layout="stack" />
      </Sheet>
    </aside>
  );
}
