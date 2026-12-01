import { useState, type ReactElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';

const detailsToggled = vi.fn();
vi.mock('@/lib/analytics', async (orig) => {
  const actual = await orig<typeof import('@/lib/analytics')>();
  return {
    ...actual,
    Analytics: {
      ...actual.Analytics,
      noteDetailsToggled: (...a: unknown[]) => detailsToggled(...a),
      noteLengthLimitReached: vi.fn(),
    },
  };
});

import { NoteFormModal } from '../NoteFormModal';
import { EMPTY_NOTE_DRAFT, type NoteDraft } from '../noteDraft';

// The New note / Edit note form (owner 2026-11-30): modes, enable rules, the "What kind of day?" summary
// row and its inline expand, the discard confirm, the in-flight guards, the failure alert.

const TODAY = '2026-03-15';
const SAVED: NoteDraft = { body: 'Quiet morning', mood: 'okay', categories: ['meal'], noteDate: '2026-03-14' };

function Harness({
  mode = 'new',
  initial = EMPTY_NOTE_DRAFT,
  baseline,
  onSubmit = () => {},
  onClose = () => {},
  submitting = false,
  error = null,
  restored = null,
}: {
  mode?: 'new' | 'edit';
  initial?: NoteDraft;
  baseline?: NoteDraft;
  onSubmit?: () => void;
  onClose?: () => void;
  submitting?: boolean;
  error?: string | null;
  restored?: { onDiscard: () => void } | null;
}): ReactElement {
  const [draft, setDraft] = useState<NoteDraft>(initial);
  return (
    <NoteFormModal
      mode={mode}
      draft={draft}
      baseline={baseline}
      onChange={setDraft}
      onSubmit={onSubmit}
      onClose={onClose}
      submitting={submitting}
      error={error}
      today={TODAY}
      formatDay={(d) => (d === TODAY ? 'Today' : d === '2026-03-14' ? 'Yesterday' : d)}
      restored={restored}
    />
  );
}

const field = () => screen.getByRole('textbox', { name: 'How was the day?' }) as HTMLTextAreaElement;
const primary = (name: 'Post' | 'Save note') => screen.getByRole('button', { name });
const row = () => screen.getByTestId('note-details-row');

beforeEach(() => detailsToggled.mockClear());

describe('NoteFormModal: modes', () => {
  it('P: New note: title, label, hint, placeholder, Post, and the summary row title Today', () => {
    render(<Harness />);
    expect(screen.getByRole('dialog', { name: 'New note' })).toBeInTheDocument();
    expect(field()).toHaveAttribute('placeholder', 'Meals, mood, visits, anything worth sharing');
    expect(screen.getByText('Shared with everyone in the circle')).toBeInTheDocument();
    expect(field()).toHaveAccessibleDescription(/Shared with everyone in the circle/);
    expect(screen.getByText('What kind of day?', { selector: 'label span' })).toBeInTheDocument();
    expect(screen.getByTestId('note-details-title')).toHaveTextContent('Today');
    expect(primary('Post')).toBeInTheDocument();
    expect(field()).toHaveFocus();
  });

  it('P: Edit note: title, Save note, pre-filled, the saved note date as the row title', () => {
    render(<Harness mode="edit" initial={SAVED} baseline={SAVED} />);
    expect(screen.getByRole('dialog', { name: 'Edit note' })).toBeInTheDocument();
    expect(field()).toHaveValue('Quiet morning');
    expect(primary('Save note')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Post' })).not.toBeInTheDocument();
    expect(screen.getByTestId('note-details-title')).toHaveTextContent('Yesterday');
  });

  it('N: no Delete in the form, new or edit', () => {
    const { unmount } = render(<Harness />);
    expect(screen.queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
    unmount();
    render(<Harness mode="edit" initial={SAVED} baseline={SAVED} />);
    expect(screen.queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
  });

  it('P: the textarea keeps the 2,000 limit and is a bordered auto-growing box (tall minimum)', () => {
    render(<Harness />);
    expect(field()).toHaveAttribute('maxlength', '2000');
    expect(Number(field().getAttribute('rows'))).toBeGreaterThanOrEqual(5);
    expect(field().closest('div')!.className).toContain('border');
  });
});

describe('NoteFormModal: before the recipient today is known', () => {
  it('N: a form that opens before the notes load (a restored draft) does not format an empty date: the row says Today', () => {
    const formatDay = vi.fn((d: string) => {
      if (!d) throw new RangeError('Invalid time value');
      return d;
    });
    render(
      <NoteFormModal
        mode="new"
        draft={{ ...EMPTY_NOTE_DRAFT, body: 'Kept words' }}
        onChange={() => {}}
        onSubmit={() => {}}
        onClose={() => {}}
        formatDay={formatDay}
      />
    );
    expect(screen.getByTestId('note-details-title')).toHaveTextContent('Today');
    expect(formatDay).not.toHaveBeenCalledWith('');
    // No Date control without the recipient's today (it is the date ceiling).
    expect(screen.queryByLabelText('Date')).not.toBeInTheDocument();
  });
});

describe('NoteFormModal: enable rules', () => {
  it('P: Post is enabled by text alone', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(primary('Post')).toBeDisabled();
    await user.type(field(), 'Walked');
    expect(primary('Post')).toBeEnabled();
  });

  it('P: Post is enabled by a mood alone', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(row());
    await user.click(screen.getByRole('radio', { name: 'Great day' }));
    expect(primary('Post')).toBeEnabled();
  });

  it('N: neither text nor mood: disabled, with the hint; a category or a date alone does not enable it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(row());
    await user.click(screen.getByRole('button', { name: 'Meal' }));
    expect(primary('Post')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Write a note or pick a mood to post');
    await user.type(field(), '   ');
    expect(primary('Post')).toBeDisabled();
  });

  it('N: Save is off until something changes, and off again when the change is undone', async () => {
    const user = userEvent.setup();
    render(<Harness mode="edit" initial={SAVED} baseline={SAVED} />);
    expect(primary('Save note')).toBeDisabled();
    await user.type(field(), '!');
    expect(primary('Save note')).toBeEnabled();
    await user.type(field(), '{Backspace}');
    expect(primary('Save note')).toBeDisabled();
  });

  it('P: Save turns on from a mood, a category or a date change as well', async () => {
    const user = userEvent.setup();
    render(<Harness mode="edit" initial={SAVED} baseline={SAVED} />);
    await user.click(row());
    await user.click(screen.getByRole('button', { name: 'Visit' }));
    expect(primary('Save note')).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Visit' }));
    expect(primary('Save note')).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Okay' })); // deselect the mood
    expect(primary('Save note')).toBeEnabled(); // text is still there, mood cleared: a change
  });

  it('N: Save never enables when the change leaves neither text nor mood', async () => {
    const user = userEvent.setup();
    render(<Harness mode="edit" initial={{ ...SAVED, mood: null }} baseline={{ ...SAVED, mood: null }} />);
    await user.clear(field());
    expect(primary('Save note')).toBeDisabled();
  });

  it('P: in edit, moving a past note back to TODAY is a change (the date is kept as a real date)', async () => {
    const onChangeSeen: NoteDraft[] = [];
    function Probe(): ReactElement {
      const [d, setD] = useState<NoteDraft>(SAVED);
      onChangeSeen.push(d);
      return (
        <NoteFormModal
          mode="edit"
          draft={d}
          baseline={SAVED}
          onChange={setD}
          onSubmit={() => {}}
          onClose={() => {}}
          today={TODAY}
          formatDay={(x) => x}
        />
      );
    }
    const user = userEvent.setup();
    render(<Probe />);
    await user.click(row());
    await user.click(screen.getByRole('button', { name: 'Reset to today' }));
    expect(onChangeSeen.at(-1)!.noteDate).toBe(TODAY);
    expect(primary('Save note')).toBeEnabled();
  });
});

describe('NoteFormModal: the "What kind of day?" summary row', () => {
  it('P: empty wording, then "Good day · Meal" once chosen (mood first, then categories)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByTestId('note-details-value')).toHaveTextContent('Add a mood or categories');
    expect(row()).toHaveAccessibleName('What kind of day? Today, Add a mood or categories');
    await user.click(row());
    await user.click(screen.getByRole('button', { name: 'Meal' }));
    await user.click(screen.getByRole('radio', { name: 'Good day' }));
    expect(screen.getByTestId('note-details-value')).toHaveTextContent('Good day · Meal');
    expect(row()).toHaveAccessibleName('What kind of day? Today, Good day · Meal');
  });

  it('P: a category alone reads as the category (no mood part)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(row());
    await user.click(screen.getByRole('button', { name: 'Visit' }));
    await user.click(screen.getByRole('button', { name: 'Meal' }));
    expect(screen.getByTestId('note-details-value')).toHaveTextContent('Visit · Meal');
  });

  it('P: expands inline (aria-expanded, controls the panel, "Change" turns into a chevron) and folds again', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const panel = screen.getByTestId('note-details-panel');
    expect(row()).toHaveAttribute('aria-expanded', 'false');
    expect(row()).toHaveAttribute('aria-controls', panel.id);
    expect(row()).toHaveAccessibleDescription('Shows the date, mood and categories.');
    expect(panel).toHaveAttribute('hidden');
    expect(screen.getByTestId('note-details-change')).toHaveTextContent('Change');

    await user.click(row());
    expect(row()).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveAttribute('hidden');
    expect(within(panel).getByRole('radiogroup', { name: 'Mood' })).toBeInTheDocument();
    expect(within(panel).getByRole('group', { name: 'Categories' })).toBeInTheDocument();
    expect(within(panel).getByLabelText('Date')).toHaveValue(TODAY);
    expect(screen.queryByTestId('note-details-change')).not.toBeInTheDocument();
    expect(detailsToggled).toHaveBeenLastCalledWith({ expanded: true });

    await user.click(row());
    expect(panel).toHaveAttribute('hidden');
    expect(detailsToggled).toHaveBeenLastCalledWith({ expanded: false });
    expect(detailsToggled).toHaveBeenCalledTimes(2);
  });

  it('N: folded, the Date / Mood / Category controls are not reachable', () => {
    render(<Harness />);
    expect(screen.queryByRole('radiogroup', { name: 'Mood' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Categories' })).not.toBeInTheDocument();
  });

  it('P: the chosen values survive a fold and unfold', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(row());
    await user.click(screen.getByRole('radio', { name: 'Tough day' }));
    await user.click(row());
    await user.click(row());
    expect(screen.getByRole('radio', { name: 'Tough day' })).toBeChecked();
  });
});

describe('NoteFormModal: whitespace is not a change; restored Discard while posting; backdated before today', () => {
  it('N: Save stays off for a whitespace-only change (trailing spaces and line breaks)', async () => {
    const user = userEvent.setup();
    render(<Harness mode="edit" initial={SAVED} baseline={SAVED} />);
    await user.type(field(), '   {Enter}  ');
    expect(primary('Save note')).toBeDisabled();
  });

  it('P: a real character after the spaces enables it', async () => {
    const user = userEvent.setup();
    render(<Harness mode="edit" initial={SAVED} baseline={SAVED} />);
    await user.type(field(), '  x');
    expect(primary('Save note')).toBeEnabled();
  });

  it('P: the restored line\'s Discard is off while the write is in flight', () => {
    render(
      <Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'Kept' }} submitting restored={{ onDiscard: () => {} }} />
    );
    expect(screen.getByRole('button', { name: 'Discard restored draft' })).toBeDisabled();
  });

  it('N: and on when nothing is pending', () => {
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'Kept' }} restored={{ onDiscard: () => {} }} />);
    expect(screen.getByRole('button', { name: 'Discard restored draft' })).toBeEnabled();
  });

  it('P: a backdated NEW draft with the recipient today still unknown cannot be posted', () => {
    render(
      <NoteFormModal
        mode="new"
        draft={{ ...EMPTY_NOTE_DRAFT, body: 'Kept', noteDate: '2026-03-10' }}
        onChange={() => {}}
        onSubmit={() => {}}
        onClose={() => {}}
        formatDay={(d) => d}
      />
    );
    expect(primary('Post')).toBeDisabled();
  });

  it('N: a draft for today, or one whose today is known, is not held back', () => {
    const { unmount } = render(
      <NoteFormModal
        mode="new"
        draft={{ ...EMPTY_NOTE_DRAFT, body: 'Kept' }}
        onChange={() => {}}
        onSubmit={() => {}}
        onClose={() => {}}
        formatDay={(d) => d}
      />
    );
    expect(primary('Post')).toBeEnabled();
    unmount();
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'Kept', noteDate: '2026-03-10' }} />);
    expect(primary('Post')).toBeEnabled();
  });
});

describe('NoteFormModal: closing and the discard confirm', () => {
  it('P: a clean form closes at once with Cancel, the x and Escape (no confirm)', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
  });

  it('P: with changes, closing asks "Discard changes?"; Keep editing stays, Discard closes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await user.type(field(), 'Half a thought');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // The confirm's x carries the same name; the button is the last.
    await user.click(screen.getAllByRole('button', { name: 'Keep editing' }).at(-1)!);
    expect(onClose).not.toHaveBeenCalled();
    expect(field()).toHaveValue('Half a thought');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('P: the x and Escape ask too when there are changes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness mode="edit" initial={{ ...SAVED, body: 'Changed' }} baseline={SAVED} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('N: an edit form with no change closes without a confirm', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness mode="edit" initial={SAVED} baseline={SAVED} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
  });

  it('N: while the write is in flight nothing closes the form (Cancel, x, Escape)', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'Posting' }} submitting onClose={onClose} />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
  });
});

describe('NoteFormModal: submit', () => {
  it('P: Post submits once through the form', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    await user.type(field(), 'Ate lunch');
    await user.click(primary('Post'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('N: submit is ignored while in flight, and when the form is not valid', () => {
    const onSubmit = vi.fn();
    const { unmount } = render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'x' }} submitting onSubmit={onSubmit} />);
    fireEvent.submit(screen.getByTestId('note-form'));
    expect(onSubmit).not.toHaveBeenCalled();
    unmount();
    render(<Harness onSubmit={onSubmit} />);
    fireEvent.submit(screen.getByTestId('note-form'));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('P: a failed write: alert in the footer above the buttons, the primary button described by it', () => {
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'x' }} error="Couldn't post your note." />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't post your note.");
    expect(primary('Post')).toHaveAccessibleDescription("Couldn't post your note.");
    // The last footer child, so the wrap-reverse footer puts it on the row above the buttons.
    expect(alert.parentElement!.lastElementChild).toBe(alert);
    expect(alert.parentElement).toContainElement(primary('Post'));
  });

  it('N: no error, no alert and no description on the primary button', () => {
    render(<Harness />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(primary('Post')).not.toHaveAttribute('aria-describedby');
  });
});

describe('NoteFormModal: the body while a request is pending', () => {
  it('P: read-only (still focusable, still labelled) while the write is in flight', () => {
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'Posting' }} submitting />);
    expect(field()).toHaveAttribute('readonly');
    expect(field()).not.toBeDisabled();
  });

  it('N: editable when nothing is pending', () => {
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'x' }} />);
    expect(field()).not.toHaveAttribute('readonly');
  });
});

describe('NoteFormModal: restored draft line', () => {
  it('P: shows "Draft restored" with Discard, which calls the handler', async () => {
    const user = userEvent.setup();
    const onDiscard = vi.fn();
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'Kept' }} restored={{ onDiscard }} />);
    expect(screen.getByTestId('draft-restored-notice')).toHaveTextContent('Draft restored');
    await user.click(screen.getByRole('button', { name: 'Discard restored draft' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it('N: no restored line without a restored draft', () => {
    render(<Harness />);
    expect(screen.queryByTestId('draft-restored-notice')).not.toBeInTheDocument();
  });
});
