/**
 * SHARED SOURCE — canonical copy. Mirrored byte-for-byte to webapp/src/pdf/shared/
 * by mobile/scripts/sync-pdf-shared.sh; a webapp test fails on drift. Platform-pure: no
 * imports outside this folder except `import type`. Edit HERE, then run the sync
 * script.
 */
import type { PdfAdherenceReport } from './types';
import { DAY_PART_KEYS, computeDayPartBuckets, percentOf, type DayPartKey } from './dayParts';

/**
 * The Health summary's pattern lines: FIXED RULES, nothing else (docs/plans/unified-doctor-report.md
 * section 14.4). The document is informative, never prescriptive: a line states two rates and
 * their counts so the reader can check them, and names no cause, person, medication or advice.
 *
 * Rate = taken / scheduled as a whole percent, rounded exactly like the backend (`percentOf`);
 * "taken" includes doses taken late. Every comparison uses the ROUNDED percentages, so what is
 * printed is exactly what decided it.
 *
 * Precedence R1 (time of day), R2 (weekend vs weekdays), R3 (second half vs first half). The
 * first two that fire are returned, at most two lines. Nothing runs under
 * {@link PATTERN_MIN_TOTAL_SCHEDULED} scheduled doses.
 */
export const PATTERN_MIN_TOTAL_SCHEDULED = 30;
/** A rate gap this many points or more (rounded percentages) makes R1 and R2 print. */
export const PATTERN_MIN_POINT_GAP = 15;
/** R1: a day part needs this many scheduled doses, and so must everything else together. */
export const PATTERN_MIN_BUCKET_DOSES = 10;
/** R2: the period must be at least this many days long. */
export const PATTERN_WEEKEND_MIN_PERIOD_DAYS = 14;
/** R2: weekend days with scheduled doses needed. */
export const PATTERN_WEEKEND_MIN_DAYS = 4;
/** R2: scheduled doses needed on weekend days AND on weekdays. */
export const PATTERN_WEEKEND_MIN_DOSES = 10;
/** R3: the backend's own "stable" band, in points. */
export const PATTERN_HALVES_MIN_POINTS = 5;
/** Most lines ever printed. */
export const PATTERN_MAX_LINES = 2;

interface CountedRate {
  taken: number;
  total: number;
  rate: number;
}

function counted(taken: number, total: number): CountedRate {
  return { taken, total, rate: percentOf(taken, total) };
}

export interface TimeOfDayPatternLine {
  rule: 'R1';
  part: DayPartKey;
  bucket: CountedRate;
  other: CountedRate;
}

export interface WeekendPatternLine {
  rule: 'R2';
  weekend: CountedRate;
  weekdays: CountedRate;
}

export interface HalvesPatternLine {
  rule: 'R3';
  /** Signed whole points, second half minus first half. Never 0 (the rule needs at least 5). */
  points: number;
}

export type PatternLine = TimeOfDayPatternLine | WeekendPatternLine | HalvesPatternLine;

/** The part of the report the rules read. */
export type PatternReportInput = Pick<
  PdfAdherenceReport,
  'start_date' | 'end_date' | 'summary' | 'daily_breakdown' | 'time_breakdown'
>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** YYYY-MM-DD to UTC ms by pure string maths (never a device zone); null when malformed. */
function dayMs(day: string): number | null {
  if (typeof day !== 'string' || !DATE_RE.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === day ? ms : null;
}

/** True for a Saturday or Sunday, read off the date string with UTC maths. */
export function isWeekendDate(day: string): boolean {
  const ms = dayMs(day);
  if (ms === null) return false;
  const dow = new Date(ms).getUTCDay(); // 0 Sun .. 6 Sat
  return dow === 0 || dow === 6;
}

function ruleTimeOfDay(report: PatternReportInput): TimeOfDayPatternLine | null {
  const buckets = computeDayPartBuckets(report.time_breakdown ?? []);
  const qualifying = buckets.filter((b) => b.scheduled >= PATTERN_MIN_BUCKET_DOSES);
  if (qualifying.length < 2) return null;

  const allScheduled = buckets.reduce((s, b) => s + b.scheduled, 0);
  const allTaken = buckets.reduce((s, b) => s + b.taken, 0);

  let best: { line: TimeOfDayPatternLine; gap: number } | null = null;
  // DAY_PART_KEYS order: on equal gaps the earlier part of the day wins (strict > below).
  for (const key of DAY_PART_KEYS) {
    const b = qualifying.find((q) => q.part === key);
    if (!b) continue;
    const otherScheduled = allScheduled - b.scheduled;
    const otherTaken = allTaken - b.taken;
    if (otherScheduled < PATTERN_MIN_BUCKET_DOSES) continue;
    const mine = counted(b.taken, b.scheduled);
    const other = counted(otherTaken, otherScheduled);
    const gap = Math.abs(mine.rate - other.rate);
    if (!best || gap > best.gap) {
      best = { line: { rule: 'R1', part: key, bucket: mine, other }, gap };
    }
  }
  if (!best || best.gap < PATTERN_MIN_POINT_GAP) return null;
  return best.line;
}

function ruleWeekend(report: PatternReportInput): WeekendPatternLine | null {
  const startMs = dayMs(report.start_date);
  const endMs = dayMs(report.end_date);
  if (startMs === null || endMs === null || endMs < startMs) return null;
  const periodDays = Math.round((endMs - startMs) / DAY_MS) + 1;
  if (periodDays < PATTERN_WEEKEND_MIN_PERIOD_DAYS) return null;

  let weekendTaken = 0;
  let weekendTotal = 0;
  let weekendDays = 0;
  let weekdayTaken = 0;
  let weekdayTotal = 0;
  for (const day of report.daily_breakdown ?? []) {
    if (dayMs(day.date) === null || !(day.total > 0)) continue;
    if (isWeekendDate(day.date)) {
      weekendTaken += day.taken;
      weekendTotal += day.total;
      weekendDays += 1;
    } else {
      weekdayTaken += day.taken;
      weekdayTotal += day.total;
    }
  }
  if (weekendDays < PATTERN_WEEKEND_MIN_DAYS) return null;
  if (weekendTotal < PATTERN_WEEKEND_MIN_DOSES || weekdayTotal < PATTERN_WEEKEND_MIN_DOSES) return null;

  const weekend = counted(weekendTaken, weekendTotal);
  const weekdays = counted(weekdayTaken, weekdayTotal);
  if (Math.abs(weekend.rate - weekdays.rate) < PATTERN_MIN_POINT_GAP) return null;
  return { rule: 'R2', weekend, weekdays };
}

function ruleHalves(report: PatternReportInput): HalvesPatternLine | null {
  const s = report.summary;
  if (s.trend_available === false) return null;
  const change = Number(s.trend_change);
  if (!Number.isFinite(change)) return null;
  const points = Math.round(change);
  if (Math.abs(points) < PATTERN_HALVES_MIN_POINTS) return null;
  return { rule: 'R3', points };
}

/**
 * The pattern lines to print: 0, 1 or 2 of them, in R1, R2, R3 precedence. Empty (and so no
 * line and no gap) when nothing fires or when the period has fewer than 30 scheduled doses.
 */
export function computePatternLines(report: PatternReportInput): PatternLine[] {
  if (!report?.summary || !(report.summary.total_scheduled >= PATTERN_MIN_TOTAL_SCHEDULED)) return [];
  const lines: PatternLine[] = [];
  for (const rule of [ruleTimeOfDay, ruleWeekend, ruleHalves]) {
    if (lines.length >= PATTERN_MAX_LINES) break;
    const line = rule(report);
    if (line) lines.push(line);
  }
  return lines;
}
