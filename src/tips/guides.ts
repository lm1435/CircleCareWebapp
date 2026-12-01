/**
 * THE TIPS REGISTRY (first-time pointers). One list, copied by the web (webapp/src/tips/guides.ts):
 * guide ids, the ordered tips of each guide, the control each one points at, who may see it and its copy keys.
 *
 * COPY RULE (owner 2026-11-28): a tip names the control and says what it does. Nothing else.
 * Strings live under `tips.*` in every locale; the keys are LITERAL strings here so the translation scanner
 * (scripts/check-translations.js) can verify them.
 *
 * ORDER IS THE PRODUCT: tips run in the order listed. A tip whose target is not on screen, or whose role rule
 * fails for this viewer, is dropped and the "n of m" count adjusts; no tips left = the guide does not start
 * and is not marked.
 */
export const GUIDE_IDS = ['form_medication', 'form_appointment', 'form_task', 'today', 'care_nav'] as const;
export type GuideId = (typeof GUIDE_IDS)[number];
/**
 * The keys of the account's `tips_seen` map. `menu_bar` is no guide any more (the navigation tips are part of Today's guide), but
 * finishing or skipping Today still writes it next to `today`, so the server data stays uniform for older builds.
 */
export const SEEN_KEYS = [...GUIDE_IDS, 'menu_bar'] as const;

/** Every control a tip can point at. A screen registers the ones it owns (useTipTarget). */
export type TipTargetId =
  | 'med_name'
  | 'med_time'
  | 'appt_title'
  | 'appt_when'
  | 'task_title'
  | 'task_when'
  | 'reminders_row'
  | 'taken_button'
  | 'next_up_task'
  | 'next_up_appointment'
  | 'all_of_today'
  | 'inbox_bell'
  | 'tab_care'
  | 'tab_new'
  | 'tab_health'
  | 'tab_ask'
  | 'care_tabs'
  | 'care_scope'
  | 'care_range'
  | 'care_add'
  | 'care_back';

/** What the hosting screen knows about the viewer. A role rule names the flags it needs. */
export interface TipContext {
  /** Can add or change items in this circle (not view-only, not read-only, not frozen). */
  canEdit: boolean;
  /** Can answer a dose (Taken). */
  canConfirmDose: boolean;
  /** The circle is the viewer's own (second-person copy). */
  isSelfCare: boolean;
  /** The care recipient's name for {{name}} copy ('' when unknown). */
  name: string;
}
export type TipRule = keyof Pick<TipContext, 'canEdit' | 'canConfirmDose'>;

export interface TipDef {
  /** Stable id, also the copy-key stem: tips.<copy>.title / .body (/ .bodySelf). */
  id: string;
  target: TipTargetId;
  /** Role rules: every flag listed must be true, else the tip is skipped for this viewer. */
  requires?: readonly TipRule[];
  /** The Reminders tip: its body and button depend on the phone's notification permission. */
  reminders?: true;
  /** Copy that names the person (self-care circles read in the second person). */
  usesName?: true;
  titleKey: string;
  bodyKey: string;
  bodySelfKey?: string;
  /** Copy for the same control while the calendar is in Shifts mode (`data-tip-state="shifts"` on the target). */
  bodyShiftsKey?: string;
  /**
   * The tip is one of a run of SIBLINGS whose order teaches nothing (the navigation entries): consecutive tips with this
   * flag follow the order they are DRAWN in on this layout (`orderByLayout`), so the card walks the bar or the sidebar
   * in one direction instead of zigzagging. Never set on a sequence (a form top to bottom, Today's first action).
   */
  followsLayout?: true;
}

const remindersTip: TipDef = {
  id: 'reminders',
  target: 'reminders_row',
  reminders: true,
  titleKey: 'calendar:addEvent.reminders.section',
  bodyKey: 'tips.reminders.body',
};

export interface GuideDef {
  id: GuideId;
  tips: readonly TipDef[];
}

// Listed in the phone bar's order (Care, New, Health, Ask, left to right). WEB: the wide sidebar draws New ABOVE Care, so
// these follow the drawn order there (New, Care, Health, Ask, top to bottom): `followsLayout`.
const NAV_TIPS: TipDef[] = [
  { id: 'tab_care', target: 'tab_care', followsLayout: true, titleKey: 'tips.tabCare.title', bodyKey: 'tips.tabCare.body' },
  { id: 'tab_new', target: 'tab_new', followsLayout: true, requires: ['canEdit'], titleKey: 'tips.tabNew.title', bodyKey: 'tips.tabNew.body' },
  { id: 'tab_health', target: 'tab_health', followsLayout: true, titleKey: 'tips.tabHealth.title', bodyKey: 'tips.tabHealth.body' },
  {
    id: 'tab_ask',
    target: 'tab_ask',
    followsLayout: true,
    usesName: true,
    titleKey: 'tips.tabAsk.title',
    bodyKey: 'tips.tabAsk.body',
    bodySelfKey: 'tips.tabAsk.bodySelf',
  },
];

export const GUIDES: Record<GuideId, GuideDef> = {
  form_medication: {
    id: 'form_medication',
    tips: [
      { id: 'med_name', target: 'med_name', titleKey: 'calendar:addEvent.fields.medicationName', bodyKey: 'tips.medName.body' },
      { id: 'med_time', target: 'med_time', titleKey: 'calendar:addEvent.simple.whatTime', bodyKey: 'tips.medTime.body' },
      remindersTip,
    ],
  },
  form_appointment: {
    id: 'form_appointment',
    tips: [
      { id: 'appt_title', target: 'appt_title', titleKey: 'calendar:addEvent.fields.title', bodyKey: 'tips.apptTitle.body' },
      { id: 'appt_when', target: 'appt_when', titleKey: 'calendar:addEvent.simple.when', bodyKey: 'tips.apptWhen.body' },
      remindersTip,
    ],
  },
  form_task: {
    id: 'form_task',
    tips: [
      { id: 'task_title', target: 'task_title', titleKey: 'calendar:addEvent.fields.title', bodyKey: 'tips.taskTitle.body' },
      { id: 'task_when', target: 'task_when', titleKey: 'calendar:addEvent.simple.when', bodyKey: 'tips.taskWhen.body' },
      remindersTip,
    ],
  },
  // ONE continuous guide on Today (owner 2026-11-28): the first next-up action (a dose's Taken, a task's Done or an
  // appointment's open link: whichever the first row has, chosen when the guide starts), All of today, Inbox, then
  // the navigation (Care, New, Health, Ask). One counter, one Skip tips, Done on the last. Finishing or skipping
  // writes BOTH `today` and `menu_bar` (the backend ids are unchanged).
  today: {
    id: 'today',
    tips: [
      {
        id: 'taken',
        target: 'taken_button',
        requires: ['canConfirmDose'],
        usesName: true,
        titleKey: 'tips.taken.title',
        bodyKey: 'tips.taken.body',
        bodySelfKey: 'tips.taken.bodySelf',
      },
      { id: 'next_up_task', target: 'next_up_task', requires: ['canEdit'], titleKey: 'overview:today.nextUp.done', bodyKey: 'tips.taskDone.body' },
      {
        id: 'next_up_appointment',
        target: 'next_up_appointment',
        // Title = the visible label of the row's section ("Next up"); the row only opens, so the body says so (mobile keys).
        titleKey: 'overview:today.nextUp.heading',
        bodyKey: 'tips.nextUpItem.body',
      },
      { id: 'all_of_today', target: 'all_of_today', titleKey: 'tips.allOfToday.title', bodyKey: 'tips.allOfToday.body' },
      // Title = the bell's real name in this locale ("Notifications"), the same word its accessible name uses.
      { id: 'inbox', target: 'inbox_bell', titleKey: 'inbox.bell', bodyKey: 'tips.inbox.body' },
      ...NAV_TIPS,
    ],
  },
  // Care > Calendar (owner 2026-11-28: the navigation is not being simplified; show people how to use it).
  care_nav: {
    id: 'care_nav',
    tips: [
      // WEB: only the in-page switcher (SectionTabs, below xl) is this target. On a wide screen the sidebar lists the same
      // four pages, so nothing registers it there and the tip is dropped before the guide starts ("1 of 4").
      { id: 'care_tabs', target: 'care_tabs', titleKey: 'tips.careTabs.title', bodyKey: 'tips.careTabs.body' },
      { id: 'care_scope', target: 'care_scope', titleKey: 'tips.careScope.title', bodyKey: 'tips.careScope.body' },
      { id: 'care_range', target: 'care_range', titleKey: 'tips.careRange.title', bodyKey: 'tips.careRange.body' },
      // The same control in both calendar modes: in Shifts it adds a shift (`data-tip-state="shifts"` picks the body).
      { id: 'care_add', target: 'care_add', requires: ['canEdit'], titleKey: 'tips.careAdd.title', bodyKey: 'tips.careAdd.body', bodyShiftsKey: 'tips.careAdd.bodyShifts' },
      // WEB DIFFERENCE: the header control is a circle switcher (it lists the circles and "All circles"), not a back arrow to Today.
      { id: 'care_back', target: 'care_back', titleKey: 'tips.careCircles.title', bodyKey: 'tips.careCircles.body' },
    ],
  },
};

/** A key of the `tips_seen` map (a guide id, or `menu_bar`). */
export function isSeenKey(v: unknown): v is (typeof SEEN_KEYS)[number] {
  return typeof v === 'string' && (SEEN_KEYS as readonly string[]).includes(v);
}

/** The tips of a guide this viewer may see (role rules only; target presence is checked by the provider). */
export function tipsForRole(guide: GuideId, ctx: Pick<TipContext, TipRule>): TipDef[] {
  return GUIDES[guide].tips.filter((tip) => (tip.requires ?? []).every((flag) => ctx[flag] === true));
}

/**
 * Each run of consecutive `followsLayout` tips is put in the order its controls are drawn: top to bottom, then left to
 * right (a row of controls whose tops are within `rowTolerance` px counts as one row). Every other tip keeps its place.
 * A tip whose box is unknown keeps the run in registry order. PURE: the caller passes the boxes.
 */
export function orderByLayout<T extends Pick<TipDef, 'target' | 'followsLayout'>>(
  steps: readonly T[],
  boxOf: (tip: T) => { x: number; y: number } | null,
  rowTolerance = 8
): T[] {
  const out = [...steps];
  let i = 0;
  while (i < out.length) {
    if (!out[i].followsLayout) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < out.length && out[j].followsLayout) j += 1;
    const run = out.slice(i, j).map((tip, k) => ({ tip, k, box: boxOf(tip) }));
    if (run.every((r) => r.box !== null)) {
      run.sort((a, b) => {
        const dy = a.box!.y - b.box!.y;
        if (Math.abs(dy) > rowTolerance) return dy;
        const dx = a.box!.x - b.box!.x;
        return dx !== 0 ? dx : a.k - b.k;
      });
      run.forEach((r, k) => {
        out[i + k] = r.tip;
      });
    }
    i = j;
  }
  return out;
}

/** The copy keys + interpolation for one tip (self-care circles read "you"). */
export function tipCopyKeys(tip: TipDef, ctx: Pick<TipContext, 'isSelfCare' | 'name'>, state?: 'no_time' | 'shifts' | null): {
  titleKey: string;
  bodyKey: string;
  params: { name: string };
} {
  // The Reminders row in its "off, pick a time" state: say what to do about it.
  if (tip.reminders && state === 'no_time') return { titleKey: tip.titleKey, bodyKey: 'tips.reminders.bodyNoTime', params: { name: ctx.name } };
  if (state === 'shifts' && tip.bodyShiftsKey) return { titleKey: tip.titleKey, bodyKey: tip.bodyShiftsKey, params: { name: ctx.name } };
  const self = ctx.isSelfCare === true && !!tip.bodySelfKey;
  return { titleKey: tip.titleKey, bodyKey: self ? (tip.bodySelfKey as string) : tip.bodyKey, params: { name: ctx.name } };
}

/**
 * Do the card's two buttons fit one row? A rough width estimate (labels at the small button size) against the card's
 * inner width; when they do not (long labels, a 320px card, 200% zoom) the card stacks them: primary on top, Back below.
 */
export function cardButtonsStacked(cardWidth: number, primaryLabel: string, backLabel: string | null, fontScale = 1): boolean {
  if (cardWidth < 260) return true;
  if (!backLabel) return false;
  // Labels and the two buttons' padding all grow with the browser's default font size.
  const needed = ((primaryLabel.length + backLabel.length) * 9 + 2 * 40 + 16) * Math.max(1, fontScale);
  return needed > cardWidth - 32;
}

/** Which first next-up action a Today guide opened with (analytics `next_up_kind`). */
export function nextUpKindOf(steps: readonly Pick<TipDef, 'target'>[]): 'dose' | 'task' | 'appointment' | 'none' {
  const first = steps[0]?.target;
  return first === 'taken_button' ? 'dose' : first === 'next_up_task' ? 'task' : first === 'next_up_appointment' ? 'appointment' : 'none';
}
