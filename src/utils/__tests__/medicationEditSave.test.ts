import { describe, expect, it, vi } from 'vitest';
import { runEditSave, type EditSaveDeps, type EditSavePlan } from '../medicationEditSave';
import { scheduleChangeOf } from '../medicationScheduleChange';
import type { CalendarEvent } from '@/api/calendarEvents';

/** 1.4.6 H20: the save order S8. Same cases on web. */
const change = scheduleChangeOf(
  { id: 'main', event_type: 'medication', scheduled_date: '2026-12-01', recurrence_rule: 'daily' } as CalendarEvent,
  { recurrence_rule: 'every_other_day', recurrence_end_date: '2027-03-31' }
)!;

function setup(over: Partial<EditSavePlan> = {}, fail: Record<string, unknown[]> = {}) {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const failures = { ...fail };
  const next = (name: string) => {
    calls.push(name);
    const queue = failures[name];
    if (queue && queue.length > 0) throw queue.shift();
  };
  const plan: EditSavePlan = {
    circleId: 'c',
    openedRootId: 'main',
    reactivate: [{ rootId: 'old', clock: '21:00', patch: { medication_dosage: '5 mg' } }],
    discontinue: [{ rootId: 'noon', clock: '12:00' }],
    create: ['09:00'],
    schedule: { change, scope: 'link', stayingIds: ['evening'] },
    others: [{ rootId: 'evening', clock: '18:00', patch: { title: 'Advil' }, photo: null }],
    addedPhoto: true,
    photoChanged: false,
    ...over,
  };
  const deps: EditSaveDeps = {
    setStatus: async (id, stop) => next(`${stop ? 'stop' : 'start'}:${id}`),
    createTime: async (clock) => {
      next(`create:${clock}`);
      return { id: `new-${clock}` };
    },
    findLiveTime: async (clock) => {
      calls.push(`find:${clock}`);
      return null;
    },
    patchEvent: async (id, patch) => next(`patch:${id}:${Object.keys(patch).join(',')}`),
    patchOpened: async () => next('patch:main'),
    schedule: async (body) => {
      next('schedule');
      bodies.push(body);
      return { anchor_date: '2026-12-03', changed: ['main'], unchanged: [], first_day: { main: '2026-12-03' }, removed_doses: [] };
    },
    uploadPhoto: async (id) => next(`photo:${id}`),
    removePhoto: async (id) => next(`unphoto:${id}`),
    photoToAdded: async (id) => next(`added-photo:${id}`),
  };
  return { plan, deps, calls, bodies };
}
const never = { onFail: async () => false };

describe('runEditSave: the order', () => {
  it('P: reactivate, discontinue, add, ONE schedule request with the expected ids, then details, then the added photo', async () => {
    const { plan, deps, calls, bodies } = setup();
    const result = await runEditSave(plan, deps, never);
    expect(calls).toEqual([
      'start:old',
      'stop:noon',
      'create:09:00',
      'schedule',
      'patch:main',
      'patch:evening:title',
      'patch:old:medication_dosage',
      'added-photo:new-09:00',
    ]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      scope: 'link',
      recurrence_rule: 'every_other_day',
      recurrence_end_date: '2027-03-31',
      expected_root_ids: ['evening', 'main', 'new-09:00', 'old'],
    });
    expect(result).toMatchObject({ completed: true, stoppedAt: null, discontinued: 1, added: 2, reactivated: 1 });
    expect(result.answer?.changed).toEqual(['main']);
  });
  it('P: "Only" names the opened time alone', async () => {
    const { plan, deps, bodies } = setup({ schedule: { change, scope: 'only', stayingIds: [] }, others: [] });
    await runEditSave(plan, deps, never);
    expect(bodies[0]).toMatchObject({ scope: 'only', expected_root_ids: ['main'] });
  });
  it('N: with no schedule change there is no schedule request, and nothing else is skipped', async () => {
    const { plan, deps, calls } = setup({ schedule: null });
    const result = await runEditSave(plan, deps, never);
    expect(calls).not.toContain('schedule');
    expect(result.completed).toBe(true);
    expect(result.answer).toBeNull();
  });
  it('N: an added time without a medication photo gets none, and a re-added time only when the photo changed', async () => {
    const none = setup({ addedPhoto: false });
    await runEditSave(none.plan, none.deps, never);
    expect(none.calls.some((c) => c.startsWith('added-photo'))).toBe(false);
    const changed = setup({ photoChanged: true });
    await runEditSave(changed.plan, changed.deps, never);
    expect(changed.calls.filter((c) => c.startsWith('added-photo')).sort()).toEqual(['added-photo:new-09:00', 'added-photo:old']);
  });
  it('P: removing the photo only touches the rows named, never another time', async () => {
    const { plan, deps, calls } = setup({
      others: [
        { rootId: 'evening', clock: '18:00', patch: null, photo: 'remove' },
        { rootId: 'noon2', clock: '13:00', patch: null, photo: null },
      ],
      addedPhoto: false,
    });
    await runEditSave(plan, deps, never);
    expect(calls.filter((c) => c.startsWith('unphoto'))).toEqual(['unphoto:evening']);
  });
});

describe('runEditSave: failures', () => {
  it('N: a failed schedule request sends no later step, and Retry does not repeat the earlier ones', async () => {
    const busy = { error: { code: 'SERVICE_UNAVAILABLE' } };
    const { plan, deps, calls, bodies } = setup({}, { schedule: [busy] });
    const onFail = vi.fn().mockResolvedValueOnce(true);
    const result = await runEditSave(plan, deps, { onFail });
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail.mock.calls[0][0]).toBe('schedule');
    // Earlier steps ran once; the schedule ran twice (the retry); the later steps ran once, after it.
    expect(calls.filter((c) => c === 'start:old')).toHaveLength(1);
    expect(calls.filter((c) => c === 'stop:noon')).toHaveLength(1);
    expect(calls.filter((c) => c === 'create:09:00')).toHaveLength(1);
    expect(calls.filter((c) => c === 'schedule')).toHaveLength(2);
    expect(calls.indexOf('patch:main')).toBeGreaterThan(calls.lastIndexOf('schedule'));
    // The same request object (its Idempotency-Key follows the retry).
    expect(result.completed).toBe(true);
    expect(bodies).toHaveLength(1);
  });
  it('N: Cancel on a failed schedule stops the order: no details, no photo', async () => {
    const { plan, deps, calls } = setup({}, { schedule: [{ error: { code: 'SCHEDULE_CHANGES_OFF' } }] });
    const result = await runEditSave(plan, deps, never);
    expect(result).toMatchObject({ completed: false, stoppedAt: 'schedule', scheduleFailure: 'retry' });
    expect(calls).not.toContain('patch:main');
    expect(calls.some((c) => c.startsWith('added-photo') || c.startsWith('patch:'))).toBe(false);
  });
  it('N: LINK_CHANGED saves nothing more and is not offered a Retry', async () => {
    const { plan, deps, calls } = setup({}, { schedule: [{ error: { code: 'LINK_CHANGED' } }] });
    const onFail = vi.fn();
    const result = await runEditSave(plan, deps, { onFail });
    expect(onFail).not.toHaveBeenCalled();
    expect(result).toMatchObject({ completed: false, stoppedAt: 'schedule', scheduleFailure: 'link_changed' });
    expect(calls.some((c) => c.startsWith('patch:'))).toBe(false);
  });
  it('N: a failed discontinue stops before any add or schedule, and its Retry sends only that one', async () => {
    const { plan, deps, calls } = setup({ discontinue: [{ rootId: 'noon', clock: '12:00' }, { rootId: 'late', clock: '23:00' }] }, { 'stop:noon': [new Error('x')] });
    const onFail = vi.fn().mockResolvedValueOnce(false);
    const result = await runEditSave(plan, deps, { onFail });
    expect(onFail).toHaveBeenCalledWith('discontinue', ['12:00'], expect.anything());
    expect(result.stoppedAt).toBe('discontinue');
    expect(calls).toEqual(['start:old', 'stop:noon', 'stop:late']);
    const again = setup({ discontinue: [{ rootId: 'noon', clock: '12:00' }, { rootId: 'late', clock: '23:00' }] }, { 'stop:noon': [new Error('x')] });
    await runEditSave(again.plan, again.deps, { onFail: vi.fn().mockResolvedValueOnce(true) });
    expect(again.calls.filter((c) => c === 'stop:late')).toHaveLength(1);
    expect(again.calls.filter((c) => c === 'stop:noon')).toHaveLength(2);
  });
  it('N: a retried create looks for the row a lost answer may have saved', async () => {
    const { plan, deps, calls } = setup({ reactivate: [], discontinue: [], schedule: null, others: [], addedPhoto: false }, { 'create:09:00': [new Error('lost')] });
    await runEditSave(plan, deps, { onFail: vi.fn().mockResolvedValueOnce(true) });
    expect(calls).toEqual(['create:09:00', 'find:09:00', 'create:09:00', 'patch:main']);
  });
  it('N: a refused repeat (invalid, not recurring) stops without asking to retry', async () => {
    const { plan, deps } = setup({}, { schedule: [{ error: { code: 'INVALID_RECURRENCE' } }] });
    const onFail = vi.fn();
    const result = await runEditSave(plan, deps, { onFail });
    expect(onFail).not.toHaveBeenCalled();
    expect(result.scheduleFailure).toBe('invalid');
  });
});
