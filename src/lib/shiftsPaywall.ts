import type { NavigateFunction } from 'react-router-dom';
import { Analytics } from '@/lib/analytics';

export type ShiftsPaywallSource = 'toggle' | 'add_menu' | 'shifts_nudge' | 'today_link';

/**
 * Every locked-Shifts entry point (calendar toggle, New > Shift, the Today nudge and link) for the OWNER of a free
 * circle goes straight to the paywall (context `shifts`), which carries the shifts preview (1.4.6, owner 12-05).
 * No teaser dialog. Mobile twin: utils/shiftsPaywall.ts.
 */
export function openShiftsPaywall(navigate: NavigateFunction, source: ShiftsPaywallSource): void {
  Analytics.shiftsPaywallOpened({ source });
  navigate('/upgrade', { state: { paywallContext: 'shifts' } });
}
