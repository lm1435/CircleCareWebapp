/**
 * BRAND 2026-12-02: "Caring together" / "Care for them together."
 * Every "no one carries it alone" framing is retired, in every locale.
 *
 * Twin of mobile/src/__tests__/i18n/noAloneFraming.test.ts (same patterns, same controls).
 * Source scan over every locale bundle plus the document meta descriptions
 * (index.html and scripts/localeDocs), so the phrase cannot come back through
 * a translation or the share card.
 *
 * The patterns match the FRAMING (carry / bear / nobody ... alone), not the
 * word: "lecture seule", "Seul le propriétaire", "Solo este día", "yours
 * alone" are ordinary uses and must keep passing (negative controls below).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const I18N_DIR = join(HERE, '..');
const WEB_ROOT = join(HERE, '..', '..', '..');

const RETIRED_ALONE_FRAMING: Array<[string, RegExp]> = [
  ['en: carry / bear / do it alone', /\b(carr(?:y|ies|ying)|bear(?:s|ing)?|shoulder(?:s|ing)?|fac(?:e|es|ing)|do(?:es|ing)?|go(?:es|ing)? through)\b[^.!?]{0,40}\balone\b/i],
  ["en: no one / never / don't ... alone", /\b(no one|nobody|never|don['’]t|not)\b[^.!?]{0,60}\balone\b/i],
  ['es: llevar / cargar ... solo', /\b(llev(?:e|es|ar|arlo)|cargu(?:e|es)|cargar)\b[^.!?]{0,30}\bsol[oa]s?\b/i],
  ['fr: porter ... seul', /\bport\w*\b[^.!?]{0,30}\bseule?s?\b/i],
  ['de: allein tragen / daran denken', /\ballein\w*\b[^.!?]{0,30}(trag\w*|trägt|denken|stemm\w*|schulter\w*)/i],
  ['de: niemand / nicht ... allein', /\b(niemand|nicht)\b[^.!?]{0,60}\ballein/i],
  ['it: da solo', /\bda sol[oaie]\b/i],
  ['pt: sozinho', /\bsozinh[oa]s?\b/i],
];

type Bundle = Record<string, unknown>;
function flatten(bundle: Bundle, prefix: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(bundle)) {
    const dotted = `${prefix}.${key}`;
    if (value && typeof value === 'object') out.push(...flatten(value as Bundle, dotted));
    else if (typeof value === 'string') out.push([dotted, value]);
  }
  return out;
}

const localeDirs = readdirSync(I18N_DIR).filter(
  (d) => !d.startsWith('_') && d !== 'format' && statSync(join(I18N_DIR, d)).isDirectory()
);
const ALL: Array<[string, string]> = localeDirs.flatMap((locale) =>
  readdirSync(join(I18N_DIR, locale))
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) =>
      flatten(JSON.parse(readFileSync(join(I18N_DIR, locale, f), 'utf8')) as Bundle, `${locale}/${f.replace(/\.json$/, '')}`)
    )
);

const metaSources: Array<[string, string]> = [
  ['index.html', readFileSync(join(WEB_ROOT, 'index.html'), 'utf8')],
  ['scripts/localeHtml.mjs', readFileSync(join(WEB_ROOT, 'scripts', 'localeHtml.mjs'), 'utf8')],
  ...readdirSync(join(WEB_ROOT, 'scripts', 'localeDocs')).map(
    (f): [string, string] => [`scripts/localeDocs/${f}`, readFileSync(join(WEB_ROOT, 'scripts', 'localeDocs', f), 'utf8')]
  ),
];

const hits = (text: string): string[] => RETIRED_ALONE_FRAMING.filter(([, re]) => re.test(text)).map(([label]) => label);
const member = (locale: string, key: string): string | undefined =>
  (JSON.parse(readFileSync(join(I18N_DIR, locale, 'members.json'), 'utf8')) as { list: Record<string, string> }).list[key];

describe('web: the "alone" framing is retired (negative)', () => {
  it('scans a real set of locales', () => {
    expect(localeDirs).toEqual(expect.arrayContaining(['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-PT']));
    expect(ALL.length).toBeGreaterThan(1000);
  });

  it('no locale string carries it', () => {
    expect(ALL.filter(([, value]) => hits(value).length > 0).map(([key]) => key)).toEqual([]);
  });

  it('no document meta description carries it (index.html, localeHtml, localeDocs)', () => {
    const bad = metaSources.flatMap(([file, text]) =>
      text.split('\n').filter((line) => hits(line).length > 0).map((line) => `${file}: ${line.trim()}`)
    );
    expect(bad).toEqual([]);
  });

  it.each([
    'so no one carries it alone.',
    "so you don't carry it alone.",
    'para que nadie lo lleve solo.',
    'Para que nadie cargue con todo solo.',
    'pour que personne ne porte tout seul.',
    'pour ne pas tout porter seul.',
    'damit niemand alles allein tragen muss.',
    'damit niemand sie allein trägt.',
    'damit Sie nicht alles allein tragen.',
    'sodass niemand allein daran denken muss.',
    'così nessuno porta il peso da solo.',
    'para que ninguém carregue isso sozinho.',
  ])('the scanner catches the retired sentence %s', (sentence) => {
    expect(hits(sentence)).not.toEqual([]);
  });

  it.each([
    'Quiet hours are yours alone.',
    'Votre accès est en lecture seule.',
    'Seul le propriétaire du cercle peut retirer cette personne.',
    'Vous seul pouvez modifier les paramètres du cercle.',
    'Toute personne ayant ce lien peut rejoindre une seule fois.',
    'Solo este día. No se repite con el turno.',
    'Acceso de solo lectura',
    'Solo per questo giorno. La data viene dal turno.',
    'Hai accesso in sola lettura, quindi non puoi registrare dosi.',
    'Nur Sie können die Einstellungen ändern.',
    'Só o proprietário do círculo pode remover esta pessoa.',
    'No pudimos conectar: editar antes de que cargue podría sobrescribir datos guardados.',
  ])('an ordinary use stays allowed: %s', (sentence) => {
    expect(hits(sentence)).toEqual([]);
  });
});

// 1.4.6: the solo-owner card became the shared Start here block (common:startHere.team.body).
const teamBody = (locale: string): string | undefined => {
  try {
    return (JSON.parse(readFileSync(join(I18N_DIR, locale, 'common.json'), 'utf8')) as {
      startHere?: { team?: { body?: string } };
    }).startHere?.team?.body;
  } catch {
    return undefined;
  }
};

describe('web: the new wording is in place (positive)', () => {
  it('EN and ES solo-owner body are the approved Start here sentences; the self-care one stays', () => {
    expect(teamBody('en')).toBe(
      "Family, a friend or a paid caregiver. They see {{name}}'s meds and get a reminder if a dose isn't marked as taken."
    );
    expect(teamBody('es')).toBe(
      'Un familiar, un amigo o un cuidador pagado. Ven los medicamentos de {{name}} y reciben un aviso si una dosis no se marca como tomada.'
    );
    expect(member('en', 'soloBodySelfCare')).toBe(
      'Invite a family member or caregiver to help. Share tasks, appointments, and updates with the people who care about you.'
    );
    expect(member('es', 'soloBodySelfCare')).toBe(
      'Invita a un familiar o cuidador para que te ayude. Comparte tareas, citas y novedades con las personas que te cuidan.'
    );
  });

  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'])(
    '%s: the body names the care recipient, the self-care one does not',
    (locale) => {
      expect(teamBody(locale)).toContain('{{name}}');
      expect(member(locale, 'soloBodySelfCare')).toBeTruthy();
      expect(member(locale, 'soloBodySelfCare')).not.toContain('{{');
    }
  );

  it('the EN meta description ends on the headline, three times in index.html', () => {
    const html = metaSources[0]![1];
    expect(html.match(/and who's doing what\. Care for them together\."/g)).toHaveLength(3);
  });

  it('DE onboarding step matches the EN meaning ("the one who remembers")', () => {
    const de = JSON.parse(readFileSync(join(I18N_DIR, 'de', 'common.json'), 'utf8')) as Bundle;
    expect(flatten(de, 'de/common').map(([, v]) => v)).toContain(
      'Alle erhalten die Erinnerung, sodass niemand derjenige sein muss, der daran denkt.'
    );
  });
});
