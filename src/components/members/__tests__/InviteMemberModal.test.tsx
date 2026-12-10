import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { InviteMemberModal } from '../InviteMemberModal';
import { MemoryRouter } from 'react-router-dom';
import { submitFormTwice } from '@/test/doubleSubmit';
import { Analytics } from '@/lib/analytics';

// ── Hook mocks ──────────────────────────────────────────────────────────────
const mutate = vi.fn();
vi.mock('@/hooks/useInvites', () => ({
  useCreateInvite: () => ({ mutate, isPending: false }),
}));

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

// The cap note renders an inline "Upgrade" button only when web billing is
// configured; force it on so the button is testable.
vi.mock('@/lib/webBillingConfig', () => ({ isWebBillingConfigured: () => true }));

// The cap note's Upgrade button routes via useNavigate — stub it so the modal
// can render outside a Router and we can assert the destination.
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

/**
 * The app's current UI language, as the modal sees it.
 *
 * The modal reads `useTranslation().i18n.language` to decide whether the
 * shared link needs the `?lang=es` link-preview marker. We override ONLY that
 * property rather than calling `i18n.changeLanguage('es')`, on purpose: the
 * real switch lazily imports the whole Spanish bundle and suspends, and would
 * turn every label query in this file ("Send invitation", "Copy link") Spanish.
 * The contract under test is "the component reads the app language and marks
 * the URL", and this exercises exactly that, with English labels intact.
 *
 * `Object.create` keeps the real i18next instance as the prototype, so
 * anything else reading off `i18n` still gets the genuine methods.
 */
let appLanguage = 'en';
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return {
    ...actual,
    useTranslation: (...args: Parameters<typeof actual.useTranslation>) => {
      const result = actual.useTranslation(...args);
      // Patch in place, not `{ ...result }`: react-i18next returns an ARRAY
      // with `t`/`i18n`/`ready` attached, and spreading it into a plain object
      // silently breaks `const [t] = useTranslation()` for every component in
      // the tree by dropping Symbol.iterator.
      Object.defineProperty(result, 'i18n', {
        value: Object.create(result.i18n, {
          language: { value: appLanguage, enumerable: true },
        }) as typeof result.i18n,
        configurable: true,
      });
      return result;
    },
  };
});

const CIRCLE_ID = 'circle-1';

// The daily-update line is gated on the server's rollout flag (one date-less read).
let dailyUpdateOn = true;
vi.mock('@/hooks/useDailyUpdate', () => ({ useDailyUpdateEnabled: () => dailyUpdateOn }));

beforeEach(() => {
  vi.clearAllMocks();
  appLanguage = 'en';
  dailyUpdateOn = true;
});

describe('InviteMemberModal — email-required', () => {
  it('the email is required: asterisk on its label, aria-required on the input', () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    expect(document.getElementById('invite-email')).toHaveAttribute('aria-required', 'true');
    expect(document.querySelector('label[for="invite-email"]')).toHaveTextContent('*');
  });

  it('disables the send button until an email is entered', async () => {
    const user = userEvent.setup();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Send invitation' })).toBeDisabled();

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    expect(screen.getByRole('button', { name: 'Send invitation' })).toBeEnabled();
  });

  it('blocks the invite on a malformed email', async () => {
    const user = userEvent.setup();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByText('Please enter a valid email address.')).toBeInTheDocument();
  });

  /**
   * This used to assert "then closes", and closing on success is precisely what
   * made email the only way an invite could reach anyone: the inviter never saw
   * the link, so they could not text it. Measured acceptance was 13% (71 sent /
   * 9 accepted). The modal now stays open on the share step.
   *
   * WHITESPACE: this pins the OUTCOME (spaces typed around the address never
   * reach the request), not the component's own `.trim()` calls. jsdom — like
   * every browser — sanitizes a `type="email"` value, stripping surrounding
   * whitespace before React's onChange sees it, so those calls are not
   * observable through the field at all (removing both stays green).
   */
  it('sends an invite with the email (surrounding spaces never reach the request) and member_type, then offers the link', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onSuccess?.({ invite: { invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' } })
    );
    const onClose = vi.fn();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={onClose} />);

    await user.type(screen.getByLabelText(/^Email/), '  ana@example.com  ');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toEqual({
      email: 'ana@example.com',
      member_type: 'caregiver',
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.getByText('https://my.circlecare.app/invite/ABC123')).toBeInTheDocument();
  });

  // Done used to sit next to "Invite another person" in the sent-step footer.
  // The Modal's × already closes the dialog and there is no unsaved state
  // left to protect once the invite has sent, so Done is gone — Send
  // another is the only footer action, and closing goes through the ×.
  it('the sent step is announced: its title is a heading and takes focus (WCAG 4.1.3 / 2.4.3)', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onSuccess?.({ invite: { invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' } })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(screen.getByRole('heading', { name: 'Invitation sent' })).toHaveFocus();
  });

  it('drops Done from the sent step — Send another only, closes via the ×', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onSuccess?.({ invite: { invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' } })
    );
    const onClose = vi.fn();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={onClose} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Invite another person' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // The footer's filled-button count on each step — scoped to the footer
  // container so it can't be satisfied by the BODY's "Copy link" primary on
  // the sent step (an unscoped, document-wide count was passing for the
  // wrong reason: it was counting that body button, not anything in the
  // footer). The Modal shell's footer wrapper has a stable, distinguishing
  // class combination — `shrink-0` + `justify-end` together appear ONLY on
  // that div (the header uses `shrink-0` alone; nothing else in the dialog
  // pairs it with `justify-end`).
  it('has the expected filled-button count in the footer, before and after sending', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onSuccess?.({ invite: { invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' } })
    );
    const { container } = render(
      <InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
    );

    // Exact token match, not a substring check: a ghost button's
    // `hover:bg-moss-soft` class would also satisfy a naive
    // `.includes('bg-moss')` (it's a literal substring), misclassifying a
    // ghost button as filled.
    const FILLED_CLASSES = new Set(['bg-primary-fill', 'bg-terracotta-soft']);
    const countFilledInFooter = () => {
      const footer = container.querySelector('.shrink-0.justify-end');
      if (!footer) throw new Error('footer container not found');
      return within(footer as HTMLElement)
        .getAllByRole('button')
        .filter((button) => button.className.split(/\s+/).some((cls) => FILLED_CLASSES.has(cls)))
        .length;
    };

    // Form step: "Send invitation" is the one filled primary.
    expect(countFilledInFooter()).toBe(1);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    await screen.findByRole('button', { name: 'Copy link' });
    // Sent step: "Send another" is ghost-only, no Done — zero filled buttons
    // in the footer (the body's "Copy link" primary is scoped out).
    expect(countFilledInFooter()).toBe(0);
  });

  it('passes the chosen role through for a non-self-care circle', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) => opts?.onSuccess?.());
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Care Recipient/i }));
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(mutate.mock.calls[0][0]).toEqual({
      email: 'ana@example.com',
      member_type: 'care_recipient',
    });
  });

  it('hides the role switch, its heading and its description for a self-care circle', () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Care Recipient/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Who are you inviting?' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('invite-role-description')).toBeNull();
    // The self-care subtitle speaks to the owner instead.
    expect(
      screen.getByText('Add family, a friend or a paid caregiver to help support you')
    ).toBeInTheDocument();
  });

  it('surfaces the free-tier cap note when the invite is rejected with 402', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onError?.({ error: { code: 'SUBSCRIPTION_REQUIRED' } })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/up to two caregivers\. Upgrade to Premium/i);
    });
  });

  // A `pending_invite_seat` 402 is recoverable (cancel the blocking invite), so
  // the in-modal note must explain that instead of leaving a generic cap upsell
  // that contradicts the hook's toast.
  it('names the blocking invitee instead of the cap upsell on a pending_invite_seat 402', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onError?.({
        error: {
          code: 'SUBSCRIPTION_REQUIRED',
          details: {
            reason: 'pending_invite_seat',
            active_caregivers: 1,
            caregiver_limit: 2,
            blocking_invite: { id: 'inv-2', invited_email: 'blocked@example.com' },
          },
        },
      })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    // role="alert" — the note is announced, not just visible.
    const note = await screen.findByRole('alert');
    expect(note).toHaveTextContent('blocked@example.com');
    expect(note).toHaveTextContent(/Cancel it under Pending invites/i);
    expect(note).not.toHaveTextContent(/Free circles include up to two caregivers/i);
  });

  it('falls back to a nameless pending-seat note when blocking_invite is missing', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onError?.({
        error: {
          code: 'SUBSCRIPTION_REQUIRED',
          details: { reason: 'pending_invite_seat', blocking_invite: null },
        },
      })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    const note = await screen.findByRole('alert');
    expect(note).toHaveTextContent(/held by another pending invite/i);
  });

  it('keeps the cap upsell for a members_full 402', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onError?.({
        error: {
          code: 'SUBSCRIPTION_REQUIRED',
          details: { reason: 'members_full', blocking_invite: null },
        },
      })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /up to two caregivers\. Upgrade to Premium/i
      );
    });
  });

  it('routes to /upgrade from the cap note when web billing is configured', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onError?.({ error: { code: 'SUBSCRIPTION_REQUIRED' } })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    const upgrade = await screen.findByRole('button', { name: 'Upgrade' });
    await user.click(upgrade);

    // 'invite_cap', NOT the shared 'capacity': the seat cap is the one limit
    // moment the invite funnel is read on (lib/paywallContext.ts).
    expect(navigate).toHaveBeenCalledWith('/upgrade', {
      state: { paywallContext: 'invite_cap' },
    });
    expect(navigate).not.toHaveBeenCalledWith('/upgrade', {
      state: { paywallContext: 'capacity' },
    });
  });
});

/**
 * The cap card appearing IS the limit moment, and until now it fired nothing:
 * `plan_selection_viewed` only counts the people who then pressed Upgrade, so
 * the denominator — how many inviters hit the cap at all — was invisible.
 * `invite_cap_reached` is that denominator. It must fire exactly once per
 * time the card appears, never on a plain re-render.
 */
describe('InviteMemberModal — invite_cap_reached', () => {
  const capReached = vi.spyOn(Analytics, 'inviteCapReached');

  async function rejectWith402(details?: Record<string, unknown>): Promise<void> {
    const user = userEvent.setup();
    // onSettled too: it releases the double-submit guard, as the real
    // mutation does, so a second attempt can reach the server.
    mutate.mockImplementation((_vars, opts) => {
      opts?.onError?.({ error: { code: 'SUBSCRIPTION_REQUIRED', details } });
      opts?.onSettled?.();
    });
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    await screen.findByRole('alert');
  }

  it('fires exactly once, with no arguments (no circle id), when the cap card appears after a 402', async () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    expect(capReached).not.toHaveBeenCalled();

    await rejectWith402();

    expect(capReached).toHaveBeenCalledTimes(1);
    expect(capReached).toHaveBeenCalledWith();
  });

  it('does not fire again on a re-render that leaves the card in place', async () => {
    const user = userEvent.setup();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await rejectWith402();

    // Typing re-renders the modal several times; the card stays as it was.
    await user.type(screen.getByLabelText(/^Email/), 'x');
    await user.click(screen.getByRole('button', { name: /Care Recipient/i }));
    expect(screen.getByRole('alert')).toBeInTheDocument();

    expect(capReached).toHaveBeenCalledTimes(1);
  });

  it('fires once more when a SECOND attempt hits the cap again', async () => {
    const user = userEvent.setup();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await rejectWith402();

    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    await screen.findByRole('alert');

    expect(capReached).toHaveBeenCalledTimes(2);
  });

  it('counts the recoverable pending-seat card as a cap reached too', async () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await rejectWith402({
      reason: 'pending_invite_seat',
      blocking_invite: { id: 'inv-2', invited_email: 'blocked@example.com' },
    });

    expect(capReached).toHaveBeenCalledTimes(1);
    expect(capReached).toHaveBeenCalledWith();
  });

  it('never fires for a failure that is not the cap, nor on open', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onError?.({ error: { code: 'ALREADY_MEMBER' } })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(capReached).not.toHaveBeenCalled();
  });

  it('leaves invite_started on open exactly as it was', () => {
    const started = vi.spyOn(Analytics, 'inviteStarted');
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    expect(started).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledWith(CIRCLE_ID);
    expect(capReached).not.toHaveBeenCalled();
  });
});


/**
 * Sharing the invite link from the web.
 *
 * The webapp had no share or copy at all: it closed on success, so the inviter
 * never saw the link and email was the ONLY way an invite could reach anyone.
 * Measured acceptance was 13% (71 sent / 9 accepted since 2026-08-10), and only
 * 8 of 31 circles ever gained a second member.
 *
 * Unlike mobile, COPY is the primary action here and share is the enhancement:
 * navigator.share exists on iOS Safari and Android Chrome and largely not on
 * desktop, so a share-only design would leave desktop users with nothing.
 */
describe('InviteMemberModal — sharing the link', () => {
  const succeedWith = (invite: Record<string, unknown>) =>
    mutate.mockImplementation((_vars, opts) => opts?.onSuccess?.({ invite }));

  /**
   * `userEvent.setup()` installs its OWN navigator.clipboard stub, so any stub
   * applied before it is silently replaced — which is why the copy assertions
   * saw zero calls. Stubs are therefore applied AFTER setup, here.
   */
  async function sendInvite(navStubs: Record<string, unknown> = {}) {
    const user = userEvent.setup();
    stubNavigator(navStubs);
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    return user;
  }

  /**
   * jsdom exposes navigator.clipboard as a GETTER-ONLY property, so
   * Object.assign throws "Cannot set property clipboard". defineProperty is the
   * supported way to stub it, and both stubs are removed after each test so a
   * share-capable case cannot leak into the desktop case below.
   */
  const stubNavigator = (props: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(props)) {
      Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
    }
  };

  afterEach(() => {
    for (const key of ['share', 'clipboard']) {
      if (key in navigator) {
        Object.defineProperty(navigator, key, { value: undefined, configurable: true, writable: true });
      }
    }
  });

  it('copies the server-provided link', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    succeedWith({ invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' });

    const user = await sendInvite({ clipboard: { writeText } });
    await user.click(screen.getByRole('button', { name: 'Copy link' }));

    expect(writeText).toHaveBeenCalledWith('https://my.circlecare.app/invite/ABC123');
  });

  // a11y audit 2026-09-29 (WCAG 4.1.3): "Link copied" is a status message and
  // must reach a live region, not only the focused button's changing label.
  it('announces "Link copied" through a status region', async () => {
    succeedWith({ invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' });
    const user = await sendInvite({ clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() =>
      expect(
        screen.getAllByRole('status').some((node) => node.textContent === 'Link copied')
      ).toBe(true)
    );
  });

  /**
   * A backend older than the release that added `invite_url` sends nothing. A
   * button that copies "undefined" is worse than no button.
   */
  it('falls back to a link built from the code when the backend sends no invite_url', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    succeedWith({ invite_code: 'XYZ789' });

    const user = await sendInvite({ clipboard: { writeText } });
    await user.click(screen.getByRole('button', { name: 'Copy link' }));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/invite/XYZ789`);
  });

  /** Desktop has no Web Share API — the button must not be offered at all. */
  it('hides Share where navigator.share does not exist', async () => {
    succeedWith({ invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' });

    await sendInvite({ clipboard: { writeText: vi.fn() } });

    expect(screen.queryByRole('button', { name: 'Share invite link' })).toBeNull();
    // Copy is always available, which is why it is the primary action.
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
  });

  it('offers Share where the Web Share API exists, and passes the link', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    succeedWith({ invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' });

    const user = await sendInvite({ share, clipboard: { writeText: vi.fn() } });
    await user.click(screen.getByRole('button', { name: 'Share invite link' }));

    expect(share).toHaveBeenCalledTimes(1);
    // POSITIVE (owner 2026-12-01, mobile's buildInviteShareContent): the link is its OWN item, so Messages
    // builds the preview card; the sentence is still there.
    expect(share.mock.calls[0][0].url).toBe('https://x/invite/ABC123');
    expect(share.mock.calls[0][0].text).toMatch(/^Join me on CircleCare to help coordinate care for .+\.$/);
    // NEGATIVE: the link is not ALSO buried in the text (the recipient would see it twice, and no card).
    expect(share.mock.calls[0][0].text).not.toMatch(/https?:\/\//);
    // No `title`: Safari/Android prepend `title` to the text,
    // which stacked a second line over the sentence in Messages.
    expect(share.mock.calls[0][0]).not.toHaveProperty('title');
  });

  /**
   * navigator.share REJECTS on cancel. That must not surface as an error.
   *
   * Each consequence is asserted on its own. "Copy link is still there" alone
   * held whatever the handler did — a rejection escaping the click handler only
   * failed through vitest's global unhandled-error check, never through this
   * test — so the rejection is now listened for explicitly, and a dismissal is
   * checked not to be COUNTED as a share (the event must mean a completed one).
   */
  it('survives the user dismissing the share sheet', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Abort', 'AbortError'));
    succeedWith({ invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' });
    const shared = vi.spyOn(Analytics, 'inviteLinkShared');
    // tsconfig carries no Node types; the runner's `process` is there regardless.
    type Listener = (reason: unknown) => void;
    const nodeProcess = (
      globalThis as unknown as {
        process: { on: (e: string, l: Listener) => void; off: (e: string, l: Listener) => void };
      }
    ).process;
    const unhandled = vi.fn<Listener>();
    nodeProcess.on('unhandledRejection', unhandled);

    try {
      const user = await sendInvite({ share, clipboard: { writeText: vi.fn() } });
      await user.click(screen.getByRole('button', { name: 'Share invite link' }));
      // Let the rejected share settle and Node's unhandled-rejection check run.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(share).toHaveBeenCalledTimes(1);
      // Caught — not left to escape the click handler.
      expect(unhandled).not.toHaveBeenCalled();
      // A dismissal is not a share.
      expect(shared).not.toHaveBeenCalled();
      // Nothing interrupts the user over it.
      expect(showToast).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).toBeNull();
      // Still usable — the link did not disappear with the sheet.
      expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
      expect(screen.getByText('https://x/invite/ABC123')).toBeInTheDocument();
    } finally {
      nodeProcess.off('unhandledRejection', unhandled);
      shared.mockRestore();
    }
  });

  /**
   * Clipboard access can be denied outright (permissions policy, insecure
   * context), so the link is rendered as selectable text as well.
   */
  it('shows the link as text so it is recoverable without the clipboard', async () => {
    succeedWith({ invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' });

    await sendInvite({ clipboard: { writeText: vi.fn() } });

    expect(screen.getByText('https://x/invite/ABC123')).toBeInTheDocument();
  });

  /**
   * SPANISH LINK-PREVIEW MARKER.
   *
   * Link-preview crawlers (iMessage, WhatsApp, Slack) do not run JS, so the
   * card an invite previews as is baked into the served HTML — English, for
   * everyone. A Spanish-speaking sender was texting an English card into a
   * Spanish conversation. The sender's client now appends `?lang=es`, which
   * .htaccess answers with the prerendered index.es.html.
   *
   * All three surfaces are asserted, because the failure that matters is not
   * "no marker" but "display and copy disagree" — the user reads one link and
   * pastes another.
   */
  describe('Spanish app language', () => {
    it('marks the copied link with lang=es', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      succeedWith({ invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' });
      appLanguage = 'es';

      const user = await sendInvite({ clipboard: { writeText } });
      await user.click(screen.getByRole('button', { name: 'Copy link' }));

      expect(writeText).toHaveBeenCalledWith('https://my.circlecare.app/invite/ABC123?lang=es');
    });

    it('marks the shared message link with lang=es', async () => {
      const share = vi.fn().mockResolvedValue(undefined);
      succeedWith({ invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' });
      appLanguage = 'es-419';

      const user = await sendInvite({ share, clipboard: { writeText: vi.fn() } });
      await user.click(screen.getByRole('button', { name: 'Share invite link' }));

      expect(share.mock.calls[0][0].url).toBe('https://x/invite/ABC123?lang=es');
      expect(share.mock.calls[0][0].text).not.toContain('https://');
    });

    it('shows the SAME marked link on screen as it copies', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      succeedWith({ invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' });
      appLanguage = 'es';

      const user = await sendInvite({ clipboard: { writeText } });
      await user.click(screen.getByRole('button', { name: 'Copy link' }));

      const displayed = screen.getByText('https://x/invite/ABC123?lang=es');
      expect(displayed).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith(displayed.textContent);
      // The unmarked link must not be on screen anywhere — an exact-text
      // query would still match the marked node's parent otherwise, so this
      // asserts on the exact string.
      expect(screen.queryByText('https://x/invite/ABC123')).toBeNull();
    });

    it('marks the code-built fallback link too, when the backend sends no invite_url', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      succeedWith({ invite_code: 'XYZ789' });
      appLanguage = 'es-MX';

      const user = await sendInvite({ clipboard: { writeText } });
      await user.click(screen.getByRole('button', { name: 'Copy link' }));

      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/invite/XYZ789?lang=es`
      );
    });

    /**
     * The English link is the DEFAULT document, and every invite link already
     * sent is a bare URL. If this ever starts marking English links, all of
     * them acquire a second cache key for an identical page.
     */
    it('leaves the link bare for an English sender', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      succeedWith({ invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' });
      appLanguage = 'en-US';

      const user = await sendInvite({ clipboard: { writeText } });
      await user.click(screen.getByRole('button', { name: 'Copy link' }));

      expect(writeText).toHaveBeenCalledWith('https://x/invite/ABC123');
      expect(screen.getByText('https://x/invite/ABC123')).toBeInTheDocument();
    });
  });
});

// Regression — double submit. POST /circles/:id/invites sits on
// `inviteRateLimit` (10/hour per IP) and sends a real email;
// `disabled={createInvite.isPending}` on the footer button lands a render late
// and implicit form submission (Enter in the email field) never consults it at
// all.
describe('InviteMemberModal — double-submit guard', () => {
  it('creates exactly ONE invite when the form is submitted twice in the same tick', async () => {
    const user = userEvent.setup();
    // In flight: no callback fires, so the guard is still held on the second
    // submit.
    mutate.mockImplementation(() => {});
    const { container } = render(
      <InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
    );

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await submitFormTwice(container.querySelector('#invite-member-form') as HTMLFormElement);

    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it('is still submittable after a validation failure (the guard releases, it does not latch)', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation(() => {});
    const { container } = render(
      <InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
    );
    const form = container.querySelector('#invite-member-form') as HTMLFormElement;

    await user.type(screen.getByLabelText(/^Email/), 'not-an-email');
    await submitFormTwice(form);
    expect(mutate).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/^Email/));
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(mutate).toHaveBeenCalledTimes(1);
  });

  // The test above cannot see the release: an invalid address returns BEFORE
  // the guard is claimed, so there is nothing to release. These two claim it
  // for real, and hold React Query's callbacks until the "request" returns —
  // firing them inside `mutate()` would release the guard before `mutate`
  // came back, which is not the order production runs in.
  it('is submittable again after a SERVER failure (onSettled releases the guard)', async () => {
    const user = userEvent.setup();
    let pending: Parameters<typeof mutate>[1] | undefined;
    mutate.mockImplementation((_vars, opts) => {
      pending = opts;
    });
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(mutate).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending?.onError?.({ error: { code: 'SUBSCRIPTION_REQUIRED' } });
      pending?.onSettled?.();
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it('is submittable again after a SUCCESS and "Invite another person"', async () => {
    const user = userEvent.setup();
    let pending: Parameters<typeof mutate>[1] | undefined;
    mutate.mockImplementation((_vars, opts) => {
      pending = opts;
    });
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(mutate).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending?.onSuccess?.({
        invite: { invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' },
      });
      pending?.onSettled?.();
    });
    await user.click(screen.getByRole('button', { name: 'Invite another person' }));

    await user.type(screen.getByLabelText(/^Email/), 'ben@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls[1][0]).toEqual({ email: 'ben@example.com', member_type: 'caregiver' });
  });
});

/** Type an address, send, and wait for the "Invitation sent" step. */
async function sendOk(): Promise<void> {
  const user = userEvent.setup();
  mutate.mockImplementation((_vars, opts) =>
    opts?.onSuccess?.({ invite: { invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' } })
  );
  await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
  await user.click(screen.getByRole('button', { name: 'Send invitation' }));
  await screen.findByRole('heading', { name: 'Invitation sent' });
}

// Owner-approved invite redesign 2026-11-08 (mobile parity): pick a role, type an
// email, send. The extras moved to the "Invitation sent" step.
describe('InviteMemberModal — form layout', () => {
  it('says who it is for in the subtitle', () => {
    render(
      <InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} recipientName="Rose" onClose={vi.fn()} />
    );
    expect(screen.getByText('Add someone to help care for Rose')).toBeInTheDocument();
  });

  it('asks "Who are you inviting?" over two toggle tiles, Caregiver pressed by default', () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    const group = screen.getByRole('group', { name: 'Who are you inviting?' });
    const caregiver = within(group).getByRole('button', { name: 'Caregiver' });
    const recipient = within(group).getByRole('button', { name: 'Care recipient' });
    expect(caregiver).toHaveAttribute('aria-pressed', 'true');
    expect(recipient).toHaveAttribute('aria-pressed', 'false');
    expect(caregiver).toHaveAttribute('data-testid', 'invite-role-caregiver');
    expect(recipient).toHaveAttribute('data-testid', 'invite-role-recipient');
  });

  it('selection is NEUTRAL (ink), never moss: Send stays the one moss action', () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    const caregiver = screen.getByTestId('invite-role-caregiver');
    expect(caregiver.className).toMatch(/\bbg-ink\b/);
    expect(caregiver.className).not.toMatch(/moss/);
    expect(screen.getByTestId('invite-role-recipient').className).not.toMatch(/moss/);
  });

  it('moves the pressed state with a click', async () => {
    const user = userEvent.setup();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.click(screen.getByTestId('invite-role-recipient'));
    expect(screen.getByTestId('invite-role-recipient')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('invite-role-caregiver')).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows ONE description line, for the selected role, and swaps it with the role', async () => {
    const user = userEvent.setup();
    render(
      <InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} recipientName="Rose" onClose={vi.fn()} />
    );
    const line = () => screen.getByTestId('invite-role-description');
    expect(line()).toHaveTextContent('Family, a friend or a paid caregiver helping coordinate care');
    expect(screen.queryByText('Rose gets medication reminders')).toBeNull();
    await user.click(screen.getByTestId('invite-role-recipient'));
    expect(line()).toHaveTextContent('Rose gets medication reminders');
    expect(screen.queryByText(/paid caregiver helping coordinate care/)).toBeNull();
    await user.click(screen.getByTestId('invite-role-caregiver'));
    expect(line()).toHaveTextContent('Family, a friend or a paid caregiver helping coordinate care');
  });

  it('labels the field "Email" with the family@example.com placeholder', () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    expect(document.querySelector('label[for="invite-email"]')).toHaveTextContent(/^Email/);
    expect(screen.getByLabelText(/^Email/)).toHaveAttribute('placeholder', 'family@example.com');
  });

  it('carries no extras before sending: no daily-update line, manager hint, email receipt or help link', () => {
    render(
      <MemoryRouter>
        <InviteMemberModal
          viewerIsOwner
          canSuggestManager
          showHelpLink
          circleId={CIRCLE_ID}
          isSelfCare={false}
          recipientName="Rose"
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.queryByTestId('invite-daily-update-line')).toBeNull();
    expect(screen.queryByTestId('invite-manager-hint')).toBeNull();
    expect(screen.queryByText(/We also emailed/)).toBeNull();
    expect(screen.queryByTestId('how-does-this-work-invite-family')).toBeNull();
    expect(screen.queryByText(/We'll email them/)).toBeNull();
  });
});

describe('InviteMemberModal — daily update line on "Invitation sent" (plan §2.3, D10)', () => {
  it('tells the owner the people they invite get a daily update on the recipient', async () => {
    render(
      <InviteMemberModal viewerIsOwner
        circleId={CIRCLE_ID}
        isSelfCare={false}
        recipientName="Rose"
        onClose={vi.fn()}
      />
    );
    await sendOk();
    expect(screen.getByTestId('invite-daily-update-line')).toHaveTextContent(
      'The people you invite get a daily update on Rose.'
    );
  });

  it('self-care circles speak about the owner\'s own day', async () => {
    render(
      <InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare recipientName="Pat" onClose={vi.fn()} />
    );
    await sendOk();
    expect(screen.getByTestId('invite-daily-update-line')).toHaveTextContent(
      'The people you invite get a daily update on your day.'
    );
  });

  it('is absent while the server reports the feature switched off', async () => {
    dailyUpdateOn = false;
    render(
      <InviteMemberModal viewerIsOwner
        circleId={CIRCLE_ID}
        isSelfCare={false}
        recipientName="Rose"
        onClose={vi.fn()}
      />
    );
    await sendOk();
    expect(screen.queryByTestId('invite-daily-update-line')).toBeNull();
  });

  it('is in Spanish for a Spanish reader', async () => {
    const i18n = (await import('@/i18n')).default;
    await i18n.changeLanguage('es');
    try {
      const user = userEvent.setup();
      mutate.mockImplementation((_vars, opts) =>
        opts?.onSuccess?.({ invite: { invite_code: 'ABC123', invite_url: 'https://my.circlecare.app/invite/ABC123' } })
      );
      render(
        <InviteMemberModal viewerIsOwner
          circleId={CIRCLE_ID}
          isSelfCare={false}
          recipientName="Rose"
          onClose={vi.fn()}
        />
      );
      expect(screen.getByText('Agrega a alguien para ayudar a cuidar a Rose')).toBeInTheDocument();
      await user.type(screen.getByLabelText(/^Correo electrónico/), 'ana@example.com');
      await user.click(screen.getByRole('button', { name: 'Enviar invitación' }));
      expect(await screen.findByTestId('invite-daily-update-line')).toHaveTextContent(
        'Las personas que invites reciben un resumen diario de Rose.'
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('InviteMemberModal — help link on "Invitation sent"', () => {
  it('shows when the parent says the care team was empty', async () => {
    render(
      <MemoryRouter>
        <InviteMemberModal viewerIsOwner showHelpLink circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
      </MemoryRouter>
    );
    await sendOk();
    expect(screen.getByTestId('how-does-this-work-invite-family')).toBeInTheDocument();
  });

  it('keeps the value it had at send time when the parent flips it after the refetch', async () => {
    const view = render(
      <MemoryRouter>
        <InviteMemberModal viewerIsOwner showHelpLink circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
      </MemoryRouter>
    );
    await sendOk();
    view.rerender(
      <MemoryRouter>
        <InviteMemberModal viewerIsOwner showHelpLink={false} circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
      </MemoryRouter>
    );
    expect(screen.getByTestId('how-does-this-work-invite-family')).toBeInTheDocument();
  });

  it('is absent when the care team was not empty', async () => {
    render(
      <MemoryRouter>
        <InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
      </MemoryRouter>
    );
    await sendOk();
    expect(screen.queryByTestId('how-does-this-work-invite-family')).toBeNull();
  });
});

// Manager role: seats are the OWNER's plan. A manager who hits the cap is told
// to ask the owner and is NEVER offered Upgrade (memory
// project_owner_aware_premium_gates) — even with web billing configured.
describe('InviteMemberModal — a MANAGER at the seat cap', () => {
  async function sendAsManager(
    error: unknown,
    props: { ownerName?: string } = {}
  ): Promise<HTMLElement> {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) => opts?.onError?.(error));
    render(
      <InviteMemberModal
        viewerIsOwner={false}
        ownerName={props.ownerName}
        circleId={CIRCLE_ID}
        isSelfCare={false}
        onClose={vi.fn()}
      />
    );
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    return screen.findByRole('alert');
  }

  it('names the owner and offers no Upgrade on a members_full 402', async () => {
    const note = await sendAsManager(
      { error: { code: 'SUBSCRIPTION_REQUIRED', details: { reason: 'members_full' } } },
      { ownerName: 'Luis' }
    );
    expect(note).toHaveTextContent(
      'Free circles include up to two caregivers. Only Luis, the circle owner, can upgrade to add more.'
    );
    expect(note).not.toHaveTextContent(/Upgrade to Premium/);
    expect(screen.queryByRole('button', { name: 'Upgrade' })).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('uses the nameless owner copy when the owner has no name', async () => {
    const note = await sendAsManager({ error: { code: 'SUBSCRIPTION_REQUIRED' } });
    expect(note).toHaveTextContent('Only the circle owner can upgrade to add more.');
    expect(screen.queryByRole('button', { name: 'Upgrade' })).toBeNull();
  });

  it('explains a held seat with "ask the circle owner", not "upgrade to Premium"', async () => {
    const note = await sendAsManager({
      error: {
        code: 'SUBSCRIPTION_REQUIRED',
        details: {
          reason: 'pending_invite_seat',
          blocking_invite: { id: 'inv-2', invited_email: 'blocked@example.com' },
        },
      },
    });
    expect(note).toHaveTextContent('blocked@example.com');
    expect(note).toHaveTextContent(/ask the circle owner to upgrade/);
    expect(note).not.toHaveTextContent(/upgrade to Premium to add more/i);
    expect(screen.queryByRole('button', { name: 'Upgrade' })).toBeNull();
  });

  it('nameless held seat, manager copy', async () => {
    const note = await sendAsManager({
      error: {
        code: 'SUBSCRIPTION_REQUIRED',
        details: { reason: 'pending_invite_seat', blocking_invite: null },
      },
    });
    expect(note).toHaveTextContent(/held by another pending invite.*ask the circle owner/);
    expect(screen.queryByRole('button', { name: 'Upgrade' })).toBeNull();
  });
});

describe('InviteMemberModal — manager hint on "Invitation sent" (docs/plans/manager-role.md)', () => {
  const HINT = 'After they join, you can make them a manager to help invite and manage members.';

  it('is not on the form, even when the parent allows it', () => {
    render(
      <InviteMemberModal viewerIsOwner canSuggestManager circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
    );
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('shows after a Caregiver invite when the parent allows it', async () => {
    render(
      <InviteMemberModal viewerIsOwner canSuggestManager circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
    );
    await sendOk();
    expect(screen.getByTestId('invite-manager-hint')).toHaveTextContent(HINT);
  });

  it('is absent after a Care recipient invite', async () => {
    const user = userEvent.setup();
    render(
      <InviteMemberModal viewerIsOwner canSuggestManager circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />
    );
    await user.click(screen.getByTestId('invite-role-recipient'));
    await sendOk();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('is absent when the parent does not allow it (free owner, manager, member, no assign_manager)', async () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await sendOk();
    expect(screen.queryByText(HINT)).toBeNull();
  });
});

// ── 1.4.3: "Share invite link" — an invite with NO email ────────────────────
describe('InviteMemberModal — share invite link (1.4.3)', () => {
  const stubNavigator = (props: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(props)) {
      Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
    }
  };
  afterEach(() => {
    for (const key of ['share', 'clipboard']) {
      if (key in navigator) {
        Object.defineProperty(navigator, key, { value: undefined, configurable: true, writable: true });
      }
    }
  });
  const LINK = 'https://my.circlecare.app/invite/ABCD2345';
  const succeedLink = () =>
    mutate.mockImplementation((_vars, opts) => {
      opts?.onSuccess?.({ invite: { invited_email: null, invite_code: 'ABCD2345', invite_url: LINK } });
      opts?.onSettled?.();
    });

  it('SL-P1: creates the invite with NO email key, shows the link, Copy, and no email receipt', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubNavigator({ clipboard: { writeText } });
    succeedLink();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);

    // Enabled without typing an email (the email Send stays disabled).
    expect(screen.getByRole('button', { name: 'Send invitation' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Share invite link' }));

    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toEqual({ member_type: 'caregiver' });
    expect(Object.keys(mutate.mock.calls[0][0])).not.toContain('email');
    expect(await screen.findByRole('heading', { name: 'Link ready for one person' })).toBeInTheDocument();
    expect(screen.getByText('This link is for one person. Send each person their own link. It expires in 7 days.')).toBeInTheDocument();
    expect(screen.getByText(LINK)).toBeInTheDocument();
    // SL-N1: no "We also emailed ..." receipt, and never the word null.
    expect(screen.queryByTestId('invite-email-receipt')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bnull\b/);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(LINK);
  });

  it('SL-P2: opens the share sheet straight away where the browser has one', async () => {
    const user = userEvent.setup();
    const share = vi.fn().mockResolvedValue(undefined);
    stubNavigator({ share, clipboard: { writeText: vi.fn() } });
    succeedLink();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Share invite link' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0][0].url).toBe(LINK);
    expect(share.mock.calls[0][0].text).not.toContain(LINK);
    // Still offered on the sent step, beside Copy.
    expect(screen.getByRole('button', { name: 'Share invite link' })).toBeInTheDocument();
  });

  it('SL-P3: carries the chosen role (care recipient)', async () => {
    const user = userEvent.setup();
    succeedLink();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.click(screen.getByTestId('invite-role-recipient'));
    await user.click(screen.getByRole('button', { name: 'Share invite link' }));
    expect(mutate.mock.calls[0][0]).toEqual({ member_type: 'care_recipient' });
  });

  it('SL-N2: the email path is unchanged: Send still posts the address and shows the receipt', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onSuccess?.({ invite: { invited_email: 'ana@example.com', invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' } })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(mutate.mock.calls[0][0]).toEqual({ email: 'ana@example.com', member_type: 'caregiver' });
    expect(await screen.findByRole('heading', { name: 'Invitation sent' })).toBeInTheDocument();
    expect(screen.getByTestId('invite-email-receipt')).toHaveTextContent('ana@example.com');
  });

  it('SL-N3: a double press creates exactly ONE link invite (submit guard)', async () => {
    let settle: (() => void) | undefined;
    mutate.mockImplementation((_vars, opts) => {
      settle = () => opts?.onSettled?.();
    });
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Share invite link' });
    act(() => {
      button.click();
      button.click();
    });
    expect(mutate).toHaveBeenCalledTimes(1);
    act(() => settle?.());
  });

  it('SL-N4: a pending-seat 402 held by a SHARED LINK names the link, not "another pending invite"', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) =>
      opts?.onError?.({
        error: {
          code: 'SUBSCRIPTION_REQUIRED',
          details: {
            reason: 'pending_invite_seat',
            blocking_invite: { id: 'inv-link', invited_email: null },
          },
        },
      })
    );
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Share invite link' }));
    const note = await screen.findByRole('alert');
    expect(note).toHaveTextContent(/shared invite link/i);
    expect(note).not.toHaveTextContent(/another pending invite/i);
    expect(note).not.toHaveTextContent(/null/);
  });
});

// ── 1.4.6: one invite per person ────────────────────────────────────────────
describe('InviteMemberModal — one invite per person (1.4.6)', () => {
  const emailOk = () =>
    mutate.mockImplementation((_vars, opts) => {
      opts?.onSuccess?.({
        invite: { invited_email: 'ana@example.com', invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' },
      });
      opts?.onSettled?.();
    });

  it('P1: the form says "One invite per person." before either action, and no "new invite" note on a first visit (N9)', () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    expect(screen.getByTestId('invite-one-per-person')).toHaveTextContent(
      'One invite per person. Inviting two people? Send each their own.'
    );
    expect(screen.queryByTestId('invite-new-invite-note')).toBeNull();
  });

  it('P1b: the block shows for self-care circles (no role choice) too', () => {
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare onClose={vi.fn()} />);
    expect(screen.getByTestId('invite-one-per-person')).toBeInTheDocument();
  });

  it('P2: the email panel names who the invite is for; "Invite another person" gives an empty form with the new-invite note and logs the tap', async () => {
    const user = userEvent.setup();
    const another = vi.spyOn(Analytics, 'inviteAnotherTapped');
    emailOk();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(
      await screen.findByText('This invite is for ana@example.com only. It expires in 7 days.')
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Invite another person' }));
    expect(another).toHaveBeenCalledWith('invite_dialog', 'email');
    expect(screen.getByLabelText(/^Email/)).toHaveValue('');
    expect(screen.getByTestId('invite-new-invite-note')).toHaveTextContent('This is a new invite.');
    expect(screen.queryByTestId('invite-one-per-person')).toBeNull();
    another.mockRestore();
  });

  it('N: the analytics call carries only enums (no address, code or link)', async () => {
    const user = userEvent.setup();
    const another = vi.spyOn(Analytics, 'inviteAnotherTapped');
    emailOk();
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/^Email/), 'ana@example.com');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    await user.click(await screen.findByRole('button', { name: 'Invite another person' }));
    expect(JSON.stringify(another.mock.calls)).not.toMatch(/ana@|ABC123|invite\//);
    another.mockRestore();
  });

  it('N: the old reusable-sounding copy is gone', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_v, opts) => {
      opts?.onSuccess?.({ invite: { invited_email: null, invite_code: 'ABC123', invite_url: 'https://x/invite/ABC123' } });
      opts?.onSettled?.();
    });
    render(<InviteMemberModal viewerIsOwner circleId={CIRCLE_ID} isSelfCare={false} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Share invite link' }));
    await screen.findByRole('heading', { name: 'Link ready for one person' });
    expect(document.body.textContent).not.toMatch(/Anyone with this link|Invite someone else|Send another/);
  });
});
