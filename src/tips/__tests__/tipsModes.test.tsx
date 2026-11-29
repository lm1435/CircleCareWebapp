import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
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
      tipsOfferShown: vi.fn(),
      tipsOfferAnswered: vi.fn(),
    },
  };
});

import { patchTips } from '@/api/tips';
import { getCurrentUser } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { markFirstRunRequired } from '@/lib/firstRunRequired';
import { useAuthStore } from '@/store/authStore';
import { queryClient } from '@/lib/queryClient';
import { TipsProvider, tipContext, useTipGuide } from '../TipsProvider';
import { TipsRow } from '../TipsRow';
import { TipsOffer } from '../TipsOffer';
import { tipTargetProps } from '../targets';
import type { GuideId, TipTargetId } from '../guides';
import { __resetTipsStoreForTests, adoptUser, finishGuide, guidesMayAutoStart, useTipsStore } from '../tipsStore';
import { recordScroll, restoreScroll } from '../scrollRestore';

const getUser = vi.mocked(getCurrentUser);
const patch = vi.mocked(patchTips);
type Over = Record<string, unknown>;
const account = (over: Over = {}) =>
  ({ id: 'u1', tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z', ...over }) as never;

const BOX = { x: 20, y: 100, width: 220, height: 44, top: 100, left: 20, right: 240, bottom: 144, toJSON: () => ({}) };
const MED = ['med_name', 'med_time', 'reminders_row'] as TipTargetId[];

function Host(props: { guide: GuideId; targets: TipTargetId[]; firstRunForm?: boolean }): ReactElement {
  useTipGuide({
    guide: props.guide,
    ready: true,
    firstRunForm: props.firstRunForm,
    ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }),
  });
  return (
    <div>
      {props.targets.map((id) => (
        <button key={id} type="button" {...tipTargetProps(id)}>
          {id}
        </button>
      ))}
    </div>
  );
}

function renderIn(node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TipsProvider />
        {node}
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const settle = () => new Promise((r) => setTimeout(r, 40));

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  __resetTipsStoreForTests();
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect);
  useAuthStore.setState({ user: { id: 'u1' } as never });
  getUser.mockResolvedValue(account());
  patch.mockImplementation(async (body) => ({
    tips_enabled: body.enabled ?? true,
    tips_seen: { ...(body.seen ?? {}) },
    tips_row_until: null,
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function ready(over: Over) {
  getUser.mockResolvedValue(account(over));
  await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
}

describe('modes on a normal screen', () => {
  it('POSITIVE on: the guide starts by itself, and the event carries tips_mode', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'on' }));
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
    expect(Analytics.tipGuideStarted).toHaveBeenCalledWith({ guide: 'form_medication', tipsMode: 'on' });
  });

  it('NEGATIVE ask (unanswered): nothing auto-starts', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask' }));
    renderIn(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('ask'));
    await settle();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(guidesMayAutoStart()).toBe(false);
  });

  it('NEGATIVE off: no guide, and the switch reads off even if the account row says on', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'off', tips_enabled: true }));
    renderIn(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('off'));
    await settle();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(useTipsStore.getState().enabled).toBe(false);
  });

  it('NEGATIVE old backend (no tips_mode, no tips_supported): the legacy rule still starts a guide', async () => {
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
    expect(useTipsStore.getState().mode).toBeNull();
    expect(Analytics.tipGuideStarted).toHaveBeenCalledWith({ guide: 'form_medication', tipsMode: null });
  });

  it('NEGATIVE tips_supported false: no guide, no offer, no Tips row', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'on', tips_supported: false }));
    renderIn(
      <>
        <TipsRow />
        <Host guide="form_medication" targets={MED} />
      </>
    );
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('on'));
    await settle();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
  });

  it('POSITIVE kill switch: a guide that is up ends unmarked when support turns false', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'on' }));
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
    act(() => adoptUser('u1', { tips_enabled: true, tips_seen: {}, tips_mode: 'on', tips_supported: false } as never));
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
  });

  it('POSITIVE a mode flip between reads is adopted; a flip alone never yanks a guide mid-tip', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'on' }));
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
    act(() => adoptUser('u1', { tips_enabled: true, tips_seen: {}, tips_mode: 'ask' } as never));
    expect(useTipsStore.getState().mode).toBe('ask');
    expect(screen.getByTestId('tip-card')).toBeInTheDocument();
    act(() => adoptUser('u1', { tips_enabled: true, tips_seen: {}, tips_mode: 'off' } as never));
    expect(useTipsStore.getState().mode).toBe('off');
    expect(screen.getByTestId('tip-card')).toBeInTheDocument();
  });
});

describe('the required first-run form', () => {
  it('POSITIVE on: the form guide starts by itself once settled, despite the first-run marker', async () => {
    markFirstRunRequired('c1');
    getUser.mockResolvedValue(account({ tips_mode: 'on' }));
    renderIn(<Host guide="form_medication" targets={MED} firstRunForm />);
    await screen.findByTestId('tip-card');
  });

  it('NEGATIVE ask unanswered / off / old backend: no guide on the first-run form', async () => {
    markFirstRunRequired('c1');
    for (const over of [{ tips_mode: 'ask' }, { tips_mode: 'off' }, {}]) {
      __resetTipsStoreForTests();
      queryClient.clear();
      window.localStorage.clear();
      getUser.mockResolvedValue(account(over));
      const { unmount } = renderIn(<Host guide="form_medication" targets={MED} firstRunForm />);
      await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
      await settle();
      expect(screen.queryByTestId('tip-card'), JSON.stringify(over)).not.toBeInTheDocument();
      unmount();
    }
  });

  it('POSITIVE ask: "Show me" turns tips on and the form guide starts; NEGATIVE it never starts before the answer', async () => {
    markFirstRunRequired('c1');
    const user = userEvent.setup();
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_enabled: false }));
    renderIn(
      <>
        <TipsOffer surface="first_run" />
        <Host guide="form_medication" targets={MED} firstRunForm />
      </>
    );
    await screen.findByTestId('tips-offer-title');
    expect(Analytics.tipsOfferShown).toHaveBeenCalledWith({ surface: 'first_run', tipsMode: 'ask' });
    await settle();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('tips-offer-show'));
    expect(Analytics.tipsOfferAnswered).toHaveBeenCalledWith({ surface: 'first_run', answer: 'show', tipsMode: 'ask' });
    await screen.findByTestId('tip-card');
    expect(screen.queryByTestId('tips-offer-title')).not.toBeInTheDocument();
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ enabled: true, reset_skipped: true }));
  });

  it('POSITIVE ask: "No thanks" sends enabled false, hides the question, starts nothing', async () => {
    markFirstRunRequired('c1');
    const user = userEvent.setup();
    getUser.mockResolvedValue(account({ tips_mode: 'ask' }));
    renderIn(
      <>
        <TipsOffer surface="first_run" />
        <Host guide="form_medication" targets={MED} firstRunForm />
      </>
    );
    await user.click(await screen.findByTestId('tips-offer-no'));
    expect(Analytics.tipsOfferAnswered).toHaveBeenCalledWith({ surface: 'first_run', answer: 'no_thanks', tipsMode: 'ask' });
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ enabled: false }));
    await settle();
    expect(screen.queryByTestId('tips-offer-title')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('NEGATIVE the question is not shown in on / off / old-backend modes, nor once answered', async () => {
    for (const over of [{ tips_mode: 'on' }, { tips_mode: 'off' }, {}]) {
      __resetTipsStoreForTests();
      queryClient.clear();
      window.localStorage.clear();
      getUser.mockResolvedValue(account(over));
      const { unmount } = renderIn(<TipsOffer surface="first_run" />);
      await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
      expect(screen.queryByTestId('tips-offer-title'), JSON.stringify(over)).not.toBeInTheDocument();
      unmount();
    }
    expect(Analytics.tipsOfferShown).not.toHaveBeenCalled();
  });

  it('NEGATIVE only one guide per first-run visit: switching the type mid-guide ends it unmarked and no other starts', async () => {
    markFirstRunRequired('c1');
    getUser.mockResolvedValue(account({ tips_mode: 'on' }));
    const { rerender } = renderIn(<Host guide="form_medication" targets={MED} firstRunForm />);
    await screen.findByTestId('tip-card');
    const client = new QueryClient();
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TipsProvider />
          <Host guide="form_task" targets={['task_title', 'task_when', 'reminders_row']} firstRunForm />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await settle();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    expect(useTipsStore.getState().seen.form_task).toBeUndefined();
  });
});

describe('the Today row', () => {
  it('POSITIVE ask: the question replaces the switch (same testid, no switch); answering gives the normal switch row', async () => {
    const user = userEvent.setup();
    getUser.mockResolvedValue(account({ tips_mode: 'ask' }));
    renderIn(<TipsRow />);
    expect(await screen.findByTestId('tips-offer-title')).toHaveTextContent('Want tips as you go?');
    expect(screen.getByTestId('tips-row')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(Analytics.tipsOfferShown).toHaveBeenCalledWith({ surface: 'today', tipsMode: 'ask' });
    await user.click(screen.getByTestId('tips-offer-show'));
    expect(Analytics.tipsOfferAnswered).toHaveBeenCalledWith({ surface: 'today', answer: 'show', tipsMode: 'ask' });
    expect(screen.getByRole('switch')).toBeChecked();
  });

  it('NEGATIVE ask while the required first run is open: the Today row stays quiet (the item form owns the question)', async () => {
    markFirstRunRequired('c1');
    getUser.mockResolvedValue(account({ tips_mode: 'ask' }));
    renderIn(<TipsRow />);
    await ready({ tips_mode: 'ask' });
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('ask'));
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
    expect(Analytics.tipsOfferShown).not.toHaveBeenCalled();
  });

  it('POSITIVE ask + No thanks: the row becomes the switch, off', async () => {
    const user = userEvent.setup();
    getUser.mockResolvedValue(account({ tips_mode: 'ask' }));
    renderIn(<TipsRow />);
    await user.click(await screen.findByTestId('tips-offer-no'));
    expect(screen.getByRole('switch')).not.toBeChecked();
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ enabled: false }));
  });

  it('NEGATIVE on / off / old backend: the normal switch row, never the question', async () => {
    for (const [over, checked] of [[{ tips_mode: 'on' }, true], [{ tips_mode: 'off' }, false], [{}, true]] as const) {
      __resetTipsStoreForTests();
      queryClient.clear();
      window.localStorage.clear();
      getUser.mockResolvedValue(account(over));
      const { unmount } = renderIn(<TipsRow />);
      const sw = await screen.findByRole('switch');
      await waitFor(() => expect(useTipsStore.getState().mode).toBe(over.tips_mode ?? null));
      expect(sw.getAttribute('aria-checked') === 'true', JSON.stringify(over)).toBe(checked);
      expect(screen.queryByTestId('tips-offer-title')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('NEGATIVE ask but after day 30 (row window over): nothing at all', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_row_until: '2000-01-01T00:00:00Z' }));
    renderIn(<TipsRow />);
    await ready({ tips_mode: 'ask', tips_row_until: '2000-01-01T00:00:00Z' });
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
  });
});

describe('the moved-to-Settings note on Today', () => {
  const NOW = Date.parse('2026-12-03T00:00:00Z');
  const acct = (over: Over = {}) => ({ tips_mode: 'on', tips_row_until: '2026-12-01T00:00:00Z', tips_note_until: '2026-12-06T00:00:00Z', ...over });
  const seenRow = () => window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, rowUntil: null, todayVisits: 0, pending: null, rowShown: true }));

  it('POSITIVE: in the window, for someone who saw the row: the note replaces the row; Got it dismisses for good (persisted)', async () => {
    const user = userEvent.setup();
    seenRow();
    getUser.mockResolvedValue(account(acct()));
    renderIn(<TipsRow now={NOW} />);
    expect(await screen.findByTestId('tips-moved-note')).toHaveTextContent('Tips are in Settings now.');
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('tips-moved-dismiss'));
    expect(screen.queryByTestId('tips-moved-note')).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('cc:tips:u1') ?? '{}').noteDismissed).toBe(true);
  });

  it('NEGATIVE: never together with the row, none without the field, none under the kill switch, none for someone who never saw the row', async () => {
    // During the row window: the row, no note.
    getUser.mockResolvedValue(account(acct()));
    const early = Date.parse('2026-11-20T00:00:00Z');
    const a = renderIn(<TipsRow now={early} />);
    await screen.findByTestId('tips-row');
    expect(screen.queryByTestId('tips-moved-note')).not.toBeInTheDocument();
    a.unmount();
    for (const [over, saw] of [[{ tips_note_until: null }, true], [{ tips_supported: false }, true], [{}, false]] as const) {
      __resetTipsStoreForTests();
      queryClient.clear();
      window.localStorage.clear();
      if (saw) seenRow();
      getUser.mockResolvedValue(account(acct(over)));
      const v = renderIn(<TipsRow now={NOW} />);
      await waitFor(() => expect(useTipsStore.getState().mode).toBe('on'));
      expect(screen.queryByTestId('tips-moved-note'), JSON.stringify(over)).not.toBeInTheDocument();
      v.unmount();
    }
  });
});

describe('return to where they were', () => {
  function Scroller({ children }: { children: ReactElement }): ReactElement {
    return <div data-testid="panel">{children}</div>;
  }
  const scrollTo = vi.fn();
  function arrange(top: number): HTMLElement {
    const panel = document.createElement('div');
    panel.style.overflowY = 'auto';
    Object.defineProperty(panel, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(panel, 'clientHeight', { value: 500, configurable: true });
    panel.scrollTop = top;
    panel.scrollTo = scrollTo as never;
    const target = document.createElement('button');
    panel.appendChild(target);
    document.body.appendChild(panel);
    return target;
  }
  beforeEach(() => scrollTo.mockClear());
  void Scroller;

  it('POSITIVE: the offset recorded at the start is restored (smoothly), the add form returns to the top', () => {
    const target = arrange(0);
    recordScroll([target]);
    (target.parentElement as HTMLElement).scrollTop = 900;
    restoreScroll();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    target.parentElement?.remove();
  });

  it('POSITIVE: prefers-reduced-motion restores without animation', () => {
    const target = arrange(120);
    const original = window.matchMedia;
    window.matchMedia = (() => ({ matches: true })) as never;
    recordScroll([target]);
    (target.parentElement as HTMLElement).scrollTop = 900;
    restoreScroll();
    window.matchMedia = original;
    expect(scrollTo).toHaveBeenCalledWith({ top: 120, behavior: 'auto' });
    target.parentElement?.remove();
  });

  it('NEGATIVE: a panel that left the page is skipped, and the offsets are only used once', () => {
    const target = arrange(0);
    recordScroll([target]);
    (target.parentElement as HTMLElement).scrollTop = 900;
    target.parentElement?.remove();
    restoreScroll();
    expect(scrollTo).not.toHaveBeenCalled();
    restoreScroll();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('POSITIVE end to end: Done restores; NEGATIVE the lifted control (acted) does not', async () => {
    const user = userEvent.setup();
    getUser.mockResolvedValue(account({ tips_mode: 'on' }));
    const target = arrange(0);
    const panel = target.parentElement as HTMLElement;
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
    // The app scrolled the panel for the tip; make the recorded panel the one under test.
    recordScroll([target]);
    panel.scrollTop = 900;
    await user.click(screen.getByTestId('tip-next'));
    await user.click(screen.getByTestId('tip-next'));
    await user.click(screen.getByTestId('tip-next'));
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    scrollTo.mockClear();
    recordScroll([target]);
    panel.scrollTop = 900;
    act(() => finishGuide('acted'));
    restoreScroll(); // nothing recorded any more after an acted end
    expect(scrollTo).not.toHaveBeenCalled();
    panel.remove();
  });
});
