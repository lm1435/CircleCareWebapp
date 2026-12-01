import { act, fireEvent, render, screen } from '@testing-library/react';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { NEXT_STEP_SWAP_TAP_GUARD_MS, NextStepCard } from '../NextStepCard';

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

  // Owner 2026-11-30: "That's all of them" COMPLETES the step, so this same card swaps to the next step at once.
  describe('swap to the next step under the pointer', () => {
    function swap() {
      const onAction = vi.fn();
      const onNotNow = vi.fn();
      const props = { recipientName: 'Rosa', isSelfCare: false, onAction, onNotNow, onAllMeds: vi.fn(), total: 4 };
      const { rerender } = render(<NextStepCard step="more_meds" position={2} medCount={1} {...props} />);
      const allMeds = screen.getByTestId('next-step-all-meds');
      allMeds.focus();
      fireEvent.click(allMeds);
      rerender(<NextStepCard step="reminders" position={3} medCount={1} {...props} />);
      return { onAction, onNotNow };
    }
    afterEach(() => vi.useRealTimers());

    it('N: a double-click\'s second click (now on the new "Not now") or the new action does nothing at once', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(1_000_000);
      const { onAction, onNotNow } = swap();
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      fireEvent.click(screen.getByTestId('next-step-action'));
      expect(onNotNow).not.toHaveBeenCalled();
      expect(onAction).not.toHaveBeenCalled();
      expect(dismissed).not.toHaveBeenCalled();
      expect(tapped).not.toHaveBeenCalled();
    });

    it('P: once the card has settled, "Not now" on the new step works as always', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(1_000_000);
      const { onNotNow } = swap();
      vi.setSystemTime(1_000_000 + NEXT_STEP_SWAP_TAP_GUARD_MS + 1);
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(onNotNow).toHaveBeenCalledTimes(1);
      expect(dismissed).toHaveBeenCalledWith('reminders');
    });

    it('P: data-ready is "false" while the swap guard holds clicks and flips to "true" when it ends', () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      swap();
      const card = screen.getByTestId('next-step-card');
      expect(card).toHaveAttribute('data-ready', 'false');
      act(() => {
        vi.advanceTimersByTime(NEXT_STEP_SWAP_TAP_GUARD_MS + 25);
      });
      expect(card).toHaveAttribute('data-ready', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(dismissed).toHaveBeenCalledWith('reminders');
    });

    it('N: a card that never swapped is ready from the first paint', () => {
      render(<NextStepCard step="more_meds" position={2} medCount={1} recipientName="Rosa" isSelfCare={false} onAction={vi.fn()} onNotNow={vi.fn()} onAllMeds={vi.fn()} total={4} />);
      expect(screen.getByTestId('next-step-card')).toHaveAttribute('data-ready', 'true');
    });

    it('P: focus moves from the old button to the new step\'s title (a repeated Enter acts on nothing), shown fires once for it', () => {
      swap();
      const title = screen.getByRole('heading', { level: 2 });
      expect(document.activeElement).toBe(title);
      expect(title).toHaveAttribute('tabindex', '-1');
      expect(shown.mock.calls.filter((c: unknown[]) => c[0] === 'reminders')).toHaveLength(1);
    });

    it('N: focus elsewhere on the page is never stolen by a swap', () => {
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      const props = { recipientName: 'Rosa', isSelfCare: false, onAction: vi.fn(), onNotNow: vi.fn(), onAllMeds: vi.fn(), total: 4 };
      const { rerender } = render(<NextStepCard step="more_meds" position={2} medCount={1} {...props} />);
      outside.focus();
      rerender(<NextStepCard step="reminders" position={3} medCount={1} {...props} />);
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });

    it('N: the first render is not a swap: clicks work at once', () => {
      const { onAllMeds } = card();
      fireEvent.click(screen.getByTestId('next-step-all-meds'));
      expect(onAllMeds).toHaveBeenCalledTimes(1);
    });
  });
});
