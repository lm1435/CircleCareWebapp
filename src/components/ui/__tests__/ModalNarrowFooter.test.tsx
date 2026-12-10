// Owner 2026-12-05: never two pinned buttons. Narrow: a dialog pins nothing; a long form pins its one primary.
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Modal } from '../Modal';
import { Button } from '../Button';
import { NARROW_SCREEN_QUERY } from '@/hooks/useNarrowScreen';

function setNarrow(narrow: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: narrow && query === NARROW_SCREEN_QUERY,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const band = (): HTMLElement | null => document.querySelector('[data-modal-footer]:not([data-modal-footer="inline"])');
const inline = (): HTMLElement | null => document.querySelector('[data-modal-footer="inline"]');
const body = (): HTMLElement => screen.getByRole('region');
const button = (name: string): HTMLElement => screen.getByRole('button', { name });

function renderModal(longForm: boolean): void {
  const cancel = <Button variant="secondary">Cancel</Button>;
  render(
    <Modal
      title="T"
      closeLabel="Close"
      onClose={() => {}}
      secondaryAction={longForm ? cancel : undefined}
      footer={
        <>
          {!longForm && cancel}
          <Button>Save</Button>
        </>
      }
    >
      <p>field</p>
    </Modal>
  );
}

describe('Modal footer by screen width', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('wide: Cancel then Save in the pinned band, for dialogs and long forms alike', () => {
    for (const longForm of [false, true]) {
      setNarrow(false);
      renderModal(longForm);
      expect([...band()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
      expect(body()).not.toContainElement(button('Save'));
      expect(inline()).toBeNull();
      cleanup();
    }
  });

  it('narrow dialog: both buttons are in the scrolling body and NOTHING is pinned', () => {
    setNarrow(true);
    renderModal(false);
    expect(body()).toContainElement(button('Cancel'));
    expect(body()).toContainElement(button('Save'));
    expect(band()).toBeNull();
  });

  it('narrow long form: exactly ONE pinned button (Save); Cancel is in the body, never pinned', () => {
    setNarrow(true);
    renderModal(true);
    expect(band()!.querySelectorAll('button')).toHaveLength(1);
    expect(band()).toContainElement(button('Save'));
    expect(body()).toContainElement(button('Cancel'));
    expect(band()).not.toContainElement(button('Cancel'));
  });
});
