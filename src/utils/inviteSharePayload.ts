/**
 * The `navigator.share` argument for an invite link. Web twin of mobile's `buildInviteShareContent`
 * (mobile/src/utils/inviteShare.ts).
 *
 * Messages builds its rich link card only when the link arrives as its OWN share item (`url`); a link buried in
 * `text` is sent as plain text with no preview. So the link goes in `url` and the sentence goes in `text` WITHOUT
 * it (otherwise the recipient sees it twice). The recipient still gets one sentence and the link: Messages, Mail
 * and WhatsApp carry both, and Chrome on Android joins them into one message.
 *
 * The copy fallback (no share sheet) is untouched by this: it still copies the link itself.
 */
export function buildInviteSharePayload(message: string, inviteUrl: string): ShareData {
  const text = message.split(inviteUrl).join('').replace(/\s+$/, '');
  return { text, url: inviteUrl };
}
