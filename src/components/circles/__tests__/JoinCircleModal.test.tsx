import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import i18n from '@/i18n';
import { JoinCircleModal } from '../JoinCircleModal';
import { clickTwice, submitFormTwice } from '@/test/doubleSubmit';

// Web port parity test for mobile's JoinCircleModal. Mocks the lookup/accept
// mutations + toast so the test focuses on the two-step flow:
//   - look up a code (six-box alphanumeric OtpInput) → preview the circle
//     (name / caring for / role)
//   - a bad code surfaces a localized error
//   - accept → toast + close + onJoined(circleId)
//   - "enter a different code" returns to the code entry step

const lookupMutate = vi.fn();
const acceptMutate = vi.fn();
vi.mock('@/hooks/useJoinCircle', () => ({
  useLookupInviteByCode: () => ({ mutate: lookupMutate, isPending: false }),
  useAcceptInviteByCode: () => ({ mutate: acceptMutate, isPending: false }),
}));

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

// R4-5 onboarding funnel — a successful join must report completion (guarded
// inside the mocked module, so here we only assert the wire-up).
const trackOnboardingCompleted = vi.fn();
vi.mock('@/lib/onboardingAnalytics', () => ({
  trackOnboardingCompleted: (path: string) => trackOnboardingCompleted(path),
}));

// WB4 — the join-by-code path previously fired no invite_accepted event at all.
const inviteAccepted = vi.fn();
const inviteRefused = vi.fn();
vi.mock('@/lib/analytics', () => ({
  Analytics: {
    inviteAccepted: (...args: unknown[]) => inviteAccepted(...args),
    inviteRefused: (...args: unknown[]) => inviteRefused(...args),
    inviteRefusedAction: vi.fn(),
    askNewLinkTapped: vi.fn(),
  },
}));

const INVITE = {
  id: 'invite-1',
  invite_code: 'ABC123',
  member_type: 'caregiver' as const,
  circle: { id: 'circle-1', name: "Rose's Circle", recipient_name: 'Rose Meza' },
  invited_by: { email: 'ada@example.com', first_name: 'Ada', last_name: null },
  expires_at: '2026-07-01T00:00:00Z',
};

// The backend's accept `data` (POST /invites/code/:code/accept).
const ACCEPT_RESULT = {
  circle: { id: 'circle-1', name: "Rose's Circle", recipient_name: 'Rose Meza', owner_id: 'o-1' },
  view_only: false,
  message: 'Successfully joined the circle',
};

function renderModal(overrides: Partial<Parameters<typeof JoinCircleModal>[0]> = {}) {
  const onClose = overrides.onClose ?? vi.fn();
  const onJoined = overrides.onJoined ?? vi.fn();
  render(
    <MemoryRouter>
      <JoinCircleModal onClose={onClose} onJoined={onJoined} />
    </MemoryRouter>
  );
  return { onClose, onJoined };
}

// The invite code is ONE text field (1.4.3, mobile parity: 6 OR 8 characters). `codeField` finds it
// by its label; `pasteCode` focuses it and pastes (the field uppercases and strips spaces / dashes).
function codeField(label = 'Invite code'): HTMLInputElement {
  return screen.getByLabelText(new RegExp(`^${label}`)) as HTMLInputElement;
}
const codeGroup = codeField;
function codeBoxes(label = 'Invite code'): HTMLInputElement[] {
  return [codeField(label)];
}

function codeValue(label = 'Invite code') {
  return codeField(label).value;
}

async function pasteCode(
  user: ReturnType<typeof userEvent.setup>,
  code: string,
  label = 'Invite code'
) {
  await user.click(codeField(label));
  await user.paste(code);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('JoinCircleModal', () => {
  // WCAG 2.4.3: Modal always used to grab initial focus for its own close
  // button, which made OtpInput's own `autoFocus` dead on arrival.
  it('focuses the invite-code field on open, not the close button', () => {
    renderModal();
    expect(codeBoxes()[0]).toHaveFocus();
  });

  it('looks up a code (normalized) and previews the circle', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));

    expect(lookupMutate).toHaveBeenCalledWith('ABC123', expect.anything());
    await waitFor(() => expect(screen.getByText("Rose's Circle")).toBeInTheDocument());
    expect(screen.getByText('Rose Meza')).toBeInTheDocument();
    expect(screen.getByText('Ada')).toBeInTheDocument();
    expect(screen.getByText('Your role')).toBeInTheDocument();
    expect(screen.getByText('Caregiver')).toBeInTheDocument();
  });

  it('shows the care-recipient role badge in coral, not terracotta', async () => {
    const user = userEvent.setup();
    const careRecipientInvite = { ...INVITE, member_type: 'care_recipient' as const };
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(careRecipientInvite));
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));

    const badge = await screen.findByText('Care recipient');
    // Coral is warmth/identity, not the terracotta danger tint — this badge
    // is a role label, not an error state.
    expect(badge).toHaveClass('bg-coral-soft', 'text-coral-deep');
  });

  it('shows the caregiver role badge in the neutral default variant, not coral', async () => {
    const user = userEvent.setup();
    // INVITE.member_type is 'caregiver' — distinct branch from the
    // care-recipient test above; guards a mutation that collapses the
    // ternary to always return the same variant.
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));

    const badge = await screen.findByText('Caregiver');
    expect(badge).toHaveClass('bg-line-2', 'text-ink-2');
  });

  it('puts the filled action LAST in DOM order on both steps (ghost before filled)', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    renderModal();

    // Step 1: code entry — ghost "Cancel" before the filled "Find circle".
    let labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.indexOf('Find circle')).toBeGreaterThan(-1);
    expect(labels.indexOf('Cancel')).toBeLessThan(labels.indexOf('Find circle'));

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");

    // Step 2: preview — ghost "Enter a different code" before the filled "Join circle".
    labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.indexOf('Join circle')).toBeGreaterThan(-1);
    expect(labels.indexOf('Enter a different code')).toBeLessThan(labels.indexOf('Join circle'));
  });

  it('collapses the duplicate circle row when the circle is named after the recipient', async () => {
    const user = userEvent.setup();
    const sameName = {
      ...INVITE,
      circle: { ...INVITE.circle, name: 'Grandma', recipient_name: 'Grandma' },
    };
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(sameName));
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));

    // "Caring for" still shows the name; the redundant "Circle" label is gone.
    await waitFor(() => expect(screen.getByText('Caring for')).toBeInTheDocument());
    expect(screen.queryByText('Circle')).not.toBeInTheDocument();
    expect(screen.getByText('Grandma')).toBeInTheDocument();
  });

  it('shows a localized error when the code is invalid', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) =>
      opts?.onError?.({ error: { code: 'INVITE_NOT_FOUND' } })
    );
    renderModal();

    // 6 chars — submit only enables at exactly the normalized code length (R4-2).
    await pasteCode(user, 'BADCOD');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        "We couldn't find that invite code. Double-check it and try again."
      )
    );
    // Still on the code-entry step.
    expect(screen.getByRole('button', { name: 'Find circle' })).toBeInTheDocument();
  });

  it.each([
    ['ERR_NETWORK', { isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' }],
    ['timeout', { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }],
  ])('item 14: a %s on look-up says the connection message, not "invalid code"', async (_n, err) => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onError?.(err));
    renderModal();
    await pasteCode(user, 'BADCOD');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('We couldn\u2019t check your invite')
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Check your connection and try again.');
    expect(screen.getByRole('alert')).not.toHaveTextContent(/couldn.t find that invite code|expired|already been used/);
  });

  it('NEGATIVE item 14: a 404 INVITE_NOT_FOUND still says invalid code; a code-less non-network Error does too', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onError?.(new Error('weird')));
    renderModal();
    await pasteCode(user, 'BADCOD');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent("We couldn't find that invite code.")
    );
  });

  it('accepts the invite → toast, close, and onJoined with the circle id', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    acceptMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(ACCEPT_RESULT));
    const { onClose, onJoined } = renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    await user.click(screen.getByRole('button', { name: 'Join circle' }));

    expect(acceptMutate).toHaveBeenCalledWith('ABC123', expect.anything());
    await waitFor(() => expect(onJoined).toHaveBeenCalledWith('circle-1'));
    expect(onClose).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith("You've joined Rose's Circle.", 'success');
    // R4-5: successful join reports onboarding completion via the join path.
    expect(trackOnboardingCompleted).toHaveBeenCalledWith('joined');
    // WB4 REGRESSION — the code-entry join fired no invite_accepted at all
    // before this fix (only the invite-link and pending-invites paths did).
    expect(inviteAccepted).toHaveBeenCalledWith('circle-1', 'code_entry');
  });

  it('names and opens the circle the accept RESPONSE reports', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    acceptMutate.mockImplementation((_code, opts) =>
      opts?.onSuccess?.({
        ...ACCEPT_RESULT,
        circle: { ...ACCEPT_RESULT.circle, id: 'circle-from-response', name: 'Renamed Circle' },
      })
    );
    const { onJoined } = renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    await user.click(screen.getByRole('button', { name: 'Join circle' }));

    await waitFor(() => expect(onJoined).toHaveBeenCalledWith('circle-from-response'));
    expect(showToast).toHaveBeenCalledWith("You've joined Renamed Circle.", 'success');
  });

  it('a null circle in the response falls back to the looked-up circle', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    acceptMutate.mockImplementation((_code, opts) =>
      opts?.onSuccess?.({ ...ACCEPT_RESULT, circle: null })
    );
    const { onJoined } = renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    await user.click(screen.getByRole('button', { name: 'Join circle' }));

    await waitFor(() => expect(onJoined).toHaveBeenCalledWith('circle-1'));
    expect(showToast).toHaveBeenCalledWith("You've joined Rose's Circle.", 'success');
  });

  it('does NOT report onboarding completion when the accept fails', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    acceptMutate.mockImplementation((_code, opts) =>
      opts?.onError?.({ error: { code: 'INVITE_EXPIRED' } })
    );
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    await user.click(screen.getByRole('button', { name: 'Join circle' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(trackOnboardingCompleted).not.toHaveBeenCalled();
  });

  it('"enter a different code" returns to the code-entry step', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");

    await user.click(screen.getByRole('button', { name: 'Enter a different code' }));

    expect(codeGroup()).toBeInTheDocument();
    expect(screen.queryByText("Rose's Circle")).not.toBeInTheDocument();
  });

  // ── Round 4 (R4-2): code normalization + submit gating ────────────────────
  describe('code entry polish (R4-2)', () => {
    it('normalizes pasted text: uppercase, spaces and dashes stripped', async () => {
      const user = userEvent.setup();
      renderModal();

      await pasteCode(user, 'ab-c 123');

      expect(codeValue()).toBe('ABC123');
    });

    it('enables submit only once all 6 boxes hold a normalized character', async () => {
      const user = userEvent.setup();
      renderModal();

      const submit = screen.getByRole('button', { name: 'Find circle' });

      expect(submit).toBeDisabled();
      await pasteCode(user, 'ABC12');
      expect(submit).toBeDisabled();
      // Focus stays in the one field: the sixth character completes the code.
      await user.paste('3');
      expect(submit).toBeEnabled();
    });

    // 1.4.3: codes are 6 OR 8 characters, in ONE field (mobile parity; no row of boxes).
    it('JM-P1: an 8-character code fills the one field, enables submit and looks up as typed', async () => {
      const user = userEvent.setup();
      lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
      renderModal();
      expect(screen.queryByRole('group', { name: 'Invite code' })).not.toBeInTheDocument();
      await pasteCode(user, 'abcd-2345');
      expect(codeValue()).toBe('ABCD2345');
      const submit = screen.getByRole('button', { name: 'Find circle' });
      expect(submit).toBeEnabled();
      await user.click(submit);
      expect(lookupMutate.mock.calls[0][0]).toBe('ABCD2345');
    });

    it('JM-P2: a legacy 6-character code is complete in the same field (no empty boxes)', async () => {
      const user = userEvent.setup();
      renderModal();
      await pasteCode(user, 'abc123');
      expect(codeValue()).toBe('ABC123');
      expect(screen.getByRole('button', { name: 'Find circle' })).toBeEnabled();
    });

    it('JM-N2: more than 8 characters is cut at 8 (never a 9-character code)', async () => {
      const user = userEvent.setup();
      renderModal();
      await pasteCode(user, 'ABCD23456');
      expect(codeValue()).toBe('ABCD2345');
    });

    it('JM-N1: a 7-character code keeps submit disabled', async () => {
      const user = userEvent.setup();
      renderModal();
      await pasteCode(user, 'ABCD234');
      expect(screen.getByRole('button', { name: 'Find circle' })).toBeDisabled();
      expect(lookupMutate).not.toHaveBeenCalled();
    });

    it('looks up with the normalized code', async () => {
      const user = userEvent.setup();
      lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
      renderModal();

      await pasteCode(user, 'a b-c1 2-3');
      await user.click(screen.getByRole('button', { name: 'Find circle' }));

      expect(lookupMutate).toHaveBeenCalledWith('ABC123', expect.anything());
    });
  });

  // ── Round 4 (R4-2): clipboard paste assist ────────────────────────────────
  // navigator.clipboard is mocked directly and the button driven with
  // fireEvent — userEvent.setup() installs its own clipboard stub, which would
  // clobber the mock.
  describe('clipboard paste assist (R4-2)', () => {
    const readText = vi.fn();

    beforeEach(() => {
      readText.mockReset();
      Object.defineProperty(navigator, 'clipboard', {
        value: { readText },
        configurable: true,
      });
    });

    afterEach(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: undefined,
        configurable: true,
      });
    });

    it('reads the clipboard ON CLICK and fills a normalized 6-char code', async () => {
      readText.mockResolvedValue('ab-c 123');
      renderModal();

      // Never read before the click.
      expect(readText).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Paste code' }));

      await waitFor(() => expect(codeValue()).toBe('ABC123'));
      expect(readText).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Find circle' })).toBeEnabled();
    });

    it('shows the inline no-code hint when the clipboard has no 6-char code', async () => {
      readText.mockResolvedValue('Your code is ABC123');
      renderModal();

      fireEvent.click(screen.getByRole('button', { name: 'Paste code' }));

      await waitFor(() =>
        expect(
          screen.getByText("We didn't find an invite code on your clipboard.")
        ).toBeInTheDocument()
      );
      // Field untouched, no error alert — just the quiet hint.
      expect(codeValue()).toBe('');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('swallows clipboard permission rejection silently (no hint, no error)', async () => {
      readText.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
      renderModal();

      fireEvent.click(screen.getByRole('button', { name: 'Paste code' }));

      await waitFor(() => expect(readText).toHaveBeenCalledTimes(1));
      expect(
        screen.queryByText("We didn't find an invite code on your clipboard.")
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(codeValue()).toBe('');
    });

    it('hides the paste button when clipboard read is unavailable', () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: undefined,
        configurable: true,
      });
      renderModal();

      expect(screen.queryByRole('button', { name: 'Paste code' })).not.toBeInTheDocument();
      // The rest of the form is unaffected.
      expect(codeGroup()).toBeInTheDocument();
    });
  });
  // ── CIRCLE_ARCHIVED / CARE_RECIPIENT_EXISTS (mobile parity) ───────────────
  //
  // The backend now refuses both invite paths for a circle its owner deleted
  // (400 CIRCLE_ARCHIVED) and a second care-recipient accept
  // (400 CARE_RECIPIENT_EXISTS). Neither was mapped here, so both fell through
  // to "We couldn't find that invite code. Double-check it and try again." —
  // which sends the invitee hunting for a typo that does not exist.
  describe('archived circle / existing care recipient', () => {
    // The i18n instance is a module singleton; hand it back in English or every
    // later assertion in this file drifts.
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    // The control labels are themselves translated, so the ES case drives the
    // same flow through the Spanish ones.
    const EN = { codeLabel: 'Invite code', lookUp: 'Find circle', join: 'Join circle' };
    const ES = {
      codeLabel: 'Código de invitación',
      lookUp: 'Buscar círculo',
      join: 'Unirte al círculo',
    };
    type Labels = typeof EN;

    async function failLookupWith(code: string, L: Labels = EN) {
      const user = userEvent.setup();
      lookupMutate.mockImplementation((_c, opts) => opts?.onError?.({ error: { code } }));
      renderModal();
      await pasteCode(user, 'ABC123', L.codeLabel);
      await user.click(screen.getByRole('button', { name: L.lookUp }));
      return screen.findByRole('alert');
    }

    async function failAcceptWith(code: string, L: Labels = EN) {
      const user = userEvent.setup();
      lookupMutate.mockImplementation((_c, opts) => opts?.onSuccess?.(INVITE));
      acceptMutate.mockImplementation((_c, opts) => opts?.onError?.({ error: { code } }));
      renderModal();
      await pasteCode(user, 'ABC123', L.codeLabel);
      await user.click(screen.getByRole('button', { name: L.lookUp }));
      await screen.findByText("Rose's Circle");
      await user.click(screen.getByRole('button', { name: L.join }));
      return screen.findByRole('alert');
    }

    it('explains CIRCLE_ARCHIVED on look-up instead of blaming the code', async () => {
      const alert = await failLookupWith('CIRCLE_ARCHIVED');

      expect(alert).toHaveTextContent('This circle is no longer active');
      expect(alert).toHaveTextContent('The invite can\u2019t be used. Ask whoever invited you to check with the circle owner.');
      // The specific reason REPLACES the generic "double-check it" copy.
      expect(alert).not.toHaveTextContent('Double-check it');
    });

    it('explains CIRCLE_ARCHIVED on accept', async () => {
      const alert = await failAcceptWith('CIRCLE_ARCHIVED');

      expect(alert).toHaveTextContent('This circle is no longer active');
      expect(alert).toHaveTextContent('The invite can\u2019t be used. Ask whoever invited you to check with the circle owner.');
      expect(alert).not.toHaveTextContent("We couldn't join this circle");
    });

    it('explains CARE_RECIPIENT_EXISTS on accept', async () => {
      const alert = await failAcceptWith('CARE_RECIPIENT_EXISTS');

      expect(alert).toHaveTextContent('This circle already has a care recipient');
      expect(alert).toHaveTextContent('Ask whoever invited you to send a caregiver invite instead.');
      expect(alert).not.toHaveTextContent("We couldn't join this circle");
    });

    // The key-parity audit proves a Spanish key EXISTS; only reading it proves
    // it is the right sentence.
    it('renders both new codes in Spanish', async () => {
      await i18n.changeLanguage('es');

      const archived = await failLookupWith('CIRCLE_ARCHIVED', ES);
      expect(archived).toHaveTextContent('Este círculo ya no está activo');
      expect(archived).toHaveTextContent('Pídele a quien te invitó que consulte con la persona titular del círculo.');

      cleanup();
      vi.clearAllMocks();

      const recipient = await failAcceptWith('CARE_RECIPIENT_EXISTS', ES);
      expect(recipient).toHaveTextContent('Este círculo ya tiene una persona cuidada');
      expect(recipient).toHaveTextContent('Pídele a quien te invitó que te envíe una invitación de cuidador.');
    });

    // Guards the fallback the two new cases were carved out of: an UNMAPPED
    // code must still read as the generic message, on both steps.
    it('an unmapped code stays inline on look-up; a server error is the network state, never invalid', async () => {
      const lookupAlert = await failLookupWith('SOMETHING_NEW');
      expect(lookupAlert).toHaveTextContent(
        "We couldn't find that invite code. Double-check it and try again."
      );

      cleanup();
      vi.clearAllMocks();

      const acceptAlert = await failAcceptWith('SERVER_ERROR');
      expect(acceptAlert).toHaveTextContent('We couldn\u2019t check your invite');
      expect(acceptAlert).not.toHaveTextContent(/expired|already been used|no longer active/);
    });
  });
});

// Regression — double submit. Both steps hit rate-limited invite endpoints
// (`inviteGuessRateLimit` per IP + `inviteRedeemRateLimit` per user) and both
// buttons were protected only by `loading={...isPending}`, which React commits
// a render after the press that would double-fire them.
describe('JoinCircleModal — double-submit guard', () => {
  it('looks a code up exactly ONCE when the form is submitted twice in the same tick', async () => {
    const user = userEvent.setup();
    // In flight: no callback fires, so the guard is still held on the second
    // submit.
    lookupMutate.mockImplementation(() => {});
    const { container } = render(
      <MemoryRouter>
        <JoinCircleModal onClose={vi.fn()} onJoined={vi.fn()} />
      </MemoryRouter>
    );

    await pasteCode(user, 'abc123');
    await submitFormTwice(
      container.querySelector('#join-circle-code-form') as HTMLFormElement
    );

    expect(lookupMutate).toHaveBeenCalledTimes(1);
  });

  // THE OTHER HALF OF THE GUARD. Every mock above fires `onSuccess`/`onError`
  // and never `onSettled` — where both guards are released — so deleting either
  // `release()` stayed green in this file. React Query runs `onSettled` after
  // `onError`; these mocks do the same, and the second press must go through.
  it('lets the user look a code up again after a failed lookup', async () => {
    const user = userEvent.setup();
    lookupMutate
      .mockImplementationOnce((_code, opts) => {
        opts?.onError?.({ error: { code: 'SERVER_ERROR' } });
        opts?.onSettled?.();
      })
      .mockImplementationOnce((_code, opts) => {
        opts?.onSuccess?.(INVITE);
        opts?.onSettled?.();
      });
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(lookupMutate).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Rose's Circle")).toBeInTheDocument();
  });

  // …AND AFTER A SUCCESSFUL ONE. A lookup success does not unmount anything —
  // it swaps to the preview, and "Enter a different code" swaps back — so the
  // guard has to come back on success too. A release wired only into `onError`
  // passed the failure test above and left "Find circle" dead the moment the
  // user backed out of a preview to try another code.
  it('lets the user look a code up again after a SUCCESSFUL lookup and going back', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => {
      opts?.onSuccess?.(INVITE);
      opts?.onSettled?.();
    });
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    expect(lookupMutate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Enter a different code' }));
    // Back on the entry step with the code still filled in (a precondition —
    // otherwise the disabled button, not the guard, would block the retry).
    expect(codeValue()).toBe('ABC123');
    const findCircle = screen.getByRole('button', { name: 'Find circle' });
    expect(findCircle).toBeEnabled();

    await user.click(findCircle);

    expect(lookupMutate).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Rose's Circle")).toBeInTheDocument();
  });

  it('lets the user press Join circle again after a failed accept', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => {
      opts?.onSuccess?.(INVITE);
      opts?.onSettled?.();
    });
    acceptMutate
      .mockImplementationOnce((_code, opts) => {
        opts?.onError?.({ error: { code: 'SERVER_ERROR' } });
        opts?.onSettled?.();
      })
      .mockImplementationOnce((_code, opts) => {
        opts?.onSuccess?.(ACCEPT_RESULT);
        opts?.onSettled?.();
      });
    const { onJoined } = renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    await user.click(screen.getByRole('button', { name: 'Join circle' }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(acceptMutate).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(onJoined).toHaveBeenCalledWith('circle-1'));
  });

  it('accepts exactly ONCE when Join circle is pressed twice in the same tick', async () => {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) => opts?.onSuccess?.(INVITE));
    acceptMutate.mockImplementation(() => {});
    renderModal();

    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");

    await clickTwice(screen.getByRole('button', { name: 'Join circle' }));

    expect(acceptMutate).toHaveBeenCalledTimes(1);
  });
});

// THE SENDER TYPED THEIR OWN CODE (2026-10-17) — parity with mobile. "Join
// circle" could only answer ALREADY_MEMBER (and, before the backend fix, burned
// the invite). `viewer_relationship` now drives a calm note + "Go to circle".
describe('JoinCircleModal — own / already-member invite code', () => {
  async function reach(viewer_relationship: string | undefined) {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_code, opts) =>
      opts?.onSuccess?.({ ...INVITE, viewer_relationship })
    );
    const handlers = renderModal();
    await pasteCode(user, 'abc123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    return { user, ...handlers };
  }

  it('the sender sees "your own invite link", no Join, and Go to circle opens it', async () => {
    const { user, onClose, onJoined } = await reach('inviter');
    expect(screen.getByText('This is your own invite link')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join circle' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Go to circle' }));
    expect(onClose).toHaveBeenCalled();
    expect(onJoined).toHaveBeenCalledWith('circle-1');
    expect(acceptMutate).not.toHaveBeenCalled();
  });

  it('an existing member sees "already in this circle", no Join', async () => {
    await reach('member');
    expect(screen.getByText("You're already in this circle")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join circle' })).not.toBeInTheDocument();
  });

  it('"none" / an older backend keeps Join', async () => {
    await reach(undefined);
    expect(screen.getByRole('button', { name: 'Join circle' })).toBeInTheDocument();
    expect(screen.queryByText('This is your own invite link')).not.toBeInTheDocument();
  });
});

// ── 1.4.6: refused codes in the join dialog ─────────────────────────────────
describe('JoinCircleModal — refusal states (1.4.6)', () => {
  async function failLookup(err: unknown) {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_c, opts) => opts?.onError?.(err));
    const handlers = renderModal();
    await pasteCode(user, 'ABC123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    return { user, ...handlers };
  }

  it('P4 a used code (detail used) shows "used by another account" with "Enter a different code", no Sign in', async () => {
    const { user } = await failLookup({ error: { code: 'INVITE_ALREADY_USED', detail: 'used' } });
    expect(await screen.findByRole('heading', { name: 'This invite was used by another account' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(inviteRefused).toHaveBeenCalledWith('used_other_account', 'join_dialog', true);
    // The typed code is kept when going back to the code step.
    await user.click(screen.getByRole('button', { name: 'Enter a different code' }));
    expect(codeValue()).toBe('ABC123');
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
  });

  it('N2 old server (no detail): neutral screen, never "used"', async () => {
    await failLookup({ error: { code: 'INVITE_ALREADY_USED' } });
    expect(await screen.findByRole('heading', { name: 'This invite can’t be used anymore' })).toBeInTheDocument();
    expect(screen.queryByText(/already been used/i)).not.toBeInTheDocument();
  });

  it('P5 a member opening a used share link goes into that circle, no refusal screen', async () => {
    const { onJoined, onClose } = await failLookup({
      error: { code: 'INVITE_ALREADY_USED', detail: 'used', member_of: { circle_id: 'c-9', circle_name: 'Rosa' } },
    });
    await waitFor(() => expect(onJoined).toHaveBeenCalledWith('c-9'));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
  });

  it('N a typed code that is simply wrong stays inline under the field, code kept', async () => {
    await failLookup({ error: { code: 'INVITE_NOT_FOUND' } });
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't find that invite code.");
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
    expect(codeValue()).toBe('ABC123');
  });

  it('N4 a non-member never sees a circle name on the refused screen', async () => {
    await failLookup({ error: { code: 'INVITE_ALREADY_USED', detail: 'used', circle_name: "Rose's Circle" } });
    await screen.findByTestId('invite-refused');
    expect(document.body.textContent).not.toContain("Rose's Circle");
  });
});

// ── 1.4.6 review: only definite invite refusals become a refused view ───────
describe('JoinCircleModal — accept errors that stay inline (1.4.6)', () => {
  async function failAccept(err: unknown) {
    const user = userEvent.setup();
    lookupMutate.mockImplementation((_c, opts) => opts?.onSuccess?.(INVITE));
    acceptMutate.mockImplementation((_c, opts) => opts?.onError?.(err));
    renderModal();
    await pasteCode(user, 'ABC123');
    await user.click(screen.getByRole('button', { name: 'Find circle' }));
    await screen.findByText("Rose's Circle");
    await user.click(screen.getByRole('button', { name: 'Join circle' }));
    return user;
  }

  it.each([
    ['ALREADY_MEMBER', { error: { code: 'ALREADY_MEMBER' } }],
    ['USER_NOT_FOUND', { error: { code: 'USER_NOT_FOUND' } }],
    ['a validation 400 without a code', { response: { status: 400 } }],
    ['an Error without a code', new Error('weird')],
  ])('N %s on accept stays inline, no refused view', async (_n, err) => {
    await failAccept(err);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
    expect(inviteRefused).not.toHaveBeenCalled();
    // still on the preview with the Join button
    expect(screen.getByRole('button', { name: 'Join circle' })).toBeInTheDocument();
  });

  it('P INVITE_ALREADY_USED without detail on accept goes to the neutral refused view', async () => {
    await failAccept({ error: { code: 'INVITE_ALREADY_USED' } });
    expect(await screen.findByRole('heading', { name: 'This invite can’t be used anymore' })).toBeInTheDocument();
  });

  it('P "Enter a different code" logs invite_refused_action enter_code', async () => {
    const { Analytics } = await import('@/lib/analytics');
    const user = await failAccept({ error: { code: 'INVITE_ALREADY_USED', detail: 'used' } });
    await user.click(await screen.findByRole('button', { name: 'Enter a different code' }));
    expect(Analytics.inviteRefusedAction).toHaveBeenCalledWith('enter_code', 'used_other_account', 'join_dialog');
  });
});
