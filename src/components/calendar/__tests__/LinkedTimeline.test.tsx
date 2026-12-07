import { render, screen, within } from '@testing-library/react';
import '@/i18n';
import { LinkedTimeline } from '../LinkedTimeline';

// The "Times" timeline of the edit question (owner 2026-12-06, mock edit-times-v5). Mobile: ConfirmModalV5.test.tsx.
describe('LinkedTimeline', () => {
  it('P: one row per time, the time only, with a "Times" heading; the edited row is old struck -> new with a "this one" pill', () => {
    render(
      <LinkedTimeline
        items={[
          { rootId: 'a', label: '9:00 PM', from: '11:00 PM', mine: true },
          { rootId: 'b', label: '11:05 PM', mine: false },
        ]}
      />
    );
    expect(screen.getByRole('heading', { name: 'Times' })).toBeInTheDocument();
    const rows = screen.getAllByTestId('linked-timeline-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByTestId('linked-timeline-old').tagName).toBe('DEL');
    expect(within(rows[0]).getByTestId('linked-timeline-old')).toHaveTextContent('11:00 PM');
    expect(rows[0]).toHaveTextContent('9:00 PM');
    expect(within(rows[0]).getByTestId('linked-timeline-this-one')).toHaveTextContent('this one');
    // the spoken form reads the arrow as words
    expect(rows[0]).toHaveTextContent('11:00 PM changes to 9:00 PM');
  });
  it('N: plain times have no strike-through; only the opened one has the pill', () => {
    render(
      <LinkedTimeline
        items={[
          { rootId: 'a', label: '8:00 AM', mine: true },
          { rootId: 'b', label: '12:00 PM', mine: false },
          { rootId: 'c', label: '4:00 PM', mine: false },
        ]}
      />
    );
    expect(screen.queryByTestId('linked-timeline-old')).toBeNull();
    expect(screen.getAllByTestId('linked-timeline-this-one')).toHaveLength(1);
    expect(screen.getAllByTestId('linked-timeline-row')).toHaveLength(3);
  });
  it('P: the edited row is read once: the visual old time, arrow and new time are aria-hidden, the words are spoken', () => {
    render(<LinkedTimeline items={[{ rootId: 'a', label: '9:00 PM', from: '11:00 PM', mine: true }]} />);
    const old = screen.getByTestId('linked-timeline-old');
    expect(old.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByText('9:00 PM').closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByText('11:00 PM changes to 9:00 PM').className).toContain('sr-only');
  });
  it('N: a plain time is not aria-hidden', () => {
    render(<LinkedTimeline items={[{ rootId: 'a', label: '8:00 AM', mine: false }]} />);
    expect(screen.getByText('8:00 AM').closest('[aria-hidden="true"]')).toBeNull();
  });
});
