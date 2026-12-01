/**
 * WEB ADAPTER over `src/pdf/shared/healthSummaryTemplate.ts` (the unified "Health summary").
 *
 * The document itself lives in the shared, platform-pure template that mobile owns and this app
 * mirrors. This file types the options with the WEB API shapes (which satisfy the template's
 * structural `Pdf*` types without a cast) and supplies the {@link PdfEnv} from `./pdfEnv`.
 * It wires no page: the Health summary page calls this with fetched data.
 */
import type { EmergencyInfo } from '@/api/emergencyInfo';
import type { CalendarEvent } from '@/api/calendarEvents';
import type { AdherenceReport } from '@/api/medicationConfirmations';
import type {
  HealthSummaryLastVisit,
  HealthSummarySections,
  HealthSummaryTemplateOptions,
} from './shared/healthSummaryTemplate';
import { renderHealthSummaryHtml } from './shared/healthSummaryTemplate';
import { computeAsNeededPrior, type AsNeededPrior } from './shared/asNeededPrior';
import type {
  CareSummaryCareNote,
  CareSummaryVisitNote,
  PdfMoodSummary,
  PdfVitalsSummary,
} from './shared/types';
import { getDateInTimezone } from '@/utils/timezone';
import { buildPdfEnv } from './pdfEnv';

export type { HealthSummaryLastVisit, HealthSummarySections, AsNeededPrior };

export interface WebHealthSummaryOptions {
  recipientName: string;
  /** YYYY-MM-DD or null. */
  recipientDob: string | null;
  recipientConditions: string[] | null;
  /** IANA zone of the care recipient. */
  careRecipientTimezone: string;
  /** Display name of the person generating the document ("Prepared by"). Omitted when unavailable. */
  preparedBy?: string;
  /** Which sections the user switched on. Printing also needs data: an empty section leaves no heading. */
  sections: HealthSummarySections;
  /** Period of the period-based sections (YYYY-MM-DD inclusive); defaults to the adherence report's own dates. */
  period?: { startDate: string; endDate: string } | null;
  /** About: `GET /circles/:id/emergency-info`. */
  emergencyInfo?: EmergencyInfo | null;
  /** Current medications: `selectCareSummaryMedications` output (active + recent + stopped). */
  medications?: CalendarEvent[];
  /** Strip's "Last visit" cell (newest past visit across the providers). */
  lastVisit?: HealthSummaryLastVisit | null;
  /** Doses taken + as-needed dose log: `GET /circles/:id/medications/adherence-report`. */
  report?: AdherenceReport | null;
  /** From {@link buildAsNeededPrior}. Omit for "All time": the period-before column is then left out. */
  asNeededPrior?: AsNeededPrior | null;
  /** From `loadMoodSummary` / `computeMoodSummary`. */
  moodSummary?: PdfMoodSummary;
  /** From `computeVitalsSummary`. */
  vitalsData?: PdfVitalsSummary[];
  visitNotes?: CareSummaryVisitNote[];
  careNotes?: CareSummaryCareNote[];
}

export function generateHealthSummaryHtml(options: WebHealthSummaryOptions): string {
  const shared: HealthSummaryTemplateOptions = options;
  return renderHealthSummaryHtml(shared, buildPdfEnv());
}

/**
 * The as-needed "period before" counts for the chosen period. `wide` is the report fetched with
 * `period=2N` (N = days of the chosen period); `periodStartDate` is the N-day report's `start_date`.
 * Null when the wide report does not reach back before the period (the column is then omitted).
 */
export function buildAsNeededPrior(
  wide: Pick<AdherenceReport, 'start_date' | 'as_needed'> | null | undefined,
  periodStartDate: string,
  careRecipientTimezone: string
): AsNeededPrior | null {
  return computeAsNeededPrior(wide, periodStartDate, careRecipientTimezone, getDateInTimezone);
}

/**
 * The document title the print dialog's "Save as PDF" defaults to: mobile's file name without the
 * extension, `CircleCare_Health_Summary_<Name>[_<period>]`, `period` being `7d`, `14d`, `30d`,
 * `60d`, `90d` or `all` and passed only when a period section is included. Whitespace runs become
 * single underscores and path or reserved characters are dropped.
 */
export function healthSummaryFileTitle(recipientName: string, periodSuffix?: string): string {
  const safe = recipientName.trim().replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, '_');
  return `CircleCare_Health_Summary_${safe}${periodSuffix ? `_${periodSuffix}` : ''}`;
}
