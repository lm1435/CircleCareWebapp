/**
 * Character limits for a calendar EVENT's free-text fields. One place so the forms, the Zod checks and the
 * tests agree. They are the database / backend `calendarEvents` limits (owner decision 2026-12-03: "all limits
 * should be the DB limits", no separate medication caps) and match the calendar import limits.
 * Keep in sync with mobile/src/constants/eventFieldLimits.ts.
 */
export const EVENT_FIELD_LIMITS = {
  title: 250,
  description: 2000,
  location: 500,
} as const;

/** The medication-only fields (backend routes/calendarEvents.ts). Title and instructions use EVENT_FIELD_LIMITS. */
export const MEDICATION_FIELD_LIMITS = {
  name: 150,
  dosage: 100,
  asNeededReason: 100,
  prescriberName: 100,
  pharmacyName: 100,
  pharmacyPhone: 20,
  rxNumber: 30,
} as const;
