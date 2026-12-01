// The History tab's hero. Two things it must never do: claim a trend it does
// not have, and accuse a circle of 0% adherence when nothing was ever
// scheduled.

import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import '@/i18n';
import { AdherenceHero } from '../AdherenceHero';
import { ToastProvider } from '@/components/ui/Toast';
import type { AdherenceReport } from '@/api/medicationConfirmations';

const mockUseAdherenceReport = vi.fn();
vi.mock('@/hooks/useMedConfirmation', () => ({
  useAdherenceReport: (circleId: string, period: string) =>
    mockUseAdherenceReport(circleId, period),
}));

function report(summary: Partial<AdherenceReport['summary']>): { data: AdherenceReport } {
  return {
    data: {
      period_days: 30,
      start_date: '2026-08-07',
      end_date: '2026-09-05',
      summary: {
        total_scheduled: 60,
        taken: 50,
        taken_late: 2,
        not_marked: 8,
        skipped: 0,
        adherence_rate: 82,
        trend: 'stable',
        trend_change: 0,
        ...summary,
      },
      daily_breakdown: [],
      by_medication: [],
      time_breakdown: [],
    } as AdherenceReport,
  };
}

let lastLocation: { pathname: string; state: unknown } | null = null;
function LocationProbe() {
  const location = useLocation();
  lastLocation = { pathname: location.pathname, state: location.state };
  return null;
}

function renderHero() {
  return render(
    <MemoryRouter initialEntries={['/circles/circle-1/meds']}>
      <ToastProvider>
        <LocationProbe />
        <Routes>
          <Route path="/circles/:circleId/meds" element={
              // The hero's own slot: the providers around it render their own
              // DOM, so "renders nothing" is asserted on this box.
              <div data-testid="hero-slot">
                <AdherenceHero circleId="circle-1" />
              </div>
            }
          />
          <Route path="/circles/:circleId/report" element={<div>Report page stub</div>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  lastLocation = null;
});

describe('AdherenceHero', () => {
  it('asks for the 30-day window and shows the rounded rate', () => {
    mockUseAdherenceReport.mockReturnValue({ ...report({ adherence_rate: 81.6 }), isPending: false });
    renderHero();

    expect(mockUseAdherenceReport).toHaveBeenCalledWith('circle-1', '30d');
    expect(screen.getByText('82%')).toBeInTheDocument();
    expect(screen.queryByText('Adherence · 30 days')).toBeNull();
  });

  it('names an improving trend in neutral ink-3 (not moss) with the up arrow', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'improving', trend_change: 7 }),
      isPending: false,
    });
    renderHero();

    const trend = screen.getByText('+7% vs last month');
    expect(trend.className).toContain('text-ink-3');
    expect(trend.className).not.toContain('text-moss');
  });

  // The sign is EXPLICIT on a decline. Mobile passes `sign: change > 0 ? '+' :
  // ''`, so a 7-point drop rendered as "7% vs last month" — the same words a
  // 7-point rise would get, in a different colour. Colour alone is not a
  // signal (WCAG 2.1 AA, SC 1.4.1) and here it was not even a correct one.
  it('names a declining trend in neutral ink-3 (not terracotta), with the sign in the text', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'declining', trend_change: -7 }),
      isPending: false,
    });
    renderHero();

    const trend = screen.getByText('-7% vs last month');
    expect(trend.className).toContain('text-ink-3');
    expect(trend.className).not.toContain('text-terracotta');
  });

  // THE BACKEND CALLS ANYTHING INSIDE ±5 POINTS 'stable' while still sending
  // the real `trend_change`. Keying the copy off the WORD printed "Same as last
  // month" over a genuine five-point slide — the size of change a caregiver
  // most needs to catch, because it is the one still recoverable. Mobile shows
  // the signed figure whenever `trend_change !== 0`.
  it('shows a signed five-point slide the backend labelled stable', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'stable', trend_change: -5 }),
      isPending: false,
    });
    renderHero();

    const trend = screen.getByText('-5% vs last month');
    expect(trend.className).toContain('text-ink-3');
    expect(trend.className).not.toContain('text-terracotta');
    expect(screen.queryByText('Same as last month')).toBeNull();
  });

  it('shows a signed five-point gain the backend labelled stable', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'stable', trend_change: 5 }),
      isPending: false,
    });
    renderHero();

    const trend = screen.getByText('+5% vs last month');
    expect(trend.className).toContain('text-ink-3');
    expect(trend.className).not.toContain('text-moss');
  });

  it('says so in words when nothing changed', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'stable', trend_change: 0 }),
      isPending: false,
    });
    renderHero();

    expect(screen.getByText('Same as last month')).toBeInTheDocument();
    expect(screen.queryByText(/vs last month/)).toBeNull();
  });

  // PK25: the server sends trend_available:false when a half of the 30 days had nothing due
  // (a new medication). There is no month to compare, so NO trend row at all -- not even
  // "Same as last month", which would be as false as the +80% it replaces.
  it('shows no trend row when the server says the trend is not available', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'stable', trend_change: 0, trend_available: false }),
      isPending: false,
    });
    renderHero();

    expect(screen.getByText('82%')).toBeInTheDocument();
    expect(screen.queryByText('Same as last month')).toBeNull();
    expect(screen.queryByText(/vs last month/)).toBeNull();
    // The report link row is still there.
    expect(screen.getByRole('link', { name: /Report for the doctor/ })).toBeInTheDocument();
  });

  it('trend_available:true behaves like the field being absent', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'improving', trend_change: 7, trend_available: true }),
      isPending: false,
    });
    renderHero();

    expect(screen.getByText('+7% vs last month')).toBeInTheDocument();
  });

  // Zero is zero whatever the verdict says: "+0% vs last month" reads as a
  // measured claim about nothing.
  it('treats a zero change as unchanged even when the trend says improving', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ trend: 'improving', trend_change: 0 }),
      isPending: false,
    });
    renderHero();

    expect(screen.getByText('Same as last month')).toBeInTheDocument();
  });

  // "0% adherence" over a circle whose medications were added yesterday is a
  // false accusation, not a statistic. HistoryList's empty state says the true
  // thing instead.
  it('nothing scheduled (the read answered): no rate and no 0%, the empty line, and the report link is still reachable', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ total_scheduled: 0, adherence_rate: 0 }),
      isPending: false,
      isSuccess: true,
    });
    renderHero();

    expect(screen.getByTestId('history-report-empty')).toHaveTextContent(
      'The last-30-days summary appears here once doses are marked.'
    );
    expect(screen.queryByTestId('history-adherence-summary')).toBeNull();
    expect(screen.queryByText('0%')).toBeNull();
    expect(screen.getByRole('link', { name: /Report for the doctor/ })).toHaveAttribute(
      'href',
      '/circles/circle-1/report?from=meds_history'
    );
  });

  it('N: nothing scheduled and the read has not answered as a success: no empty line, but the link is still there', () => {
    mockUseAdherenceReport.mockReturnValue({
      ...report({ total_scheduled: 0, adherence_rate: 0 }),
      isPending: false,
      isSuccess: false,
    });
    renderHero();

    expect(screen.queryByTestId('history-report-empty')).toBeNull();
    expect(screen.getByRole('link', { name: /Report for the doctor/ })).toBeInTheDocument();
  });

  it('N: with doses on record the card shows and the empty line does not', () => {
    mockUseAdherenceReport.mockReturnValue({ ...report({}), isPending: false, isSuccess: true });
    renderHero();

    expect(screen.getByTestId('history-adherence-card')).toBeInTheDocument();
    expect(screen.queryByTestId('history-report-empty')).toBeNull();
  });

  it('when the report failed to load: no rate, but the report link is still reachable', () => {
    mockUseAdherenceReport.mockReturnValue({ data: undefined, isPending: false });
    renderHero();

    expect(screen.queryByTestId('history-adherence-summary')).toBeNull();
    expect(screen.getByRole('link', { name: /Report for the doctor/ })).toBeInTheDocument();
  });

  it('shows a busy skeleton while the report is in flight', () => {
    mockUseAdherenceReport.mockReturnValue({ data: undefined, isPending: true });
    renderHero();

    expect(screen.getByText('Loading adherence…')).toBeInTheDocument();
    // N: no link while the card is a skeleton (it appears with the card).
    expect(screen.queryByRole('link', { name: /Report for the doctor/ })).toBeNull();
  });
});

// "Report for the doctor": its own full-width row under a divider (mock 4), a plain link to the unified report
// page. No Premium gate here any more: the page decides per row (see DoctorReportPage.test.tsx).
describe('AdherenceHero: the report link row', () => {
  it('P: a plain link to /report?from=meds_history, in a row that is the last child of the card (under a divider)', () => {
    mockUseAdherenceReport.mockReturnValue({ ...report({}), isPending: false, isSuccess: true });
    renderHero();

    const link = screen.getByRole('link', { name: 'Report for the doctor' });
    expect(link).toHaveAttribute('href', '/circles/circle-1/report?from=meds_history');
    expect(link.className).toContain('border-t');
    expect(link.className).toContain('w-full');
    const card = screen.getByTestId('history-adherence-card');
    expect(card.lastElementChild).toBe(link);
    // The old half-width label-row button is gone.
    expect(screen.queryByTestId('history-export-button')).toBeNull();
    expect(screen.queryByRole('button', { name: /Report for the doctor/ })).toBeNull();
  });

  it('P: following it navigates to the report page and opens no dialog and no upgrade toast', async () => {
    const userEvent = (await import('@testing-library/user-event')).default;
    mockUseAdherenceReport.mockReturnValue({ ...report({}), isPending: false, isSuccess: true });
    renderHero();

    await userEvent.setup().click(screen.getByRole('link', { name: 'Report for the doctor' }));

    expect(lastLocation?.pathname).toBe('/circles/circle-1/report');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('N: it is not hidden for any role or tier (no premium or canEdit gate in the hero)', () => {
    mockUseAdherenceReport.mockReturnValue({ ...report({}), isPending: false, isSuccess: true });
    renderHero();
    // The hero reads no circle state at all: one link, same for owner, member, view-only, free or Premium.
    expect(within(screen.getByTestId('history-adherence-card')).getAllByRole('link')).toHaveLength(1);
  });
});
