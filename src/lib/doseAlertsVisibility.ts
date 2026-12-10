import type { DoseAlertsState } from '@/api/doseAlerts';

/**
 * The banner shows only while a pause is UNANSWERED. `answer` is per pause (the server resets it when
 * a new pause starts): Not now (keep_paused) and routine_changed hide it for the rest of that pause on
 * every device; a new pause brings it back. Client-only (1.4.6; mobile twin).
 */
export function doseAlertsNoticeVisible(state: DoseAlertsState): boolean {
  return state.paused === true && state.answer === null;
}
