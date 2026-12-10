import { render, screen } from '@testing-library/react';
import '@/i18n';
import { EditSummaryRow } from '../EditSummaryRow';

const row = (over: Record<string, unknown> = {}) => (
  <EditSummaryRow
    testId="r"
    icon="calendar-outline"
    title="When?"
    lines={['Every day']}
    changed={false}
    expanded={false}
    panelId="r-panel-id"
    onPress={() => {}}
    {...over}
  >
    <span>BODY</span>
  </EditSummaryRow>
);

describe('EditSummaryRow open state', () => {
  it('P: open = moss border, square bottom, body in the attached inset container, no "Change"', () => {
    render(row({ expanded: true }));
    const btn = screen.getByTestId('r-row');
    expect(btn.className).toContain('border-moss!');
    expect(btn.className).toContain('rounded-b-none');
    const panel = screen.getByTestId('r-panel');
    expect(panel.className).toContain('bg-bg-2');
    expect(panel.className).toContain('border-t-0');
    expect(panel).toHaveTextContent('BODY');
    expect(btn).not.toHaveTextContent('Change');
    expect(screen.getByTestId('r-collapse')).toBeInTheDocument();
  });
  it('N: closed = plain card, shows "Change", panel has no container style', () => {
    render(row());
    expect(screen.getByTestId('r-row').className).not.toContain('border-moss!');
    expect(screen.getByTestId('r-row')).toHaveTextContent('Change');
    expect(screen.getByTestId('r-panel').className).not.toContain('bg-bg-2');
  });
  it('N: changed + open keeps the heavier ink border, never the open accent', () => {
    render(row({ expanded: true, changed: true }));
    const btn = screen.getByTestId('r-row');
    expect(btn.className).toContain('border-ink!');
    expect(btn.className).not.toContain('border-moss!');
    expect(screen.getByTestId('r-panel').className).toContain('border-ink!');
  });
});
