import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// PARITY: the sign-up marketing consent sentence is mobile's `marketingConsent.checkbox`, in every language.
const WEB = join(__dirname, '..');
const MOBILE = join(WEB, '..', '..', '..', 'mobile', 'src', 'i18n', 'locales');
const LOCALES = ['en', 'es', 'de', 'fr', 'it', 'pt', 'pt-PT'];

function web(locale: string): string | undefined {
  return JSON.parse(readFileSync(join(WEB, locale, 'auth.json'), 'utf8')).signup?.marketing?.label;
}
function mobile(locale: string): string | undefined {
  return JSON.parse(readFileSync(join(MOBILE, `${locale}.json`), 'utf8')).marketingConsent?.checkbox;
}

describe('marketing consent copy', () => {
  it('P: English and Spanish are the owner-approved sentences', () => {
    expect(web('en')).toBe('Send me tips on using CircleCare and news about Premium.');
    expect(web('es')).toBe('Envíame consejos para usar CircleCare y novedades de Premium.');
  });
  it('P: every language has the sentence, non-empty, with no emoji and no HTML', () => {
    for (const l of LOCALES) {
      expect(web(l), l).toBeTruthy();
      expect(web(l), l).not.toMatch(/[<>]|\p{Extended_Pictographic}/u);
    }
  });
  it.skipIf(!existsSync(MOBILE))('P: each language equals mobile word for word', () => {
    for (const l of LOCALES) expect(web(l), l).toBe(mobile(l));
  });
  it('N: the languages are not all the English fallback', () => {
    const others = LOCALES.filter((l) => l !== 'en').map((l) => web(l));
    expect(others.every((v) => v === web('en'))).toBe(false);
  });
});
