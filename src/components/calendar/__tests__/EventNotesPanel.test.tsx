// Task 1.10 — EventNotesPanel: create (fires useCreateNote with the right args,
// incl. scheduled_date for a virtual-instance id), edit-own, delete-with-confirm,
// and the gating rules mirrored from mobile EventNotesScreen:
//   - composer hidden when !canEdit
//   - edit offered only on the user's OWN notes
//   - delete offered on own notes OR (for the circle owner) any note
//
// The eventNotes hooks, useCircle, and the auth store are mocked so the test
// asserts wiring without a network/React Query roundtrip. i18n + ToastProvider
// are real (the panel calls useToast).

import { act, render, screen, within } from '@testing-library/react';
import { clickTwice, submitFormTwice } from '@/test/doubleSubmit';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { ToastProvider } from '@/components/ui';
import type { EventNote } from '@/api/eventNotes';
import { EventNotesPanel } from '../EventNotesPanel';
import { clearParkedNoteDrafts } from '@/lib/parkedNoteDraft';

// ── Hook mocks ───────────────────────────────────────────────────────────────

const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockDelete = vi.fn();
let notesData: EventNote[] = [];
let queryState: { isPending: boolean; isError: boolean } = { isPending: false, isError: false };

vi.mock('@/hooks/useEventNotes', () => ({
  useEventNotes: () => ({ data: notesData, ...queryState, refetch: vi.fn() }),
  useCreateNote: () => ({ mutateAsync: mockCreate, isPending: false }),
  useUpdateNote: () => ({ mutateAsync: mockUpdate, isPending: false }),
  useDeleteNote: () => ({ mutateAsync: mockDelete, isPending: false }),
}));

let circleState: { circle: { owner_id: string } | undefined; canEdit: boolean } = {
  circle: { owner_id: 'owner-1' },
  canEdit: true,
};

vi.mock('@/hooks/useCircle', () => ({
  useCircle: () => circleState,
}));

let currentUserId: string | undefined = 'user-1';

vi.mock('@/store/authStore', () => ({
  useAuthStore: Object.assign(
    (selector: (s: { user: { id: string } | null }) => unknown) =>
      selector({ user: currentUserId ? { id: currentUserId } : null }),
    { getState: () => ({ user: currentUserId ? { id: currentUserId } : null }) }
  ),
}));

// ── Fixtures ─────────────────────────────────────────────────────────────────

const CIRCLE_ID = 'circle-1';
const EVENT_ID = 'event-1';
// Composite virtual-instance id: parentUUID (36 chars) + "_" + date.
const VIRTUAL_EVENT_ID = '11111111-2222-3333-4444-555555555555_2026-06-20';

function makeNote(overrides: Partial<EventNote> = {}): EventNote {
  return {
    id: 'note-1',
    event_id: EVENT_ID,
    circle_id: CIRCLE_ID,
    author_id: 'user-1',
    body: 'Took it with breakfast.',
    created_at: '2026-06-19T12:00:00Z',
    updated_at: '2026-06-19T12:00:00Z',
    author: { id: 'user-1', first_name: 'Ana', last_name: 'Lopez' },
    ...overrides,
  };
}

function renderPanel(eventId = EVENT_ID, scheduledDate?: string) {
  return render(
    <ToastProvider>
      <EventNotesPanel circleId={CIRCLE_ID} eventId={eventId} scheduledDate={scheduledDate} />
    </ToastProvider>
  );
}

beforeEach(() => {
  mockCreate.mockReset().mockResolvedValue({});
  mockUpdate.mockReset().mockResolvedValue({});
  mockDelete.mockReset().mockResolvedValue(undefined);
  clearParkedNoteDrafts();
  notesData = [];
  queryState = { isPending: false, isError: false };
  circleState = { circle: { owner_id: 'owner-1' }, canEdit: true };
  currentUserId = 'user-1';
});

describe('EventNotesPanel', () => {
  it('shows the empty state and a composer when canEdit', () => {
    renderPanel();
    expect(screen.getByText('No notes yet.')).toBeInTheDocument();
    expect(screen.getByLabelText('Add a note')).toBeInTheDocument();
  });

  it('creates a note via useCreateNote with the trimmed body', async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.type(screen.getByLabelText('Add a note'), '  Refill on Monday  ');
    await user.click(screen.getByRole('button', { name: 'Add note' }));

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][0]).toEqual({
      circleId: CIRCLE_ID,
      eventId: EVENT_ID,
      body: 'Refill on Monday',
      scheduledDate: undefined,
    });
  });

  // PK20 parity with mobile EventNotesScreen: a 409 OCCURRENCE_REMOVED (another
  // caregiver chose "This appointment only" / "This task only") gets its own
  // type-neutral sentence, never "Please try again" (no retry can succeed).
  it('maps a 409 OCCURRENCE_REMOVED rejection to the type-neutral removed message', async () => {
    const user = userEvent.setup();
    mockCreate.mockRejectedValueOnce({ success: false, error: { code: 'OCCURRENCE_REMOVED', message: 'x' } });
    renderPanel();
    await user.type(screen.getByLabelText('Add a note'), 'Late note');
    await user.click(screen.getByRole('button', { name: 'Add note' }));

    expect(
      await screen.findByText('This event was removed from the calendar for that day.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Please try again/)).not.toBeInTheDocument();
    expect(screen.queryByText(/dose/i)).not.toBeInTheDocument();
  });

  it('any other create failure keeps the generic save error', async () => {
    const user = userEvent.setup();
    mockCreate.mockRejectedValueOnce({ success: false, error: { code: 'SERVER_ERROR', message: 'x' } });
    renderPanel();
    await user.type(screen.getByLabelText('Add a note'), 'Note');
    await user.click(screen.getByRole('button', { name: 'Add note' }));

    expect(await screen.findByText("Couldn't save your note. Please try again.")).toBeInTheDocument();
  });

  it('passes scheduled_date through for a virtual-instance id', async () => {
    const user = userEvent.setup();
    renderPanel(VIRTUAL_EVENT_ID, '2026-06-20');

    await user.type(screen.getByLabelText('Add a note'), 'Note on instance');
    await user.click(screen.getByRole('button', { name: 'Add note' }));

    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      eventId: VIRTUAL_EVENT_ID,
      scheduledDate: '2026-06-20',
      body: 'Note on instance',
    });
  });

  it('hides the composer when !canEdit', () => {
    circleState = { circle: { owner_id: 'owner-1' }, canEdit: false };
    notesData = [makeNote()];
    renderPanel();

    expect(screen.queryByLabelText('Add a note')).not.toBeInTheDocument();
    // No edit/delete affordances when the user can't edit the circle.
    expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
  });

  it('each note’s Edit and Delete name the author and time, so two notes never share a name (WCAG 2.4.6)', () => {
    notesData = [
      makeNote({ id: 'note-1', created_at: new Date(Date.now() - 5 * 60_000).toISOString() }),
      makeNote({ id: 'note-2', created_at: new Date(Date.now() - 3 * 3_600_000).toISOString() }),
    ];
    renderPanel();
    const edits = screen.getAllByRole('button', { name: /^Edit, Ana Lopez, / });
    const deletes = screen.getAllByRole('button', { name: /^Delete, Ana Lopez, / });
    expect(edits).toHaveLength(2);
    expect(deletes).toHaveLength(2);
    expect(edits[0]).not.toHaveAccessibleName(edits[1].getAttribute('aria-label')!);
  });

  it('offers edit + delete on the user’s OWN note and saves an edit', async () => {
    const user = userEvent.setup();
    notesData = [makeNote({ author_id: 'user-1' })];
    renderPanel();

    await user.click(screen.getByRole('button', { name: /^Edit, / }));
    const editBox = screen.getByLabelText('Edit note');
    await user.clear(editBox);
    await user.type(editBox, 'Updated body');
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0][0]).toEqual({
      circleId: CIRCLE_ID,
      eventId: EVENT_ID,
      noteId: 'note-1',
      body: 'Updated body',
    });
  });

  // ONE ACCENT (owner 2026-11-08, mobile parity): while a note is being edited, its Save is the
  // filled primary and the composer's Add note is the moss outline.
  it('steps Add note down to the outline while a note is being edited', async () => {
    const user = userEvent.setup();
    notesData = [makeNote({ author_id: 'user-1' })];
    renderPanel();
    const add = () => screen.getByRole('button', { name: 'Add note' });
    // The collapsed composer shows its Add note once it holds text.
    await user.type(screen.getByLabelText('Add a note'), 'Draft');
    expect(add().className).toContain('bg-primary-fill');
    await user.click(screen.getByRole('button', { name: /^Edit, / }));
    expect(add().className).not.toContain('bg-primary-fill');
    expect(add().className).toContain('border-primary-outline');
    expect(screen.getByRole('button', { name: 'Save note' }).className).toContain('bg-primary-fill');
  });

  // Owner design pass 2026-11-08: the composer is ONE line ("Add a note…") until it is focused or
  // holds text; then it is the full textarea with its Add note button. Same element throughout.
  it('collapses the composer to one line until it is focused or typed in', async () => {
    const user = userEvent.setup();
    renderPanel();
    const field = screen.getByLabelText('Add a note');
    expect(field).toHaveAttribute('rows', '1');
    expect(field).toHaveAttribute('placeholder', 'Add a note for the circle…');
    expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull();

    await user.click(field);
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('rows', '3');
    expect(screen.getByRole('button', { name: 'Add note' })).toBeDisabled();

    // Leaving it empty collapses it again.
    await user.tab();
    expect(field).toHaveAttribute('rows', '1');
    expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull();

    // Text keeps it open even without focus.
    await user.type(field, 'Refill Monday');
    await user.tab();
    expect(field).toHaveAttribute('rows', '3');
    expect(screen.getByRole('button', { name: 'Add note' })).toBeEnabled();
  });

  it('does NOT offer edit on another member’s note, but the circle owner CAN delete it', () => {
    // Current user is the owner; the note is someone else's.
    currentUserId = 'owner-1';
    notesData = [makeNote({ author_id: 'someone-else' })];
    renderPanel();

    expect(screen.queryByRole('button', { name: /^Edit, / })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Delete, / })).toBeInTheDocument();
  });

  it('does NOT offer edit OR delete on another member’s note for a non-owner', () => {
    currentUserId = 'user-1'; // a plain member, not the owner
    notesData = [makeNote({ author_id: 'someone-else' })];
    renderPanel();

    expect(screen.queryByRole('button', { name: /^Edit, / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete, / })).not.toBeInTheDocument();
  });

  it('deletes a note only after confirming in the dialog', async () => {
    const user = userEvent.setup();
    notesData = [makeNote({ author_id: 'user-1' })];
    renderPanel();

    await user.click(screen.getByRole('button', { name: /^Delete, / }));

    // Confirm dialog appears; deletion fires only on confirm.
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText("Delete this note? This can't be undone.")).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete.mock.calls[0][0]).toEqual({
      circleId: CIRCLE_ID,
      eventId: EVENT_ID,
      noteId: 'note-1',
    });
  });
  // ──────────────────────────────────────────────────────────────────────────
  // DOUBLE SUBMIT — a duplicated event note is a duplicated CARE RECORD, and
  // this one also 500s: POST event notes is one of the three backend routes
  // that insert against the partial unique index with NO 23505 recovery, so the
  // losing racer does not lose quietly.
  //
  // `if (!body || createNote.isPending) return` cannot stop it: `isPending` is
  // React Query state, committed a render AFTER the submit that started the
  // request. `submitFormTwice` dispatches both inside one `act()` with no
  // render in between — the production shape; two awaited clicks would not be.
  // ──────────────────────────────────────────────────────────────────────────
  describe('double submit', () => {
    function composerForm(): HTMLFormElement {
      const field = screen.getByLabelText('Add a note');
      const form = field.closest('form');
      if (!(form instanceof HTMLFormElement)) throw new Error('composer form not found');
      return form;
    }

    it('posts ONE note when the composer is submitted twice in one tick', async () => {
      const user = userEvent.setup();
      renderPanel();

      await user.type(screen.getByLabelText('Add a note'), 'Refill on Monday');
      await submitFormTwice(composerForm());

      expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    it('still posts on a genuine RESUBMIT after the first attempt failed', async () => {
      const user = userEvent.setup();
      // Callbacks held rather than fired inline — React Query runs them when
      // the REQUEST returns, not inside `mutate()`. Firing them synchronously
      // would release the guard before `mutate` returned and this test would
      // pass against no guard at all.
      let fail: (e: unknown) => void = () => {};
      mockCreate.mockImplementationOnce(
        () => new Promise((_res, rej) => { fail = rej; })
      );
      renderPanel();

      await user.type(screen.getByLabelText('Add a note'), 'Refill on Monday');
      await submitFormTwice(composerForm());
      expect(mockCreate).toHaveBeenCalledTimes(1);

      await act(async () => {
        fail(new Error('500'));
      });

      await submitFormTwice(composerForm());
      expect(mockCreate).toHaveBeenCalledTimes(2);
    });

    // EDIT and DELETE carry their own guards (one per action), and until these
    // tests only CREATE's was pinned — either of the other two could be deleted
    // with the suite still green.
    it('saves ONE edit when Save is clicked twice in one tick', async () => {
      const user = userEvent.setup();
      // In flight: no callback fires, so the guard is still held on the second
      // click. `isPending` is mocked false throughout — only the ref can stop it.
      mockUpdate.mockImplementation(() => new Promise(() => {}));
      notesData = [makeNote({ author_id: 'user-1' })];
      renderPanel();

      await user.click(screen.getByRole('button', { name: /^Edit, / }));
      const editBox = screen.getByLabelText('Edit note');
      await user.clear(editBox);
      await user.type(editBox, 'Updated body');
      await clickTwice(screen.getByRole('button', { name: 'Save note' }));

      expect(mockUpdate).toHaveBeenCalledTimes(1);
    });

    it('still saves an edit on a genuine RESUBMIT after the first attempt failed', async () => {
      const user = userEvent.setup();
      let fail: (e: unknown) => void = () => {};
      mockUpdate.mockImplementationOnce(
        () => new Promise((_res, rej) => { fail = rej; })
      );
      notesData = [makeNote({ author_id: 'user-1' })];
      renderPanel();

      await user.click(screen.getByRole('button', { name: /^Edit, / }));
      await user.type(screen.getByLabelText('Edit note'), ' again');
      await clickTwice(screen.getByRole('button', { name: 'Save note' }));
      expect(mockUpdate).toHaveBeenCalledTimes(1);

      await act(async () => {
        fail(new Error('500'));
      });

      // A failed save keeps the editor open, so the retry is the same button.
      await clickTwice(screen.getByRole('button', { name: 'Save note' }));
      expect(mockUpdate).toHaveBeenCalledTimes(2);
    });

    /**
     * A TURN between the two confirms, not a same-tick pair. The delete goes
     * through ConfirmDialog, whose own ref rejects a same-tick second click
     * whatever this panel does — so a `clickTwice` here stays green with the
     * panel's `deleteGuard` removed. But `handleConfirmDelete` returns nothing,
     * so the shell's ref is released on the next microtask while the DELETE is
     * still in flight; after that turn, the panel's guard is the only thing
     * between a second click and a second DELETE (which 404s and toasts a
     * failure over a delete that worked).
     */
    it('deletes ONE note when Confirm is clicked again a turn later, mid-request', async () => {
      const user = userEvent.setup();
      mockDelete.mockImplementation(() => new Promise(() => {}));
      notesData = [makeNote({ author_id: 'user-1' })];
      renderPanel();

      await user.click(screen.getByRole('button', { name: /^Delete, / }));
      const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' });

      await act(async () => {
        confirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
        confirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });

      expect(mockDelete).toHaveBeenCalledTimes(1);
    });

    it('still deletes on a genuine retry after the first delete failed', async () => {
      const user = userEvent.setup();
      let fail: (e: unknown) => void = () => {};
      mockDelete.mockImplementationOnce(
        () => new Promise((_res, rej) => { fail = rej; })
      );
      notesData = [makeNote({ author_id: 'user-1' })];
      renderPanel();

      await user.click(screen.getByRole('button', { name: /^Delete, / }));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
      expect(mockDelete).toHaveBeenCalledTimes(1);

      // A failed delete closes the dialog (and toasts); the retry reopens it.
      await act(async () => {
        fail(new Error('500'));
      });
      expect(screen.queryByRole('dialog')).toBeNull();

      await user.click(screen.getByRole('button', { name: /^Delete, / }));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
      expect(mockDelete).toHaveBeenCalledTimes(2);
    });
  });
});
