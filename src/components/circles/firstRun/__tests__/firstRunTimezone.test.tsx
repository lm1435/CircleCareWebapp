import fs from 'fs';
import path from 'path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import '@/i18n';
import i18n from '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, peekFirstRunDraft, setFirstRunDraft, updateFirstRunDraft } from '@/lib/firstRunDraft';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { detectBrowserZone, isPickableZone, timezoneForCreate } from '@/lib/firstRunTimezone';
import { FirstRunQuestions } from '../FirstRunQuestions';
import { FirstRunTimezoneStep } from '../FirstRunTimezoneStep';

// "Where does Rosa live?" (1.4.6 page 3, owner-approved 2026-12-09). Positive and negative cases, named.
// The data rule: keep the browser's zone = NO `timezone` key on the create; "Somewhere else" + a zone = that zone.

const DENVER = () => 'America/Denver';
const wrap = (ui: ReactElement) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
);
const step = (props: Partial<Parameters<typeof FirstRunTimezoneStep>[0]> = {}) =>
  render(wrap(<FirstRunTimezoneStep recipientName="Rosa" detectZone={DENVER} onDone={() => {}} {...props} />));
const questions = (initialStage: 'who' | 'name' | 'timezone' | 'dob') =>
  render(wrap(<FirstRunQuestions entry="web" initialStage={initialStage} onExit={() => {}} onDone={() => {}} />));
const viewed = () => vi.mocked(Analytics.firstRunStepViewed).mock.calls.map((c) => c[1]);
const percent = () => screen.getByTestId('first-run-progress').getAttribute('data-percent');

async function pickElsewhere(user: ReturnType<typeof userEvent.setup>, query: string, option: string | RegExp) {
  await user.click(screen.getByTestId('fr-tz-elsewhere'));
  const field = screen.getByRole('combobox');
  await user.type(field, query);
  await user.click(screen.getByRole('option', { name: option }));
  return field;
}

beforeEach(async () => {
  clearFirstRun();
  sessionStorage.clear();
  resetFirstRunFunnelForTests();
  await i18n.changeLanguage('en');
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunBackTapped').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepSkipped').mockImplementation(() => {});
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false, relationship: 'parent' });
});
afterEach(() => vi.restoreAllMocks());

describe('the time zone page (web)', () => {
  it('POSITIVE: asks by name, one supporting line, the browser row is selected by default, note under the button', () => {
    step();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Where does Rosa live?');
    expect(screen.getByTestId('first-run-subtitle')).toHaveTextContent('Medication times follow this zone.');
    const row = screen.getByTestId('fr-tz-browser');
    expect(row).toHaveAttribute('aria-checked', 'true');
    expect(row).toHaveTextContent(/^Denver \(GMT-[67]\)From your browser$/);
    expect(screen.getByTestId('fr-tz-elsewhere')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('fr-tz-elsewhere')).toHaveTextContent('Somewhere else');
    // The list is closed until asked for.
    expect(screen.queryByRole('combobox')).toBeNull();
    const button = screen.getByTestId('fr-tz-continue');
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('Continue');
    expect(button.compareDocumentPosition(screen.getByTestId('fr-tz-note')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('fr-tz-note')).toHaveTextContent('You can change it any time in Circle settings.');
  });

  it('POSITIVE: no name falls back to the existing "person you care for" question', () => {
    step({ recipientName: null });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Where does the person you care for live?');
  });

  it('POSITIVE: Continue on the default stores NOTHING (automatic) and the create gets no timezone key', async () => {
    const onDone = vi.fn();
    step({ onDone });
    await userEvent.setup().click(screen.getByTestId('fr-tz-continue'));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(peekFirstRunDraft()).not.toHaveProperty('timezone');
    expect(timezoneForCreate(peekFirstRunDraft()!, 'America/Denver')).toEqual({});
  });

  it('POSITIVE: "Somewhere else" opens the search focused; a pick is stored and the create sends it', async () => {
    const onDone = vi.fn();
    step({ onDone });
    const user = userEvent.setup();
    const field = await pickElsewhere(user, 'Phoenix', 'Phoenix (GMT-7)');
    expect(screen.getByTestId('fr-tz-elsewhere')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('fr-tz-browser')).toHaveAttribute('aria-checked', 'false');
    expect(field).toHaveValue('Phoenix (GMT-7)');
    expect(field).toHaveAccessibleName('Where does Rosa live?');
    await user.click(screen.getByTestId('fr-tz-continue'));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(peekFirstRunDraft()?.timezone).toBe('America/Phoenix');
    expect(timezoneForCreate(peekFirstRunDraft()!, 'America/Denver')).toEqual({ timezone: 'America/Phoenix' });
  });

  it('POSITIVE: the search field is focused when the list opens, and the rows are a keyboard radio group', async () => {
    step();
    const user = userEvent.setup();
    expect(screen.getByRole('radiogroup')).toBeInTheDocument();
    screen.getByTestId('fr-tz-browser').focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('fr-tz-elsewhere')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('combobox')).toHaveFocus();
    // The unchecked row is out of the Tab order (one stop for the group).
    expect(screen.getByTestId('fr-tz-browser')).toHaveAttribute('tabindex', '-1');
  });

  it('POSITIVE: switching back to the browser row sends nothing even after a pick', async () => {
    step();
    const user = userEvent.setup();
    await pickElsewhere(user, 'Phoenix', 'Phoenix (GMT-7)');
    await user.click(screen.getByTestId('fr-tz-browser'));
    await user.click(screen.getByTestId('fr-tz-continue'));
    expect(peekFirstRunDraft()).not.toHaveProperty('timezone');
  });

  it('POSITIVE: Back from the birthday page returns here with the pick kept (and the default kept)', () => {
    updateFirstRunDraft({ timezone: 'America/Phoenix' });
    const { unmount } = questions('dob');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('first-run-timezone')).toBeInTheDocument();
    expect(screen.getByTestId('fr-tz-elsewhere')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('combobox')).toHaveValue('Phoenix (GMT-7)');
    unmount();
    updateFirstRunDraft({ timezone: undefined });
    questions('dob');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('fr-tz-browser')).toHaveAttribute('aria-checked', 'true');
  });

  it('POSITIVE: progress is 7 pages: who 14, name 29, time zone 43, birthday 57, need 71, item 86', () => {
    const seen: Record<string, string | null> = {};
    for (const stage of ['who', 'name', 'timezone', 'dob'] as const) {
      const view = questions(stage);
      seen[stage] = percent();
      view.unmount();
    }
    expect(seen).toEqual({ who: '14', name: '29', timezone: '43', dob: '57' });
  });

  it('POSITIVE: the name page leads here and Back leads to the name page', async () => {
    const user = userEvent.setup();
    questions('name');
    await user.type(screen.getByTestId('fr-name-input'), '{Enter}');
    expect(screen.getByTestId('first-run-timezone')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('first-run-name')).toBeInTheDocument();
  });

  it('POSITIVE: Spanish renders (Latin American wording)', async () => {
    await i18n.changeLanguage('es');
    step();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('¿Dónde vive Rosa?');
    expect(screen.getByTestId('first-run-subtitle')).toHaveTextContent('Los horarios de los medicamentos siguen esta zona.');
    expect(screen.getByTestId('fr-tz-browser')).toHaveTextContent('De tu navegador');
    expect(screen.getByTestId('fr-tz-elsewhere')).toHaveTextContent('Otro lugar');
    expect(screen.getByTestId('fr-tz-note')).toHaveTextContent('Puedes cambiarla cuando quieras en la configuración del círculo.');
    expect(screen.getByTestId('fr-tz-continue')).toHaveTextContent('Continuar');
  });

  it.each(['fr', 'pt', 'de', 'it'])('POSITIVE: %s has all four new strings (not the English fallback)', async (lang) => {
    await i18n.changeLanguage(lang);
    step();
    expect(screen.getByTestId('first-run-subtitle').textContent).not.toBe('Medication times follow this zone.');
    expect(screen.getByTestId('fr-tz-browser').textContent).not.toContain('From your browser');
    expect(screen.getByTestId('fr-tz-elsewhere').textContent).not.toContain('Somewhere else');
    expect(screen.getByTestId('fr-tz-note').textContent).not.toContain('Circle settings');
  });
});

describe('the time zone page: analytics are the page view only', () => {
  it('POSITIVE: first_run_step_viewed fires once with step "timezone", even across re-renders', () => {
    const view = step();
    view.rerender(wrap(<FirstRunTimezoneStep recipientName="Rosa" detectZone={DENVER} onDone={() => {}} />));
    expect(viewed().filter((s) => s === 'timezone')).toHaveLength(1);
  });

  it('NEGATIVE: no completed, skipped or back event for the step, and no zone or name in any event', async () => {
    const spies = [
      vi.spyOn(Analytics, 'firstRunNeedSelected').mockImplementation(() => {}),
      vi.spyOn(Analytics, 'circleTimezoneSet').mockImplementation(() => {}),
    ];
    questions('timezone');
    const user = userEvent.setup();
    await user.click(screen.getByTestId('fr-tz-elsewhere'));
    await user.type(screen.getByRole('combobox'), 'Phoenix');
    await user.click(screen.getByRole('option', { name: 'Phoenix (GMT-7)' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(Analytics.firstRunBackTapped).not.toHaveBeenCalled();
    await user.type(screen.getByTestId('fr-name-input'), '{Enter}');
    await user.click(screen.getByTestId('fr-tz-continue'));
    expect(vi.mocked(Analytics.firstRunStepCompleted).mock.calls.map((c) => c[0])).not.toContain('timezone');
    expect(Analytics.firstRunStepSkipped).not.toHaveBeenCalled();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    const all = JSON.stringify([
      vi.mocked(Analytics.firstRunStepViewed).mock.calls,
      vi.mocked(Analytics.firstRunStepCompleted).mock.calls,
    ]);
    expect(all).not.toMatch(/Phoenix|Denver|America\//);
  });
});

describe('the time zone page: what it must not do', () => {
  it('NEGATIVE: self-care never sees the step, keeps the 5-page bar, and Back from the birthday goes to "who"', async () => {
    const user = userEvent.setup();
    questions('who');
    await user.click(screen.getByTestId('fr-who-self'));
    expect(screen.queryByTestId('first-run-timezone')).toBeNull();
    expect(screen.getByTestId('first-run-dob')).toBeInTheDocument();
    expect(percent()).toBe('40');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('first-run-who')).toBeInTheDocument();
    expect(viewed()).not.toContain('timezone');
  });

  it('NEGATIVE: self-care never sends a zone, even if the draft once had one', () => {
    updateFirstRunDraft({ timezone: 'America/Phoenix' });
    setFirstRunDraft({ recipientName: null, isSelfCare: true, relationship: 'self' });
    expect(peekFirstRunDraft()).not.toHaveProperty('timezone');
    expect(timezoneForCreate({ isSelfCare: true, timezone: 'America/Phoenix' }, 'America/Denver')).toEqual({});
  });

  it('NEGATIVE: another person never inherits the zone; the same person keeps it', () => {
    updateFirstRunDraft({ timezone: 'America/Phoenix' });
    setFirstRunDraft({ recipientName: 'Rosa Maria', isSelfCare: false, relationship: 'parent' });
    expect(peekFirstRunDraft()?.timezone).toBe('America/Phoenix');
    setFirstRunDraft({ recipientName: 'Nico', isSelfCare: false, relationship: 'child' });
    expect(peekFirstRunDraft()?.timezone).toBeUndefined();
  });

  it('NEGATIVE: no browser zone hides the browser row, opens the search focused, and Continue waits for a pick', async () => {
    const onDone = vi.fn();
    step({ detectZone: () => null, onDone });
    const user = userEvent.setup();
    expect(screen.queryByTestId('fr-tz-browser')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    const field = screen.getByRole('combobox');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('fr-tz-continue')).toBeDisabled();
    fireEvent.submit(screen.getByTestId('first-run-timezone'));
    expect(onDone).not.toHaveBeenCalled();
    await user.type(field, 'Phoenix');
    await user.click(screen.getByRole('option', { name: 'Phoenix (GMT-7)' }));
    expect(screen.getByTestId('fr-tz-continue')).toBeEnabled();
    await user.click(screen.getByTestId('fr-tz-continue'));
    expect(onDone).toHaveBeenCalledTimes(1);
    // With no browser zone to compare, a picked zone is always sent.
    expect(timezoneForCreate(peekFirstRunDraft()!, null)).toEqual({ timezone: 'America/Phoenix' });
  });

  it('NEGATIVE: "Somewhere else" with nothing picked cannot continue', async () => {
    const onDone = vi.fn();
    step({ onDone });
    await userEvent.setup().click(screen.getByTestId('fr-tz-elsewhere'));
    expect(screen.getByTestId('fr-tz-continue')).toBeDisabled();
    fireEvent.submit(screen.getByTestId('first-run-timezone'));
    expect(onDone).not.toHaveBeenCalled();
    expect(peekFirstRunDraft()).not.toHaveProperty('timezone');
  });

  it('NEGATIVE: picking the browser zone under "Somewhere else" is still automatic (no key)', async () => {
    step();
    const user = userEvent.setup();
    await pickElsewhere(user, 'Denver', /^Denver \(GMT-[67]\)$/);
    await user.click(screen.getByTestId('fr-tz-continue'));
    expect(peekFirstRunDraft()).not.toHaveProperty('timezone');
  });

  it('NEGATIVE: a double press of Continue moves on once and writes once', async () => {
    const onDone = vi.fn();
    step({ onDone });
    const form = screen.getByTestId('first-run-timezone');
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: an invalid or foreign zone is never sent', () => {
    for (const bad of ['Mars/Olympus', '', '   ', 'not a zone', 'America/Denver; DROP', undefined]) {
      expect(timezoneForCreate({ isSelfCare: false, timezone: bad }, 'America/Denver')).toEqual({});
    }
    expect(isPickableZone('America/Phoenix')).toBe(true);
    expect(isPickableZone(42)).toBe(false);
    // The same zone under its other spelling is the browser's zone, not a change.
    expect(timezoneForCreate({ isSelfCare: false, timezone: 'Asia/Calcutta' }, 'Asia/Kolkata')).toEqual({});
    expect(timezoneForCreate({ isSelfCare: false, timezone: 'America/Denver' }, 'America/Denver')).toEqual({});
  });

  it('NEGATIVE: a stored zone that is not valid renders as the default and is not restored', () => {
    step({ initialZone: 'Mars/Olympus' });
    expect(screen.getByTestId('fr-tz-browser')).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('NEGATIVE: an old draft with no timezone field still reads, renders the page, and creates with no key', () => {
    sessionStorage.clear();
    const old = {
      v: 2, relationship: 'parent', recipientName: 'Rosa', isSelfCare: false, need: 'task', item: null,
      itemSkipped: true, savedAt: Date.now(), createKey: 'fr-key-0123456789abcdef', itemKeys: [], sentCount: 0,
    };
    sessionStorage.setItem('cc.firstRun.draft', JSON.stringify(old));
    expect(peekFirstRunDraft()).not.toBeNull();
    questions('timezone');
    expect(screen.getByTestId('fr-tz-browser')).toHaveAttribute('aria-checked', 'true');
    expect(timezoneForCreate(peekFirstRunDraft()!, 'America/Denver')).toEqual({});
  });

  it('NEGATIVE: the browser reporting nothing or garbage is "no zone", not a crash', () => {
    const Orig = Intl.DateTimeFormat;
    for (const reported of ['', undefined]) {
      vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, l?: string, o?: Intl.DateTimeFormatOptions) {
        return o?.timeZone ? new Orig(l, o) : ({ resolvedOptions: () => ({ timeZone: reported }) } as never);
      } as never);
      expect(detectBrowserZone()).toBeNull();
      vi.restoreAllMocks();
    }
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, l?: string, o?: Intl.DateTimeFormatOptions) {
      return o?.timeZone === 'Nowhere/Land' ? (() => { throw new RangeError('bad zone'); })() : o?.timeZone ? new Orig(l, o) : ({ resolvedOptions: () => ({ timeZone: 'Nowhere/Land' }) } as never);
    } as never);
    expect(detectBrowserZone()).toBeNull();
  });
});

describe('search: zone names, towns and states (owner, TestFlight build 12)', () => {
  it.each([
    ['cent', /Chicago/],
    ['houston', /Chicago/],
    ['texas', /Chicago/],
    ['EST', /New York/],
  ])('POSITIVE: typing "%s" on the onboarding step lists %s', async (query, option) => {
    const user = userEvent.setup();
    step();
    await user.click(screen.getByTestId('fr-tz-elsewhere'));
    await user.type(screen.getByRole('combobox'), query);
    expect(screen.getByRole('option', { name: option })).toBeInTheDocument();
    expect(screen.queryByText('No matching time zones')).toBeNull();
  });

  it('NEGATIVE: junk still says "No matching time zones", houston does not list Tokyo', async () => {
    const user = userEvent.setup();
    step();
    await user.click(screen.getByTestId('fr-tz-elsewhere'));
    const field = screen.getByRole('combobox');
    await user.type(field, 'houston');
    expect(screen.queryByRole('option', { name: /Tokyo/ })).toBeNull();
    await user.clear(field);
    await user.type(field, 'zzzz');
    expect(screen.getByText('No matching time zones')).toBeInTheDocument();
  });

  it('POSITIVE: the field icons stay dark ink on the cream shell (warm rule re-points ink-2 and ink-3)', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../../../../styles/globals.css'), 'utf8');
    const rule = css.slice(css.indexOf('.cc-warm [data-field-shell] {'));
    const block = rule.slice(0, rule.indexOf('}'));
    expect(block).toMatch(/--color-ink-2: #4a4742;/);
    expect(block).toMatch(/--color-ink-3: #4a4742;/);
    expect(block).toMatch(/background-color: #faf8f3;/);
    const lum = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4));
      return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
    };
    expect((lum('#faf8f3') + 0.05) / (lum('#4a4742') + 0.05)).toBeGreaterThanOrEqual(3);
  });
});
