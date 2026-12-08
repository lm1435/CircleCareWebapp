/**
 * The first run's date of birth (owner 2026-12-07): a naive `YYYY-MM-DD`, never converted between time zones.
 * Bounds match the picker: 1900-01-01 to today on this device. Mobile twin: mobile/src/utils/firstRunDob.ts.
 */
export const DOB_MIN_YMD = '1900-01-01';

export function isUsableDob(value: unknown, todayYmd: string): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return false;
  return value >= DOB_MIN_YMD && value <= todayYmd;
}
