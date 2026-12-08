/**
 * SHARED SOURCE — canonical copy. Mirrored byte-for-byte to webapp/src/pdf/shared/
 * by mobile/scripts/sync-pdf-shared.sh; a webapp test fails on drift. Platform-pure: no
 * imports outside this folder except `import type`. Edit HERE, then run the sync
 * script.
 */
import type { PdfEnv } from './env';
import type {
  CareSummaryCareNote,
  CareSummaryVisitNote,
  PdfAdherenceReport,
  PdfCalendarEvent,
  PdfCareNoteMood,
  PdfEmergencyInfo,
  PdfMoodSummary,
  PdfVitalsSummary,
} from './types';
import { PDF_PALETTE as CC } from './palette';
import { computeAge, displayValue, escapeHtml } from './pdfBranding';
import {
  formatGroupFrequency,
  formatGroupTimes,
  groupMedications,
  phoneWithCode,
  phoneWithExt,
} from './careSummaryTemplate';
import { renderVitalTrendSvg } from './vitalsTrend';
import { DAY_PART_RANGES, computeDayPartBuckets, type DayPartKey } from './dayParts';
import { computePatternLines, type PatternLine } from './patternRules';
import { asNeededKey, type AsNeededPrior } from './asNeededPrior';
import { byMedicationName, mergeByMedication, timesByMedicationGroup } from './medicationLink';

/**
 * THE HEALTH SUMMARY: one document that replaces the care summary and the adherence report.
 *
 * Informative, never prescriptive (docs/plans/unified-doctor-report.md sections 14.4 and 15):
 * facts and counts only. No advice, no verdict words, no verdict colours on rates, and never the
 * word "missed" (a dose nobody marked is "not marked"). The document never says who it is for.
 *
 * Premium gating (doses, vitals) is the SCREEN's job. This template renders what it is given.
 *
 * SECTIONS are independently switchable through {@link HealthSummarySections}. A section that is
 * off, or on with nothing to print, leaves no heading. The two exceptions are About and Current
 * medications, which are fact sections: "No known allergies recorded" and "No current
 * medications" are information a hand-off must state, so they print their own empty lines.
 *
 * PAGE 1 IS THE VISUAL REFERENCE. Every section and sub-section uses the one heading style
 * (small tracked caps with a hairline rule to its right), the one table style and the one
 * footer.
 */

/** Which sections the user switched on. Printing still requires data (see above). */
export interface HealthSummarySections {
  /** Conditions, blood type, allergies, emergency contacts, healthcare providers, insurance. */
  about: boolean;
  /** Current medications, plus recently stopped. */
  medications: boolean;
  /** Doses taken (needs `report`). Includes By medication, By time of day, As-needed medications, Day ratings. */
  doses: boolean;
  /** Vitals (needs `vitalsData`). */
  vitals: boolean;
  /** Visit notes (needs `visitNotes`). */
  visitNotes: boolean;
  /** Daily care notes (needs `careNotes`). */
  careNotes: boolean;
  /** Optional final page: the per-dose list of as-needed doses (needs `report.as_needed`). */
  asNeededLog: boolean;
}

/** The last past visit, for the glance strip's "Last visit" cell. */
export interface HealthSummaryLastVisit {
  /** YYYY-MM-DD, recipient zone (the visit's `scheduled_date`). */
  date: string;
  /** The provider's name, when known. */
  providerName?: string | null;
}

export interface HealthSummaryTemplateOptions {
  recipientName: string;
  /** YYYY-MM-DD or null. */
  recipientDob: string | null;
  recipientConditions: string[] | null;
  /** IANA zone of the care recipient: every date and time in the document is in this zone. */
  careRecipientTimezone: string;
  /** Display name of the person who generated the document. Omitted from the header and footer when absent. */
  preparedBy?: string;
  sections: HealthSummarySections;
  /**
   * The period the period-based sections cover, YYYY-MM-DD inclusive. Printed under the name only
   * when a period-based section (doses, vitals, visit notes, daily care notes) prints. Defaults to
   * `report.start_date`..`report.end_date` when omitted and `report` is given.
   */
  period?: { startDate: string; endDate: string } | null;

  // ---- About + Current medications ----
  emergencyInfo?: PdfEmergencyInfo | null;
  /** The care-summary medication list (`selectCareSummaryMedications` output: active + recent + stopped). */
  medications?: PdfCalendarEvent[];
  /** Newest past visit, for the strip. Cell omitted when absent or About is off. */
  lastVisit?: HealthSummaryLastVisit | null;

  // ---- Doses taken + As-needed dose log ----
  report?: PdfAdherenceReport | null;
  /**
   * As-needed doses in the period before, from `computeAsNeededPrior`. Absent/null (e.g. "All time")
   * omits the period-before column.
   */
  asNeededPrior?: AsNeededPrior | null;
  /** Day ratings, from `computeMoodSummary` / `loadMoodSummary`. Printed with the doses section. */
  moodSummary?: PdfMoodSummary;

  // ---- Vitals ----
  vitalsData?: PdfVitalsSummary[];

  // ---- Notes ----
  visitNotes?: CareSummaryVisitNote[];
  careNotes?: CareSummaryCareNote[];

  /**
   * Emit a CSS page-margin-box "Page N of M" (Chromium print only). DEFAULT false: iOS WebKit
   * (expo-print) and Android WebView do not support margin boxes, and nothing here may print a
   * broken "Page 0 of 0". The adapters do not turn it on.
   */
  pageNumbers?: boolean;
}

/** A report with no scheduled doses has no doses section (same rule as the History hero). */
export function hasPrintableDoses(report: PdfAdherenceReport | null | undefined): report is PdfAdherenceReport {
  return Boolean(report && report.summary && report.summary.total_scheduled > 0);
}

/** First whitespace-separated word of a name ("Margaret Alvarez" -> "Margaret"). */
function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0];
  return first || name.trim();
}

/** Spaces become non-breaking so a date never wraps in the middle. */
function nbsp(text: string): string {
  return text.replace(/ /g, ' ');
}

function fmtDay(dateStr: string, locale: string, withYear: boolean): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return d.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' as const } : {}),
    timeZone: 'UTC',
  });
}

function fmtDateOnly(now: Date, timezone: string, locale: string): string {
  return now.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric', timeZone: timezone });
}

function moodLabel(mood: PdfCareNoteMood, env: PdfEnv): string {
  switch (mood) {
    case 'great':
      return env.t('notes.moods.great');
    case 'good':
      return env.t('notes.moods.good');
    case 'okay':
      return env.t('notes.moods.okay');
    default:
      return env.t('notes.moods.tough');
  }
}

function dayPartLabel(part: DayPartKey, env: PdfEnv): string {
  switch (part) {
    case 'morning':
      return env.t('report.pdf.dayPart.morning');
    case 'midday':
      return env.t('report.pdf.dayPart.midday');
    case 'evening':
      return env.t('report.pdf.dayPart.evening');
    default:
      return env.t('report.pdf.dayPart.bedtime');
  }
}

function patternSubject(part: DayPartKey, env: PdfEnv): string {
  switch (part) {
    case 'morning':
      return env.t('report.pattern.part.morning');
    case 'midday':
      return env.t('report.pattern.part.midday');
    case 'evening':
      return env.t('report.pattern.part.evening');
    default:
      return env.t('report.pattern.part.bedtime');
  }
}

/** The plain sentence for one pattern line. Counts only; every figure is printed so it can be checked. */
export function patternLineText(line: PatternLine, env: PdfEnv): string {
  switch (line.rule) {
    case 'R1':
      return env.t('report.pattern.timeOfDay', {
        subject: patternSubject(line.part, env),
        rate: line.bucket.rate,
        taken: line.bucket.taken,
        total: line.bucket.total,
        otherRate: line.other.rate,
        otherTaken: line.other.taken,
        otherTotal: line.other.total,
      });
    case 'R2':
      return env.t('report.pattern.weekend', {
        rate: line.weekend.rate,
        taken: line.weekend.taken,
        total: line.weekend.total,
        otherRate: line.weekdays.rate,
        otherTaken: line.weekdays.taken,
        otherTotal: line.weekdays.total,
      });
    default:
      return env.t('report.pattern.halves', {
        sign: line.points > 0 ? '+' : '-',
        points: Math.abs(line.points),
      });
  }
}

/** " mmHg", " kg" after a value; a percentage takes its sign with no space ("96%"). */
function unitSuffix(unit: string): string {
  return unit === '%' ? '%' : ` ${unit}`;
}

function readingText(r: { value1: number; value2?: number | null } | undefined, fallback: number): string {
  if (r && r.value2 != null) return `${r.value1}/${r.value2}`;
  return `${r ? r.value1 : fallback}`;
}

/** The stylesheet. Self-contained on purpose: the Health summary has its own look (page 1 is the reference). */
function healthSummaryStyles(): string {
  return `
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      /* Print BACKGROUNDS: WebKit (iOS) and Chrome drop them unless told otherwise. */
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    /* iOS ignores @page and takes margins from the native print call (54pt = 0.75in); keep equal. */
    @page { size: letter; margin: 0.75in; }
    body {
      font-family: -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif;
      font-size: 11px;
      line-height: 1.45;
      color: ${CC.ink};
      font-variant-numeric: tabular-nums;
    }
    .keep-together { break-inside: avoid; page-break-inside: avoid; }
    .top { display: flex; justify-content: space-between; align-items: baseline; font-size: 9px; color: ${CC.inkMute}; gap: 16px; }
    .brand { font-size: 11px; font-weight: 700; color: ${CC.moss}; letter-spacing: 0.2px; }
    .top .when { text-align: right; }
    .name { font-size: 28px; line-height: 32px; font-weight: 700; letter-spacing: -0.6px; margin-top: 14px; overflow-wrap: anywhere; }
    .id { font-size: 12px; color: ${CC.inkSoft}; margin-top: 3px; }
    .id b { color: ${CC.ink}; font-weight: 600; }
    .id .sep { margin: 0 8px; }
    .strip { display: flex; border: 1px solid ${CC.ink}; border-radius: 4px; margin-top: 14px; break-inside: avoid; page-break-inside: avoid; }
    .strip > div { flex: 1 1 0; min-width: 0; padding: 8px 8px 8px 10px; border-left: 1px solid rgba(26,25,22,0.28); }
    .strip > div:first-child { border-left: 0; }
    .k { font-size: 7.5px; text-transform: uppercase; letter-spacing: 0.45px; color: ${CC.inkMute}; font-weight: 600; }
    .v { font-size: 19px; line-height: 23px; font-weight: 700; letter-spacing: -0.3px; margin-top: 2px; }
    .strip .v, .stats .v { height: 23px; white-space: nowrap; }
    .stats .v { height: 20px; }
    .v small { font-size: 10px; font-weight: 500; color: ${CC.inkSoft}; letter-spacing: 0; margin-left: 2px; }
    .s { font-size: 8.5px; color: ${CC.inkMute}; margin-top: 1px; overflow-wrap: anywhere; }
    /* The allergy bar is the loudest object on the page: a heavy border plus a SOLID label block, so it
       still reads in black and white (the block prints dark grey and the word ALLERGIES is white on it). */
    .allergy { display: flex; margin-top: 12px; border: 2px solid ${CC.terracotta}; border-radius: 4px; overflow: hidden; background: ${CC.terracottaSoft}; break-inside: avoid; page-break-inside: avoid; }
    .allergy .tag { background: ${CC.terracotta}; color: #fff; font-size: 8.5px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; padding: 0 12px; display: flex; align-items: center; }
    .allergy .tx { padding: 8px 12px; font-size: 12px; font-weight: 600; }
    .allergy .tx .al { font-weight: 400; color: ${CC.inkSoft}; margin-right: 2px; }
    .allergy .tx .al + .al, .allergy .tx .grp + .grp { margin-left: 14px; }
    .allergy .tx .none { font-weight: 400; color: ${CC.ink}; }
    /* ONE heading style for every section AND sub-section. */
    .h { display: flex; align-items: center; gap: 10px; margin: 20px 0 8px; font-size: 9px; letter-spacing: 1.2px; text-transform: uppercase; font-weight: 700; color: ${CC.mossInk}; break-after: avoid; page-break-after: avoid; }
    .h::after { content: ""; flex: 1; height: 1px; background: rgba(26,25,22,0.28); }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 0 22px; break-inside: avoid; page-break-inside: avoid; }
    .kv { margin-bottom: 7px; min-width: 0; }
    .kv .k { margin-bottom: 1px; }
    .kv .val { font-size: 11.5px; overflow-wrap: anywhere; }
    .kv .sub { font-size: 9.5px; color: ${CC.inkMute}; overflow-wrap: anywhere; }
    .kv .grouplabel { margin-bottom: 3px; }
    .kv.empty .val { color: ${CC.inkMute}; }
    .pill { font-size: 8px; font-weight: 700; color: ${CC.mossInk}; border: 1px solid ${CC.mossInk}; border-radius: 8px; padding: 0 4px; margin-left: 5px; letter-spacing: 0.3px; text-transform: uppercase; white-space: nowrap; }
    table { width: 100%; border-collapse: collapse; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th { font-size: 7.5px; text-transform: uppercase; letter-spacing: 0.7px; color: ${CC.inkMute}; font-weight: 600; text-align: left; padding: 0 6px 4px; border-bottom: 1px solid ${CC.ink}; }
    td { padding: 5.5px 6px; border-bottom: 1px solid rgba(26,25,22,0.12); font-size: 11px; vertical-align: top; overflow-wrap: anywhere; }
    td.n, th.n { text-align: right; }
    table.meds td:nth-child(2) { overflow-wrap: normal; word-break: normal; }
    table.meds .longdose { overflow-wrap: anywhere; }
    td .rng { display: block; font-size: 8.5px; color: ${CC.inkMute}; }
    td .rng.inline { display: inline; margin-left: 6px; }
    .note { font-size: 9.5px; color: ${CC.inkMute}; margin-top: 6px; }
    .sent { font-size: 12px; line-height: 17px; margin-bottom: 4px; }
    .pat { font-size: 11px; line-height: 15px; color: ${CC.inkSoft}; margin: 0 0 2px; }
    .pat::before { content: ""; display: inline-block; width: 3px; height: 9px; background: rgba(26,25,22,0.28); margin-right: 7px; vertical-align: -1px; }
    .stats { display: flex; border-top: 1px solid rgba(26,25,22,0.12); border-bottom: 1px solid rgba(26,25,22,0.12); margin-top: 8px; break-inside: avoid; page-break-inside: avoid; }
    .stats > div { flex: 1 1 0; min-width: 0; padding: 5px 10px; border-left: 1px solid rgba(26,25,22,0.12); }
    .stats > div:first-child { border-left: 0; padding-left: 0; }
    .stats .v { font-size: 16px; line-height: 20px; }
    .vt svg { display: block; width: 84px; height: 20px; }
    .vt td.n b { font-weight: 700; }
    .notes th:first-child, .notes td:first-child { width: 112px; }
    .notebody { white-space: pre-wrap; }
    .foot { margin-top: 28px; border-top: 1px solid rgba(26,25,22,0.28); padding-top: 6px; font-size: 8px; color: ${CC.inkMute}; break-inside: avoid; page-break-inside: avoid; }
    .foot .r1 { display: flex; justify-content: space-between; gap: 12px; }
    .foot .r2 { margin-top: 2px; color: ${CC.inkSoft}; }
    .logpage { break-before: page; page-break-before: always; }
  `;
}

/** A CSS string literal for `content:`; backslash, quote and newline escaped. */
function cssString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\A ')}"`;
}

const PAGE_TOKEN = '\u0001PAGE\u0001';
const PAGES_TOKEN = '\u0001PAGES\u0001';

/** `@page` margin box "Page N of M" (Chromium). Only emitted when options.pageNumbers is true. */
function pageNumberCss(env: PdfEnv): string {
  const text = env.t('report.pdf.pageOf', { page: PAGE_TOKEN, pages: PAGES_TOKEN });
  const parts = text.split(new RegExp(`(${PAGE_TOKEN}|${PAGES_TOKEN})`)).filter((p) => p !== '');
  const content = parts
    .map((p) => (p === PAGE_TOKEN ? 'counter(page)' : p === PAGES_TOKEN ? 'counter(pages)' : cssString(p)))
    .join(' ');
  return `@page { @bottom-right { content: ${content}; font-family: -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 8px; color: ${CC.inkMute}; vertical-align: top; padding-top: 10px; } }`;
}

export function renderHealthSummaryHtml(options: HealthSummaryTemplateOptions, env: PdfEnv): string {
  const { t, locale } = env;
  const esc = escapeHtml;
  const tz = options.careRecipientTimezone;
  const langCode = locale.split('-')[0];
  const sections = options.sections;
  const recipientName = options.recipientName;
  const first = firstName(recipientName);
  const emergencyInfo = options.emergencyInfo ?? null;

  const report = options.report ?? null;
  const dosesPrintable = sections.doses && hasPrintableDoses(report);
  const vitalsData = options.vitalsData ?? [];
  const vitalsPrintable = sections.vitals && vitalsData.length > 0;
  const visitNotes = options.visitNotes ?? [];
  const careNotes = options.careNotes ?? [];
  const visitNotesPrintable = sections.visitNotes && visitNotes.length > 0;
  const careNotesPrintable = sections.careNotes && careNotes.length > 0;

  const fmtDate = (day: string): string => nbsp(fmtDay(day, locale, true));
  const rangeText = (startDate: string, endDate: string): string => {
    const sameYear = startDate.slice(0, 4) === endDate.slice(0, 4);
    return t('medicationHistory.export.dateRange', {
      start: nbsp(fmtDay(startDate, locale, !sameYear)),
      end: nbsp(fmtDay(endDate, locale, true)),
    });
  };
  /** Same range, year only when the years differ: the as-needed column heads and the strip. */
  const shortRangeText = (startDate: string, endDate: string): string => {
    const sameYear = startDate.slice(0, 4) === endDate.slice(0, 4);
    return t('medicationHistory.export.dateRange', {
      start: nbsp(fmtDay(startDate, locale, !sameYear)),
      end: nbsp(fmtDay(endDate, locale, !sameYear)),
    });
  };
  const fmtShort = (day: string): string => nbsp(fmtDay(day, locale, false));

  // ---- Header ----
  const zone = env.getTimezoneLabel(tz, langCode);
  const dateOnly = fmtDateOnly(new Date(), tz, locale);
  const when = zone ? `${dateOnly} (${zone})` : dateOnly;
  const preparedBy = (options.preparedBy ?? '').trim();
  const preparedText = preparedBy
    ? t('report.pdf.preparedBy', { when, name: preparedBy })
    : t('report.pdf.prepared', { when });

  const periodSource =
    options.period ?? (report ? { startDate: report.start_date, endDate: report.end_date } : null);
  const periodSectionPrints = dosesPrintable || vitalsPrintable || visitNotesPrintable || careNotesPrintable;
  const periodText =
    periodSectionPrints && periodSource ? rangeText(periodSource.startDate, periodSource.endDate) : '';

  const age = options.recipientDob ? computeAge(options.recipientDob, tz, env) : null;
  const bornText =
    options.recipientDob && age != null
      ? t('report.pdf.bornAge', { dob: nbsp(fmtDay(options.recipientDob, locale, true)), age })
      : '';
  const titleText = t('report.pdf.title');
  const idLine = `${bornText ? `<span>${esc(bornText)}</span><span class="sep">|</span>` : ''}<b>${esc(titleText)}</b>${
    periodText ? ` &middot; ${esc(periodText)}` : ''
  }`;

  // ---- Medications (grouped once; the strip and the table both read it) ----
  const medicationList = options.medications ?? [];
  const medGroups = groupMedications(medicationList, env.getDateInTimezone(tz));
  const activeGroups = medGroups.filter((g) => !g.stopped);
  const stoppedGroups = medGroups.filter((g) => g.stopped);

  // ---- Glance strip: only cells that have data, only when their section prints ----
  interface Cell {
    label: string;
    /** Already-escaped HTML (a number, a date, or a number with a <small> unit). */
    valueHtml: string;
    sub?: string;
  }
  const cells: Cell[] = [];
  if (sections.medications && activeGroups.length > 0) {
    const asNeededCount = activeGroups.filter((g) => g.asNeeded).length;
    cells.push({
      label: t('report.pdf.glanceMedications'),
      valueHtml: esc(String(activeGroups.length)),
      sub: asNeededCount > 0 ? t('report.pdf.glanceAsNeeded', { count: asNeededCount }) : '',
    });
  }
  if (dosesPrintable && report) {
    cells.push({
      label: t('report.pdf.dosesTaken'),
      valueHtml: esc(`${report.summary.adherence_rate}%`),
      sub: shortRangeText(report.start_date, report.end_date),
    });
  }
  if (vitalsPrintable) {
    const dateOf = (v: PdfVitalsSummary): string =>
      v.latestAt && !Number.isNaN(new Date(v.latestAt).getTime())
        ? fmtShort(env.getDateInTimezone(tz, new Date(v.latestAt)))
        : '';
    const bp = vitalsData.find((v) => v.key === 'blood_pressure') ??
      vitalsData.find((v) => !v.key && v.latest.value2 != null);
    if (bp) {
      cells.push({
        label: t('vitals.types.blood_pressure'),
        valueHtml: esc(readingText(bp.latest, bp.latest.value1)),
        sub: [bp.latest.unit, dateOf(bp)].filter(Boolean).join(' · '),
      });
    }
    const weight = vitalsData.find((v) => v.key === 'weight');
    if (weight) {
      cells.push({
        label: t('vitals.types.weight'),
        valueHtml: `${esc(String(weight.latest.value1))}<small>${esc(weight.latest.unit)}</small>`,
        sub: dateOf(weight),
      });
    }
  }
  if (sections.about && options.lastVisit && /^\d{4}-\d{2}-\d{2}$/.test(options.lastVisit.date)) {
    cells.push({
      label: t('report.pdf.glanceLastVisit'),
      valueHtml: esc(fmtShort(options.lastVisit.date)),
      sub: (options.lastVisit.providerName ?? '').trim(),
    });
  }
  // A strip of one cell is just a number in a box: it needs two to be a glance.
  const stripHtml =
    cells.length >= 2
      ? `<div class="strip">${cells
          .map(
            (c) =>
              `<div><div class="k">${esc(c.label)}</div><div class="v">${c.valueHtml}</div>${
                c.sub ? `<div class="s">${esc(c.sub)}</div>` : ''
              }</div>`
          )
          .join('')}</div>`
      : '';

  // ---- About ----
  const withExt = (phone?: string | null, ext?: string | null, cc?: string | null) => phoneWithExt(t, phone, ext, cc);
  const primaryPill = `<span class="pill">${esc(t('careSummary.pdf.primary'))}</span>`;
  const entry = (name: string, isPrimary: boolean, subParts: string[]): string => {
    const sub = subParts.filter((p) => p && p.trim()).join(' · ');
    return `<div class="kv"><div class="val">${esc(name)}${isPrimary ? primaryPill : ''}</div>${
      sub ? `<div class="sub">${esc(sub)}</div>` : ''
    }</div>`;
  };
  const emptyEntry = (text: string): string => `<div class="kv empty"><div class="val">${esc(text)}</div></div>`;

  const contacts = emergencyInfo?.emergency_contacts ?? [];
  const contactsHtml = contacts.length
    ? contacts
        .map((c) => entry(c.name, Boolean(c.is_primary), [c.relationship, phoneWithCode(c.phone, c.country_code)]))
        .join('')
    : emptyEntry(t('careSummary.empty.noContacts'));

  const providers: { name: string; specialty?: string | null; phone: string; isPrimary: boolean }[] = [];
  if (emergencyInfo?.primary_doctor_name) {
    providers.push({
      name: emergencyInfo.primary_doctor_name,
      specialty: emergencyInfo.primary_doctor_specialty,
      phone: withExt(
        emergencyInfo.primary_doctor_phone,
        emergencyInfo.primary_doctor_phone_extension,
        emergencyInfo.primary_doctor_country_code
      ),
      isPrimary: true,
    });
  }
  for (const d of emergencyInfo?.additional_doctors ?? []) {
    providers.push({ name: d.name, specialty: d.specialty, phone: withExt(d.phone, d.phone_extension, d.country_code), isPrimary: false });
  }
  const providersHtml = providers.length
    ? providers.map((p) => entry(p.name, p.isPrimary, [p.specialty ?? '', p.phone])).join('')
    : emptyEntry(t('careSummary.empty.noDoctors'));

  const plans = emergencyInfo?.insurance_plans ?? [];
  const insuranceHtml = plans.length
    ? plans
        .map((p) => {
          const bits: string[] = [];
          const policy = displayValue(p.policy_number);
          const group = displayValue(p.group_number);
          if (policy !== '—') bits.push(`${t('careSummary.fields.policyNumber')} ${policy}`);
          if (group !== '—') bits.push(`${t('careSummary.fields.groupNumber')} ${group}`);
          const phone = withExt(p.phone, p.phone_extension, p.country_code);
          if (phone) bits.push(phone);
          const rx = [
            p.rx_bin ? `${t('careSummary.fields.rxBin')} ${p.rx_bin}` : '',
            p.rx_pcn ? `${t('careSummary.fields.rxPcn')} ${p.rx_pcn}` : '',
            p.rx_group ? `${t('careSummary.fields.rxGroup')} ${p.rx_group}` : '',
          ].filter(Boolean);
          const carrier = p.label ? `${p.carrier} (${p.label})` : p.carrier;
          const line = [carrier, ...bits].join(' \u00B7 ');
          return `<div class="kv"><div class="val">${esc(line)}</div>${
            rx.length ? `<div class="sub">${esc(rx.join(' \u00B7 '))}</div>` : ''
          }</div>`;
        })
        .join('')
    : emptyEntry(t('careSummary.empty.noInsurance'));

  const conditions = (options.recipientConditions ?? []).filter((c) => c && c.trim());
  const bloodType = (emergencyInfo?.blood_type ?? '').trim();
  const factsRow =
    conditions.length || bloodType
      ? `<div class="two">${
          conditions.length
            ? `<div class="kv"><div class="k">${esc(t('careSummary.fields.conditions'))}</div><div class="val">${esc(conditions.join(', '))}</div></div>`
            : ''
        }${
          bloodType
            ? `<div class="kv"><div class="k">${esc(t('careSummary.fields.bloodType'))}</div><div class="val">${esc(bloodType)}</div></div>`
            : ''
        }</div>`
      : '';

  const allergyParts: string[] = [];
  const medAllergies = (emergencyInfo?.medication_allergies ?? []).filter((a) => a && a.trim());
  const otherAllergies = (emergencyInfo?.allergies ?? []).filter((a) => a && a.trim());
  if (medAllergies.length) {
    allergyParts.push(
      `<span class="grp"><span class="al">${esc(t('report.pdf.allergyMedication'))}:</span> ${esc(medAllergies.join(', '))}</span>`
    );
  }
  if (otherAllergies.length) {
    allergyParts.push(
      `<span class="grp"><span class="al">${esc(t('report.pdf.allergyOther'))}:</span> ${esc(otherAllergies.join(', '))}</span>`
    );
  }
  const allergyBar = `<div class="allergy"><div class="tag">${esc(t('report.pdf.allergies'))}</div><div class="tx">${
    allergyParts.length ? allergyParts.join(' ') : `<span class="none">${esc(t('careSummary.empty.noAllergies'))}</span>`
  }</div></div>`;

  let headingId = 0;
  /** A top-level section or a sub-section: the same heading element and class either way. */
  const block = (title: string, body: string, keep: boolean, tag: 'h2' | 'h3' = 'h2'): string => {
    headingId += 1;
    const id = `hs-${headingId}`;
    return `<section aria-labelledby="${id}"${keep ? ' class="keep-together"' : ''}><${tag} class="h" id="${id}">${esc(title)}</${tag}>${body}</section>`;
  };

  const aboutHtml = sections.about
    ? `${allergyBar}${block(
        t('report.pdf.aboutHeading', { name: first }),
        `${factsRow}<div class="two"><div><div class="k grouplabel">${esc(
          t('careSummary.sections.emergencyContacts')
        )}</div>${contactsHtml}</div><div><div class="k grouplabel">${esc(
          t('careSummary.sections.healthcareProviders')
        )}</div>${providersHtml}</div></div><div class="kv" style="margin-top:1px"><div class="k grouplabel">${esc(
          t('careSummary.sections.insurance')
        )}</div>${insuranceHtml}</div>`,
        false
      )}`
    : '';

  // ---- Current medications ----
  /** A Dose cell (2nd column of every `table.meds`): whole words only. The translated headers squeezed it and the
   *  shared `overflow-wrap: anywhere` split "500mg" (es). A single token too long for any column may still break. */
  const doseCell = (dosage: string | null | undefined): string => {
    const value = displayValue(dosage);
    return value.split(/\s+/).some((word) => word.length > 14)
      ? `<span class="longdose">${esc(value)}</span>`
      : esc(value);
  };
  const medRows = activeGroups
    .map(
      (g) => `<tr><td>${esc(g.name)}</td><td>${doseCell(g.dosage)}</td><td>${esc(
        displayValue(formatGroupTimes(g, tz, env))
      )}</td><td>${esc(formatGroupFrequency(g, env))}</td></tr>`
    )
    .join('');
  /** The stop day as "Nov 12" ("Nov 12, 2025" in another year), a calendar day in the recipient's zone. */
  const todayDay = env.getDateInTimezone(tz);
  const stoppedDay = (m: PdfCalendarEvent): string => {
    const day = m.discontinued_at
      ? env.getDateInTimezone(tz, new Date(m.discontinued_at))
      : (m.recurrence_end_date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
    return nbsp(fmtDay(day, locale, day.slice(0, 4) !== todayDay.slice(0, 4)));
  };
  const stoppedItems = stoppedGroups.map((g) => {
    const label = g.dosage && displayValue(g.dosage) !== '—' ? `${g.name} ${g.dosage}` : g.name;
    const date = stoppedDay(g.firstEvent);
    return date ? t('report.pdf.stoppedItem', { name: label, date }) : label;
  });
  const medsHtml = sections.medications
    ? block(
        t('careSummary.sections.medications'),
        `<table class="meds"><thead><tr><th>${esc(t('careSummary.fields.medication'))}</th><th>${esc(
          t('careSummary.fields.dosage')
        )}</th><th>${esc(t('careSummary.fields.time'))}</th><th>${esc(
          t('careSummary.fields.frequency')
        )}</th></tr></thead><tbody>${
          medRows ||
          `<tr><td colspan="4" style="color:${CC.inkMute}">${esc(t('careSummary.empty.noMedications'))}</td></tr>`
        }</tbody></table>${
          stoppedItems.length
            ? `<div class="note">${esc(t('report.pdf.recentlyStopped', { items: stoppedItems.join('; ') }))}</div>`
            : ''
        }`,
        activeGroups.length <= 12
      )
    : '';

  // ---- Doses taken ----
  let dosesHtml = '';
  if (dosesPrintable && report) {
    const s = report.summary;
    const sentence = `${t('medicationHistory.export.summaryTaken', {
      name: first,
      count: s.taken,
      total: s.total_scheduled,
      rate: s.adherence_rate,
    })} ${t('medicationHistory.export.summaryLate', { count: s.taken_late })} ${t(
      'medicationHistory.export.summaryNotMarked',
      { count: s.not_marked }
    )}`;
    const patterns = computePatternLines(report)
      .map((l) => `<div class="pat">${esc(patternLineText(l, env))}</div>`)
      .join('');
    const stat = (label: string, value: number): string =>
      `<div><div class="k">${esc(label)}</div><div class="v">${value}</div></div>`;
    const lead = `<div class="keep-together"><div class="sent">${esc(sentence)}</div>${patterns}<div class="stats">${stat(
      t('medicationHistory.export.scheduled'),
      s.total_scheduled
    )}${stat(t('medicationHistory.export.taken'), s.taken)}${stat(
      t('medicationHistory.export.takenLate'),
      s.taken_late
    )}${stat(t('medicationHistory.export.notMarked'), s.not_marked)}${stat(
      t('medicationHistory.export.skipped'),
      s.skipped
    )}</div><div class="note" style="margin-top:4px">${esc(t('report.pdf.statNote'))}</div></div>`;

    // By medication: backend rows are per dose-time series; merge the series of ONE medication (its
    // link group, medicationLink.ts) and recompute the rate. Two medications added separately stay two
    // rows even at the same name and dose, told apart by their times (read off the medication list).
    const merged = mergeByMedication(report.by_medication ?? [], timesByMedicationGroup(medicationList));
    const byMedName = (m: (typeof merged)[number]): string =>
      byMedicationName(m, (time) => {
        const [h, min] = time.split(':').map((n) => parseInt(n, 10));
        return Number.isNaN(h) || Number.isNaN(min) ? time : env.formatTimeOfDay(h, min, tz);
      });
    const pct = (taken: number, total: number): number => (total > 0 ? Math.round((taken / total) * 100) : 0);
    const numTh = (label: string): string => `<th class="n">${esc(label)}</th>`;
    const byMedHtml = merged.length
      ? block(
          t('medicationHistory.export.byMedication'),
          `<table class="meds"><thead><tr><th>${esc(t('medicationHistory.export.medication'))}</th><th>${esc(
            t('medicationHistory.export.dosage')
          )}</th>${numTh(t('medicationHistory.export.scheduled'))}${numTh(t('medicationHistory.export.taken'))}${numTh(
            t('medicationHistory.export.notMarked')
          )}${numTh(t('medicationHistory.export.skipped'))}${numTh(t('report.pdf.takenPct'))}</tr></thead><tbody>${merged
            .map(
              (m) =>
                `<tr><td>${esc(byMedName(m))}</td><td>${doseCell(m.dosage)}</td><td class="n">${m.total}</td><td class="n">${m.taken}</td><td class="n">${m.not_marked}</td><td class="n">${m.skipped}</td><td class="n">${pct(m.taken, m.total)}%</td></tr>`
            )
            .join('')}</tbody></table>`,
          merged.length <= 12,
          'h3'
        )
      : '';

    const buckets = computeDayPartBuckets(report.time_breakdown ?? []).filter((b) => b.scheduled > 0);
    const clock = (hour: number, minute: number): string => nbsp(env.formatTimeOfDay(hour, minute, tz));
    const byPartHtml = buckets.length
      ? block(
          t('report.pdf.byTimeOfDay'),
          `<table><thead><tr><th>${esc(t('report.pdf.timeOfDay'))}</th>${numTh(
            t('medicationHistory.export.scheduled')
          )}${numTh(t('medicationHistory.export.taken'))}${numTh(t('medicationHistory.export.notMarked'))}${numTh(
            t('medicationHistory.export.skipped')
          )}${numTh(t('report.pdf.takenPct'))}</tr></thead><tbody>${buckets
            .map((b) => {
              const r = DAY_PART_RANGES[b.part];
              const range = t('medicationHistory.export.dateRange', {
                start: clock(r.startHour, 0),
                end: clock(r.endHour, r.endMinute),
              });
              return `<tr><td>${esc(dayPartLabel(b.part, env))}<span class="rng inline">${esc(range)}</span></td><td class="n">${b.scheduled}</td><td class="n">${b.taken}</td><td class="n">${b.notMarked}</td><td class="n">${b.skipped}</td><td class="n">${b.rate}%</td></tr>`;
            })
            .join('')}</tbody></table>`,
          true,
          'h3'
        )
      : '';

    // As-needed: this period and (when the caller fetched it) the period before.
    const prior = options.asNeededPrior ?? null;
    const rowsByKey = new Map<string, { name: string; dosage: string | null; current: number }>();
    for (const m of report.as_needed?.medications ?? []) {
      const given = m.doses_given > 0 ? m.doses_given : m.doses?.length ?? 0;
      if (given <= 0) continue;
      const key = asNeededKey(m.medication_name, m.medication_dosage, m.event_id);
      const row = rowsByKey.get(key);
      if (row) row.current += given;
      else rowsByKey.set(key, { name: m.medication_name, dosage: m.medication_dosage ?? null, current: given });
    }
    if (prior) {
      for (const key of Object.keys(prior.counts)) {
        if (!rowsByKey.has(key) && prior.counts[key] > 0) {
          const label = prior.labels[key];
          rowsByKey.set(key, { name: label?.name ?? '', dosage: label?.dosage ?? null, current: 0 });
        }
      }
    }
    const times = (n: number): string => t('report.pdf.times', { count: n });
    const asNeededRows = Array.from(rowsByKey.entries());
    // `report.as_needed == null` means the as-needed read failed or was never made: print NO table
    // (a prior-only row would read "0 times" from missing data).
    const asNeededHtml = report.as_needed && asNeededRows.length
      ? block(
          t('report.pdf.asNeeded'),
          `<table class="meds"><thead><tr><th>${esc(t('careSummary.fields.medication'))}</th><th>${esc(
            t('careSummary.fields.dosage')
          )}</th>${numTh(shortRangeText(report.start_date, report.end_date))}${
            prior ? numTh(shortRangeText(prior.startDate, prior.endDate)) : ''
          }</tr></thead><tbody>${asNeededRows
            .map(
              ([key, r]) =>
                `<tr><td>${esc(r.name)}</td><td>${doseCell(r.dosage)}</td><td class="n">${esc(times(r.current))}</td>${
                  prior ? `<td class="n">${esc(times(prior.counts[key] ?? 0))}</td>` : ''
                }</tr>`
            )
            .join('')}</tbody></table><div class="note">${esc(t('report.pdf.asNeededNote'))}</div>`,
          asNeededRows.length <= 12,
          'h3'
        )
      : '';

    // Day ratings (counts and dates only, never note text). Stays with the doses section.
    let moodHtml = '';
    const mood = options.moodSummary;
    if (mood) {
      const moods: PdfCareNoteMood[] = ['great', 'good', 'okay', 'tough'];
      const range = (start: string, end: string): string =>
        start === end ? fmtDate(start) : t('medicationHistory.export.dateRange', { start: fmtDate(start), end: fmtDate(end) });
      const countCells = (c: Record<PdfCareNoteMood, number>): string =>
        moods.map((m) => `<td class="n">${esc(String(c[m]))}</td>`).join('');
      const bucketRows =
        mood.buckets.length > 1
          ? mood.buckets.map((b) => `<tr><td>${esc(range(b.start, b.end))}</td>${countCells(b.counts)}</tr>`).join('')
          : '';
      const MAX_TOUGH = 31;
      const shownTough = mood.toughDays.slice(0, MAX_TOUGH);
      const hiddenTough = mood.toughDays.length - shownTough.length;
      const toughLine = shownTough.length
        ? `<div class="note">${esc(t('medicationHistory.export.moodToughDays'))}: ${esc(
            shownTough.map((d) => fmtDate(d)).join(', ')
          )}${hiddenTough > 0 ? ` ${esc(t('medicationHistory.export.moodMore', { count: hiddenTough }))}` : ''}</div>`
        : '';
      moodHtml = block(
        t('medicationHistory.export.moodTitle'),
        `<div class="note" style="margin:0 0 6px">${esc(
          t('medicationHistory.export.moodSubtitle', { notes: mood.ratedNotes, days: mood.ratedDays, total: mood.periodDays })
        )}</div><table><thead><tr><th>${esc(t('medicationHistory.export.moodPeriod'))}</th>${moods
          .map((m) => numTh(moodLabel(m, env)))
          .join('')}</tr></thead><tbody>${bucketRows}<tr><td><b>${esc(
          t('medicationHistory.export.moodTotal')
        )}</b></td>${moods.map((m) => `<td class="n"><b>${esc(String(mood.counts[m]))}</b></td>`).join('')}</tr></tbody></table>${toughLine}`,
        mood.buckets.length <= 12,
        'h3'
      );
    }

    dosesHtml = block(t('report.pdf.dosesTaken'), `${lead}${byMedHtml}${byPartHtml}${asNeededHtml}${moodHtml}`, false);
  }

  // ---- Vitals ----
  const vitalsHtml = vitalsPrintable
    ? block(
        t('report.pdf.vitals'),
        `<table class="vt"><thead><tr><th>${esc(t('medicationHistory.export.vitalType'))}</th><th class="n">${esc(
          t('medicationHistory.export.vitalLatest')
        )}</th><th class="n">${esc(t('medicationHistory.export.vitalAverage'))}</th><th class="n">${esc(
          t('report.pdf.vitalLow')
        )}</th><th class="n">${esc(t('report.pdf.vitalHigh'))}</th><th>${esc(
          t('medicationHistory.export.trend')
        )}</th></tr></thead><tbody>${vitalsData
          .map((v) => {
            const unit = unitSuffix(v.latest.unit);
            const latestDate =
              v.latestAt && !Number.isNaN(new Date(v.latestAt).getTime())
                ? fmtShort(env.getDateInTimezone(tz, new Date(v.latestAt)))
                : '';
            const avg = v.average2 != null ? `${v.average}/${v.average2}` : `${v.average}`;
            return `<tr><td>${esc(v.type)}${
              v.count != null ? `<span class="rng">${esc(t('report.pdf.readings', { count: v.count }))}</span>` : ''
            }</td><td class="n"><b>${esc(readingText(v.latest, v.latest.value1))}</b>${esc(unit)}${
              latestDate ? `<span class="rng">${esc(latestDate)}</span>` : ''
            }</td><td class="n">${esc(avg)}</td><td class="n">${esc(readingText(v.minReading, v.min))}</td><td class="n">${esc(
              readingText(v.maxReading, v.max)
            )}</td><td>${renderVitalTrendSvg(v.series)}</td></tr>`;
          })
          .join('')}</tbody></table>`,
        vitalsData.length <= 12
      )
    : '';

  // ---- Notes ----
  const noteRows = (rows: { date: string; author: string | null; html: string }[]): string =>
    rows
      .map(
        (r) =>
          `<tr><td style="white-space:nowrap">${esc(fmtDate(r.date))}${
            r.author ? `<span class="rng">${esc(r.author)}</span>` : ''
          }</td><td>${r.html}</td></tr>`
      )
      .join('');
  const notesTable = (rows: string): string =>
    `<table class="notes"><thead><tr><th>${esc(t('careSummary.fields.date'))}</th><th>${esc(
      t('careSummary.fields.note')
    )}</th></tr></thead><tbody>${rows}</tbody></table>`;
  const visitNotesHtml = visitNotesPrintable
    ? block(
        t('careSummary.sections.visitNotes'),
        notesTable(
          noteRows(
            visitNotes.map((n) => ({
              date: n.date,
              author: n.authorFirstName,
              html: `<b>${esc(n.eventTitle)}</b><br/><span class="notebody">${esc(n.body)}</span>`,
            }))
          )
        ),
        visitNotes.length <= 10
      )
    : '';
  const careNotesHtml = careNotesPrintable
    ? block(
        t('careSummary.sections.careNotes'),
        notesTable(
          noteRows(
            careNotes.map((n) => {
              const moodText = n.mood ? moodLabel(n.mood, env) : '';
              const parts = [
                moodText ? `<b>${esc(moodText)}</b>` : '',
                n.body ? `<span class="notebody">${esc(n.body)}</span>` : '',
              ].filter(Boolean);
              return { date: n.date, author: n.authorFirstName, html: parts.join('<br/>') };
            })
          )
        ),
        careNotes.length <= 10
      )
    : '';

  // ---- As-needed dose log (optional final page) ----
  const logMeds = (report?.as_needed?.medications ?? []).filter((m) => (m.doses?.length ?? 0) > 0);
  const printedBefore = Boolean(aboutHtml || medsHtml || dosesHtml || vitalsHtml || visitNotesHtml || careNotesHtml);
  const logHtml =
    sections.asNeededLog && logMeds.length > 0
      ? `<div${printedBefore ? ' class="logpage"' : ''}>${block(
          t('report.pdf.asNeededLog'),
          logMeds
            .map((m) => {
              const label = m.medication_dosage ? `${m.medication_name} (${m.medication_dosage})` : m.medication_name;
              const rows = m.doses
                .map((d) => {
                  const at = new Date(d.given_at);
                  const day = env.getDateInTimezone(tz, at);
                  return `<tr><td style="white-space:nowrap">${esc(fmtDate(day))}</td><td style="white-space:nowrap">${esc(
                    env.formatInstantTimeOfDay(at, tz)
                  )}</td><td>${esc(d.given_by_name ?? '')}</td><td>${esc(d.note ?? '')}</td></tr>`;
                })
                .join('');
              return block(
                t('medicationHistory.export.asNeededGiven', {
                  name: label,
                  count: m.doses_given > 0 ? m.doses_given : m.doses.length,
                }),
                `<table><thead><tr><th>${esc(t('medicationHistory.export.date'))}</th><th>${esc(
                  t('medicationHistory.export.time')
                )}</th><th>${esc(t('medicationHistory.export.asNeededGivenBy'))}</th><th>${esc(
                  t('medicationHistory.export.asNeededNote')
                )}</th></tr></thead><tbody>${rows}</tbody></table>`,
                m.doses.length <= 12,
                'h3'
              );
            })
            .join(''),
          false
        )}</div>`
      : '';

  // ---- Footer ----
  const footerLeft = [recipientName, titleText, preparedBy ? t('careSummary.pdf.preparedBy', { name: preparedBy }) : '']
    .filter(Boolean)
    .join(' · ');

  return `<!DOCTYPE html>
<html lang="${esc(langCode)}">
<head>
  <meta charset="utf-8" />
  <style>
    ${healthSummaryStyles()}
    ${options.pageNumbers ? pageNumberCss(env) : ''}
  </style>
</head>
<body>
  <header>
    <div class="top"><span class="brand">CircleCare</span><span class="when">${esc(preparedText)}</span></div>
    <div class="name">${esc(recipientName)}</div>
    <div class="id">${idLine}</div>
  </header>
  <main>
  ${stripHtml}
  ${aboutHtml}
  ${medsHtml}
  ${dosesHtml}
  ${vitalsHtml}
  ${visitNotesHtml}
  ${careNotesHtml}
  ${logHtml}
  </main>
  <footer class="foot">
    <div class="r1"><span>${esc(footerLeft)}</span></div>
    <div class="r2">${esc(t('report.pdf.confidential'))}</div>
  </footer>
</body>
</html>`;
}
