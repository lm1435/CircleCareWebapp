import { fireEvent, render, screen } from '@testing-library/react';
import { clickTwice, neverSettles } from '@/test/doubleSubmit';
import { ConfirmDialog } from '../ConfirmDialog';

describe('ConfirmDialog', () => {
  afterEach(() => {
    document.body.style.overflow = '';
  });

  function setup(props: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { container } = render(
      <ConfirmDialog
        title="Delete document"
        message="This cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        closeLabel="Close dialog"
        onConfirm={onConfirm}
        onCancel={onCancel}
        {...props}
      />
    );
    return { onConfirm, onCancel, container };
  }

  it('renders the title and message inside a labelled dialog', () => {
    setup();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAccessibleName('Delete document');
    expect(screen.getByText('This cannot be undone.')).toBeInTheDocument();
  });

  it('closeAsText: one Cancel (outlined, first), no corner x with the same name; it closes without choosing', () => {
    const onDismiss = vi.fn();
    const { onConfirm, onCancel } = setup({ cancelLabel: "Only 9:00 PM", confirmLabel: "Both times", closeLabel: "Cancel", closeAsText: true, onDismiss });
    const cancels = screen.getAllByRole("button", { name: "Cancel" });
    expect(cancels).toHaveLength(1);
    expect(cancels[0]).toHaveAttribute("data-testid", "confirm-dialog-close");
    fireEvent.click(cancels[0]);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('closeAsText: focus starts inside the dialog, so Escape still closes without choosing', () => {
    const onDismiss = vi.fn();
    const { onConfirm, onCancel } = setup({ closeLabel: 'Cancel', closeAsText: true, onDismiss });
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('a plain question has one Cancel, as a full-width outlined button above the filled confirm, and no corner x', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Close dialog' })).toBeNull();
    expect(screen.queryByTestId('confirm-dialog-close')).toBeNull();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(screen.getAllByRole('button')).toEqual([cancel, screen.getByRole('button', { name: 'Delete' })]);
    expect(cancel.className).toContain('w-full');
    expect(cancel.className).toContain('border-line-strong');
    expect(cancel.className).not.toContain('self-start');
    expect(document.activeElement).toBe(cancel);
  });

  function answers(extra: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
    const onDismiss = vi.fn();
    const calls = setup({
      confirmLabel: 'All 3 times',
      cancelLabel: 'Only 8:00 AM',
      closeLabel: 'Cancel',
      closeAsText: true,
      onDismiss,
      ...extra,
    });
    const names = () => screen.getAllByRole('button').map((b) => b.textContent);
    const layout = () => screen.getByRole('button', { name: 'All 3 times' }).parentElement as HTMLElement;
    return { ...calls, onDismiss, names, layout };
  }

  it('card with two answers: filled, outline, then the quiet Cancel, all stacked', () => {
    const { names, layout } = answers({ destructive: true });
    expect(names()).toEqual(['All 3 times', 'Only 8:00 AM', 'Cancel']);
    expect(layout()).toHaveAttribute('data-layout', 'card');
    expect(layout().className).toContain('flex-col');
    const other = screen.getByRole('button', { name: 'Only 8:00 AM' });
    expect(other.className).toContain('border-line-strong');
    expect(other.className).toContain('w-full');
  });

  it('non-destructive linked question: Cancel (outlined), Only (outlined), then the filled All, stacked full width', () => {
    const { names, layout, onConfirm, onCancel, onDismiss } = answers({ choice: true });
    expect(names()).toEqual(['Cancel', 'Only 8:00 AM', 'All 3 times']);
    expect(layout()).toHaveAttribute('data-layout', 'card');
    expect(layout().className).toContain('flex-col');
    for (const n of ['Only 8:00 AM', 'Cancel']) {
      const b = screen.getByRole('button', { name: n });
      expect(b.className).toContain('border-line-strong');
      expect(b.className).toContain('w-full');
    }
    const all = screen.getByRole('button', { name: 'All 3 times' });
    expect(all.className).toContain('bg-primary-fill');
    expect(all.className).toContain('w-full');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Only 8:00 AM' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(all);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a destructive question with choice keeps the one-row layout, Cancel far left', () => {
    const { names, layout } = answers({ choice: true, destructive: true });
    expect(names()).toEqual(['Cancel', 'Only 8:00 AM', 'All 3 times']);
    expect(layout()).toHaveAttribute('data-layout', 'choice');
    expect(layout().className).toContain('justify-end');
    // Wrapped, or below 480px: the filled answer goes on top.
    expect(layout().className).toContain('flex-wrap-reverse');
    expect(layout().className).toContain('max-[479px]:flex-col-reverse');
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('mr-auto');
  });

  it.each([false, true])('NEGATIVE: leaving never applies either answer (choice=%s)', (choice) => {
    const { onConfirm, onCancel, onDismiss } = answers({ choice });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(onDismiss).toHaveBeenCalledTimes(3);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a loading dialog that becomes a question never moves focus onto an answer', () => {
    const base = { title: 'T', message: 'M', closeLabel: 'Cancel', onConfirm: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<ConfirmDialog {...base} confirmLabel="Reactivate" cancelLabel="Cancel" />);
    expect(document.activeElement).toHaveTextContent('Cancel');
    rerender(
      <ConfirmDialog {...base} confirmLabel="All" cancelLabel="Only" closeAsText choice onDismiss={vi.fn()} />
    );
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'All' }));
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Only' }));
  });

  it('NEGATIVE: where Cancel is itself an answer, it is not focused on open', () => {
    const onDismiss = vi.fn();
    const { onCancel } = setup({ cancelLabel: 'Keep lbs', closeLabel: 'Close', onDismiss });
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('cornerClose: the other answer is a button and the x is the way out', () => {
    const onDismiss = vi.fn();
    const { onCancel, onConfirm } = setup({
      cancelLabel: 'Export anyway',
      closeLabel: 'Close',
      cornerClose: true,
      onDismiss,
    });
    expect(screen.getByRole('button', { name: 'Export anyway' }).className).toContain('border-line-strong');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('fires onConfirm when the confirm button is pressed', () => {
    const { onConfirm, onCancel } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('fires onCancel from the cancel button, Escape, and backdrop click', () => {
    const { onCancel } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    fireEvent.click(backdrop);
    expect(onCancel).toHaveBeenCalledTimes(3);
  });

  // Owner 2026-12-08 (approved dialog mockups): the plain destructive confirm is Delete OUTLINED in warm red on top,
  // Cancel the ONE filled moss button, full width, at the bottom.
  it('destructive: Delete is outlined warm red (never filled), above a filled full-width Cancel', () => {
    setup({ destructive: true });
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['Delete', 'Cancel']);
    const del = screen.getByRole('button', { name: 'Delete' });
    expect(del.className).toContain('bg-transparent');
    expect(del.className).toContain('border-terracotta-deep');
    expect(del.className).toContain('text-terracotta-deep');
    expect(del.className.split(' ')).not.toContain('bg-terracotta-soft');
    expect(del.className).not.toContain('bg-primary-fill');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel.className).toContain('bg-primary-fill');
    expect(cancel.className).toContain('w-full');
    expect(cancel.className).not.toContain('bg-transparent');
  });

  it('destructive: Delete confirms once even when clicked twice; Cancel never confirms', () => {
    const { onConfirm, onCancel } = setup({ destructive: true });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a destructive QUESTION (closeAsText) keeps its filled danger answer, no filled Cancel', () => {
    answersFor();
    const all = screen.getByRole('button', { name: 'All 3 times' });
    expect(all.className.split(' ')).toContain('bg-terracotta-soft');
    expect(all.className).not.toContain('border-terracotta-deep');
    expect(screen.getByRole('button', { name: 'Cancel' }).className).not.toContain('bg-primary-fill');
  });

  it('non-destructive confirm: outlined Cancel above, filled confirm last; Cancel never confirms', () => {
    const { onConfirm, onCancel } = setup();
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['Cancel', 'Delete']);
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain('bg-primary-fill');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel.className).toContain('border-line-strong');
    expect(cancel.className).not.toContain('bg-primary-fill');
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a destructive confirm still has Delete outlined red first and a filled Cancel last', () => {
    setup({ destructive: true });
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Delete', 'Cancel']);
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain('border-terracotta-deep');
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('bg-primary-fill');
  });

  it('NEGATIVE: an info-only dialog (no Cancel needed) is not forced to grow one: cornerClose has no Cancel button', () => {
    setup({ cancelLabel: 'Export anyway', closeLabel: 'Close', cornerClose: true, onDismiss: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    // Other answer (outlined) sits above the filled confirm.
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names.slice(-2)).toEqual(['Export anyway', 'Delete']);
  });

  function answersFor() {
    setup({
      destructive: true,
      confirmLabel: 'All 3 times',
      cancelLabel: 'Only 8:00 AM',
      closeLabel: 'Cancel',
      closeAsText: true,
      onDismiss: vi.fn(),
    });
  }

  it('uses the primary variant by default', () => {
    setup();
    const confirm = screen.getByRole('button', { name: 'Delete' });
    expect(confirm.className).toContain('bg-primary-fill');
    expect(confirm.className).toContain('text-on-primary');
  });

  it('disables the confirm button when confirmDisabled', () => {
    setup({ confirmDisabled: true });
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('shows a terracotta mark for the destructive variant', () => {
    const { container } = setup({ variant: 'destructive' });
    // Attribute-substring selector: the tone class is `bg-terracotta/15`, and
    // the `/` would have to be escaped in a class selector.
    const mark = container.querySelector('[class*="bg-terracotta/15"]');
    expect(mark).toBeInTheDocument();
    expect(mark?.className).toContain('text-terracotta');
  });

  it('shows a moss mark for the success variant', () => {
    const { container } = setup({ variant: 'success' });
    const mark = container.querySelector('[class*="bg-moss/15"]');
    expect(mark).toBeInTheDocument();
    expect(mark?.className).toContain('text-moss');
  });

  it('renders a caller-chosen mark, tinted dusk on a plain confirm by default', () => {
    const { container } = setup({ icon: 'log-out-outline' });
    const mark = container.querySelector('[class*="rounded-[10px]"]');
    expect(mark).toBeInTheDocument();
    expect(mark?.className).toContain('bg-dusk/15');
  });

  it('a caller-chosen mark on a destructive dialog keeps the terracotta tint', () => {
    const { container } = setup({ icon: 'person-outline', destructive: true });
    const mark = container.querySelector('[class*="rounded-[10px]"]');
    expect(mark?.className).toContain('bg-terracotta/15');
    expect(container.querySelector('[class*="bg-moss/15"]')).not.toBeInTheDocument();
  });

  it('shows no mark at all for the default confirm variant', () => {
    const { container } = setup();
    // A plain question carries no glyph (the grey "?" tile said nothing the
    // title did not — mobile's plain confirm is a bare alert). Assert the
    // tinted marks are absent too, so a mark that renders unconditionally
    // still fails here.
    expect(container.querySelector('[class*="bg-terracotta/15"]')).not.toBeInTheDocument();
    expect(container.querySelector('[class*="bg-moss/15"]')).not.toBeInTheDocument();
    expect(container.querySelector('[class*="rounded-[10px]"]')).not.toBeInTheDocument();
  });

  it('does not cancel on backdrop click when destructive', () => {
    const { onCancel } = setup({ destructive: true });
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    fireEvent.click(backdrop);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('still cancels on Escape and the cancel button when destructive', () => {
    const { onCancel } = setup({ destructive: true });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  // The confirm button is the card's FIRST button. While `loading`, Button
  // keeps the label in flow under `visibility:hidden` and adds an sr-only
  // copy; jsdom loads no CSS (`css: false`), so it counts BOTH copies and the
  // computed name doubles ("Deleting…Deleting…"). That is an artifact of the
  // environment, not of the DOM shipped to users — so these assert the busy
  // state and the label text rather than the computed name.
  function confirmButton(): HTMLElement {
    // Non-destructive: the filled primary is LAST (Cancel is above it).
    const all = screen.getAllByRole('button');
    return all[all.length - 1];
  }

  it('disables both buttons and swaps the confirm label while loading', () => {
    setup({ loading: true, loadingLabel: 'Deleting…' });
    const confirm = confirmButton();
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(confirm).toHaveTextContent('Deleting…');
    expect(confirm).not.toHaveTextContent('Delete document');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('keeps the confirm label while loading when no loadingLabel is given', () => {
    setup({ loading: true });
    const confirm = confirmButton();
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('Delete');
  });

  it('is addressable by its plain label when not loading', () => {
    setup({ loadingLabel: 'Deleting…' });
    expect(screen.getByRole('button', { name: 'Delete' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).not.toHaveAttribute('aria-busy');
  });

  it('blocks Escape dismissal while loading (dismissible=false)', () => {
    const { onCancel } = setup({ loading: true });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('leaves the message and the mark left-aligned, with the mark above the title', () => {
    const { container } = setup({ message: 'This cannot be undone.', destructive: true });
    const messageEl = screen.getByText('This cannot be undone.');
    expect(messageEl).not.toHaveClass('text-center');
    expect(messageEl.className).not.toContain('max-w-[280px]');
    const mark = container.querySelector('[class*="rounded-[10px]"]') as HTMLElement;
    expect(mark.className).not.toContain('mx-auto');
    const title = screen.getByRole('heading', { name: 'Delete document' });
    expect(mark.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the answers inside the scrolling body, never a pinned footer', () => {
    setup();
    const actions = screen.getByRole('button', { name: 'Delete' }).parentElement as HTMLElement;
    expect(actions).toHaveAttribute('data-modal-footer', 'inline');
    expect(screen.getByRole('region').contains(actions)).toBe(true);
  });

  it('renders a ReactNode message full width and left-aligned (not squeezed/centered)', () => {
    setup({
      message: <input aria-label="Type DELETE to confirm" defaultValue="" />,
    });
    const messageWrapper = screen.getByLabelText('Type DELETE to confirm').parentElement as HTMLElement;
    expect(messageWrapper).not.toHaveClass('mx-auto');
    expect(messageWrapper).not.toHaveClass('max-w-[280px]');
    expect(messageWrapper).not.toHaveClass('text-center');
  });

  // EditCirclePage gates its "delete circle" confirm on the user typing a
  // keyword; the dialog must keep passing `confirmDisabled` through untouched
  // while a rich ReactNode message hosts the input.
  it('keeps the keyword gate working with a ReactNode message', () => {
    const { onConfirm } = setup({
      message: <input aria-label="Type DELETE to confirm" defaultValue="" />,
      confirmDisabled: true,
    });
    const confirm = screen.getByRole('button', { name: 'Delete' });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('breaks a long unbreakable string (email/name) instead of overflowing the 280px column', () => {
    // 45 chars, no spaces — the kind of string (an email or a long name) that
    // overflows a fixed-width column without word-breaking.
    const unbreakable = 'a'.repeat(20) + '@' + 'b'.repeat(20) + '.com';
    setup({ message: unbreakable });
    expect(screen.getByText(unbreakable)).toHaveClass('break-words');
  });

  it('breaks a long unbreakable ReactNode-wrapped string too', () => {
    const unbreakable = 'x'.repeat(45);
    setup({ message: <span>{unbreakable}</span> });
    const messageWrapper = screen.getByText(unbreakable).parentElement as HTMLElement;
    expect(messageWrapper).toHaveClass('break-words');
  });

  it('shows a terracotta mark for the error variant but keeps the confirm button primary', () => {
    const { container } = setup({ variant: 'error' });
    const mark = container.querySelector('[class*="bg-terracotta/15"]');
    expect(mark).toBeInTheDocument();
    const confirmButton = screen.getByRole('button', { name: 'Delete' });
    expect(confirmButton.className).toContain('bg-primary-fill');
    expect(confirmButton.className).not.toContain('bg-terracotta-soft');
  });
  // ──────────────────────────────────────────────────────────────────────────
  // DOUBLE CONFIRM. `loading` sets `disabled` on the confirm button, but that
  // is React state committed a render AFTER the click that started the action,
  // so two clicks dispatched in the SAME tick both reach `onConfirm` with the
  // button still enabled. What that costs depends on the caller, and for the
  // destructive ones it is not nothing: DeleteEventDialog's
  // delete-one-occurrence is one of the three backend routes with no 23505
  // recovery, so the losing racer is answered with a 500 over a delete that
  // already worked.
  //
  // `clickTwice` fires both inside one `act()` with no render in between — the
  // production shape. Two awaited `userEvent.click`s would let React commit the
  // `disabled` and would pass against no guard at all.
  // ──────────────────────────────────────────────────────────────────────────
  describe('double confirm', () => {
    it('calls onConfirm ONCE for two clicks in the same tick', async () => {
      const { onConfirm } = setup();
      await clickTwice(screen.getByRole('button', { name: 'Delete' }));
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it('holds the guard for as long as a promise-returning onConfirm is pending', async () => {
      const onConfirm = vi.fn(() => neverSettles());
      render(
        <ConfirmDialog
          title="Delete event"
          message="This cannot be undone."
          confirmLabel="Delete"
          cancelLabel="Cancel"
          closeLabel="Close dialog"
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );

      const confirm = screen.getByRole('button', { name: 'Delete' });
      await clickTwice(confirm);
      // A later click, after React has committed, must still be refused while
      // the request the first one started is in flight.
      await clickTwice(confirm);

      expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it('releases the guard once a settled onConfirm returns, so a retry works', async () => {
      const onConfirm = vi.fn(() => Promise.reject(new Error('500')).catch(() => undefined));
      render(
        <ConfirmDialog
          title="Delete event"
          message="This cannot be undone."
          confirmLabel="Delete"
          cancelLabel="Cancel"
          closeLabel="Close dialog"
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );

      const confirm = screen.getByRole('button', { name: 'Delete' });
      await clickTwice(confirm);
      expect(onConfirm).toHaveBeenCalledTimes(1);

      await clickTwice(confirm);
      expect(onConfirm).toHaveBeenCalledTimes(2);
    });
  });
});

/**
 * A REJECTING `onConfirm` MUST NOT BECOME AN UNHANDLED REJECTION.
 *
 * `onConfirm` is typed `() => void | Promise<unknown>` precisely so a caller
 * can return its request and have the double-submit guard held for the whole
 * thing — and the natural way to write that is `onConfirm={() =>
 * thing.mutateAsync(id)}`. But this shell invokes the guarded handler from an
 * `onClick` and DISCARDS the promise, and `useGuardedSubmit` is a `try`/
 * `finally` with no `catch` (deliberately — see its doc comment). So a
 * rejecting `onConfirm` produced a browser-level unhandled rejection, which
 * `capture_exceptions: true` turns into a context-free `$exception` in the
 * admin digest: the mutation's own onError has already shown the user a toast,
 * and the digest gets a second, anonymous copy of the same failure.
 *
 * This is the one place the promise can be dropped on the floor, so it is the
 * one place that has to catch it — reported WITH a boundary rather than
 * swallowed, so a genuine bug is still visible and attributable.
 */
describe('a rejecting onConfirm', () => {
  function renderWith(onConfirm: () => void | Promise<unknown>) {
    render(
      <ConfirmDialog
        title="Delete document"
        message="This cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        closeLabel="Close dialog"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
  }

  it('is reported with a boundary instead of surfacing as an unhandled rejection', async () => {
    const posthog = await import('@/lib/posthog');
    const captureException = vi.spyOn(posthog, 'captureException').mockImplementation(() => {});
    const boom = new Error('mutateAsync rejected');
    renderWith(() => Promise.reject(boom));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await Promise.resolve();
    await Promise.resolve();

    expect(captureException).toHaveBeenCalledWith(boom, 'ConfirmDialog.onConfirm');
    captureException.mockRestore();
  });

  it('still releases the double-submit guard, so the action can be retried', async () => {
    const onConfirm = vi.fn(() => Promise.reject(new Error('nope')));
    const posthog = await import('@/lib/posthog');
    const captureException = vi.spyOn(posthog, 'captureException').mockImplementation(() => {});
    renderWith(onConfirm);

    const button = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(button);
    await Promise.resolve();
    await Promise.resolve();
    fireEvent.click(button);
    await Promise.resolve();

    expect(onConfirm).toHaveBeenCalledTimes(2);
    captureException.mockRestore();
  });
});
