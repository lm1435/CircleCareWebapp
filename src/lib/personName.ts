/**
 * A person's name from its two stored parts. A blank, null or missing part is left out entirely, so
 * the result never reads "null" / "undefined" and never carries a stray space. '' when neither part
 * exists: the caller picks the fallback (email, "System", ...).
 */
export function fullName(first: string | null | undefined, last: string | null | undefined): string {
  return [first, last]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
}
