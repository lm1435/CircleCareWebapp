import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { DisclosureRow } from '../DisclosureRow';

// Design pass 1.4.4 (G2): "More details" opens with the Accordion's grid-rows transition and a
// rotating chevron. The disclosure semantics must survive: aria-expanded / aria-controls, a closed
// panel that cannot be tabbed into (`inert`), content that stays mounted, and a closed panel that stays closed in print (as `hidden` did).

function Harness({ initialOpen = false }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <DisclosureRow id="more" title="More details" summary="Add" open={open} onToggle={setOpen}>
      <label>
        Notes
        <input type="text" />
      </label>
    </DisclosureRow>
  );
}

const panel = () => document.getElementById('more-panel') as HTMLElement;

describe('DisclosureRow', () => {
  it('P: closed, the panel is inert, collapsed, still mounted, and the button says collapsed', () => {
    render(<Harness />);
    const button = screen.getByRole('button', { name: /More details/ });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('aria-controls', 'more-panel');
    expect(panel()).toHaveAttribute('inert');
    expect(panel().className).toContain('[grid-template-rows:0fr]');
    // Mounted (field state and error focus keep working), but not reachable while closed.
    expect(panel().querySelector('input')).not.toBeNull();
    expect(panel().hidden).toBe(false);
  });

  it('P: opening expands it, drops inert and rotates the one chevron', async () => {
    render(<Harness />);
    const button = screen.getByRole('button', { name: /More details/ });
    const chevronBefore = button.querySelector('svg') ?? button.querySelector('[class*="transition-transform"]');
    expect(chevronBefore?.getAttribute('class') ?? '').not.toContain('rotate-90');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(panel()).not.toHaveAttribute('inert');
    expect(panel().className).toContain('[grid-template-rows:1fr]');
    expect(button.innerHTML).toContain('rotate-90');
    // The collapsed-only summary hint is gone while open.
    expect(screen.queryByText('Add')).toBeNull();
  });

  it('N: closing again restores inert (no tabbing into a section the user just closed)', async () => {
    render(<Harness initialOpen />);
    expect(panel()).not.toHaveAttribute('inert');
    await userEvent.click(screen.getByRole('button', { name: /More details/ }));
    expect(panel()).toHaveAttribute('inert');
  });

  it('P10 reduced motion: the panel and the chevron opt out of motion', () => {
    render(<Harness />);
    expect(panel().className).toContain('motion-reduce:transition-none');
    expect(screen.getByRole('button', { name: /More details/ }).innerHTML).toContain(
      'motion-reduce:transition-none'
    );
  });

  it('N: a closed panel does NOT print open (these forms are modals; closed was `hidden` before)', () => {
    render(<Harness />);
    expect(panel().className).not.toContain('print:');
    expect(panel().className).toContain('[grid-template-rows:0fr]');
  });

  it('N: an open panel is not clipped once settled (a popover inside must not be cut off)', () => {
    render(<Harness initialOpen />);
    const clip = panel().firstElementChild as HTMLElement;
    expect(clip.className).not.toContain('overflow-hidden');
  });

  it('N: a closed panel IS clipped (nothing spills while collapsed)', () => {
    render(<Harness />);
    expect((panel().firstElementChild as HTMLElement).className).toContain('overflow-hidden');
  });
});

describe('MoreDetailsCard (the only caller of the card form)', () => {
  it('N: DisclosureRow without `card` is not a card (no testid, no field shell); the screens use only the card', async () => {
    const fs = await import('fs');
    const path = await import('path');
    render(<Harness />);
    expect(screen.queryByTestId('more-details-card')).toBeNull();
    for (const f of ['calendar/AddEventModal.tsx', 'shifts/ShiftFormModal.tsx']) {
      const src = fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
      expect(src).not.toContain('<DisclosureRow');
      expect(src).toContain('<MoreDetailsCard');
    }
  });
});

describe('DisclosureRow card hint line (1.4.6)', () => {
  const longHint = 'Refills, pharmacy, prescriber, instructions';
  it('P: the card hint is ONE line with an ellipsis, so the card keeps its height beside "Change"', () => {
    render(
      <DisclosureRow id="more" title="More details" summary={longHint} open={false} onToggle={() => {}} card>
        <input type="text" />
      </DisclosureRow>
    );
    expect(screen.getByText(longHint).className).toContain('truncate');
  });
  it('N: the hint is not allowed to wrap anywhere', () => {
    render(
      <DisclosureRow id="more" title="More details" summary={longHint} open={false} onToggle={() => {}} card>
        <input type="text" />
      </DisclosureRow>
    );
    expect(screen.getByText(longHint).className).not.toContain('overflow-wrap');
  });
});
