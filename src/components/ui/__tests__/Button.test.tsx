import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { Button } from '../Button';

/** The rendered <button> — the accessible name is unreliable while `loading`
 *  (the Spinner's role="status" label joins it), so read the node directly. */
function btn(container: HTMLElement): HTMLButtonElement {
  const node = container.querySelector('button');
  if (!node) throw new Error('no <button> rendered');
  return node;
}

describe('Button', () => {
  describe('base', () => {
    it('applies the shared base classes on every button', () => {
      const { container } = render(<Button>Save</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('inline-flex');
      expect(cls).toContain('items-center');
      expect(cls).toContain('justify-center');
      expect(cls).toContain('gap-2');
      expect(cls).toContain('font-semibold');
      expect(cls).toContain('whitespace-nowrap');
      expect(cls).toContain('select-none');
    });

    it('animates transform/background/shadow over 150ms with the spring easing', () => {
      const { container } = render(<Button>Save</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('transition-[transform,background-color,box-shadow]');
      // `duration-fast` is a real utility (see globals.css `@utility duration-fast`),
      // not the arbitrary-value literal — that form is banned by typeScale.test.ts.
      expect(cls).toContain('duration-fast');
      expect(cls).toContain('ease-spring');
    });

    it('presses in with active:scale-[0.97]', () => {
      const { container } = render(<Button>Save</Button>);
      expect(btn(container).className).toContain('active:scale-[0.97]');
    });

    it('never reaches for the deprecated .btn* compatibility classes', () => {
      const { container } = render(<Button>Save</Button>);
      expect(btn(container).className.split(/\s+/)).not.toContain('btn');
      expect(btn(container).className).not.toMatch(/\bbtn-/);
    });

    it('defaults to type="button" so forms never submit accidentally', () => {
      render(<Button>Save</Button>);
      expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
    });

    it('honours an explicit type="submit"', () => {
      render(<Button type="submit">Save</Button>);
      expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'submit');
    });

    it('appends className last so callers can override', () => {
      const { container } = render(<Button className="mt-4 custom">Go</Button>);
      expect(btn(container).className.endsWith('mt-4 custom')).toBe(true);
    });

    it('forwards the ref to the underlying button', () => {
      const ref = createRef<HTMLButtonElement>();
      render(<Button ref={ref}>R</Button>);
      expect(ref.current).toBeInstanceOf(HTMLButtonElement);
    });

    it('passes through native and aria attributes', () => {
      render(
        <Button aria-label="Close" title="Close" form="my-form" onClick={() => {}}>
          X
        </Button>
      );
      const el = screen.getByRole('button', { name: 'Close' });
      expect(el).toHaveAttribute('title', 'Close');
      expect(el).toHaveAttribute('form', 'my-form');
    });
  });

  describe('variants', () => {
    it('primary: moss under cream text with the resting shadow', () => {
      const { container } = render(<Button variant="primary">P</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('bg-primary-fill');
      expect(cls).toContain('text-on-primary');
      expect(cls).toContain('shadow-md');
      expect(cls).toContain('hover:bg-primary-fill-hover');
    });

    // 1.4.3 (owner): `secondary` is an alias of the outline look. It was a cream fill; the old assertions
    // (bg-cream) described that fill, so they now assert the outline instead.
    it('secondary: outline look (transparent, 1.5px line-strong border, body ink), same classes as outlineNeutral', () => {
      const { container } = render(<Button variant="secondary">S</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('bg-transparent');
      expect(cls).toContain('text-ink');
      expect(cls).toContain('border-[1.5px]');
      expect(cls).toContain('border-line-strong');
      expect(cls).toContain('hover:bg-bg-2');
      expect(cls).not.toContain('bg-cream');
      const neutral = btn(render(<Button variant="outlineNeutral">N</Button>).container).className;
      expect(cls).toBe(neutral);
    });

    it('ghost: transparent with moss text and a moss-soft hover', () => {
      const { container } = render(<Button variant="ghost">G</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('bg-transparent');
      expect(cls).toContain('text-moss');
      expect(cls).toContain('hover:bg-moss-soft');
      expect(cls).not.toContain('shadow-md');
    });

    // 1.4.3 (owner): `danger` is an alias of dangerOutline; the old tinted fill lives on as `dangerFilled`.
    it('danger: outline look (transparent, terracotta-deep border + text), same classes as dangerOutline', () => {
      const cls = btn(render(<Button variant="danger">D</Button>).container).className;
      expect(cls).toContain('bg-transparent');
      expect(cls).toContain('text-terracotta-deep');
      expect(cls).toContain('border-terracotta-deep');
      expect(cls.split(' ')).not.toContain('bg-terracotta-soft');
      expect(cls.split(' ')).not.toContain('text-terracotta');
      expect(cls).toBe(btn(render(<Button variant="dangerOutline">D</Button>).container).className);
    });

    // Design pass 1.4.4: the detail screens' Delete is a quiet red text button (first in the actions row, pushed left).
    it('dangerGhost: transparent, no border, terracotta-deep text (the accessible danger token), 48px tall (md)', () => {
      const cls = btn(render(<Button variant="dangerGhost">Delete task</Button>).container).className;
      expect(cls).toContain('bg-transparent');
      expect(cls).toContain('text-terracotta-deep');
      expect(cls).toContain('hover:bg-terracotta-soft');
      expect(cls).toContain('min-h-[48px]');
      expect(cls).not.toContain('border-[1.5px]');
      expect(cls.split(/\s+/)).not.toContain('text-terracotta');
      expect(cls.split(/\s+/)).not.toContain('bg-primary-fill');
    });

    it('N: dangerGhost is a different look from dangerOutline and dangerFilled', () => {
      const ghost = btn(render(<Button variant="dangerGhost">D</Button>).container).className;
      expect(ghost).not.toBe(btn(render(<Button variant="dangerOutline">D</Button>).container).className);
      expect(ghost).not.toBe(btn(render(<Button variant="dangerFilled">D</Button>).container).className);
    });

    it('dangerFilled (destructive confirm): terracotta-soft fill, terracotta-deep text, no border', () => {
      const cls = btn(render(<Button variant="dangerFilled">D</Button>).container).className;
      expect(cls).toContain('bg-terracotta-soft');
      expect(cls).toContain('text-terracotta-deep');
      expect(cls).toContain('hover:bg-[color-mix(in_oklab,var(--color-terracotta-soft),black_6%)]');
      expect(cls).not.toContain('border-[1.5px]');
      expect(cls.split(' ')).not.toContain('text-terracotta');
    });

    it('primary is unchanged', () => {
      const cls = btn(render(<Button variant="primary">P</Button>).container).className;
      expect(cls).toContain('bg-primary-fill');
      expect(cls).toContain('shadow-md');
      expect(cls).not.toContain('border-[1.5px]');
    });

    it('defaults to primary', () => {
      const { container } = render(<Button>Default</Button>);
      expect(btn(container).className).toContain('bg-primary-fill');
    });
  });


  describe('sizes', () => {
    it('sm keeps the 44px touch target (the old 36px web sm is gone) and is r16 like md', () => {
      const { container } = render(<Button size="sm">S</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('min-h-[44px]');
      expect(cls).not.toContain('min-h-[36px]');
      expect(cls).toContain('px-4');
      expect(cls).toContain('py-2');
      // r16 (owner TestFlight 1.4.1 (5)): at 44px tall r12 read square next to the r20 lg + cards.
      expect(cls).toContain('rounded-lg');
      expect(cls).not.toContain('rounded-md');
      expect(cls).toContain('text-sm');
    });

    it('md (default) is 12/24 padding, r16, 16px text, 48px min height', () => {
      const { container } = render(<Button>M</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('min-h-[48px]');
      expect(cls).toContain('px-6');
      expect(cls).toContain('py-3');
      expect(cls).toContain('rounded-lg');
      expect(cls).toContain('text-md');
      expect(cls).not.toContain('text-[16px]');
    });

    it('lg is 16/32 padding, r20, 16px text, 56px min height', () => {
      const { container } = render(<Button size="lg">L</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('min-h-[56px]');
      expect(cls).toContain('px-8');
      expect(cls).toContain('py-4');
      expect(cls).toContain('rounded-xl');
      expect(cls).toContain('text-md');
    });

    it('N: no size keeps the old padding, goes under 44, or has a fixed height that would clip zoomed text', () => {
      for (const size of ['sm', 'md', 'lg'] as const) {
        const classes = btn(render(<Button size={size}>X</Button>).container).className.split(/\s+/);
        expect(classes).not.toContain('py-5');
        if (size !== 'sm') expect(classes).not.toContain('min-h-[44px]');
        expect(classes.filter((c) => /^(h|max-h)-/.test(c))).toEqual([]);
        const min = Number(classes.find((c) => c.startsWith('min-h-['))?.match(/\d+/)?.[0]);
        expect(min).toBeGreaterThanOrEqual(size === 'sm' ? 44 : 48);
      }
    });
  });

  describe('fullWidth', () => {
    it('adds w-full', () => {
      const { container } = render(<Button fullWidth>W</Button>);
      expect(btn(container).className).toContain('w-full');
    });

    it('omits w-full by default', () => {
      const { container } = render(<Button>W</Button>);
      expect(btn(container).className).not.toContain('w-full');
    });
  });

  describe('icons', () => {
    it('renders leftIcon before and rightIcon after the label', () => {
      const { container } = render(
        <Button
          leftIcon={<span data-testid="left">L</span>}
          rightIcon={<span data-testid="right">R</span>}
        >
          Label
        </Button>
      );
      expect(btn(container).textContent).toBe('LLabelR');
      const order = Array.from(btn(container).querySelectorAll('[data-testid]')).map((n) =>
        n.getAttribute('data-testid')
      );
      expect(order).toEqual(['left', 'right']);
    });

    it('renders neither slot when not supplied', () => {
      const { container } = render(<Button>Label</Button>);
      expect(btn(container).textContent).toBe('Label');
    });
  });

  // WCAG 2.4.3: a native `disabled` on the focused button drops keyboard focus
  // to <body>. `busy` keeps it focusable and ignores presses instead.
  describe('busy', () => {
    it('with loading: spinner and aria-busy, but aria-disabled instead of native disabled', () => {
      const { container } = render(
        <Button loading busy>
          Save
        </Button>
      );
      const b = btn(container);
      expect(b.querySelector('.animate-spin')).not.toBeNull();
      expect(b).toHaveAttribute('aria-busy', 'true');
      expect(b).toHaveAttribute('aria-disabled', 'true');
      expect(b).not.toBeDisabled();
    });

    it('keeps focus and ignores clicks and Enter', async () => {
      const { default: userEvent } = await import('@testing-library/user-event');
      const user = userEvent.setup();
      const onClick = vi.fn();
      const { container, rerender } = render(<Button onClick={onClick}>Save</Button>);
      const b = btn(container);
      b.focus();
      rerender(
        <Button onClick={onClick} loading busy>
          Save
        </Button>
      );
      expect(b).toHaveFocus();
      await user.click(b);
      await user.keyboard('{Enter}');
      expect(onClick).not.toHaveBeenCalled();
    });

    it('does not submit its form while busy', async () => {
      const { default: userEvent } = await import('@testing-library/user-event');
      const user = userEvent.setup();
      const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
      const { container } = render(
        <form onSubmit={onSubmit}>
          <Button type="submit" busy>
            Save
          </Button>
        </form>
      );
      await user.click(btn(container));
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('without busy, a press still calls onClick', async () => {
      const { default: userEvent } = await import('@testing-library/user-event');
      const user = userEvent.setup();
      const onClick = vi.fn();
      const { container } = render(<Button onClick={onClick}>Save</Button>);
      await user.click(btn(container));
      expect(onClick).toHaveBeenCalledTimes(1);
    });
  });

  describe('loading', () => {
    it('renders a Spinner, sets aria-busy and disables the button', () => {
      const { container } = render(<Button loading>Save</Button>);
      expect(btn(container).querySelector('.animate-spin')).not.toBeNull();
      expect(btn(container)).toHaveAttribute('aria-busy', 'true');
      expect(btn(container)).toBeDisabled();
    });

    it('keeps the label for assistive tech but hides it visually', () => {
      const { container } = render(<Button loading>Save</Button>);
      const srOnly = btn(container).querySelector('.sr-only');
      expect(srOnly).not.toBeNull();
      expect(srOnly?.textContent).toBe('Save');
    });

    it('keeps the visible label in flow (invisible, not sr-only) so the width holds', () => {
      const { container } = render(<Button loading>Save</Button>);
      const inFlowLabel = btn(container).querySelector('span.invisible');
      expect(inFlowLabel).not.toBeNull();
      expect(inFlowLabel?.textContent).toBe('Save');
      // `sr-only` collapses the box; `invisible` (visibility:hidden) keeps it.
      expect(inFlowLabel?.className).not.toContain('sr-only');
    });

    it('centres the spinner over the hidden label rather than replacing it', () => {
      const { container } = render(<Button loading>Save</Button>);
      expect(btn(container).className).toContain('relative');
      const overlay = btn(container).querySelector('span.absolute.inset-0');
      expect(overlay).not.toBeNull();
      expect(overlay?.className).toContain('place-items-center');
      expect(overlay?.querySelector('.animate-spin')).not.toBeNull();
    });

    it('leaves the accessible name alone — the spinner is decorative', () => {
      const { container } = render(<Button loading>Save</Button>);
      // The regression this guards: a non-decorative Spinner splices its
      // role="status" label in, making the name "Loading… Save" and firing a
      // live region on every press.
      //
      // The matcher is a predicate, not the literal 'Save', because jsdom runs
      // with `css: false` — Tailwind's `invisible` never becomes a computed
      // `visibility: hidden`, so the in-flow label is NOT pruned from the
      // accessibility tree here and the name reads 'Save Save'. A real browser
      // prunes it and computes 'Save'. Either way it must never say "Loading".
      const found = screen.getByRole('button', {
        name: (name) => name.includes('Save') && !/loading/i.test(name),
      });
      expect(found).toBe(btn(container));
      expect(btn(container).querySelector('[role="status"]')).toBeNull();
      expect(btn(container).querySelector('[aria-label]')).toBeNull();
    });

    it('adds no positioning context when idle', () => {
      const { container } = render(<Button>Save</Button>);
      expect(btn(container).className).not.toContain('relative');
      expect(btn(container).querySelector('span.absolute')).toBeNull();
    });

    it('keeps the icons in flow while loading so the width holds there too', () => {
      const { container } = render(
        <Button loading leftIcon={<span data-testid="left">L</span>}>
          Save
        </Button>
      );
      const icon = container.querySelector('[data-testid="left"]');
      expect(icon).not.toBeNull();
      expect(icon?.closest('span.invisible')).not.toBeNull();
    });

    it('sets no aria-busy when not loading', () => {
      const { container } = render(<Button>Save</Button>);
      expect(btn(container)).not.toHaveAttribute('aria-busy');
    });
  });

  describe('disabled', () => {
    it('dims a disabled button to 50% and kills pointer events', () => {
      const { container } = render(<Button disabled>D</Button>);
      const cls = btn(container).className;
      expect(cls).toContain('disabled:opacity-50');
      expect(cls).toContain('disabled:pointer-events-none');
      // 0.4 / 0.6 are banned dim levels (spec §4.5)
      expect(cls).not.toMatch(/opacity-(40|60)\b/);
      expect(btn(container)).toBeDisabled();
    });
  });

  describe('polymorphic `as`', () => {
    it('renders an anchor for as={Link} with `to`', () => {
      render(
        <MemoryRouter>
          <Button as={Link} to="/care">
            Care
          </Button>
        </MemoryRouter>
      );
      const link = screen.getByRole('link', { name: 'Care' });
      expect(link.tagName).toBe('A');
      expect(link).toHaveAttribute('href', '/care');
      expect(link.className).toContain('bg-primary-fill');
    });

    it('never puts type or disabled on a non-button element', () => {
      render(
        <MemoryRouter>
          <Button as={Link} to="/care" disabled>
            Care
          </Button>
        </MemoryRouter>
      );
      const link = screen.getByRole('link', { name: 'Care' });
      expect(link).not.toHaveAttribute('type');
      expect(link).not.toHaveAttribute('disabled');
    });

    it('marks a disabled link with aria-disabled, tabIndex -1 and a static dim', () => {
      render(
        <MemoryRouter>
          <Button as={Link} to="/care" disabled>
            Care
          </Button>
        </MemoryRouter>
      );
      const link = screen.getByRole('link', { name: 'Care' });
      expect(link).toHaveAttribute('aria-disabled', 'true');
      expect(link).toHaveAttribute('tabindex', '-1');
      // :disabled never matches an <a>, so the dim has to be unconditional
      expect(link.className).toContain('opacity-50');
      expect(link.className).toContain('pointer-events-none');
    });

    it('leaves an enabled link untouched', () => {
      render(
        <MemoryRouter>
          <Button as={Link} to="/care">
            Care
          </Button>
        </MemoryRouter>
      );
      const link = screen.getByRole('link', { name: 'Care' });
      expect(link).not.toHaveAttribute('aria-disabled');
      expect(link).not.toHaveAttribute('tabindex');
    });

    it('renders an intrinsic element too', () => {
      const { container } = render(
        <Button as="a" href="/x">
          Anchor
        </Button>
      );
      expect(container.querySelector('a')).not.toBeNull();
      expect(container.querySelector('button')).toBeNull();
    });
  });
});
