/** The cared-for person's name for empty-state copy: recipient_name, else the circle name (mirrors mobile useRecipientName). */
export function recipientNameOf(
  circle: { recipient_name?: string | null; name?: string | null } | null | undefined,
): string {
  return circle?.recipient_name?.trim() || circle?.name?.trim() || '';
}
