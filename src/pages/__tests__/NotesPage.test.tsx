// Daily Care Notes — NotesPage page slice (docs/plans/daily-care-notes.md,
// Web Task 19). The careNotes hooks, useCircle, the auth store, and Analytics
// are mocked so the test asserts page wiring; i18n + ToastProvider are real.
//
// Covered per the plan: composer gate (body-or-mood), mood single-select
// toggle + category multi-toggle (aria-pressed in labeled groups), day
// grouping with recipient-TZ labels, calm empty state, view-only gating, and
// own-note edit/delete affordances (owner may delete any). Anchored-regex
// getByLabelText per the RequiredMarker convention.
//
// Timezone-independent: `today` comes off the mocked notes response (never the
// machine clock), and non-relative day labels are computed with the same
// UTC-noon Intl call the page uses.

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { submitFormTwice } from '@/test/doubleSubmit';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import '@/i18n';
import i18n from '@/i18n';
import { ToastProvider } from '@/components/ui';
import NotesPage from '../NotesPage';
import { resetMarkCareNotesSeenSession } from '@/hooks/useMarkCareNotesSeen';
import type { CareNote } from '@/api/careNotes';
import { daysBetween, olderPageRange, olderPagesNeeded } from '@/lib/noteDate';
import { __resetEmailLinkLandingForTests } from '@/lib/emailLinkLanding';
import { clearParkedNoteDrafts, parkNoteDraft } from '@/lib/parkedNoteDraft';
import { onSessionEnded, saveDraftsForForcedSignOut } from '@/lib/sessionDraft';

function shiftIso(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ── Hook mocks ───────────────────────────────────────────────────────────────

const mockUseCareNotes = vi.fn();
const OLDER_EMPTY = { notes: [], isFetching: false, isError: false, reachedEnd: false };
const mockUseOlder = vi.fn((_c: string, _t: string | undefined, _p: number): unknown => OLDER_EMPTY);
const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockDelete = vi.fn();

vi.mock('@/hooks/useCareNotes', () => ({
  useCareNotes: (circleId: string, params: unknown) => mockUseCareNotes(circleId, params),
  // The page settles on mutateAsync's promise (BH-024). The adapter hands the legacy
  // (vars, {onSuccess,onError,onSettled}) mock shape the resolve/reject of that promise.
  useCreateCareNote: () => ({
    mutateAsync: (vars: unknown) =>
      new Promise((resolve, reject) => {
        mockCreate(vars, {
          onSuccess: resolve,
          onError: reject,
          onSettled: () => {},
        });
      }),
    isPending: false,
  }),
  useUpdateCareNote: () => ({ mutate: mockUpdate, isPending: false }),
  useDeleteCareNote: () => ({ mutate: mockDelete, isPending: false }),
  useOlderCareNotes: (circleId: string, today: string | undefined, pages: number) =>
    mockUseOlder(circleId, today, pages),
}));

let circleState: { circle: { owner_id: string } | undefined; canEdit: boolean } = {
  circle: { owner_id: 'owner-1' },
  canEdit: true,
};

vi.mock('@/hooks/useCircle', () => ({
  useCircle: () => circleState,
}));

let currentUserId: string | undefined = 'user-1';

vi.mock('@/store/authStore', () => {
  const state = () => ({ user: currentUserId ? { id: currentUserId } : null });
  const useAuthStore = (selector: (s: { user: { id: string } | null }) => unknown) =>
    selector(state());
  useAuthStore.getState = state;
  return { useAuthStore };
});

const mockMarkSeen = vi.fn();
vi.mock('@/api/careNotes', async () => {
  const actual = await vi.importActual<typeof import('@/api/careNotes')>('@/api/careNotes');
  return { ...actual, markCareNotesSeen: (...a: unknown[]) => mockMarkSeen(...a) };
});

const mockCareNotesViewed = vi.fn();
const mockCareNoteAdded = vi.fn();
const mockCareNoteUpdated = vi.fn();
const mockCareNoteDeleted = vi.fn();
const mockCareNotesOlderLoaded = vi.fn();
const mockEmailLinkOpened = vi.fn();
const mockNoteDraftRestored = vi.fn();
const mockNoteDraftDiscarded = vi.fn();

vi.mock('@/lib/analytics', () => ({
  Analytics: {
    careNotesViewed: (...args: unknown[]) => mockCareNotesViewed(...args),
    careNoteAdded: (...args: unknown[]) => mockCareNoteAdded(...args),
    careNoteUpdated: (...args: unknown[]) => mockCareNoteUpdated(...args),
    careNoteDeleted: (...args: unknown[]) => mockCareNoteDeleted(...args),
    careNotesOlderLoaded: (...args: unknown[]) => mockCareNotesOlderLoaded(...args),
    careNotesSeenRecorded: vi.fn(),
    errorOccurred: vi.fn(),
    emailLinkOpened: (...args: unknown[]) => mockEmailLinkOpened(...args),
    noteDraftRestored: (...args: unknown[]) => mockNoteDraftRestored(...args),
    noteDraftDiscarded: (...args: unknown[]) => mockNoteDraftDiscarded(...args),
  },
}));

// NoteRow reads the viewer's 12h/24h clock via the shared currentUser React
// Query (WA2, landed concurrently in this same in-flight batch). Pin it here
// exactly like TasksPage.test.tsx does, so this page test needs no
// QueryClientProvider and note-time labels never depend on the runner's
// navigator.language.
const mockUseHourCycle = vi.fn();
vi.mock('@/hooks/useHourCycle', () => ({
  useHourCycle: () => mockUseHourCycle(),
}));

// ── Fixtures ─────────────────────────────────────────────────────────────────

const CIRCLE_ID = 'circle-1';
const TZ = 'America/Chicago';
const TODAY = '2026-03-15';

function makeNote(overrides: Partial<CareNote> = {}): CareNote {
  return {
    id: 'note-1',
    circle_id: CIRCLE_ID,
    author_id: 'user-1',
    note_date: TODAY,
    body: 'Quiet morning, good appetite.',
    mood: null,
    categories: [],
    created_at: '2026-03-15T14:00:00Z',
    updated_at: '2026-03-15T14:00:00Z',
    author: { id: 'user-1', first_name: 'Ana', last_name: 'Lopez' },
    ...overrides,
  };
}

function notesResult(notes: CareNote[], overrides: Record<string, unknown> = {}) {
  return {
    data: { notes, today: TODAY, timezone: TZ },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
    ...overrides,
  };
}

/** Renders `location.search` into the DOM so tests can assert the `?date=`
 *  param was cleared (via `replace`) after NotesPage consumes it. */
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-search">{location.search}</div>;
}

/** Raw render: the composer starts COLLAPSED (owner 2026-11-07). */
function renderCollapsed(initialPath: string | { pathname: string; state?: unknown } = `/circles/${CIRCLE_ID}/notes`) {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[initialPath]}>
        <LocationProbe />
        <Routes>
          <Route path="/circles/:circleId/notes" element={<NotesPage />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>
  );
}

/** Render and open the composer, for the many tests that exercise an OPEN composer. */
function renderPage(initialPath = `/circles/${CIRCLE_ID}/notes`) {
  const utils = renderCollapsed(initialPath);
  const trigger = screen.queryByTestId('note-composer-expand');
  if (trigger) fireEvent.click(trigger);
  // Opening scrolls the composer into view (owner 2026-11-08); the scroll-count tests below are
  // about the day / deep-link scrolls, so start them from zero.
  vi.mocked(Element.prototype.scrollIntoView).mockClear();
  return utils;
}

/** The <li> entry card containing the given note body text. */
function rowContaining(text: string): HTMLElement {
  const el = screen.getByText(text).closest('li');
  if (!el) throw new Error(`No <li> row contains "${text}"`);
  return el;
}

beforeEach(() => {
  mockUseCareNotes.mockReset();
  mockCreate.mockReset();
  mockUpdate.mockReset();
  mockDelete.mockReset();
  mockCareNotesViewed.mockReset();
  mockCareNoteAdded.mockReset();
  mockCareNoteUpdated.mockReset();
  mockCareNoteDeleted.mockReset();
  mockCareNotesOlderLoaded.mockReset();
  mockEmailLinkOpened.mockReset();
  mockNoteDraftRestored.mockReset();
  mockNoteDraftDiscarded.mockReset();
  __resetEmailLinkLandingForTests();
  mockUseOlder.mockReset();
  mockUseOlder.mockReturnValue(OLDER_EMPTY);
  mockUseHourCycle.mockReturnValue('12h');
  // jsdom has no layout, so scrollIntoView doesn't exist — stub it so the
  // MoodWeekStrip / `?date=` scroll wiring below can assert on it directly.
  Element.prototype.scrollIntoView = vi.fn();
  circleState = { circle: { owner_id: 'owner-1' }, canEdit: true };
  currentUserId = 'user-1';
  mockUseCareNotes.mockReturnValue(notesResult([makeNote()]));
});

// Owner 2026-11-07: the composer is COLLAPSED by default into an "Add a note" button that expands it in
// place (mobile parity: note-composer-expand). Focus follows: the textarea on open, the button on close.
describe('NotesPage — collapsed composer', () => {
  it('starts as a single "Add a note" button: no textarea, date, mood or categories', () => {
    renderCollapsed();
    const trigger = screen.getByTestId('note-composer-expand');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Mood' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Categories' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Post' })).not.toBeInTheDocument();
  });

  it('expands in place and moves focus into the textarea', async () => {
    const user = userEvent.setup();
    renderCollapsed();
    await user.click(screen.getByTestId('note-composer-expand'));
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toHaveFocus();
    expect(screen.getByRole('radiogroup', { name: 'Mood' })).toBeInTheDocument();
    expect(screen.queryByTestId('note-composer-expand')).not.toBeInTheDocument();
  });

  it('Cancel collapses it again and returns focus to the button', async () => {
    const user = userEvent.setup();
    renderCollapsed();
    await user.click(screen.getByTestId('note-composer-expand'));
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'half a thought');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('note-composer-expand')).toHaveFocus();
  });

  it('collapses after a successful post and returns focus to the button', async () => {
    mockCreate.mockImplementation((_v, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    const user = userEvent.setup();
    renderCollapsed();
    await user.click(screen.getByTestId('note-composer-expand'));
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Ate lunch');
    await user.click(screen.getByRole('button', { name: 'Post' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('note-composer-expand')).toHaveFocus();
  });

  it('a failed post keeps the composer open with the text (nothing is lost)', async () => {
    mockCreate.mockImplementation((_v, opts?: { onError?: (e: unknown) => void }) => opts?.onError?.(new Error('x')));
    const user = userEvent.setup();
    renderCollapsed();
    await user.click(screen.getByTestId('note-composer-expand'));
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Rough evening');
    await user.click(screen.getByRole('button', { name: 'Post' }));
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toHaveValue('Rough evening');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('arrives OPEN from the New menu (navigation state composeNote), with the textarea focused', () => {
    renderCollapsed({ pathname: `/circles/${CIRCLE_ID}/notes`, state: { composeNote: true } });
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toHaveFocus();
    expect(screen.queryByTestId('note-composer-expand')).not.toBeInTheDocument();
  });

  it('view-only members get neither the button nor the composer', () => {
    circleState = { circle: { owner_id: 'owner-1' }, canEdit: false };
    renderCollapsed();
    expect(screen.queryByTestId('note-composer-expand')).not.toBeInTheDocument();
  });
});

describe('NotesPage — live summary subtitle', () => {
  it('names the newest note, its day, time and author', () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ note_date: TODAY, created_at: '2026-03-15T14:10:00Z' })])
    );
    renderCollapsed();
    expect(screen.getByTestId('page-subtitle')).toHaveTextContent(/^Last note today at .+ by Ana Lopez$/);
  });
  it('says "No notes yet" with none', () => {
    mockUseCareNotes.mockReturnValue(notesResult([]));
    renderCollapsed();
    expect(screen.getByTestId('page-subtitle')).toHaveTextContent('Nothing written yet');
  });
});

describe('NotesPage — composer gate', () => {
  it('disables Post until body or mood is set, re-disables when cleared', async () => {
    const user = userEvent.setup();
    renderPage();

    const post = screen.getByRole('button', { name: 'Post' });
    expect(post).toBeDisabled();

    // Body alone enables.
    const field = screen.getByRole('textbox', { name: /^Add a note/ });
    await user.type(field, 'Walked in the garden');
    expect(post).toBeEnabled();

    await user.clear(field);
    expect(post).toBeDisabled();

    // Mood alone enables.
    const moodGroup = screen.getByRole('radiogroup', { name: 'Mood' });
    await user.click(within(moodGroup).getByRole('radio', { name: 'Great day' }));
    expect(post).toBeEnabled();

    // Toggling the mood off disables again.
    await user.click(within(moodGroup).getByRole('radio', { name: 'Great day' }));
    expect(post).toBeDisabled();
  });

  it('a category alone does NOT enable Post (body-or-mood rule)', async () => {
    const user = userEvent.setup();
    renderPage();

    const categoryGroup = screen.getByRole('group', { name: 'Categories' });
    await user.click(within(categoryGroup).getByRole('button', { name: 'Meal' }));

    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled();
  });
});

describe('NotesPage — mood and category chips', () => {
  it('mood is single-select with toggle-to-clear (radiogroup/radio)', async () => {
    const user = userEvent.setup();
    renderPage();

    const moodGroup = screen.getByRole('radiogroup', { name: 'Mood' });
    const great = within(moodGroup).getByRole('radio', { name: 'Great day' });
    const tough = within(moodGroup).getByRole('radio', { name: 'Tough day' });

    expect(great).not.toBeChecked();

    await user.click(great);
    expect(great).toBeChecked();

    // Picking another mood moves the selection (single-select).
    await user.click(tough);
    expect(tough).toBeChecked();
    expect(great).not.toBeChecked();

    // Tapping the selected chip clears it (universal toggle rule — a
    // deliberate escape from strict radio semantics; see ChipSelect).
    await user.click(tough);
    expect(tough).not.toBeChecked();
  });

  it('categories multi-toggle independently (aria-pressed in a labeled group)', async () => {
    const user = userEvent.setup();
    renderPage();

    const categoryGroup = screen.getByRole('group', { name: 'Categories' });
    const meal = within(categoryGroup).getByRole('button', { name: 'Meal' });
    const visit = within(categoryGroup).getByRole('button', { name: 'Visit' });

    await user.click(meal);
    await user.click(visit);
    expect(meal).toHaveAttribute('aria-pressed', 'true');
    expect(visit).toHaveAttribute('aria-pressed', 'true');

    // Untap one — the other stays selected.
    await user.click(meal);
    expect(meal).toHaveAttribute('aria-pressed', 'false');
    expect(visit).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('NotesPage — posting', () => {
  it('posts the trimmed body + mood + categories, clears the composer, and fires careNoteAdded on success', async () => {
    mockCreate.mockImplementation((_variables, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), '  Ate all of lunch  ');
    await user.click(
      within(screen.getByRole('radiogroup', { name: 'Mood' })).getByRole('radio', {
        name: 'Good day',
      })
    );
    await user.click(
      within(screen.getByRole('group', { name: 'Categories' })).getByRole('button', {
        name: 'Meal',
      })
    );
    await user.click(screen.getByRole('button', { name: 'Post' }));

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][0]).toEqual({
      circleId: CIRCLE_ID,
      input: { body: 'Ate all of lunch', mood: 'good', categories: ['meal'] },
    });

    // WB8 REGRESSION — category count only. `mood` (user-authored health
    // content) must NOT reach analytics, even though the create request
    // above legitimately sends it to the API. Old code: this call included
    // `mood: 'good'` in the captured payload.
    expect(mockCareNoteAdded).toHaveBeenCalledWith(CIRCLE_ID, {
      categoryCount: 1,
      backdated: false,
      daysBack: 0,
    });
    expect(mockCareNoteAdded.mock.calls[0][1]).not.toHaveProperty('mood');

    // Composer cleared optimistically and folded back into the "Add a note" button.
    expect(screen.queryByRole('button', { name: 'Post' })).not.toBeInTheDocument();
    await user.click(screen.getByTestId('note-composer-expand'));
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled();
  });

  it('preserves the composer input and shows the failure INLINE in the composer (announced, no toast)', async () => {
    mockCreate.mockImplementation((_variables, opts?: { onError?: (e: unknown) => void }) => {
      opts?.onError?.(new Error('boom'));
    });
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Rough evening');
    await user.click(
      within(screen.getByRole('radiogroup', { name: 'Mood' })).getByRole('radio', {
        name: 'Tough day',
      })
    );
    await user.click(screen.getByRole('button', { name: 'Post' }));

    // Input restored — nothing lost.
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toHaveValue('Rough evening');
    expect(
      within(screen.getByRole('radiogroup', { name: 'Mood' })).getByRole('radio', {
        name: 'Tough day',
      })
    ).toBeChecked();

    // Inside the composer's own form, as role="alert" — and NOT a toast, which
    // at 360x640 covers the textarea the user retries from.
    const form = screen.getByRole('textbox', { name: /^Add a note/ }).closest('form') as HTMLFormElement;
    expect(within(form).getByRole('alert')).toHaveTextContent(
      "Couldn't post your note. Your note is still here — try again."
    );
    expect(document.querySelector('[data-toast-region] [data-toast]')).toBeNull();
    // Announced, not focused: focus stays where the user left it.
    expect(document.activeElement?.getAttribute('role')).not.toBe('alert');

    expect(mockCareNoteAdded).not.toHaveBeenCalled();
  });

  it('fires careNotesViewed once on mount', () => {
    renderPage();
    expect(mockCareNotesViewed).toHaveBeenCalledWith(CIRCLE_ID);
  });
});

describe('NotesPage — day grouping', () => {
  it('groups notes by note_date with Today / Yesterday / formatted headings', () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([
        makeNote({ id: 'n-today', note_date: TODAY, body: 'Today note' }),
        makeNote({ id: 'n-yday', note_date: '2026-03-14', body: 'Yesterday note' }),
        makeNote({ id: 'n-old', note_date: '2026-03-10', body: 'Older note' }),
      ])
    );
    renderPage();

    expect(screen.getByRole('heading', { level: 2, name: 'Today' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Yesterday' })).toBeInTheDocument();

    // Non-relative label — computed the same way the page computes it (UTC-noon
    // anchored) so the assertion never depends on the machine timezone.
    const oldLabel = new Intl.DateTimeFormat(i18n.language, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date('2026-03-10T12:00:00Z'));
    expect(screen.getByRole('heading', { level: 2, name: oldLabel })).toBeInTheDocument();

    // Entries sit under their day sections.
    const todaySection = screen.getByRole('region', { name: 'Today' });
    expect(within(todaySection).getByText('Today note')).toBeInTheDocument();
    const ydaySection = screen.getByRole('region', { name: 'Yesterday' });
    expect(within(ydaySection).getByText('Yesterday note')).toBeInTheDocument();
  });

  it('renders mood and category display pills on entries', () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([
        makeNote({ mood: 'great', categories: ['meal', 'visit'], body: 'Full day' }),
      ])
    );
    renderPage();

    const row = rowContaining('Full day');
    expect(within(row).getByText('Great day')).toBeInTheDocument();
    expect(within(row).getByText('Meal')).toBeInTheDocument();
    expect(within(row).getByText('Visit')).toBeInTheDocument();
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Mood strip + `?date=` deep link (docs/plans/notes-first-class.md, Slice 3 +
// the date-param part of Slice 2). `today` is always the mocked
// `notesResult`'s TODAY — never the machine clock — so the week strip and the
// widen/scroll math below are timezone-independent. Day groups get an
// element id (`notes-day-<date>`) that both the strip's onSelectDay and the
// `?date=` effect scroll to; `Element.prototype.scrollIntoView` is stubbed in
// the top-level beforeEach.
// ────────────────────────────────────────────────────────────────────────────
describe('NotesPage — mood strip', () => {
  it('renders the strip above the list using the already-loaded notes (no new request)', () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ note_date: TODAY, mood: 'good', body: 'Good day' })])
    );
    renderCollapsed();

    // Same query the list itself uses — no second call with different args.
    expect(mockUseCareNotes).toHaveBeenCalledTimes(1);
    expect(screen.getByText('This week: 1 good')).toBeInTheDocument();
  });

  it('clicking a day cell scrolls to that day\'s group', async () => {
    const user = userEvent.setup();
    mockUseCareNotes.mockReturnValue(
      notesResult([
        makeNote({ id: 'n-today', note_date: TODAY, mood: 'good', body: 'Today note' }),
      ])
    );
    renderPage();

    const todayHeading = screen.getByRole('heading', { level: 2, name: 'Today' });
    const todaySection = todayHeading.closest('section') as HTMLElement;
    expect(todaySection.id).toBe(`notes-day-${TODAY}`);

    // The strip's own day button carries the mood summary in its name (2026-03-15 is a Sunday).
    await user.click(screen.getByRole('button', { name: /1 good/ }));

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect((Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.instances[0]).toBe(
      todaySection
    );
  });
});

describe('NotesPage — ?date= deep link', () => {
  // TODAY = '2026-03-15'; default window `from` = TODAY - 13d = '2026-03-02'.
  const WITHIN_WINDOW_DATE = '2026-03-12'; // TODAY - 3d, already loaded by default
  const OUTSIDE_WINDOW_DATE = '2026-02-13'; // TODAY - 30d, needs a widen
  const TOO_OLD_DATE = '2025-12-01'; // > 92 days back — beyond the hard cap

  it('email link to a day with no notes: the removed state with the date, and email_link_opened target_found false', async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: 'n-other', note_date: '2026-03-14', body: 'Another day' })])
    );
    renderPage(`/circles/${CIRCLE_ID}/notes?date=${WITHIN_WINDOW_DATE}&src=weekly_digest`);

    await act(async () => {});

    const removed = screen.getByTestId('removed-state');
    expect(within(removed).getByText('This was removed')).toBeInTheDocument();
    expect(within(removed).getByTestId('removed-state-context')).toHaveTextContent(
      /^From your email · /
    );
    expect(mockEmailLinkOpened).toHaveBeenCalledTimes(1);
    expect(mockEmailLinkOpened).toHaveBeenCalledWith({
      type: 'weekly_digest',
      appState: 'signed_in',
      landed: true,
      targetFound: false,
    });
  });

  it('email link to a day that has notes: no removed state, target_found true', async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: 'n-old', note_date: WITHIN_WINDOW_DATE, body: 'Within-window note' })])
    );
    renderPage(`/circles/${CIRCLE_ID}/notes?date=${WITHIN_WINDOW_DATE}&src=weekly_digest`);
    await act(async () => {});
    expect(screen.queryByTestId('removed-state')).not.toBeInTheDocument();
    expect(mockEmailLinkOpened).toHaveBeenCalledWith(expect.objectContaining({ targetFound: true }));
  });

  it('an in-app ?date= jump (no src) to an empty day stays silent: no removed state, no event', async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: 'n-other', note_date: '2026-03-14', body: 'Another day' })])
    );
    renderPage(`/circles/${CIRCLE_ID}/notes?date=${WITHIN_WINDOW_DATE}`);
    await act(async () => {});
    expect(screen.queryByTestId('removed-state')).not.toBeInTheDocument();
    expect(mockEmailLinkOpened).not.toHaveBeenCalled();
  });

  it('scrolls to the group and clears the param when the date is already within the loaded window', async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([
        makeNote({ id: 'n-old', note_date: WITHIN_WINDOW_DATE, body: 'Within-window note' }),
      ])
    );
    renderCollapsed(`/circles/${CIRCLE_ID}/notes?date=${WITHIN_WINDOW_DATE}`);

    await act(async () => {});

    // The window was never widened — the date was already inside the default one.
    for (const [, params] of mockUseCareNotes.mock.calls) {
      expect(params).toBeUndefined();
    }

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    const section = document.getElementById(`notes-day-${WITHIN_WINDOW_DATE}`);
    expect(section).not.toBeNull();
    expect((Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.instances[0]).toBe(
      section
    );

    // The param is removed (replace) so a re-render never re-triggers the scroll.
    expect(screen.getByTestId('location-search')).toHaveTextContent('');
  });

  it('widens the query range to include an out-of-window date, then scrolls', async () => {
    mockUseCareNotes.mockImplementation((_circleId: string, params?: { from?: string }) => {
      if (params?.from && params.from <= OUTSIDE_WINDOW_DATE) {
        return notesResult([
          makeNote({ id: 'n-far', note_date: OUTSIDE_WINDOW_DATE, body: 'Far-back note' }),
        ]);
      }
      return notesResult([makeNote({ id: 'n-today', note_date: TODAY, body: 'Today note' })]);
    });
    renderCollapsed(`/circles/${CIRCLE_ID}/notes?date=${OUTSIDE_WINDOW_DATE}`);

    // First render: default window, no `from` widened yet.
    expect(mockUseCareNotes).toHaveBeenNthCalledWith(1, CIRCLE_ID, undefined);

    await act(async () => {});

    // The widened call actually reached the hook (real request, not a client-side trick).
    expect(mockUseCareNotes.mock.calls.some(([, params]) => params?.from === OUTSIDE_WINDOW_DATE)).toBe(
      true
    );

    const section = document.getElementById(`notes-day-${OUTSIDE_WINDOW_DATE}`);
    expect(section).not.toBeNull();
    expect(screen.getByText('Far-back note')).toBeInTheDocument();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect((Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.instances[0]).toBe(
      section
    );
    expect(screen.getByTestId('location-search')).toHaveTextContent('');
  });

  // BUG (found by notes-mood-strip.spec.ts): `useCareNotes`'s
  // `placeholderData: keepPreviousData` can report `isLoading`/`isFetching`
  // as false for the STALE (pre-widen) query one render before the widened
  // fetch's in-flight state registers. The effect used to gate only on
  // `isLoading || isFetching`, so it would scroll against the OLD groups
  // (`getElementById` → null, a silent no-op), then consume the ref + clear
  // the param — never retrying once the real data with the target group
  // actually landed.
  it('does not consume the deep link on stale placeholder data — only once settled data contains the target group', async () => {
    let call = 0;
    mockUseCareNotes.mockImplementation((_circleId: string, params?: { from?: string }) => {
      call += 1;
      if (!params?.from) {
        // Initial, narrow default window — does not contain the target date.
        return notesResult([makeNote({ note_date: TODAY })]);
      }
      if (call === 2) {
        // The widened `from` was requested, but this render still reports the
        // OLD (pre-widen) data as `isLoading: false, isFetching: false` —
        // exactly the transient `keepPreviousData` window this bug exploited.
        return notesResult([makeNote({ note_date: TODAY })], { isPlaceholderData: true });
      }
      // Settled, non-placeholder data for the widened window — contains the
      // target day group.
      return notesResult([
        makeNote({ id: 'n-far', note_date: OUTSIDE_WINDOW_DATE, body: 'Far-back note' }),
      ]);
    });

    const rendered = render(
      <ToastProvider>
        <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/notes?date=${OUTSIDE_WINDOW_DATE}`]}>
          <LocationProbe />
          <Routes>
            <Route path="/circles/:circleId/notes" element={<NotesPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    );

    await act(async () => {});

    // Still waiting on the placeholder render — must not have scrolled or
    // cleared the param yet.
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    expect(screen.getByTestId('location-search')).toHaveTextContent(
      `date=${OUTSIDE_WINDOW_DATE}`
    );

    // The next render lands with settled, non-placeholder data containing the
    // target group.
    rendered.rerender(
      <ToastProvider>
        <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/notes?date=${OUTSIDE_WINDOW_DATE}`]}>
          <LocationProbe />
          <Routes>
            <Route path="/circles/:circleId/notes" element={<NotesPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    );
    await act(async () => {});

    const section = document.getElementById(`notes-day-${OUTSIDE_WINDOW_DATE}`);
    expect(section).not.toBeNull();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect((Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.instances[0]).toBe(
      section
    );
    expect(screen.getByTestId('location-search')).toHaveTextContent('');
  });

  it('a date older than 92 days widens the base window to a full page AND adds older pages (no cap)', async () => {
    mockUseCareNotes.mockReturnValue(notesResult([makeNote({ note_date: TODAY })]));
    renderPage(`/circles/${CIRCLE_ID}/notes?date=${TOO_OLD_DATE}`);

    await act(async () => {});

    const froms = mockUseCareNotes.mock.calls.map(([, params]) => (params as { from?: string } | undefined)?.from);
    expect(froms).toContain(shiftIso(TODAY, -91));
    expect(Math.max(...mockUseOlder.mock.calls.map((c) => c[2] as number))).toBe(
      olderPagesNeeded(daysBetween(TOO_OLD_DATE, TODAY))
    );
  });

  it('ignores a malformed date param', async () => {
    mockUseCareNotes.mockReturnValue(notesResult([makeNote({ note_date: TODAY })]));
    renderPage(`/circles/${CIRCLE_ID}/notes?date=not-a-date`);

    await act(async () => {});

    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    expect(screen.getByText('Quiet morning, good appetite.')).toBeInTheDocument();
  });
});

describe('NotesPage — empty state', () => {
  it('shows the calm empty state with the composer still visible and no starter chips', () => {
    mockUseCareNotes.mockReturnValue(notesResult([]));
    renderPage();

    expect(screen.getByText('No notes yet')).toBeInTheDocument();
    expect(
      screen.getByText('Jot down how the day went — everyone in the circle can see it.')
    ).toBeInTheDocument();

    // Composer remains the call to action.
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toBeInTheDocument();

    // Calm: only the composer's two labeled chip rows exist — no starter
    // chips or extra CTA groups in the empty state. Mood is a `radiogroup`
    // (ChipSelect, single-select); Categories stays a plain `group` of
    // `aria-pressed` multi-toggle buttons.
    expect(screen.getAllByRole('radiogroup')).toHaveLength(1);
    expect(screen.getAllByRole('group')).toHaveLength(1);
  });
});

describe('NotesPage — view-only', () => {
  it('hides the composer, shows the banner, and keeps the thread readable', () => {
    circleState = { circle: { owner_id: 'owner-1' }, canEdit: false };
    renderPage();

    expect(screen.queryByRole('textbox', { name: /^Add a note/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Post' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'View-only — you can see everything, but changes are off.'
    );

    // Thread still visible, but with no write affordances.
    expect(screen.getByText('Quiet morning, good appetite.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });
});

describe('NotesPage — own-note affordances', () => {
  // Edit/Delete now live behind a MoreMenu (ellipsis trigger, named
  // "Actions for note by <author>" — per-note, not the generic "More") —
  // open it before looking for the item. MoreMenu's own items are
  // `role="menuitem"`, not `role="button"`.
  const MENU_TRIGGER_NAME = /^Actions for note by /;

  async function openRowMenu(row: HTMLElement, user: ReturnType<typeof userEvent.setup>) {
    await user.click(within(row).getByRole('button', { name: MENU_TRIGGER_NAME }));
  }

  it('offers Edit + Delete on own notes only (non-owner sees neither on others)', async () => {
    const user = userEvent.setup();
    mockUseCareNotes.mockReturnValue(
      notesResult([
        makeNote({ id: 'mine', body: 'My note', author_id: 'user-1' }),
        makeNote({
          id: 'theirs',
          body: 'Their note',
          author_id: 'user-2',
          author: { id: 'user-2', first_name: 'Ben', last_name: 'Reyes' },
        }),
      ])
    );
    renderPage();

    const mine = rowContaining('My note');
    await openRowMenu(mine, user);
    expect(within(mine).getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(within(mine).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();

    // Own note has no delete affordance shown twice, and the OTHER row (not
    // own, not owner) gets no menu trigger at all — nothing to open.
    const theirs = rowContaining('Their note');
    expect(within(theirs).queryByRole('button', { name: MENU_TRIGGER_NAME })).not.toBeInTheDocument();
  });

  it('lets the circle owner delete (but not edit) any note', async () => {
    currentUserId = 'owner-1';
    const user = userEvent.setup();
    mockUseCareNotes.mockReturnValue(
      notesResult([
        makeNote({
          id: 'theirs',
          body: 'Their note',
          author_id: 'user-2',
          author: { id: 'user-2', first_name: 'Ben', last_name: 'Reyes' },
        }),
      ])
    );
    renderPage();

    const theirs = rowContaining('Their note');
    await openRowMenu(theirs, user);
    expect(within(theirs).queryByRole('menuitem', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(theirs).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  it('edits an own note inline and saves via useUpdateCareNote (explicit values, null clears)', async () => {
    mockUpdate.mockImplementation((_variables, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: 'mine', body: 'Original text', mood: 'okay' })])
    );
    const user = userEvent.setup();
    renderPage();

    await openRowMenu(rowContaining('Original text'), user);
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));

    // One editing surface at a time: the create composer hides during the edit,
    // so the only note field on the page is the inline editor.
    const fields = screen.getAllByLabelText(/^Add a note/);
    expect(fields).toHaveLength(1);
    const editField = fields[0] as HTMLTextAreaElement;
    expect(editField.value).toBe('Original text');

    await user.clear(editField);
    await user.type(editField, 'Corrected text');
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0][0]).toEqual({
      circleId: CIRCLE_ID,
      noteId: 'mine',
      input: { body: 'Corrected text', mood: 'okay', categories: [] },
    });
    // Mirrors careNoteAdded: category COUNT only, never mood/body.
    expect(mockCareNoteUpdated).toHaveBeenCalledWith(CIRCLE_ID, {
      categoryCount: 0,
      backdated: false,
      daysBack: 0,
    });
  });

  it('deletes an own note through the confirm dialog', async () => {
    mockDelete.mockImplementation((_variables, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    const user = userEvent.setup();
    renderPage();

    await openRowMenu(rowContaining('Quiet morning, good appetite.'), user);
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));

    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText('This note will be removed for everyone in the circle.')
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete.mock.calls[0][0]).toEqual({ circleId: CIRCLE_ID, noteId: 'note-1' });
    expect(mockCareNoteDeleted).toHaveBeenCalledWith(CIRCLE_ID);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// DOUBLE SUBMIT — a duplicated care note. The composer's own guard
// (`if (!canSubmit || submitting) return`) is `createMutation.isPending`
// arriving as a prop: React Query state, committed a render AFTER the submit
// that started the request. Two submits in the SAME tick both read the same
// pre-clear `draft` (the optimistic `setDraft(EMPTY_NOTE_DRAFT)` has not
// committed either), so the page posts the same note twice.
//
// `submitFormTwice` dispatches both inside one `act()` with no render in
// between; two awaited `userEvent.click`s would let React commit and would pass
// against a state-flag "fix".
// ────────────────────────────────────────────────────────────────────────────
describe('NotesPage — double submit', () => {
  function composerForm(): HTMLFormElement {
    const form = screen.getByRole('textbox', { name: /^Add a note/ }).closest('form');
    if (!(form instanceof HTMLFormElement)) throw new Error('composer form not found');
    return form;
  }

  it('posts ONE note when the composer is submitted twice in one tick', async () => {
    const user = userEvent.setup();
    // No callbacks fired: the request is still in flight when the second
    // submit arrives, which is the only state in which the guard is under test.
    mockCreate.mockImplementation(() => {});
    renderPage();

    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Ate all of lunch');
    await submitFormTwice(composerForm());

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCareNoteAdded).not.toHaveBeenCalled();
  });

  it('still posts on a genuine RESUBMIT after the first attempt failed', async () => {
    const user = userEvent.setup();
    let pending: { onError?: (e: unknown) => void; onSettled?: () => void } | undefined;
    mockCreate.mockImplementation((_variables, opts) => {
      pending = opts;
    });
    renderPage();

    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Ate all of lunch');
    await submitFormTwice(composerForm());
    expect(mockCreate).toHaveBeenCalledTimes(1);

    // The request comes back a failure: the page restores the draft, so the
    // composer is valid again and the retry must be allowed through.
    await act(async () => {
      pending?.onError?.(new Error('500'));
      pending?.onSettled?.();
    });

    expect(within(composerForm()).getByRole('alert')).toBeInTheDocument();

    await submitFormTwice(composerForm());
    expect(mockCreate).toHaveBeenCalledTimes(2);
    // The retry clears the previous failure (a new one mounts if it fails too); the composer folds
    // back into its button while the request is in flight.
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('NotesPage — backdating (Date row)', () => {
  async function openRowMenu(row: HTMLElement, user: ReturnType<typeof userEvent.setup>) {
    await user.click(within(row).getByRole('button', { name: /^Actions for note by / }));
  }
  const dateInput = () => screen.getByLabelText(/^Date/) as HTMLInputElement;

  it('shows the Date row defaulting to Today, capped at the recipient-TZ today, no reset action', () => {
    renderPage();
    expect(dateInput()).toHaveValue(TODAY);
    expect(dateInput()).toHaveAttribute('max', TODAY);
    expect(screen.getByText('Today', { selector: 'p, span' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset to today' })).not.toBeInTheDocument();
  });

  it('sends NO note_date when posting for today', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Quiet');
    await user.click(screen.getByRole('button', { name: 'Post' }));
    expect(mockCreate.mock.calls[0][0].input).toEqual({ body: 'Quiet' });
  });

  it('picking a past day shows Reset to today; reset returns to today and sends nothing', async () => {
    const user = userEvent.setup();
    renderPage();
    fireEvent.change(dateInput(), { target: { value: '2026-03-01' } });
    expect(dateInput()).toHaveValue('2026-03-01');
    await user.click(screen.getByRole('button', { name: 'Reset to today' }));
    expect(dateInput()).toHaveValue(TODAY);
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'x');
    await user.click(screen.getByRole('button', { name: 'Post' }));
    expect(mockCreate.mock.calls[0][0].input).not.toHaveProperty('note_date');
  });

  it('refuses a future day with the inline error and keeps today', () => {
    renderPage();
    fireEvent.change(dateInput(), { target: { value: '2026-03-16' } });
    expect(screen.getByText('Pick today or an earlier date.')).toBeInTheDocument();
    expect(dateInput()).toHaveValue(TODAY);
  });

  it('posts a backdated note with note_date, widens + scrolls to its day, fires analytics without the date', async () => {
    mockCreate.mockImplementation((_v, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    const target = '2025-12-25';
    mockUseCareNotes.mockImplementation(() =>
      notesResult([
        makeNote({ id: 'n-today', note_date: TODAY, body: 'Today note' }),
        makeNote({ id: 'n-old', note_date: target, body: 'Old note' }),
      ])
    );
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Private fall details');
    fireEvent.change(dateInput(), { target: { value: target } });
    await user.click(screen.getByRole('button', { name: 'Post' }));
    await act(async () => {});

    expect(mockCreate.mock.calls[0][0].input).toEqual({
      body: 'Private fall details',
      note_date: target,
    });
    expect(mockCareNoteAdded).toHaveBeenCalledWith(CIRCLE_ID, {
      categoryCount: 0,
      backdated: true,
      daysBack: daysBetween(target, TODAY),
    });
    expect(JSON.stringify(mockCareNoteAdded.mock.calls)).not.toContain('2025');
    // Widened to reach it (older pages) and scrolled to the group.
    expect(Math.max(...mockUseOlder.mock.calls.map((c) => c[2] as number))).toBe(
      olderPagesNeeded(daysBetween(target, TODAY))
    );
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('edit: Date row prefilled with the note date; unchanged sends no note_date', async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: 'mine', note_date: '2026-03-10', body: 'Original text' })])
    );
    const user = userEvent.setup();
    renderPage();
    await openRowMenu(rowContaining('Original text'), user);
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(dateInput()).toHaveValue('2026-03-10');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(mockUpdate.mock.calls[0][0].input).not.toHaveProperty('note_date');
  });

  it('edit: changing the date sends note_date and fires careNoteUpdated with the flags', async () => {
    mockUpdate.mockImplementation((_v, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: 'mine', note_date: TODAY, body: 'Original text' })])
    );
    const user = userEvent.setup();
    renderPage();
    await openRowMenu(rowContaining('Original text'), user);
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    fireEvent.change(dateInput(), { target: { value: '2026-03-08' } });
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(mockUpdate.mock.calls[0][0].input).toMatchObject({ note_date: '2026-03-08' });
    expect(mockCareNoteUpdated).toHaveBeenCalledWith(CIRCLE_ID, {
      categoryCount: 0,
      backdated: true,
      daysBack: 7,
    });
  });
});

describe('NotesPage — Show older notes', () => {
  it('one press widens the base window straight to a full 92-day page (then older pages, no cap)', async () => {
    const user = userEvent.setup();
    renderPage();
    // The default mock holds only today's note, so the widened window brings nothing new and
    // the first older page is requested in the same press (one tap, a visible result).
    await user.click(screen.getByTestId('notes-show-older'));
    const lastFrom = mockUseCareNotes.mock.calls.at(-1)![1] as { from: string };
    expect(lastFrom.from).toBe(shiftIso(TODAY, -91));
    expect(mockCareNotesOlderLoaded).toHaveBeenCalledTimes(1);
    expect(mockCareNotesOlderLoaded).toHaveBeenLastCalledWith({ page: 1 });
    expect(mockUseOlder.mock.calls.at(-1)![2]).toBe(1);
    // Now each press is one 92-day page, indefinitely.
    for (let page = 2; page <= 6; page++) {
      await user.click(screen.getByTestId('notes-show-older'));
      expect(mockCareNotesOlderLoaded).toHaveBeenLastCalledWith({ page });
      expect(mockUseOlder.mock.calls.at(-1)![2]).toBe(page);
    }
  });

  it('renders older notes after the base ones and shows "No older notes" when a page is empty', async () => {
    mockUseOlder.mockReturnValue({
      notes: [makeNote({ id: 'z', note_date: '2025-01-02', body: 'Ancient note' })],
      isFetching: false,
      isError: false,
      reachedEnd: false,
    });
    const { rerender } = renderPage();
    expect(screen.getByText('Ancient note')).toBeInTheDocument();
    mockUseOlder.mockReturnValue({ notes: [], isFetching: false, isError: false, reachedEnd: true });
    rerender(
      <ToastProvider>
        <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/notes`]}>
          <Routes>
            <Route path="/circles/:circleId/notes" element={<NotesPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    );
    expect(screen.getByTestId('notes-no-older')).toHaveTextContent('No older notes');
    expect(screen.queryByTestId('notes-show-older')).not.toBeInTheDocument();
  });

  it('is reachable from the empty state too (an old note with nothing recent)', () => {
    mockUseCareNotes.mockReturnValue(notesResult([]));
    renderPage();
    expect(screen.getByTestId('notes-show-older')).toBeInTheDocument();
  });
});

// Owner bug (TestFlight 1.4.1 (5), same control on web): a circle whose only note is 5 days old.
// "Show older notes" widened the base window by 14 days per press; with nothing in that range
// nothing changed, and "No older notes" only appeared after ~6 presses. One press must now always
// show a result.
describe('NotesPage — Show older notes: one press always produces a visible result', () => {
  // A fake server: the base window holds the notes on/after `from` (server default = the last 14
  // days), each older page its own 92-day range. Results are cached per window (stable references,
  // as react-query gives them).
  let all: CareNote[] = [];
  const baseCache = new Map<string, unknown>();
  const olderCache = new Map<string, unknown>();
  const DEFAULT_FROM = shiftIso(TODAY, -13);

  beforeEach(() => {
    baseCache.clear();
    olderCache.clear();
    mockUseCareNotes.mockImplementation((_c: string, params?: { from?: string }) => {
      const floor = params?.from ?? DEFAULT_FROM;
      if (!baseCache.has(floor)) {
        baseCache.set(floor, notesResult(all.filter((n) => n.note_date >= floor)));
      }
      return baseCache.get(floor);
    });
    mockUseOlder.mockImplementation((_c: string, today: string | undefined, pages: number) => {
      const key = `${today}:${pages}`;
      if (!olderCache.has(key)) {
        const perPage = Array.from({ length: today ? pages : 0 }, (_, i) => {
          const r = olderPageRange(today!, i + 1);
          return all.filter((n) => n.note_date >= r.from && n.note_date <= r.to);
        });
        olderCache.set(key, {
          notes: perPage.flat(),
          isFetching: false,
          isError: false,
          reachedEnd: perPage.length > 0 && perPage[perPage.length - 1].length === 0,
        });
      }
      return olderCache.get(key);
    });
  });

  it('the only note is 5 days old: one press says "No older notes" and the control is gone', async () => {
    const user = userEvent.setup();
    all = [makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' })];
    renderPage();
    expect(screen.getByText('Five days ago')).toBeInTheDocument();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByTestId('notes-no-older')).toHaveTextContent('No older notes');
    expect(screen.queryByTestId('notes-show-older')).not.toBeInTheDocument();
    expect(screen.getByText('Five days ago')).toBeInTheDocument();
    // The automatic step past the base window is a real older-page load: tracked as page 1.
    expect(mockCareNotesOlderLoaded).toHaveBeenCalledTimes(1);
    expect(mockCareNotesOlderLoaded).toHaveBeenLastCalledWith({ page: 1 });
  });

  it('an older note 60 days back: one press shows it', async () => {
    const user = userEvent.setup();
    all = [
      makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' }),
      makeNote({ id: 'sixty', note_date: shiftIso(TODAY, -60), body: 'Sixty days ago' }),
    ];
    renderPage();
    expect(screen.queryByText('Sixty days ago')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByText('Sixty days ago')).toBeInTheDocument();
    // New notes appeared, so no older page was fetched; the control stays for further history.
    expect(mockCareNotesOlderLoaded).not.toHaveBeenCalled();
    expect(screen.getByTestId('notes-show-older')).toBeInTheDocument();
  });

  it('a note 150 days back (past the base window): one press shows it', async () => {
    const user = userEvent.setup();
    all = [
      makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' }),
      makeNote({ id: 'old', note_date: shiftIso(TODAY, -150), body: 'Long ago' }),
    ];
    renderPage();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByText('Long ago')).toBeInTheDocument();
    expect(mockCareNotesOlderLoaded).toHaveBeenLastCalledWith({ page: 1 });
  });

  it('shows the busy state (disabled, aria-busy) while the widened window is still loading', async () => {
    const user = userEvent.setup();
    all = [makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' })];
    const placeholder = notesResult(all, { isPlaceholderData: true, isFetching: true });
    const base = notesResult(all);
    mockUseCareNotes.mockImplementation((_c: string, params?: { from?: string }) =>
      params?.from ? placeholder : base
    );
    renderPage();
    await user.click(screen.getByTestId('notes-show-older'));
    const control = screen.getByTestId('notes-show-older');
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('notes-no-older')).not.toBeInTheDocument();
    expect(mockCareNotesOlderLoaded).not.toHaveBeenCalled();
  });
});

// ONE ADD PATTERN (owner 2026-11-08, mobile parity): the header action "Add a note" opens the
// composer and scrolls it into view; "Add a note" moved from the top to the END of the loaded
// notes, just above "Show older notes" / "No older notes": OUTLINE with notes, FILLED when empty.
describe('NotesPage — one add pattern', () => {
  it('the header action is "Add a note": it opens the composer and scrolls it into view', async () => {
    const user = userEvent.setup();
    renderCollapsed();
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    // The masthead draws it twice (round below xl, labelled at xl); either one.
    const header = screen.getAllByRole('button', { name: 'Add a note' }).filter(
      (b) => b.getAttribute('data-testid') !== 'note-composer-expand'
    );
    expect(header.length).toBeGreaterThan(0);
    await user.click(header[0]);
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toBeInTheDocument();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('with notes: the in-page button is OUTLINE, after the notes and just above "Show older notes"', () => {
    renderCollapsed();
    const add = screen.getByTestId('note-composer-expand');
    expect(add.className).toContain('border-primary-outline');
    const note = screen.getByText(makeNote().body as string);
    expect(note.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const older = screen.getByTestId('notes-show-older');
    expect(add.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the composer opens in that same place, below the notes', async () => {
    const user = userEvent.setup();
    renderCollapsed();
    await user.click(screen.getByTestId('note-composer-expand'));
    const field = screen.getByRole('textbox', { name: /^Add a note/ });
    const note = screen.getByText(makeNote().body as string);
    expect(note.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('no notes: the FILLED primary, the empty page’s single action', () => {
    mockUseCareNotes.mockReturnValue(notesResult([]));
    renderCollapsed();
    const add = screen.getByTestId('note-composer-expand');
    expect(add.className).toContain('bg-primary-fill');
  });

  it('a view-only member: no header action and no button', () => {
    circleState = { circle: { owner_id: 'owner-1' }, canEdit: false };
    renderCollapsed();
    expect(screen.queryByRole('button', { name: 'Add a note' })).not.toBeInTheDocument();
  });
});

// Owner decision 2026-11-09 (mobile parity: NotesTab): with the server's additive `oldest_note_date`,
// "Show older notes" hides when nothing older exists, and one press reaches the next older note even
// across a gap longer than one 92-day page. Field ABSENT (backend not yet deployed) = the old paging.
describe('NotesPage — Show older notes with the server\'s oldest_note_date', () => {
  let all: CareNote[] = [];
  let withOldest = true;
  const baseCache = new Map<string, unknown>();
  const olderCache = new Map<string, unknown>();
  const DEFAULT_FROM = shiftIso(TODAY, -13);
  const oldestOf = () => (all.length === 0 ? null : all.map((n) => n.note_date).sort()[0]);

  beforeEach(() => {
    baseCache.clear();
    olderCache.clear();
    withOldest = true;
    mockUseCareNotes.mockImplementation((_c: string, params?: { from?: string }) => {
      const floor = params?.from ?? DEFAULT_FROM;
      if (!baseCache.has(floor)) {
        const r = notesResult(all.filter((n) => n.note_date >= floor));
        baseCache.set(floor, {
          ...r,
          data: { ...r.data, ...(withOldest ? { oldest_note_date: oldestOf() } : {}) },
        });
      }
      return baseCache.get(floor);
    });
    mockUseOlder.mockImplementation((_c: string, today: string | undefined, pages: number) => {
      const key = `${today}:${pages}`;
      if (!olderCache.has(key)) {
        const perPage = Array.from({ length: today ? pages : 0 }, (_, i) => {
          const r = olderPageRange(today!, i + 1);
          return all.filter((n) => n.note_date >= r.from && n.note_date <= r.to);
        });
        olderCache.set(key, {
          notes: perPage.flat(),
          isFetching: false,
          isError: false,
          reachedEnd: perPage.length > 0 && perPage[perPage.length - 1].length === 0,
        });
      }
      return olderCache.get(key);
    });
  });

  const lastOlderPages = () => mockUseOlder.mock.calls.at(-1)![2] as number;

  it('nothing older than the loaded window: no "Show older notes" and no "No older notes" (calm: nothing)', () => {
    all = [makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' })];
    renderPage();
    expect(screen.getByText('Five days ago')).toBeInTheDocument();
    expect(screen.queryByTestId('notes-show-older')).not.toBeInTheDocument();
    expect(screen.queryByTestId('notes-no-older')).not.toBeInTheDocument();
    expect(mockCareNotesOlderLoaded).not.toHaveBeenCalled();
  });

  it('a circle with no notes at all (oldest null): no "Show older notes" on the empty state', () => {
    all = [];
    renderPage();
    expect(screen.queryByTestId('notes-show-older')).not.toBeInTheDocument();
    expect(screen.queryByTestId('notes-no-older')).not.toBeInTheDocument();
  });

  it('a gap of 400 days (> one 92-day page): ONE press shows the next older note', async () => {
    const user = userEvent.setup();
    all = [
      makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' }),
      makeNote({ id: 'old', note_date: shiftIso(TODAY, -400), body: 'Over a year ago' }),
    ];
    renderPage();
    expect(screen.queryByText('Over a year ago')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByText('Over a year ago')).toBeInTheDocument();
    expect(screen.queryByTestId('notes-show-older')).not.toBeInTheDocument();
    expect(screen.getByTestId('notes-no-older')).toHaveTextContent('No older notes');
    expect(mockCareNotesOlderLoaded).toHaveBeenLastCalledWith({ page: lastOlderPages() });
    expect(lastOlderPages()).toBeGreaterThanOrEqual(4);
  });

  it('a gap of two years: still ONE press (batched page steps)', async () => {
    const user = userEvent.setup();
    all = [
      makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' }),
      makeNote({ id: 'ancient', note_date: shiftIso(TODAY, -740), body: 'Two years ago' }),
    ];
    renderPage();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByText('Two years ago')).toBeInTheDocument();
    for (const [arg] of mockCareNotesOlderLoaded.mock.calls) {
      expect(Object.keys(arg as object)).toEqual(['page']);
    }
  });

  it('stops at the NEXT older note, not the oldest: a later press jumps the following gap', async () => {
    const user = userEvent.setup();
    all = [
      makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' }),
      makeNote({ id: 'mid', note_date: shiftIso(TODAY, -170), body: 'Autumn' }),
      makeNote({ id: 'ancient', note_date: shiftIso(TODAY, -740), body: 'Two years ago' }),
    ];
    renderPage();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByText('Autumn')).toBeInTheDocument();
    expect(screen.queryByText('Two years ago')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByText('Two years ago')).toBeInTheDocument();
  });

  it('an older note inside the 92-day base window: one press widens and shows it; no older page', async () => {
    const user = userEvent.setup();
    all = [
      makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' }),
      makeNote({ id: 'sixty', note_date: shiftIso(TODAY, -60), body: 'Sixty days ago' }),
    ];
    renderPage();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByText('Sixty days ago')).toBeInTheDocument();
    expect(mockCareNotesOlderLoaded).not.toHaveBeenCalled();
    expect(screen.getByTestId('notes-no-older')).toBeInTheDocument();
  });

  it('FIELD ABSENT (older backend): the old paging exactly (offered; one press -> page 1 -> "No older notes")', async () => {
    const user = userEvent.setup();
    withOldest = false;
    all = [makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' })];
    renderPage();
    expect(screen.getByTestId('notes-show-older')).toBeInTheDocument();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.getByTestId('notes-no-older')).toBeInTheDocument();
    expect(mockCareNotesOlderLoaded).toHaveBeenCalledTimes(1);
    expect(mockCareNotesOlderLoaded).toHaveBeenLastCalledWith({ page: 1 });
  });

  it('FIELD ABSENT with a 400-day gap: the old behaviour (an empty page ends in "No older notes")', async () => {
    const user = userEvent.setup();
    withOldest = false;
    all = [
      makeNote({ id: 'recent', note_date: shiftIso(TODAY, -5), body: 'Five days ago' }),
      makeNote({ id: 'old', note_date: shiftIso(TODAY, -400), body: 'Over a year ago' }),
    ];
    renderPage();
    await user.click(screen.getByTestId('notes-show-older'));
    expect(screen.queryByText('Over a year ago')).not.toBeInTheDocument();
    expect(screen.getByTestId('notes-no-older')).toBeInTheDocument();
    expect(mockCareNotesOlderLoaded).toHaveBeenCalledTimes(1);
  });
});


// BH-024: the post settles AFTER the user left the Notes page. Per-call mutate callbacks are not
// delivered to an unmounted component, so the failure used to vanish: no toast, draft gone.
describe('NotesPage — a post that settles after leaving the page (BH-024)', () => {
  type Opts = { onSuccess?: (v?: unknown) => void; onError?: (e: unknown) => void };

  function renderWithNav() {
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/notes`]}>
          <Link to={`/circles/${CIRCLE_ID}/today`}>go-today</Link>
          <Link to={`/circles/${CIRCLE_ID}/notes`}>go-notes</Link>
          <Routes>
            <Route path="/circles/:circleId/notes" element={<NotesPage />} />
            <Route path="/circles/:circleId/today" element={<div>Today page</div>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    );
  }

  async function postThenLeave(): Promise<Opts> {
    const user = userEvent.setup();
    let opts: Opts = {};
    mockCreate.mockImplementation((_v, o: Opts) => {
      opts = o;
    });
    renderWithNav();
    fireEvent.click(screen.getByTestId('note-composer-expand'));
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Skipped dinner');
    await user.click(screen.getByRole('button', { name: 'Post' }));
    expect(mockCreate).toHaveBeenCalledTimes(1);
    await user.click(screen.getByText('go-today'));
    expect(screen.getByText('Today page')).toBeInTheDocument();
    return opts;
  }

  beforeEach(() => clearParkedNoteDrafts());

  it('positive: a failure after leaving shows an error toast', async () => {
    const opts = await postThenLeave();
    await act(async () => {
      opts.onError?.(new Error('network'));
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(document.body.textContent).toMatch(i18n.t('notes:composer.errorPosting') as string);
  });

  it('positive: the unsent draft is back in the composer when the user returns', async () => {
    const user = userEvent.setup();
    const opts = await postThenLeave();
    await act(async () => {
      opts.onError?.(new Error('network'));
    });
    await user.click(screen.getByText('go-notes'));
    expect(screen.getByRole('textbox', { name: /^Add a note/ })).toHaveValue('Skipped dinner');
  });

  it('positive: a success after leaving still fires care_note_added (once, counts only)', async () => {
    const opts = await postThenLeave();
    await act(async () => {
      opts.onSuccess?.();
    });
    expect(mockCareNoteAdded).toHaveBeenCalledTimes(1);
    expect(mockCareNoteAdded).toHaveBeenCalledWith(CIRCLE_ID, {
      categoryCount: 0,
      backdated: false,
      daysBack: 0,
    });
  });

  it('negative: a success after leaving shows no error toast and parks no draft', async () => {
    const user = userEvent.setup();
    const opts = await postThenLeave();
    await act(async () => {
      opts.onSuccess?.();
    });
    expect(document.body.textContent).not.toMatch(i18n.t('notes:composer.errorPosting') as string);
    await user.click(screen.getByText('go-notes'));
    expect(screen.queryByDisplayValue('Skipped dinner')).not.toBeInTheDocument();
  });

  it('negative: a failure that settles after the session ended (signed out) parks nothing', async () => {
    const user = userEvent.setup();
    const opts = await postThenLeave();
    // Forced sign-out: the teardown runs before the 401 rejects the post.
    currentUserId = undefined;
    await act(async () => {
      opts.onError?.(new Error('unauthorized'));
    });
    // Same user signs back in to the same circle in this tab.
    currentUserId = 'user-1';
    await user.click(screen.getByText('go-notes'));
    expect(screen.queryByDisplayValue('Skipped dinner')).not.toBeInTheDocument();
  });

  it('negative: a different user signed in when the user returns gets no parked draft', async () => {
    const user = userEvent.setup();
    const opts = await postThenLeave();
    await act(async () => {
      opts.onError?.(new Error('network'));
    });
    currentUserId = 'user-2';
    await user.click(screen.getByText('go-notes'));
    expect(screen.queryByDisplayValue('Skipped dinner')).not.toBeInTheDocument();
  });

  it('negative: a failure after leaving fires no care_note_added', async () => {
    const opts = await postThenLeave();
    await act(async () => {
      opts.onError?.(new Error('network'));
    });
    expect(mockCareNoteAdded).not.toHaveBeenCalled();
  });

  it('negative: a failure while STILL on the page keeps the inline error, not a toast', async () => {
    const user = userEvent.setup();
    let opts: Opts = {};
    mockCreate.mockImplementation((_v, o: Opts) => {
      opts = o;
    });
    renderPage();
    await user.type(screen.getByRole('textbox', { name: /^Add a note/ }), 'Still here');
    await user.click(screen.getByRole('button', { name: 'Post' }));
    await act(async () => {
      opts.onError?.(new Error('network'));
    });
    const form = screen.getByRole('textbox', { name: /^Add a note/ }).closest('form') as HTMLElement;
    // Exactly one alert, and it lives in the composer (a toast would be a second, outside it).
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(form).getByRole('alert')).toBeInTheDocument();
  });
});

// ── "Draft restored · Discard" (owner 2026-11-16) ─────────────────────────────
// The line shows only when the composer was pre-filled with a RESTORED draft (PK9 session draft or
// the BH-024 parked note), stays while the user edits, and goes on post / discard / emptied by hand.
// Discard clears body, mood, categories and date plus the stored copy, for THIS circle only.
// Twin of mobile NotesTab.test.tsx "restored draft line".
describe('NotesPage — restored draft line', () => {
  const OTHER_CIRCLE = 'circle-2';
  const textbox = () => screen.getByRole('textbox', { name: /^Add a note/ });
  const line = () => screen.queryByTestId('draft-restored-notice');

  function renderCircle(circleId: string) {
    const utils = render(
      <ToastProvider>
        <MemoryRouter initialEntries={[`/circles/${circleId}/notes`]}>
          <Routes>
            <Route path="/circles/:circleId/notes" element={<NotesPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    );
    const trigger = within(utils.container).queryByTestId('note-composer-expand');
    if (trigger) fireEvent.click(trigger);
    return utils;
  }

  /** Type into each circle's composer, force a sign-out (session draft saved), unmount. */
  function sessionRestoreSetup(entries: Array<[string, string]>): void {
    const views = entries.map(([circleId, text]) => {
      const v = renderCircle(circleId);
      // Two pages mounted at once share the composer's element ids (one per page in real use), so
      // the label only names the first one: reach each page's own textarea directly.
      const area = v.container.querySelector('textarea') as HTMLTextAreaElement;
      fireEvent.change(area, { target: { value: text } });
      return v;
    });
    saveDraftsForForcedSignOut('user-1');
    onSessionEnded();
    views.forEach((v) => v.unmount());
  }

  beforeEach(() => {
    sessionStorage.clear();
    clearParkedNoteDrafts();
  });

  it('P: a session-restored draft shows the line (polite status, labelled Discard), no toast', () => {
    sessionRestoreSetup([[CIRCLE_ID, 'Slept badly']]);
    renderCircle(CIRCLE_ID);
    expect(textbox()).toHaveValue('Slept badly');
    expect(line()).toBeInTheDocument();
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Draft restored');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('button', { name: 'Discard restored draft' })).toHaveTextContent('Discard');
    // The generic PK9 toast is replaced by the inline line here.
    expect(screen.queryByText(i18n.t('common:draftRestored') as string)).not.toBeInTheDocument();
    expect(mockNoteDraftRestored).toHaveBeenCalledTimes(1);
    expect(mockNoteDraftRestored).toHaveBeenCalledWith({ source: 'session' });
  });

  it('P: a failed-post (parked) draft shows the line and fires source failed_post', () => {
    parkNoteDraft(CIRCLE_ID, 'user-1', { body: 'Skipped dinner', mood: null, categories: [], noteDate: null });
    renderCircle(CIRCLE_ID);
    expect(textbox()).toHaveValue('Skipped dinner');
    expect(line()).toBeInTheDocument();
    expect(mockNoteDraftRestored).toHaveBeenCalledWith({ source: 'failed_post' });
  });

  it('P: the line stays while the user edits the restored draft', async () => {
    const user = userEvent.setup();
    parkNoteDraft(CIRCLE_ID, 'user-1', { body: 'Skipped dinner', mood: null, categories: [], noteDate: null });
    renderCircle(CIRCLE_ID);
    await user.type(textbox(), ', ate later');
    expect(line()).toBeInTheDocument();
  });

  it('P: Discard clears body, mood, categories and date, and the parked draft does not come back', async () => {
    const user = userEvent.setup();
    parkNoteDraft(CIRCLE_ID, 'user-1', {
      body: 'Skipped dinner',
      mood: 'tough',
      categories: ['meal'],
      noteDate: '2026-03-10',
    });
    const first = renderCircle(CIRCLE_ID);
    await user.click(screen.getByRole('button', { name: 'Discard restored draft' }));
    expect(line()).not.toBeInTheDocument();
    // Collapsed back to "Add a note", with focus handed to it.
    expect(screen.queryByRole('textbox', { name: /^Add a note/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('note-composer-expand')).toHaveFocus();
    fireEvent.click(screen.getByTestId('note-composer-expand'));
    expect(textbox()).toHaveValue('');
    expect(screen.getByLabelText(/^Date/)).toHaveValue(TODAY);
    const moodGroup = screen.getByRole('radiogroup', { name: 'Mood' });
    expect(within(moodGroup).getByRole('radio', { name: 'Tough day' })).not.toBeChecked();
    const categoryGroup = screen.getByRole('group', { name: 'Categories' });
    expect(within(categoryGroup).getByRole('button', { name: 'Meal' })).toHaveAttribute('aria-pressed', 'false');
    expect(mockNoteDraftDiscarded).toHaveBeenCalledTimes(1);
    expect(mockNoteDraftDiscarded).toHaveBeenCalledWith({ source: 'failed_post' });
    expect(mockCreate).not.toHaveBeenCalled();
    first.unmount();

    renderCircle(CIRCLE_ID);
    expect(line()).not.toBeInTheDocument();
    expect(textbox()).toHaveValue('');
  });

  it('P: Discard of a session draft leaves nothing stored for the next forced sign-out / remount', async () => {
    const user = userEvent.setup();
    sessionRestoreSetup([[CIRCLE_ID, 'Slept badly']]);
    const v = renderCircle(CIRCLE_ID);
    await user.click(screen.getByRole('button', { name: 'Discard restored draft' }));
    expect(mockNoteDraftDiscarded).toHaveBeenCalledWith({ source: 'session' });
    saveDraftsForForcedSignOut('user-1');
    onSessionEnded();
    v.unmount();
    expect(sessionStorage.length).toBe(0);
    renderCircle(CIRCLE_ID);
    expect(textbox()).toHaveValue('');
    expect(line()).not.toBeInTheDocument();
  });

  it('N: fresh typing shows no line and fires no restore event', async () => {
    const user = userEvent.setup();
    renderCircle(CIRCLE_ID);
    await user.type(textbox(), 'Typed just now');
    expect(line()).not.toBeInTheDocument();
    expect(mockNoteDraftRestored).not.toHaveBeenCalled();
  });

  it('N: posting a restored draft works and the line goes away (no discard event)', async () => {
    const user = userEvent.setup();
    mockCreate.mockImplementation((_v, o: { onSuccess?: () => void }) => o.onSuccess?.());
    parkNoteDraft(CIRCLE_ID, 'user-1', { body: 'Skipped dinner', mood: null, categories: [], noteDate: null });
    renderCircle(CIRCLE_ID);
    await user.click(screen.getByRole('button', { name: 'Post' }));
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][0].input).toEqual({ body: 'Skipped dinner' });
    expect(line()).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('note-composer-expand'));
    await user.type(textbox(), 'A new one');
    expect(line()).not.toBeInTheDocument();
    expect(mockNoteDraftDiscarded).not.toHaveBeenCalled();
  });

  it('N: emptying the restored text by hand hides the line, and new typing does not bring it back', async () => {
    const user = userEvent.setup();
    parkNoteDraft(CIRCLE_ID, 'user-1', { body: 'Skipped dinner', mood: null, categories: [], noteDate: null });
    renderCircle(CIRCLE_ID);
    await user.clear(textbox());
    expect(line()).not.toBeInTheDocument();
    const trigger = screen.queryByTestId('note-composer-expand');
    if (trigger) fireEvent.click(trigger);
    await user.type(textbox(), 'Mine now');
    expect(line()).not.toBeInTheDocument();
  });

  it("N: Discard in circle A does not touch circle B's parked draft", async () => {
    const user = userEvent.setup();
    parkNoteDraft(CIRCLE_ID, 'user-1', { body: 'A words', mood: null, categories: [], noteDate: null });
    parkNoteDraft(OTHER_CIRCLE, 'user-1', { body: 'B words', mood: null, categories: [], noteDate: null });
    const a = renderCircle(CIRCLE_ID);
    await user.click(screen.getByRole('button', { name: 'Discard restored draft' }));
    a.unmount();
    renderCircle(OTHER_CIRCLE);
    expect(textbox()).toHaveValue('B words');
    expect(line()).toBeInTheDocument();
  });

  it("N: Discard in circle A does not touch circle B's session draft", async () => {
    const user = userEvent.setup();
    sessionRestoreSetup([
      [CIRCLE_ID, 'A words'],
      [OTHER_CIRCLE, 'B words'],
    ]);
    const a = renderCircle(CIRCLE_ID);
    expect(textbox()).toHaveValue('A words');
    await user.click(screen.getByRole('button', { name: 'Discard restored draft' }));
    a.unmount();
    renderCircle(OTHER_CIRCLE);
    expect(textbox()).toHaveValue('B words');
    expect(line()).toBeInTheDocument();
  });
});

// "Seen by" marking is wired from this page (rows carry data-care-note-id for the shared observer).
describe('NotesPage: seen-by marking wiring', () => {
  const NOTE_ID = '00000000-0000-4000-8000-0000000000aa';
  let io: { cb: IntersectionObserverCallback } | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    io = null;
    resetMarkCareNotesSeenSession();
    mockMarkSeen.mockReset();
    mockMarkSeen.mockResolvedValue({ marked: 1 });
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: IntersectionObserverCallback) {
          io = { cb };
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function seeRow(text: string) {
    const li = rowContaining(text);
    expect(li.getAttribute('data-care-note-id')).not.toBeNull();
    await act(async () => {
      io!.cb(
        [{ target: li, isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
      await vi.advanceTimersByTimeAsync(3000);
    });
  }

  it("P: another member's note seen for 1 s is marked from the page", async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: NOTE_ID, author_id: 'user-2', body: 'From Luis' })])
    );
    renderCollapsed();
    await seeRow('From Luis');
    expect(mockMarkSeen).toHaveBeenCalledWith(CIRCLE_ID, [
      { note_id: NOTE_ID, updated_at: '2026-03-15T14:00:00Z' },
    ]);
  });

  it("N: the viewer's own note is not marked from the page", async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: NOTE_ID, author_id: 'user-1', body: 'Mine' })])
    );
    renderCollapsed();
    await seeRow('Mine');
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('N: placeholder data from a previously viewed circle is not marked', async () => {
    mockUseCareNotes.mockReturnValue(
      notesResult([makeNote({ id: NOTE_ID, author_id: 'user-2', body: 'Old circle' })], {
        isPlaceholderData: true,
      })
    );
    renderCollapsed();
    await seeRow('Old circle');
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });
});
