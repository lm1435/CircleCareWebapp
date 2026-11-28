// @vitest-environment node
/**
 * Design fix pass 1.4.4 (docs/plans/design-fix-pass-1-4-4.md, tables B and F2, web rows).
 *
 * P2: each relabelled web button resolves to the new EN and ES label, and every other locale has a
 *     real translation (never the English text, never empty). fr-CA / pt-PT are sparse overlays:
 *     they resolve through their base unless they override.
 * N3: the shared generic keys keep their value, so every other caller still says "Save".
 * F2: sentence case, EN only; the server-sent lookup key `activity:phrases.createdCircleFor` is untouched.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
type Json = { [k: string]: string | Json };

function load(locale: string, ns: string): Json {
  return JSON.parse(readFileSync(join(DIR, locale, `${ns}.json`), 'utf8')) as Json;
}
function get(obj: Json, path: string): string | undefined {
  let cur: string | Json | undefined = obj;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur === 'string') return undefined;
    cur = cur[part];
  }
  return typeof cur === 'string' ? cur : undefined;
}
const BASE: Record<string, string> = { 'fr-CA': 'fr', 'pt-PT': 'pt' };
/** Resolve a key the way i18next does: the locale, then its base, then English. */
function resolve(locale: string, ns: string, path: string): string | undefined {
  return get(load(locale, ns), path) ?? (BASE[locale] ? get(load(BASE[locale]!, ns), path) : undefined);
}

const LOCALES = ['en', 'es', 'de', 'fr', 'fr-CA', 'it', 'pt', 'pt-PT'];

// ns, key, EN, ES
const NEW_LABELS: [string, string, string, string][] = [
  ['emergency', 'edit.saveMedicalInfo', 'Save medical info', 'Guardar información médica'],
  ['emergency', 'edit.saveDoctor', 'Save doctor', 'Guardar doctor'],
  ['emergency', 'edit.saveContact', 'Save contact', 'Guardar contacto'],
  ['emergency', 'edit.saveInsurance', 'Save insurance', 'Guardar seguro'],
  ['emergency', 'dobPrompt.save', 'Save date of birth', 'Guardar fecha de nacimiento'],
  ['emergency', 'dobPrompt.add', 'Add date of birth', 'Agregar fecha de nacimiento'],
  ['documents', 'edit.saveDocument', 'Save document', 'Guardar documento'],
  ['notes', 'composer.saveNote', 'Save note', 'Guardar nota'],
  ['calendar', 'notes.saveNote', 'Save note', 'Guardar nota'],
  ['profile', 'account.saveName', 'Save name', 'Guardar nombre'],
  ['calendar', 'addEvent.alerts.saveAnyway', 'Save anyway', 'Guardar de todos modos'],
  ['members', 'pending.enterCode', 'Enter an invite code', 'Ingresar un código de invitación'],
];

describe('P2: new button labels, EN and ES exact', () => {
  it.each(NEW_LABELS)('%s %s', (ns, key, en, es) => {
    expect(get(load('en', ns), key)).toBe(en);
    expect(get(load('es', ns), key)).toBe(es);
  });

  it.each(NEW_LABELS)('%s %s: every locale resolves a real, non-English, non-empty value', (ns, key, en) => {
    for (const locale of LOCALES) {
      const value = resolve(locale, ns, key);
      expect(value, `${locale} ${ns}:${key}`).toBeTruthy();
      if (locale !== 'en') expect(value, `${locale} ${ns}:${key} is English`).not.toBe(en);
      expect(value, `${locale} ${ns}:${key} has an emoji or em dash`).not.toMatch(/[—\p{Extended_Pictographic}]/u);
    }
  });

  it('N: every new label names the object (none is a bare Save / Guardar / Add)', () => {
    for (const [ns, key] of NEW_LABELS) {
      expect(get(load('en', ns), key)!.split(' ').length).toBeGreaterThan(1);
    }
  });
});

describe('N3: shared generic keys keep their value', () => {
  it('common:save and the other "Save" callers still say Save / Guardar', () => {
    expect(get(load('en', 'common'), 'save')).toBe('Save');
    expect(get(load('es', 'common'), 'save')).toBe('Guardar');
    expect(get(load('en', 'emergency'), 'edit.save')).toBe('Save');
    expect(get(load('en', 'notes'), 'composer.save')).toBe('Save');
    expect(get(load('en', 'calendar'), 'notes.save')).toBe('Save');
    expect(get(load('en', 'profile'), 'account.save')).toBe('Save');
    expect(get(load('en', 'calendar'), 'addEvent.alerts.continue')).toBe('Continue');
    expect(get(load('en', 'emergency'), 'dobPrompt.addShort')).toBe('Add');
  });
});

describe('F2: sentence case (EN only)', () => {
  const CASES: [string, string, string][] = [
    ['ai', 'actions.openNotes', 'Open notes'],
    ['ai', 'actions.openActivity', 'Open activity'],
    ['ai', 'actions.openMedications', 'Open medications'],
    ['ai', 'actions.openVitals', 'Open vitals'],
    ['ai', 'actions.openDoctors', 'See doctors'],
    ['ai', 'actions.openSubscription', 'See subscription'],
    ['auth', 'callback.backToLogin', 'Back to sign in'],
    ['auth', 'forgotPassword.backToLogin', 'Back to sign in'],
    ['auth', 'resetPassword.backToLogin', 'Back to sign in'],
    ['activity', 'noActivity', 'No activity yet'],
    ['common', 'nav.emergency', 'Emergency info'],
    ['common', 'nav.settings', 'Circle settings'],
    ['emergency', 'title', 'Emergency info'],
    ['emergency', 'atAGlance.bloodType', 'Blood type'],
    ['emergency', 'medicalInfo.bloodType', 'Blood type'],
    ['emergency', 'medicalInfo.medicationAllergies', 'Medication allergies'],
    ['emergency', 'medicalInfo.otherAllergies', 'Other allergies'],
    ['emergency', 'insurance.rxGroup', 'Rx group'],
    ['emergency', 'careSummary.fields.rxGroup', 'Rx group'],
  ];
  it.each(CASES)('%s %s', (ns, key, value) => {
    expect(get(load('en', ns), key)).toBe(value);
  });

  it('N: the server-sent lookup key activity:phrases.createdCircleFor is unchanged', () => {
    expect(get(load('en', 'activity'), 'phrases.createdCircleFor')).toBe('Created Care Circle for');
  });

  it('N: other locales are untouched (still their own sentence-case text)', () => {
    expect(get(load('es', 'common'), 'nav.emergency')).not.toBe('Emergency info');
    expect(get(load('de', 'activity'), 'noActivity')).not.toBe('No activity yet');
  });
});
