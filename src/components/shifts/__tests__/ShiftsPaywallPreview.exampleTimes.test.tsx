/**
 * 1.4.2 i18n audit C: the example shift times were hardcoded "8:00 AM – 2:00 PM" in the strings. They are
 * formatted at render time in the viewer's clock. 1.4.6: the example now lives on the paywall (no teaser dialog).
 * Mobile twin: mobile/src/__tests__/components/exampleTimesFollowClock.test.tsx.
 */
import { render, screen } from '@testing-library/react';
import '@/i18n';
import { ShiftsPaywallPreview } from '../ShiftsPaywallPreview';

let mockHourCycle: '12h' | '24h' = '12h';
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => mockHourCycle }));

function renderPreview(): string {
  render(<ShiftsPaywallPreview />);
  return document.body.textContent ?? '';
}

beforeEach(() => {
  mockHourCycle = '12h';
});

describe('ShiftsPaywallPreview example times', () => {
  // POSITIVE
  it('12-hour viewer: 8:00 AM – 2:00 PM, 2:00 PM – 8:00 PM, 8:00 PM – 8:00 AM', () => {
    const text = renderPreview();
    expect(text).toContain('8:00 AM – 2:00 PM');
    expect(text).toContain('2:00 PM – 8:00 PM');
    expect(text).toContain('8:00 PM – 8:00 AM');
  });

  it('24-hour viewer: 08:00 – 14:00, 14:00 – 20:00, 20:00 – 08:00', () => {
    mockHourCycle = '24h';
    const text = renderPreview();
    expect(text).toContain('08:00 – 14:00');
    expect(text).toContain('14:00 – 20:00');
    expect(text).toContain('20:00 – 08:00');
  });

  it('carries the sentence and the three rows (the title is the paywall headline)', () => {
    renderPreview();
    expect(screen.getByTestId('shifts-paywall-body')).toHaveTextContent(/who covers each block of time/i);
    expect(screen.getByTestId('shifts-paywall-preview').children).toHaveLength(3);
  });

  // NEGATIVE
  it('24-hour viewer never sees AM/PM or a raw {{placeholder}}', () => {
    mockHourCycle = '24h';
    const text = renderPreview();
    expect(screen.getByText('Morning')).toBeInTheDocument();
    expect(text).not.toMatch(/\b[AP]M\b/);
    expect(text).not.toContain('{{');
  });
});
