import { createCircle, getCircles, type Circle, type CreateCircleRequest } from '@/api/circles';
import { createEvent } from '@/api/calendarEvents';
import { newIdempotencyKey } from '@/lib/idempotentWrite';
import { writeFirstMedNote } from '@/lib/firstMedNote';
import { peekFirstRunDraft, updateFirstRunDraft, type FirstRunItemDraft } from '@/lib/firstRunDraft';
import { bodyAt, effectiveSendDate, localDateIn, requestCount } from '@/lib/firstRunItem';

/**
 * The automatic first-circle create (first run v2, plan.md "Double taps and retries").
 *
 * It is fired by the app, not a button, so it can run twice: a double mount (StrictMode, a remount
 * on a query refetch), a retry after a timeout whose first request DID land, a second tab. Two
 * guards, client side:
 *
 *  1. ONE IN-FLIGHT PROMISE per page: a second call while the first is pending gets the SAME
 *     promise, so one POST is sent.
 *  2. GET /circles FIRST (kept as a fallback beside the server's idempotent create): an owner who
 *     already has a circle (the earlier request landed) gets that circle back, and nothing is created.
 *  3. The draft's `createKey` as `Idempotency-Key` (backend/src/routes/circles.ts): a second tab or a
 *     retry whose first request landed after the GET still gets the SAME circle from the server.
 */
let inflight: Promise<{ circle: Circle; existed: boolean }> | null = null;

export function createFirstCircleOnce(
  payload: CreateCircleRequest,
  idempotencyKey?: string
): Promise<{ circle: Circle; existed: boolean }> {
  if (inflight) return inflight;
  inflight = (async () => {
    const existing = await getCircles();
    const owned = existing.find((c) => c.role === 'owner');
    if (owned) return { circle: owned, existed: true };
    // 3. The server dedupes too (deployed 1.4.3): the same key returns the same circle.
    const circle = await createCircle(payload, idempotencyKey ? { idempotencyKey } : {});
    return { circle, existed: false };
  })();
  // Released once settled, so a FAILED attempt can be retried ("Try again").
  inflight.then(
    () => {
      inflight = null;
    },
    () => {
      inflight = null;
    }
  );
  return inflight;
}

/** A create that landed but whose `circleId` write did not (a reload in between) is still this run's: mobile twin. */
export const ADOPT_SKEW_MS = 5 * 60 * 1000;

/**
 * THIS RUN'S circle, found without its id (mobile `services/firstRunCircle.ts` adoptable()): the account's ONLY
 * circle, owned, created no earlier than the draft's last write (less a 5 min clock skew). Anything else is an
 * existing account's circle and the answers are not added to it.
 */
export function adoptableFirstRunCircle(
  circles: readonly Circle[],
  draft: { savedAt: number }
): Circle | null {
  if (circles.length !== 1) return null;
  const only = circles[0];
  if (!only || only.role !== 'owner') return null;
  const created = Date.parse(only.created_at);
  if (!Number.isFinite(created) || created < draft.savedAt - ADOPT_SKEW_MS) return null;
  return only;
}

/** Tests only. */
export function resetFirstCircleCreateForTests(): void {
  inflight = null;
}

/**
 * 1.4.6: SEND THE FIRST ITEM after the circle exists. One request per stored key, in order, resuming at
 * `sentCount` (a reload, a Retry or a second tab never sends a request twice: the same key and the same body, so
 * the server replays its first answer). Progress is written after EVERY success, and the draft is only deleted by
 * the caller once this resolves. Single-flight per page, like the circle create.
 *
 * A FIRST MEDICATION whose time today has passed is started tomorrow by the server. Today then needs the "Already
 * given today? Mark it" note, as the Add form writes it (mobile twin: services/firstRunItemSender).
 */
function noteRolledStart(
  circleId: string,
  item: FirstRunItemDraft,
  event: { id: string; scheduled_date?: string | null; scheduled_time?: string | null },
  today: string
): void {
  if (item.type !== 'medication' || item.repeat === 'as_needed' || item.times.length === 0) return;
  const startDate = event.scheduled_date?.slice(0, 10);
  // Only a start the SERVER moved: a date the person picked for later is not a passed dose.
  if (!startDate || item.date > today || startDate <= today) return;
  // A weekly series whose chosen days do not include today had no dose today: nothing to mark.
  if (item.repeat === 'days_of_week' && item.days?.length) {
    const [y, m, d] = today.split('-').map(Number);
    if (!item.days.includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay())) return;
  }
  const time = event.scheduled_time ?? item.times[0];
  writeFirstMedNote(circleId, {
    eventId: event.id,
    name: item.title.trim(),
    dosage: item.dosage?.trim() ?? '',
    time: time.length === 5 ? `${time}:00` : time,
    day: today,
    startDate,
    marked: false,
  });
}
let sendInflight: Promise<{ sent: number; itemType: FirstRunItemDraft['type'] | null }> | null = null;

export function sendFirstRunItems(
  circleId: string,
  today: string = localDateIn()
): Promise<{ sent: number; itemType: FirstRunItemDraft['type'] | null }> {
  if (sendInflight) return sendInflight;
  sendInflight = (async () => {
    let draft = peekFirstRunDraft();
    if (!draft || !draft.item) return { sent: 0, itemType: null };
    const item = draft.item;
    const total = requestCount(item);
    // Freeze the day (and bind the circle) BEFORE the first request: every retry builds the same body.
    if (!draft.sendDate || draft.circleId !== circleId) {
      draft = updateFirstRunDraft({
        sendDate: draft.sendDate ?? effectiveSendDate(item, today),
        circleId,
      });
    }
    const keys = [...draft.itemKeys];
    while (keys.length < total) keys.push(newIdempotencyKey());
    if (keys.length !== draft.itemKeys.length) draft = updateFirstRunDraft({ itemKeys: keys });
    for (let i = draft.sentCount; i < total; i += 1) {
      const body = bodyAt(item, draft.sendDate as string, i, draft.primaryEventId);
      const created = await createEvent(circleId, body, { idempotencyKey: keys[i] });
      // Before the count is stored: a reload in between replays this request and writes the same note again.
      if (i === 0) noteRolledStart(circleId, item, created, today);
      draft = updateFirstRunDraft({
        sentCount: i + 1,
        ...(i === 0 ? { primaryEventId: created.id } : {}),
      });
    }
    return { sent: total, itemType: item.type };
  })();
  sendInflight.then(
    () => {
      sendInflight = null;
    },
    () => {
      sendInflight = null;
    }
  );
  return sendInflight;
}

/** Tests only. */
export function resetFirstRunSendForTests(): void {
  sendInflight = null;
}
