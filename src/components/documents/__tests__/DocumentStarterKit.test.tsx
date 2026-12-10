import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { DocumentStarterKit } from '../DocumentStarterKit';

describe('DocumentStarterKit', () => {
  it('offers the four starter documents and the escape hatch', () => {
    render(<DocumentStarterKit onPick={vi.fn()} onOther={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Start with these four' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Insurance card\./ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Advance directive\./ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Medication list\./ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Recent lab results\./ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload something else' })).toBeInTheDocument();
  });

  it('picks a row with its category and title, so the upload form arrives preset', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<DocumentStarterKit onPick={onPick} onOther={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /^Advance directive\./ }));
    expect(onPick).toHaveBeenCalledWith('legal', 'Advance directive');

    await user.click(screen.getByRole('button', { name: /^Recent lab results\./ }));
    expect(onPick).toHaveBeenCalledWith('medical_records', 'Recent lab results');
  });

  it('opens a blank upload from the escape hatch', async () => {
    const user = userEvent.setup();
    const onOther = vi.fn();
    render(<DocumentStarterKit onPick={vi.fn()} onOther={onOther} />);

    await user.click(screen.getByRole('button', { name: 'Upload something else' }));
    expect(onOther).toHaveBeenCalledTimes(1);
  });

  // 1.4.6 (mock 05): "Upload something else" is the fifth row of the card, not a loose button under it.
  it('POSITIVE: the upload-something-else row is the fifth list item inside the card', () => {
    render(<DocumentStarterKit onPick={vi.fn()} onOther={vi.fn()} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(within(items[4]).getByRole('button', { name: 'Upload something else' })).toBeInTheDocument();
  });

  it('NEGATIVE: no control sits outside the card list', () => {
    render(<DocumentStarterKit onPick={vi.fn()} onOther={vi.fn()} />);
    const list = screen.getByRole('list');
    for (const b of screen.getAllByRole('button')) expect(list.contains(b)).toBe(true);
  });
});
