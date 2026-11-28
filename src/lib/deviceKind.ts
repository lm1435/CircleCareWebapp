/**
 * Phone, tablet or desktop, as the BROWSER says (user agent plus touch capability). Used to steer phone and tablet
 * visitors to the mobile app first (owner decision 2026-11-28). PURE, so it is unit-tested with real user-agent
 * strings.
 *
 * Rules, in order:
 *  - iPhone / iPod: phone, ios.   iPad: tablet, ios.
 *  - iPadOS 13+ in "desktop" mode reports a Macintosh user agent: a "Mac" with a multi-touch screen
 *    (`maxTouchPoints > 1`) is an iPad. A real Mac reports 0 touch points, so it stays desktop.
 *  - Android: phone when the user agent says "Mobile", tablet otherwise.
 *  - Other mobile signatures (Windows Phone, BlackBerry, Opera Mini, generic "Mobi"): phone, platform unknown.
 *  - Anything else, including a touchscreen Windows laptop or ChromeOS: desktop.
 *  - WHEN UNSURE (no user agent) the answer is desktop: the web flow is never replaced by a guess.
 */
export type DeviceKind = 'phone' | 'tablet' | 'desktop';
export type DevicePlatformGuess = 'ios' | 'android' | 'unknown' | 'desktop';

export interface DeviceInfo {
  kind: DeviceKind;
  platform: DevicePlatformGuess;
}

export interface DeviceSignals {
  userAgent?: string | null;
  maxTouchPoints?: number | null;
}

const DESKTOP: DeviceInfo = { kind: 'desktop', platform: 'desktop' };

export function detectDevice(signals: DeviceSignals): DeviceInfo {
  const ua = typeof signals.userAgent === 'string' ? signals.userAgent : '';
  if (!ua) return DESKTOP;
  const touch = typeof signals.maxTouchPoints === 'number' ? signals.maxTouchPoints : 0;

  if (/iPhone|iPod/i.test(ua)) return { kind: 'phone', platform: 'ios' };
  if (/iPad/i.test(ua)) return { kind: 'tablet', platform: 'ios' };
  if (/Macintosh/i.test(ua) && touch > 1) return { kind: 'tablet', platform: 'ios' };
  if (/Android/i.test(ua)) {
    return { kind: /Mobile/i.test(ua) ? 'phone' : 'tablet', platform: 'android' };
  }
  if (/Windows Phone|IEMobile|BlackBerry|Opera Mini|Opera Mobi|Mobi/i.test(ua)) {
    return { kind: 'phone', platform: 'unknown' };
  }
  if (/\bTablet\b|Kindle|Silk\//i.test(ua)) return { kind: 'tablet', platform: 'unknown' };
  return DESKTOP;
}

/** Read the live browser; desktop whenever `navigator` is not there. */
export function detectCurrentDevice(): DeviceInfo {
  if (typeof navigator === 'undefined') return DESKTOP;
  return detectDevice({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints });
}
