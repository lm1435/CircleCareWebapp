import { render, screen } from '@testing-library/react';
import '@/i18n';
import { RemindersSummaryRow } from '../RemindersSummaryRow';
import { findTipTarget } from '@/tips/targets';

describe('Reminders row as a tip target', () => {
  it('POSITIVE: the "off, pick a time" row is a tip target (not skipped for being aria-disabled) and says no_time', () => {
    render(<RemindersSummaryRow variant="off" />);
    const row = screen.getByTestId('reminders-summary-row');
    expect(row).toHaveAttribute('data-tip-target', 'reminders_row');
    expect(row).toHaveAttribute('data-tip-state', 'no_time');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 44 } as DOMRect);
    expect(findTipTarget('reminders_row')).toBe(row);
  });
  it('NEGATIVE: a genuinely disabled or inert control is still never a target', () => {
    render(
      <div {...({ inert: '' } as object)}>
        <RemindersSummaryRow variant="off" />
      </div>
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 44 } as DOMRect);
    expect(findTipTarget('reminders_row')).toBeNull();
  });
});
