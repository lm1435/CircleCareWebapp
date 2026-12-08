import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import i18n from '@/i18n';
import { CircleLinkNotMemberNotice } from '@/components/circles/CircleLinkNotMemberNotice';
import { Analytics } from '@/lib/analytics';

const EN = "That link is for a circle this account isn't in. Sign in with the account that got the email.";

describe('CircleLinkNotMemberNotice', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(Analytics, 'circleLinkNotMember').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    spy.mockRestore();
    await i18n.changeLanguage('en');
  });

  it('POSITIVE: renders the text in a polite status region with a Close button; dismiss calls back', async () => {
    const onDismiss = vi.fn();
    render(<CircleLinkNotMemberNotice source="deep_link" onDismiss={onDismiss} />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(EN);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('POSITIVE: fires circle_link_not_member once with the source and no other property', () => {
    const { rerender } = render(<CircleLinkNotMemberNotice source="email_link" onDismiss={vi.fn()} />);
    rerender(<CircleLinkNotMemberNotice source="email_link" onDismiss={vi.fn()} />);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ source: 'email_link' });
  });

  it('POSITIVE: Spanish copy', async () => {
    await i18n.changeLanguage('es');
    render(<CircleLinkNotMemberNotice source="deep_link" onDismiss={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Ese enlace es de un círculo en el que esta cuenta no está. Inicia sesión con la cuenta que recibió el correo.'
    );
  });

  function Host({ moveFocus = false }: { moveFocus?: boolean }) {
    const [open, setOpen] = useState(true);
    return (
      <main id="main">
        {open && (
          <CircleLinkNotMemberNotice
            source="deep_link"
            onDismiss={() => {
              setOpen(false);
              if (moveFocus) document.getElementById('elsewhere')?.focus();
            }}
          />
        )}
        <h1>Your circles</h1>
        <button id="elsewhere">Elsewhere</button>
      </main>
    );
  }

  it('POSITIVE: Close removes the notice and hands focus to the page heading, not <body>', async () => {
    render(<Host />);
    screen.getByRole('button', { name: 'Close' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('status')).toBeNull();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });

  it('NEGATIVE: focus the host moved on purpose is not stolen by the heading', async () => {
    render(<Host moveFocus />);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveAttribute('tabindex');
  });
});
