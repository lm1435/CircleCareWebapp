// React Query key factory — copies mobile's query key structure VERBATIM
// (grep `queryKey` in mobile/src/hooks/*) so cache invalidation logic ports
// 1:1 when write features arrive. Do NOT invent new shapes; if mobile adds a
// key, mirror it here with the same literals and ordering.

export interface CalendarEventsRange {
  start_date: string; // YYYY-MM-DD in care recipient's timezone
  end_date: string; // YYYY-MM-DD in care recipient's timezone
  /** 1.4.6: the Calendar's window also holds a deleted medication's past days (a separate cache entry). */
  include_deleted_past?: 1;
}

export const queryKeys = {
  // Circles
  circles: ['circles'] as const,
  circle: (circleId: string) => ['circles', circleId] as const,
  // Mobile also uses a singular 'circle' root in a few places — kept verbatim.
  circleDetail: (circleId: string) => ['circle', circleId] as const,

  // User / app
  currentUser: ['currentUser'] as const,
  subscriptionStatus: ['subscription-status'] as const,
  // Web Billing offering (RevenueCat purchases-js) — web-only, no mobile twin.
  webOfferings: ['web-offerings'] as const,
  unitPreferences: ['unitPreferences'] as const,
  pushTokens: ['pushTokens'] as const,

  // Notifications inbox (account-level, spans circles)
  inbox: ['inbox'] as const,
  // One circle's slice of the inbox. Shares the `inbox` prefix, so invalidating
  // `inbox` refreshes every scope; its own key keeps a scope from ever showing
  // another scope's cached rows.
  inboxForCircle: (circleId: string) => ['inbox', circleId] as const,
  inboxUnread: ['inboxUnread'] as const,

  // Calendar
  calendarEvents: (circleId: string) => ['calendarEvents', circleId] as const,
  calendarEventsRange: (circleId: string, range: CalendarEventsRange) =>
    ['calendarEvents', circleId, range] as const,
  // Web-only (no mobile twin): GET /events/presence per-type booleans for a
  // window. DELIBERATELY under the `calendarEvents(circleId)` prefix so every
  // event write's prefix invalidation refreshes it — moving it to its own root
  // would leave "Add a medication" on screen after the first one is created.
  calendarEventsPresence: (circleId: string, range: CalendarEventsRange) =>
    ['calendarEvents', circleId, 'presence', range] as const,
  calendarEvent: (circleId: string, eventId: string) =>
    ['calendarEvent', circleId, eventId] as const,

  // Care shifts (docs/plans/care-shifts.md). Their OWN root, not under
  // `calendarEvents`: the Schedule queries must never share a cache entry with
  // a shifts-only response, and `useCachedCircleEvents` (title suggestions)
  // walks every `calendarEvents` entry. Event writes invalidate `shifts` too
  // (`invalidateEventQueries`), so a shift deleted/edited through the generic
  // event hooks refreshes the Shifts view.
  shifts: (circleId: string) => ['shifts', circleId] as const,
  shiftsRange: (circleId: string, range: CalendarEventsRange) =>
    ['shifts', circleId, 'range', range] as const,
  // The badge's own bounded window (today .. today+6 in the recipient's zone).
  openShiftsWindow: (circleId: string, range: CalendarEventsRange) =>
    ['shifts', circleId, 'open', range] as const,

  // Medications
  medicationTodaySummary: (circleId: string) => ['medicationTodaySummary', circleId] as const,
  medicationConfirmations: (circleId: string, params?: Record<string, unknown>) =>
    params === undefined
      ? (['medicationConfirmations', circleId] as const)
      : (['medicationConfirmations', circleId, params] as const),
  medicationAdherence: (circleId: string, eventId: string, days?: number) =>
    ['medicationAdherence', circleId, eventId, days] as const,
  adherenceReport: (circleId: string, period?: string) =>
    period === undefined
      ? (['adherenceReport', circleId] as const)
      : (['adherenceReport', circleId, period] as const),
  weeklyAdherence: (circleId: string) => ['weeklyAdherence', circleId] as const,
  // Daily update (mobile: ['dailyUpdate', circleId, localDate]). `date` is the
  // recipient-local YYYY-MM-DD, so the key rolls over at the recipient's midnight.
  dailyUpdate: (circleId: string, date: string) => ['dailyUpdate', circleId, date] as const,
  // Quiet-circle back-off (1.4.2, docs/plans/quiet-circle-backoff-1-4-2-backend-contract.md).
  // Mobile: ['doseAlerts', circleId]. Invalidated after a dose confirm and after an answer.
  doseAlerts: (circleId: string) => ['doseAlerts', circleId] as const,
  // As-needed (PRN) medications. The summary map is one read per circle; the
  // dose log is per medication. Both are invalidated by every dose write.
  asNeededSummary: (circleId: string) => ['asNeededSummary', circleId] as const,
  asNeededDoses: (circleId: string, eventId?: string) =>
    eventId === undefined
      ? (['asNeededDoses', circleId] as const)
      : (['asNeededDoses', circleId, eventId] as const),

  // Activity
  activityFeed: (circleId: string, pageSize?: number) =>
    pageSize === undefined
      ? (['activityFeed', circleId] as const)
      : (['activityFeed', circleId, pageSize] as const),
  // Web-only (no mobile twin): the first page-of-3 the circle picker card reads
  // to name a circle's most recent real activity. DELIBERATELY under the
  // `activityFeed(circleId)` prefix so every write that already invalidates the
  // feed (meds, events, notes, emergency info) refreshes this too — moving it
  // to its own root would leave a stale line on the picker after any change.
  latestActivity: (circleId: string) => ['activityFeed', circleId, 'latest'] as const,

  // Emergency info
  emergencyInfo: (circleId: string) => ['emergencyInfo', circleId] as const,

  // Providers (doctors) — docs/plans/notes-by-doctor.md. The bare key is the
  // invalidation prefix for every list variant; `includeArchived` is part of the
  // list key so the picker (active only) and the name lookup for a removed doctor
  // never share an entry.
  providers: (circleId: string) => ['providers', circleId] as const,
  providersList: (circleId: string, includeArchived: boolean) =>
    ['providers', circleId, { include_archived: includeArchived }] as const,
  // One doctor's Visits & notes (infinite query). The `(circleId)` form is the
  // prefix every appointment / note / provider write invalidates.
  providerVisits: (circleId: string, providerId?: string) =>
    providerId === undefined
      ? (['providerVisits', circleId] as const)
      : (['providerVisits', circleId, providerId] as const),

  // Documents
  documents: (circleId: string) => ['documents', circleId] as const,

  // Event notes
  eventNotes: (circleId: string, eventId: string, scheduledDate?: string) =>
    scheduledDate === undefined
      ? (['eventNotes', circleId, eventId] as const)
      : (['eventNotes', circleId, eventId, scheduledDate] as const),
  // Event notes BY DATE RANGE (notes-first-class plan, task 30) — a separate
  // root from the per-event `eventNotes` above (different query shape
  // entirely), keyed like `careNotesRange` so a window's cache is per-window.
  eventNotesRange: (
    circleId: string,
    range: { from: string; to: string; event_type?: string }
  ) => ['eventNotesRange', circleId, range] as const,

  // Care notes (daily-care-notes plan) — date-window keys like calendar:
  // the bare key is the invalidation prefix, the range key is per-window.
  careNotes: (circleId: string) => ['careNotes', circleId] as const,
  careNotesRange: (circleId: string, range: { from?: string; to?: string }) =>
    ['careNotes', circleId, range] as const,

  // Tasks
  tasks: (circleId: string) => ['tasks', circleId] as const,
  // Parameterized tasks list — mirrors mobile useTasks: only DEFINED params are
  // appended (status, sort, limit), in that order, so the key stays a superset
  // of `tasks(circleId)` and invalidating that prefix still matches every list.
  tasksList: (
    circleId: string,
    params?: { status?: string; sort?: string; limit?: number }
  ) => {
    const key: (string | number)[] = ['tasks', circleId];
    if (params?.status) key.push(params.status);
    if (params?.sort) key.push(params.sort);
    if (params?.limit) key.push(params.limit);
    return key;
  },

  // Vitals
  vitals: (circleId: string) => ['vitals', circleId] as const,
  vitalsLatest: (circleId: string) => ['vitals', circleId, 'latest'] as const,

  // AI Care Assistant — web-only key: mobile loads suggestions with a
  // useEffect + local state (no React Query twin to mirror). `language` is part
  // of the key on purpose so switching to Spanish refetches instead of
  // rendering cached English chips.
  aiSuggestions: (circleId: string, language: string) =>
    ['aiSuggestions', circleId, language] as const,

  // Invites
  invitesPending: ['invites', 'pending'] as const,
};
