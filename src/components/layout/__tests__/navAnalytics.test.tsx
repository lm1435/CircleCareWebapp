import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import '@/i18n';
import { FloatingNavBar } from '@/components/layout/FloatingNavBar';
import { Sidebar } from '@/components/layout/Sidebar';
import { CareTabs } from '@/components/layout/CareTabs';
import { HealthTabs } from '@/components/layout/HealthTabs';
import { Analytics } from '@/lib/analytics';

// Navigation analytics (owner 2026-11-28): nav_selected / nav_reselected, same names, levels and enums as mobile.
// A control fires ONCE per change the person makes on it, and never on mount, a route change or programmatic
// navigation.

beforeEach(() => {
  vi.spyOn(Analytics, 'navSelected').mockImplementation(() => {});
  vi.spyOn(Analytics, 'navReselected').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function Pill({ path, onToggleAdd = vi.fn(), onOpenAssistant = vi.fn() }: { path: string; onToggleAdd?: () => void; onOpenAssistant?: () => void }) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/circles/:circleId/*"
          element={
            <>
              <FloatingNavBar circleId="c1" canCreate addOpen={false} onToggleAdd={onToggleAdd} onOpenAssistant={onOpenAssistant} assistantAccess="allowed" />
              <CareTabs />
              <HealthTabs />
            </>
          }
        />
        <Route path="/circles/:circleId" element={<FloatingNavBar circleId="c1" canCreate addOpen={false} onToggleAdd={onToggleAdd} onOpenAssistant={onOpenAssistant} assistantAccess="allowed" />} />
      </Routes>
    </MemoryRouter>
  );
}
const nav = () => within(screen.getByTestId('floating-nav'));

describe('bottom bar (any width: the main navigation)', () => {
  it('NEGATIVE: nothing fires on mount', () => {
    render(<Pill path="/circles/c1" />);
    expect(Analytics.navSelected).not.toHaveBeenCalled();
    expect(Analytics.navReselected).not.toHaveBeenCalled();
  });

  it('POSITIVE: Care from Today fires nav_selected once with from/to', async () => {
    render(<Pill path="/circles/c1" />);
    await userEvent.click(nav().getByRole('link', { name: 'Care' }));
    expect(Analytics.navSelected).toHaveBeenCalledTimes(1);
    expect(Analytics.navSelected).toHaveBeenCalledWith({ level: 'bottom_bar', to: 'care', from: 'today' });
  });

  it('POSITIVE: Health, and Today from Health', async () => {
    render(<Pill path="/circles/c1/emergency" />);
    await userEvent.click(nav().getByRole('link', { name: 'Today' }));
    expect(Analytics.navSelected).toHaveBeenCalledWith({ level: 'bottom_bar', to: 'today', from: 'health' });
  });

  it('POSITIVE: clicking the already-selected main destination is nav_reselected, not nav_selected', async () => {
    render(<Pill path="/circles/c1/meds" />);
    await userEvent.click(nav().getByRole('link', { name: 'Care' }));
    expect(Analytics.navReselected).toHaveBeenCalledTimes(1);
    expect(Analytics.navReselected).toHaveBeenCalledWith({ level: 'bottom_bar', to: 'care' });
    expect(Analytics.navSelected).not.toHaveBeenCalled();
  });

  it('POSITIVE: New and Ask are selections from where you are', async () => {
    const onToggleAdd = vi.fn();
    const onOpenAssistant = vi.fn();
    render(<Pill path="/circles/c1" onToggleAdd={onToggleAdd} onOpenAssistant={onOpenAssistant} />);
    await userEvent.click(nav().getByRole('button', { name: 'New' }));
    await userEvent.click(nav().getByRole('button', { name: 'Ask' }));
    expect(Analytics.navSelected).toHaveBeenNthCalledWith(1, { level: 'bottom_bar', to: 'new', from: 'today' });
    expect(Analytics.navSelected).toHaveBeenNthCalledWith(2, { level: 'bottom_bar', to: 'ask', from: 'today' });
    expect(onToggleAdd).toHaveBeenCalledTimes(1);
    expect(onOpenAssistant).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: programmatic navigation (a redirect, a deep link, navigate()) fires nothing', async () => {
    function Redirector() {
      const navigate = useNavigate();
      useEffect(() => {
        navigate('/circles/c1/meds');
        navigate('/circles/c1/emergency');
      }, [navigate]);
      return null;
    }
    render(
      <MemoryRouter initialEntries={['/circles/c1']}>
        <Redirector />
        <Routes>
          <Route path="/circles/:circleId/*" element={<FloatingNavBar circleId="c1" canCreate addOpen={false} onToggleAdd={vi.fn()} onOpenAssistant={vi.fn()} assistantAccess="allowed" />} />
        </Routes>
      </MemoryRouter>
    );
    expect(Analytics.navSelected).not.toHaveBeenCalled();
    expect(Analytics.navReselected).not.toHaveBeenCalled();
  });
});

describe('Care and Health sub-tabs (the strips below the wide layout)', () => {
  it('POSITIVE: switching Care tab fires care_tab once; the same tab again fires nothing', async () => {
    render(<Pill path="/circles/c1/calendar" />);
    const care = screen.getByRole('tablist', { name: 'Care' });
    await userEvent.click(within(care).getByRole('tab', { name: 'Tasks' }));
    expect(Analytics.navSelected).toHaveBeenCalledTimes(1);
    expect(Analytics.navSelected).toHaveBeenCalledWith({ level: 'care_tab', to: 'tasks', from: 'calendar' });
  });

  it('POSITIVE: switching Health tab fires health_tab', async () => {
    render(<Pill path="/circles/c1/emergency" />);
    const health = screen.getByRole('tablist', { name: 'Health' });
    await userEvent.click(within(health).getByRole('tab', { name: /Documents/ }));
    expect(Analytics.navSelected).toHaveBeenCalledWith({ level: 'health_tab', to: 'documents', from: 'emergency' });
  });

  it('NEGATIVE: selecting the tab you are already on fires nothing', async () => {
    render(<Pill path="/circles/c1/calendar" />);
    const care = screen.getByRole('tablist', { name: 'Care' });
    await userEvent.click(within(care).getByRole('tab', { name: 'Calendar' }));
    expect(Analytics.navSelected).not.toHaveBeenCalled();
  });
});

describe('desktop sidebar', () => {
  function renderSidebar(path: string) {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/circles/:circleId/*" element={<Sidebar onCreate={vi.fn()} canCreate onOpenAssistant={vi.fn()} />} />
        </Routes>
      </MemoryRouter>
    );
  }
  const side = () => within(screen.getByRole('navigation', { name: /main/i }));

  it('NEGATIVE: nothing on mount', () => {
    renderSidebar('/circles/c1/meds');
    expect(Analytics.navSelected).not.toHaveBeenCalled();
  });

  it('POSITIVE: a row in the area you are in is the sub-tab level; the same row again is a reselect', async () => {
    renderSidebar('/circles/c1/meds');
    await userEvent.click(side().getByRole('link', { name: 'Tasks' }));
    expect(Analytics.navSelected).toHaveBeenCalledWith({ level: 'care_tab', to: 'tasks', from: 'meds' });
    await userEvent.click(side().getByRole('link', { name: 'Medications' }));
    expect(Analytics.navSelected).toHaveBeenCalledTimes(2);
  });

  it('POSITIVE: a jump from Today into Care is the main level', async () => {
    renderSidebar('/circles/c1');
    await userEvent.click(side().getByRole('link', { name: 'Calendar' }));
    expect(Analytics.navSelected).toHaveBeenCalledWith({ level: 'bottom_bar', to: 'care', from: 'today' });
  });

  it('NEGATIVE: rows with no mobile destination (Activity, Vitals, Care team) fire nothing', async () => {
    renderSidebar('/circles/c1');
    for (const name of ['Activity', 'Vitals', 'Care team']) {
      await userEvent.click(side().getByRole('link', { name }));
    }
    expect(Analytics.navSelected).not.toHaveBeenCalled();
    expect(Analytics.navReselected).not.toHaveBeenCalled();
  });
});
