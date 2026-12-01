import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { NoteDetailModal } from '../NoteDetailModal';
import type { CareNote } from '@/api/careNotes';

// The note detail (owner 2026-11-30): eyebrow, date and time, author, note, badges, Seen by, and the
// action row: quiet red Delete far LEFT, Edit on the right.

vi.mock('@/store/authStore', () => {
  const state = () => ({ user: { id: 'me' } });
  const useAuthStore = (selector: (s: ReturnType<typeof state>) => unknown) => selector(state());
  useAuthStore.getState = state;
  return { useAuthStore };
});

const note = (over: Partial<CareNote> = {}): CareNote => ({
  id: 'n1',
  circle_id: 'c1',
  author_id: 'ana',
  note_date: '2026-03-15',
  body: 'Good morning. She slept well.',
  mood: 'good',
  categories: ['meal'],
  created_at: '2026-03-15T14:15:00.000Z',
  updated_at: '2026-03-15T14:15:00.000Z',
  author: { id: 'ana', first_name: 'Ana', last_name: 'Lopez' },
  ...over,
});

function setup(n: CareNote, canEdit: boolean, canDelete: boolean) {
  const h = { onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() };
  render(
    <NoteDetailModal
      note={n}
      whenLabel="Today, 8:15 AM"
      authorName="Ana Lopez"
      canEdit={canEdit}
      canDelete={canDelete}
      {...h}
    />
  );
  return h;
}

describe('NoteDetailModal', () => {
  it('P: eyebrow, date and time as the title, author as the subtitle, the note and its badges', () => {
    setup(note(), true, true);
    expect(screen.getByRole('dialog', { name: 'Today, 8:15 AM' })).toBeInTheDocument();
    expect(screen.getByText('Daily notes')).toBeInTheDocument();
    expect(screen.getByTestId('note-detail-title')).toHaveTextContent('Today, 8:15 AM');
    expect(screen.getByTestId('note-detail-author')).toHaveTextContent('Ana Lopez');
    expect(screen.getByTestId('note-detail-body')).toHaveTextContent('Good morning. She slept well.');
    expect(screen.getByText('Good day')).toBeInTheDocument();
    expect(screen.getByText('Meal')).toBeInTheDocument();
    // One heading only (the sr-only h2 names the dialog).
    expect(screen.getAllByRole('heading')).toHaveLength(1);
  });

  it('P: Delete is far left (mr-auto), before Edit; each fires its handler once', async () => {
    const user = userEvent.setup();
    const h = setup(note(), true, true);
    const actions = screen.getByTestId('note-detail-actions');
    const del = within(actions).getByRole('button', { name: 'Delete' });
    const edit = within(actions).getByRole('button', { name: 'Edit' });
    expect(del.className).toContain('mr-auto');
    expect(actions.firstElementChild).toBe(del);
    await user.click(edit);
    await user.click(del);
    expect(h.onEdit).toHaveBeenCalledTimes(1);
    expect(h.onDelete).toHaveBeenCalledTimes(1);
  });

  it('P: Seen by line in the detail', () => {
    setup(note({ seen_by: [{ user_id: 'u1', first_name: 'Daniel' }] }), true, true);
    expect(screen.getByText('Seen by Daniel')).toBeInTheDocument();
  });

  it('N: delete-only (circle owner on another note): no Edit', () => {
    setup(note(), false, true);
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('N: view-only: no action row at all', () => {
    setup(note(), false, false);
    expect(screen.queryByTestId('note-detail-actions')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Edit|Delete)$/ })).not.toBeInTheDocument();
  });

  it('N: no badges and no Seen by when there is nothing to show', () => {
    setup(note({ mood: null, categories: [] }), true, true);
    expect(screen.queryByText('Good day')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Seen by/);
  });

  it('P: Escape and the x close it', async () => {
    const user = userEvent.setup();
    const h = setup(note(), true, true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(h.onClose).toHaveBeenCalledTimes(2);
  });
});
