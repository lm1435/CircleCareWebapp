import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import { Sidebar, type SidebarProps } from '@/components/layout/Sidebar';
import { ICON_FILES, type IconName } from '@/components/ui';

/** See AddMenu.test.tsx — the inlined glyph carries no name, its path data does. */
function firstPathData(name: IconName): string {
  const d = /\sd="([^"]+)"/.exec(ICON_FILES[name]);
  if (!d) throw new Error(`No path data in ${name}`);
  return d[1];
}

function renderSidebar(initialPath = '/circles/c1/calendar', props: SidebarProps = {}): void {
  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/circles/:circleId" element={<Sidebar {...props} />} />
        <Route path="/circles/:circleId/:section" element={<Sidebar {...props} />} />
        <Route path="/circles/:circleId/providers/:providerId" element={<Sidebar {...props} />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Sidebar', () => {
  it('renders every nav link scoped to the current circle', () => {
    renderSidebar();

    const hrefs: Array<[string, string]> = [
      ['Today', '/circles/c1'],
      ['Calendar', '/circles/c1/calendar'],
      ['Medications', '/circles/c1/meds'],
      ['Tasks', '/circles/c1/tasks'],
      ['Notes', '/circles/c1/notes'],
      ['Emergency info', '/circles/c1/emergency'],
      ['Documents', '/circles/c1/documents'],
      ['Activity', '/circles/c1/activity'],
      ['Vitals', '/circles/c1/vitals'],
      ['Care team', '/circles/c1/members'],
      ['Circle settings', '/circles/c1/settings'],
    ];
    for (const [name, href] of hrefs) {
      expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
    }
  });

  it('groups the links as mobile does: Today, Care, Health, unlabelled, AI', () => {
    renderSidebar('/circles/c1/calendar', { onOpenAssistant: vi.fn() });

    expect(screen.getByRole('list', { name: 'Care' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Health' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Ask' })).toBeInTheDocument();

    const care = screen.getByRole('list', { name: 'Care' });
    expect(within(care).getAllByRole('link').map((el) => el.textContent)).toEqual([
      'Calendar',
      'Medications',
      'Tasks',
      'Notes',
    ]);

    const health = screen.getByRole('list', { name: 'Health' });
    expect(within(health).getAllByRole('link').map((el) => el.textContent)).toEqual([
      'Emergency info',
      'Documents',
    ]);

    // Activity / Vitals / Care team / Settings are the one unlabelled group.
    const unlabelled = screen.getAllByRole('list').filter((ul) => !ul.hasAttribute('aria-label'));
    expect(unlabelled).toHaveLength(1);
    expect(within(unlabelled[0]).getAllByRole('link').map((el) => el.textContent)).toEqual([
      'Activity',
      'Vitals',
      'Care team',
      'Circle settings',
    ]);

    // Home is its own group, above Care.
    expect(within(screen.getByRole('list', { name: 'Today' })).getAllByRole('link')).toHaveLength(1);
  });

  // One accent (owner 2026-11-07): the active item wears the SAME neutral treatment in every section.
  it.each([
    ['/circles/c1/calendar', 'Calendar'],
    ['/circles/c1/activity', 'Activity'],
    ['/circles/c1/notes', 'Notes'],
    ['/circles/c1/tasks', 'Tasks'],
    ['/circles/c1/meds', 'Medications'],
    ['/circles/c1/emergency', 'Emergency info'],
    ['/circles/c1/documents', 'Documents'],
    ['/circles/c1', 'Today'],
    ['/circles/c1/vitals', 'Vitals'],
    ['/circles/c1/members', 'Care team'],
    ['/circles/c1/settings', 'Circle settings'],
  ])('%s paints %s with the one neutral active treatment', (path, name) => {
    renderSidebar(path);

    const link = screen.getByRole('link', { name });
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link.className).toContain('bg-bg-2 text-ink');
    expect(link.className).not.toMatch(/-soft text-(dusk|moss|clay|terracotta)-deep/);
    // Every other link keeps the inactive treatment.
    expect(screen.getByRole('link', { name: name === 'Vitals' ? 'Care team' : 'Vitals' }).className).toContain('text-ink-2');
  });

  // Notes by doctor: a doctor's Visits & notes page is part of Medical Info, so that
  // item stays lit (and nothing else does) while it is open.
  it("keeps Emergency Info lit on a doctor's Visits & notes page", () => {
    renderSidebar('/circles/c1/providers/p1');

    const link = screen.getByRole('link', { name: 'Emergency info' });
    expect(link.className).toContain('bg-bg-2 text-ink');
    expect(screen.getByRole('link', { name: 'Today' }).className).toContain('text-ink-2');
    expect(screen.getByRole('link', { name: 'Calendar' }).className).toContain('text-ink-2');
  });

  // "Report for the doctor" is a health document: Medical info stays lit while it is open (and nothing else does).
  it('keeps Emergency info lit on the Report for the doctor page', () => {
    renderSidebar('/circles/c1/report');
    expect(screen.getByRole('link', { name: 'Emergency info' }).className).toContain('bg-bg-2 text-ink');
    expect(screen.getByRole('link', { name: 'Medications' }).className).toContain('text-ink-2');
    expect(screen.getByRole('link', { name: 'Today' }).className).toContain('text-ink-2');
  });

  it('Today is only active on the index route, not on a section', () => {
    renderSidebar('/circles/c1/calendar');
    expect(screen.getByRole('link', { name: 'Today' })).not.toHaveAttribute('aria-current');
  });

  // Consistent icon fill: every item keeps its outline glyph whether active or not.
  it.each([
    ['/circles/c1', 'Today', 'today'],
    ['/circles/c1/calendar', 'Calendar', 'calendar'],
    ['/circles/c1/tasks', 'Tasks', 'checkbox'],
    ['/circles/c1/emergency', 'Emergency info', 'medical'],
  ])('%s keeps %s on its outline glyph while active', (path, name, filled) => {
    renderSidebar(path);

    const svg = screen.getByRole('link', { name }).querySelector('svg');
    expect(svg?.outerHTML).toContain(firstPathData(`${filled}-outline` as IconName));
    expect(svg?.outerHTML).not.toContain(firstPathData(filled as IconName));
  });

  it('an inactive link keeps its outline glyph', () => {
    renderSidebar('/circles/c1/documents');

    const home = screen.getByRole('link', { name: 'Today' }).querySelector('svg');
    expect(home?.outerHTML).toContain(firstPathData('today-outline'));
    expect(home?.outerHTML).not.toContain(firstPathData('today'));
  });

  it('hides the New control when no create handler is supplied', () => {
    renderSidebar();
    expect(screen.queryByRole('button', { name: 'New' })).not.toBeInTheDocument();
  });

  it('the New button toggles the AddMenu and tracks aria-expanded', () => {
    const onCreate = vi.fn();
    renderSidebar('/circles/c1/calendar', { onCreate, canCreate: true });

    const button = screen.getByRole('button', { name: 'New' });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    fireEvent.click(button);

    expect(button).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'New' });
    // Anchored to the sidebar trigger (portalled + fixed off its rect), not
    // the viewport bottom.
    expect(menu.className).toContain('fixed');
    expect(menu.className).not.toContain('left-1/2');
    expect(menu.closest('[role="region"]')?.parentElement).toBe(document.body);
    expect(screen.getAllByRole('menuitem')).toHaveLength(5);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Note' }));

    expect(onCreate).toHaveBeenCalledWith('note');
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('a read-only member gets the New button but no menu', () => {
    renderSidebar('/circles/c1/calendar', { onCreate: vi.fn(), canCreate: false });

    fireEvent.click(screen.getByRole('button', { name: 'New' }));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  // L4: the button used to stay enabled and toggle `aria-expanded` for a
  // read-only member even though AddMenu renders nothing for them — a control
  // that visibly responds to activation but produces no menu at all.
  it('disables the New button for a read-only member (canCreate=false)', () => {
    renderSidebar('/circles/c1/calendar', { onCreate: vi.fn(), canCreate: false });

    const button = screen.getByRole('button', { name: 'New' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
  });

  it('leaves the New button enabled for an editable circle (canCreate=true), matching FloatingNavBar', () => {
    renderSidebar('/circles/c1/calendar', { onCreate: vi.fn(), canCreate: true });

    const button = screen.getByRole('button', { name: 'New' });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'false');
  });

  it('the Assistant entry calls onOpenAssistant (and closes the drawer)', () => {
    const onOpenAssistant = vi.fn();
    const onNavigate = vi.fn();
    renderSidebar('/circles/c1/calendar', { onOpenAssistant, onNavigate });

    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));

    expect(onOpenAssistant).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('assistantDisabled: renders the entry inert; click does nothing (no handler, no drawer close)', () => {
    const onOpenAssistant = vi.fn();
    const onNavigate = vi.fn();
    renderSidebar('/circles/c1/calendar', {
      onOpenAssistant,
      onNavigate,
      assistantDisabled: true,
    });

    const entry = screen.getByRole('button', { name: 'Assistant' });
    expect(entry).toBeDisabled();
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveClass('opacity-50');
    fireEvent.click(entry);
    expect(onOpenAssistant).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('omits the Assistant entry when no handler is supplied', () => {
    renderSidebar();
    expect(screen.queryByRole('button', { name: 'Assistant' })).not.toBeInTheDocument();
  });

  it('renders the download card with both store links', () => {
    renderSidebar();

    const title = screen.getByText('Get the full experience.');
    // Deliberately a <p>: an <h*> in the aside would precede main's h1 and trip
    // WCAG 1.3.1 heading order.
    expect(title.tagName).toBe('P');
    expect(screen.getByText('Download CircleCare for iOS or Android.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download on the App Store' })).toHaveAttribute(
      'href',
      'https://apps.apple.com/app/id6757629684'
    );
    expect(screen.getByRole('link', { name: 'Get it on Google Play' })).toHaveAttribute(
      'href',
      'https://play.google.com/store/apps/details?id=com.circlecare.circlecare'
    );
  });

  it('is 272 wide and hidden below xl on desktop (the only layout AppLayout renders)', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/circles/c1']}>
        <Routes>
          <Route path="/circles/:circleId" element={<Sidebar variant="desktop" />} />
        </Routes>
      </MemoryRouter>
    );
    const desktop = container.querySelector('aside');
    expect(desktop?.className).toContain('hidden xl:flex');
    expect(desktop?.className).toContain('w-[272px]');
  });

  it('draws no hand-rolled svg — every glyph comes from Icon, only the store badges keep brand art', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/circles/c1']}>
        <Routes>
          <Route
            path="/circles/:circleId"
            element={<Sidebar onOpenAssistant={vi.fn()} onCreate={vi.fn()} canCreate />}
          />
        </Routes>
      </MemoryRouter>
    );

    // Icon renders its svg inside a span carrying an inline width/height; the
    // two brand glyphs sit directly inside the store-badge anchors.
    const strays = Array.from(container.querySelectorAll('svg')).filter((svg) => {
      const parent = svg.parentElement;
      const fromIcon = parent?.tagName === 'SPAN' && parent.style.width !== '';
      const fromBadge = parent?.tagName === 'A';
      return !fromIcon && !fromBadge;
    });
    expect(strays.map((s) => s.outerHTML)).toEqual([]);
  });
});
