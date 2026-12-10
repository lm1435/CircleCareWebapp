import { describe, expect, it } from 'vitest';
import { doseAlertsNoticeVisible } from '../doseAlertsVisibility';

const PAUSED = { paused: true, paused_since: '2026-12-01T17:00:00.000Z', answer: null, can_answer: true } as const;

describe('doseAlertsNoticeVisible (banner shows only while a pause is unanswered)', () => {
  it('P paused with no answer is visible, view-only too', () => {
    expect(doseAlertsNoticeVisible({ ...PAUSED })).toBe(true);
    expect(doseAlertsNoticeVisible({ ...PAUSED, can_answer: false })).toBe(true);
  });
  it('N not paused is hidden', () => {
    expect(doseAlertsNoticeVisible({ paused: false, paused_since: null, answer: null, can_answer: true })).toBe(false);
  });
  it.each(['keep_paused', 'routine_changed'] as const)('N answered (%s) is hidden', (answer) => {
    expect(doseAlertsNoticeVisible({ ...PAUSED, answer })).toBe(false);
  });
  it('P a new pause (fresh paused_since, answer reset) is visible again', () => {
    expect(doseAlertsNoticeVisible({ ...PAUSED, paused_since: '2027-01-20T17:00:00.000Z' })).toBe(true);
  });
});
