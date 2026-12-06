import { renderHook, waitFor, act } from '@testing-library/react';
import { useAuthStore } from '@/store/authStore';
import { Analytics } from '@/lib/analytics';
import { markFirstRunRequired, readFirstRunRequired } from '@/lib/firstRunRequired';
import { useFirstRunResume, type FirstRunResumeInput } from '../useFirstRunResume';

// REQUIRED first run, resumed after a reload (owner 2026-11-28). P = positive, N = negative.
const getPresence = vi.hoisted(() => vi.fn());
vi.mock('@/api/calendarEvents', () => ({ getEventsPresence: getPresence }));
const getCirclesMock = vi.hoisted(() => vi.fn());
vi.mock('@/api/circles', () => ({ getCircles: getCirclesMock }));

const EMPTY = { medication: false, appointment: false, task: false };
const onResume = vi.fn();
const base = (): FirstRunResumeInput => ({
  circleId: 'c1',
  circleCreatedAt: '2020-01-01T00:00:00Z', // legacy: only the marker path applies unless a test says otherwise
  circleLoaded: true,
  isOwner: true,
  canEdit: true,
  viewOnly: false,
  timezone: 'UTC',
  suppressed: false,
  onResume,
});
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

let resumed: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useAuthStore.setState({ user: { id: 'u1' } as never });
  markFirstRunRequired('c1');
  getPresence.mockResolvedValue(EMPTY);
  getCirclesMock.mockResolvedValue([{ id: 'c1', role: 'owner' }]);
  resumed = vi.spyOn(Analytics, 'firstRunResumed').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

it('P: marker + owner + a fresh read that says empty -> the wizard opens on the choice, first_run_resumed(reload)', async () => {
  renderHook(() => useFirstRunResume(base()));
  await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
  expect(getPresence).toHaveBeenCalledTimes(1);
  expect(resumed).toHaveBeenCalledWith('c1', 'reload');
});

describe('negatives: never forced, never trapped', () => {
  const cases: Array<[string, () => void, Partial<FirstRunResumeInput>]> = [
    ['no marker (an old empty circle, a helper, a recipient, a later second circle)', () => window.localStorage.clear(), {}],
    ['marker names ANOTHER circle', () => markFirstRunRequired('other'), {}],
    ['invited helper / recipient / manager (not the owner)', () => undefined, { isOwner: false }],
    ['view-only circle', () => undefined, { viewOnly: true }],
    ['read-only (cannot write)', () => undefined, { canEdit: false }],
    ['circle not loaded', () => undefined, { circleLoaded: false }],
    ['a wizard is already on screen', () => undefined, { suppressed: true }],
    ['zone unknown', () => undefined, { timezone: null }],
  ];
  it.each(cases)('N: %s', async (_n, setup, over) => {
    setup();
    renderHook(() => useFirstRunResume({ ...base(), ...over }));
    await flush();
    expect(getPresence).not.toHaveBeenCalled();
    expect(onResume).not.toHaveBeenCalled();
    expect(resumed).not.toHaveBeenCalled();
  });

  it('N: stale marker, an item exists on the server (added on another device) -> cleared, not forced', async () => {
    getPresence.mockResolvedValue({ ...EMPTY, appointment: true });
    renderHook(() => useFirstRunResume(base()));
    await waitFor(() => expect(readFirstRunRequired()).toBeNull());
    expect(onResume).not.toHaveBeenCalled();
  });

  it('N: a FAILED read does not force, keeps the marker and is not retried (no loop)', async () => {
    getPresence.mockRejectedValue(new Error('offline'));
    const { rerender } = renderHook((p: FirstRunResumeInput) => useFirstRunResume(p), { initialProps: base() });
    await flush();
    rerender({ ...base(), timezone: 'Europe/Madrid' });
    await flush();
    expect(getPresence).toHaveBeenCalledTimes(1);
    expect(onResume).not.toHaveBeenCalled();
    expect(readFirstRunRequired()).toBe('c1');
  });

  it('N: a malformed answer is unknown, not empty', async () => {
    getPresence.mockResolvedValue({});
    renderHook(() => useFirstRunResume(base()));
    await flush();
    expect(onResume).not.toHaveBeenCalled();
    expect(readFirstRunRequired()).toBe('c1');
  });
});


describe('derived path RETIRED in 1.4.6: no local marker never forces (another device, the app, a cleared browser)', () => {
  const NEW = '2026-11-29T10:00:00Z';
  const derived = (over: Partial<FirstRunResumeInput> = {}): FirstRunResumeInput => ({ ...base(), circleCreatedAt: NEW, ...over });
  beforeEach(() => window.localStorage.clear());

  it('N (1.4.6, server-derived path retired): owner + only owned circle + empty + created after the cutoff, NO marker -> never forced, no read', async () => {
    renderHook(() => useFirstRunResume(derived()));
    await flush();
    await flush();
    expect(onResume).not.toHaveBeenCalled();
    expect(readFirstRunRequired()).toBeNull();
    expect(getCirclesMock).not.toHaveBeenCalled();
    expect(getPresence).not.toHaveBeenCalled();
  });

  it('P: marker AND derived condition both true -> ONE resume, source reload, no list read needed', async () => {
    markFirstRunRequired('c1');
    renderHook(() => useFirstRunResume(derived()));
    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    await flush();
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(resumed).toHaveBeenCalledTimes(1);
    expect(resumed).toHaveBeenCalledWith('c1', 'reload');
    expect(getCirclesMock).not.toHaveBeenCalled();
  });

  const negatives: Array<[string, Partial<FirstRunResumeInput>, () => void]> = [
    ['created BEFORE the cutoff (a legacy empty circle)', { circleCreatedAt: '2026-11-27T23:59:59Z' }, () => undefined],
    ['created_at missing', { circleCreatedAt: undefined }, () => undefined],
    ['created_at unparsable', { circleCreatedAt: 'not a date' }, () => undefined],
    ['helper / recipient / manager (not the owner)', { isOwner: false }, () => undefined],
    ['view-only', { viewOnly: true }, () => undefined],
    ['read-only', { canEdit: false }, () => undefined],
    ['the owner owns TWO circles (a second circle stays optional)', {}, () => getCirclesMock.mockResolvedValue([{ id: 'c1', role: 'owner' }, { id: 'c2', role: 'owner' }])],
    ['the circle list read fails', {}, () => getCirclesMock.mockRejectedValue(new Error('offline'))],
    ['an item exists', {}, () => getPresence.mockResolvedValue({ ...EMPTY, task: true })],
    ['the presence read fails', {}, () => getPresence.mockRejectedValue(new Error('offline'))],
    ['the presence answer is malformed', {}, () => getPresence.mockResolvedValue({})],
  ];
  it.each(negatives)('N: %s', async (_n, over, setup) => {
    setup();
    renderHook(() => useFirstRunResume(derived(over)));
    await flush();
    await flush();
    expect(onResume).not.toHaveBeenCalled();
    expect(resumed).not.toHaveBeenCalled();
    expect(readFirstRunRequired()).toBeNull();
  });

  it('N: a legacy circle makes no network read at all', async () => {
    renderHook(() => useFirstRunResume(derived({ circleCreatedAt: '2020-01-01T00:00:00Z' })));
    await flush();
    expect(getCirclesMock).not.toHaveBeenCalled();
    expect(getPresence).not.toHaveBeenCalled();
  });
});
