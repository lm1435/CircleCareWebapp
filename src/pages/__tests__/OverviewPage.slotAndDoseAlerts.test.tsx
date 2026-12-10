import { StrictMode, useSyncExternalStore } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import '@/i18n';
import OverviewPage from '@/pages/OverviewPage';
import { useCircle } from '@/hooks/useCircle';
import { useNextUp, type UseNextUpResult } from '@/hooks/useNextUp';
import { useNextStep } from '@/hooks/useNextStep';
import { useAnswerDoseAlerts, useDoseAlerts, type DoseAlertsView } from '@/hooks/useDoseAlerts';
import { useAuthStore } from '@/store/authStore';
import { useDoseAlertsResumedStore } from '@/store/doseAlertsResumedStore';
import { Analytics, __resetDoseAlertsNoticeShownForTests } from '@/lib/analytics';
import { resetLargeTextReports } from '@/hooks/useLargeTextLayout';
import type { NextUpItem } from '@/components/overview/nextUpItems';
import type { DoseAlertsState } from '@/api/doseAlerts';

// Today, 1.4.2:
//  - the SLOT landing (?slot_date=&slot_time=) from a grouped dose alert / "doses taken" summary;
//  - the quiet-circle notice as the ONE coaching element.

// 1.4.6: the how-to-emails slot is covered by tips/__tests__/howToEmailSlot.test.tsx; here it passes the Tips row through.
vi.mock('@/tips/HowToEmailSlot', () => ({
  HowToEmailSlot: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/hooks/useCircle', () => ({ useCircle: vi.fn() }));
vi.mock('@/hooks/useEarnedUpsell', () => ({ useEarnedUpsell: vi.fn() }));
vi.mock('@/hooks/useNextUp', () => ({ useNextUp: vi.fn() }));
vi.mock('@/hooks/useNextStep', () => ({ useNextStep: vi.fn() }));
vi.mock('@/hooks/useDoseAlerts', () => ({ useDoseAlerts: vi.fn(), useAnswerDoseAlerts: vi.fn() }));
vi.mock('@/components/calendar/AddEventModal', () => ({ AddEventModal: () => null }));
vi.mock('@/components/overview/QuickAccess', () => ({ QuickAccess: () => null }));
vi.mock('@/components/overview/CareTeamRow', () => ({ CareTeamRow: () => null }));
vi.mock('@/components/overview/DailyUpdateCard', () => ({ DailyUpdateCard: () => null }));
vi.mock('@/components/overview/FirstMedMarkIt', () => ({ FirstMedMarkIt: () => null }));
vi.mock('@/components/circles/firstRun/FirstRunWizardModal', () => ({ FirstRunWizardModal: () => null }));
vi.mock('@/hooks/useSubscriptionStatus', () => ({ useSubscriptionStatus: () => ({ data: undefined }) }));
vi.mock('@/components/overview/NextUp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/overview/NextUp')>();
  return {
    ...actual,
    NextUp: ({ landing }: { landing?: { key: string; keys?: string[]; entry: string } | null }) => (
      <div
        data-testid="next-up"
        data-landing-key={landing?.key ?? ''}
        data-landing-keys={(landing?.keys ?? []).join(',')}
        data-landing-entry={landing?.entry ?? ''}
      />
    ),
  };
});

const DATE = '2026-11-20';
function dose(id: string, time = '08:00:00', date = DATE): NextUpItem {
  return {
    key: `medication:${id}`,
    type: 'medication',
    id,
    title: id,
    detail: null,
    time,
    date,
    late: false,
    lateHours: null,
    med: { id, event_type: 'medication', title: id, scheduled_date: date, scheduled_time: time } as NextUpItem['med'],
  };
}

let nextUpState: UseNextUpResult;
const listeners = new Set<() => void>();
function setNextUp(items: NextUpItem[], over: Partial<UseNextUpResult> = {}): void {
  nextUpState = { items, settled: true, isError: false, today: DATE, refetch: vi.fn(), ...over };
  listeners.forEach((l) => l());
}
function useNextUpStore(): UseNextUpResult {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => nextUpState
  );
}

const NOT_PAUSED: DoseAlertsState = { paused: false, paused_since: null, answer: null, can_answer: true };
const PAUSED: DoseAlertsState = {
  paused: true,
  paused_since: '2026-11-13T17:00:00.000Z',
  answer: null,
  can_answer: true,
};
let doseAlertsView: DoseAlertsView;
function setDoseAlerts(state: DoseAlertsState | null, over: Partial<DoseAlertsView> = {}): void {
  doseAlertsView = { state, settled: state !== null, isError: false, refetch: vi.fn(), ...over };
}
const mutateAsync = vi.fn();

function Probe(): React.ReactElement {
  const location = useLocation();
  return <div data-testid="where" data-path={location.pathname} data-search={location.search} />;
}
function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Probe />
      <Routes>
        <Route path="/circles/:circleId" element={<OverviewPage />} />
        <Route path="/circles/:circleId/calendar" element={<div data-testid="calendar-page" />} />
        <Route path="/circles/:circleId/routine-check-in" element={<div data-testid="checkin-page" />} />
      </Routes>
    </MemoryRouter>
  );
}
const where = () => {
  const el = screen.getByTestId('where');
  return { path: el.dataset.path!, search: el.dataset.search! };
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  resetLargeTextReports();
  __resetDoseAlertsNoticeShownForTests();
  useDoseAlertsResumedStore.setState({ resumed: {} });
  vi.mocked(useNextUp).mockImplementation(useNextUpStore);
  setNextUp([]);
  setDoseAlerts(NOT_PAUSED);
  vi.mocked(useDoseAlerts).mockImplementation(() => doseAlertsView);
  mutateAsync.mockResolvedValue({ ...NOT_PAUSED, resumed: true });
  vi.mocked(useAnswerDoseAlerts).mockReturnValue({ mutateAsync, isPending: false } as never);
  useAuthStore.setState({
    user: { id: 'u1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Lee' },
    isAuthenticated: true,
  });
  vi.mocked(useCircle).mockReturnValue({
    circle: { id: 'c1', owner_id: 'u1', recipient_name: 'Rose', is_self_care: false },
    members: [],
    timezone: 'America/New_York',
    isLoading: false,
    canEdit: true,
    viewOnly: false,
    isPremiumCircle: true,
    hasShifts: false,
    isOwner: true,
  } as unknown as ReturnType<typeof useCircle>);
  vi.mocked(useNextStep).mockReturnValue({ status: 'none' });
  vi.spyOn(Analytics, 'todayViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'largeTextLayout').mockImplementation(() => {});
  vi.spyOn(Analytics, 'doseAlertsNoticeShown').mockImplementation(() => {});
  vi.spyOn(Analytics, 'routineCheckinAnswered').mockImplementation(() => {});
});

describe('Today slot landing (grouped dose alert / doses taken summary)', () => {
  it('P grouped push opens Today on the right slot: every 8:00 dose is revealed, focus on the first', () => {
    setNextUp([dose('a', '07:00:00'), dose('b'), dose('c'), dose('d', '08:05:00'), dose('e')]);
    renderAt(`/circles/c1?slot_date=${DATE}&slot_time=08:00:00`);
    const next = screen.getByTestId('next-up');
    expect(next.dataset.landingKey).toBe('medication:b');
    expect(next.dataset.landingKeys).toBe('medication:b,medication:c,medication:e');
    expect(next.dataset.landingEntry).toBe('inbox');
    // The params leave the URL: a refresh never replays the landing.
    expect(where()).toEqual({ path: '/circles/c1', search: '' });
  });

  it('N 8:00 and 8:05 are two slots; another day at 8:00 is not this slot', () => {
    setNextUp([dose('x', '08:05:00'), dose('y', '08:00:00', '2026-11-19'), dose('z')]);
    renderAt(`/circles/c1?slot_date=${DATE}&slot_time=08:00`);
    expect(screen.getByTestId('next-up').dataset.landingKeys).toBe('medication:z');
  });

  it('N none of the slot is left on Today (all marked): stays on Today, no fallback page', () => {
    setNextUp([dose('later', '20:00:00')]);
    renderAt(`/circles/c1?slot_date=${DATE}&slot_time=08:00:00`);
    expect(screen.getByTestId('next-up').dataset.landingKey).toBe('');
    expect(screen.queryByTestId('calendar-page')).not.toBeInTheDocument();
    expect(where()).toEqual({ path: '/circles/c1', search: '' });
  });

  it('waits for Next up, then lands', () => {
    setNextUp([], { settled: false });
    renderAt(`/circles/c1?slot_date=${DATE}&slot_time=08:00:00`);
    expect(where().search).toContain('slot_date=');
    act(() => setNextUp([dose('b'), dose('c')]));
    expect(screen.getByTestId('next-up').dataset.landingKeys).toBe('medication:b,medication:c');
    expect(where().search).toBe('');
  });

  it('N unusable slot params: plain Today, params removed, nothing landed', () => {
    setNextUp([dose('b')]);
    renderAt('/circles/c1?slot_date=2026-02-30&slot_time=08:00:00');
    expect(screen.getByTestId('next-up').dataset.landingKey).toBe('');
    expect(where()).toEqual({ path: '/circles/c1', search: '' });
  });
});

describe('Today quiet-circle notice', () => {
  it('N paused:false: no notice, coaching as before', () => {
    vi.mocked(useNextStep).mockReturnValue({
      status: 'step',
      step: 'first_med',
      position: 1,
      total: 3,
      snooze: vi.fn(),
    });
    renderAt('/circles/c1');
    expect(screen.queryByTestId('dose-alerts-notice-today')).not.toBeInTheDocument();
    expect(screen.getByTestId('next-step-card')).toBeInTheDocument();
    expect(Analytics.doseAlertsNoticeShown).not.toHaveBeenCalled();
  });

  it('P paused: the notice is the ONE coaching element (outranks the next step) and today_viewed says so', () => {
    setDoseAlerts(PAUSED);
    vi.mocked(useNextStep).mockReturnValue({
      status: 'step',
      step: 'first_med',
      position: 1,
      total: 3,
      snooze: vi.fn(),
    });
    renderAt('/circles/c1');
    const notice = screen.getByTestId('dose-alerts-notice-today');
    expect(within(notice).getByText(/Reminders at dose time still come\./)).toBeInTheDocument();
    expect(screen.queryByTestId('next-step-card')).not.toBeInTheDocument();
    expect(Analytics.doseAlertsNoticeShown).toHaveBeenCalledWith({ surface: 'today', canAnswer: true });
    expect(vi.mocked(Analytics.todayViewed).mock.calls[0][0].coaching).toBe('dose_alerts');
  });

  it('coaching waits for the dose-alerts read (no card swapped under the pointer)', () => {
    setDoseAlerts(null);
    vi.mocked(useNextStep).mockReturnValue({
      status: 'step',
      step: 'first_med',
      position: 1,
      total: 3,
      snooze: vi.fn(),
    });
    renderAt('/circles/c1');
    expect(screen.queryByTestId('next-step-card')).not.toBeInTheDocument();
    expect(Analytics.todayViewed).not.toHaveBeenCalled();
  });

  it('a failed read is "not paused": no notice, coaching shows', () => {
    setDoseAlerts(NOT_PAUSED, { isError: true, settled: true });
    vi.mocked(useNextStep).mockReturnValue({
      status: 'step',
      step: 'first_med',
      position: 1,
      total: 3,
      snooze: vi.fn(),
    });
    renderAt('/circles/c1');
    expect(screen.queryByTestId('dose-alerts-notice-today')).not.toBeInTheDocument();
    expect(screen.getByTestId('next-step-card')).toBeInTheDocument();
  });

  it('P "Turn alerts back on" posts still_giving with source notice, hides the notice, says "Alerts are on" and keeps focus', async () => {
    const user = userEvent.setup();
    setDoseAlerts(PAUSED);
    renderAt('/circles/c1');
    mutateAsync.mockImplementation(async () => {
      // The hook writes the response into the cache and marks the resume (useAnswerDoseAlerts).
      setDoseAlerts(NOT_PAUSED);
      useDoseAlertsResumedStore.getState().markResumed('c1');
      return { ...NOT_PAUSED, resumed: true };
    });
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(mutateAsync).toHaveBeenCalledWith({ answer: 'still_giving', source: 'notice' });
    expect(screen.queryByTestId('dose-alerts-notice-today')).not.toBeInTheDocument();
    const line = screen.getByTestId('dose-alerts-resumed-today');
    expect(line).toHaveTextContent('Alerts are on');
    expect(line).toHaveAttribute('role', 'status');
    // The pressed button unmounted: focus lands on the confirmation, never on <body>.
    expect(document.activeElement).toBe(line);
    expect(Analytics.routineCheckinAnswered).toHaveBeenCalledWith({
      answer: 'still_giving',
      source: 'notice',
      isOwner: true,
    });
  });

  it('P "Not now" posts keep_paused with source notice (no check-in page opens)', async () => {
    const user = userEvent.setup();
    setDoseAlerts(PAUSED);
    renderAt('/circles/c1');
    mutateAsync.mockImplementation(async () => {
      setDoseAlerts({ ...PAUSED, answer: 'keep_paused' });
      return { ...PAUSED, answer: 'keep_paused', resumed: false };
    });
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(mutateAsync).toHaveBeenCalledWith({ answer: 'keep_paused', source: 'notice' });
    expect(screen.queryByTestId('checkin-page')).not.toBeInTheDocument();
    expect(Analytics.routineCheckinAnswered).toHaveBeenCalledWith({
      answer: 'keep_paused',
      source: 'notice',
      isOwner: true,
    });
  });

  it('N a failed Not now says "Couldn\'t save that", not the resume message, and keeps both buttons', async () => {
    const user = userEvent.setup();
    setDoseAlerts(PAUSED);
    renderAt('/circles/c1');
    mutateAsync.mockRejectedValueOnce(new Error('boom'));
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    const notice = screen.getByTestId('dose-alerts-notice-today');
    expect(within(notice).getByRole('alert')).toHaveTextContent("Couldn't save that. Try again.");
    expect(notice).not.toHaveTextContent("Couldn't turn alerts back on");
    expect(Analytics.routineCheckinAnswered).not.toHaveBeenCalled();
    expect(within(notice).getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
    expect(within(notice).getByRole('button', { name: 'Not now' })).toBeInTheDocument();
  });

  it('P the banner is named by the line alone (spoken once) and Turn on is named by its visible label', () => {
    setDoseAlerts(PAUSED);
    renderAt('/circles/c1');
    const notice = screen.getByTestId('dose-alerts-notice-today');
    expect(notice).toHaveAccessibleName('Follow-up alerts are paused. Reminders at dose time still come.');
    expect(within(notice).getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
  });

  it('N view-only: the notice shows with NO buttons', () => {
    setDoseAlerts({ ...PAUSED, can_answer: false });
    renderAt('/circles/c1');
    const notice = screen.getByTestId('dose-alerts-notice-today');
    expect(notice).toHaveTextContent('Follow-up alerts are paused');
    expect(within(notice).queryAllByRole('button')).toHaveLength(0);
    expect(Analytics.doseAlertsNoticeShown).toHaveBeenCalledWith({ surface: 'today', canAnswer: false });
  });

  it.each(['keep_paused', 'routine_changed'] as const)(
    'N an answered pause (%s): no banner, and the next-step card takes the coaching slot again',
    (answer) => {
      setDoseAlerts({ ...PAUSED, answer });
      vi.mocked(useNextStep).mockReturnValue({
        status: 'step',
        step: 'first_med',
        position: 1,
        total: 3,
        snooze: vi.fn(),
      });
      renderAt('/circles/c1');
      expect(screen.queryByTestId('dose-alerts-notice-today')).not.toBeInTheDocument();
      expect(screen.getByTestId('next-step-card')).toBeInTheDocument();
      expect(Analytics.doseAlertsNoticeShown).not.toHaveBeenCalled();
    }
  );

  it('P a NEW pause (answer reset, fresh paused_since) shows the banner again', () => {
    setDoseAlerts({ ...PAUSED, answer: 'keep_paused' });
    const view = renderAt('/circles/c1');
    expect(screen.queryByTestId('dose-alerts-notice-today')).not.toBeInTheDocument();
    view.unmount();
    setDoseAlerts({ ...PAUSED, paused_since: '2027-01-20T17:00:00.000Z', answer: null });
    renderAt('/circles/c1');
    expect(screen.getByTestId('dose-alerts-notice-today')).toBeInTheDocument();
  });

  it('N no mark-all action anywhere on the notice (only Turn on and Not now)', () => {
    setDoseAlerts(PAUSED);
    renderAt('/circles/c1');
    const names = within(screen.getByTestId('dose-alerts-notice-today'))
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(names.map((n) => n?.trim())).toEqual(['Turn on', '']);
    expect(
      within(screen.getByTestId('dose-alerts-notice-today')).getAllByRole('button').map((b) => b.getAttribute('aria-label'))
    ).toEqual([null, 'Not now']);
    expect(document.body.textContent ?? '').not.toMatch(/mark all|all taken/i);
  });
});

// The check-in page marks the resume and THEN navigates to Today, so Today mounts with the flag
// already set. The dev server renders under StrictMode, whose mount -> cleanup -> mount used to
// run Today's "visit ended" cleanup on mount and wipe the flag (e2e quiet-circle-checkin
// still_giving: no "Alerts are on").
describe('Today "Alerts are on" after a resume made on the check-in page', () => {
  // The previous test's unmount scheduled its (deferred) visit-end clear; let it run first.
  beforeEach(async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    useDoseAlertsResumedStore.setState({ resumed: {} });
  });

  function renderStrict(url: string) {
    return render(
      <StrictMode>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/circles/:circleId" element={<OverviewPage />} />
            <Route path="/elsewhere" element={<div data-testid="elsewhere" />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>
    );
  }

  it('P arriving on Today with the resume marked (StrictMode) shows "Alerts are on"', async () => {
    useDoseAlertsResumedStore.getState().markResumed('c1');
    renderStrict('/circles/c1');
    // Past any deferred work the mount scheduled.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.getByTestId('dose-alerts-resumed-today')).toHaveTextContent('Alerts are on');
    expect(useDoseAlertsResumedStore.getState().resumed.c1).toBe(true);
  });

  it('N leaving Today ends the visit: the flag is cleared and the next visit shows nothing', async () => {
    useDoseAlertsResumedStore.getState().markResumed('c1');
    const view = renderStrict('/circles/c1');
    expect(screen.getByTestId('dose-alerts-resumed-today')).toBeInTheDocument();
    view.unmount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(useDoseAlertsResumedStore.getState().resumed.c1).toBeUndefined();
    renderStrict('/circles/c1');
    expect(screen.queryByTestId('dose-alerts-resumed-today')).not.toBeInTheDocument();
  });

  it("N another circle's resume never shows on this circle's Today", () => {
    useDoseAlertsResumedStore.getState().markResumed('c2');
    renderStrict('/circles/c1');
    expect(screen.queryByTestId('dose-alerts-resumed-today')).not.toBeInTheDocument();
  });
});
