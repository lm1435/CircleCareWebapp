import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { NoteRow } from '../NoteRow';
import type { CareNote } from '@/api/careNotes';

// The "Seen by" line on the note CARD (owner 2026-11-30: it stays on the card and is also in the detail).
// It is a control of its own, apart from the card's stretched open button: separate for keyboard and AT.

vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
vi.mock('@/store/authStore', () => {
  const state = () => ({ user: { id: 'me-user' } });
  const useAuthStore = (selector: (s: ReturnType<typeof state>) => unknown) => selector(state());
  useAuthStore.getState = state;
  return { useAuthStore };
});

const r = (id: string, first: string | null) => ({ user_id: id, first_name: first });
const note = (seen_by?: CareNote['seen_by']): CareNote => ({
  id: 'n1',
  circle_id: 'c1',
  author_id: 'author',
  note_date: '2026-08-10',
  body: 'Ate well.',
  mood: null,
  categories: [],
  created_at: '2026-08-10T20:30:00.000Z',
  updated_at: '2026-08-10T20:30:00.000Z',
  author: { id: 'author', first_name: 'Sam', last_name: 'Rivera' },
  ...(seen_by === undefined ? {} : { seen_by }),
});

function renderCard(n: CareNote, onOpen = vi.fn()) {
  return render(
    <ul>
      <NoteRow note={n} timezone="America/New_York" hasActions={false} onOpen={onOpen} />
    </ul>
  );
}
const sleep = (ms: number) => act(() => new Promise<void>((res) => setTimeout(res, ms)));

describe('NoteRow card "Seen by"', () => {
  it('P: one, two and three-plus readers read as the web always did', () => {
    for (const [seen, text] of [
      [[r('u1', 'Maria')], 'Seen by Maria'],
      [[r('u1', 'Maria'), r('u2', 'Luis')], 'Seen by Maria and Luis'],
    ] as const) {
      const { unmount } = renderCard(note([...seen]));
      expect(screen.getByText(text)).toBeInTheDocument();
      unmount();
    }
    renderCard(note([r('u1', 'Maria'), r('u2', 'Luis'), r('u3', 'Ana')]));
    expect(screen.getByRole('button', { name: 'Seen by Maria, Luis and 1 other' })).toBeInTheDocument();
  });

  it('P: 3+ readers: the caption is its own button, apart from the card button, and expands on hover', async () => {
    const user = userEvent.setup({ delay: null });
    const onOpen = vi.fn();
    renderCard(note([r('u1', 'Maria'), r('u2', 'Luis'), r('u3', 'Ana')]), onOpen);
    const caption = screen.getByRole('button', { name: /^Seen by/ });
    expect(screen.getByTestId('note-card-open')).not.toContainElement(caption);
    await user.hover(caption);
    await sleep(50);
    expect(screen.getByRole('group', { name: 'Seen by' })).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('P: the caption sits above the stretched card control (z-10), so a press reaches it, not the card', () => {
    renderCard(note([r('u1', 'Maria'), r('u2', 'Luis'), r('u3', 'Ana')]));
    const wrap = screen.getByRole('button', { name: /^Seen by/ }).closest('.z-10');
    expect(wrap).not.toBeNull();
    expect(wrap!.className).toContain('relative');
  });

  it('N: nobody else has read it (absent, empty, only me / the author): no line and never "Not seen"', () => {
    for (const seen of [undefined, [], [r('me-user', 'Me')], [r('author', 'Sam')]]) {
      const { unmount } = renderCard(note(seen));
      expect(document.body.textContent).not.toMatch(/Seen by|Not seen/i);
      unmount();
    }
  });

  it('P: 1-2 readers: plain text, not a control; a press on it is a press on the card (the stretched button covers it)', () => {
    renderCard(note([r('u1', 'Maria'), r('u2', 'Luis')]));
    const line = screen.getByText('Seen by Maria and Luis');
    expect(line.closest('button')).toBeNull();
    expect(line.closest('.z-10')).toBeNull();
    expect(screen.getByTestId('note-card-open').className).toContain('after:inset-0');
  });

  it('N: "Seen by" is never part of the card button\'s name', () => {
    renderCard(note([r('u1', 'Maria')]));
    expect(screen.getByTestId('note-card-open')).toHaveAccessibleName('Sam Rivera, 4:30 PM');
  });

  it('N: pressing the 3+ caption never opens the note', async () => {
    const user = userEvent.setup({ delay: null });
    const onOpen = vi.fn();
    renderCard(note([r('u1', 'Maria'), r('u2', 'Luis'), r('u3', 'Ana')]), onOpen);
    await user.click(screen.getByRole('button', { name: /^Seen by/ }));
    expect(onOpen).not.toHaveBeenCalled();
  });
});
