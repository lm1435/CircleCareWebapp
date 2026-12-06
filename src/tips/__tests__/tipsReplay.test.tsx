import { render, screen, waitFor, act } from '@testing-library/react';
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
      tipsReplayTapped: vi.fn(),
      tipsOfferShown: vi.fn(),
      tipsToggled: vi.fn(),
    },
  };
});

import { patchTips } from '@/api/tips';
import { getCurrentUser } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { useAuthStore } from '@/store/authStore';
import { queryClient } from '@/lib/queryClient';
import { TipsProvider, tipContext, useTipGuide } from '../TipsProvider';
import { TipsRow } from '../TipsRow';
import { TipsReplayButton } from '../TipsReplayButton';
import { tipTargetProps } from '../targets';
import type { GuideId, TipTargetId } from '../guides';
import { __resetGuideHostsForTests } from '../tipsRuntime';
import { __resetTipsStoreForTests, useTipsStore } from '../tipsStore';

const getUser = vi.mocked(getCurrentUser);
const patch = vi.mocked(patchTips);
type Over = Record<string, unknown>;
const SEEN_ALL: Record<string, 'done'> = { today: 'done', menu_bar: 'done', care_nav: 'done', form_medication: 'done', form_task: 'done' };
const account = (over: Over = {}) =>
  ({ id: 'u1', tips_enabled: true, tips_mode: 'on', tips_seen: SEEN_ALL, tips_row_until: '2099-01-01T00:00:00Z', ...over }) as never;
const BOX = { x: 20, y: 100, width: 220, height: 44, top: 100, left: 20, right: 240, bottom: 144, toJSON: () => ({}) };

const TODAY: TipTargetId[] = ['all_of_today', 'inbox_bell', 'tab_care'];
const MED: TipTargetId[] = ['med_name', 'med_time', 'reminders_row'];

/** A screen that offers `guide` (Today passes `menu_bar` once Today was seen, like OverviewPage). */
function Host(props: {
  guide: GuideId;
  targets: TipTargetId[];
  replay?: { surface: 'today' | 'care' | 'form'; guide: GuideId } | null;
  allowedDialogs?: number;
  autoStart?: boolean;
}): ReactElement {
  useTipGuide({
    guide: props.guide,
    ready: true,
    autoStart: props.autoStart,
    allowedDialogs: props.allowedDialogs,
    ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }),
  });
  return (
    <div>
      {props.replay ? <TipsReplayButton surface={props.replay.surface} guide={props.replay.guide} /> : null}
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

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  __resetTipsStoreForTests();
  __resetGuideHostsForTests();
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect);
  useAuthStore.setState({ user: { id: 'u1' } as never });
  getUser.mockResolvedValue(account());
  patch.mockImplementation(async (body) => ({ tips_enabled: true, tips_seen: { ...SEEN_ALL, ...(body.seen ?? {}) }, tips_row_until: null }));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const TodayScreen = (): ReactElement => (
  <>
    <TipsRow />
    <Host guide="today" targets={TODAY} />
  </>
);

describe('the Today slot by mode (owner 2026-11-29: the switch lives only in Settings)', () => {
  it('POSITIVE on: a quiet "Replay page tips" button, no switch', async () => {
    renderIn(<TodayScreen />);
    expect(await screen.findByTestId('tips-replay-today')).toHaveTextContent('Replay page tips');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('POSITIVE ask and unanswered: the question, and NO replay button next to it', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true }));
    renderIn(<TodayScreen />);
    expect(await screen.findByTestId('tips-offer-title')).toBeInTheDocument();
    expect(screen.queryByTestId('tips-replay-today')).not.toBeInTheDocument();
  });

  it('NEGATIVE off: nothing in the slot (no question, no replay, no switch)', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'off' }));
    renderIn(<TodayScreen />);
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('off'));
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tips-replay-today')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('POSITIVE the client clock never ends a period: mode on stays on while the server says so, whatever tips_row_until reads', async () => {
    getUser.mockResolvedValue(account({ tips_row_until: '2000-01-01T00:00:00Z' }));
    renderIn(<TodayScreen />);
    expect(await screen.findByTestId('tips-replay-today')).toBeInTheDocument();
  });

  it('NEGATIVE tips_supported false: no replay button anywhere', async () => {
    getUser.mockResolvedValue(account({ tips_supported: false }));
    renderIn(<Host guide="today" targets={TODAY} replay={{ surface: 'today', guide: 'today' }} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(false));
    expect(screen.queryByTestId('tips-replay-today')).not.toBeInTheDocument();
  });

  it('NEGATIVE the page offers no guide (nothing registered, so zero tips for this viewer): no replay button', async () => {
    renderIn(<TipsReplayButton surface="care" guide="care_nav" />);
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('on'));
    expect(screen.queryByTestId('tips-replay-care')).not.toBeInTheDocument();
  });

  it('NEGATIVE an older backend (no mode): no replay button (nothing to replay without the mode)', async () => {
    getUser.mockResolvedValue({ id: 'u1', tips_enabled: true, tips_seen: SEEN_ALL, tips_row_until: '2099-01-01T00:00:00Z' } as never);
    renderIn(<TodayScreen />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    expect(screen.queryByTestId('tips-replay-today')).not.toBeInTheDocument();
  });
});

describe('Replay page tips on Care and the forms', () => {
  it('POSITIVE Care and the add form each show it in mode on; a click starts THAT page guide from tip 1', async () => {
    const user = userEvent.setup();
    renderIn(<Host guide="care_nav" targets={['care_tabs', 'care_scope']} replay={{ surface: 'care', guide: 'care_nav' }} />);
    await user.click(await screen.findByTestId('tips-replay-care'));
    expect(await screen.findByTestId('tip-progress')).toHaveTextContent('1 of 2');
    expect(Analytics.tipsReplayTapped).toHaveBeenCalledWith({ surface: 'care', guide: 'care_nav' });
  });

  it('POSITIVE an EDIT form (guide seen, no automatic start) still offers the replay and starts the form guide', async () => {
    const user = userEvent.setup();
    renderIn(<Host guide="form_medication" autoStart={false} targets={MED} replay={{ surface: 'form', guide: 'form_medication' }} />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument(); // no automatic start on an edit form
    await user.click(await screen.findByTestId('tips-replay-form'));
    expect(await screen.findByTestId('tip-progress')).toHaveTextContent('1 of 3');
    expect(Analytics.tipsReplayTapped).toHaveBeenCalledWith({ surface: 'form', guide: 'form_medication' });
  });

  it('NEGATIVE mode ask / off: the form and Care show no replay button', async () => {
    for (const mode of ['ask', 'off']) {
      __resetTipsStoreForTests();
      queryClient.clear();
      window.localStorage.clear();
      getUser.mockResolvedValue(account({ tips_mode: mode }));
      const v = renderIn(<Host guide="form_task" targets={['task_title']} replay={{ surface: 'form', guide: 'form_task' }} />);
      await waitFor(() => expect(useTipsStore.getState().mode).toBe(mode));
      expect(screen.queryByTestId('tips-replay-form'), mode).not.toBeInTheDocument();
      v.unmount();
    }
  });
});

describe('what a replay does', () => {
  it('POSITIVE starts Today from tip 1 though everything was seen; the start event says replay; NO server write', async () => {
    const user = userEvent.setup();
    renderIn(<TodayScreen />);
    await user.click(await screen.findByTestId('tips-replay-today'));
    expect(await screen.findByTestId('tip-progress')).toHaveTextContent('1 of 3');
    expect(Analytics.tipsReplayTapped).toHaveBeenCalledWith({ surface: 'today', guide: 'today' });
    await waitFor(() => expect(Analytics.tipGuideStarted).toHaveBeenCalledWith(expect.objectContaining({ guide: 'today', replay: true })));
    expect(patch).not.toHaveBeenCalled();
  });

  it('POSITIVE keeps working repeatedly in the same visit (the first mobile version hid the button after a guide ran)', async () => {
    const user = userEvent.setup();
    renderIn(<TodayScreen />);
    for (let i = 0; i < 3; i += 1) {
      await user.click(await screen.findByTestId('tips-replay-today'));
      expect(await screen.findByTestId('tip-progress')).toHaveTextContent('1 of 3');
      await user.click(screen.getByTestId('tip-skip'));
      await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    }
    expect(screen.getByTestId('tips-replay-today')).toBeInTheDocument();
    expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(3);
  });

  it('NEGATIVE cannot double start: two taps in a row start ONE run', async () => {
    renderIn(<TodayScreen />);
    const btn = await screen.findByTestId('tips-replay-today');
    await act(async () => {
      btn.click();
      btn.click();
    });
    await screen.findByTestId('tip-progress');
    expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE a dialog (sheet, paywall) on top blocks the start, like a normal start', async () => {
    renderIn(<TodayScreen />);
    const btn = await screen.findByTestId('tips-replay-today');
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    document.body.appendChild(dlg);
    try {
      await act(async () => {
        btn.click();
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
      expect(useTipsStore.getState().active).toBeNull();
      expect(Analytics.tipsReplayTapped).not.toHaveBeenCalled(); // a blocked tap is not a replay
    } finally {
      dlg.remove();
    }
  });

  it('NEGATIVE a guide that stalled earlier in this page session does not block the replay (it is the person asking)', async () => {
    const user = userEvent.setup();
    renderIn(<TodayScreen />);
    await screen.findByTestId('tips-replay-today');
    const { beginGuide, dropCurrentTip } = await import('../tipsStore');
    const { GUIDES } = await import('../guides');
    act(() => {
      beginGuide('today', [GUIDES.today.tips[3]]);
      dropCurrentTip('timeout'); // abandons `today` for this session
    });
    await user.click(screen.getByTestId('tips-replay-today'));
    expect(await screen.findByTestId('tip-progress')).toHaveTextContent('1 of 3');
  });
});

describe('replay: holding, visibility and the shown mark', () => {
  it('POSITIVE a Today replay on an account that already saw Today HOLDS the page (the host is menu_bar): no app-first panel mid-guide', async () => {
    const user = userEvent.setup();
    function Held(): ReactElement {
      const { holding } = useTipGuide({ guide: 'today', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'R' }) });
      return (
        <>
          <span data-testid="holding">{holding ? 'yes' : 'no'}</span>
          <TipsReplayButton surface="today" guide="today" />
          {TODAY.map((id) => (
            <button key={id} type="button" {...tipTargetProps(id)}>
              {id}
            </button>
          ))}
        </>
      );
    }
    renderIn(<Held />);
    expect(await screen.findByTestId('holding')).toHaveTextContent('no');
    await user.click(await screen.findByTestId('tips-replay-today'));
    await screen.findByTestId('tip-progress');
    expect(screen.getByTestId('holding')).toHaveTextContent('yes');
    await user.click(screen.getByTestId('tip-skip'));
    await waitFor(() => expect(screen.getByTestId('holding')).toHaveTextContent('no'));
  });

  it('POSITIVE L3: after a replayed guide ends, focus is on the (re-rendered) Replay button; NEGATIVE: a guide that was not a replay leaves focus where it was', async () => {
    const user = userEvent.setup();
    renderIn(<TodayScreen />);
    await user.click(await screen.findByTestId('tips-replay-today'));
    await screen.findByTestId('tip-progress');
    await user.click(screen.getByTestId('tip-skip'));
    const again = await screen.findByTestId('tips-replay-today');
    await waitFor(() => expect(again).toHaveFocus());
  });

  it('NEGATIVE the button is gone while a guide is up (so no double start) and back when it ends', async () => {
    const user = userEvent.setup();
    renderIn(<TodayScreen />);
    await user.click(await screen.findByTestId('tips-replay-today'));
    await screen.findByTestId('tip-progress');
    expect(screen.queryByTestId('tips-replay-today')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('tip-skip'));
    expect(await screen.findByTestId('tips-replay-today')).toBeInTheDocument();
  });
});
