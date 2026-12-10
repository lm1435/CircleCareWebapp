import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, peekFirstRunDraft, setFirstRunDraft, updateFirstRunDraft } from '@/lib/firstRunDraft';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { FirstRunWhoStep } from '../FirstRunWhoStep';
import { FirstRunNameStep, NAME_MAX } from '../FirstRunNameStep';
import { FirstRunNeedStep } from '../FirstRunNeedStep';
import { FirstRunItemStep } from '../FirstRunItemStep';

// 1.4.6 pages 2-5: who (rows), their first name, need, first item. Positive and negative cases.

// The item step reads the hour cycle (useHourCycle -> React Query), as on the page.
const withQuery = (ui: ReactElement): ReactElement => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>
);

let submitted: ReturnType<typeof vi.spyOn>;
let viewed: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clearFirstRun();
  sessionStorage.clear();
  resetFirstRunFunnelForTests();
  submitted = vi.spyOn(Analytics, 'firstRunRecipientSubmitted').mockImplementation(() => {});
  viewed = vi.spyOn(Analytics, 'firstRunRecipientViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('FirstRunWhoStep (rows)', () => {
  it('POSITIVE: the question and five rows, "It\'s for me" with its line; reports viewed with entry web', () => {
    render(<FirstRunWhoStep entry="web" onDone={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Who are you caring for?' })).toHaveFocus();
    for (const id of ['parent', 'partner', 'child', 'someone', 'self']) {
      expect(screen.getByTestId(`fr-who-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('fr-who-self')).toHaveTextContent('Track your own care. Invite help later.');
    expect(viewed).toHaveBeenCalledWith('web');
  });

  it('POSITIVE: a relationship row stores the relationship and goes to the name page (not self-care)', async () => {
    const onDone = vi.fn();
    render(<FirstRunWhoStep entry="web" onDone={onDone} />);
    await userEvent.setup().click(screen.getByTestId('fr-who-child'));
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ isSelfCare: false, relationship: 'child' }));
    expect(peekFirstRunDraft()).toMatchObject({ relationship: 'child' });
  });

  it('POSITIVE: "It\'s for me" is self-care with no name', async () => {
    const onDone = vi.fn();
    render(<FirstRunWhoStep entry="web" onDone={onDone} />);
    await userEvent.setup().click(screen.getByTestId('fr-who-self'));
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ isSelfCare: true }));
    expect(peekFirstRunDraft()).toMatchObject({ recipientName: null, isSelfCare: true });
    expect(submitted).toHaveBeenCalledWith(true);
  });
});

describe('FirstRunNameStep', () => {
  it('POSITIVE: Enter continues; the name is stored trimmed', async () => {
    updateFirstRunDraft({ relationship: 'parent' });
    const onDone = vi.fn();
    render(<FirstRunNameStep relationship="parent" onDone={onDone} />);
    await userEvent.setup().type(screen.getByTestId('fr-name-input'), '  Rosa {Enter}');
    expect(onDone).toHaveBeenCalled();
    expect(peekFirstRunDraft()).toMatchObject({ recipientName: 'Rosa', isSelfCare: false, relationship: 'parent' });
  });

  it('NEGATIVE: an empty or blank name blocks (Continue disabled, Enter does nothing); max 50', async () => {
    const onDone = vi.fn();
    render(<FirstRunNameStep relationship="parent" onDone={onDone} />);
    const u = userEvent.setup();
    expect(screen.getByTestId('fr-name-continue')).toBeDisabled();
    await u.type(screen.getByTestId('fr-name-input'), '   {Enter}');
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByTestId('fr-name-input')).toHaveAttribute('maxlength', String(NAME_MAX));
    expect(NAME_MAX).toBe(50);
  });

  it('NEGATIVE: the button sits directly under the field (no pinned footer)', () => {
    render(<FirstRunNameStep relationship="parent" onDone={vi.fn()} />);
    const input = screen.getByTestId('fr-name-input');
    const button = screen.getByTestId('fr-name-continue');
    expect(input.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.closest('form')).toBe(input.closest('form'));
  });
});

describe('FirstRunNeedStep', () => {
  it('POSITIVE: three rows; a choice is stored and reported as an enum', async () => {
    const need = vi.spyOn(Analytics, 'firstRunNeedSelected').mockImplementation(() => {});
    const onDone = vi.fn();
    render(<FirstRunNeedStep onDone={onDone} />);
    await userEvent.setup().click(screen.getByTestId('fr-need-appointment'));
    expect(onDone).toHaveBeenCalledWith('appointment');
    expect(peekFirstRunDraft()).toMatchObject({ need: 'appointment' });
    expect(need).toHaveBeenCalledWith('appointment');
  });
});

describe('FirstRunItemStep', () => {
  beforeEach(() => {
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
  });

  it('POSITIVE: appointment needs a time; once picked, Add stores the item and fires item_drafted with no text', async () => {
    const drafted = vi.spyOn(Analytics, 'firstRunItemDrafted').mockImplementation(() => {});
    const onDone = vi.fn();
    render(withQuery(<FirstRunItemStep need="appointment" recipientName="Rosa" isSelfCare={false} onDone={onDone} />));
    expect(screen.getByRole('heading', { level: 1, name: "What is Rosa's next appointment?" })).toBeInTheDocument();
    const u = userEvent.setup();
    await u.type(screen.getByTestId('fr-item-title'), 'Dr. Lee');
    expect(screen.getByTestId('fr-item-add')).toBeDisabled();
    expect(screen.getByTestId('fr-item-pick-time')).toHaveTextContent('Pick a time to add it.');
    const time = document.getElementById('fr-item-time') as HTMLInputElement;
    await u.type(time, '10:30');
    await u.click(screen.getByTestId('fr-item-add'));
    expect(onDone).toHaveBeenCalledWith(true);
    expect(peekFirstRunDraft()?.item).toMatchObject({ type: 'appointment', title: 'Dr. Lee', times: ['10:30'] });
    expect(JSON.stringify(drafted.mock.calls)).not.toContain('Dr. Lee');
  });

  it('POSITIVE: a task can be added with Any time (no time needed)', async () => {
    const onDone = vi.fn();
    render(withQuery(<FirstRunItemStep need="task" recipientName="Rosa" isSelfCare={false} onDone={onDone} />));
    const u = userEvent.setup();
    await u.type(screen.getByTestId('fr-item-title'), 'Groceries');
    expect(screen.queryByTestId('fr-item-pick-time')).not.toBeInTheDocument();
    await u.click(screen.getByTestId('fr-item-add'));
    expect(peekFirstRunDraft()?.item).toMatchObject({ type: 'task', title: 'Groceries', times: [] });
  });

  it('NEGATIVE: Skip for now stores no item and marks it skipped', async () => {
    const onDone = vi.fn();
    render(withQuery(<FirstRunItemStep need="medication" recipientName="Rosa" isSelfCare={false} onDone={onDone} />));
    await userEvent.setup().click(screen.getByTestId('fr-item-skip'));
    expect(onDone).toHaveBeenCalledWith(false);
    expect(peekFirstRunDraft()).toMatchObject({ item: null, itemSkipped: true });
  });

  it('NEGATIVE: no drug suggestions and no voice before the account (no combobox, no mic)', () => {
    render(withQuery(<FirstRunItemStep need="medication" recipientName="Rosa" isSelfCare={false} onDone={vi.fn()} />));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /voice|dictat|microphone/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('fr-item-title')).toHaveAttribute('autocomplete', 'off');
  });
});
