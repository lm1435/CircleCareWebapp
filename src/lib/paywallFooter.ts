/**
 * 1.4.6 (owner 12-05, docs/mocks-146/android/04): the paywall footer is pinned only while its MEASURED height is at
 * most this share of the window; otherwise it flows at the end of the content. Same rule and number as mobile's
 * PlanSelectionScreen (FOOTER_PIN_MAX_SHARE). An unmeasured footer (0) counts as pinnable.
 */
export const FOOTER_PIN_MAX_SHARE = 0.35;

/** The warm onboarding paywall's footer also holds the two priced plans (mobile WARM_FOOTER_PIN_MAX_SHARE). */
export const WARM_FOOTER_PIN_MAX_SHARE = 0.5;

export function footerFitsPinned(
  footerHeight: number,
  windowHeight: number,
  maxShare: number = FOOTER_PIN_MAX_SHARE
): boolean {
  if (windowHeight <= 0) return true;
  return footerHeight <= windowHeight * maxShare;
}
