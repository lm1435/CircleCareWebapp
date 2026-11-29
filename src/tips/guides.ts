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
export const GUIDE_IDS = ['form_medication', 'form_appointment', 'form_task', 'today', 'menu_bar', 'care_nav'] as const;
export type GuideId = (typeof GUIDE_IDS)[number];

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
  | 'all_of_today'
  | 'inbox_bell'
  | 'tab_today'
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
}

const remindersTip: TipDef = {
  id: 'reminders',
  target: 'reminders_row',
  reminders: true,
  titleKey: 'tips.reminders.title',
  bodyKey: 'tips.reminders.body',
};

export interface GuideDef {
  id: GuideId;
  tips: readonly TipDef[];
}

export const GUIDES: Record<GuideId, GuideDef> = {
  form_medication: {
    id: 'form_medication',
    tips: [
      { id: 'med_name', target: 'med_name', titleKey: 'tips.medName.title', bodyKey: 'tips.medName.body' },
      { id: 'med_time', target: 'med_time', titleKey: 'tips.medTime.title', bodyKey: 'tips.medTime.body' },
      remindersTip,
    ],
  },
  form_appointment: {
    id: 'form_appointment',
    tips: [
      { id: 'appt_title', target: 'appt_title', titleKey: 'tips.apptTitle.title', bodyKey: 'tips.apptTitle.body' },
      { id: 'appt_when', target: 'appt_when', titleKey: 'tips.apptWhen.title', bodyKey: 'tips.apptWhen.body' },
      remindersTip,
    ],
  },
  form_task: {
    id: 'form_task',
    tips: [
      { id: 'task_title', target: 'task_title', titleKey: 'tips.taskTitle.title', bodyKey: 'tips.taskTitle.body' },
      { id: 'task_when', target: 'task_when', titleKey: 'tips.taskWhen.title', bodyKey: 'tips.taskWhen.body' },
      remindersTip,
    ],
  },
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
      { id: 'all_of_today', target: 'all_of_today', titleKey: 'tips.allOfToday.title', bodyKey: 'tips.allOfToday.body' },
      { id: 'inbox', target: 'inbox_bell', titleKey: 'tips.inbox.title', bodyKey: 'tips.inbox.body' },
    ],
  },
  menu_bar: {
    id: 'menu_bar',
    tips: [
      { id: 'tab_today', target: 'tab_today', titleKey: 'tips.tabToday.title', bodyKey: 'tips.tabToday.body' },
      { id: 'tab_care', target: 'tab_care', titleKey: 'tips.tabCare.title', bodyKey: 'tips.tabCare.body' },
      { id: 'tab_new', target: 'tab_new', requires: ['canEdit'], titleKey: 'tips.tabNew.title', bodyKey: 'tips.tabNew.body' },
      { id: 'tab_health', target: 'tab_health', titleKey: 'tips.tabHealth.title', bodyKey: 'tips.tabHealth.body' },
      {
        id: 'tab_ask',
        target: 'tab_ask',
        usesName: true,
        titleKey: 'tips.tabAsk.title',
        bodyKey: 'tips.tabAsk.body',
        bodySelfKey: 'tips.tabAsk.bodySelf',
      },
    ],
  },
  // Care > Calendar (owner 2026-11-28: the navigation is not being simplified; show people how to use it).
  care_nav: {
    id: 'care_nav',
    tips: [
      { id: 'care_tabs', target: 'care_tabs', titleKey: 'tips.careTabs.title', bodyKey: 'tips.careTabs.body' },
      { id: 'care_scope', target: 'care_scope', titleKey: 'tips.careScope.title', bodyKey: 'tips.careScope.body' },
      { id: 'care_range', target: 'care_range', titleKey: 'tips.careRange.title', bodyKey: 'tips.careRange.body' },
      { id: 'care_add', target: 'care_add', requires: ['canEdit'], titleKey: 'tips.careAdd.title', bodyKey: 'tips.careAdd.body' },
      // WEB DIFFERENCE: the header control is a circle switcher (it lists the circles and "All circles"), not a back arrow to Today.
      { id: 'care_back', target: 'care_back', titleKey: 'tips.careCircles.title', bodyKey: 'tips.careCircles.body' },
    ],
  },
};

export function isGuideId(v: unknown): v is GuideId {
  return typeof v === 'string' && (GUIDE_IDS as readonly string[]).includes(v);
}

/** The tips of a guide this viewer may see (role rules only; target presence is checked by the provider). */
export function tipsForRole(guide: GuideId, ctx: Pick<TipContext, TipRule>): TipDef[] {
  return GUIDES[guide].tips.filter((tip) => (tip.requires ?? []).every((flag) => ctx[flag] === true));
}

/** The copy keys + interpolation for one tip (self-care circles read "you"). */
export function tipCopyKeys(tip: TipDef, ctx: Pick<TipContext, 'isSelfCare' | 'name'>, state?: 'no_time' | null): {
  titleKey: string;
  bodyKey: string;
  params: { name: string };
} {
  // The Reminders row in its "off, pick a time" state: say what to do about it.
  if (tip.reminders && state === 'no_time') return { titleKey: tip.titleKey, bodyKey: 'tips.reminders.bodyNoTime', params: { name: ctx.name } };
  const self = ctx.isSelfCare === true && !!tip.bodySelfKey;
  return { titleKey: tip.titleKey, bodyKey: self ? (tip.bodySelfKey as string) : tip.bodyKey, params: { name: ctx.name } };
}

/**
 * SEQUENCING. Today's guide runs on the first eligible visit. The menu-bar guide waits for a LATER visit and never
 * runs in the same app session as another guide. `todayVisits` counts settled Today visits (persisted per person).
 */
export function careNavMayStart(p: { guideEndedThisSession: boolean }): boolean {
  return !p.guideEndedThisSession;
}

export function menuBarMayStart(p: {
  todayVisits: number;
  guideEndedThisSession: boolean;
  guideShownThisVisit: boolean;
}): boolean {
  if (p.guideEndedThisSession || p.guideShownThisVisit) return false;
  return p.todayVisits >= 2;
}

/**
 * Today's guide is "pending" on the person's FIRST Today visit (and while any Today-hosted guide is showing): the
 * coaching cards wait for it (utils/coaching `tipGuide`). From the second visit on the cards are never held back.
 */
export function tipsPendingOnToday(p: {
  supported: boolean;
  enabled: boolean;
  seen: Record<string, string>;
  todayVisits: number;
  activeGuide: GuideId | null;
}): boolean {
  if (p.activeGuide === 'today' || p.activeGuide === 'menu_bar') return true;
  return p.supported && p.enabled && !p.seen.today && p.todayVisits <= 1;
}
