import { Analytics, type NavLevel } from '@/lib/analytics';

/**
 * NAVIGATION TRACKING helpers (owner 2026-11-28). The controls call these from their own click / change handlers
 * only, so nothing fires on mount, a route restore, a redirect, a deep link or programmatic navigation.
 *
 * The web's three main areas mirror mobile's bottom bar: Today, Care (Calendar, Meds, Tasks, Notes) and Health
 * (Emergency info, Documents). Everything else in the web navigation (Activity, Vitals, Care team, Settings, the
 * doctor pages) has no mobile twin and reports as `other`.
 */
export type MainDestination = 'today' | 'care' | 'health' | 'other';

const CARE = ['calendar', 'meds', 'tasks', 'notes'] as const;
const HEALTH = ['emergency', 'documents'] as const;

/** `/circles/:id/:section/...` -> section ('' for Today). */
function sectionOf(pathname: string): string {
  return pathname.split('/').filter(Boolean)[2] ?? '';
}

export function mainDestinationOf(pathname: string): MainDestination {
  const s = sectionOf(pathname);
  if (s === '') return 'today';
  if ((CARE as readonly string[]).includes(s)) return 'care';
  // A doctor's Visits & notes page (`providers`) belongs to Medical Info.
  if ((HEALTH as readonly string[]).includes(s) || s === 'providers') return 'health';
  return 'other';
}

export function careTabOf(pathname: string): string {
  const s = sectionOf(pathname);
  return (CARE as readonly string[]).includes(s) ? s : 'other';
}

export function healthTabOf(pathname: string): string {
  const s = sectionOf(pathname);
  if (s === 'providers') return 'emergency';
  return (HEALTH as readonly string[]).includes(s) ? s : 'other';
}

/** A tap on a MAIN destination (Today, Care, Health): selected from where you are, or reselected. */
export function trackMainTap(target: 'today' | 'care' | 'health', pathname: string): void {
  const current = mainDestinationOf(pathname);
  if (current === target) Analytics.navReselected({ level: 'bottom_bar', to: target });
  else Analytics.navSelected({ level: 'bottom_bar', to: target, from: current });
}

/** New and Ask open a menu / the assistant rather than a page: a selection from where you are, never a reselect. */
export function trackActionTap(target: 'new' | 'ask', pathname: string): void {
  Analytics.navSelected({ level: 'bottom_bar', to: target, from: mainDestinationOf(pathname) });
}

/**
 * A sidebar row. Today and the first jump into Care or Health are main selections; a row inside the area you are
 * already in is the sub-tab level (care_tab / health_tab); the same row again is a reselect. Rows with no mobile
 * twin (Activity, Vitals, Care team, Settings) are not main destinations and fire nothing.
 */
export function trackSidebarTap(segment: string, pathname: string): void {
  if (segment === '') return trackMainTap('today', pathname);
  const isCare = (CARE as readonly string[]).includes(segment);
  const isHealth = (HEALTH as readonly string[]).includes(segment);
  if (!isCare && !isHealth) return;
  const area = isCare ? 'care' : 'health';
  if (mainDestinationOf(pathname) !== area) return trackMainTap(area, pathname);
  const level: NavLevel = isCare ? 'care_tab' : 'health_tab';
  const from = isCare ? careTabOf(pathname) : healthTabOf(pathname);
  if (from === segment) Analytics.navReselected({ level, to: segment });
  else Analytics.navSelected({ level, to: segment, from });
}

export function trackSubTab(level: 'care_tab' | 'health_tab', to: string, pathname: string): void {
  const from = level === 'care_tab' ? careTabOf(pathname) : healthTabOf(pathname);
  Analytics.navSelected({ level, to, from });
}
