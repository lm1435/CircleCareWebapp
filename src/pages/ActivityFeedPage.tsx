import { useEffect, useMemo, type ReactElement } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ActivityFeedItem } from '@/api/activityFeed';
import { lastPageAllHidden, visibleActivities } from '@/components/activity/activityVisibility';
import { ActivityItem } from '@/components/activity/ActivityItem';
import { LatestHero } from '@/components/activity/LatestHero';
import { formatDayLabel, getLocalDateKey } from '@/components/activity/activityFormat';
import { Button, Card, StartHere, Icon, Skeleton, Text } from '@/components/ui';
import { PageMasthead } from '@/components/layout/PageMasthead';
import { HOLD, activitySummary } from '@/lib/pageSummaries';
import { useActivityFeed } from '@/hooks/useActivityFeed';
import { useCircle } from '@/hooks/useCircle';
import { useLatestDailyUpdatePath } from '@/hooks/useDailyUpdate';
import { Analytics } from '@/lib/analytics';

// Activity feed page (Task 17, web mobile-parity wave; mirrors mobile's
// ActivityFeedScreen per spec §6.5): read-only feed grouped by viewer-local day
// (Today / Yesterday / date headings) with "Load more" pagination against
// GET /circles/:circleId/activity (limit/offset).

const SKELETON_ROWS = [0, 1, 2, 3, 4, 5];

interface DayGroup {
  date: string; // viewer-local YYYY-MM-DD key
  activities: ActivityFeedItem[];
}

export default function ActivityFeedPage(): ReactElement {
  const { circleId = '' } = useParams<{ circleId: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation(['activity', 'common', 'dailyUpdate']);
  const dailyUpdatePath = useLatestDailyUpdatePath(circleId);
  // `canEdit` gates the empty-state invite CTA — view-only members can't invite.
  //
  // The timezone is null until the circle detail lands; parameterized rows fall
  // back to the server description until it resolves rather than dating
  // themselves in a guessed zone. This page used to re-derive that null itself
  // (`circle ? resolvedTimezone : null`) because `useCircle` reported a
  // hardcoded 'America/New_York' while the query was in flight — the hook now
  // owns it, so the workaround is gone.
  const { canEdit, timezone, circle } = useCircle(circleId);

  const {
    data,
    isLoading,
    isError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useActivityFeed(circleId);

  // Instrumented from day one (the vitals lesson) — ids only, never content.
  useEffect(() => {
    if (circleId) Analytics.activityFeedViewed(circleId);
  }, [circleId]);

  // Rows whose note is gone (`note_missing`) are hidden HERE, at render time —
  // `useActivityFeed` still pages by the raw row count.
  const activities = useMemo(
    () => visibleActivities(data?.pages.flatMap((page) => page.activities) ?? []),
    [data]
  );

  // A page whose rows were ALL hidden renders nothing new (a first page like
  // that would show the empty state with no "Load more"). Move on by itself.
  // Mirrors mobile's ActivityFeedScreen.
  //
  // - `lastPageParam` is a dependency so the effect re-runs for EVERY page that
  //   lands: when a response arrives before the in-flight state renders, the
  //   other flags read the same before and after the hop and the chain stalled
  //   on the skeleton. (Not `pages.length` — `maxPages` pins that at 20.)
  // - Never while a failed next-page fetch stands (`isFetchNextPageError`):
  //   the failure flips isFetchingNextPage true→false and re-fired this effect
  //   nonstop. The error card's Retry is the retry; a successful refetch clears
  //   the error and the chain resumes.
  // - Never while ANY fetch is in flight (`isFetching`), so the resume after
  //   Retry waits for the refetch instead of cancelling it.
  // No "N hops in a row" cap on top: with the raw-offset `getNextPageParam`
  // every hop strictly advances, so the chain ends when the backend says
  // `hasMore: false`; a cap would need its own stalled-feed UI to not strand
  // an all-hidden feed on the skeleton.
  const lastPageHidden = lastPageAllHidden(data?.pages);
  const lastPageParam = data?.pageParams[data.pageParams.length - 1];
  useEffect(() => {
    if (
      lastPageHidden &&
      hasNextPage &&
      !isFetching &&
      !isFetchingNextPage &&
      !isFetchNextPageError
    ) {
      void fetchNextPage();
    }
  }, [
    lastPageHidden,
    lastPageParam,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  ]);
  // Every row fetched so far was hidden and the effect is fetching past them:
  // that is still loading, never the empty state — unless it failed, when the
  // error card (with Retry) is the whole story.
  const showLoading =
    isLoading || (activities.length === 0 && lastPageHidden && !!hasNextPage && !isError);

  // Group by viewer-local day, newest day first (backend returns newest-first).
  const dayGroups = useMemo<DayGroup[]>(() => {
    const byDate: Record<string, ActivityFeedItem[]> = {};
    for (const activity of activities) {
      const key = getLocalDateKey(activity.created_at);
      (byDate[key] ??= []).push(activity);
    }
    return Object.keys(byDate)
      .sort((a, b) => b.localeCompare(a))
      .map((date) => ({ date, activities: byDate[date] }));
  }, [activities]);

  return (
    <section className="mx-auto max-w-5xl pb-8">
      <PageMasthead
        section={t('common:nav.activity')}
        tone="dusk"
        title={t('activity:title')}
        subtitle={isLoading || isError ? HOLD : activitySummary(t, activities, { hasMore: !!hasNextPage })}
      />

      {/* The way back to the daily updates (docs/plans/daily-update.md "Design
          v2 B2"): opens the latest one; hidden while the feature is off for
          this viewer or the viewer is the care recipient. */}
      {dailyUpdatePath ? (
        <div className="px-5 pb-4">
          <Link
            to={dailyUpdatePath}
            data-testid="activity-daily-updates-link"
            className="flex min-h-11 items-center gap-3 border-b border-line-2 py-2.5 no-underline hover:underline underline-offset-2"
          >
            <span className="min-w-0 flex-1 text-md font-semibold leading-6 text-moss-deep">
              {t('dailyUpdate:entry')}
            </span>
            <Icon name="chevron-forward" size="inline" className="text-ink-3" />
          </Link>
        </div>
      ) : null}

      {showLoading && (
        <div role="status" aria-live="polite" className="px-5">
          <span className="sr-only">{t('activity:loading')}</span>
          <Skeleton className="h-6 w-28" />
          <ul className="m-0 mt-2 list-none p-0">
            {SKELETON_ROWS.map((row) => (
              <li key={row} className="flex items-start gap-3 border-b border-line-2 py-4 last:border-b-0">
                <Skeleton className="h-8 w-8 shrink-0" />
                <div className="flex-1">
                  <Skeleton className="h-4 w-2/3 max-w-80" />
                  <Skeleton className="mt-2 h-3 w-1/3 max-w-40" />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isError && (
        <div className="px-5">
          <Card className="text-center">
            <p className="m-0 font-medium text-ink">{t('activity:errorTitle')}</p>
            <p className="m-0 mt-1 text-sm text-ink-3">{t('activity:errorHint')}</p>
            <Button variant="ghost" className="mt-4" onClick={() => void refetch()}>
              {t('common:retry')}
            </Button>
          </Card>
        </div>
      )}

      {!showLoading && !isError && activities.length === 0 && (
        <div className="px-5">
          <StartHere
            testId="activity-start-here"
            surface="activity"
            title={t('common:startHere.activity.title')}
            body={
              circle?.is_self_care || !circle?.recipient_name?.trim()
                ? t('activity:noActivityHintSelf')
                : t('common:startHere.activity.body', { name: circle.recipient_name.trim() })
            }
            viewOnlyBody={
              circle?.is_self_care || !circle?.recipient_name?.trim()
                ? t('activity:noActivityHintSelf')
                : t('common:startHere.activity.viewBody', { name: circle.recipient_name.trim() })
            }
            viewOnly={!canEdit}
            examples={[
              { title: t('common:startHere.activity.exTitle'), meta: t('common:startHere.activity.exMeta'), tone: 'clay' },
            ]}
            cta={{
              label: t('activity:goToCalendar'),
              testId: 'activity-empty-calendar',
              onClick: () => navigate(`/circles/${circleId}/calendar`),
            }}
          />
        </div>
      )}

      {!isLoading && !isError && activities.length > 0 && (
        <>
          <div className="px-5">
            <LatestHero activity={activities[0]!} timezone={timezone} />
          </div>

          {dayGroups.map((group) => (
            <div key={group.date}>
              {/* sectionTitle (24px) at phone width, 18px at desktop density:
                  these repeat per day group, so the feed otherwise stacks
                  dozens of 24px headers (same owner call as the today grid). */}
              <Text variant="sectionTitle" as="h2" className="px-5 pt-7 pb-3 xl:text-base">
                {formatDayLabel(group.date, t)}
              </Text>
              <ul className="m-0 list-none p-0">
                {group.activities.map((activity) => (
                  <ActivityItem key={activity.id} activity={activity} timezone={timezone} />
                ))}
              </ul>
            </div>
          ))}

          <div className="mt-8 px-5 text-center">
            {hasNextPage ? (
              <Button
                variant="ghost"
                onClick={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                aria-busy={isFetchingNextPage}
              >
                {isFetchingNextPage ? t('activity:loadingMore') : t('activity:loadMore')}
              </Button>
            ) : (
              <Text variant="caption" as="p" className="text-center">
                {t('activity:endOfFeed')}
              </Text>
            )}
          </div>
        </>
      )}
    </section>
  );
}
