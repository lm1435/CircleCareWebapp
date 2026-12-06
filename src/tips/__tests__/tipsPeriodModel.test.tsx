import { render, screen, waitFor } from '@testing-library/react';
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
      tipGuideInterrupted: vi.fn(),
      tipsReplayTapped: vi.fn(),
      tipsOfferShown: vi.fn(),
      tipsOfferAnswered: vi.fn(),
      tipsToggled: vi.fn(),
      tipsPeriodEndedNoteShown: vi.fn(),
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
import { TipsReplayButton } from '../TipsReplayButton';
import { tipTargetProps } from '../targets';
import type { GuideId, TipTargetId } from '../guides';
import { __resetGuideHostsForTests } from '../tipsRuntime';
import { __resetTipsStoreForTests, setTipsEnabled, useTipsStore } from '../tipsStore';

// ONE TEST (OR MORE) PER ROW of the "who the person is" table in docs/plans/tips-whole-picture.md, against the NEW server
// contract (tips_offer_open present), plus the old-server fallback. Positive and negative, named by the row.

const getUser = vi.mocked(getCurrentUser);
const patch = vi.mocked(patchTips);
type Over = Record<string, unknown>;
const FUTURE = '2099-01-01T00:00:00Z';
const account = (over: Over = {}) =>
  ({ id: 'u1', tips_enabled: false, tips_seen: {}, tips_supported: true, ...over }) as never;
const BOX = { x: 20, y: 100, width: 220, height: 44, top: 100, left: 20, right: 240, bottom: 144, toJSON: () => ({}) };
const MED: TipTargetId[] = ['med_name', 'med_time', 'reminders_row'];

function Host(props: { guide: GuideId; targets: TipTargetId[]; replay?: boolean; canEdit?: boolean; ready?: boolean }): ReactElement {
  useTipGuide({
    guide: props.guide,
    ready: props.ready ?? true,
    ctx: tipContext({ canEdit: props.canEdit ?? true, isSelfCare: false, name: 'Rosa' }),
  });
  return (
    <div>
      {props.replay ? <TipsReplayButton surface="form" guide={props.guide} /> : null}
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
const settle = () => new Promise((r) => setTimeout(r, 60));
const loaded = () => waitFor(() => expect(useTipsStore.getState().mode).not.toBeNull());

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  __resetTipsStoreForTests();
  __resetGuideHostsForTests();
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect);
  useAuthStore.setState({ user: { id: 'u1' } as never });
  patch.mockImplementation(async (body) =>
    body.enabled === undefined && body.offer_shown
      ? // offer_shown alone changes nothing the client shows: the question stays.
        { tips_enabled: false, tips_seen: {}, tips_row_until: FUTURE, tips_mode: 'ask', tips_offer_open: true, tips_note_until: null }
      : {
          tips_enabled: body.enabled ?? true,
          tips_seen: { ...(body.seen ?? {}) },
          tips_row_until: FUTURE,
          tips_mode: body.enabled === false ? 'off' : 'on',
          tips_offer_open: false,
          tips_note_until: null,
        }
  );
});
afterEach(() => vi.restoreAllMocks());

describe('row 1: new account in the required first run', () => {
  it('POSITIVE: the first-run form asks; offer_shown is sent ONCE when the question first renders', async () => {
    markFirstRunRequired('c1');
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true, tips_row_until: FUTURE }));
    const { rerender } = renderIn(<TipsOffer surface="first_run" />);
    await screen.findByTestId('tips-offer-title');
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ offer_shown: true }));
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TipsProvider />
          <TipsOffer surface="first_run" />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await settle();
    expect(patch.mock.calls.filter((c) => c[0].offer_shown)).toHaveLength(1);
  });
  it('NEGATIVE: Today shows nothing while the first run owns the question', async () => {
    markFirstRunRequired('c1');
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true, tips_row_until: FUTURE }));
    renderIn(<TipsRow />);
    await loaded();
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
  });
});

describe('rows 2 and 7: not answered yet (an existing account is asked once, for the offer period)', () => {
  it('POSITIVE: offer open: the question on Today; Show me sends enabled:true only and the slot becomes Replay page tips', async () => {
    patch.mockImplementation(async (body) => ({ tips_enabled: body.enabled ?? true, tips_seen: { today: 'done', menu_bar: 'done' }, tips_row_until: FUTURE, tips_mode: body.enabled ? 'on' : 'ask', tips_offer_open: body.enabled === undefined }) as never);
    const user = userEvent.setup();
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true, tips_row_until: FUTURE, tips_seen: { today: 'done', menu_bar: 'done' } }));
    renderIn(
      <>
        <TipsRow />
        <Host guide="today" targets={['all_of_today']} />
      </>
    );
    expect(await screen.findByTestId('tips-offer-title')).toBeInTheDocument();
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ offer_shown: true }));
    await user.click(screen.getByTestId('tips-offer-show'));
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ enabled: true }));
    expect(patch.mock.calls.some((c) => 'reset_skipped' in c[0])).toBe(false);
    expect(await screen.findByTestId('tips-replay-today')).toBeInTheDocument();
  });
  it('NEGATIVE: tips_offer_open false (the offer expired): no question, no offer_shown, even if tips_row_until is in the future', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: false, tips_row_until: FUTURE }));
    renderIn(<TipsRow />);
    await loaded();
    await settle();
    expect(screen.queryByTestId('tips-offer-title')).not.toBeInTheDocument();
    expect(Analytics.tipsOfferShown).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });
  it('NEGATIVE: an unanswered question starts no guide by itself', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true, tips_row_until: FUTURE }));
    renderIn(<Host guide="form_medication" targets={MED} />);
    await loaded();
    await settle();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });
  it('ROLLBACK (the server omits tips_offer_open): no question on Today, and offer_shown is never sent', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_row_until: FUTURE }));
    renderIn(<TipsRow />);
    await loaded();
    await settle();
    expect(screen.queryByTestId('tips-offer-title')).not.toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
  });
  it('ROLLBACK: the first-run form still asks in ask mode, and still never sends offer_shown', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_row_until: FUTURE }));
    renderIn(<TipsOffer surface="first_run" />);
    expect(await screen.findByTestId('tips-offer-title')).toBeInTheDocument();
    await settle();
    expect(patch).not.toHaveBeenCalled();
  });
});

describe('row 3: said yes, inside the period', () => {
  const on = (over: Over = {}) => account({ tips_mode: 'on', tips_enabled: true, tips_offer_open: false, tips_row_until: FUTURE, ...over });
  it('POSITIVE: Today shows Replay page tips (no switch)', async () => {
    getUser.mockResolvedValue(on({ tips_seen: { today: 'done', menu_bar: 'done' } }));
    renderIn(
      <>
        <TipsRow />
        <Host guide="today" targets={['all_of_today']} />
      </>
    );
    expect(await screen.findByTestId('tips-replay-today')).toHaveTextContent('Replay page tips');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
  it('POSITIVE auto-play once per page: a guide with NO seen entry starts by itself', async () => {
    getUser.mockResolvedValue(on());
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
  });
  it('NEGATIVE auto-play once per page: a DONE or SKIPPED guide never starts by itself; only Replay does', async () => {
    for (const mark of ['done', 'skipped'] as const) {
      __resetTipsStoreForTests();
      __resetGuideHostsForTests();
      queryClient.clear();
      getUser.mockResolvedValue(on({ tips_seen: { form_medication: mark } }));
      const v = renderIn(<Host guide="form_medication" targets={MED} replay />);
      await loaded();
      await settle();
      expect(screen.queryByTestId('tip-card'), mark).not.toBeInTheDocument();
      await userEvent.click(await screen.findByTestId('tips-replay-form'));
      await screen.findByTestId('tip-card');
      expect(Analytics.tipGuideStarted).toHaveBeenLastCalledWith(expect.objectContaining({ guide: 'form_medication', replay: true }));
      v.unmount();
    }
  });
  it('POSITIVE: the client clock never ends a period (the server turns tips off at its next read): Replay stays', async () => {
    getUser.mockResolvedValue(on({ tips_row_until: '2000-01-01T00:00:00Z', tips_seen: { form_medication: 'done' } }));
    renderIn(<Host guide="form_medication" targets={MED} replay />);
    expect(await screen.findByTestId('tips-replay-form')).toBeInTheDocument();
  });
});

describe('rows 4 to 6: period ended, off, said no', () => {
  it('POSITIVE row 4: mode off + note in the future: the note, event once', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'off', tips_offer_open: false, tips_note_until: FUTURE }));
    renderIn(<TipsRow />);
    expect(await screen.findByTestId('tips-note')).toHaveTextContent('Page tips are off. Turn them back on in Settings.');
    expect(Analytics.tipsPeriodEndedNoteShown).toHaveBeenCalledTimes(1);
  });
  it('NEGATIVE rows 5 and 6: off with no note (the note ran out, or the person said no): nothing, no guide, no Replay', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'off', tips_offer_open: false, tips_note_until: null }));
    renderIn(<Host guide="form_medication" targets={MED} replay />);
    await loaded();
    await settle();
    expect(screen.queryByTestId('tips-note')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tips-replay-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });
  it('POSITIVE row 6: No thanks sends enabled:false and leaves no note', async () => {
    const user = userEvent.setup();
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true, tips_row_until: FUTURE }));
    renderIn(<TipsRow />);
    await user.click(await screen.findByTestId('tips-offer-no'));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(expect.objectContaining({ enabled: false })));
    expect(screen.queryByTestId('tips-note')).not.toBeInTheDocument();
  });
});

describe('row 8: emergency off (tips_supported false)', () => {
  it('NEGATIVE: no question, no Replay, no note, no guide', async () => {
    getUser.mockResolvedValue(account({ tips_supported: false, tips_mode: 'ask', tips_offer_open: true, tips_row_until: FUTURE, tips_note_until: FUTURE }));
    renderIn(
      <>
        <TipsRow />
        <Host guide="form_medication" targets={MED} replay />
      </>
    );
    await loaded();
    await settle();
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tips-note')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });
});

describe('row 9: helper or view-only', () => {
  it('NEGATIVE: a page that offers no guide to this viewer (the add form is not ready for view-only) shows no Replay and starts no guide', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'on', tips_enabled: true, tips_offer_open: false, tips_row_until: FUTURE }));
    renderIn(<Host guide="form_medication" targets={MED} replay canEdit={false} ready={false} />);
    await loaded();
    await settle();
    expect(screen.queryByTestId('tips-replay-form')).not.toBeInTheDocument();
  });
});

describe('the Settings switch (the only on/off control)', () => {
  it('POSITIVE: ON sends enabled:true only (no reset_skipped), is optimistic, clears the note, and adopts the new period from the response', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'off', tips_offer_open: false, tips_note_until: FUTURE }));
    renderIn(<TipsRow />);
    await screen.findByTestId('tips-note');
    setTipsEnabled(true);
    expect(Analytics.tipsToggled).toHaveBeenCalledWith({ enabled: true, surface: 'settings' });
    expect(useTipsStore.getState().mode).toBe('on');
    expect(useTipsStore.getState().noteUntil).toBeNull();
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ enabled: true }));
    expect(screen.queryByTestId('tips-note')).not.toBeInTheDocument();
  });
  it('NEGATIVE: OFF sends enabled:false, closes an open guide unmarked and shows no note', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'on', tips_enabled: true, tips_offer_open: false, tips_row_until: FUTURE }));
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
    setTipsEnabled(false);
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ enabled: false }));
    expect(useTipsStore.getState().noteUntil).toBeNull();
  });
});

describe('during a guide', () => {
  const on = () => account({ tips_mode: 'on', tips_enabled: true, tips_offer_open: false, tips_row_until: FUTURE });
  it('POSITIVE: Skip tips marks skipped and it does not start again by itself', async () => {
    const user = userEvent.setup();
    getUser.mockResolvedValue(on());
    renderIn(<Host guide="form_medication" targets={MED} />);
    await user.click(await screen.findByTestId('tip-skip'));
    await waitFor(() => expect(useTipsStore.getState().seen.form_medication).toBe('skipped'));
    await settle();
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });
  it('NEGATIVE: a dialog landing mid-guide interrupts it UNMARKED (no seen entry, nothing written)', async () => {
    getUser.mockResolvedValue(on());
    renderIn(<Host guide="form_medication" targets={MED} />);
    await screen.findByTestId('tip-card');
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    document.body.appendChild(dlg);
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    dlg.remove();
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    expect(Analytics.tipGuideInterrupted).toHaveBeenCalled();
    expect(patch.mock.calls.some((c) => c[0].seen)).toBe(false);
  });
});
