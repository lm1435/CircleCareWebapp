/**
 * THE WARM PHOTO SCREENS (CLAUDE.md section 6): the onboarding pages share one family photo, one warm shade and
 * white serif titles. The photo is picked once and carried from page to page (mobile `components/firstRun/warm`).
 */
export const WARM_HERO_IMAGES = ['/family-1.webp', '/family-2.webp', '/family-3.webp'] as const;

/**
 * Where each photo is anchored when a wide window crops it (owner 2026-12-07: "show the top so faces don't get cut
 * off"): the crop starts just above the tallest head, which sits at a different height in each photo. A phone-shaped
 * window crops the sides instead, so this changes nothing there.
 */
export const WARM_HERO_FOCUS = ['center 28%', 'center 40%', 'center 20%'] as const;

export function warmFocusFor(src: string): string {
  return WARM_HERO_FOCUS[Math.max(0, WARM_HERO_IMAGES.indexOf(src as (typeof WARM_HERO_IMAGES)[number]))];
}

let current: number | null = null;

/** The welcome page picks (a new one each visit); the index is returned for its description. */
export function pickWarmPhoto(): number {
  current = Math.floor(Math.random() * WARM_HERO_IMAGES.length) % WARM_HERO_IMAGES.length;
  return current;
}

/** Every later page shows the SAME photo; a visit that did not start on the welcome page picks once. */
export function currentWarmPhoto(): string {
  return WARM_HERO_IMAGES[current ?? pickWarmPhoto()];
}

/** Test hook. */
export function resetWarmPhotoForTests(): void {
  current = null;
}
