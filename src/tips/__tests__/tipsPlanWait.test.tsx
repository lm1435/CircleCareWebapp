import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useState, type ReactElement } from 'react';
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
    },
  };
});

import { patchTips } from '@/api/tips';
import { getCurrentUser } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { useAuthStore } from '@/store/authStore';
import { queryClient } from '@/lib/queryClient';
import { TipsProvider, tipContext, useTipGuide, PLAN_WAIT_MS } from '../TipsProvider';
import { tipTargetProps } from '../targets';
import type { GuideId } from '../guides';
import { __resetTipsStoreForTests, useTipsStore } from '../tipsStore';

const getUser = vi.mocked(getCurrentUser);
const patch = vi.mocked(patchTips);
const BOX = { x: 20, y: 100, width: 220, height: 44, top: 100, left: 20, right: 240, bottom: 144, toJSON: () => ({}) };

function Nav({ askState, guide = 'today' }: { askState: 'pending' | 'allowed'; guide?: GuideId }): ReactElement {
  useTipGuide({ guide, ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }) });
  return (
    <div>
      <button type="button" {...tipTargetProps('all_of_today')}>all</button>
      <button type="button" {...tipTargetProps('tab_care')}>care</button>
      <button
        type="button"
        data-ai-state={askState}
        disabled={askState === 'pending'}
        aria-disabled={askState === 'pending'}
        {...tipTargetProps('tab_ask')}
      >
        ask
      </button>
    </div>
  );
}

function App({ initial, flipAfterMs }: { initial: 'pending' | 'allowed'; flipAfterMs?: number }): ReactElement {
  const [state, setState] = useState(initial);
  if (flipAfterMs !== undefined && state === 'pending') setTimeout(() => setState('allowed'), flipAfterMs);
  return <Nav askState={state} />;
}

function renderApp(node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect);
  useAuthStore.setState({ user: { id: 'u1' } as never });
  getUser.mockResolvedValue({ id: 'u1', tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z', tips_mode: 'on' } as never);
  patch.mockImplementation(async (body) => ({ tips_enabled: true, tips_seen: { ...(body.seen ?? {}) }, tips_row_until: null }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the plan waits for a navigation control whose availability is still resolving', () => {
  it('POSITIVE: Ask resolves within the wait: the guide starts with the Ask tip, and both ids are recorded on Done', async () => {
    renderApp(<App initial="pending" flipAfterMs={100} />);
    await screen.findByTestId('tip-card', undefined, { timeout: 3000 });
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 3');
    expect(useTipsStore.getState().active?.steps.map((s) => s.id)).toContain('tab_ask');
    expect(useTipsStore.getState().active?.deferNav).toBeUndefined();
  });

  it('NEGATIVE: still unresolved after the bounded wait: the guide plans without Ask and does NOT record menu_bar (the short navigation guide offers it later)', async () => {
    renderApp(<App initial="pending" />);
    await screen.findByTestId('tip-card', undefined, { timeout: PLAN_WAIT_MS + 3000 });
    const steps = useTipsStore.getState().active!.steps.map((s) => s.id);
    expect(steps).not.toContain('tab_ask');
    expect(useTipsStore.getState().active?.deferNav).toBe(true);
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 2');
    // Finish the guide: only `today` is recorded.
    fireEvent.click(screen.getByTestId('tip-next'));
    fireEvent.click(screen.getByTestId('tip-next'));
    await waitFor(() => expect(useTipsStore.getState().seen.today).toBe('done'));
    expect(useTipsStore.getState().seen.menu_bar).toBeUndefined();
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ seen: { today: 'done' } }));
  });

  it('NEGATIVE: Ask resolved to hidden (no access) is dropped for good, without waiting and without deferring menu_bar', async () => {
    function Hidden(): ReactElement {
      useTipGuide({ guide: 'today', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }) });
      return (
        <div>
          <button type="button" {...tipTargetProps('all_of_today')}>all</button>
          <button type="button" disabled data-ai-state="hidden" {...tipTargetProps('tab_ask')}>ask</button>
        </div>
      );
    }
    renderApp(<Hidden />);
    await screen.findByTestId('tip-card');
    expect(useTipsStore.getState().active?.deferNav).toBeUndefined();
    expect(useTipsStore.getState().active?.steps.map((s) => s.id)).toEqual(['all_of_today']);
  });
});

describe('a tip that never gets drawn is skipped after 2.5 s (fake timers)', () => {
  function Form(): ReactElement {
    useTipGuide({ guide: 'form_medication', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }) });
    return (
      <div>
        <button type="button" {...tipTargetProps('med_name')}>name</button>
        <button type="button" id="time" {...tipTargetProps('med_time')}>time</button>
        <button type="button" id="rem" {...tipTargetProps('reminders_row')}>rem</button>
      </div>
    );
  }

  it('POSITIVE: the second target vanishes: nothing happens at 2.4 s, at 2.5 s the tip is skipped, the count adjusts, no interruption event yet', async () => {
    renderApp(<Form />);
    await screen.findByTestId('tip-card');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 3');
    vi.useFakeTimers();
    document.getElementById('time')!.remove();
    fireEvent.click(screen.getByTestId('tip-next'));
    // The overlay never drops while it waits: the blocker stays.
    expect(document.querySelector('[data-tip-waiting]')).not.toBeNull();
    // Assistive technology hears something short while the blocker is up.
    expect(document.querySelector('[data-tip-waiting] [role="status"]')).toHaveTextContent('Loading tip');
    await act(async () => { vi.advanceTimersByTime(2400); });
    expect(useTipsStore.getState().active?.steps).toHaveLength(3);
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(useTipsStore.getState().active?.steps.map((s) => s.id)).toEqual(['med_name', 'reminders']);
    expect(Analytics.tipGuideInterrupted).not.toHaveBeenCalled();
  });

  it('POSITIVE: consecutive vanished targets are dropped in ONE pass (no stacked 2.5 s waits); the last one dropped ends the guide as done', async () => {
    renderApp(<Form />);
    await screen.findByTestId('tip-card');
    vi.useFakeTimers();
    document.getElementById('time')!.remove();
    document.getElementById('rem')!.remove();
    fireEvent.click(screen.getByTestId('tip-next'));
    // ONE pass drops both vanished tips (their waits do not stack): the guide ends at the first timeout.
    await act(async () => { vi.advanceTimersByTime(2600); });
    expect(useTipsStore.getState().active).toBeNull();
    expect(useTipsStore.getState().seen.form_medication).toBe('done');
  });

  it('POSITIVE: the only target vanishes mid-guide (real timers, ~2.7 s): the guide ends UNMARKED and tip_guide_interrupted carries reason target_lost', async () => {
    vi.useRealTimers();
    let hide: () => void = () => undefined;
    function One(): ReactElement {
      const [shown, setShown] = useState(true);
      hide = () => setShown(false);
      useTipGuide({ guide: 'form_medication', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }) });
      return shown ? <button type="button" {...tipTargetProps('med_name')}>name</button> : <span />;
    }
    renderApp(<One />);
    await screen.findByTestId('tip-card');
    act(() => hide());
    await waitFor(() => expect(useTipsStore.getState().active).toBeNull(), { timeout: 6000 });
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    expect(Analytics.tipGuideInterrupted).toHaveBeenCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'target_lost' });
    // No restart loop: long enough for the settle wait and a re-offer, the guide does not come back.
    await new Promise((r) => setTimeout(r, 1500));
    expect(useTipsStore.getState().active).toBeNull();
    expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(1);
  }, 20000);
});
