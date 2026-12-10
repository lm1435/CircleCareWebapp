/**
 * The 1.4.6 first run's answers, kept until the account exists and everything is sent (contract decision 5).
 *
 * Who they care for (wording only), their first name, what they need first and the first item are typed BEFORE
 * the account. Apple and Google sign-in is a full-page redirect, so memory would lose them: they live in
 * sessionStorage under `cc.firstRun.draft` (one tab, gone when the tab closes). Owner OK 12-05.
 *
 * Deleted: after every item request succeeded, on sign-out (authStore.clearLocalSession), on the invite path, when
 * the account already has a circle (with the "was not added" message), when it belongs to another account
 * (`bindFirstRunDraft`), and when it is older than 7 days (read as absent and removed).
 *
 * Idempotency: `createKey` (POST /circles) and `itemKeys` (POST /events, one per request) are minted WITH the
 * answers, so a retry, a reload or a second tab sends the same keys; the request bodies are rebuilt
 * deterministically from this record (lib/firstRunItem), so the same key never travels with another body.
 *
 * Mobile twin: services/firstRunDraft (memory + SecureStore `circlecare.first_run_draft`).
 */

export type FirstRunRelationship = 'parent' | 'partner' | 'child' | 'someone' | 'self';
export type FirstRunNeed = 'medication' | 'appointment' | 'task';
/**
 * The medication's "When?": Every day / Every week / When needed, or under Custom… (mobile parity, five):
 * Once, Every other day, Some days (`days_of_week`), Monthly, Yearly.
 */
export type FirstRunMedRepeat =
  | 'daily'
  | 'weekly'
  | 'days_of_week'
  | 'as_needed'
  | 'once'
  | 'every_other_day'
  | 'monthly'
  | 'yearly';

export interface FirstRunReminderFlags {
  notifications_enabled: boolean;
  reminder_at_due: boolean;
  reminder_24h: boolean;
  reminder_1h: boolean;
  reminder_30m: boolean;
  reminder_15m: boolean;
}

export interface FirstRunItemDraft {
  type: FirstRunNeed;
  /** Medication name, appointment or task title (trimmed). */
  title: string;
  /** Medication only. */
  dosage?: string;
  /** Medication only. */
  repeat?: FirstRunMedRepeat;
  /** Medication with repeat `days_of_week` (0=Sun..6=Sat). */
  days?: number[];
  /** Medication "Repeats until" (YYYY-MM-DD) or null for Never. */
  endDate?: string | null;
  /** Medication "When needed": what it is for (optional). */
  asNeededReason?: string;
  /** YYYY-MM-DD: medication Starts, appointment / task Day. */
  date: string;
  /** HH:MM. Medication: one or more (none when as needed). Appointment: one. Task: none (Any time) or one. */
  times: string[];
  reminders: FirstRunReminderFlags;
}

export interface FirstRunDraft {
  v: 2;
  relationship: FirstRunRelationship | null;
  /** Trimmed first name, or null for "It's for me". */
  recipientName: string | null;
  isSelfCare: boolean;
  /** "When was Rosa born?" (naive YYYY-MM-DD); absent = skipped, or a draft from before the page existed. */
  recipientDob?: string;
  /**
   * "Where does Rosa live?": an IANA zone picked under "Somewhere else". ABSENT = automatic (the browser's zone was
   * kept, or the draft is from before the page existed): the create then sends no `timezone` key (lib/firstRunTimezone).
   */
  timezone?: string;
  need: FirstRunNeed | null;
  item: FirstRunItemDraft | null;
  itemSkipped: boolean;
  savedAt: number;
  /** Idempotency-Key for the automatic POST /circles. */
  createKey: string;
  /** One Idempotency-Key per item request (the primary first, then each extra dose time). */
  itemKeys: string[];
  /** The item's day frozen at the first send (rolled to today when it had passed), so retries are byte-stable. */
  sendDate?: string;
  /** Set once POST /circles answered: a reload resumes sending instead of treating the circle as an old one. */
  circleId?: string;
  /** The created medication's first row (extra dose times point at it). */
  primaryEventId?: string;
  /** How many item requests have succeeded. */
  sentCount: number;
  /** The account this draft was bound to at sign-in. */
  userId?: string;
}

export const CREATE_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;
export const FIRST_RUN_DRAFT_KEY = 'cc.firstRun.draft';
/** Same as mobile: an answer older than this is stale and dropped on read. */
export const FIRST_RUN_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const FIRST_RUN_STARTED_KEY = 'cc.firstRun.started';

function newKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function read(): FirstRunDraft | null {
  try {
    const raw = window.sessionStorage.getItem(FIRST_RUN_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FirstRunDraft> | null;
    if (
      !parsed ||
      parsed.v !== 2 ||
      typeof parsed.savedAt !== 'number' ||
      typeof parsed.createKey !== 'string' ||
      !CREATE_KEY_RE.test(parsed.createKey)
    ) {
      window.sessionStorage.removeItem(FIRST_RUN_DRAFT_KEY);
      return null;
    }
    return {
      relationship: null,
      recipientName: null,
      isSelfCare: false,
      need: null,
      item: null,
      itemSkipped: false,
      itemKeys: [],
      sentCount: 0,
      ...parsed,
    } as FirstRunDraft;
  } catch {
    return null;
  }
}

function write(draft: FirstRunDraft): void {
  try {
    window.sessionStorage.setItem(FIRST_RUN_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage blocked: the answers are lost on a reload or a provider redirect; nothing else breaks.
  }
}

function emptyDraft(now: number): FirstRunDraft {
  return {
    v: 2,
    relationship: null,
    recipientName: null,
    isSelfCare: false,
    need: null,
    item: null,
    itemSkipped: false,
    savedAt: now,
    createKey: newKey(),
    itemKeys: [],
    sentCount: 0,
  };
}

/** The draft, or null when there is none, it is malformed, or it is older than 7 days (then it is also deleted). */
export function peekFirstRunDraft(now: number = Date.now()): FirstRunDraft | null {
  const draft = read();
  if (!draft) return null;
  if (now - draft.savedAt > FIRST_RUN_DRAFT_TTL_MS) {
    clearFirstRunDraft();
    return null;
  }
  return draft;
}

/** Merge a change into the draft (creating it), refreshing `savedAt`. */
export function updateFirstRunDraft(
  patch: Partial<Omit<FirstRunDraft, 'v' | 'createKey' | 'savedAt'>>,
  now: number = Date.now()
): FirstRunDraft {
  const current = peekFirstRunDraft(now) ?? emptyDraft(now);
  const next: FirstRunDraft = { ...current, ...patch, savedAt: now };
  write(next);
  markFirstRunStarted();
  return next;
}

/**
 * "Who are you caring for?" and their first name. A changed answer is a different circle: it gets a new create key.
 * An empty or whitespace name is never stored.
 */
export function setFirstRunDraft(
  answer:
    | { recipientName: string; isSelfCare: false; relationship?: FirstRunRelationship | null }
    | { recipientName: null; isSelfCare: true; relationship?: FirstRunRelationship | null },
  now: number = Date.now()
): void {
  const name = answer.isSelfCare ? null : answer.recipientName.trim();
  if (!answer.isSelfCare && !name) return;
  const current = peekFirstRunDraft(now);
  const changed = !current || current.recipientName !== name || current.isSelfCare !== answer.isSelfCare;
  const base = current ?? emptyDraft(now);
  const relationship = answer.relationship ?? (answer.isSelfCare ? 'self' : base.relationship);
  // The birthday belongs to the person: it carries only while the "who" answer is the same.
  const samePerson = base.isSelfCare === answer.isSelfCare && base.relationship === relationship;
  write({
    ...base,
    recipientName: name,
    isSelfCare: answer.isSelfCare,
    relationship,
    recipientDob: samePerson ? base.recipientDob : undefined,
    // Where they live belongs to the person too (and never to a self-care circle).
    timezone: samePerson && !answer.isSelfCare ? base.timezone : undefined,
    createKey: changed && current ? newKey() : base.createKey,
    savedAt: now,
  });
  markFirstRunStarted();
}

/**
 * The first item (or Skip for now). New idempotency keys every time the item changes: one per request it will
 * take (a medication sends one request per time; when needed and the other types send one).
 */
export function setFirstRunItem(item: FirstRunItemDraft | null, now: number = Date.now()): FirstRunDraft {
  const requests = item ? Math.max(1, item.type === 'medication' ? item.times.length : 1) : 0;
  return updateFirstRunDraft(
    {
      item,
      itemSkipped: item === null,
      itemKeys: Array.from({ length: requests }, () => newKey()),
      sendDate: undefined,
      primaryEventId: undefined,
      sentCount: 0,
    },
    now
  );
}

/** Read once and delete. */
export function takeFirstRunDraft(now: number = Date.now()): FirstRunDraft | null {
  const current = peekFirstRunDraft(now);
  clearFirstRunDraft();
  return current;
}

export function clearFirstRunDraft(): void {
  try {
    window.sessionStorage.removeItem(FIRST_RUN_DRAFT_KEY);
  } catch {
    // ignore
  }
}

/**
 * Sign-in: a draft typed in this tab belongs to the account that signs in next. One already bound to ANOTHER
 * account (a shared browser) is never sent: it is deleted.
 */
export function bindFirstRunDraft(userId: string): void {
  const current = read();
  if (!current) return;
  if (current.userId && current.userId !== userId) {
    clearFirstRunDraft();
    return;
  }
  if (!current.userId) write({ ...current, userId });
}

export function markFirstRunStarted(): void {
  try {
    window.sessionStorage.setItem(FIRST_RUN_STARTED_KEY, '1');
  } catch {
    // Storage blocked: the person lands on the empty state instead; nothing is lost.
  }
}

export function isFirstRunStarted(): boolean {
  try {
    return window.sessionStorage.getItem(FIRST_RUN_STARTED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Everything about a first run in progress: sign-out, an invite path, an existing circle, all sent. */
export function clearFirstRun(): void {
  clearFirstRunDraft();
  try {
    window.sessionStorage.removeItem(FIRST_RUN_STARTED_KEY);
  } catch {
    // ignore
  }
}
