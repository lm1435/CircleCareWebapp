import { useState, type ReactElement } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import '@/i18n';

vi.mock('@/lib/analytics', async (orig) => {
  const actual = await orig<typeof import('@/lib/analytics')>();
  return { ...actual, Analytics: { ...actual.Analytics, noteLengthLimitReached: vi.fn() } };
});

import { Analytics } from '@/lib/analytics';
import { NoteFormModal } from '../NoteFormModal';
import { EMPTY_NOTE_DRAFT, type NoteDraft } from '../noteDraft';

const limitEvent = Analytics.noteLengthLimitReached as unknown as ReturnType<typeof vi.fn>;

function Harness({ mode = 'new', initial = EMPTY_NOTE_DRAFT }: { mode?: 'new' | 'edit'; initial?: NoteDraft }): ReactElement {
  const [draft, setDraft] = useState<NoteDraft>(initial);
  return (
    <NoteFormModal
      mode={mode}
      draft={draft}
      baseline={EMPTY_NOTE_DRAFT}
      onChange={setDraft}
      onSubmit={() => {}}
      onClose={() => {}}
      formatDay={(d) => d}
    />
  );
}

const box = () => screen.getByRole('textbox', { name: 'How was the day?' }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const counter = () => screen.queryByTestId('note-form-counter');
const announcement = () => screen.getByTestId('note-form-limit-announcement');

describe('NoteFormModal character counter', () => {
  beforeEach(() => limitEvent.mockClear());

  it('P: at 1,800 characters the counter appears with the right text, tied to the field', () => {
    render(<Harness />);
    type('a'.repeat(1850));
    expect(counter()).toHaveTextContent('1,850 of 2,000');
    expect(box()).toHaveAttribute('aria-describedby', 'note-form-body-hint note-form-counter');
    expect(counter()).not.toHaveAttribute('aria-live');
  });

  it('P: it updates as the text changes', () => {
    render(<Harness />);
    type('a'.repeat(1800));
    expect(counter()).toHaveTextContent('1,800 of 2,000');
    type('a'.repeat(1900));
    expect(counter()).toHaveTextContent('1,900 of 2,000');
  });

  it('P: at the limit it reads max of max, is stronger ink, and announces once', () => {
    render(<Harness />);
    type('a'.repeat(1999));
    expect(counter()!.className).toMatch(/text-ink-3/);
    expect(announcement()).toHaveTextContent('');
    type('a'.repeat(2000));
    expect(counter()).toHaveTextContent('2,000 of 2,000');
    expect(counter()!.className).toMatch(/text-ink-2/);
    expect(counter()!.className).not.toMatch(/terracotta|red/);
    expect(announcement()).toHaveAttribute('aria-live', 'polite');
    expect(announcement()).toHaveTextContent('Note is at the 2,000 character limit');
  });

  it('P: the analytics event fires once at the limit with the create surface', () => {
    render(<Harness />);
    type('a'.repeat(2000));
    expect(limitEvent).toHaveBeenCalledTimes(1);
    expect(limitEvent).toHaveBeenCalledWith({ surface: 'create' });
  });

  it('P: the edit form reports the edit surface', () => {
    render(<Harness mode="edit" />);
    type('a'.repeat(2000));
    expect(limitEvent).toHaveBeenCalledWith({ surface: 'edit' });
  });

  it('N: below 1,800 nothing is rendered and no live text exists', () => {
    render(<Harness />);
    type('a'.repeat(1799));
    expect(counter()).toBeNull();
    // Only the hint ("Shared with everyone...") describes the field below the threshold.
    expect(box()).toHaveAttribute('aria-describedby', 'note-form-body-hint');
    expect(limitEvent).not.toHaveBeenCalled();
  });

  it('N: deleting back under 1,800 hides it again', () => {
    render(<Harness />);
    type('a'.repeat(1900));
    expect(counter()).not.toBeNull();
    type('a'.repeat(1700));
    expect(counter()).toBeNull();
  });

  it('N: the announcement and the event do not repeat on further keystrokes at the limit', () => {
    render(<Harness />);
    type('a'.repeat(2000));
    type('a'.repeat(1999));
    type('a'.repeat(2000));
    type('a'.repeat(2000) + 'b'); // jsdom has no maxLength truncation on programmatic change
    expect(limitEvent).toHaveBeenCalledTimes(1);
    expect(announcement()).toHaveTextContent('Note is at the 2,000 character limit');
  });

  it('N: it never shows a number above the max', () => {
    render(<Harness />);
    type('a'.repeat(2400));
    expect(counter()).toHaveTextContent('2,000 of 2,000');
    expect(counter()).not.toHaveTextContent('2,400');
  });

  it('N: emoji (2 units) and line breaks (1 unit) are counted the way maxLength counts them', () => {
    render(<Harness />);
    const value = '😀'.repeat(450) + '\n'.repeat(100); // 900 + 100 UTF-16 units + 800 = 1,800
    type(value + 'a'.repeat(800));
    expect(value.length).toBe(1000);
    expect(counter()).toHaveTextContent('1,800 of 2,000');
    // 899 emoji-units would be below the threshold: 1,799 units shows nothing
    type('😀'.repeat(449) + 'a'.repeat(901));
    expect(counter()).toBeNull();
  });

  it('N: opening ALREADY at the limit (restored draft / long edit) fires no event and announces nothing', () => {
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'a'.repeat(2000) }} />);
    expect(counter()).toHaveTextContent('2,000 of 2,000');
    expect(limitEvent).not.toHaveBeenCalled();
    expect(announcement()).toHaveTextContent('');
  });

  it('P: but emptying the box and reaching the limit again by typing does fire it, once', () => {
    render(<Harness initial={{ ...EMPTY_NOTE_DRAFT, body: 'a'.repeat(2000) }} />);
    type('');
    type('a'.repeat(2000));
    expect(limitEvent).toHaveBeenCalledTimes(1);
    expect(announcement()).toHaveTextContent('Note is at the 2,000 character limit');
  });
});
