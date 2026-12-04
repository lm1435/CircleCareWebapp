import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useNextStep } from '../useNextStep';
import { useCircle } from '../useCircle';
import { useCalendarEvents, useEventsPresence } from '../useCalendarEvents';
import { getCurrentUser } from '@/api/users';
import {
  snoozeNextStep,
  NEXT_STEP_SNOOZE_MS,
  INVITE_QUIET_AFTER_FIRST_RUN_MS,
  confirmAllMeds,
  quietNextStepUntil,
} from '@/lib/todayCoaching';
import { Analytics } from '@/lib/analytics';
import { useAuthStore } from '@/store/authStore';

vi.mock('../useCircle', () => ({ useCircle: vi.fn() }));
vi.mock('../useCalendarEvents', () => ({ useEventsPresence: vi.fn(), useCalendarEvents: vi.fn() }));
vi.mock('@/api/users', () => ({ getCurrentUser: vi.fn() }));

interface World {
  hasMed: boolean;
  /** How many DISTINCT medications the list read returns: default 2 with a medication, 0 without; null = not known. */
  medCount?: number | null;
  /** The medication rows of the count read, verbatim (overrides `medCount`). */
  medRows?: Array<Record<string, unknown>>;
  hasAppt?: boolean;
  hasTask?: boolean;
  /** presence still loading */
  presencePending?: boolean;
  members: number;
  liveInvites: number;
  canManage: boolean;
  canEdit: boolean;
  viewOnly: boolean;
  medRemindersOff: boolean;
  /** 1.4.4: who the viewer is. Default owner (the only role before). */
  isOwner: boolean;
  iAmRecipient: boolean;
}
let world: World;

function apply(): void {
  vi.mocked(useCircle).mockReturnValue({
    circle: {
      id: 'c1',
      view_only: world.viewOnly,
      pending_invites: Array.from({ length: world.liveInvites }, (_, i) => ({
        id: `i${i}`,
        is_expired: false,
      })),
    },
    members: Array.from({ length: world.members }, (_, i) => ({
      id: i === 0 ? 'u1' : `m${i}`,
      is_care_recipient: i === 0 && world.iAmRecipient,
    })),
    isOwner: world.isOwner,
    canEdit: world.canEdit,
    canManageMembers: world.canManage,
    isLoading: false,
  } as unknown as ReturnType<typeof useCircle>);
  vi.mocked(useEventsPresence).mockReturnValue({
    data: world.presencePending
      ? undefined
      : { medication: world.hasMed, appointment: world.hasAppt === true, task: world.hasTask === true },
    isSuccess: !world.presencePending,
    isPending: world.presencePending === true,
    isError: false,
    isFallback: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useEventsPresence>);
  const distinct = world.medCount === undefined ? (world.hasMed ? 2 : 0) : world.medCount;
  vi.mocked(useCalendarEvents).mockReturnValue({
    data:
      world.medRows !== undefined
        ? world.medRows
        : distinct === null
        ? undefined
        : Array.from({ length: distinct }, (_, i) => ({ id: `m${i}`, event_type: 'medication', parent_event_id: null })),
  } as unknown as ReturnType<typeof useCalendarEvents>);
  vi.mocked(getCurrentUser).mockResolvedValue({
    notification_preferences: world.medRemindersOff
      ? { medication_confirmations: false, missed_medications: false }
      : {},
  } as never);
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function mount() {
  const hook = renderHook(() => useNextStep('c1', 'America/Denver'), { wrapper });
  await waitFor(() => expect(hook.result.current.status).not.toBe('unknown'));
  return hook;
}

describe('useNextStep', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    useAuthStore.setState({
      user: { id: 'u1', email: 'a@b.c', first_name: 'A', last_name: 'B' },
      isAuthenticated: true,
    } as never);
    world = {
      hasMed: false,
      members: 1,
      liveInvites: 0,
      canManage: true,
      canEdit: true,
      viewOnly: false,
      medRemindersOff: false,
      isOwner: true,
      iAmRecipient: false,
    };
    apply();
    vi.spyOn(Analytics, 'nextStepCompleted').mockImplementation(() => {});
  });

  it('starts at step 1 (first item) of 4', async () => {
    const { result } = await mount();
    expect(result.current).toMatchObject({ status: 'step', step: 'first_med', position: 1, total: 4 });
  });

  it('then (two medications, reminders on) the invite, LAST, once a medication exists', async () => {
    world.hasMed = true;
    apply();
    const { result } = await mount();
    expect(result.current).toMatchObject({ status: 'step', step: 'invite', position: 4, total: 4 });
  });

  it('a live pending invite counts as invited; an EXPIRED one does not', async () => {
    world.hasMed = true;
    world.liveInvites = 1;
    apply();
    expect((await mount()).result.current.status).toBe('none');

    vi.mocked(useCircle).mockReturnValue({
      ...(vi.mocked(useCircle)('c1') as object),
      circle: { id: 'c1', view_only: false, pending_invites: [{ id: 'i', is_expired: true }] },
    } as unknown as ReturnType<typeof useCircle>);
    expect((await mount()).result.current).toMatchObject({ step: 'invite' });
  });

  it('another member counts as invited', async () => {
    world.hasMed = true;
    world.members = 2;
    apply();
    expect((await mount()).result.current.status).toBe('none');
  });

  it('then reminders only when medication reminders were switched off', async () => {
    world.hasMed = true;
    world.members = 2;
    world.medRemindersOff = true;
    apply();
    expect((await mount()).result.current).toMatchObject({ status: 'step', step: 'reminders', position: 3 });
  });

  it('is gone for good once all four are done', async () => {
    world.hasMed = true;
    world.members = 2;
    apply();
    expect((await mount()).result.current.status).toBe('none');
  });

  it('a care recipient (cannot invite) gets a 3-step list and never the invite step', async () => {
    world.canManage = false;
    world.isOwner = false;
    world.iAmRecipient = true;
    world.hasMed = true;
    world.medRemindersOff = true;
    apply();
    expect((await mount()).result.current).toMatchObject({ step: 'reminders', position: 3, total: 3 });
  });

  describe('role-aware (1.4.4)', () => {
    it('POSITIVE: a manager gets reminders then invite, never the first item or more meds', async () => {
      world.isOwner = false;
      world.canManage = true;
      apply();
      // reminders are on, so the manager's first OPEN step is the invite (2 of 2)
      expect((await mount()).result.current).toMatchObject({ status: 'step', step: 'invite', position: 2, total: 2 });
    });

    it('S1 POSITIVE: a care recipient WITH manage rights gets all four steps (same as mobile)', async () => {
      world.isOwner = false;
      world.canManage = true;
      world.iAmRecipient = true;
      apply();
      expect((await mount()).result.current).toMatchObject({ status: 'step', step: 'first_med', total: 4 });
    });

    it('POSITIVE: the care recipient keeps the first-medication step', async () => {
      world.isOwner = false;
      world.canManage = false;
      world.iAmRecipient = true;
      apply();
      expect((await mount()).result.current).toMatchObject({ status: 'step', step: 'first_med', total: 3 });
    });

    it('NEGATIVE: a helper (editor, empty circle, reminders off) sees NO checklist step at all', async () => {
      world.isOwner = false;
      world.canManage = false;
      world.medRemindersOff = true;
      apply();
      expect((await mount()).result.current.status).toBe('none');
    });

    it('NEGATIVE: the owner sees the full 4-step checklist', async () => {
      const { result } = await mount();
      expect(result.current).toMatchObject({ status: 'step', step: 'first_med', total: 4 });
    });
  });

  it('view-only and read-only seats get no card at all', async () => {
    world.viewOnly = true;
    apply();
    expect((await mount()).result.current.status).toBe('none');
    world.viewOnly = false;
    world.canEdit = false;
    apply();
    expect((await mount()).result.current.status).toBe('none');
  });

  it('is "unknown", not a guess, until the circle and the presence read have answered', () => {
    vi.mocked(useEventsPresence).mockReturnValue({
      data: undefined,
      isSuccess: false,
      isPending: true,
      isError: false,
    } as unknown as ReturnType<typeof useEventsPresence>);
    const { result } = renderHook(() => useNextStep('c1', 'America/Denver'), { wrapper });
    expect(result.current.status).toBe('unknown');
  });

  describe('Not now = 3 days', () => {
    it('hides the WHOLE card (never answered by the next step), same as mobile', async () => {
      const { result } = await mount();
      if (result.current.status !== 'step') throw new Error('expected a step');
      act(() => result.current.status === 'step' && result.current.snooze());
      expect(result.current.status).toBe('none');
    });

    it('an invite-step snooze (set by the wizard\'s "Not now") hides the invite card', async () => {
      world.hasMed = true;
      apply();
      snoozeNextStep('c1', 'invite');
      expect((await mount()).result.current.status).toBe('none');
    });

    it('with every open step snoozed the card is hidden', async () => {
      world.hasMed = true;
      world.members = 2;
      world.medRemindersOff = true;
      apply();
      snoozeNextStep('c1', 'reminders');
      expect((await mount()).result.current.status).toBe('none');
    });

    it('comes back after the 3 days', async () => {
      snoozeNextStep('c1', 'first_med', Date.now() - NEXT_STEP_SNOOZE_MS - 1000);
      expect((await mount()).result.current).toMatchObject({ step: 'first_med' });
    });

    it('is remembered per user', async () => {
      snoozeNextStep('c1', 'first_med');
      expect((await mount()).result.current.status).toBe('none');
      useAuthStore.setState({
        user: { id: 'u2', email: 'x@y.z', first_name: 'X', last_name: 'Y' },
      } as never);
      expect((await mount()).result.current).toMatchObject({ step: 'first_med' });
    });
  });

  describe('first item of ANY kind completes step 1 (1.4.4)', () => {
    // 1.4.4 rework (owner 2026-11-28; was "invite (2 of 3)"): an appointment or task leaves more meds asking for the
    // first medication; two medications go on to the invite, which is now LAST.
    it.each([
      ['appointment', { hasAppt: true }, 'more_meds', 2],
      ['task', { hasTask: true }, 'more_meds', 2],
      ['medication', { hasMed: true }, 'invite', 4],
    ])('POSITIVE: owner with only a %s -> %s (%i of 4)', async (_k, over, step, position) => {
      Object.assign(world, over);
      apply();
      const { result } = await mount();
      expect(result.current).toMatchObject({ status: 'step', step, position, total: 4 });
    });

    it('NEGATIVE: an empty circle keeps step 1', async () => {
      const { result } = await mount();
      expect(result.current).toMatchObject({ status: 'step', step: 'first_med', position: 1, total: 4 });
    });

    it('NEGATIVE: a step-1 snooze does not suppress the next step once an appointment completes step 1', async () => {
      snoozeNextStep('c1', 'first_med');
      world.hasAppt = true;
      apply();
      const { result } = await mount();
      expect(result.current).toMatchObject({ status: 'step', step: 'more_meds' });
    });

    it('NEGATIVE: appointment first item + invited -> still the first medication (more meds), never the invite', async () => {
      world.hasAppt = true;
      world.members = 2;
      world.medRemindersOff = true;
      apply();
      const { result } = await mount();
      expect(result.current).toMatchObject({ status: 'step', step: 'more_meds', position: 2 });
    });

    it('NEGATIVE: a helper with an appointment-only circle still sees no checklist', async () => {
      world.hasAppt = true;
      world.isOwner = false;
      world.canManage = false;
      world.medRemindersOff = true;
      apply();
      expect((await mount()).result.current.status).toBe('none');
    });

    it('NEGATIVE: a manager gets 2 steps, reminders then invite (invite is the open one)', async () => {
      world.isOwner = false;
      apply();
      const { result } = await mount();
      expect(result.current).toMatchObject({ step: 'invite', position: 2, total: 2 });
    });

    it('NEGATIVE: presence still loading -> unknown, no step', () => {
      world.presencePending = true;
      apply();
      const hook = renderHook(() => useNextStep('c1', 'America/Denver'), { wrapper });
      expect(hook.result.current.status).toBe('unknown');
    });

    it('completed carries first_item_kind=appointment', async () => {
      const { rerender } = await mount();
      world.hasAppt = true;
      apply();
      rerender();
      expect(Analytics.nextStepCompleted).toHaveBeenCalledWith('first_med', { first_item_kind: 'appointment' });
    });
  });

  describe('next_step_completed', () => {
    it('fires when an open step becomes done while on screen, once', async () => {
      const { result, rerender } = await mount();
      expect(result.current).toMatchObject({ step: 'first_med' });
      expect(Analytics.nextStepCompleted).not.toHaveBeenCalled();
      world.hasMed = true;
      world.medCount = 1; // the FIRST medication: more_meds is not done by it
      apply();
      rerender();
      expect(Analytics.nextStepCompleted).toHaveBeenCalledWith('first_med', { first_item_kind: 'medication' });
      rerender();
      expect(Analytics.nextStepCompleted).toHaveBeenCalledTimes(1);
      // a second medication completes more_meds, carrying its own step enum
      world.medCount = 2;
      apply();
      rerender();
      expect(Analytics.nextStepCompleted).toHaveBeenLastCalledWith('more_meds', undefined);
    });

    it('does NOT fire for a step that was already done when the page opened', async () => {
      world.hasMed = true;
      apply();
      const { rerender } = await mount();
      rerender();
      expect(Analytics.nextStepCompleted).not.toHaveBeenCalled();
    });
  });

  // ── 1.4.4 rework (owner 2026-11-28): more_meds, reminders before invite, invite quiet after "later" ──
  describe('more_meds', () => {
    it('P: exactly one medication -> more meds; the card carries the count (1)', async () => {
      world.hasMed = true;
      world.medCount = 1;
      apply();
      const { result } = await mount();
      expect(result.current).toMatchObject({ status: 'step', step: 'more_meds', position: 2, total: 4, medCount: 1 });
    });

    it('P: no medication but a first appointment -> more meds asks for the first one (count 0)', async () => {
      world.hasAppt = true;
      apply();
      expect((await mount()).result.current).toMatchObject({ step: 'more_meds', medCount: 0 });
    });

    // ONE MEDICATION = THE DOSE TIMES ADDED TOGETHER (owner decision 2026-12-02): a twice-daily medication is two
    // series, and counted as two it ticked "more meds" off on the very first medication.
    it('N: ONE linked twice-daily medication is ONE medication -> more meds still asks (count 1)', async () => {
      world.hasMed = true;
      world.medRows = [
        { id: 'am', event_type: 'medication', parent_event_id: null, medication_group_id: 'am' },
        { id: 'pm', event_type: 'medication', parent_event_id: null, medication_group_id: 'am' },
        { id: 'pm_2026-12-03', event_type: 'medication', parent_event_id: 'pm', medication_group_id: 'am' },
      ];
      apply();
      expect((await mount()).result.current).toMatchObject({ status: 'step', step: 'more_meds', medCount: 1 });
    });

    it('N: the same on a backend without medication_group_id (linked through refill_group_id)', async () => {
      world.hasMed = true;
      world.medRows = [
        { id: 'pm_2026-12-03', event_type: 'medication', parent_event_id: 'pm' },
        { id: 'am', event_type: 'medication', parent_event_id: null },
        { id: 'pm', event_type: 'medication', parent_event_id: null, refill_group_id: 'am' },
      ];
      apply();
      expect((await mount()).result.current).toMatchObject({ step: 'more_meds', medCount: 1 });
    });

    it('P: two medications added SEPARATELY at the same name and dose are two -> done', async () => {
      world.hasMed = true;
      world.medRows = [
        { id: 'a', event_type: 'medication', parent_event_id: null, medication_group_id: 'a' },
        { id: 'b', event_type: 'medication', parent_event_id: null, medication_group_id: 'b' },
      ];
      apply();
      expect((await mount()).result.current).toMatchObject({ step: 'invite' });
    });

    it('P: two medications -> done on its own', async () => {
      world.hasMed = true;
      world.medCount = 2;
      apply();
      expect((await mount()).result.current).toMatchObject({ step: 'invite' });
    });

    // Owner 2026-11-30: "That's all of them" COMPLETES the step, so the next applicable step shows at once.
    it('P: "That\'s all of them" is stored per user and circle and moves straight on to the next step (3 of 4, reminders)', async () => {
      world.hasMed = true;
      world.medCount = 1;
      world.medRemindersOff = true;
      apply();
      const first = await mount();
      if (first.result.current.status !== 'step') throw new Error('expected a step');
      expect(first.result.current).toMatchObject({ step: 'more_meds', position: 2, total: 4 });
      act(() => first.result.current.status === 'step' && first.result.current.confirmAllMeds?.());
      expect(first.result.current).toMatchObject({ status: 'step', step: 'reminders', position: 3, total: 4 });
      // still the value older builds understand
      const stored = Object.keys(localStorage)
        .map((k) => localStorage.getItem(k) ?? '')
        .filter((v) => v.includes('more_meds'));
      expect(stored.map((v) => JSON.parse(v).more_meds)).toEqual([-1]);
      first.unmount();
      expect((await mount()).result.current).toMatchObject({ status: 'step', step: 'reminders' });
    });

    it('P: confirm when more_meds was the last open step -> no card (all done)', async () => {
      world.hasMed = true;
      world.medCount = 1;
      world.members = 2;
      apply();
      const first = await mount();
      expect(first.result.current).toMatchObject({ status: 'step', step: 'more_meds' });
      act(() => first.result.current.status === 'step' && first.result.current.confirmAllMeds?.());
      expect(first.result.current.status).toBe('none');
    });

    it('N: confirm does not un-snooze a step snoozed with "Not now": the snoozed next step stays hidden, invite is not skipped to', async () => {
      world.hasMed = true;
      world.medCount = 1;
      world.medRemindersOff = true;
      apply();
      snoozeNextStep('c1', 'reminders');
      const first = await mount();
      expect(first.result.current).toMatchObject({ status: 'step', step: 'more_meds' });
      act(() => first.result.current.status === 'step' && first.result.current.confirmAllMeds?.());
      expect(first.result.current.status).toBe('none');
    });

    it('N: "Not now" on the step shown after confirm is a decline: nothing else (no invite) until Today is opened again', async () => {
      world.hasMed = true;
      world.medCount = 1;
      world.medRemindersOff = true;
      apply();
      const first = await mount();
      act(() => first.result.current.status === 'step' && first.result.current.confirmAllMeds?.());
      expect(first.result.current).toMatchObject({ status: 'step', step: 'reminders' });
      act(() => first.result.current.status === 'step' && first.result.current.snooze());
      expect(first.result.current.status).toBe('none');
    });

    it('N: a manager (cannot add medications) never gets more_meds; a helper gets no step at all', async () => {
      world.hasMed = true;
      world.medCount = 1;
      world.medRemindersOff = true;
      world.isOwner = false;
      apply();
      expect((await mount()).result.current).toMatchObject({ status: 'step', step: 'reminders', position: 1, total: 2 });
      world.canManage = false;
      apply();
      expect((await mount()).result.current.status).toBe('none');
    });

    it('P: "No medications" on the zero-medication variant is done for good: moves on at once, a later medication leaves it done', async () => {
      world.hasAppt = true;
      world.medRemindersOff = true;
      apply();
      const first = await mount();
      if (first.result.current.status !== 'step') throw new Error('expected a step');
      expect(first.result.current).toMatchObject({ step: 'more_meds', medCount: 0 });
      act(() => first.result.current.status === 'step' && first.result.current.confirmAllMeds?.());
      expect(first.result.current).toMatchObject({ status: 'step', step: 'reminders' });
      first.unmount();
      expect((await mount()).result.current).toMatchObject({ step: 'reminders' });
      world.hasMed = true;
      world.medCount = 1;
      apply();
      expect((await mount()).result.current).toMatchObject({ step: 'reminders' });
    });

    it('N: "No medications" confirmed for another circle or user does not hide this circle', async () => {
      world.hasAppt = true;
      apply();
      confirmAllMeds('other-circle');
      expect((await mount()).result.current).toMatchObject({ step: 'more_meds' });
    });

    it('N: an UNKNOWN medication count shows nothing, and does not skip ahead', async () => {
      world.hasMed = true;
      world.medCount = null;
      world.medRemindersOff = true;
      apply();
      const hook = renderHook(() => useNextStep('c1', 'America/Denver'), { wrapper });
      await waitFor(() => expect(hook.result.current.status).not.toBe('unknown'));
      expect(hook.result.current.status).toBe('none');
    });

    it('N: a manager never gets more meds or the first item', async () => {
      world.isOwner = false;
      world.canManage = true;
      world.hasMed = true;
      world.medCount = 1;
      apply();
      const { result } = await mount();
      expect(result.current).toMatchObject({ step: 'invite', total: 2 });
    });

    it('N: a helper never gets a card, even with one medication', async () => {
      world.isOwner = false;
      world.canManage = false;
      world.hasMed = true;
      world.medCount = 1;
      apply();
      expect((await mount()).result.current.status).toBe('none');
    });

    it('N: view-only and read-only circles get no add-medication ask', async () => {
      world.hasMed = true;
      world.medCount = 1;
      world.viewOnly = true;
      apply();
      expect((await mount()).result.current.status).toBe('none');
      world.viewOnly = false;
      world.canEdit = false;
      apply();
      expect((await mount()).result.current.status).toBe('none');
    });

    it('N: a snoozed more_meds hides the card and does not reveal reminders', async () => {
      world.hasMed = true;
      world.medCount = 1;
      world.medRemindersOff = true;
      apply();
      snoozeNextStep('c1', 'more_meds');
      expect((await mount()).result.current.status).toBe('none');
    });

    it('N: a stale "that\'s all" from ANOTHER circle or user does not hide this circle\'s step', async () => {
      world.hasMed = true;
      world.medCount = 1;
      apply();
      confirmAllMeds('other-circle');
      expect((await mount()).result.current).toMatchObject({ step: 'more_meds' });
      localStorage.clear();
      useAuthStore.setState({ user: { id: 'u2', email: 'x@y.z', first_name: 'X', last_name: 'Y' } } as never);
      confirmAllMeds('c1');
      useAuthStore.setState({ user: { id: 'u1', email: 'a@b.c', first_name: 'A', last_name: 'B' } } as never);
      expect((await mount()).result.current).toMatchObject({ step: 'more_meds' });
    });
  });

  describe('invite quiet for 48 hours after "later" on the first run', () => {
    beforeEach(() => {
      world.hasMed = true;
      apply();
    });

    it('P: hidden for 48 hours, then the normal rules apply', async () => {
      quietNextStepUntil('c1', 'invite', Date.now() + INVITE_QUIET_AFTER_FIRST_RUN_MS);
      expect((await mount()).result.current.status).toBe('none');
      localStorage.clear();
      quietNextStepUntil('c1', 'invite', Date.now() - 1000);
      expect((await mount()).result.current).toMatchObject({ step: 'invite' });
    });

    it('N: it does not hide an earlier step (reminders still shows)', async () => {
      world.medRemindersOff = true;
      apply();
      quietNextStepUntil('c1', 'invite', Date.now() + INVITE_QUIET_AFTER_FIRST_RUN_MS);
      expect((await mount()).result.current).toMatchObject({ step: 'reminders' });
    });

    it('N: after the 48 hours a "Not now" still snoozes for 3 days', async () => {
      quietNextStepUntil('c1', 'invite', Date.now() - 1000);
      snoozeNextStep('c1', 'invite');
      expect((await mount()).result.current.status).toBe('none');
    });
  });
});
