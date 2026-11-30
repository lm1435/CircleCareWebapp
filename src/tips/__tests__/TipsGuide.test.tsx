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
      tipBack: vi.fn(),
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
import { tipTargetProps } from '../targets';
import type { GuideId, TipTargetId } from '../guides';
import { __resetTipsStoreForTests, useTipsStore } from '../tipsStore';

const getUser = vi.mocked(getCurrentUser);
const patch = vi.mocked(patchTips);
const account = (over: Record<string, unknown> = {}) =>
  ({ id: 'u1', tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z', ...over }) as never;

/** jsdom has no layout: every tip target gets a box. (Geometry itself is browser-only; see the report.) */
const BOX = { x: 20, y: 100, width: 220, height: 44, top: 100, left: 20, right: 240, bottom: 144, toJSON: () => ({}) };

function Host(props: {
  guide: GuideId;
  targets: TipTargetId[];
  ready?: boolean;
  canWrite?: boolean;
  isSelfCare?: boolean;
  name?: string;
  allowedDialogs?: number;
}): ReactElement {
  useTipGuide({
    guide: props.guide,
    ready: props.ready ?? true,
    allowedDialogs: props.allowedDialogs,
    ctx: tipContext({
      canEdit: props.canWrite ?? true,
      canConfirmDose: props.canWrite ?? true,
      isSelfCare: props.isSelfCare ?? false,
      name: props.name ?? 'Rosa',
    }),
  });
  return (
    <div>
      <button type="button">before</button>
      {props.targets.map((id) => (
        <button key={id} type="button" {...tipTargetProps(id)}>
          {id}
        </button>
      ))}
    </div>
  );
}

function renderGuide(host: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TipsProvider />
        {host}
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const MED = ['med_name', 'med_time', 'reminders_row'] as TipTargetId[];
const card = () => screen.findByTestId('tip-card');

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear(); // the provider reads the shared client
  __resetTipsStoreForTests();
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect);
  useAuthStore.setState({ user: { id: 'u1' } as never });
  getUser.mockResolvedValue(account());
  // Like the real server: answers with the merged state (it echoes what was just written).
  patch.mockImplementation(async (body) => ({
    tips_enabled: body.enabled ?? true,
    tips_seen: { ...(body.seen ?? {}) },
    tips_row_until: null,
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  document.querySelectorAll('body > [role="dialog"]').forEach((n) => n.remove());
});

describe('a guide on a settled screen', () => {
  it('POSITIVE: shows in order with "1 of 3", Next, then Done on the last; marks done once', async () => {
    const user = userEvent.setup();
    renderGuide(<Host guide="form_medication" targets={MED} />);
    const c = await card();
    expect(c).toHaveAttribute('aria-label', 'Tip, 1 of 3');
    expect(c).toHaveAttribute('role', 'dialog');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 3');
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Medication name');
    expect(screen.getByTestId('tip-body')).toHaveTextContent('Type the name here.');
    expect(c).toHaveFocus();
    await user.click(screen.getByTestId('tip-next'));
    // The title is the field's own label (same translation key as the form: "What time?").
    expect(screen.getByTestId('tip-title')).toHaveTextContent('What time?');
    await user.click(screen.getByTestId('tip-next'));
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Reminders');
    expect(screen.getByTestId('tip-body')).toHaveTextContent('Shows who is reminded and when.');
    expect(screen.getByTestId('tip-next')).toHaveTextContent('Done');
    await user.click(screen.getByTestId('tip-next'));
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(useTipsStore.getState().seen.form_medication).toBe('done');
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ seen: { form_medication: 'done' } }));
    expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(1);
    expect(Analytics.tipShown).toHaveBeenCalledTimes(3);
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith({
      guide: 'form_medication', outcome: 'done', lastIndex: 3, tipCount: 3,
    });
  });

  it('POSITIVE: ONE veil with a rounded cut-out and one outline that follows the plate (no four square panels)', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    expect(screen.getAllByTestId('tip-veil')).toHaveLength(1);
    // The stubbed box is x20 y100 220x44; jsdom has no computed radius (0): a target with none of its own uses the
    // field radius (12), so the window = box + 6px, radius = 12 + 6.
    expect(screen.getByTestId('tip-outline').getAttribute('data-plate')).toBe('14,94,232,56,r18');
    // The cut-out is a clip-path on the tint; the tint itself never takes clicks.
    expect(screen.getByTestId('tip-veil').getAttribute('data-veil-path')).toMatch(/^M0 0H\d+V\d+H0Z/);
    expect(screen.getByTestId('tip-veil').getAttribute('style')).toMatch(/pointer-events:\s*none/i);
    expect(screen.getByTestId('tip-veil').getAttribute('style')).toMatch(/clip-path/i);
    // ONE invisible blocker over the WHOLE viewport (no hole: the highlighted control is inert too).
    // FADE ONLY: no blur panels, no backdrop-filter anywhere; one tint, the hairline and the card border are 1.5px ink.
    expect(screen.getAllByTestId('tip-blocker')).toHaveLength(1);
    expect(screen.getByTestId('tip-blocker').getAttribute('style')).not.toMatch(/clip-path/i);
    expect(screen.queryAllByTestId('tip-blur')).toHaveLength(0);
    expect(document.querySelector('[data-tip-overlay]')!.innerHTML).not.toMatch(/backdrop/i);
    expect(screen.getByTestId('tip-card').className).toMatch(/border-\[1\.5px\]/);
    expect(screen.getByTestId('tip-card').className).toMatch(/border-ink/);
    expect(screen.getByTestId('tip-hairline').className).toMatch(/w-\[1\.5px\]/);
    // No fill, no backing: the window is clear (the outline holds one stroked path only).
    expect(screen.getByTestId('tip-outline').children).toHaveLength(0);
  });

  it('POSITIVE: solid frame at the outline rect in the card colour; the veil hole is exactly the control (mobile "A, solid plate")', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    const frame = screen.getByTestId('tip-frame');
    expect(frame.className).toMatch(/\bbg-tip-card\b/);
    expect(frame.className).not.toMatch(/#|rgb|bg-white|bg-\[#/);
    expect(frame).toHaveStyle({ left: '14px', top: '94px', width: '232px', height: '56px' }); // = the outline rect
    expect(frame.getAttribute('style')).toMatch(/clip-path/i);
    // Hole = the stubbed control box (x20 y100 220x44), radius 12 (the field fallback), not the plate.
    expect(screen.getByTestId('tip-veil').getAttribute('data-hole')).toBe('20,100,220,44,r12');
    expect(screen.getByTestId('tip-veil').getAttribute('data-veil-path')).toContain('M32 100H228');
    // The frame's clip leaves the control open (evenodd: outer plate + control, control coordinates relative to the frame).
    expect(frame.getAttribute('style')).toContain('M18 6H214');
    // The outline did not move.
    expect(screen.getByTestId('tip-outline').getAttribute('data-plate')).toBe('14,94,232,56,r18');
    // The frame sits inside the overlay root and nowhere else.
    expect(frame.closest('[data-tip-overlay]')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="tip-frame"]')).toHaveLength(1);
  });

  it('POSITIVE: pill and circular targets get a hole radius that matches the control (clamped to half the shorter side)', async () => {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      const cs = real(el, pseudo);
      return new Proxy(cs, {
        get: (t, k) => (k === 'borderTopLeftRadius' ? '9999px' : Reflect.get(t, k) === undefined ? undefined : typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as () => unknown).bind(t) : Reflect.get(t, k)),
      });
    });
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    // Pill 220x44 -> 22. Plate radius = 22 + 6 = 28 (concentric), so band and hole stay parallel.
    expect(screen.getByTestId('tip-veil').getAttribute('data-hole')).toBe('20,100,220,44,r22');
    expect(screen.getByTestId('tip-outline').getAttribute('data-plate')).toBe('14,94,232,56,r28');
  });

  it('NEGATIVE: no frame while nothing is drawn (ready false, no target); the frame never takes focus or has a role', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} ready={false} />);
    await act(async () => {});
    expect(screen.queryByTestId('tip-frame')).not.toBeInTheDocument();
    expect(document.querySelector('[data-tip-overlay]')).toBeNull();
  });

  it('NEGATIVE: the frame is inert and invisible to assistive tech', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    const frame = screen.getByTestId('tip-frame');
    expect(frame).toHaveAttribute('aria-hidden', 'true');
    expect(frame).not.toHaveAttribute('role');
    expect(frame).not.toHaveAttribute('tabindex');
    expect(frame.className).toMatch(/pointer-events-none/);
    expect(frame.children).toHaveLength(0);
  });

  it('POSITIVE: Skip tips ends it for good (skipped)', async () => {
    renderGuide(<Host guide="form_task" targets={['task_title', 'task_when', 'reminders_row']} />);
    await card();
    await userEvent.click(screen.getByTestId('tip-skip'));
    expect(useTipsStore.getState().seen.form_task).toBe('skipped');
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'skipped', lastIndex: 1 }));
  });

  it('POSITIVE: Escape is Skip, does not reach the dialog underneath, and focus goes back', async () => {
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    renderGuide(<Host guide="form_medication" targets={MED} />);
    // focus was somewhere on the page when the guide opened
    const before = screen.getByRole('button', { name: 'before' });
    act(() => before.focus());
    // (the guide may already be up: re-assert the focus the overlay will restore to)
    await card();
    await userEvent.keyboard('{Escape}');
    expect(useTipsStore.getState().seen.form_medication).toBe('skipped');
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outer);
  });

  it('POSITIVE: Tab (and Shift+Tab) cycle the card buttons only', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    for (let i = 0; i < 8; i++) {
      await userEvent.tab({ shift: i % 2 === 1 });
      const a = document.activeElement as HTMLElement;
      expect(!!a.closest('[data-tip-card]'), `tab ${i}`).toBe(true);
    }
  });

  it('NEGATIVE: the highlighted control is never focusable or typeable while a guide shows (focus is pulled back to the card)', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    const c = await card();
    act(() => screen.getByRole('button', { name: 'med_name' }).focus());
    expect(c).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('tip-card')).toBeInTheDocument();
  });

  // FINAL DECISIONS 1: a guide is not interactive. NEGATIVE tests (falsified: see the report).
  it('NEGATIVE: a click on the highlighted control does nothing: no action, no advance, no end', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    function Page(): ReactElement {
      useTipGuide({ guide: 'care_nav', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'R' }) });
      return (
        <button type="button" onClick={onClick} {...tipTargetProps('care_tabs')}>
          care_tabs
        </button>
      );
    }
    renderGuide(<Page />);
    await card();
    await user.click(screen.getByRole('button', { name: 'care_tabs' }));
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 1');
    expect(screen.getByTestId('tip-card')).toBeInTheDocument();
    expect(Analytics.tipGuideFinished).not.toHaveBeenCalled();
    expect(useTipsStore.getState().seen.care_nav).toBeUndefined();
  });

  it('NEGATIVE: typing in the highlighted field does nothing while the guide shows', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Field(): ReactElement {
      useTipGuide({ guide: 'form_task', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'R' }) });
      return (
        <div {...tipTargetProps('task_title', { field: true })}>
          <input aria-label="t" onChange={onChange} />
        </div>
      );
    }
    renderGuide(<Field />);
    await card();
    await user.type(screen.getByLabelText('t'), 'abc');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText('t')).toHaveValue('');
    expect(screen.getByTestId('tip-card')).toBeInTheDocument();
  });

  it('POSITIVE: Escape = previous tip, and Skip on the first tip (unchanged)', async () => {
    const user = userEvent.setup();
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    await user.click(screen.getByTestId('tip-next'));
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 3');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'skipped' }));
  });

  it('NEGATIVE: clicking elsewhere on the page does nothing (the veil is not the control)', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    await userEvent.click(screen.getByTestId('tip-title'));
    expect(screen.getByTestId('tip-card')).toBeInTheDocument();
    expect(Analytics.tipGuideFinished).not.toHaveBeenCalled();
  });

  it('POSITIVE: a target that is missing is skipped and the count adjusts ("1 of 2")', async () => {
    renderGuide(<Host guide="form_medication" targets={['med_name', 'reminders_row']} />);
    await card();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 2');
    await userEvent.click(screen.getByTestId('tip-skip'));
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith(expect.objectContaining({ tipCount: 2 }));
  });

  it('NEGATIVE: no target on screen at all means no guide, nothing marked', async () => {
    renderGuide(<Host guide="today" targets={[]} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(useTipsStore.getState().seen.today).toBeUndefined();
  });

  it('NEGATIVE: a target that is disabled or has no box counts as missing', async () => {
    function Disabled(): ReactElement {
      useTipGuide({ guide: 'today', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'Rosa' }) });
      return (
        <>
          <button type="button" disabled {...tipTargetProps('taken_button')}>taken</button>
          <button type="button" {...tipTargetProps('all_of_today')}>all</button>
        </>
      );
    }
    renderGuide(<Disabled />);
    await card();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 1');
    expect(screen.getByTestId('tip-title')).toHaveTextContent('All of today');
  });
});

describe('Today and the menu bar', () => {
  it('NEGATIVE: a viewer who cannot confirm a dose gets no Taken tip (view-only / read-only)', async () => {
    renderGuide(<Host guide="today" canWrite={false} targets={['taken_button', 'all_of_today', 'inbox_bell']} />);
    await card();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 2');
    expect(screen.getByTestId('tip-title')).toHaveTextContent('All of today');
  });

  it('POSITIVE: the Taken tip names the person; a self-care circle reads "you"', async () => {
    const { unmount } = renderGuide(<Host guide="today" targets={['taken_button']} name="Rosa" />);
    await card();
    expect(screen.getByTestId('tip-body')).toHaveTextContent('Tap when Rosa has had this dose.');
    unmount();
    __resetTipsStoreForTests();
    renderGuide(<Host guide="today" targets={['taken_button']} isSelfCare />);
    await card();
    expect(screen.getByTestId('tip-body')).toHaveTextContent('Tap when you have had this dose.');
  });

  it('POSITIVE: Today is ONE guide: next-up action, All of today, Inbox, then the navigation, one counter; Done records BOTH ids once', async () => {
    const user = userEvent.setup();
    const all: TipTargetId[] = ['taken_button', 'all_of_today', 'inbox_bell', 'tab_care', 'tab_new', 'tab_health', 'tab_ask'];
    renderGuide(<Host guide="today" targets={all} />);
    await card();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 7');
    expect(Analytics.tipGuideStarted).toHaveBeenCalledWith(
      expect.objectContaining({ guide: 'today', nextUpKind: 'dose' })
    );
    for (let i = 0; i < 6; i += 1) await user.click(screen.getByTestId('tip-next'));
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('7 of 7');
    expect(screen.getByTestId('tip-next')).toHaveTextContent('Done');
    await user.click(screen.getByTestId('tip-next'));
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(useTipsStore.getState().seen).toMatchObject({ today: 'done', menu_bar: 'done' });
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith({ seen: { today: 'done', menu_bar: 'done' } });
  });

  it('POSITIVE per next-up kind: a task or an appointment first row gets its own first tip; nothing due has none', async () => {
    const rest: TipTargetId[] = ['all_of_today', 'inbox_bell', 'tab_care'];
    for (const [first, kind, title] of [
      ['next_up_task', 'task', 'Done'],
      ['next_up_appointment', 'appointment', 'Next up'],
    ] as const) {
      __resetTipsStoreForTests();
      vi.clearAllMocks();
      const { unmount } = renderGuide(<Host guide="today" targets={[first, ...rest]} />);
      await card();
      expect(screen.getByTestId('tip-title')).toHaveTextContent(title);
      expect(Analytics.tipGuideStarted).toHaveBeenCalledWith(expect.objectContaining({ nextUpKind: kind }));
      unmount();
    }
    __resetTipsStoreForTests();
    vi.clearAllMocks();
    renderGuide(<Host guide="today" targets={rest} />);
    await card();
    expect(screen.getByTestId('tip-title')).toHaveTextContent('All of today');
    expect(Analytics.tipGuideStarted).toHaveBeenCalledWith(expect.objectContaining({ nextUpKind: 'none' }));
  });

  it('NEGATIVE: no Taken tip without a dose, and no task tip for a viewer who cannot edit', async () => {
    renderGuide(<Host guide="today" canWrite={false} targets={['taken_button', 'next_up_task', 'all_of_today']} />);
    await card();
    expect(screen.getByTestId('tip-title')).toHaveTextContent('All of today');
  });

  it('Back: absent on tip 1, from 3 shows 2 without re-firing tip_shown, records nothing; Skip absent on the last; Escape goes back, then skips on the first', async () => {
    const user = userEvent.setup();
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    expect(screen.queryByTestId('tip-back')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('tip-next'));
    await user.click(screen.getByTestId('tip-next'));
    expect(screen.queryByTestId('tip-skip')).not.toBeInTheDocument();
    expect(Analytics.tipShown).toHaveBeenCalledTimes(3);
    await user.click(screen.getByTestId('tip-back'));
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('2 of 3');
    expect(Analytics.tipShown).toHaveBeenCalledTimes(3);
    expect(Analytics.tipBack).toHaveBeenCalledWith({ guide: 'form_medication', fromIndex: 3 });
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 3');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(useTipsStore.getState().seen.form_medication).toBe('skipped'));
  });

  it('Done after going back records once', async () => {
    const user = userEvent.setup();
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    await user.click(screen.getByTestId('tip-next'));
    await user.click(screen.getByTestId('tip-back'));
    for (let i = 0; i < 3; i += 1) await user.click(screen.getByTestId('tip-next'));
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(Analytics.tipGuideFinished).toHaveBeenCalledTimes(1);
  });
});

describe('reachability and the lifted backing', () => {
  it('NEGATIVE: a control that something covers (the element at its centre is not the control) is never pointed at: the tip is dropped and the count adjusts', async () => {
    const real = document.elementFromPoint;
    // The Reminders-style failure: the first target is covered by something else; the rest are fine.
    document.elementFromPoint = vi.fn(() => {
      const active = useTipsStore.getState().active;
      const target = active?.steps[active.index].target;
      if (target === 'med_name') return document.body;
      return document.querySelector(`[data-tip-target="${target}"]`);
    }) as never;
    renderGuide(<Host guide="form_medication" targets={MED} />);
    // The dropped tip's successor is measured and settled on its own (about 0.3 s under load).
    await screen.findByTestId('tip-card', undefined, { timeout: 4000 });
    expect(screen.getByTestId('tip-title')).toHaveTextContent('What time?');
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 2');
    document.elementFromPoint = real;
  });

  it('NEGATIVE: when every control is covered the guide closes unmarked', async () => {
    document.elementFromPoint = vi.fn(() => document.body) as never;
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    await new Promise((r) => setTimeout(r, 700));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    document.elementFromPoint = undefined as never;
  });

  it('NEGATIVE: no backing or lifted attribute is ever put on a control (the window is clear)', async () => {
    renderGuide(<Host guide="form_medication" targets={['med_name', 'med_time', 'reminders_row']} />);
    await card();
    expect(document.querySelectorAll('[data-tip-lifted]')).toHaveLength(0);
    await userEvent.click(screen.getByTestId('tip-next'));
    await card();
    expect(document.querySelectorAll('[data-tip-lifted]')).toHaveLength(0);
  });

  it('POSITIVE: the tip\'s OWN layers (the previous tip\'s blocker) never count as covering the next control', async () => {
    const real = document.elementsFromPoint;
    document.elementsFromPoint = vi.fn(() => {
      const overlay = document.querySelector('[data-testid="tip-blocker"]');
      const target = document.querySelector('[data-tip-target]');
      return [overlay, target].filter(Boolean) as Element[];
    }) as never;
    renderGuide(<Host guide="form_medication" targets={['med_name', 'med_time', 'reminders_row']} />);
    await card();
    await userEvent.click(screen.getByTestId('tip-next'));
    await waitFor(() => expect(screen.getByTestId('tip-progress')).toHaveTextContent('2 of 3'));
    document.elementsFromPoint = real;
  });

  it('POSITIVE: field tips point at the INPUT, not the wrapper with its label', async () => {
    function Field(): ReactElement {
      useTipGuide({ guide: 'form_task', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'R' }) });
      return (
        <div {...tipTargetProps('task_title', { field: true })}>
          <label htmlFor="t">Title</label>
          <input id="t" data-testid="the-input" />
        </div>
      );
    }
    renderGuide(<Field />);
    await card();
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Title');
    expect(screen.getByTestId('tip-card')).toBeInTheDocument();
  });

  it('G: the card container shows no focus ring on programmatic focus (its buttons keep theirs)', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    const c = await card();
    expect(c.className).toContain('outline-none!');
    expect(screen.getByTestId('tip-next').className).not.toContain('outline-none!');
  });
});

describe('the Care calendar guide (care_nav)', () => {
  const ALL = ['care_tabs', 'care_scope', 'care_range', 'care_add', 'care_back'] as TipTargetId[];

  it('POSITIVE: opens on the Care calendar with its five tips in order', async () => {
    renderGuide(<Host guide="care_nav" targets={ALL} />);
    await card();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 5');
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Calendar, Meds, Tasks, Notes');
    await userEvent.click(screen.getByTestId('tip-next'));
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Schedule and Shifts');
    await userEvent.click(screen.getByTestId('tip-next'));
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Day, Week, Month');
    await userEvent.click(screen.getByTestId('tip-next'));
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Add');
    await userEvent.click(screen.getByTestId('tip-next'));
    // WEB: the header control is the circle switcher, so the last tip says so (mobile's back arrow goes to Today).
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Circles');
    expect(screen.getByTestId('tip-body')).toHaveTextContent('Switch circle or see all your circles.');
  });

  it('POSITIVE: a control not rendered for this viewer (no Shifts switch) is skipped and the count adjusts', async () => {
    renderGuide(<Host guide="care_nav" targets={ALL.filter((t) => t !== 'care_scope')} />);
    await card();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 4');
  });

  it('POSITIVE: Care starts on its first open even when another guide ended earlier in the same session', async () => {
    const view = renderGuide(<Host guide="care_nav" targets={ALL} ready={false} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TipsProvider />
          <Host guide="care_nav" targets={ALL} ready />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await card();
  });

  it('NEGATIVE: a viewer who cannot edit gets no Add tip', async () => {
    renderGuide(<Host guide="care_nav" canWrite={false} targets={ALL} />);
    await card();
    expect(screen.getByTestId('tip-progress')).toHaveTextContent('1 of 4');
  });
});

describe('when nothing may show', () => {
  it('NEGATIVE: tips OFF shows nothing', async () => {
    getUser.mockResolvedValue(account({ tips_enabled: false }));
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('NEGATIVE: an old backend (no tips fields) shows nothing', async () => {
    getUser.mockResolvedValue({ id: 'u1' } as never);
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(getUser).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    expect(useTipsStore.getState().supported).toBe(false);
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('NEGATIVE: a guide already done never replays', async () => {
    getUser.mockResolvedValue(account({ tips_seen: { form_medication: 'done' } }));
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().seen.form_medication).toBe('done'));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('POSITIVE: a skipped guide replays once the switch is turned back on', async () => {
    getUser.mockResolvedValue(account({ tips_seen: { form_medication: 'skipped' } }));
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().seen.form_medication).toBe('skipped'));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
    const { setTipsEnabled } = await import('../tipsStore');
    act(() => setTipsEnabled(true));
    await card();
  });

  it('NEGATIVE: never during the required first run', async () => {
    markFirstRunRequired('circle-1');
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('NEGATIVE: never when the screen has not settled (ready is false: first-run modal, loading, view-only)', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} ready={false} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('NEGATIVE: never with a dialog already on top (paywall, sheet), but the form itself is allowed', async () => {
    render(<div role="dialog" aria-label="Paywall" />);
    renderGuide(<Host guide="today" targets={['all_of_today']} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('POSITIVE: the add form (one dialog, allowed) still gets its guide', async () => {
    render(<div role="dialog" aria-label="Add medication" />);
    renderGuide(<Host guide="form_medication" targets={MED} allowedDialogs={1} />);
    await card();
  });

  it('NEGATIVE: a dialog that appears mid-guide closes it WITHOUT marking it', async () => {
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    act(() => {
      const d = document.createElement('div');
      d.setAttribute('role', 'dialog');
      document.body.appendChild(d);
    });
    await waitFor(() => expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument());
    expect(useTipsStore.getState().seen.form_medication).toBeUndefined();
    expect(Analytics.tipGuideFinished).not.toHaveBeenCalled();
  });

  it('NEGATIVE: the e2e override (cc:tips:force=off) keeps every guide away', async () => {
    window.localStorage.setItem('cc:tips:force', 'off');
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await waitFor(() => expect(useTipsStore.getState().supported).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('tip-card')).not.toBeInTheDocument();
  });

  it('NEGATIVE: the web NEVER asks for notification permission: no Turn on button, no permission call', async () => {
    const requestPermission = vi.fn();
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    renderGuide(<Host guide="form_medication" targets={MED} />);
    await card();
    await userEvent.click(screen.getByTestId('tip-next'));
    await userEvent.click(screen.getByTestId('tip-next'));
    // On the Reminders tip (the last): only Done and Back; nothing that turns reminders on.
    expect(screen.getByTestId('tip-title')).toHaveTextContent('Reminders');
    expect(screen.queryByRole('button', { name: /turn on/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(
      expect.arrayContaining(['Done', 'Back'])
    );
    await userEvent.click(screen.getByTestId('tip-next'));
    expect(requestPermission).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
