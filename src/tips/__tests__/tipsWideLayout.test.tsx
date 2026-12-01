import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactElement } from 'react';
import '@/i18n';

vi.mock('@/api/tips', () => ({ patchTips: vi.fn(), TIPS_PATH: '/users/me/tips' }));
vi.mock('@/api/users', async (orig) => ({
  ...(await orig<typeof import('@/api/users')>()),
  getCurrentUser: vi.fn(),
}));
vi.mock('@/lib/analytics', async () => {
  const actual = await vi.importActual<typeof import('@/lib/analytics')>('@/lib/analytics');
  return {
    ...actual,
    Analytics: {
      ...actual.Analytics,
      tipGuideStarted: vi.fn(),
      tipShown: vi.fn(),
      tipGuideFinished: vi.fn(),
      tipsToggled: vi.fn(),
      tipBack: vi.fn(),
    },
  };
});

import { patchTips } from '@/api/tips';
import { getCurrentUser } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { CareTabs } from '@/components/layout/CareTabs';
import { Sidebar } from '@/components/layout/Sidebar';
import { TipsProvider, plannedSteps, replayGuide, tipContext, useTipGuide } from '../TipsProvider';
import { GUIDES, orderByLayout, tipsForRole, type TipTargetId } from '../guides';
import { TIP_CARD_MARGIN, cardMoveFrom, computeCardLeft, computeTipPlacement } from '../placement';
import { findTipTarget, tipTargetProps } from '../targets';
import { __resetTipsStoreForTests, useTipsStore } from '../tipsStore';

// WIDE WEB LAYOUTS (owner 1.4.4): (1) the Care guide's "Calendar, Meds, Tasks, Notes" tip is not shown where the sidebar
// already lists those pages, only where the in-page switcher is the way between them; (2) the card stays near its
// control and inside the content region on wide pages, the sibling navigation tips follow the drawn order, and the card
// glides between tips (no glide with reduced motion).

const getUser = vi.mocked(getCurrentUser);
const patch = vi.mocked(patchTips);

const BOX = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
const ZERO = BOX(0, 0, 0, 0);

type Width = 'wide' | 'phone';

/**
 * jsdom has no CSS: emulate the two layouts. Wide (xl and up): the sidebar (`aside`) is laid out and the in-page Care
 * switcher (`xl:hidden` wrapper) is not. Phone: the reverse. Each other Care target gets its own box.
 */
function layout(width: Width, boxes: Partial<Record<TipTargetId, DOMRect>> = {}): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (width === 'wide' && this.closest('.xl\\:hidden')) return ZERO;
    if (width === 'phone' && this.closest('aside')) return ZERO;
    const id = this.closest('[data-tip-target]')?.getAttribute('data-tip-target') as TipTargetId | undefined;
    if (id && boxes[id]) return boxes[id]!;
    if (this.tagName === 'MAIN') return BOX(272, 60, 1648, 1020);
    return BOX(300, 200, 220, 44);
  });
}

function CarePage(): ReactElement {
  useTipGuide({ guide: 'care_nav', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }) });
  return (
    <main>
      <CareTabs />
      {(['care_scope', 'care_range', 'care_add', 'care_back'] as TipTargetId[]).map((id) => (
        <button key={id} type="button" {...tipTargetProps(id)}>
          {id}
        </button>
      ))}
    </main>
  );
}

function renderCare(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/circles/c1/calendar']}>
        <TipsProvider />
        <Routes>
          <Route
            path="/circles/:circleId/*"
            element={
              <>
                <Sidebar />
                <CarePage />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  __resetTipsStoreForTests();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 'u1' } as never });
  getUser.mockResolvedValue({ id: 'u1', tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z' } as never);
  patch.mockImplementation(async (body) => ({ tips_enabled: body.enabled ?? true, tips_seen: { ...(body.seen ?? {}) }, tips_row_until: null }));
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

describe('Care guide: the "Calendar, Meds, Tasks, Notes" tip', () => {
  it('NEGATIVE (wide): the sidebar group is never the care_tabs target, so the tip is skipped and the count is "1 of 4"', async () => {
    layout('wide');
    renderCare();
    // The sidebar's Care group is drawn and lists the four pages...
    expect(screen.getByRole('list', { name: 'Care' })).toBeInTheDocument();
    // ...but nothing drawn registers care_tabs (the in-page switcher is hidden at this width).
    expect(document.querySelector('aside [data-tip-target="care_tabs"]')).toBeNull();
    expect(findTipTarget('care_tabs')).toBeNull();
    const card = await screen.findByTestId('tip-card');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 4');
    expect(card).toHaveAttribute('aria-label', 'Tip, 1 of 4');
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Schedule and Shifts');
    expect(document.querySelector('[data-tip-overlay]')).toHaveAttribute('data-tip-target-id', 'care_scope');
    // Walk it: the counter never shows 5 and the finish event reports the real count.
    const user = userEvent.setup();
    const seen: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      seen.push(screen.getByTestId('tip-progress').textContent ?? '');
      await user.click(screen.getByTestId('tip-next'));
    }
    expect(seen).toEqual(['1 of 4', '2 of 4', '3 of 4', '4 of 4']);
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(Analytics.tipShown).toHaveBeenCalledTimes(4);
    expect(Analytics.tipShown).toHaveBeenNthCalledWith(1, { guide: 'care_nav', index: 1 });
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith({ guide: 'care_nav', outcome: 'done', lastIndex: 4, tipCount: 4 });
    // Seen-state is written as before.
    expect(useTipsStore.getState().seen.care_nav).toBe('done');
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ seen: { care_nav: 'done' } }));
  });

  it('POSITIVE (phone): the in-page switcher is the target, the tip is shown first and the count is "1 of 5"', async () => {
    layout('phone');
    renderCare();
    const card = await screen.findByTestId('tip-card');
    expect(card).toHaveAttribute('aria-label', 'Tip, 1 of 5');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 5');
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Calendar, Meds, Tasks, Notes');
    // The target is the tablist inside the main column, not the sidebar.
    const target = findTipTarget('care_tabs')!;
    expect(target.getAttribute('role')).toBe('tablist');
    expect(target.closest('main')).not.toBeNull();
    expect(target.closest('aside')).toBeNull();
    expect(Analytics.tipShown).toHaveBeenCalledWith({ guide: 'care_nav', index: 1 });
  });

  it('POSITIVE (wide): Replay also starts without the tip, "1 of 4"', async () => {
    layout('wide');
    getUser.mockResolvedValue({ id: 'u1', tips_enabled: true, tips_mode: 'on', tips_seen: { care_nav: 'done' }, tips_row_until: '2099-01-01T00:00:00Z' } as never);
    renderCare();
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('on'));
    await waitFor(async () => expect(await replayGuide('care_nav')).toBe(true));
    await screen.findByTestId('tip-card');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 4');
    expect(useTipsStore.getState().active?.steps.map((t) => t.target)).not.toContain('care_tabs');
  });
});

describe('navigation tips follow the drawn order (no zigzag)', () => {
  const nav = GUIDES.today.tips.filter((t) => t.followsLayout);
  const today = tipsForRole('today', { canEdit: true, canConfirmDose: true });

  it('POSITIVE: in the wide sidebar (New above Care) the nav tips run top to bottom: New, Care, Health, Ask', () => {
    const y: Record<string, number> = { tab_new: 70, tab_care: 270, tab_health: 496, tab_ask: 742 };
    const out = orderByLayout(today, (t) => (t.target in y ? { x: 10, y: y[t.target] } : { x: 300, y: 200 }));
    expect(out.map((t) => t.target)).toEqual([
      'taken_button', 'next_up_task', 'next_up_appointment', 'all_of_today', 'inbox_bell',
      'tab_new', 'tab_care', 'tab_health', 'tab_ask',
    ]);
  });

  it('NEGATIVE: on the phone bar (one row, left to right) the order is unchanged; tips that are a sequence never move', () => {
    const x: Record<string, number> = { tab_care: 80, tab_new: 160, tab_health: 240, tab_ask: 320 };
    const out = orderByLayout(today, (t) => (t.target in x ? { x: x[t.target], y: 790 + (t.target === 'tab_new' ? 3 : 0) } : { x: 0, y: 9999 }));
    expect(out.map((t) => t.target)).toEqual(today.map((t) => t.target));
    // The form guides and the Care guide have no sibling flag at all: their order is the teaching order.
    for (const g of ['form_medication', 'form_appointment', 'form_task', 'care_nav'] as const) {
      expect(GUIDES[g].tips.some((t) => t.followsLayout)).toBe(false);
    }
    expect(nav.map((t) => t.target)).toEqual(['tab_care', 'tab_new', 'tab_health', 'tab_ask']);
  });

  it('NEGATIVE: an unknown box keeps the registry order', () => {
    const out = orderByLayout(nav, (t) => (t.target === 'tab_ask' ? null : { x: 0, y: t.target === 'tab_new' ? 1 : 100 }));
    expect(out.map((t) => t.target)).toEqual(['tab_care', 'tab_new', 'tab_health', 'tab_ask']);
  });

  it('POSITIVE: the plan applies it (plannedSteps)', () => {
    document.body.innerHTML = '';
    const y: Record<string, number> = { tab_new: 70, tab_care: 270, tab_health: 496, tab_ask: 742 };
    for (const id of Object.keys(y)) {
      const b = document.createElement('button');
      b.setAttribute('data-tip-target', id);
      document.body.appendChild(b);
    }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return BOX(10, y[this.getAttribute('data-tip-target') ?? ''] ?? 0, 250, 44);
    });
    expect(plannedSteps(nav).map((t) => t.target)).toEqual(['tab_new', 'tab_care', 'tab_health', 'tab_ask']);
    document.body.innerHTML = '';
  });
});

describe('placement on wide viewports', () => {
  const MAIN = { left: 272, right: 1920 };
  const W = 360;

  it.each([
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ])('POSITIVE %ix%i: the card stays inside the viewport and inside main, for controls anywhere in main', (vw, vh) => {
    const main = { left: 272, right: vw };
    for (const x of [272, 300, 600, vw / 2, vw - 200, vw - 60]) {
      for (const y of [70, 200, vh / 2, vh - 120]) {
        const rect = { x, y, width: 56, height: 44 };
        const left = computeCardLeft({ rect, cardWidth: W, viewportWidth: vw, bounds: main });
        expect(left).toBeGreaterThanOrEqual(main.left + TIP_CARD_MARGIN);
        expect(left + W).toBeLessThanOrEqual(vw - TIP_CARD_MARGIN);
        const p = computeTipPlacement({ rect, window: { width: vw, height: vh }, insets: { top: 0, bottom: 0 }, cardHeight: 180 });
        expect(p.top).toBeGreaterThanOrEqual(TIP_CARD_MARGIN);
        expect(p.top + Math.min(180, p.maxHeight)).toBeLessThanOrEqual(vh - TIP_CARD_MARGIN);
        // Near: the card overlaps the control's column or touches it.
        expect(left).toBeLessThanOrEqual(x + 56);
        expect(left + W).toBeGreaterThanOrEqual(x);
      }
    }
  });

  it('POSITIVE: a Taken button just right of the sidebar no longer hangs its card over the sidebar (was x=165 at 1280)', () => {
    const left = computeCardLeft({ rect: { x: 303, y: 259, width: 84, height: 44 }, cardWidth: W, viewportWidth: 1280, bounds: { left: 272, right: 1280 } });
    expect(left).toBe(288);
  });

  it('POSITIVE: a form field in a dialog keeps the card over the dialog', () => {
    const dialog = { left: 600, right: 1320 };
    const left = computeCardLeft({ rect: { x: 620, y: 300, width: 80, height: 44 }, cardWidth: W, viewportWidth: 1920, bounds: dialog });
    expect(left).toBe(616);
  });

  it('NEGATIVE: a control outside any region (the sidebar, the header) is not pushed into main', () => {
    const left = computeCardLeft({ rect: { x: 10, y: 270, width: 251, height: 44 }, cardWidth: W, viewportWidth: 1920, bounds: null });
    expect(left).toBe(TIP_CARD_MARGIN);
    expect(left).toBeLessThan(MAIN.left);
  });

  it('NEGATIVE: a region narrower than the card falls back to the viewport (never an impossible clamp)', () => {
    const left = computeCardLeft({ rect: { x: 100, y: 0, width: 40, height: 40 }, cardWidth: W, viewportWidth: 390, bounds: { left: 80, right: 300 } });
    expect(left).toBe(TIP_CARD_MARGIN);
  });
});

describe('the card glides between tips', () => {
  it('POSITIVE: a move gives the offset to start from; NEGATIVE: none on the first tip, for no move, or with reduced motion', () => {
    expect(cardMoveFrom({ left: 16, top: 300 }, { left: 288, top: 120 }, false)).toEqual({ dx: -272, dy: 180 });
    expect(cardMoveFrom(null, { left: 288, top: 120 }, false)).toBeNull();
    expect(cardMoveFrom({ left: 288, top: 120 }, { left: 288.4, top: 120 }, false)).toBeNull();
    expect(cardMoveFrom({ left: 16, top: 300 }, { left: 288, top: 120 }, true)).toBeNull();
  });

  function setReducedMotion(reduce: boolean): void {
    vi.stubGlobal('matchMedia', (q: string) =>
        ({ matches: reduce && q.includes('prefers-reduced-motion'), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }) as MediaQueryList
    );
  }
  afterEach(() => vi.unstubAllGlobals());

  async function walkCare(): Promise<ReturnType<typeof vi.fn>> {
    const animate = vi.fn();
    (HTMLElement.prototype as { animate?: unknown }).animate = animate;
    layout('wide', {
      care_scope: BOX(300, 200, 396, 40),
      care_range: BOX(1500, 256, 268, 40),
      care_add: BOX(1700, 122, 140, 44),
      care_back: BOX(1400, 8, 150, 44),
    });
    renderCare();
    await screen.findByTestId('tip-card');
    const user = userEvent.setup();
    const lefts: string[] = [screen.getByTestId('tip-card').style.left];
    await user.click(screen.getByTestId('tip-next'));
    await waitFor(() => expect(screen.getByTestId('tip-progress')).toHaveTextContent('2 of 4'));
    lefts.push(screen.getByTestId('tip-card').style.left);
    expect(lefts[0]).not.toBe(lefts[1]); // the card really moved
    return animate;
  }

  it('POSITIVE: Next moves the card with a short transform animation from the previous place', async () => {
    setReducedMotion(false);
    const animate = await walkCare();
    await waitFor(() => expect(animate).toHaveBeenCalled());
    const [frames, opts] = animate.mock.calls[0] as [Keyframe[], KeyframeAnimationOptions];
    expect(frames[0].transform).toMatch(/^translate\(-?\d+(\.\d+)?px, -?\d+(\.\d+)?px\)$/);
    expect(frames[0].transform).not.toBe('translate(0px, 0px)');
    expect(frames[1].transform).toBe('translate(0px, 0px)');
    expect(opts.duration).toBeGreaterThan(0);
    expect(opts.duration).toBeLessThanOrEqual(300);
  });

  it('NEGATIVE: with prefers-reduced-motion the card moves with no animation', async () => {
    setReducedMotion(true);
    const animate = await walkCare();
    expect(animate).not.toHaveBeenCalled();
  });
});
