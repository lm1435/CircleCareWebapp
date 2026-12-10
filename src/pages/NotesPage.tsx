import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { prefersReducedMotion } from '@/components/ui/motion';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  ConfirmDialog,
  Icon,
  Skeleton,
  careCardListGap,
  careCardShell,
  useToast,
  StartHere,
} from '@/components/ui';
import { RemovedState } from '@/components/RemovedState';
import { useEmailLinkLanding } from '@/lib/emailLinkLanding';
import { recipientNameOf } from '@/lib/recipientName';
import { PageMasthead } from '@/components/layout/PageMasthead';
import { CareTabs } from '@/components/layout/CareTabs';
import { ViewOnlyBanner } from '@/components/ViewOnlyBanner';
import { useSessionDraft } from '@/hooks/useSessionDraft';
import {
  EMPTY_NOTE_DRAFT,
  noteDraftChanged,
  noteToDraft,
  type NoteDraft,
} from '@/components/notes/noteDraft';
import { NoteFormModal } from '@/components/notes/NoteFormModal';
import { NoteDetailModal } from '@/components/notes/NoteDetailModal';
import { NoteRow, formatNoteTime } from '@/components/notes/NoteRow';
import { formatDateForDisplay } from '@/components/calendar/dateMath';
import { useHourCycle } from '@/hooks/useHourCycle';
import { HOLD, notesSummary } from '@/lib/pageSummaries';
import { MoodWeekStrip } from '@/components/notes/MoodWeekStrip';
import {
  useCareNotes,
  useCreateCareNote,
  useDeleteCareNote,
  useOlderCareNotes,
  useUpdateCareNote,
} from '@/hooks/useCareNotes';
import {
  NOTE_PAGE_DAYS,
  daysBetween,
  olderPagesNeeded,
  shiftDateBack,
  loadedNotesFloor,
  olderNotesExist,
  olderSeekPages,
} from '@/lib/noteDate';
import { useCircle } from '@/hooks/useCircle';
import { fieldShell } from '@/components/ui/inputStyles';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { useAuthStore } from '@/store/authStore';
import { useMarkCareNotesSeen } from '@/hooks/useMarkCareNotesSeen';
import { Analytics } from '@/lib/analytics';
import { parkNoteDraft, takeParkedNoteDraft } from '@/lib/parkedNoteDraft';
import { adoptDraftRequestId, peekDraftRequestId } from '@/lib/noteRequestId';
import { careNoteRequestScope, isOptimisticNoteId } from '@/lib/noteOptimistic';
import { takeDraft } from '@/lib/sessionDraft';
import type { CareNote, CareNoteInput } from '@/api/careNotes';
import { blockOfflineWrite } from '@/lib/offlineWrite';

// Daily Care Notes page (Wave 3, Task 16 — mobile-parity pass) — the web twin
// of mobile's NotesTab. A shared per-circle day journal: composer at the top
// (today by default; a past day via the form's Date row: "today" is always the
// server-resolved recipient-TZ value, never the browser's), then entries grouped by day, reverse-chron, with
// recipient-TZ day labels. Writing is a dialog (NoteFormModal: New note / Edit note), opened from the entry
// line under the title or the header's add control; a card opens the note's detail (NoteDetailModal),
// where the author edits and the author or circle owner deletes. View-only members see the thread but no
// entry line (ViewOnlyBanner, tasks idiom). The form stays open until the post lands; a failed post keeps
// the draft and says so inline in the form.

const SKELETON_ROWS = [0, 1, 2];

/**
 * Server default window (last 14 days). "Show older notes" widens it straight
 * to one full 92-day server page (and on to the next older page when that
 * brought nothing new), then loads whole 92-day pages before it, repeatably,
 * with no cap (lib/noteDate.ts, useOlderCareNotes).
 */
const DEFAULT_WINDOW_DAYS = 14;
const MAX_WINDOW_DAYS = NOTE_PAGE_DAYS;

/**
 * Shift a YYYY-MM-DD date string by whole days. Anchored at UTC noon so the
 * calendar day never slips across midnight in any timezone (project rule —
 * never Date.setDate on local-time parses).
 */
function shiftDateString(dateString: string, days: number): string {
  const date = new Date(`${dateString}T12:00:00Z`);
  date.setTime(date.getTime() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

/** Strict YYYY-MM-DD — anything else from `?date=` is ignored outright. */
const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The DOM id a day-group `<section>` renders under — shared by the mood
 *  strip's `onSelectDay` and the `?date=` deep-link effect below, so both
 *  scroll to exactly the same element. */
function dayGroupElementId(date: string): string {
  return `notes-day-${date}`;
}

/** Returns whether the day-group element existed (and was scrolled to). */
function scrollToDayGroup(date: string): boolean {
  const el = document.getElementById(dayGroupElementId(date));
  // Reduced motion honoured (WCAG 2.3.3; the CSS block cannot reach a JS scroll).
  el?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  return !!el;
}

interface DayGroup {
  date: string;
  notes: CareNote[];
}

/** Serialize a draft for the API: omit empty fields on create. `note_date` only
 *  for a past day, so the common payload is unchanged. A date that is set and differs from a KNOWN today
 *  goes out; with today still unknown the date goes out as set (the form keeps Post off until it is known,
 *  so a backdated draft is never filed under today and its request-id scope matches). */
function draftToInput(draft: NoteDraft, today: string | undefined): CareNoteInput {
  const body = draft.body.trim();
  return {
    ...(draft.noteDate && (!today || draft.noteDate !== today) ? { note_date: draft.noteDate } : {}),
    ...(body ? { body } : {}),
    ...(draft.mood ? { mood: draft.mood } : {}),
    ...(draft.categories.length > 0 ? { categories: draft.categories } : {}),
  };
}

export default function NotesPage(): ReactElement {
  const { circleId = '' } = useParams<{ circleId: string }>();
  const { t, i18n } = useTranslation(['notes', 'common', 'freemium']);
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const currentUserId = useAuthStore((s) => s.user?.id);
  const { circle, canEdit } = useCircle(circleId);
  const isCircleOwner = !!circle && !!currentUserId && circle.owner_id === currentUserId;

  // Date-window paging: undefined = server default (last 14 days); "Show
  // older notes" widens `from` straight to the 92-day cap (handleLoadOlder).
  const [fromDate, setFromDate] = useState<string | undefined>(undefined);
  const notesQuery = useCareNotes(circleId, fromDate ? { from: fromDate } : undefined);

  // `?date=YYYY-MM-DD` deep link (web-only Slice 2 part + Slice 3's strip):
  // captured ONCE, before the effect below scrubs it from the URL — reading
  // `searchParams.get('date')` directly anywhere past the first render would
  // see nothing to act on. An invalid/malformed value is dropped right here
  // ("Invalid ... dates: ignore" — the page just renders normally).
  const [pendingDate, setPendingDate] = useState<string | null>(() => {
    const raw = searchParams.get('date');
    return raw && DATE_PARAM_RE.test(raw) ? raw : null;
  });
  const scrolledForDateRef = useRef(false);
  // A dated link that came from an email (`?src=`) and lands on a day with no
  // notes (deleted, or never there) shows the shared removed state. In-app
  // `?date=` jumps (no `src`) keep scrolling silently as before.
  const [removedDate, setRemovedDate] = useState<string | null>(null);
  const fromEmail = Boolean(searchParams.get('src'));
  // Only the FIRST dated jump is the email's; `src` stays in the URL, so a later
  // in-app day pick must not be mistaken for it.
  const emailLinkResolvedRef = useRef(false);
  const reportLanding = useEmailLinkLanding();
  useEffect(() => {
    // A `?date=` that is not a real YYYY-MM-DD names nothing we can resolve.
    if (searchParams.has('date') && !pendingDate) reportLanding(false);
    // Mount-only: the captured link never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Older history beyond the base 92-day window: whole pages, no cap.
  const [olderPages, setOlderPages] = useState(0);
  // Set by a "Show older notes" press that widened the base window (see handleLoadOlder).
  const [olderPendingFrom, setOlderPendingFrom] = useState<string | null>(null);
  // oldest_note_date known (additive backend field, 2026-11-09): the floor loaded BEFORE the press,
  // held while the press steps back to the next older note; and whether the person has asked for
  // older notes (only then "No older notes" is said).
  const [olderSeekFloor, setOlderSeekFloor] = useState<string | null>(null);
  const [olderAsked, setOlderAsked] = useState(false);

  const createMutation = useCreateCareNote();
  const updateMutation = useUpdateCareNote();
  const deleteMutation = useDeleteCareNote();
  // One guard per action (see `handlePost`): three different controls that must
  // not block each other.
  const postGuard = useSubmitGuard();
  const editGuard = useSubmitGuard();
  const deleteGuard = useSubmitGuard();

  const [draft, setDraft] = useState<NoteDraft>(EMPTY_NOTE_DRAFT);
  const [postError, setPostError] = useState<string | null>(null);
  // True from the moment a write is claimed until it settles (state, so the form re-renders busy at once; React
  // Query's own pending flag commits a render later).
  const [writing, setWriting] = useState(false);
  // "Draft restored · Discard" (owner 2026-11-16). Set when the new-note form is pre-filled with words the
  // user did not just type: the PK9 session draft ('session') or the BH-024 parked note that failed to
  // post after they left ('failed_post'). The form OPENS with it, the line STAYS while they edit, and goes
  // away when they post, discard, or empty the form by hand. A failure while still on the page keeps the
  // draft in place with its own inline error: not a "restored draft". A circle switch remounts the page
  // (AppLayout keys the outlet by pathname). Twin of mobile NotesTab.
  const [restoredFrom, setRestoredFrom] = useState<'session' | 'failed_post' | null>(null);
  // The note form: closed, a NEW note (its draft is `draft`, kept across a failed post), or an EDIT of a
  // saved note (its draft is `editDraft`, compared with `baseline` for the Save-after-a-change rule).
  type FormState = { mode: 'new' } | { mode: 'edit'; noteId: string; baseline: NoteDraft };
  const location = useLocation();
  const navigate = useNavigate();
  const [form, setForm] = useState<FormState | null>(null);
  const [editDraft, setEditDraft] = useState<NoteDraft>(EMPTY_NOTE_DRAFT);
  const [detailNoteId, setDetailNoteId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  // The card whose detail led to the edit form: focus returns to it when the form closes.
  const refocusNoteRef = useRef<string | null>(null);
  // The New menu's "Note" entry navigates here with `composeNote` state, ALSO when already on Notes (the page is
  // not remounted then), so it is an effect on the state, not an initial value: open the form (a writer only),
  // count it (deep_link) only AFTER the circle has answered and the person may write (an access redirect must
  // not report a form that never opened), and spend the arrival: drop the state (replace, keeping the hash),
  // or a reload or Back would open the dialog again.
  const composeArrival = (location.state as { composeNote?: boolean } | null)?.composeNote === true;
  useEffect(() => {
    if (!composeArrival || !circle) return;
    if (canEdit) {
      setPostError(null);
      setForm((current) => current ?? { mode: 'new' });
      Analytics.noteScreenOpened({ mode: 'new', from: 'deep_link' });
    }
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
    // Keyed on the arrival itself (each New > Note press is a new location key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composeArrival, location.key, circle, canEdit]);
  function openNewForm(from: 'entry_line' | 'plus' | 'empty_state'): void {
    setPostError(null);
    setForm({ mode: 'new' });
    Analytics.noteScreenOpened({ mode: 'new', from });
  }
  function openEditForm(note: CareNote): void {
    const baseline = noteToDraft(note);
    setPostError(null);
    setEditDraft(baseline);
    setDetailNoteId(null);
    refocusNoteRef.current = note.id;
    setForm({ mode: 'edit', noteId: note.id, baseline });
    Analytics.noteScreenOpened({ mode: 'edit', from: 'sheet' });
  }
  function closeForm(): void {
    setForm(null);
    setPostError(null);
  }
  // PK9: the post is awaited with the draft still in the form, but a session that dies MID-post must
  // still find it. Holds the submitted draft until the post settles; the forced-sign-out snapshot falls
  // back to it.
  const inFlightDraftRef = useRef<NoteDraft | null>(null);
  const draftRef = useRef(draft);
  // False once the page is gone; a post that settles after that cannot touch form state.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    // A note that failed to post after the user left comes back, once, on return (BH-024).
    const parked = circleId
      ? takeParkedNoteDraft(circleId, useAuthStore.getState().user?.id)
      : null;
    if (parked) {
      setDraft(parked);
      setRestoredFrom('failed_post');
      setForm({ mode: 'new' });
      Analytics.noteDraftRestored({ source: 'failed_post' });
    }
    return () => {
      mountedRef.current = false;
    };
  }, [circleId]);
  draftRef.current = draft;
  const todayRef = useRef<string | undefined>(undefined);
  useSessionDraft<NoteDraft & { requestId?: { fingerprint: string; id: string } }>(
    circleId ? `notes:create:${circleId}` : null,
    () => {
      const d = draftRef.current;
      const live = d.body.trim() !== '' || d.mood !== null || d.categories.length > 0;
      const snap = live ? d : inFlightDraftRef.current;
      if (!snap) return null;
      // The request id held for this content travels with the draft (a forced sign-out clears the in-memory
      // map): a re-post of the restored draft after a lost response then reuses it, never a duplicate.
      const input = draftToInput(snap, todayRef.current);
      // The scope comes from the draft's OWN date (a new note's date, when set, is a past day), never from a
      // today that may not be known yet.
      const held = peekDraftRequestId(careNoteRequestScope(circleId, snap.noteDate ?? undefined));
      return held && held.fingerprint === JSON.stringify(input) ? { ...snap, requestId: held } : snap;
    },
    (restored: NoteDraft & { requestId?: { fingerprint: string; id: string } }) => {
      const { requestId, ...rest } = restored;
      if (requestId) {
        // Same rule: the stored draft's own note_date picks the scope the post will use, today known or not.
        adoptDraftRequestId(careNoteRequestScope(circleId, rest.noteDate ?? undefined), requestId.fingerprint, requestId.id);
      }
      setDraft({ ...EMPTY_NOTE_DRAFT, ...rest });
      setRestoredFrom('session');
      setForm({ mode: 'new' });
      Analytics.noteDraftRestored({ source: 'session' });
    },
    // The inline "Draft restored · Discard" line replaces the generic toast here.
    { toast: false }
  );
  const draftIsLive = draft.body.trim() !== '' || draft.mood !== null || draft.categories.length > 0;
  useEffect(() => {
    if (restoredFrom !== null && !draftIsLive) setRestoredFrom(null);
  }, [restoredFrom, draftIsLive]);
  // Forget a new-note draft for THIS circle: empty it and drop any stored copy (session draft / parked
  // note) so it cannot come back on the next mount. Both stores are read-and-delete already; this is the
  // belt to that braces.
  function forgetDraft(): void {
    setDraft(EMPTY_NOTE_DRAFT);
    setPostError(null);
    setRestoredFrom(null);
    inFlightDraftRef.current = null;
    if (circleId) {
      takeDraft(currentUserId, `notes:create:${circleId}`);
      takeParkedNoteDraft(circleId, currentUserId);
    }
  }
  // "Discard" on the restored-draft line: forget the draft and close the form.
  function handleDiscardRestored(): void {
    // Not while the draft is being posted: forgetting it and closing the form would hide the write.
    if (createMutation.isPending || inFlightDraftRef.current !== null) return;
    const source = restoredFrom;
    forgetDraft();
    setForm(null);
    if (source) Analytics.noteDraftDiscarded({ source });
  }
  // Focus management: when the form closes, hand focus back. From an edit that began in a note's detail, the
  // detail is gone, so it goes to that note's card; otherwise to the entry line, if the dialog's own restore
  // left it on <body> (a form that opened by itself with a restored draft has nothing to restore to).
  const entryLineRef = useRef<HTMLButtonElement>(null);
  const formWasOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = formWasOpenRef.current;
    formWasOpenRef.current = form !== null;
    if (form !== null || !wasOpen) return;
    const id = refocusNoteRef.current;
    refocusNoteRef.current = null;
    if (id) {
      document.querySelector<HTMLElement>(`[data-note-open="${id}"]`)?.focus();
      return;
    }
    const active = document.activeElement;
    if (!active || active === document.body) entryLineRef.current?.focus();
  }, [form]);

  // Instrumented from day one (the vitals lesson) — ids only, never content.
  useEffect(() => {
    if (circleId) Analytics.careNotesViewed(circleId);
  }, [circleId]);

  // Server-resolved "today" + timezone (recipient TZ fallback chain applied).
  const today = notesQuery.data?.today;
  todayRef.current = today;
  const older = useOlderCareNotes(circleId, today, olderPages);
  const notes = useMemo(
    () =>
      older.notes.length > 0
        ? [...(notesQuery.data?.notes ?? []), ...older.notes]
        : (notesQuery.data?.notes ?? []),
    [notesQuery.data, older.notes]
  );
  const timezone = notesQuery.data?.timezone ?? 'America/New_York';
  // "Seen by" receipts: marked from THIS page only (never inside useCareNotes, which QuickAccess
  // also uses). Off while the list is placeholder data from a previously viewed circle.
  useMarkCareNotesSeen({
    circleId,
    notes,
    viewerId: currentUserId,
    enabled: !notesQuery.isPlaceholderData,
  });
  const hourCycle = useHourCycle();

  // Widen the window to include `pendingDate` (older pages past 92 days), then
  // scroll to it once loaded — a single effect re-evaluated on every render
  // so the widen and the eventual scroll never race each other (widening
  // schedules a state update; this effect simply runs again with the fresher
  // `fromDate`/query state on the next pass instead of assuming one happened
  // before the other within the same commit).
  useEffect(() => {
    if (!pendingDate || scrolledForDateRef.current || !today) return;

    if (pendingDate > today) {
      // In the future — ignore outright; never touch the window for it.
      scrolledForDateRef.current = true;
      reportLanding(false);
      return;
    }

    // Widen to reach the date: the base window first (up to 92 days), then
    // whole older pages (no cap).
    const loadedFrom = fromDate ?? shiftDateBack(today, DEFAULT_WINDOW_DAYS - 1);
    const daysBack = daysBetween(pendingDate, today);
    if (pendingDate < loadedFrom) {
      const baseFloor = shiftDateBack(today, MAX_WINDOW_DAYS - 1);
      setFromDate(pendingDate < baseFloor ? baseFloor : pendingDate);
      const pagesNeeded = olderPagesNeeded(daysBack);
      if (pagesNeeded > olderPages) setOlderPages(pagesNeeded);
      return; // re-run once the widened window's data lands
    }
    if (olderPagesNeeded(daysBack) > olderPages) {
      setOlderPages(olderPagesNeeded(daysBack));
      return;
    }

    // `useCareNotes`'s `placeholderData: keepPreviousData` can report
    // `isLoading`/`isFetching` as false for ONE render on the OLD (narrower)
    // window's data, one tick before the widened fetch's in-flight state
    // registers. Gating on that alone let this effect scroll (and fail
    // silently — `getElementById` on stale groups) against data that didn't
    // cover `pendingDate` yet, then consume the ref/param so it never
    // retried. Gate on `isPlaceholderData` too: only settled, non-placeholder
    // data for the CURRENT `fromDate` is trustworthy about whether the
    // target day group exists.
    if (
      notesQuery.isLoading ||
      notesQuery.isFetching ||
      notesQuery.isPlaceholderData ||
      older.isFetching
    ) {
      return; // keep waiting — do not touch the ref or the URL
    }

    // Range covers the date and data has settled. Try the scroll; only mark
    // the deep link handled (ref + clear the param) once it actually lands,
    // OR once we can be sure — settled, non-placeholder data, range covers
    // the date — that the group will never exist (e.g. no notes that day),
    // in which case give up silently rather than retrying forever.
    scrolledForDateRef.current = true;
    const dayFound = scrollToDayGroup(pendingDate);
    if (!dayFound && fromEmail && !emailLinkResolvedRef.current) setRemovedDate(pendingDate);
    emailLinkResolvedRef.current = true;
    reportLanding(dayFound);
    // Clear the param (replace) so a later re-render / back-nav never re-fires
    // this scroll for the same date.
    if (searchParams.has('date')) {
      const next = new URLSearchParams(searchParams);
      next.delete('date');
      setSearchParams(next, { replace: true });
    }
  }, [
    pendingDate,
    today,
    fromDate,
    olderPages,
    older.isFetching,
    notesQuery.isLoading,
    notesQuery.isFetching,
    notesQuery.isPlaceholderData,
    searchParams,
    setSearchParams,
    fromEmail,
    reportLanding,
  ]);

  // Group by note_date, dates descending. Server order is already
  // note_date DESC, created_at DESC; grouping preserves in-day order and the
  // date sort keeps an optimistic prepend from disturbing older groups.
  const groups = useMemo<DayGroup[]>(() => {
    const byDate = new Map<string, CareNote[]>();
    for (const note of notes) {
      const group = byDate.get(note.note_date);
      if (group) {
        group.push(note);
      } else {
        byDate.set(note.note_date, [note]);
      }
    }
    return Array.from(byDate.entries())
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .map(([date, dayNotes]) => ({ date, notes: dayNotes }));
  }, [notes]);

  const yesterday = today ? shiftDateString(today, -1) : undefined;

  function dayLabel(date: string): string {
    if (today && date === today) return t('notes:day.today');
    if (yesterday && date === yesterday) return t('notes:day.yesterday');
    // Render the naive YYYY-MM-DD at UTC noon so the labeled day never shifts
    // across timezones (tasks idiom).
    return new Intl.DateTimeFormat(i18n.language, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${date}T12:00:00Z`));
  }

  // ── New note ───────────────────────────────────────────────────────────────
  async function handlePost(): Promise<void> {
    const submitted = draft;
    const submitterId = currentUserId;
    const input = draftToInput(submitted, today);
    const sentDate = input.note_date ?? null;
    if (input.body === undefined && input.mood === undefined) return;
    // A backdated draft waits for the recipient's today (see draftToInput).
    if (submitted.noteDate && !today) return;
    // Offline: explain, never queue; the draft stays in the form. lib/offlineWrite.ts.
    if (blockOfflineWrite('save')) return;
    // THE SYNCHRONOUS DOUBLE-SUBMIT GUARD. `createMutation.isPending` — the same value the form
    // receives as `submitting` — is React Query state, committed a render AFTER the submit that started
    // the request, so two submits in the SAME tick both get through it and both read the same draft:
    // the same care note would be posted twice. `isPending` first, then the ref (`useSubmitGuard`);
    // released in `finally`, since the guard must outlive the await.
    if (createMutation.isPending || !postGuard.claim()) return;

    // A retry replaces the previous failure: the alert unmounts now and a new one mounts (and is
    // announced again) if this attempt fails too.
    setPostError(null);
    setWriting(true);
    inFlightDraftRef.current = submitted;
    // mutateAsync, settled on the promise, NOT mutate(vars, {callbacks}): per-call mutate callbacks are
    // only delivered while this component is still mounted, so leaving the page mid-post dropped both
    // the failure surface and the analytics event (BH-024). The promise settles regardless; only the
    // local UI updates are gated on `mountedRef`.
    try {
      await createMutation.mutateAsync({ circleId, input });
      inFlightDraftRef.current = null;
      // WB8: mood dropped from the payload — "ids only, never content" for this event family, and mood
      // is user-authored health content, not an id/count/enum-of-fixed-shape.
      Analytics.careNoteAdded(circleId, {
        categoryCount: submitted.categories.length,
        backdated: sentDate !== null,
        daysBack: sentDate && today ? daysBetween(sentDate, today) : 0,
      });
      if (mountedRef.current) {
        // Posted: the form closes and the draft is gone (nothing left to restore).
        setDraft(EMPTY_NOTE_DRAFT);
        setForm(null);
        setRestoredFrom(null);
        // Filed under another day: widen to it and bring it into view.
        if (sentDate) {
          scrolledForDateRef.current = false;
          setPendingDate(sentDate);
        }
      }
    } catch {
      inFlightDraftRef.current = null;
      if (!mountedRef.current) {
        // The form is gone: say so in a toast and park the draft for the next visit.
        showToast(t('notes:composer.errorPosting'), 'error');
        // Only for the user who is STILL signed in as the submitter. A post that failed because
        // the session ended (forced sign-out) settles after the teardown with no user: parking
        // then would hand this health note to whoever signs in next in this tab.
        const signedInNow = useAuthStore.getState().user?.id;
        if (signedInNow && signedInNow === submitterId) {
          parkNoteDraft(circleId, signedInNow, submitted);
        }
      } else {
        // INLINE in the form, not a toast. The draft never left it: nothing to restore.
        setPostError(t('notes:composer.errorPosting'));
      }
    } finally {
      postGuard.release();
      if (mountedRef.current) setWriting(false);
    }
  }

  // ── Edit (own notes) ───────────────────────────────────────────────────────
  async function handleSaveEdit(noteId: string, edited: NoteDraft, baseline: NoteDraft): Promise<void> {
    // Offline: explain, never queue; the form stays open as typed.
    if (blockOfflineWrite('save')) return;
    const body = edited.body.trim();
    // The gate mirrors the server refine (body-or-mood), and Save needs a change.
    if (!body && !edited.mood) return;
    if (!noteDraftChanged(edited, baseline)) return;
    // A provisional note cannot be saved (no server id yet).
    if (isOptimisticNoteId(noteId)) return;
    // The date the note was OPENED with (the baseline), not whatever a refetch says now.
    const originalDate = baseline.noteDate ?? noteById(noteId)?.note_date;
    const newDate = edited.noteDate && edited.noteDate !== originalDate ? edited.noteDate : null;
    // Same guard, same reason as `handlePost`: checked AFTER the validity gate so a claim is never
    // taken on a call that was going to bail out.
    if (updateMutation.isPending || !editGuard.claim()) return;
    setPostError(null);
    setWriting(true);
    // mutateAsync, settled on the promise (like handlePost): per-call mutate callbacks are only delivered
    // while this page is mounted, so a person who navigated away mid-save would get no analytics and, on a
    // failure, no word at all. The promise settles regardless; only the local UI is gated on `mountedRef`.
    try {
      await updateMutation.mutateAsync({
        circleId,
        noteId,
        // PATCH sends explicit values (null clears); the result must still satisfy body-or-mood,
        // enforced above and by the server refine.
        input: {
          body: body || null,
          mood: edited.mood,
          categories: edited.categories,
          // Only when the date actually changed.
          ...(newDate ? { note_date: newDate } : {}),
        },
      });
      // Mirrors careNoteAdded: category COUNT only, never mood/body/names.
      const finalDate = newDate ?? originalDate;
      Analytics.careNoteUpdated(circleId, {
        categoryCount: edited.categories.length,
        backdated: !!today && !!finalDate && finalDate < today,
        daysBack: today && finalDate && finalDate < today ? daysBetween(finalDate, today) : 0,
      });
      if (mountedRef.current) {
        if (newDate) {
          scrolledForDateRef.current = false;
          setPendingDate(newDate);
        }
        setForm(null);
      }
    } catch {
      // Never silent. On the page: INLINE in the form (the draft stays). Gone from the page: a toast.
      if (mountedRef.current) setPostError(t('notes:composer.errorSaving'));
      else showToast(t('notes:composer.errorSaving'), 'error');
    } finally {
      editGuard.release();
      if (mountedRef.current) setWriting(false);
    }
  }

  // ── Delete (own note, or any note for the circle owner) ───────────────────
  function handleConfirmDelete(): void {
    if (!deletingNoteId || deleteMutation.isPending || !deleteGuard.claim()) return;
    deleteMutation.mutate(
      { circleId, noteId: deletingNoteId },
      {
        onSuccess: () => {
          Analytics.careNoteDeleted(circleId);
          setDeletingNoteId(null);
        },
        onError: () => {
          setDeletingNoteId(null);
          showToast(t('notes:composer.errorSaving'), 'error');
        },
        onSettled: deleteGuard.release,
      }
    );
  }

  // ── Older pages ────────────────────────────────────────────────────────────
  const currentFrom =
    fromDate ?? (today ? shiftDateString(today, -(DEFAULT_WINDOW_DAYS - 1)) : undefined);
  const baseFloor = today ? shiftDateString(today, -(MAX_WINDOW_DAYS - 1)) : undefined;
  const baseWindowFull = !!currentFrom && !!baseFloor && currentFrom <= baseFloor;

  function loadNextOlderPage(): void {
    const nextPage = olderPages + 1;
    setOlderPages(nextPage);
    Analytics.careNotesOlderLoaded({ page: nextPage });
  }

  // ONE PRESS ALWAYS SHOWS A RESULT (owner, TestFlight 1.4.1 (5); mobile parity): a press used to
  // widen the base window by one 14-day step, so a circle whose only note was 5 days old pressed
  // ~6 times with no visible change before "No older notes". Now a press below the full page
  // widens STRAIGHT to the full 92 days; if that brings no note older than what was loaded, the
  // next 92-day page is fetched automatically, which either shows notes or ends in "No older
  // notes" (an empty page = reachedEnd). `olderPendingFrom` is the floor loaded BEFORE the press,
  // held while the widened window is still answering (the control shows busy meanwhile).
  function handleLoadOlder(): void {
    if (!currentFrom || !baseFloor || olderPendingFrom !== null) return;
    if (!baseWindowFull) {
      setOlderPendingFrom(currentFrom);
      setFromDate(baseFloor);
      return;
    }
    if (older.isFetching) return;
    loadNextOlderPage();
  }

  const baseNotes = notesQuery.data?.notes;
  useEffect(() => {
    if (olderPendingFrom === null) return;
    // Wait for settled data of the WIDENED window (a placeholder is the previous window's).
    if (!baseWindowFull || notesQuery.isLoading || notesQuery.isPlaceholderData) return;
    setOlderPendingFrom(null);
    const widenedShowedMore = (baseNotes ?? []).some((n) => n.note_date < olderPendingFrom);
    if (!widenedShowedMore) loadNextOlderPage();
    // loadNextOlderPage reads the current olderPages; re-running on it is harmless (pending is cleared).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [olderPendingFrom, baseWindowFull, notesQuery.isLoading, notesQuery.isPlaceholderData, baseNotes]);

  // WITH oldest_note_date the control hides once nothing older exists, and a press keeps stepping
  // (the base window to its full 92 days, then batches of older pages) until the NEXT older note is
  // on the page, so a gap longer than one page never strands a note. Field ABSENT (a backend that
  // predates it) = the paging above, exactly (mobile parity: NotesTab).
  const oldestNoteDate = notesQuery.data?.oldest_note_date;
  const loadedFloor = today && currentFrom ? loadedNotesFloor(today, currentFrom, olderPages) : undefined;
  const hasOlderNotes = loadedFloor ? olderNotesExist(oldestNoteDate, loadedFloor) : undefined;
  function seekOlderStep(): void {
    if (!today || !baseFloor || typeof oldestNoteDate !== 'string') return;
    if (!baseWindowFull) {
      setFromDate(baseFloor);
      return;
    }
    const nextPage = olderPages + olderSeekPages(today, olderPages, oldestNoteDate);
    setOlderPages(nextPage);
    Analytics.careNotesOlderLoaded({ page: nextPage });
  }
  const olderSettled = !notesQuery.isLoading && !notesQuery.isPlaceholderData && !older.isFetching;
  useEffect(() => {
    if (olderSeekFloor === null || !olderSettled) return;
    const reached = notes.some((n) => n.note_date < olderSeekFloor);
    if (reached || hasOlderNotes !== true) {
      setOlderSeekFloor(null);
      return;
    }
    seekOlderStep();
    // seekOlderStep reads the current window; re-running on its inputs is what steps again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [olderSeekFloor, olderSettled, notes, hasOlderNotes, olderPages, baseWindowFull]);
  function handleShowOlder(): void {
    if (hasOlderNotes === undefined) {
      handleLoadOlder();
      return;
    }
    if (!loadedFloor || olderSeekFloor !== null || olderPendingFrom !== null || !hasOlderNotes) return;
    setOlderAsked(true);
    setOlderSeekFloor(loadedFloor);
    seekOlderStep();
  }

  const olderBusy = olderPendingFrom !== null || olderSeekFloor !== null || older.isFetching;
  // Field known: offered only while older notes exist (or a press is still stepping); "No older
  // notes" only once the person asked, otherwise nothing. Field absent: as before.
  const olderFooter: 'button' | 'end' | 'none' =
    hasOlderNotes === undefined
      ? older.reachedEnd
        ? 'end'
        : 'button'
      : hasOlderNotes || olderSeekFloor !== null
        ? 'button'
        : olderAsked
          ? 'end'
          : 'none';

  const olderControl: ReactElement | null = !today || olderFooter === 'none' ? null : olderFooter === 'end' ? (
    <p className="m-0 text-center text-sm text-ink-3" data-testid="notes-no-older">
      {t('notes:noOlder')}
    </p>
  ) : (
    <div className="flex justify-center">
      <Button
        variant="ghost"
        onClick={handleShowOlder}
        loading={olderBusy}
        disabled={notesQuery.isFetching || olderBusy}
        data-testid="notes-show-older"
      >
        {t('notes:showOlder')}
      </Button>
    </div>
  );

  // ── Entry line ─────────────────────────────────────────────────────────────
  // Under the title (owner 2026-11-30): ONE line in the form-field style, a pencil and "How was the day?",
  // that opens the New note form. The header's add control opens the same form. Not for anyone who may not
  // write (view-only members).
  const entryLine: ReactElement | null =
    canEdit && today ? (
      <div className="mx-5 mt-4 mb-4">
      <button
        ref={entryLineRef}
        type="button"
        data-testid="note-entry-line"
        onClick={() => openNewForm('entry_line')}
        className={fieldShell({ extra: 'w-full cursor-pointer py-2 text-left outline-none' })}
      >
        <span className="shrink-0 text-ink-2">
          <Icon name="pencil-outline" size="inline" />
        </span>
        <span className="min-w-0 flex-1 truncate text-md text-ink-3">{t('notes:composer.placeholder')}</span>
      </button>
      </div>
    ) : null;

  // A note can sit in more than one cached window (a base window and an older page overlapping while a
  // refetch is in flight): take the copy with the NEWEST updated_at, so Edit never seeds from a stale one.
  function noteById(id: string | null): CareNote | null {
    if (!id) return null;
    let best: CareNote | null = null;
    for (const n of notes) {
      if (n.id === id && (!best || n.updated_at > best.updated_at)) best = n;
    }
    return best;
  }

  // ── Who may do what, and the detail ────────────────────────────────────────
  // The author edits; the author or the circle owner deletes; view-only members neither.
  function notePermissions(note: CareNote): { canEdit: boolean; canDelete: boolean } {
    // A provisional (optimistic) note has no server id yet: nothing can edit or delete it until the server's
    // copy replaces it (an edit or delete aimed at the temporary id would 404).
    if (isOptimisticNoteId(note.id)) return { canEdit: false, canDelete: false };
    const isOwn = note.author_id === currentUserId;
    return { canEdit: canEdit && isOwn, canDelete: canEdit && (isOwn || isCircleOwner) };
  }
  function noteAuthorName(note: CareNote): string {
    return note.author
      ? `${note.author.first_name ?? ''} ${note.author.last_name ?? ''}`.trim() ||
          t('notes:row.formerMember')
      : t('notes:row.formerMember');
  }
  /** "Today, 8:15 AM": the note's day, then its time in the recipient's zone on the viewer's clock. */
  function noteWhenLabel(note: CareNote): string {
    return `${dayLabel(note.note_date)}, ${formatNoteTime(note.created_at, timezone, hourCycle)}`;
  }
  function openDetail(note: CareNote, from: 'card' | 'ellipsis'): void {
    // A provisional note opens nothing (the card says so); its detail would vanish when the id is swapped.
    if (isOptimisticNoteId(note.id)) return;
    const perms = notePermissions(note);
    setDetailNoteId(note.id);
    Analytics.noteSheetOpened({ from, canEdit: perms.canEdit, canDelete: perms.canDelete });
  }

  // ── Body ───────────────────────────────────────────────────────────────────
  let body: ReactElement;
  if (notesQuery.isLoading) {
    body = (
      <ul className={`${careCardListGap} m-0 list-none p-0 px-5`} aria-busy="true">
        <li className="sr-only">{t('notes:loading')}</li>
        {SKELETON_ROWS.map((row) => (
          <li key={row} className={careCardShell}>
            <div className="flex items-center gap-2.5">
              <Skeleton className="h-9 w-9 rounded-full" />
              <Skeleton className="h-4 w-32" />
            </div>
            <Skeleton className="mt-3 h-4 w-2/3 max-w-64" />
          </li>
        ))}
      </ul>
    );
  } else if (notesQuery.isError) {
    body = (
      <Card className="mx-5 text-center">
        <p className="m-0 font-medium text-ink">{t('notes:errorTitle')}</p>
        <p className="m-0 mt-1 text-sm text-ink-3">{t('notes:errorHint')}</p>
        <Button variant="ghost" className="mt-4" onClick={() => void notesQuery.refetch()}>
          {t('common:retry')}
        </Button>
      </Card>
    );
  } else if (notes.length === 0) {
    // Calm empty state — no starter chips (empty-states-stay-calm lesson);
    // the entry line above is the call to action.
    body = (
      <div className="flex flex-col gap-6 px-5">
        {/* Mirrors mobile: a writer sees the title + help link only (the entry line is the invitation); a
            member who cannot write keeps the passive hint. No icon tile on either. */}
        <div data-testid="notes-empty">
          <StartHere
            testId="notes-start-here"
            surface="notes"
            helpSlug="daily-care-notes"
            title={t('common:startHere.notes.title')}
            body={t('common:startHere.notes.body', { name: recipientNameOf(circle) })}
            viewOnlyBody={t('common:startHere.notes.viewBody')}
            viewOnly={!canEdit}
            examples={[
              { title: t('common:startHere.notes.exTitle'), meta: t('common:startHere.notes.exMeta'), tone: 'dusk' },
            ]}
            cta={{
              label: t('common:startHere.notes.cta'),
              testId: 'notes-empty-write',
              onClick: () => openNewForm('empty_state'),
            }}
          />
        </div>
        {olderControl}
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-6 px-5">
        {groups.map((group) => (
          <section
            key={group.date}
            id={dayGroupElementId(group.date)}
            aria-label={dayLabel(group.date)}
          >
            {/* Mirrors mobile: small uppercase label with a hairline rail to its right. */}
            <div className="flex items-center gap-3">
              <h2
                className="m-0 text-xs font-semibold uppercase tracking-[0.08em] text-ink-2"
                data-testid="notes-day-label"
              >
                {dayLabel(group.date)}
              </h2>
              <div aria-hidden="true" className="h-px flex-1 bg-line" />
            </div>
            <ul className={`${careCardListGap} m-0 mt-3 list-none p-0`}>
              {group.notes.map((note) => {
                const perms = notePermissions(note);
                return (
                  <NoteRow
                    key={note.id}
                    note={note}
                    timezone={timezone}
                    hasActions={perms.canEdit || perms.canDelete}
                    pending={isOptimisticNoteId(note.id)}
                    onOpen={(from) => openDetail(note, from)}
                  />
                );
              })}
            </ul>
          </section>
        ))}
        {olderControl}
      </div>
    );
  }

  // The open form's gate failed (the circle became view-only or frozen, or the note being edited is gone):
  // say why and close it, never a dialog that vanishes without a word. Existing copy: the view-only line,
  // and "This was removed".
  const editNoteGone = form?.mode === 'edit' && !notesQuery.isLoading && !notesQuery.isPlaceholderData && !noteById(form.noteId);
  useEffect(() => {
    if (form === null || !circle) return;
    if (!canEdit) {
      closeForm();
      showToast(t('freemium:viewOnly.bannerShort'), 'error');
    } else if (editNoteGone) {
      closeForm();
      showToast(t('common:removedState.title'), 'error');
    }
    // closeForm / showToast / t are stable enough; the trigger is the gate flipping while a form is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, circle, canEdit, editNoteGone]);

  const deletingNote = noteById(deletingNoteId);
  const detailNote = noteById(detailNoteId);
  const editingNote = form?.mode === 'edit' ? noteById(form.noteId) : null;

  return (
    <section className="mx-auto w-full max-w-5xl pb-8">
      <PageMasthead
        section={t('common:nav.notes')}
        tone="dusk"
        title={t('notes:title')}
        // The header adds its item (owner 2026-11-08): opens the New note form.
        rightAction={
          canEdit && today && !(notes.length === 0 && !notesQuery.isLoading && !notesQuery.isError)
            ? { name: 'add-outline', label: t('notes:newNote'), onClick: () => openNewForm('plus') }
            : undefined
        }
        subtitle={
          notesQuery.isLoading || notesQuery.isError
            ? HOLD
            : notesSummary(t, notes, {
                today,
                formatTime: (iso) => formatNoteTime(iso, timezone, hourCycle),
                formatDate: (d) => formatDateForDisplay(d, { month: 'short', day: 'numeric' }),
              })
        }
      >
        <CareTabs />
      </PageMasthead>

      {removedDate ? (
        <RemovedState
          reason="removed"
          date={removedDate}
          fromEmail={fromEmail}
          onDismiss={() => setRemovedDate(null)}
        />
      ) : null}

      {!!circle && !canEdit && <ViewOnlyBanner className="mx-5 mt-4" />}

      {entryLine}

      {/* Reuses the already-loaded `notes`/`today` — no second request (UI
          States: "renders once the list data is there — same query"). Shown
          even on an empty week (never hidden — it teaches the feature). */}
      {today && <MoodWeekStrip notes={notes} today={today} onSelectDay={scrollToDayGroup} />}

      <div className="mt-6">{body}</div>

      {detailNote && (
        <NoteDetailModal
          note={detailNote}
          whenLabel={noteWhenLabel(detailNote)}
          authorName={noteAuthorName(detailNote)}
          canEdit={notePermissions(detailNote).canEdit}
          canDelete={notePermissions(detailNote).canDelete}
          onClose={() => setDetailNoteId(null)}
          onEdit={() => openEditForm(detailNote)}
          onDelete={() => {
            setDetailNoteId(null);
            setDeletingNoteId(detailNote.id);
          }}
        />
      )}

      {form?.mode === 'new' && canEdit && (
        <NoteFormModal
          mode="new"
          draft={draft}
          onChange={setDraft}
          onSubmit={() => void handlePost()}
          onClose={() => {
            forgetDraft();
            setForm(null);
          }}
          submitting={createMutation.isPending || writing}
          error={postError}
          today={today}
          formatDay={dayLabel}
          restored={
            restoredFrom !== null && draftIsLive ? { onDiscard: handleDiscardRestored } : null
          }
        />
      )}

      {form?.mode === 'edit' && canEdit && editingNote && (
        <NoteFormModal
          mode="edit"
          draft={editDraft}
          baseline={form.baseline}
          onChange={setEditDraft}
          onSubmit={() => void handleSaveEdit(form.noteId, editDraft, form.baseline)}
          onClose={closeForm}
          submitting={updateMutation.isPending || writing}
          error={postError}
          today={today}
          formatDay={dayLabel}
        />
      )}

      {deletingNote && (
        <ConfirmDialog
          offlineKind="change"
          title={t('notes:deleteTitle')}
          message={t('notes:deleteConfirm')}
          confirmLabel={t('notes:row.delete')}
          cancelLabel={t('notes:composer.cancel')}
          destructive
          confirmDisabled={deleteMutation.isPending}
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeletingNoteId(null)}
        />
      )}
    </section>
  );
}
