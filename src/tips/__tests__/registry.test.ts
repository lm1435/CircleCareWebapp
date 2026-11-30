import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GUIDE_IDS, GUIDES, tipCopyKeys, tipsForRole, type TipTargetId } from '../guides';
import { SUPPORTED_LOCALES } from '@/i18n/locales';

// THE REGISTRY PARITY. The list below is the one in docs/plans/tips-whole-picture.md ("The tips" table) and mobile's
// mobile/src/tips/guides.ts. If the web registry drifts (an id, the order, a target, a role rule) this fails.
const PLAN: Record<string, { target: TipTargetId; requires?: string[] }[]> = {
  form_medication: [{ target: 'med_name' }, { target: 'med_time' }, { target: 'reminders_row' }],
  form_appointment: [{ target: 'appt_title' }, { target: 'appt_when' }, { target: 'reminders_row' }],
  form_task: [{ target: 'task_title' }, { target: 'task_when' }, { target: 'reminders_row' }],
  // ONE continuous guide on Today (owner 2026-11-28): the first next-up action (dose / task / appointment, whichever
  // the first row has), All of today, Inbox, then the navigation; the standalone navigation guide has the same four.
  today: [
    { target: 'taken_button', requires: ['canConfirmDose'] },
    { target: 'next_up_task', requires: ['canEdit'] },
    { target: 'next_up_appointment' },
    { target: 'all_of_today' },
    { target: 'inbox_bell' },
    { target: 'tab_care' },
    { target: 'tab_new', requires: ['canEdit'] },
    { target: 'tab_health' },
    { target: 'tab_ask' },
  ],
  care_nav: [
    { target: 'care_tabs' },
    { target: 'care_scope' },
    { target: 'care_range' },
    { target: 'care_add', requires: ['canEdit'] },
    { target: 'care_back' },
  ],
};

describe('tips registry parity with the plan', () => {
  it('POSITIVE: same guide ids in the same order', () => {
    expect([...GUIDE_IDS]).toEqual(['form_medication', 'form_appointment', 'form_task', 'today', 'care_nav']);
    expect(Object.keys(GUIDES)).toEqual(Object.keys(PLAN));
  });

  it('POSITIVE: same tips, targets and role rules, in order', () => {
    for (const id of GUIDE_IDS) {
      expect(GUIDES[id].tips.map((t) => t.target)).toEqual(PLAN[id].map((t) => t.target));
      expect(GUIDES[id].tips.map((t) => [...(t.requires ?? [])])).toEqual(PLAN[id].map((t) => t.requires ?? []));
    }
  });

  it('POSITIVE: the three form guides end on the Reminders tip', () => {
    for (const id of ['form_medication', 'form_appointment', 'form_task'] as const) {
      const tips = GUIDES[id].tips;
      expect(tips[tips.length - 1].reminders).toBe(true);
    }
  });

  it('POSITIVE: every tip copy key exists in EVERY locale the web ships (self-care variants included)', () => {
    const dirs: Record<string, unknown> = {};
    for (const loc of SUPPORTED_LOCALES) {
      dirs[loc] = JSON.parse(readFileSync(resolve(__dirname, `../../i18n/${loc}/common.json`), 'utf8'));
    }
    const get = (obj: unknown, key: string): unknown =>
      key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
    const base = ['en', 'es', 'fr', 'de', 'it', 'pt'];
    // A key may borrow another namespace's visible label ("overview:today.nextUp.done"): read it from that file.
    const read = (loc: string, key: string): unknown => {
      const m = /^(\w+):(.*)$/.exec(key);
      if (!m) return get(dirs[loc], key);
      const file = JSON.parse(readFileSync(resolve(__dirname, `../../i18n/${loc}/${m[1]}.json`), 'utf8'));
      return get(file, m[2]);
    };
    for (const loc of base) {
      for (const id of GUIDE_IDS) {
        for (const tip of GUIDES[id].tips) {
          for (const key of [tip.titleKey, tip.bodyKey, tip.bodySelfKey].filter(Boolean) as string[]) {
            expect(typeof read(loc, key), `${loc}:${key}`).toBe('string');
          }
        }
      }
      for (const key of ['tips.next', 'tips.done', 'tips.skip', 'tips.progress', 'tips.a11y.card', 'tips.switch.label', 'tips.switch.hint', 'tips.replay']) {
        expect(typeof get(dirs[loc], key), `${loc}:${key}`).toBe('string');
      }
    }
  });

  it('POSITIVE: every target id the registry names is wired onto a real control in src', () => {
    const files = [
      '../../components/calendar/AddEventModal.tsx',
      '../../components/overview/NextUp.tsx',
      '../../components/calendar/RemindersSummaryRow.tsx',
      '../../components/layout/NotificationBell.tsx',
      '../../components/layout/Sidebar.tsx',
      '../../components/layout/FloatingNavBar.tsx',
      '../../components/layout/CareTabs.tsx',
      '../../components/layout/Header.tsx',
      '../../pages/CalendarPage.tsx',
    ].map((f) => readFileSync(resolve(__dirname, f), 'utf8'));
    const all = files.join('\n');
    const ids = new Set<string>();
    for (const id of GUIDE_IDS) for (const tip of GUIDES[id].tips) ids.add(tip.target);
    for (const id of ids) {
      expect(
        all.includes(`tipTargetProps('${id}')`) ||
          all.includes(`tipTargetProps('${id}',`) ||
          all.includes(`tip: '${id}'`) ||
          all.includes(`tip="${id}"`) ||
          all.includes(`tipTarget: '${id}'`),
        `target ${id} is not wired`
      ).toBe(true);
    }
  });

  it('POSITIVE: care_nav tips come in the mobile order and a viewer who cannot edit gets no Add tip', () => {
    expect(tipsForRole('care_nav', { canEdit: true, canConfirmDose: true }).map((t) => t.target)).toEqual([
      'care_tabs', 'care_scope', 'care_range', 'care_add', 'care_back',
    ]);
    expect(tipsForRole('care_nav', { canEdit: false, canConfirmDose: false }).map((t) => t.target)).not.toContain('care_add');
  });

  it('NEGATIVE: a viewer who cannot confirm a dose never gets the Taken tip; a viewer who cannot edit never gets New', () => {
    expect(tipsForRole('today', { canEdit: false, canConfirmDose: false }).map((t) => t.target)).toEqual([
      'next_up_appointment',
      'all_of_today',
      'inbox_bell',
      'tab_care',
      'tab_health',
      'tab_ask',
    ]);
  });

  it('POSITIVE: self-care circles read in the second person; others name the person', () => {
    const taken = GUIDES.today.tips[0];
    expect(tipCopyKeys(taken, { isSelfCare: true, name: 'Rosa' }).bodyKey).toBe('tips.taken.bodySelf');
    expect(tipCopyKeys(taken, { isSelfCare: false, name: 'Rosa' })).toMatchObject({
      bodyKey: 'tips.taken.body',
      params: { name: 'Rosa' },
    });
  });
});

describe('the Reminders tip in the "off, pick a time" state', () => {
  const remindersTip = GUIDES.form_appointment.tips.at(-1)!;
  it('POSITIVE: the no-time state says to pick a time (title unchanged)', () => {
    const k = tipCopyKeys(remindersTip, { isSelfCare: false, name: 'Rosa' }, 'no_time');
    expect(k.titleKey).toBe('calendar:addEvent.reminders.section');
    expect(k.bodyKey).toBe('tips.reminders.bodyNoTime');
  });
  it('NEGATIVE: any other state, and any other tip, keeps its normal body', () => {
    expect(tipCopyKeys(remindersTip, { isSelfCare: false, name: 'Rosa' }, null).bodyKey).toBe('tips.reminders.body');
    const medName = GUIDES.form_medication.tips[0];
    expect(tipCopyKeys(medName, { isSelfCare: false, name: 'Rosa' }, 'no_time').bodyKey).toBe(medName.bodyKey);
  });
  it('POSITIVE: every locale has the pick-a-time body, ending in a period', () => {
    for (const l of ['en', 'es', 'de', 'fr', 'it', 'pt']) {
      const json = JSON.parse(readFileSync(resolve(__dirname, `../../i18n/${l}/common.json`), 'utf8'));
      expect(json.tips.reminders.bodyNoTime, l).toMatch(/\.$/);
    }
  });
});

describe('copy of the final model (owner 2026-11-29, decision 7)', () => {
  const addTip = GUIDES.care_nav.tips.find((t) => t.id === 'care_add')!;
  it('POSITIVE: the Care Add tip says it adds a shift when the calendar is in Shifts mode, in every locale', () => {
    expect(tipCopyKeys(addTip, { isSelfCare: false, name: 'R' }, 'shifts').bodyKey).toBe('tips.careAdd.bodyShifts');
    for (const l of ['en', 'es', 'de', 'fr', 'it', 'pt']) {
      const json = JSON.parse(readFileSync(resolve(__dirname, `../../i18n/${l}/common.json`), 'utf8'));
      expect(json.tips.careAdd.bodyShifts, l).toBeTruthy();
      expect(json.tips.careAdd.bodyShifts, l).not.toBe(json.tips.careAdd.body);
    }
  });
  it('NEGATIVE: Schedule mode (and every other tip) keeps its normal body', () => {
    expect(tipCopyKeys(addTip, { isSelfCare: false, name: 'R' }, null).bodyKey).toBe('tips.careAdd.body');
    const other = GUIDES.care_nav.tips[0];
    expect(tipCopyKeys(other, { isSelfCare: false, name: 'R' }, 'shifts').bodyKey).toBe(other.bodyKey);
  });
  it('POSITIVE: form tip titles are the field labels (the same translation keys the form uses)', () => {
    const form = readFileSync(resolve(__dirname, '../../components/calendar/AddEventModal.tsx'), 'utf8');
    const titles = new Map(
      [GUIDES.form_medication, GUIDES.form_appointment, GUIDES.form_task].flatMap((g) => g.tips.map((t) => [t.id, t.titleKey] as const))
    );
    for (const id of ['med_name', 'med_time', 'appt_title', 'appt_when', 'task_title', 'task_when']) {
      const key = String(titles.get(id)).replace('calendar:', '');
      expect(form.includes(`t('${key}')`), `${id} -> ${key}`).toBe(true);
    }
  });
});
