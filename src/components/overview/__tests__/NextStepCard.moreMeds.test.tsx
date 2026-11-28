import { fireEvent, render, screen } from '@testing-library/react';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { NextStepCard } from '../NextStepCard';

// 1.4.4 rework (owner 2026-11-28): the more-meds step. P = positive, N = negative.
let shown: ReturnType<typeof vi.spyOn>;
let tapped: ReturnType<typeof vi.spyOn>;
let dismissed: ReturnType<typeof vi.spyOn>;
let confirmed: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  shown = vi.spyOn(Analytics, 'nextStepShown').mockImplementation(() => {});
  tapped = vi.spyOn(Analytics, 'nextStepTapped').mockImplementation(() => {});
  dismissed = vi.spyOn(Analytics, 'nextStepDismissed').mockImplementation(() => {});
  confirmed = vi.spyOn(Analytics, 'nextStepAllMedsConfirmed').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function card(over: Partial<React.ComponentProps<typeof NextStepCard>> = {}) {
  const onAction = vi.fn();
  const onNotNow = vi.fn();
  const onAllMeds = vi.fn();
  render(
    <NextStepCard
      step="more_meds"
      position={2}
      total={4}
      recipientName="Rosa"
      isSelfCare={false}
      medCount={1}
      onAction={onAction}
      onNotNow={onNotNow}
      onAllMeds={onAllMeds}
      {...over}
    />
  );
  return { onAction, onNotNow, onAllMeds };
}

describe('NextStepCard more_meds', () => {
  it('P: one medication: "Rosa takes more than one?", the primary opens the form, shown + tapped carry more_meds', () => {
    const { onAction } = card();
    expect(screen.getByText('Rosa takes more than one? Add the next one.')).toBeInTheDocument();
    expect(shown).toHaveBeenCalledWith('more_meds');
    fireEvent.click(screen.getByTestId('next-step-action'));
    expect(tapped).toHaveBeenCalledWith('more_meds');
    expect(onAction).toHaveBeenCalled();
  });

  it('P: the quiet second button is "That\'s all of them": one event with a boolean, and no Not now beside it', () => {
    const { onAllMeds, onNotNow } = card();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    fireEvent.click(screen.getByTestId('next-step-all-meds'));
    expect(onAllMeds).toHaveBeenCalledTimes(1);
    expect(onNotNow).not.toHaveBeenCalled();
    expect(confirmed).toHaveBeenCalledWith(true);
    expect(dismissed).not.toHaveBeenCalled();
  });

  it('P: self-care circle uses first-person copy', () => {
    card({ isSelfCare: true });
    expect(screen.getByText('Taking more than one? Add the next one.')).toBeInTheDocument();
  });

  it('P: no medication yet (the first item was an appointment): asks for the FIRST medication; the quiet button is "No medications" with had_medications false', () => {
    const { onAllMeds, onNotNow } = card({ medCount: 0 });
    expect(screen.getByText("Add Rosa's first medication")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    expect(screen.queryByText("That's all of them")).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'No medications' }));
    expect(onAllMeds).toHaveBeenCalledTimes(1);
    expect(onNotNow).not.toHaveBeenCalled();
    expect(confirmed).toHaveBeenCalledWith(false);
    expect(dismissed).not.toHaveBeenCalled();
  });

  it('N: with one medication the button is never "No medications"', () => {
    card({ medCount: 1 });
    expect(screen.queryByRole('button', { name: 'No medications' })).toBeNull();
    expect(screen.getByRole('button', { name: "That's all of them" })).toBeInTheDocument();
  });

  it('N: other steps never show "That\'s all of them"', () => {
    card({ step: 'reminders', position: 3, medCount: 1 });
    expect(screen.queryByTestId('next-step-all-meds')).toBeNull();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
  });
});
