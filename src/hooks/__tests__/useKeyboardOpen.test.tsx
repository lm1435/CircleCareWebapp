import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { FloatingNavBar } from '@/components/layout/FloatingNavBar';
import { useKeyboardOpen } from '@/hooks/useKeyboardOpen';

// The phone keyboard hides the floating nav pill. P = positive, N = negative.

interface FakeViewport extends EventTarget {
  height: number;
  width: number;
}

let vv: FakeViewport;
const realVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');
const realMM = window.matchMedia;

function setTouch(touch: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: touch && /pointer: coarse|hover: none/.test(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

function resizeViewport(height: number): void {
  act(() => {
    vv.height = height;
    vv.dispatchEvent(new Event('resize'));
  });
}

function focusField(tag: 'input' | 'textarea' | 'button' | 'checkbox' = 'input'): HTMLElement {
  const el = document.createElement(tag === 'checkbox' ? 'input' : tag);
  if (tag === 'checkbox') (el as HTMLInputElement).type = 'checkbox';
  el.setAttribute('data-test-field', '');
  document.body.appendChild(el);
  act(() => el.focus());
  return el;
}

function Probe(): JSX.Element {
  return <div data-testid="probe">{String(useKeyboardOpen())}</div>;
}

function renderNav(): void {
  render(
    <MemoryRouter initialEntries={['/circles/c1']}>
      <Routes>
        <Route
          path="/circles/:circleId/*"
          element={
            <FloatingNavBar
              circleId="c1"
              canCreate
              addOpen={false}
              onToggleAdd={vi.fn()}
              onOpenAssistant={vi.fn()}
              assistantAccess="allowed"
            />
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  const target = new EventTarget() as FakeViewport;
  target.height = 800;
  target.width = 390;
  vv = target;
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
  setTouch(true);
});

afterEach(() => {
  document.querySelectorAll('[data-test-field]').forEach((n) => n.remove());
  if (realVV) Object.defineProperty(window, 'visualViewport', realVV);
  else delete (window as unknown as Record<string, unknown>).visualViewport;
  window.matchMedia = realMM;
});

describe('useKeyboardOpen', () => {
  it('P: a touch viewport that shrinks by a keyboard while a text field has focus reports open', () => {
    render(<Probe />);
    focusField('input');
    resizeViewport(500);
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
  });

  it('P: it reports closed again when the keyboard goes', () => {
    render(<Probe />);
    focusField('textarea');
    resizeViewport(480);
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
    resizeViewport(800);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('N: a desktop (fine pointer) with a focused input never reports open, even if the viewport shrinks', () => {
    setTouch(false);
    render(<Probe />);
    focusField('input');
    resizeViewport(500);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('N: a small change that is not a keyboard (URL bar collapsing) does not report open', () => {
    render(<Probe />);
    focusField('input');
    resizeViewport(720);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('N: a big viewport change with nothing editable focused (or a button / checkbox) is not a keyboard', () => {
    render(<Probe />);
    focusField('button');
    resizeViewport(500);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
    focusField('checkbox');
    resizeViewport(499);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('N: a layout viewport that shrinks while nothing is focused (rotation, split view) re-baselines, not a keyboard', () => {
    render(<Probe />);
    resizeViewport(450);
    focusField('input');
    resizeViewport(449);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('N: no visualViewport at all (old browser, jsdom) is never open', () => {
    delete (window as unknown as Record<string, unknown>).visualViewport;
    render(<Probe />);
    focusField('input');
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });
});

describe('FloatingNavBar and the keyboard', () => {
  it('P: keyboard up on a touch viewport hides the bar: inert, aria-hidden, no pointer events', () => {
    renderNav();
    const nav = screen.getByTestId('floating-nav');
    expect(nav).not.toHaveAttribute('inert');
    focusField('input');
    resizeViewport(480);
    expect(nav).toHaveAttribute('data-keyboard-hidden', 'true');
    expect(nav).toHaveAttribute('aria-hidden', 'true');
    expect(nav).toHaveAttribute('inert');
    expect(nav.className).toContain('invisible');
    // Screen readers: nothing in it is reachable by role while hidden.
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('P: the bar returns when the keyboard closes', () => {
    renderNav();
    const nav = screen.getByTestId('floating-nav');
    const field = focusField('input');
    resizeViewport(480);
    expect(nav).toHaveAttribute('inert');
    act(() => field.blur());
    resizeViewport(800);
    expect(nav).not.toHaveAttribute('inert');
    expect(nav).not.toHaveAttribute('aria-hidden');
    expect(nav.className).not.toContain('invisible');
    expect(screen.getByRole('navigation')).toBe(nav);
  });

  it('N: desktop focus in an input does not hide the bar', () => {
    setTouch(false);
    renderNav();
    focusField('input');
    resizeViewport(480);
    expect(screen.getByTestId('floating-nav')).not.toHaveAttribute('inert');
    expect(screen.getByRole('navigation')).toBeInTheDocument();
  });

  it('N: a small viewport change that is not a keyboard (URL bar collapsing) does not hide the bar', () => {
    renderNav();
    focusField('input');
    resizeViewport(730);
    expect(screen.getByTestId('floating-nav')).not.toHaveAttribute('inert');
    expect(screen.getByRole('navigation')).toBeInTheDocument();
  });
});
