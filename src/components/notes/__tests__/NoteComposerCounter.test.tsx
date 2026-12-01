import { useState, type ReactElement } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import '@/i18n';

vi.mock('@/lib/analytics', async (orig) => {
  const actual = await orig<typeof import('@/lib/analytics')>();
  return { ...actual, Analytics: { ...actual.Analytics, noteLengthLimitReached: vi.fn() } };
});

import { Analytics } from '@/lib/analytics';
import { NoteComposer, EMPTY_NOTE_DRAFT, type NoteDraft } from '../NoteComposer';

const limitEvent = Analytics.noteLengthLimitReached as unknown as ReturnType<typeof vi.fn>;

function Harness({ onCancel }: { onCancel?: () => void }): ReactElement {
  const [draft, setDraft] = useState<NoteDraft>(EMPTY_NOTE_DRAFT);
  return (
    <NoteComposer
      idPrefix="note"
      draft={draft}
      onChange={setDraft}
      onSubmit={() => {}}
      submitLabel="Post"
      onCancel={onCancel}
    />
  );
}

const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const counter = () => screen.queryByTestId('note-counter');
const announcement = () => screen.getByTestId('note-limit-announcement');

describe('NoteComposer character counter', () => {
  beforeEach(() => limitEvent.mockClear());

  it('P: at 1,800 characters the counter appears with the right text, tied to the field', () => {
    render(<Harness />);
    type('a'.repeat(1850));
    expect(counter()).toHaveTextContent('1,850 of 2,000');
    expect(box()).toHaveAttribute('aria-describedby', 'note-counter');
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

  it('P: the edit composer (has Cancel) reports the edit surface', () => {
    render(<Harness onCancel={() => {}} />);
    type('a'.repeat(2000));
    expect(limitEvent).toHaveBeenCalledWith({ surface: 'edit' });
  });

  it('N: below 1,800 nothing is rendered and no live text exists', () => {
    render(<Harness />);
    type('a'.repeat(1799));
    expect(counter()).toBeNull();
    expect(box()).not.toHaveAttribute('aria-describedby');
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
});
