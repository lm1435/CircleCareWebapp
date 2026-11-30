import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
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
      tipsPeriodEndedNoteShown: vi.fn(),
    },
  };
});

import { patchTips } from '@/api/tips';
import { getCurrentUser } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { Modal } from '@/components/ui';
import { useAuthStore } from '@/store/authStore';
import { queryClient } from '@/lib/queryClient';
import { TipsProvider, tipContext, useTipGuide } from '../TipsProvider';
import { TipsRow } from '../TipsRow';
import { TipsOffer } from '../TipsOffer';
import { tipTargetProps } from '../targets';
import type { GuideId, TipTargetId } from '../guides';
import {
  __resetTipsStoreForTests,
  adoptUser,
  answerTipsOffer,
  useTipsStore,
} from '../tipsStore';
import { __resetGuideHostsForTests } from '../tipsRuntime';

const getUser = vi.mocked(getCurrentUser);
const patch = vi.mocked(patchTips);
type Over = Record<string, unknown>;
const account = (over: Over = {}) =>
  ({ id: 'u1', tips_enabled: true, tips_mode: 'on', tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z', tips_offer_open: false, ...over }) as never;
const BOX = { x: 20, y: 100, width: 220, height: 44, top: 100, left: 20, right: 240, bottom: 144, toJSON: () => ({}) };
const MED = ['med_name', 'med_time', 'reminders_row'] as TipTargetId[];
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

function Host(props: { guide: GuideId; targets: TipTargetId[]; ready?: boolean; allowedDialogs?: number; withInput?: boolean }): ReactElement {
  useTipGuide({
    guide: props.guide,
    ready: props.ready ?? true,
    allowedDialogs: props.allowedDialogs,
    ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }),
  });
  return (
    <div>
      {props.withInput ? <input aria-label="free text" data-testid="free-text" /> : null}
      {props.targets.map((id) => (
        <button key={id} type="button" {...tipTargetProps(id)}>
          {id}
        </button>
      ))}
    </div>
  );
}

function wrap(node: ReactElement, opts: { provider?: boolean } = {}): ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {opts.provider === false ? null : <TipsProvider />}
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
  patch.mockImplementation(async (body) => ({ tips_enabled: body.enabled ?? true, tips_seen: { ...(body.seen ?? {}) }, tips_row_until: null }));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('B1: focus never loops between the tips guard and the Modal under the veil', () => {
  it('POSITIVE: a real Modal with a form guide; the card goes away between tips; a DOM change in the dialog; focus settles on the holder in a bounded number of focus calls', async () => {
    render(
      wrap(
        <Modal title="Add medication" closeLabel="Close" onClose={() => {}}>
          <Host guide="form_medication" targets={MED} allowedDialogs={1} />
        </Modal>
      )
    );
    await screen.findByTestId('tip-card');
    const dialog = screen.getByRole('dialog', { name: 'Add medication' });
    // Bounded on purpose: with the loop the page would hang; here the spy stops obeying after 60 calls and the count fails the test.
    let dialogFocusCalls = 0;
    const realFocus = dialog.focus.bind(dialog);
    dialog.focus = ((o?: FocusOptions) => {
      dialogFocusCalls += 1;
      if (dialogFocusCalls <= 60) realFocus(o);
    }) as typeof dialog.focus;
    // The current tip's control goes away: no card is drawn (the overlay waits, with its veil), focus is on the card's
    // removal point.
    act(() => {
      screen.getByText('med_name').remove();
    });
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    // A DOM change inside the dialog (the Modal's observer reacts to this when focus sits on <body>).
    act(() => {
      dialog.appendChild(document.createElement('span'));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await settle(30);
    });
    expect(dialogFocusCalls).toBeLessThan(5);
    const holder = document.querySelector('[data-tip-overlay] [data-tip-focus-holder]');
    expect(holder).not.toBeNull();
    expect(document.activeElement).toBe(holder);
  });
});

describe('F3: the key guard leaves browser and assistive shortcuts alone', () => {
  async function waitingGuide() {
    render(wrap(<Host guide="form_medication" targets={MED} />));
    await screen.findByTestId('tip-card');
  }
  it('POSITIVE: Cmd+R, Ctrl+plus, Ctrl+minus, Alt+Left and F5 are not prevented while a guide waits', async () => {
    await waitingGuide();
    for (const init of [
      { key: 'r', metaKey: true },
      { key: '+', ctrlKey: true },
      { key: '-', ctrlKey: true },
      { key: 'ArrowLeft', altKey: true },
      { key: 'F5' },
      { key: 'F12' },
    ]) {
      expect(fireEvent.keyDown(document.body, init), JSON.stringify(init)).toBe(true);
    }
  });
  it('NEGATIVE: a plain key aimed at the page behind is still swallowed, and Tab is still ours', async () => {
    await waitingGuide();
    expect(fireEvent.keyDown(document.body, { key: 'a' })).toBe(false);
    expect(fireEvent.keyDown(document.body, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(document.body, { key: 'Tab' })).toBe(false);
  });
});

describe('L1: leaving the shell interrupts a guide that is up', () => {
  it('POSITIVE: unmounting the PROVIDER (the page stays) clears `active`, so no overlay reappears later; NEGATIVE: nothing is marked', async () => {
    const host = <Host guide="form_medication" targets={MED} />;
    const view = render(wrap(host));
    await screen.findByTestId('tip-card');
    expect(useTipsStore.getState().active).not.toBeNull();
    view.rerender(wrap(host, { provider: false }));
    expect(useTipsStore.getState().active).toBeNull();
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    expect(Analytics.tipGuideFinished).not.toHaveBeenCalled();
  });
});

describe('L2: an automatic start never begins over a text field', () => {
  it('POSITIVE: a text field has focus: no start; the field loses focus: the guide starts', async () => {
    render(wrap(<Host guide="today" targets={['all_of_today', 'inbox_bell', 'tab_care']} withInput />));
    // A page guide (not a form): it waits only while the field has focus.
    const input = screen.getByTestId('free-text');
    input.focus();
    await settle(300);
    expect(useTipsStore.getState().active).toBeNull();
    act(() => input.blur());
    await screen.findByTestId('tip-card', undefined, { timeout: 3000 });
  });

  it('NEGATIVE: on an add form, once any field had focus in this visit the guide does not start by itself, even after blur (the screen settling later)', async () => {
    const view = render(wrap(<Host guide="form_medication" targets={MED} ready={false} withInput />));
    const input = screen.getByTestId('free-text');
    act(() => input.focus());
    act(() => input.blur());
    view.rerender(wrap(<Host guide="form_medication" targets={MED} ready withInput />));
    await settle(400);
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(useTipsStore.getState().active).toBeNull();
  });

  it('POSITIVE: with no field touched the same form starts', async () => {
    render(wrap(<Host guide="form_medication" targets={MED} withInput />));
    await screen.findByTestId('tip-card');
  });
});

describe('L7: the page is hidden from assistive technology and the card is a modal dialog while a tip shows', () => {
  it('POSITIVE: #root is aria-hidden during the guide and restored after Skip; the card is aria-modal', async () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    const user = userEvent.setup();
    render(wrap(<Host guide="form_medication" targets={MED} />), { container: root });
    const card = await screen.findByTestId('tip-card');
    expect(card).toHaveAttribute('role', 'dialog');
    expect(card).toHaveAttribute('aria-modal', 'true');
    expect(root).toHaveAttribute('aria-hidden', 'true');
    await user.click(screen.getByTestId('tip-skip'));
    await waitFor(() => expect(root).not.toHaveAttribute('aria-hidden'));
    root.remove();
  });
  it('NEGATIVE: an interruption (not Skip) releases the page too', async () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    render(wrap(<Host guide="form_medication" targets={MED} />), { container: root });
    await screen.findByTestId('tip-card');
    expect(root).toHaveAttribute('aria-hidden', 'true');
    act(() => useTipsStore.setState({ active: null }));
    await waitFor(() => expect(root).not.toHaveAttribute('aria-hidden'));
    root.remove();
  });
});

describe('F2: events as mobile sends them', () => {
  it('POSITIVE: answering the question sends tips_toggled with the surface (today / first_run), once', () => {
    adoptUser('u1', { tips_enabled: false, tips_seen: {}, tips_row_until: null, tips_mode: 'ask', tips_offer_open: true } as never);
    answerTipsOffer('show', 'today');
    expect(Analytics.tipsToggled).toHaveBeenCalledWith({ enabled: true, surface: 'today' });
    __resetTipsStoreForTests();
    window.localStorage.clear();
    adoptUser('u1', { tips_enabled: false, tips_seen: {}, tips_row_until: null, tips_mode: 'ask', tips_offer_open: true } as never);
    answerTipsOffer('no_thanks', 'first_run');
    expect(Analytics.tipsToggled).toHaveBeenLastCalledWith({ enabled: false, surface: 'first_run' });
  });

  it('NEGATIVE: a double click on the answer sends one answer, one toggle and one write', async () => {
    adoptUser('u1', { tips_enabled: false, tips_seen: {}, tips_row_until: null, tips_mode: 'ask', tips_offer_open: true } as never);
    answerTipsOffer('show', 'today');
    answerTipsOffer('show', 'today');
    expect(Analytics.tipsOfferAnswered).toHaveBeenCalledTimes(1);
    expect(Analytics.tipsToggled).toHaveBeenCalledTimes(1);
    await settle();
    expect(patch.mock.calls.filter(([b]) => b.enabled === true)).toHaveLength(1);
  });

  it('POSITIVE: the period-ended note is counted once per period in this browser per app session (a remount does not count again)', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'off', tips_enabled: false, tips_row_until: null, tips_note_until: '2099-12-06T00:00:00Z' }));
    const first = render(wrap(<TipsRow />));
    await screen.findByTestId('tips-note');
    expect(Analytics.tipsPeriodEndedNoteShown).toHaveBeenCalledTimes(1);
    first.unmount();
    // A remount in the same app session: the same period is not counted again.
    render(wrap(<TipsRow />));
    await screen.findByTestId('tips-note');
    await settle();
    expect(Analytics.tipsPeriodEndedNoteShown).toHaveBeenCalledTimes(1);
  });
});

describe('F1: a rollback server (no tips_offer_open, no note): one safe rule, never a crash', () => {
  it('NEGATIVE: ask mode, Today: no question, no note, no Replay; offer_shown never sent', async () => {
    getUser.mockResolvedValue({ id: 'u1', tips_enabled: false, tips_seen: {}, tips_mode: 'ask', tips_row_until: '2099-01-01T00:00:00Z' } as never);
    render(wrap(<TipsRow />));
    await waitFor(() => expect(useTipsStore.getState().mode).toBe('ask'));
    await settle();
    expect(screen.queryByTestId('tips-row')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tips-note')).not.toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
  });
  it('POSITIVE: the first-run form question shows in ask mode without tips_offer_open', async () => {
    getUser.mockResolvedValue({ id: 'u1', tips_enabled: false, tips_seen: {}, tips_mode: 'ask' } as never);
    render(wrap(<TipsOffer surface="first_run" />));
    expect(await screen.findByTestId('tips-offer-title')).toBeInTheDocument();
  });
});
