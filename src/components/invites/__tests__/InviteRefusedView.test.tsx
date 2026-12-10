import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import type { InviteRefusalReason } from '@/lib/inviteRefusal';
import { InviteRefusedView, refusedActions } from '../InviteRefusedView';

const MESSAGE = 'Hi, my CircleCare invite didn’t work. Could you send me a new link?';

function setup(reason: InviteRefusalReason, signedIn: boolean, extra: Record<string, unknown> = {}) {
  const h = { onSignIn: vi.fn(), onEnterCode: vi.fn(), onRetry: vi.fn(), onNotNow: vi.fn() };
  render(<InviteRefusedView reason={reason} surface="invite_page" signedIn={signedIn} {...h} {...extra} />);
  return h;
}
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);

let refused: ReturnType<typeof vi.spyOn>;
let ask: ReturnType<typeof vi.spyOn>;
let action: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  refused = vi.spyOn(Analytics, 'inviteRefused').mockImplementation(() => undefined);
  ask = vi.spyOn(Analytics, 'askNewLinkTapped').mockImplementation(() => undefined);
  action = vi.spyOn(Analytics, 'inviteRefusedAction').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'share', { value: undefined, configurable: true, writable: true });
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true, writable: true });
});

describe('InviteRefusedView: each reason shows its own title and buttons', () => {
  it.each<[InviteRefusalReason, boolean, string, string[]]>([
    ['used', false, 'This invite has already been used', ['Sign in', 'Ask for a new link']],
    ['used_other_account', true, 'This invite was used by another account', ['Ask for a new link', 'Not now']],
    ['cancelled', false, 'This invite is no longer active', ['Ask for a new link', 'Sign in']],
    ['declined', true, 'This invite is no longer active', ['Ask for a new link', 'Not now']],
    ['unspecified', false, 'This invite can’t be used anymore', ['Sign in', 'Ask for a new link']],
    ['expired', false, 'This invite has expired', ['Ask for a new link', 'Sign in']],
    ['invalid', false, 'We couldn’t find this invite', ['Ask for a new link', 'Sign in']],
    ['network', false, 'We couldn’t check your invite', ['Try again', 'Sign in']],
    ['rate_limited', true, 'We couldn’t check your invite', ['Try again', 'Not now']],
    ['deleted', false, 'This circle is no longer active', ['Sign in']],
    ['taken', false, 'This circle already has a care recipient', ['Ask for a new link', 'Sign in']],
  ])('P4 %s (signedIn=%s)', (reason, signedIn, title, expected) => {
    setup(reason, signedIn);
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    expect(buttons()).toEqual(expected);
  });

  it('P: signed-in invalid offers "Enter the code" as the filled button and runs onEnterCode', async () => {
    const h = setup('invalid', true);
    expect(buttons()).toEqual(['Enter the code', 'Not now']);
    await userEvent.click(screen.getByRole('button', { name: 'Enter the code' }));
    expect(h.onEnterCode).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith('enter_code', 'invalid', 'invite_page');
  });

  it('P: rate limit says "Too many attempts" and retry calls onRetry', async () => {
    const h = setup('rate_limited', false);
    expect(screen.getByText('Too many attempts. Wait a few minutes and try again.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(h.onRetry).toHaveBeenCalledTimes(1);
  });

  it('P: heading is announced (role alert), focus lands on the one filled button, and the refusal is logged once', () => {
    setup('used', false);
    expect(screen.getByRole('alert')).toContainElement(screen.getByRole('heading'));
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveFocus();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledWith('used', 'invite_page', false);
  });

  it('P: used by another account names the viewer’s OWN address only', () => {
    setup('used_other_account', true, { email: 'ana@example.com' });
    expect(screen.getByText('You’re signed in as ana@example.com.')).toBeInTheDocument();
  });

  it('N5: signed in is never offered Sign in; signed out is never offered Not now (every reason)', () => {
    const reasons: InviteRefusalReason[] = [
      'used', 'used_other_account', 'already_member', 'cancelled', 'declined', 'expired',
      'invalid', 'network', 'rate_limited', 'deleted', 'taken', 'unspecified',
    ];
    for (const r of reasons) {
      expect(refusedActions(r, true, true)).not.toContain('signIn');
      expect(refusedActions(r, false, false)).not.toContain('notNow');
    }
  });

  it('N: cancelled and declined never say "used"; the neutral screen never says used / cancelled', () => {
    setup('cancelled', false);
    expect(document.body.textContent).not.toMatch(/already been used|used by another/i);
    cleanup();
    setup('unspecified', false);
    expect(document.body.textContent).not.toMatch(/cancelled|declined|already been used/i);
  });

  it('N4: a non-member screen carries no circle name, code or other person’s email', () => {
    setup('used_other_account', true);
    expect(document.body.textContent).not.toMatch(/@|Rosa|[A-Z0-9]{6}\b.*invite code/);
  });
});

describe('InviteRefusedView: "Ask for a new link"', () => {
  it('P7: opens the share sheet with the fixed message only (no code, link, name) and logs method share', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
    setup('expired', false);
    await userEvent.click(screen.getByRole('button', { name: 'Ask for a new link' }));
    expect(share).toHaveBeenCalledWith({ text: MESSAGE });
    expect(ask).toHaveBeenCalledWith('expired', 'invite_page', 'share');
  });

  it('P7: without a share sheet it copies the message, says so, and logs method copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
    setup('expired', false);
    await userEvent.click(screen.getByRole('button', { name: 'Ask for a new link' }));
    expect(writeText).toHaveBeenCalledWith(MESSAGE);
    expect(await screen.findByRole('button', { name: 'Message copied' })).toBeInTheDocument();
    expect(screen.getByText('Paste it into a text or email to whoever invited you.')).toBeInTheDocument();
    expect(ask).toHaveBeenCalledWith('expired', 'invite_page', 'copy');
  });

  it('N7: dismissing the share sheet sends nothing, changes nothing and shows no error', async () => {
    const share = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' }));
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
    setup('expired', false);
    await userEvent.click(screen.getByRole('button', { name: 'Ask for a new link' }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(writeText).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(screen.queryByText(/Message copied/)).not.toBeInTheDocument();
  });

  it('N6: neither the share message nor any analytics payload carries a code, URL, name or email', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
    setup('used_other_account', true, { email: 'ana@example.com' });
    await userEvent.click(screen.getByRole('button', { name: 'Ask for a new link' }));
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    const payloads = JSON.stringify([share.mock.calls, refused.mock.calls, ask.mock.calls, action.mock.calls]);
    expect(payloads).not.toMatch(/ana@|https?:|\/invite\/|[A-Z0-9]{6,8}"/);
    for (const call of [...refused.mock.calls, ...ask.mock.calls, ...action.mock.calls]) {
      for (const arg of call) expect(['string', 'boolean']).toContain(typeof arg);
    }
  });
});
