import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { NoteRow } from '../NoteRow';
import type { CareNote } from '@/api/careNotes';

// WA2 — the entry timestamp must route through the VIEWER's resolved
// 12h/24h clock (resolveHourCycle), not the runtime's default locale. Pin
// useHourCycle so the test is deterministic instead of following
// navigator.language (same pattern as MedicationsPage.test.tsx / TodaysMeds).

const mockUseHourCycle = vi.fn();
vi.mock('@/hooks/useHourCycle', () => ({
  useHourCycle: () => mockUseHourCycle(),
}));

function makeNote(overrides: Partial<CareNote> = {}): CareNote {
  return {
    id: 'note-1',
    circle_id: 'circle-1',
    author_id: 'user-1',
    note_date: '2026-08-10',
    body: 'Ate a good breakfast.',
    mood: null,
    categories: [],
    created_at: '2026-08-10T20:30:00.000Z', // 4:30 PM ET / 20:30 UTC
    updated_at: '2026-08-10T20:30:00.000Z',
    author: { id: 'user-1', first_name: 'Sam', last_name: 'Rivera' },
    ...overrides,
  };
}

interface RenderRowOverrides {
  timezone?: string;
  hasActions?: boolean;
  onOpen?: (from: 'card' | 'ellipsis') => void;
}

function renderRow(note: CareNote, overrides: RenderRowOverrides = {}) {
  return render(
    <ul>
      <NoteRow
        note={note}
        timezone={overrides.timezone ?? 'America/New_York'}
        hasActions={overrides.hasActions ?? false}
        onOpen={overrides.onOpen ?? (() => {})}
      />
    </ul>
  );
}

describe('NoteRow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the entry time in 12h format when the viewer is on a 12h clock', () => {
    mockUseHourCycle.mockReturnValue('12h');
    renderRow(makeNote());

    // 20:30 UTC in America/New_York (EDT, UTC-4) is 16:30 → "4:30 PM".
    expect(screen.getByText(/4:30 PM/)).toBeInTheDocument();
    expect(screen.queryByText(/16:30/)).not.toBeInTheDocument();
  });

  it('renders the entry time in 24h format when the viewer is on a 24h clock (WA2 regression)', () => {
    // Before the fix, formatNoteTime used Intl.DateTimeFormat(undefined, ...)
    // which follows the runtime's default locale/hour-cycle and ignores
    // resolveHourCycle entirely — a 24h-clock viewer still saw AM/PM here.
    mockUseHourCycle.mockReturnValue('24h');
    renderRow(makeNote());

    expect(screen.getByText(/16:30/)).toBeInTheDocument();
    expect(screen.queryByText(/4:30 PM/)).not.toBeInTheDocument();
    expect(screen.queryByText(/PM/)).not.toBeInTheDocument();
  });

  it('renders the time in the CARE RECIPIENT timezone, not device-local', () => {
    mockUseHourCycle.mockReturnValue('24h');
    // 20:30 UTC in Europe/Madrid (CEST, UTC+2) is 22:30.
    renderRow(makeNote(), { timezone: 'Europe/Madrid' });

    expect(screen.getByText(/22:30/)).toBeInTheDocument();
  });

  it('renders the author name and note body', () => {
    mockUseHourCycle.mockReturnValue('12h');
    renderRow(makeNote());

    expect(screen.getByText('Sam Rivera')).toBeInTheDocument();
    expect(screen.getByText('Ate a good breakfast.')).toBeInTheDocument();
  });

  // OPENING (owner 2026-11-30): no pencil, no trash, no menu. The card's author / time line is a stretched
  // button (the whole card is its hit area) and the "..." opens the same detail; the "..." exists only when
  // the viewer has an action. Edit and Delete live in the detail (NoteDetailModal).
  describe('opening the detail', () => {
    beforeEach(() => {
      mockUseHourCycle.mockReturnValue('12h');
    });

    it('P: the card control opens the detail from "card"', async () => {
      const onOpen = vi.fn();
      const user = userEvent.setup();
      renderRow(makeNote(), { onOpen });
      await user.click(screen.getByTestId('note-card-open'));
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith('card');
    });

    it('P: the card control is named by the author and time, described by the note', () => {
      renderRow(makeNote());
      const open = screen.getByRole('button', { name: 'Sam Rivera, 4:30 PM' });
      expect(open).toHaveAccessibleDescription('Ate a good breakfast.');
      // Stretched over the card: the hit area is the whole card, not the name.
      expect(open.className).toContain('after:inset-0');
    });

    it('P: with an action the "..." opens the detail from "ellipsis", named per note and time', async () => {
      const onOpen = vi.fn();
      const user = userEvent.setup();
      renderRow(makeNote(), { hasActions: true, onOpen });
      const more = screen.getByRole('button', {
        name: 'More actions for the note by Sam Rivera, 4:30 PM',
      });
      await user.click(more);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith('ellipsis');
    });

    it('N: no action for the viewer: no "..." (the card still opens the detail)', () => {
      renderRow(makeNote(), { hasActions: false });
      expect(screen.queryByTestId('note-card-more')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /More actions/ })).not.toBeInTheDocument();
      expect(screen.getByTestId('note-card-open')).toBeInTheDocument();
    });

    it('N: no pencil, trash, Edit or Delete control on the card, and no menu', () => {
      renderRow(makeNote(), { hasActions: true });
      expect(screen.queryByRole('button', { name: /^(Edit|Delete)$/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    });

    it('N: the "..." press does not also fire the card open (one detail, one event)', async () => {
      const onOpen = vi.fn();
      const user = userEvent.setup();
      renderRow(makeNote(), { hasActions: true, onOpen });
      await user.click(screen.getByTestId('note-card-more'));
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).not.toHaveBeenCalledWith('card');
    });

    it('P: the card keeps its "Seen by" line, outside the card button (not in its name)', () => {
      renderRow(makeNote({ seen_by: [{ user_id: 'u1', first_name: 'Maria' }] }));
      const line = screen.getByText('Seen by Maria');
      // Not inside the card's own button: reachable and announced separately.
      expect(line.closest('button')).toBeNull();
      expect(screen.getByTestId('note-card-open')).not.toContainElement(line);
      expect(line.closest('button')).toBeNull();
    });
  });

  // Mood/category display pills render as the shared `Badge` primitive in
  // its `dusk` variant — non-interactive, section-tinted.
  it('renders mood and category pills as dusk-variant Badges', () => {
    renderRow(makeNote({ mood: 'great', categories: ['meal', 'visit'] }));

    const mood = screen.getByText('Great day');
    const meal = screen.getByText('Meal');
    const visit = screen.getByText('Visit');
    for (const pill of [mood, meal, visit]) {
      expect(pill.className).toContain('bg-dusk-soft');
      expect(pill.className).toContain('text-dusk-deep');
    }
  });

  it('renders no pill row when there is no mood and no categories', () => {
    renderRow(makeNote({ mood: null, categories: [] }));
    expect(screen.queryByText('Great day')).not.toBeInTheDocument();
  });

  // "(edited)" only when the note was actually modified after creation.
  describe('the "(edited)" marker', () => {
    it('is absent when updated_at equals created_at', () => {
      renderRow(makeNote({ created_at: '2026-08-10T20:30:00.000Z', updated_at: '2026-08-10T20:30:00.000Z' }));
      expect(screen.queryByText('Edited')).not.toBeInTheDocument();
    });

    it('appears when updated_at differs from created_at', () => {
      renderRow(makeNote({ created_at: '2026-08-10T20:30:00.000Z', updated_at: '2026-08-11T09:00:00.000Z' }));
      expect(screen.getByText('Edited')).toBeInTheDocument();
    });
  });
});

describe('NoteRow author without a last name', () => {
  beforeEach(() => mockUseHourCycle.mockReturnValue('12h'));

  it.each([null, '', '  '])('last_name %j draws the first name alone', (last_name) => {
    const { container } = renderRow(
      makeNote({ author: { id: 'user-1', first_name: 'Maria', last_name } })
    );
    // No whitespace normalising: a trailing space fails here.
    expect(screen.getByText('Maria', { normalizer: (s) => s })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/null|undefined/);
  });
});
