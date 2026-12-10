import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import '@/i18n';
import i18n from '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, peekFirstRunDraft, setFirstRunDraft, updateFirstRunDraft } from '@/lib/firstRunDraft';
import { isUsableDob } from '@/lib/firstRunDob';
import { firstRunFunnel, resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { FirstRunDobStep } from '../FirstRunDobStep';
import { FirstRunQuestions } from '../FirstRunQuestions';

// "When was Rosa born?" (owner 2026-12-07): the optional page after the name. Positive and negative cases.

const wrap = (ui: ReactElement) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
);
const step = (props: Partial<Parameters<typeof FirstRunDobStep>[0]> = {}) =>
  render(wrap(<FirstRunDobStep recipientName="Rosa" isSelfCare={false} onDone={() => {}} {...props} />));
const input = () => document.getElementById('fr-dob') as HTMLInputElement;
const skipped = () => vi.mocked(Analytics.firstRunStepSkipped).mock.calls.map((c) => c[0]);
const completed = () => vi.mocked(Analytics.firstRunStepCompleted).mock.calls.map((c) => c[0]);

beforeEach(async () => {
  clearFirstRun();
  sessionStorage.clear();
  resetFirstRunFunnelForTests();
  await i18n.changeLanguage('en');
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepSkipped').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunBackTapped').mockImplementation(() => {});
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false, relationship: 'parent' });
});
afterEach(() => vi.restoreAllMocks());

describe('the date of birth page (web)', () => {
  it('POSITIVE: asks by name, shows the placeholder and the emergency-card line, bounded 1900 to today', () => {
    step();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('When was Rosa born?');
    expect(screen.getByText('It goes on their emergency card.')).toBeInTheDocument();
    expect(screen.getByTestId('fr-dob-placeholder')).toHaveTextContent('Select date of birth');
    expect(input().min).toBe('1900-01-01');
    expect(input().max).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(input().value).toBe('');
  });

  it('POSITIVE: self-care asks about you', () => {
    step({ isSelfCare: true, recipientName: null });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('When were you born?');
    expect(screen.getByText('It goes on your emergency card.')).toBeInTheDocument();
  });

  it('POSITIVE: the typed day is stored exactly, reported completed, never as a value', () => {
    const onDone = vi.fn();
    step({ onDone });
    fireEvent.change(input(), { target: { value: '1948-03-09' } });
    fireEvent.click(screen.getByTestId('fr-dob-continue'));
    expect(peekFirstRunDraft()?.recipientDob).toBe('1948-03-09');
    expect(completed()).toContain('dob');
    expect(JSON.stringify(vi.mocked(Analytics.firstRunStepCompleted).mock.calls)).not.toContain('1948');
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: no date and a future date cannot continue', () => {
    step();
    expect(screen.getByTestId('fr-dob-continue')).toBeDisabled();
    fireEvent.change(input(), { target: { value: '2999-01-01' } });
    expect(screen.getByTestId('fr-dob-continue')).toBeDisabled();
    expect(isUsableDob('1899-12-31', '2026-12-07')).toBe(false);
  });

  it('NEGATIVE: "Skip for now" saves no date and is reported skipped', () => {
    step({ initialDob: '1948-03-09' });
    fireEvent.click(screen.getByTestId('fr-dob-skip'));
    expect(peekFirstRunDraft()?.recipientDob).toBeUndefined();
    expect(skipped()).toEqual(['dob']);
    expect(completed()).not.toContain('dob');
  });

  it('POSITIVE: Back from the need page returns here with the date kept, and Back is reported', () => {
    updateFirstRunDraft({ recipientDob: '1948-03-09' });
    firstRunFunnel.viewed('welcome');
    render(wrap(<FirstRunQuestions entry="web" initialStage="need" onExit={() => {}} onDone={() => {}} />));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(input().value).toBe('1948-03-09');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    // 1.4.6 time zone page sits between the name and the birthday.
    expect(screen.getByTestId('first-run-timezone')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('first-run-name')).toBeInTheDocument();
    expect(JSON.stringify(vi.mocked(Analytics.firstRunBackTapped).mock.calls)).toContain('dob');
  });

  it('NEGATIVE: another person never inherits the date; a draft from before this page still reads', () => {
    updateFirstRunDraft({ recipientDob: '1948-03-09' });
    setFirstRunDraft({ recipientName: 'Rosa Maria', isSelfCare: false, relationship: 'parent' });
    expect(peekFirstRunDraft()?.recipientDob).toBe('1948-03-09');
    setFirstRunDraft({ recipientName: 'Nico', isSelfCare: false, relationship: 'child' });
    expect(peekFirstRunDraft()?.recipientDob).toBeUndefined();
    expect(peekFirstRunDraft()?.recipientName).toBe('Nico');
  });
});
