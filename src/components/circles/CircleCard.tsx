import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Avatar, Card, Icon, Skeleton, Text, type IconName } from '@/components/ui';
import type { Circle } from '@/api/circles';
import { useMedicationTodaySummary } from '@/hooks/useMedConfirmation';
import { useLatestActivity } from '@/hooks/useActivityFeed';
import { isNoteMissing } from '@/components/activity/activityVisibility';
import { useHourCycle } from '@/hooks/useHourCycle';
import { getActivityIcon } from '@/components/activity/ActivityIcon';
import { renderActivityDescription } from '@/components/activity/activityTranslation';
import { formatRelativeTime } from '@/components/activity/activityFormat';
import { Analytics } from '@/lib/analytics';
import { circleInboxPath, type InboxLocationState } from '@/lib/notificationsInbox';

export interface CircleCardProps {
  circle: Circle;
  /** 1-based place in the picker list, for `circle_selected` (omitted: not fired). */
  position?: number;
  /** Size of the picker list, for `circle_selected`. */
  circleCount?: number;
  /**
   * Unread notifications for this circle (inbox `by_circle`). > 0 shows the
   * "N new" count control; 0 / undefined shows nothing.
   */
  unreadCount?: number;
}

// NARROW CARDS: `@max-[22.5rem]:` below. The count switches from a top-right
// pill to a full-width bar UNDER the card when the CARD (its <li>, a size
// container) is narrower than 22.5rem: 320px viewports, 200% zoom, large text.
// rem, so a bigger text size switches sooner.

type RoleKey = 'owner' | 'manager' | 'caregiver' | 'careRecipient';

// Soft status-dot tint on the avatar, by role (mirrors mobile's accent dot).
// Care-recipient identity uses coral (warmth/identity), never terracotta
// (reserved for danger/alarm — see the overdue alert badge below).
const roleDotClass: Record<RoleKey, string> = {
  owner: 'bg-moss',
  manager: 'bg-dusk',
  careRecipient: 'bg-coral',
  caregiver: 'bg-dusk',
};

// Mirrors mobile's ownerBadgeSmall / careRecipientBadgeSmall / memberBadgeSmall
// (CircleListScreen.tsx) — same rounded-sm / px-2 / py-0.5 shape, one bg/text
// pair per role.
const roleBadgeClass: Record<RoleKey, string> = {
  owner: 'rounded-sm bg-moss-wash px-2 py-0.5 text-xs font-semibold text-moss-deep',
  // Manager: exactly the owner's pair (owner decision 2026-10-18: both role
  // badges share one style; the label tells them apart). Mobile parity:
  // CircleListScreen gives owner and manager the same pill colours.
  manager: 'rounded-sm bg-moss-wash px-2 py-0.5 text-xs font-semibold text-moss-deep',
  careRecipient: 'rounded-sm bg-clay-soft px-2 py-0.5 text-xs font-semibold text-clay-deep',
  caregiver: 'rounded-sm bg-bg-2 px-2 py-0.5 text-xs font-semibold text-ink-2',
};

function getRoleKey(circle: Circle): RoleKey {
  if (circle.is_care_recipient) return 'careRecipient';
  if (circle.role === 'owner') return 'owner';
  return circle.role === 'manager' ? 'manager' : 'caregiver';
}

/**
 * The action types the status line REFUSES to report.
 *
 * Practically every circle has a `circle_created` row, and it is the OLDEST
 * one there is — so for a circle where nothing has happened since, "Created
 * Care Circle for Rose · 3w ago" is what the card would say forever. That is
 * a worse line than admitting nothing has been tracked yet: it names an act
 * of setup as if it were care, and it never changes. Skipping it lets the
 * card fall through to the honest empty line instead.
 */
const NON_ACTIVITY_TYPES = new Set(['circle_created']);

/**
 * Circle picker card (spec §6.2, mobile parity with CircleListScreen's compact
 * card — the picker only ever renders when there are 2+ circles, since a
 * single circle auto-skips straight to its overview, so the richer "hero"
 * card mobile shows for exactly one circle has no web equivalent here).
 *
 * The whole card is a link to the circle's overview. Non-restricted circles
 * get a STATUS row (mirrors mobile's `statusRow`/`statusText`) with the role
 * badge (owner / care recipient / caregiver) on its right, and, when today's
 * medications are overdue, a small alert badge on the avatar (mirrors mobile's
 * MedicationAlertIndicator — shown even on the compact card). Restricted
 * circles (`read_only` / `view_only`) show their access badge next to the name
 * instead, skip BOTH fetches entirely, and are visually subdued.
 */
export function CircleCard({
  circle,
  position,
  circleCount,
  unreadCount,
}: CircleCardProps): ReactElement {
  const { t } = useTranslation('members');
  const { t: tCommon } = useTranslation('common');
  const unread = unreadCount && unreadCount > 0 ? Math.floor(unreadCount) : 0;
  const countLabel = unread > 0 ? tCommon('inbox.countNew', { count: unread }) : '';
  // A SECOND, SEPARATELY BOUND `t`, not a `useTranslation(['members',
  // 'activity'])` array. The activity renderers below are handed a `t` and
  // call it with bare keys (`phrases.completedTask`, `time.daysAgo`) that live
  // in `activity`; a `t` bound to a namespace ARRAY resolves those against the
  // FIRST namespace only and returns the raw key string on a miss, which put
  // "phrases.completedTask Groceries · time.daysAgo" on the card. Same shape
  // ActivityItem/LatestHero use.
  const { t: tActivity } = useTranslation('activity');
  const hourCycle = useHourCycle();

  const isReadOnly = Boolean(circle.read_only);
  const isViewOnly = circle.view_only;
  const restricted = isReadOnly || isViewOnly;
  const roleKey = getRoleKey(circle);

  // Only fetch meds for circles the user can actually act on (passing undefined
  // disables the query — see useMedicationTodaySummary's `enabled`).
  const { data: summary, isPending: medsPending } = useMedicationTodaySummary(
    restricted ? undefined : circle.id
  );
  // Same gate, same reason: a restricted card renders no status row at all, so
  // it must not pay for either request. `useLatestActivity` is the 3-row
  // useQuery twin of the feed's useInfiniteQuery — see the hook's own comment
  // for why the page-of-30 hook is the wrong tool on a card.
  const { data: latest, isPending: activityPending } = useLatestActivity(
    restricted ? undefined : circle.id
  );
  const overdueCount = summary ? Math.max(summary.overdue, summary.not_marked_total) : 0;
  const hasOverdueAlert = !restricted && overdueCount > 0;

  // Mirrors mobile's MedicationSnapshotRow precedence for the medication case:
  // all taken → still some left (including overdue — the small avatar badge
  // above already carries that distinction, so the row's own icon/tone stays
  // plain). Null when there is nothing scheduled today, which HANDS THE STATUS
  // LINE OVER to the activity branch below.
  const allTaken = summary ? summary.total_today > 0 && summary.taken >= summary.total_today : false;
  const medRowLabel =
    summary && summary.total_today > 0
      ? allTaken
        ? t('med.allTaken')
        : t('med.takenToday', { taken: summary.taken, total: summary.total_today })
      : null;

  /**
   * THE STATUS LINE, in precedence order: today's medications → the circle's
   * most recent real activity → "nothing tracked yet".
   *
   * This row used to be medication-only, so 57% of paying circles — the ones
   * with no medications at all — read "No medications today" on every visit
   * forever. That is a dead end dressed as a status: it reports the absence of
   * a feature the household does not use, and there is nothing the card can
   * ever say instead. The activity line replaces it with what the circle
   * actually did.
   */
  const recentActivity =
    latest?.activities.find(
      // A note row whose note is gone (`note_missing`) is hidden from the feed,
      // so it must not headline the card either. Mirrors mobile's CircleListScreen.
      (entry) => !NON_ACTIVITY_TYPES.has(entry.action_type) && !isNoteMissing(entry)
    ) ?? null;
  const activityLabel = recentActivity
    ? `${renderActivityDescription(recentActivity, tActivity, {
        hourCycle,
        // NULL, DELIBERATELY. `timezone` is the CARE RECIPIENT's zone, and
        // GET /circles (this card's only source) does not return one — it
        // lives on GET /circles/:id, which is one extra request PER CARD.
        // renderActivityDescription's case 4 handles null by rendering the
        // server-written description through the legacy phrase translator:
        // still localized, just less specific than the parameterized form.
        // That is the documented trade, and it is the right one here rather
        // than labelling a time with a guessed zone (or paying N requests on
        // a picker for one line of copy).
        timezone: null,
      })} · ${formatRelativeTime(recentActivity.created_at, tActivity)}`
    : null;

  // Hold the Skeleton until whichever query owns the line has answered —
  // otherwise a card flashes "Nothing tracked yet" for one frame before its
  // real activity lands, which reads as a bug about the user's own data.
  const statusPending =
    (medsPending && !summary) || (medRowLabel === null && activityPending && !latest);
  const statusLabel = statusPending
    ? null
    : (medRowLabel ?? activityLabel ?? t('med.nothingTrackedYet'));
  const statusIcon: IconName = medRowLabel
    ? allTaken
      ? 'checkmark-circle'
      : 'medkit-outline'
    : recentActivity
      ? getActivityIcon(recentActivity.action_type)
      : 'ellipse-outline';

  // Care-first subtitle. Restricted access copy takes precedence, then the
  // care-recipient "people helping" phrasing, else "caring for {recipient}".
  const subtitle = isReadOnly
    ? circle.role === 'owner'
      ? t('access.readOnlyOwnerSubtitle')
      : t('access.readOnlyMemberSubtitle')
    : isViewOnly
      ? t('access.viewOnlySubtitle')
      : circle.is_care_recipient
        ? t('picker.personHelping', { count: circle.member_count })
        : t('picker.caringWith', { count: circle.member_count });

  // The whole card is ONE link, and `aria-label` REPLACES its accessible name
  // wholesale — a screen reader landing on it via Tab announces only this
  // string, never the visible descendant text (the name, the status row, the
  // access badge). So everything a sighted user reads on the card has to be
  // composed into `cardLabel` by hand; nothing here is "extra".
  //
  // It therefore reads `statusLabel`, NOT the medication line: whichever of the
  // three branches owns the row is what a sighted user sees, so it is what the
  // label has to say. Wiring it to the med line alone is how this label went
  // stale the first time.
  //
  // The role status dot and the overdue alert badge are ALSO color-only +
  // aria-hidden (WCAG SC 1.1.1 / 1.4.1) — when overdue, `picker.openWithRoleOverdue`
  // already folds a full taken/total/overdue sentence in, so that branch is
  // self-contained (it describes the alert badge, which is the salient fact on
  // an overdue card); the plain branch appends whichever single line the card
  // itself shows below the name (the access badge's word when restricted,
  // else the status line) with a comma, mirroring how the visible card
  // reads top to bottom.
  const roleLabel = t(`roles.${roleKey}`);
  const restrictedLabel = isReadOnly
    ? t('access.readOnly')
    : isViewOnly
      ? t('access.viewOnly')
      : null;
  const cardLabel = hasOverdueAlert
    ? t('picker.openWithRoleOverdue', {
        name: circle.name,
        role: roleLabel,
        status: t('med.takenOverdue', {
          taken: summary?.taken ?? 0,
          total: summary?.total_today ?? 0,
          overdue: overdueCount,
        }),
      })
    : [
        t('picker.openWithRole', { name: circle.name, role: roleLabel }),
        restricted ? restrictedLabel : statusLabel,
      ]
        .filter(Boolean)
        .join(', ');

  return (
    // `@container`: the count control's pill/bar switch is sized by the CARD, not
    // the viewport (two columns at 200% zoom are as narrow as one at 320px).
    // `relative`: the pill is positioned over the card's name row.
    <li className="@container relative list-none">
      <Link
        to={`/circles/${circle.id}`}
        aria-label={cardLabel}
        onClick={() => {
          if (position !== undefined && circleCount !== undefined) {
            Analytics.circleSelected({ position, circleCount, source: 'circle_list' });
          }
          Analytics.circleViewed(circle.id);
        }}
        data-restricted={restricted || undefined}
        className="block rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-moss-deep"
      >
        <Card
          variant="elevated"
          padding="none"
          className={
            restricted
              ? 'border-[1.5px] border-dashed border-line-2 bg-bg!'
              : 'border-[1.5px] border-line-2'
          }
        >
          {/* No `opacity-70` on this body (WCAG 1.4.3): it dimmed the card's
              text to 3.94:1 and the "Read-only" badge to 2.96:1. The muted
              look now comes from the dashed border + paper ground above and
              a grayscale avatar (luminance, hence its initials' contrast, kept). */}
          <div className="p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div className={`relative shrink-0${restricted ? ' grayscale' : ''}`}>
                  <Avatar
                    size="md"
                    bordered
                    name={circle.recipient_name}
                    photoUrl={circle.recipient_photo_url}
                    colorKey={circle.recipient_avatar_color ?? null}
                  />
                  {/* Role status dot — neutral `bg-bg-3` when restricted (the
                      role itself stops being the salient fact once access is
                      capped), the role's own tint otherwise. */}
                  <span
                    aria-hidden="true"
                    className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full ring-2 ring-cream ${restricted ? 'bg-bg-3' : roleDotClass[roleKey]}`}
                  />
                  {/* Overdue alert badge — solid deep-terracotta disc with a bold
                      "!" (the badge IS the alert, so no separate icon glyph). */}
                  {hasOverdueAlert && (
                    <span
                      aria-hidden="true"
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-cream bg-terracotta-deep text-xs font-bold text-cream shadow-sm"
                    >
                      !
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="m-0 line-clamp-2 break-words text-md font-semibold text-ink">
                      {circle.name}
                    </p>
                    {restricted &&
                      (isReadOnly ? (
                        <span className="inline-flex items-center gap-0.5 rounded-sm bg-dusk-soft px-2 py-0.5 text-xs font-semibold text-dusk">
                          <Icon name="lock-closed-outline" size={12} />
                          {t('access.readOnly')}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 rounded-sm bg-bg-2 px-2 py-0.5 text-xs font-semibold text-ink-2">
                          <Icon name="eye-outline" size={12} />
                          {t('access.viewOnly')}
                        </span>
                      ))}
                  </div>
                  <Text variant="caption" className="mt-0.5 truncate">
                    {subtitle}
                  </Text>
                </div>
              </div>

              {/* Space reserved for the count pill, which sits over this spot but is
                  its OWN control (a sibling of this link, below): an invisible,
                  aria-hidden copy of it keeps the name from ever running under it. */}
              {unread > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="circle-unread-spacer"
                  className="invisible inline-flex h-11 shrink-0 items-center self-start @max-[22.5rem]:hidden"
                >
                  <CountPillFace label={countLabel} />
                </span>
              )}

              <Icon name="chevron-forward" size="inline" className="shrink-0 text-ink-3" />
            </div>

            {/* Status row (mobile's MedicationSnapshotRow, widened past meds)
                — only for circles the user can act on; restricted cards never
                fetch anything at all. */}
            {!restricted && (
              <div className="mt-3 flex items-center justify-between gap-3 border-t border-line-2 pt-3">
                <span className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
                  {statusPending ? (
                    <Skeleton className="h-4 w-32" />
                  ) : (
                    <>
                      <Icon
                        name={statusIcon}
                        size="inline"
                        className={`shrink-0 ${allTaken ? 'text-moss' : 'text-ink-3'}`}
                      />
                      {/* The medication line is short and fixed-shape, so it
                          stays a bare text node (no wrapper). An activity
                          description is arbitrary length — "Confirmed
                          Medication: Hydrochlorothiazide 12.5mg" — and would
                          wrap the card to three lines, so that branch gets a
                          truncating span. */}
                      {medRowLabel ?? <span className="truncate">{statusLabel}</span>}
                    </>
                  )}
                </span>
                <span className={`${roleBadgeClass[roleKey]} shrink-0`}>{roleLabel}</span>
              </div>
            )}
          </div>
        </Card>
      </Link>

      {/* The unread count: a SEPARATE link to this circle's notifications, never
          nested inside the card link (nested interactive content, and the card's
          aria-label would swallow it). Wide: a pill over the card's name row, in
          the space the spacer above reserves (12px padding + 1.5px border, then
          the chevron and its gap). Narrow: a full-width bar under the card. */}
      {unread > 0 && (
        <Link
          to={circleInboxPath(circle.id)}
          state={{ inboxSource: 'circle_list' } satisfies InboxLocationState}
          aria-label={tCommon('inbox.circleUnreadA11y', { name: circle.name, count: unread })}
          data-testid="circle-unread-count"
          className="absolute right-[41.5px] top-[13.5px] z-10 inline-flex h-11 min-w-11 items-center justify-center rounded-full no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-moss-deep @max-[22.5rem]:static @max-[22.5rem]:mt-2 @max-[22.5rem]:flex @max-[22.5rem]:h-auto @max-[22.5rem]:min-h-16 @max-[22.5rem]:w-full @max-[22.5rem]:justify-between @max-[22.5rem]:gap-3 @max-[22.5rem]:rounded-xl @max-[22.5rem]:bg-ink @max-[22.5rem]:px-4 @max-[22.5rem]:py-3 @max-[22.5rem]:text-cream"
        >
          <CountPillFace label={countLabel} />
          <span aria-hidden="true" className="hidden shrink-0 @max-[22.5rem]:inline-flex">
            <Icon name="chevron-forward" size="inline" />
          </span>
        </Link>
      )}
    </li>
  );
}

/** The visible pill: bell + "N new" (dark ink, cream text, like the header bell's count). */
function CountPillFace({ label }: { label: string }): ReactElement {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-ink px-2.5 py-1 text-xs font-bold leading-4 text-cream @max-[22.5rem]:min-w-0 @max-[22.5rem]:gap-2 @max-[22.5rem]:bg-transparent @max-[22.5rem]:p-0 @max-[22.5rem]:text-md @max-[22.5rem]:leading-6">
      <Icon name="notifications-outline" size="inline" />
      <span className="whitespace-nowrap @max-[22.5rem]:whitespace-normal">{label}</span>
    </span>
  );
}
