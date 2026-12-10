import * as HD from './hard-export-dataset.mjs';
import type { ExpectedAdherence } from './hard-export-dataset.mjs';

// The Doses taken section of the unified "Report for the doctor" (build 15, src/pdf/shared/healthSummaryTemplate.ts)
// replaced the old adherence report's six tiles, per-clock-time table and short-days table with a five-cell stat row
// (Scheduled / Taken / Taken late / Not marked / Skipped), a By medication table that now carries Scheduled and
// Taken %, and a By time of day table (Morning / Midday / Evening / Bedtime). The shared checkAdherenceText in
// hard-export-dataset.mjs is a byte-for-byte copy of mobile's canonical file (guarded by a drift test), so the web's
// new-layout check lives here instead of editing it.
const esc = (s: string): string => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rate = (taken: number, total: number): number => (total > 0 ? Math.round((taken / total) * 100) : 0);

type Lang = 'en' | 'es';
const TILES: Record<Lang, string[]> = {
  en: ['Scheduled', 'Taken', 'Taken late', 'Not marked', 'Skipped'],
  es: ['Programadas', 'Tomados', 'Tomados tarde', 'Sin marcar', 'Omitidos'],
};
const PARTS_BY_LANG: Record<Lang, Record<string, string>> = {
  en: { morning: 'Morning', midday: 'Midday', evening: 'Evening', bedtime: 'Bedtime' },
  es: { morning: 'Mañana', midday: 'Mediodía', evening: 'Tarde', bedtime: 'Al acostarse' },
};
const RANGE_WORD: Record<Lang, string> = { en: 'to', es: 'al' };
const TRENDS: Record<Lang, string> = { en: 'Improving|Declining|Stable', es: 'Mejorando|Empeorando|Estable' };
const sentenceFor = (lang: Lang, s: ExpectedAdherence['summary']): string =>
  lang === 'es'
    ? `tomó ${s.taken} de ${s.total} dosis programadas \\(${s.rate}%\\)\\. ${s.taken_late} ${s.taken_late === 1 ? 'se tomó' : 'se tomaron'} tarde\\. ${s.not_marked} ${s.not_marked === 1 ? 'no fue marcada' : 'no fueron marcadas'}`
    : `took ${s.taken} of ${s.total} scheduled doses \\(${s.rate}%\\)\\. ${s.taken_late} ${s.taken_late === 1 ? 'was' : 'were'} taken late\\. ${s.not_marked} ${s.not_marked === 1 ? 'was' : 'were'} not marked`;

/** src/pdf/shared/dayParts.ts: Morning 5-10, Midday 11-15, Evening 16-20, Bedtime 21-4. */
export function dayPartOfHour(hour: number): 'morning' | 'midday' | 'evening' | 'bedtime' {
  if (hour >= 5 && hour <= 10) return 'morning';
  if (hour >= 11 && hour <= 15) return 'midday';
  if (hour >= 16 && hour <= 20) return 'evening';
  return 'bedtime';
}

/** Problems (empty = pass) between the printed report text and the expected figures. */
export function checkDosesSectionText(text: string, exp: ExpectedAdherence, opts: { lang?: Lang; recipientName?: string } = {}): string[] {
  const lang: Lang = opts.lang ?? 'en';
  const PARTS = PARTS_BY_LANG[lang];
  const t = HD.norm(text);
  const problems: string[] = [];
  const s = exp.summary;
  if (opts.recipientName && !t.toLowerCase().includes(opts.recipientName.toLowerCase())) problems.push(`recipient name "${opts.recipientName}" missing`);

  const sentence = new RegExp(sentenceFor(lang, s), 'i');
  if (!sentence.test(t)) problems.push('summary sentence missing or wrong');

  const statRe = new RegExp(TILES[lang].map((l) => `${esc(l)}\\s+(\\d+)`).join('\\s+'), 'i');
  const stats = t.match(statRe)?.slice(1).map(Number) ?? null;
  const wantStats = [s.total, s.taken, s.taken_late, s.not_marked, s.skipped];
  if (!stats || stats.join(',') !== wantStats.join(',')) problems.push(`stat row: want ${wantStats.join(',')}, got ${stats ? stats.join(',') : '(unreadable)'}`);

  // The year is printed once, on the end date, when both share it ("Nov 24 to Nov 30, 2026").
  const sameYear = exp.start_date.slice(0, 4) === exp.end_date.slice(0, 4);
  const range = new RegExp(
    `${HD.datePattern(exp.start_date, lang, sameYear ? { year: false } : undefined)}\\s+${RANGE_WORD[lang]}\\s+${HD.datePattern(exp.end_date, lang)}`,
    'i'
  );
  if (!range.test(t)) problems.push(`period ${exp.start_date}..${exp.end_date} not printed as a range`);

  if (exp.trendAvailable === false && new RegExp(`\\b(?:${TRENDS[lang]})\\b`, 'i').test(t)) {
    problems.push('trend printed although nothing was due in one half of the window');
  }

  // 1.4.5 (medication identity = the link, 6f1a79b7): a medication taken at two times is two schedules, and the
  // By medication table prints one row per schedule, telling them apart by time: "Metformin (8:00 AM)  500mg ...".
  // The truth is per name + dose, so the printed rows (suffix optional) are summed and compared to it; the rate is
  // re-derived from the summed counts. One row (no suffix) is the plain case.
  for (const m of exp.byMedication || []) {
    const row = new RegExp(`${esc(m.name)}(?: \\([^)]*\\))?\\s+${esc(m.dosage)}\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)%`, 'gi');
    const rows = [...t.matchAll(row)].map((r) => r.slice(1, 6).map(Number));
    const sum = rows.reduce((acc, r) => acc.map((v, i) => v + r[i]), [0, 0, 0, 0, 0]);
    const got = rows.length ? [sum[0], sum[1], sum[2], sum[3], rate(sum[1], sum[0])] : null;
    const want = [m.total, m.taken, m.not_marked, m.skipped, m.rate].join(',');
    if (!got || got.join(',') !== want) problems.push(`by-medication ${m.name} ${m.dosage}: want ${want}, got ${got ? got.join(',') : '(no row)'}`);
  }

  // By time of day: the seeded per-clock-time truth rolled up into the four parts.
  const parts = new Map<string, { total: number; taken: number; not_marked: number; skipped: number }>();
  for (const b of exp.bySlot || []) {
    const key = dayPartOfHour(Number(b.time.split(':')[0]));
    const p = parts.get(key) ?? { total: 0, taken: 0, not_marked: 0, skipped: 0 };
    p.total += b.total;
    p.taken += b.taken;
    p.not_marked += b.not_marked;
    p.skipped += b.skipped;
    parts.set(key, p);
  }
  for (const [key, p] of parts) {
    const label = PARTS[key];
    const got = t.match(new RegExp(`${esc(label)}[^%]*?\\s(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)%`, 'i'));
    const want = [p.total, p.taken, p.not_marked, p.skipped, rate(p.taken, p.total)].join(',');
    if (!got || got.slice(1).join(',') !== want) problems.push(`time of day ${label}: want ${want}, got ${got ? got.slice(1).join(',') : '(no row)'}`);
  }
  // (Only when the truth carries per-slot figures: the row-cap fixture has none.)
  for (const key of exp.bySlot?.length ? Object.keys(PARTS) : []) {
    if (!parts.has(key) && new RegExp(`\\b${esc(PARTS[key])}\\d`, 'i').test(t)) problems.push(`time of day ${PARTS[key]} printed although nothing was scheduled then`);
  }
  return problems;
}

const CURRENT_HEADING: Record<Lang, string> = { en: 'Current medications', es: 'Medicamentos actuales' };
const STOPPED_PREFIX: Record<Lang, string> = { en: 'Recently stopped:', es: 'Suspendidos recientemente:' };
const STOPPED_WORD: Record<Lang, string> = { en: 'stopped', es: 'suspendido el' };
const MED_ALLERGY_LABEL: Record<Lang, string> = { en: 'Medication:', es: 'Medicamentos:' };

/**
 * Health summary (the unified report's About + Current medications sections) against `expectedCareSummary`.
 * Replaces checkCareSummaryText for the web: there is no separate "Recently stopped medications" table any more,
 * the stopped medications are one "Recently stopped: <name dose>, stopped <day>; ..." line (newest first) under
 * the Current medications table, and the allergies are a bar ("Medication: ...  Other: ...").
 */
export function checkHealthSummaryText(
  text: string,
  exp: ReturnType<typeof HD.expectedCareSummary>,
  opts: { lang?: Lang; recipientName?: string } = {}
): string[] {
  const lang: Lang = opts.lang ?? 'en';
  const t = HD.norm(text).toLowerCase();
  const lc = (v: string): string => String(v).toLowerCase();
  const problems: string[] = [];
  if (opts.recipientName && !t.includes(lc(opts.recipientName))) problems.push(`recipient name "${opts.recipientName}" missing`);
  const iCur = t.indexOf(lc(CURRENT_HEADING[lang]));
  const iStop = t.indexOf(lc(STOPPED_PREFIX[lang]));
  if (iCur < 0) problems.push(`"${CURRENT_HEADING[lang]}" section missing`);
  if (exp.stopped.length && iStop < 0) problems.push(`"${STOPPED_PREFIX[lang]}" line missing`);
  const current = iCur >= 0 ? t.slice(iCur, iStop > iCur ? iStop : iCur + 600) : '';
  const stoppedPart = iStop >= 0 ? t.slice(iStop, iStop + 900) : '';
  for (const g of exp.current) {
    const at = current.indexOf(lc(g.name));
    if (at < 0) {
      problems.push(`current medication ${g.name} missing`);
      continue;
    }
    const row = current.slice(at, at + 160);
    if (!row.includes(lc(g.dosage))) problems.push(`current ${g.name}: dosage ${g.dosage} missing`);
    for (const time of g.times) {
      if (!new RegExp(HD.timePattern(time), 'i').test(row)) problems.push(`current ${g.name}: time ${time} missing in "${row.slice(0, 120)}"`);
    }
    if (stoppedPart.includes(lc(g.name))) problems.push(`active ${g.name} also listed as stopped`);
  }
  // Each stopped item runs from its name to the next item's name (or 120 chars), so a neighbour's date can never
  // satisfy this item. Order = newest stop first.
  const at = exp.stopped.map((x) => stoppedPart.indexOf(lc(x.name)));
  for (const [i, x] of exp.stopped.entries()) {
    if (current.includes(lc(x.name))) problems.push(`stopped ${x.name} listed as CURRENT`);
    if (at[i] < 0) {
      problems.push(`stopped medication ${x.name} missing`);
      continue;
    }
    const next = at.filter((p) => p > at[i]).sort((a, b) => a - b)[0];
    const item = stoppedPart.slice(at[i], next ?? at[i] + 120);
    if (!item.includes(lc(x.dosage))) problems.push(`stopped ${x.name}: dosage missing`);
    if (!item.includes(lc(STOPPED_WORD[lang]))) problems.push(`stopped ${x.name}: "${STOPPED_WORD[lang]}" missing in "${item.slice(0, 100)}"`);
    if (!new RegExp(HD.datePattern(x.stoppedDay, lang, { year: false }), 'i').test(item)) problems.push(`stopped ${x.name}: stop day ${x.stoppedDay} not printed in "${item.slice(0, 100)}"`);
    if (i > 0 && at[i - 1] >= 0 && at[i] < at[i - 1]) problems.push(`stopped ${x.name} printed before a newer stop (${exp.stopped[i - 1].name})`);
  }
  for (const name of exp.deleted || []) if (t.includes(lc(name))) problems.push(`deleted medication ${name} must not be printed anywhere`);
  for (const name of exp.absent) if (current.includes(lc(name))) problems.push(`ended ${name} listed as CURRENT`);
  for (const a of exp.medicationAllergies) if (!t.includes(lc(a))) problems.push(`medication allergy ${a} missing`);
  for (const a of exp.otherAllergies) if (!t.includes(lc(a))) problems.push(`allergy ${a} missing`);
  if (exp.medicationAllergies.length && !t.includes(lc(MED_ALLERGY_LABEL[lang]))) problems.push(`"${MED_ALLERGY_LABEL[lang]}" label missing`);
  for (const c of exp.conditions) if (!t.includes(lc(c))) problems.push(`condition ${c} missing`);
  for (const bad of exp.mustNotContain) if (t.includes(lc(bad))) problems.push(`must not print "${bad}"`);
  return problems;
}
