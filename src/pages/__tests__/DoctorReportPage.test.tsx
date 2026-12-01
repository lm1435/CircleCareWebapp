import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';

// "Report for the doctor" page (docs/plans/unified-doctor-report.md sections 2, 3, 5; web twin of mobile's screen).
// The page is real; the data hooks, the export and the analytics sink are stubs so each test names ONE rule.
// The Premium gate is REAL (`usePremiumGate`, reading the circle-detail cache and the signed-in user), so the
// role notices are the ones a user would see.

const mockUseCircle = vi.fn();
vi.mock('@/hooks/useCircle', () => ({ useCircle: (id: string) => mockUseCircle(id) }));

const mockMeds = vi.fn();
vi.mock('@/hooks/useEmergencyMedications', () => ({
  useEmergencyMedications: (...a: unknown[]) => mockMeds(...a),
}));

const mockReportQuery = vi.fn();
vi.mock('@/hooks/useMedConfirmation', () => ({
  useAdherenceReport: (...a: unknown[]) => mockReportQuery(...a),
}));

const mockVisitNotes = vi.fn();
vi.mock('@/hooks/useEventNotes', () => ({
  useEventNotesRange: (...a: unknown[]) => mockVisitNotes(...a),
}));
const mockCareNotes = vi.fn();
vi.mock('@/hooks/useCareNotes', () => ({
  useCareNotes: (...a: unknown[]) => mockCareNotes(...a),
}));

vi.mock('@/api/vitals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/vitals')>()),
  getVitals: vi.fn(),
}));
import { getVitals } from '@/api/vitals';

const mockCreateReport = vi.fn();
let mockIsCreating = false;
vi.mock('@/hooks/useDoctorReportExport', () => ({
  useDoctorReportExport: () => ({ createReport: mockCreateReport, isCreating: mockIsCreating }),
}));

vi.mock('@/lib/webBillingConfig', () => ({ isWebBillingConfigured: vi.fn(() => true) }));

const mockOpened = vi.fn();
const mockLocked = vi.fn();
vi.mock('@/lib/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics')>();
  return {
    ...actual,
    Analytics: {
      ...actual.Analytics,
      doctorReportOpened: (...a: unknown[]) => mockOpened(...a),
      doctorReportLockedTapped: (...a: unknown[]) => mockLocked(...a),
    },
  };
});

import DoctorReportPage from '@/pages/DoctorReportPage';
import { ToastProvider } from '@/components/ui/Toast';
import { queryClient as singleton } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryKeys';
import { useAuthStore } from '@/store/authStore';
import type { CircleDetail } from '@/api/circleMembers';

const CIRCLE_ID = 'circle-1';

interface CircleState {
  premium: boolean;
  viewOnly: boolean;
  role: 'owner' | 'manager' | 'member';
  zone: string | null;
}

function setCircle(state: Partial<CircleState> = {}): void {
  const s: CircleState = { premium: true, viewOnly: false, role: 'owner', zone: 'America/Denver', ...state };
  mockUseCircle.mockReturnValue({
    circle: { recipient_name: 'Margaret Alvarez', care_recipient_timezone: s.zone },
    isPremiumCircle: s.premium && !s.viewOnly,
    viewOnly: s.viewOnly,
    viewerRole: s.role,
    timezone: 'America/Denver',
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  // The gate reads ownership from the circle-detail cache and the signed-in user.
  singleton.setQueryData(queryKeys.circleDetail(CIRCLE_ID), {
    id: CIRCLE_ID,
    owner_id: 'owner-1',
    view_only: s.viewOnly,
    is_premium_circle: s.premium && !s.viewOnly,
    members: [
      { id: 'm1', user_id: 'owner-1', role: 'owner', first_name: 'Ana' },
      { id: 'm2', user_id: 'user-2', role: s.role === 'owner' ? 'member' : s.role, first_name: 'Luis' },
    ],
  } as unknown as CircleDetail);
  useAuthStore.setState({
    user: {
      id: s.role === 'owner' ? 'owner-1' : 'user-2',
      email: 'x@y.z',
      first_name: null,
      last_name: null,
    },
  });
}

function med(i: number, over: Record<string, unknown> = {}) {
  return { id: `m${i}`, title: `Med ${i}`, medication_name: `Med ${i}`, medication_dosage: '5mg', scheduled_time: '08:00', ...over };
}

function setMeds(active = 7, asNeeded = 0, stopped = 0): void {
  const activeRows = Array.from({ length: active }, (_, i) => med(i));
  const asNeededRows = Array.from({ length: asNeeded }, (_, i) => med(100 + i, { as_needed: true, scheduled_time: null }));
  // Recently stopped rows are in the export list but NOT in the Current medications count.
  const stoppedRows = Array.from({ length: stopped }, (_, i) =>
    med(200 + i, { discontinued_at: '2026-01-01T00:00:00.000Z' })
  );
  mockMeds.mockReturnValue({
    active: activeRows,
    asNeeded: asNeededRows,
    forExport: [...activeRows, ...asNeededRows, ...stoppedRows],
    isLoading: false,
  });
}

function setReport(
  over: { total?: number; asNeededDoses?: number; loaded?: boolean; failed?: boolean; rate?: number } = {}
): void {
  const { total = 30, asNeededDoses = 3, loaded = true, failed = false, rate = 86.4 } = over;
  if (failed) {
    mockReportQuery.mockReturnValue({ isSuccess: false, isError: true, data: undefined });
    return;
  }
  mockReportQuery.mockReturnValue(
    loaded
      ? {
          isSuccess: true,
          data: {
            summary: { total_scheduled: total, adherence_rate: rate },
            as_needed: { medications: [{ doses: Array.from({ length: asNeededDoses }, (_, i) => ({ id: `d${i}` })) }] },
          },
        }
      : { isSuccess: false, data: undefined }
  );
}

function setNotes(visit: number | null | 'failed', care: number | null | 'failed'): void {
  mockVisitNotes.mockReturnValue(
    visit === 'failed'
      ? { isSuccess: false, isError: true, isPlaceholderData: false, data: undefined }
      : visit === null
      ? { isSuccess: false, isPlaceholderData: false, data: undefined }
      : { isSuccess: true, isPlaceholderData: false, data: Array.from({ length: visit }, (_, i) => ({ id: `v${i}` })) }
  );
  mockCareNotes.mockReturnValue(
    care === 'failed'
      ? { isSuccess: false, isError: true, isPlaceholderData: false, data: undefined }
      : care === null
      ? { isSuccess: false, isPlaceholderData: false, data: undefined }
      : { isSuccess: true, isPlaceholderData: false, data: { notes: Array.from({ length: care }, (_, i) => ({ id: `c${i}` })) } }
  );
}

function renderPage(search = '?from=emergency_icon') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/report${search}`]}>
          <Routes>
            <Route path="/circles/:circleId/report" element={<DoctorReportPage />} />
            <Route path="/upgrade" element={<p>Upgrade page stub</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

const sw = (name: string | RegExp): HTMLElement => screen.getByRole('switch', { name });
const checked = (el: HTMLElement): boolean => el.getAttribute('aria-checked') === 'true';

beforeEach(() => {
  vi.clearAllMocks();
  singleton.clear();
  mockIsCreating = false;
  setCircle();
  setMeds();
  setReport();
  setNotes(2, 9);
  vi.mocked(getVitals).mockResolvedValue([{ id: 'v' } as never]);
  mockCreateReport.mockResolvedValue({ ok: true, skipped: [] });
});

describe('DoctorReportPage: layout and copy', () => {
  it('shows the recipient as the eyebrow, the title, the sub-line, the period, both cards and one Create button', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Report for the doctor' })).toBeInTheDocument();
    expect(screen.getByText('Margaret Alvarez')).toBeInTheDocument();
    expect(screen.getByTestId('page-subtitle')).toHaveTextContent(
      'Choose what goes in the PDF. Only ticked sections are printed.'
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Include' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Notes from the period' })).toBeInTheDocument();
    expect(screen.getByTestId('report-period-note')).toHaveTextContent(
      'Covers doses, vitals and notes. Notes go back at most 90 days.'
    );
    expect(screen.getAllByRole('button', { name: 'Create report' })).toHaveLength(1);
    expect(screen.getByTestId('report-privacy')).toHaveTextContent(/sensitive health information/);
  });

  it('shows the rows in the spec order with the first name in "About {name}"', async () => {
    renderPage();
    await screen.findByTestId('doctor-report-page');
    const labels = screen.getAllByRole('switch').map((s) => s.getAttribute('aria-labelledby'));
    const names = labels.map((id) => document.getElementById(id as string)?.textContent);
    expect(names).toEqual([
      'About Margaret',
      'Current medications',
      'Doses taken over a period',
      'Vitals readings and trends',
      'Visit notes',
      'Daily care notes',
    ]);
  });

  it('renders Spanish from the spec wording', async () => {
    const i18n = (await import('@/i18n')).default;
    await i18n.changeLanguage('es');
    try {
      renderPage();
      expect(await screen.findByRole('heading', { level: 1, name: 'Reporte para el médico' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Crear reporte' })).toBeInTheDocument();
      expect(screen.getByText('Datos de Margaret')).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('shows a loading state, not the form, while the circle is loading', () => {
    mockUseCircle.mockReturnValue({ circle: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    renderPage();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('N: a failed circle load shows Retry, never the form', async () => {
    const refetch = vi.fn();
    mockUseCircle.mockReturnValue({ circle: undefined, isLoading: false, isError: true, refetch });
    renderPage();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Create report' })).not.toBeInTheDocument();
  });
});

describe('DoctorReportPage: pre-ticks per entry point (spec section 3)', () => {
  it.each([
    ['emergency_icon', [true, true, false, false, false, false]],
    ['today', [true, true, true, false, false, false]],
    ['meds_history', [true, true, true, false, false, false]],
  ] as const)('P: Premium owner from %s', async (entry, expected) => {
    renderPage(`?from=${entry}`);
    await screen.findByTestId('doctor-report-page');
    expect(screen.getAllByRole('switch').map(checked)).toEqual(expected);
  });

  it.each(['', '?from=nonsense', '?from=%3Cscript%3E', '?other=1'])('N: an unknown or missing entry (%s) falls back to the Emergency pre-ticks', async (search) => {
    renderPage(search);
    await screen.findByTestId('doctor-report-page');
    expect(screen.getAllByRole('switch').map(checked)).toEqual([true, true, false, false, false, false]);
    expect(mockOpened).toHaveBeenCalledWith(expect.objectContaining({ from: 'emergency_icon' }));
  });

  it('N: Today on a FREE circle does not tick Doses: it is locked, with no switch', async () => {
    setCircle({ premium: false });
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    expect(screen.queryByRole('switch', { name: /Doses taken/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Doses taken over a period, Premium, locked' })).toBeInTheDocument();
    expect(screen.getAllByRole('switch').map(checked)).toEqual([true, true, false, false]);
  });

  it('N: Vitals is never pre-ticked, whatever the entry', async () => {
    for (const entry of ['today', 'meds_history', 'emergency_icon']) {
      const { unmount } = renderPage(`?from=${entry}`);
      await screen.findByTestId('doctor-report-page');
      expect(checked(sw('Vitals readings and trends'))).toBe(false);
      unmount();
    }
  });

  it('N: nothing is remembered between openings (a fresh mount starts from the pre-ticks again)', async () => {
    const user = userEvent.setup();
    const first = renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    await user.click(sw(/Doses taken/));
    expect(checked(sw(/Doses taken/))).toBe(false);
    first.unmount();
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    expect(checked(sw(/Doses taken/))).toBe(true);
  });
});

describe('DoctorReportPage: period', () => {
  const periodSelect = (): HTMLSelectElement => screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement;

  it('P: ONE row (a labelled native select), six options in order, "Last 30 days" selected by default, no radio rows', async () => {
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(Array.from(periodSelect().options).map((o) => o.value)).toEqual(['7d', '14d', '30d', '60d', '90d', 'all']);
    expect(periodSelect().value).toBe('30d');
    expect(screen.getByRole('option', { name: 'Last 30 days' })).toHaveProperty('selected', true);
    expect(screen.getByRole('option', { name: 'All time' })).toHaveProperty('selected', false);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('P: the chosen period reaches Create, and the report/notes/vitals counts are asked for that period', async () => {
    const user = userEvent.setup();
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    await user.selectOptions(periodSelect(), '7d');
    expect(mockReportQuery).toHaveBeenLastCalledWith(CIRCLE_ID, '7d', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport).toHaveBeenCalledWith(expect.objectContaining({ period: '7d', entry: 'today' }));
  });

  it('P: All time is offered and sent as "all"', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.selectOptions(periodSelect(), 'all');
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport).toHaveBeenCalledWith(expect.objectContaining({ period: 'all' }));
  });

  it('N: while creating a change is ignored (the select stays focusable, aria-disabled) and the period stays', async () => {
    mockIsCreating = true;
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(periodSelect()).toHaveAttribute('aria-disabled', 'true');
    expect(periodSelect()).not.toBeDisabled();
    await user.selectOptions(periodSelect(), '7d');
    expect(periodSelect().value).toBe('30d');
    expect(mockReportQuery).not.toHaveBeenCalledWith(CIRCLE_ID, '7d', expect.anything());
  });

  it('N: a value outside the six periods is not accepted', async () => {
    renderPage();
    await screen.findByTestId('doctor-report-page');
    fireEvent.change(periodSelect(), { target: { value: '45d' } });
    expect(periodSelect().value).toBe('30d');
  });
});

describe('DoctorReportPage: Create', () => {
  it('P: sends the effective sections, the entry and whether the circle has an as-needed medication', async () => {
    setMeds(3, 1);
    const user = userEvent.setup();
    renderPage('?from=meds_history');
    await screen.findByTestId('doctor-report-page');
    await user.click(sw('Visit notes'));
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport).toHaveBeenCalledTimes(1);
    expect(mockCreateReport).toHaveBeenCalledWith({
      sections: {
        about: true,
        medications: true,
        doses: true,
        vitals: false,
        visitNotes: true,
        careNotes: false,
        asNeededLog: false,
      },
      period: '30d',
      entry: 'meds_history',
      hasAsNeededMedication: true,
    });
  });

  it('N: a failed creation leaves the page usable: still enabled, switches intact, no "left out" line', async () => {
    mockCreateReport.mockResolvedValue({ ok: false, skipped: [] });
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    const button = screen.getByRole('button', { name: 'Create report' });
    expect(button).toBeEnabled();
    expect(checked(sw('About Margaret'))).toBe(true);
    expect(screen.getByTestId('report-left-out')).toBeEmptyDOMElement();
    await user.click(button);
    expect(mockCreateReport).toHaveBeenCalledTimes(2);
  });

  it('P: a section the export could not load is named in the status line', async () => {
    mockCreateReport.mockResolvedValue({ ok: true, skipped: ['vitals', 'visit_notes'] });
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(await screen.findByText("Left out: Vitals readings and trends, Visit notes. Couldn’t load.")).toBeInTheDocument();
    // Changing a switch clears the stale line.
    await user.click(sw('Visit notes'));
    expect(screen.getByTestId('report-left-out')).toBeEmptyDOMElement();
  });

  it('while creating: busy not disabled (focus stays), spinner, the wait is announced, switches and period are inert', async () => {
    mockIsCreating = true;
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    const button = screen.getByTestId('report-create');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    button.focus();
    expect(button).toHaveFocus();
    expect(screen.getByTestId('report-status')).toHaveTextContent('Generating PDF...');
    for (const s of screen.getAllByRole('switch')) expect(s).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.setup().click(sw('Visit notes'));
    expect(checked(sw('Visit notes'))).toBe(false);
  });

  // Owner's web gate, 2026-11-30: aria-disabled alone did not stop the value moving while the PDF was generating.
  it('N: while creating, the Period cannot move: every other choice is unselectable and a change is dropped', async () => {
    mockIsCreating = true;
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    const select = screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement;
    const before = select.value;
    expect(select).not.toBeDisabled(); // focus must be able to stay on the page's controls
    const options = Array.from(select.options);
    expect(options.length).toBeGreaterThan(1);
    for (const option of options) expect(option.disabled).toBe(option.value !== before);
    await userEvent.setup().selectOptions(select, options.find((o) => o.value !== before)!.value).catch(() => undefined);
    expect(select.value).toBe(before);
  });

  it('P: when not creating, every Period choice is selectable', async () => {
    mockIsCreating = false;
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    const select = screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement;
    for (const option of Array.from(select.options)) expect(option.disabled).toBe(false);
  });

  it('N: nothing printable ticked: Create is disabled, the reason is shown and linked, and a press does nothing', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.click(sw('About Margaret'));
    await user.click(sw('Current medications'));
    const button = screen.getByRole('button', { name: 'Create report' });
    expect(button).toBeDisabled();
    expect(screen.getByTestId('report-nothing')).toHaveTextContent('Tick at least one section that has something in it.');
    expect(button).toHaveAttribute('aria-describedby', 'report-nothing');
    await user.click(button);
    expect(mockCreateReport).not.toHaveBeenCalled();
    // And it comes back as soon as something is ticked.
    await user.click(sw('Visit notes'));
    expect(screen.getByRole('button', { name: 'Create report' })).toBeEnabled();
    expect(screen.queryByTestId('report-nothing')).not.toBeInTheDocument();
  });
});

describe('DoctorReportPage: rows with nothing to print', () => {
  it('N: no scheduled doses in the period: Doses says so, is disabled and unticked even from Today (pre-tick cleared)', async () => {
    setReport({ total: 0 });
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    const doses = sw(/Doses taken/);
    expect(doses).toBeDisabled();
    expect(checked(doses)).toBe(false);
    expect(within(screen.getByTestId('report-row-doses')).getByText('No doses scheduled in this period')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections.doses).toBe(false);
  });

  it('N: no vitals readings: Vitals says so and cannot be switched on', async () => {
    vi.mocked(getVitals).mockResolvedValue([]);
    const user = userEvent.setup();
    renderPage();
    const vitals = await screen.findByRole('switch', { name: 'Vitals readings and trends' });
    await waitFor(() => expect(vitals).toBeDisabled());
    expect(within(screen.getByTestId('report-row-vitals')).getByText('No readings in this period')).toBeInTheDocument();
    await user.click(vitals);
    expect(checked(vitals)).toBe(false);
  });

  it('N: a notes row with none in the period says so and cannot be switched on', async () => {
    setNotes(0, 0);
    renderPage();
    await screen.findByTestId('doctor-report-page');
    for (const name of ['Visit notes', 'Daily care notes']) {
      expect(sw(name)).toBeDisabled();
    }
    expect(within(screen.getByTestId('report-row-visitNotes')).getByText('None in this period')).toBeInTheDocument();
  });

  it('P: notes rows show their counts once known (and nothing while unknown)', async () => {
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(within(screen.getByTestId('report-row-visitNotes')).getByText('2 visit notes')).toBeInTheDocument();
    expect(within(screen.getByTestId('report-row-careNotes')).getByText('9 daily care notes')).toBeInTheDocument();
  });

  it('N: counts not known yet (loading or failed) leave the rows tickable with no count line', async () => {
    setNotes(null, null);
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(sw('Visit notes')).toBeEnabled();
    await user.click(sw('Visit notes'));
    expect(checked(sw('Visit notes'))).toBe(true);
  });

  it('P: Current medications shows its count; none on file says "None added yet" and STAYS tickable', async () => {
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(within(screen.getByTestId('report-row-medications')).getByText('7 medications')).toBeInTheDocument();
  });

  it('N: no medications on file: "None added yet", still tickable (About alone is a valid hand-off)', async () => {
    setMeds(0, 0);
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(within(screen.getByTestId('report-row-medications')).getByText('None added yet')).toBeInTheDocument();
    expect(sw('Current medications')).toBeEnabled();
    expect(checked(sw('Current medications'))).toBe(true);
  });
});

describe('DoctorReportPage: the as-needed dose log', () => {
  it('N: no as-needed medication: no row at all', async () => {
    setMeds(5, 0);
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    expect(screen.queryByTestId('report-row-asNeededLog')).not.toBeInTheDocument();
  });

  it('P: with an as-needed medication the row exists, is OFF by default, and can be ticked and sent', async () => {
    setMeds(5, 2);
    const user = userEvent.setup();
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    const log = sw('As-needed dose log');
    expect(checked(log)).toBe(false);
    await user.click(log);
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections.asNeededLog).toBe(true);
  });

  it('N: on a free circle the log row is locked like Doses and cannot be sent', async () => {
    setMeds(5, 2);
    setCircle({ premium: false });
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    expect(screen.queryByRole('switch', { name: 'As-needed dose log' })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'As-needed dose log, Premium, locked' }));
    expect(mockLocked).toHaveBeenCalledWith('doses', 'owner');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections.asNeededLog).toBe(false);
  });

  it('N: no as-needed doses in the period: the row says so and cannot be switched on', async () => {
    setMeds(5, 2);
    setReport({ asNeededDoses: 0 });
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(sw('As-needed dose log')).toBeDisabled();
    expect(within(screen.getByTestId('report-row-asNeededLog')).getByText('No as-needed doses in this period')).toBeInTheDocument();
  });
});

describe('DoctorReportPage: Premium by role and tier', () => {
  const ROW = (n: string) => screen.getByRole('button', { name: `${n}, Premium, locked` });

  async function openFree(state: Partial<CircleState>) {
    setCircle({ premium: false, ...state });
    const user = userEvent.setup();
    renderPage('?from=meds_history');
    await screen.findByTestId('doctor-report-page');
    return user;
  }

  it('N12: a free viewer sees BOTH Premium rows (not hidden), the quiet Premium word, and the one caption with the link', async () => {
    await openFree({});
    expect(ROW('Doses taken over a period')).toBeInTheDocument();
    expect(ROW('Vitals readings and trends')).toBeInTheDocument();
    expect(screen.getAllByText('Premium')).toHaveLength(2);
    expect(screen.getByTestId('report-premium-caption')).toHaveTextContent(
      'Doses over a period and vitals are part of Premium. See Premium'
    );
    // Free rows are untouched.
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true', 'false', 'false']);
  });

  it('N1: free OWNER taps Doses -> the Upgrade offer (to /upgrade with the feature context); no report, locked event only', async () => {
    const user = await openFree({ role: 'owner' });
    await user.click(ROW('Doses taken over a period'));
    expect(mockLocked).toHaveBeenCalledWith('doses', 'owner');
    expect(mockCreateReport).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Upgrade' }));
    expect(screen.getByText('Upgrade page stub')).toBeInTheDocument();
  });

  it('N2: free MANAGER taps Vitals -> the owner-only notice (named owner), no action, nothing created', async () => {
    const user = await openFree({ role: 'manager' });
    await user.click(ROW('Vitals readings and trends'));
    expect(await screen.findByText(/Only Ana, the circle owner, can upgrade\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade' })).not.toBeInTheDocument();
    expect(mockLocked).toHaveBeenCalledWith('vitals', 'manager');
    expect(mockCreateReport).not.toHaveBeenCalled();
  });

  it('N2: free MEMBER taps Doses -> the owner-only notice, no way to tick it', async () => {
    const user = await openFree({ role: 'member' });
    await user.click(ROW('Doses taken over a period'));
    expect(await screen.findByText(/Only Ana, the circle owner, can upgrade\./)).toBeInTheDocument();
    expect(mockLocked).toHaveBeenCalledWith('doses', 'member');
    expect(screen.queryByRole('switch', { name: /Doses taken/ })).not.toBeInTheDocument();
  });

  it('N2: a seat-capped VIEW-ONLY member on a paying circle gets the seat notice, not "Premium feature"', async () => {
    setCircle({ premium: true, viewOnly: true, role: 'member' });
    const user = userEvent.setup();
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    await user.click(ROW('Doses taken over a period'));
    expect(await screen.findByText(/more caregivers than the free plan allows/)).toBeInTheDocument();
    expect(mockOpened).toHaveBeenCalledWith(expect.objectContaining({ premium: false, viewOnly: true }));
  });

  it('"See Premium" does exactly what a locked row does for the role (owner: Upgrade; member: owner-only notice)', async () => {
    const owner = await openFree({ role: 'owner' });
    await owner.click(screen.getByTestId('report-see-premium'));
    expect(await screen.findByRole('button', { name: 'Upgrade' })).toBeInTheDocument();
    // The link is reported with its own section value, not as a Doses row tap.
    expect(mockLocked).toHaveBeenCalledWith('link', 'owner');
    expect(mockLocked).not.toHaveBeenCalledWith('doses', expect.anything());
  });

  it('"See Premium" for a member shows the owner-only notice and navigates nowhere', async () => {
    const member = await openFree({ role: 'member' });
    await member.click(screen.getByTestId('report-see-premium'));
    expect(await screen.findByText(/Only Ana, the circle owner, can upgrade\./)).toBeInTheDocument();
    expect(screen.queryByText('Upgrade page stub')).not.toBeInTheDocument();
  });

  it('P7: a Premium MEMBER (not the owner) on a Premium circle can tick Doses and Vitals and send them', async () => {
    setCircle({ premium: true, role: 'member' });
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(screen.queryByTestId('report-premium-caption')).not.toBeInTheDocument();
    await user.click(sw(/Doses taken/));
    await user.click(sw('Vitals readings and trends'));
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections).toMatchObject({ doses: true, vitals: true });
  });

  it('P8: a VIEW-ONLY member on a free circle can create About + meds + both notes (everything free works for every role)', async () => {
    setCircle({ premium: false, viewOnly: true, role: 'member' });
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.click(sw('Visit notes'));
    await user.click(sw('Daily care notes'));
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections).toEqual({
      about: true,
      medications: true,
      doses: false,
      vitals: false,
      visitNotes: true,
      careNotes: true,
      asNeededLog: false,
    });
  });

  it('N5: no vitals request is made on a free circle (the count read is Premium only)', async () => {
    await openFree({});
    expect(getVitals).not.toHaveBeenCalled();
    expect(mockReportQuery).toHaveBeenCalledWith(CIRCLE_ID, '30d', { enabled: false });
  });

  it('a lapsed circle reads as free: rows locked with the owner-upgrade path, the report still creates About + medications', async () => {
    // Lapsed = the owner\'s subscription ended: the server reports is_premium_circle false, exactly a free circle.
    const user = await openFree({ role: 'owner' });
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections).toMatchObject({ about: true, medications: true, doses: false, vitals: false });
  });
});

describe('DoctorReportPage: analytics and navigation', () => {
  it('P9: doctor_report_opened fires ONCE per opening with from, role, premium and view_only', async () => {
    setCircle({ premium: true, role: 'manager' });
    const { rerender } = renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    expect(mockOpened).toHaveBeenCalledTimes(1);
    expect(mockOpened).toHaveBeenCalledWith({ from: 'today', role: 'manager', premium: true, viewOnly: false });
    rerender(<></>);
  });

  it('N: nothing fires doctor_report_locked_tapped on a Premium circle or on a plain free row', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.click(sw('Visit notes'));
    await user.click(sw('About Margaret'));
    expect(mockLocked).not.toHaveBeenCalled();
  });

  it.each([
    ['today', '/circles/circle-1'],
    ['meds_history', '/circles/circle-1/meds?tab=history'],
    ['emergency_icon', '/circles/circle-1/emergency'],
  ])('P: the back control goes where the user came from (%s)', async (entry, href) => {
    renderPage(`?from=${entry}`);
    await screen.findByTestId('doctor-report-page');
    expect(screen.getAllByRole('link', { name: 'Back' })[0]).toHaveAttribute('href', href);
  });
});


describe('DoctorReportPage: row states and counts (B2, B3, B8)', () => {
  const row = (id: string) => within(screen.getByTestId(`report-row-${id}`));

  it('P: ready rows show real counts: Doses "86% taken, 30 doses scheduled", Vitals "2 types, 3 readings"', async () => {
    vi.mocked(getVitals).mockResolvedValue([
      { id: '1', vital_type: 'heart_rate' },
      { id: '2', vital_type: 'heart_rate' },
      { id: '3', vital_type: 'weight' },
    ] as never);
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(row('doses').getByText('86% taken, 30 doses scheduled')).toBeInTheDocument();
    await waitFor(() => expect(row('vitals').getByText('2 types, 3 readings')).toBeInTheDocument());
    expect(row('medications').getByText('7 medications')).toBeInTheDocument();
  });

  it('P: a single dose and a single reading use the singular', async () => {
    setReport({ total: 1, rate: 100 });
    vi.mocked(getVitals).mockResolvedValue([{ id: '1', vital_type: 'weight' }] as never);
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(row('doses').getByText('100% taken, 1 dose scheduled')).toBeInTheDocument();
    await waitFor(() => expect(row('vitals').getByText('1 type, 1 reading')).toBeInTheDocument());
  });

  it('P/N: the medications count is the rows the table prints: a med at two times is ONE row, recently stopped are not counted', async () => {
    setMeds(3, 1, 2);
    const base = mockMeds();
    mockMeds.mockReturnValue({ ...base, forExport: [...base.forExport, med(0, { id: 'again', scheduled_time: '20:00' })] });
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(row('medications').getByText('4 medications')).toBeInTheDocument();
  });

  it('N: while the counts load there is NO count line (the description stays; the label is never repeated as a hint)', async () => {
    setReport({ loaded: false });
    setNotes(null, null);
    renderPage();
    await screen.findByTestId('doctor-report-page');
    expect(row('doses').queryByText(/% taken/)).not.toBeInTheDocument();
    expect(row('visitNotes').getAllByText('Visit notes')).toHaveLength(1);
    expect(row('careNotes').getAllByText('Daily care notes')).toHaveLength(1);
  });

  it('N: a FAILED count read says "Couldn’t load", and the row stays tickable (Create reads again)', async () => {
    setReport({ failed: true });
    setNotes('failed', 'failed');
    vi.mocked(getVitals).mockRejectedValue(new Error('boom'));
    const user = userEvent.setup();
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    await waitFor(() => expect(row('vitals').getByText('Couldn’t load')).toBeInTheDocument());
    expect(row('doses').getByText('Couldn’t load')).toBeInTheDocument();
    expect(row('visitNotes').getByText('Couldn’t load')).toBeInTheDocument();
    expect(row('careNotes').getByText('Couldn’t load')).toBeInTheDocument();
    for (const name of [/Doses taken/, 'Vitals readings and trends', 'Visit notes', 'Daily care notes']) {
      expect(sw(name)).toBeEnabled();
    }
    // The pre-tick survives the failed count, and a failed row can be ticked and sent.
    expect(checked(sw(/Doses taken/))).toBe(true);
    await user.click(sw('Visit notes'));
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections).toMatchObject({ doses: true, visitNotes: true });
  });

  it('N: a known-empty row is never on, even when it was ticked before it turned out empty', async () => {
    setReport({ total: 0 });
    renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    expect(sw(/Doses taken/)).toBeDisabled();
    expect(checked(sw(/Doses taken/))).toBe(false);
  });

  it('P: a tick the user set is remembered across a period change that empties the row, and restored', async () => {
    const user = userEvent.setup();
    const { rerender } = renderPage('?from=today');
    await screen.findByTestId('doctor-report-page');
    expect(checked(sw(/Doses taken/))).toBe(true);
    setReport({ total: 0 });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Period' }), '7d');
    expect(checked(sw(/Doses taken/))).toBe(false);
    setReport({ total: 12 });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Period' }), '14d');
    expect(checked(sw(/Doses taken/))).toBe(true);
    void rerender;
  });

  it('P (B3): the as-needed log alone is something printable: Create is enabled and sends it', async () => {
    setMeds(3, 1);
    const user = userEvent.setup();
    renderPage('?from=meds_history');
    await screen.findByTestId('doctor-report-page');
    await user.click(sw('About Margaret'));
    await user.click(sw('Current medications'));
    await user.click(sw(/Doses taken/));
    expect(screen.getByRole('button', { name: 'Create report' })).toBeDisabled();
    await user.click(sw('As-needed dose log'));
    expect(screen.getByRole('button', { name: 'Create report' })).toBeEnabled();
    expect(screen.queryByTestId('report-nothing')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create report' }));
    expect(mockCreateReport.mock.calls[0][0].sections).toEqual({
      about: false,
      medications: false,
      doses: false,
      vitals: false,
      visitNotes: false,
      careNotes: false,
      asNeededLog: true,
    });
  });

  it('N (B3): with nothing at all ticked (log unticked too) Create stays disabled', async () => {
    setMeds(3, 1);
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.click(sw('About Margaret'));
    await user.click(sw('Current medications'));
    expect(screen.getByRole('button', { name: 'Create report' })).toBeDisabled();
  });

  it('N (B8): a circle without a resolved recipient zone counts nothing, cannot create, and never falls back to a default zone', async () => {
    setCircle({ zone: null });
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    const create = screen.getByRole('button', { name: 'Create report' });
    expect(create).toBeDisabled();
    await user.click(create);
    expect(mockCreateReport).not.toHaveBeenCalled();
    expect(mockReportQuery).toHaveBeenCalledWith(CIRCLE_ID, '30d', { enabled: false });
  });
});

describe('DoctorReportPage: pinned footer', () => {
  const realMM = window.matchMedia;
  const realVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const realOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const realInner = window.innerHeight;
  afterEach(() => {
    window.matchMedia = realMM;
    if (realVV) Object.defineProperty(window, 'visualViewport', realVV);
    else delete (window as unknown as Record<string, unknown>).visualViewport;
    if (realOffset) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', realOffset);
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: realInner });
    document.querySelectorAll('[data-test-field]').forEach((n) => n.remove());
  });

  function stubFooterHeight(footerPx: number, viewportPx: number): void {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: viewportPx });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset.testid === 'report-footer' ? footerPx : 0;
      },
    });
  }

  it('P: Create, the status line and the left-out line live in ONE pinned footer after the privacy text; wording and test ids unchanged', async () => {
    stubFooterHeight(96, 800);
    renderPage();
    const footer = await screen.findByTestId('report-footer');
    expect(footer).toHaveAttribute('data-pinned', 'true');
    expect(footer.className).toContain('sticky');
    expect(footer.className).toContain('var(--nav-inset,0px)');
    expect(footer).toContainElement(screen.getByTestId('report-create'));
    expect(footer).toContainElement(screen.getByTestId('report-status'));
    expect(footer).toContainElement(screen.getByTestId('report-left-out'));
    expect(screen.getByRole('button', { name: 'Create report' })).toBeEnabled();
    // The privacy text comes BEFORE the footer in the page, so it can never sit behind it.
    const privacy = screen.getByTestId('report-privacy');
    expect(privacy.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(footer).not.toContainElement(privacy);
  });

  it('P: the "nothing to print" reason stays above the footer and still describes the disabled button', async () => {
    stubFooterHeight(96, 800);
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('doctor-report-page');
    await user.click(sw('About Margaret'));
    await user.click(sw('Current medications'));
    const nothing = screen.getByTestId('report-nothing');
    const footer = screen.getByTestId('report-footer');
    expect(footer).not.toContainElement(nothing);
    expect(nothing.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create report' })).toHaveAttribute('aria-describedby', 'report-nothing');
    expect(screen.getByRole('button', { name: 'Create report' })).toBeDisabled();
  });

  it('P: busy state is unchanged inside the footer (status line text, aria-busy, aria-disabled)', async () => {
    stubFooterHeight(96, 800);
    mockIsCreating = true;
    renderPage();
    expect(await screen.findByTestId('report-status')).toHaveTextContent('Generating PDF...');
    const create = screen.getByRole('button', { name: 'Create report' });
    expect(create).toHaveAttribute('aria-busy', 'true');
    expect(create).toHaveAttribute('aria-disabled', 'true');
  });

  it('N: at very large text (footer over a third of the viewport) it is not pinned: it scrolls with the content', async () => {
    stubFooterHeight(400, 800);
    renderPage();
    const footer = await screen.findByTestId('report-footer');
    expect(footer).toHaveAttribute('data-pinned', 'false');
    expect(footer.className).not.toContain('sticky');
    // Same button, same place in the order.
    expect(footer).toContainElement(screen.getByTestId('report-create'));
  });

  it('N: the floating nav counts toward the third: a footer that fits alone but not with the pill is not pinned', async () => {
    stubFooterHeight(180, 800); // 180 < 266 alone
    const nav = document.createElement('nav');
    nav.setAttribute('data-testid', 'floating-nav');
    nav.setAttribute('data-test-field', '');
    nav.getBoundingClientRect = () => ({ top: 700, bottom: 780 }) as DOMRect; // pill + inset = 100px
    document.body.appendChild(nav);
    renderPage();
    expect((await screen.findByTestId('report-footer')).getAttribute('data-pinned')).toBe('false'); // 180 + 100 > 266
  });

  it('P/N: keyboard up on a touch viewport hides the pinned footer; desktop does not', async () => {
    stubFooterHeight(96, 800);
    const vv = Object.assign(new EventTarget(), { height: 800, width: 390 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    const touch = (on: boolean): void => {
      window.matchMedia = ((q: string) => ({
        matches: on && /pointer: coarse|hover: none/.test(q),
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      })) as unknown as typeof window.matchMedia;
    };
    touch(true);
    renderPage();
    const footer = await screen.findByTestId('report-footer');
    const input = document.createElement('input');
    input.setAttribute('data-test-field', '');
    document.body.appendChild(input);
    act(() => input.focus());
    act(() => {
      vv.height = 480;
      vv.dispatchEvent(new Event('resize'));
    });
    expect(footer).toHaveAttribute('inert');
    expect(footer).toHaveAttribute('aria-hidden', 'true');
    act(() => input.blur());
    act(() => {
      vv.height = 800;
      vv.dispatchEvent(new Event('resize'));
    });
    expect(footer).not.toHaveAttribute('inert');
    // Desktop: the same focus and shrink hide nothing.
    touch(false);
    act(() => input.focus());
    act(() => {
      vv.height = 480;
      vv.dispatchEvent(new Event('resize'));
    });
    expect(footer).not.toHaveAttribute('inert');
  });
});
