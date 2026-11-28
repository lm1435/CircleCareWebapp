import { describe, expect, it } from 'vitest';
import { detectDevice } from '../deviceKind';

// Real user-agent strings. The detector is the gate for "app first": a wrong phone verdict steers a desktop
// visitor away from the web flow, a wrong desktop verdict hides the app step from a phone. Unsure = desktop.
const UA = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  // iPadOS 13+ default ("Request Desktop Website"): the UA says Macintosh, only the touch points tell.
  ipadAsMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  androidPhone:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0',
  windowsPhone:
    'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/52.0.2743.116 Mobile Safari/537.36 Edge/15.15254',
  genericMobile: 'Mozilla/5.0 (Mobile; rv:48.0) Gecko/48.0 Firefox/48.0',
};

describe('detectDevice', () => {
  it('POSITIVE: iPhone is a phone on ios; iPad is a tablet on ios', () => {
    expect(detectDevice({ userAgent: UA.iphone, maxTouchPoints: 5 })).toEqual({ kind: 'phone', platform: 'ios' });
    expect(detectDevice({ userAgent: UA.ipad, maxTouchPoints: 5 })).toEqual({ kind: 'tablet', platform: 'ios' });
  });

  it('POSITIVE: iPadOS asking for the desktop site (Macintosh UA + touch) is a tablet on ios', () => {
    expect(detectDevice({ userAgent: UA.ipadAsMac, maxTouchPoints: 5 })).toEqual({ kind: 'tablet', platform: 'ios' });
  });

  it('NEGATIVE: a real Mac (no touch points) stays desktop', () => {
    expect(detectDevice({ userAgent: UA.macSafari, maxTouchPoints: 0 })).toEqual({ kind: 'desktop', platform: 'desktop' });
  });

  it('POSITIVE: Android with "Mobile" is a phone, without it a tablet', () => {
    expect(detectDevice({ userAgent: UA.androidPhone, maxTouchPoints: 5 })).toEqual({ kind: 'phone', platform: 'android' });
    expect(detectDevice({ userAgent: UA.androidTablet, maxTouchPoints: 5 })).toEqual({ kind: 'tablet', platform: 'android' });
  });

  it('NEGATIVE: a touchscreen Windows laptop is desktop (touch alone never makes a phone)', () => {
    expect(detectDevice({ userAgent: UA.windowsChrome, maxTouchPoints: 10 })).toEqual({ kind: 'desktop', platform: 'desktop' });
    expect(detectDevice({ userAgent: UA.linuxFirefox, maxTouchPoints: 0 }).kind).toBe('desktop');
  });

  it('POSITIVE: other mobile browsers are phones on an unknown platform', () => {
    expect(detectDevice({ userAgent: UA.genericMobile })).toEqual({ kind: 'phone', platform: 'unknown' });
    expect(detectDevice({ userAgent: UA.windowsPhone }).kind).toBe('phone');
  });

  it('NEGATIVE: when unsure (no user agent, nothing to read) the answer is desktop', () => {
    expect(detectDevice({})).toEqual({ kind: 'desktop', platform: 'desktop' });
    expect(detectDevice({ userAgent: '', maxTouchPoints: 5 })).toEqual({ kind: 'desktop', platform: 'desktop' });
    expect(detectDevice({ userAgent: null, maxTouchPoints: null })).toEqual({ kind: 'desktop', platform: 'desktop' });
  });
});
