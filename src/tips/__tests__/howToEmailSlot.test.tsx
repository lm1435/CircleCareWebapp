import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@/i18n';
import { queryKeys } from '@/lib/queryKeys';
import type { User } from '@/api/users';
import { HowToEmailSlot, resetHowToEmailSession } from '../HowToEmailSlot';

// 1.4.6 European how-to-emails question in the Today tips slot (mobile twin has the same rules).

const postTipsEmailQuestion = vi.fn();
let currentUser: Partial<User>;
vi.mock('@/api/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/users')>();
  return {
    ...actual,
    getCurrentUser: vi.fn(() => Promise.resolve(currentUser)),
    postTipsEmailQuestion: (...a: unknown[]) => postTipsEmailQuestion(...a),
  };
});

const shown = vi.fn();
const answered = vi.fn();
vi.mock('@/lib/analytics', async () => {
  const actual = await vi.importActual<typeof import('@/lib/analytics')>('@/lib/analytics');
  return {
    ...actual,
    Analytics: {
      ...actual.Analytics,
      howToEmailQuestionShown: (...a: unknown[]) => shown(...a),
      howToEmailAnswered: (...a: unknown[]) => answered(...a),
    },
  };
});

let client: QueryClient;
function renderSlot(viewOnly: boolean | 'unknown' = false) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The account is already in the cache (Today has read it), so the first render is the real answer, not a loading gap.
  client.setQueryData(queryKeys.currentUser, currentUser);
  return render(
    <QueryClientProvider client={client}>
      <HowToEmailSlot viewOnly={viewOnly === 'unknown' ? undefined : viewOnly}>
        <p data-testid="tips-row-stand-in">tips row</p>
      </HowToEmailSlot>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHowToEmailSession();
  localStorage.clear();
  postTipsEmailQuestion.mockResolvedValue({ recorded: true, tips_email_question: null, tips_emails_enabled: true });
  currentUser = { id: 'u1', tips_email_question: 'ask', tips_emails_enabled: false };
});

describe('HowToEmailSlot', () => {
  it('P: renders the question with two equal outline answers for ask + editable circle, ahead of the Tips row', async () => {
    renderSlot();
    expect(await screen.findByText('Get how-to emails?')).toBeInTheDocument();
    const yes = screen.getByRole('button', { name: 'Yes, email me' });
    const no = screen.getByRole('button', { name: 'No thanks' });
    expect(yes.className.trim()).toBe(no.className.trim());
    expect(yes.className).not.toMatch(/bg-primary-fill\b/);
    expect(screen.queryByTestId('tips-row-stand-in')).toBeNull();
  });

  it('P: posts shown and fires the shown event once, with no properties', async () => {
    renderSlot();
    await screen.findByText('Get how-to emails?');
    await waitFor(() => expect(postTipsEmailQuestion).toHaveBeenCalledWith('shown'));
    expect(shown).toHaveBeenCalledTimes(1);
    expect(shown).toHaveBeenCalledWith();
  });

  it('P: Yes shows the doneYes line, posts yes, fires answered{yes} and updates the cached user', async () => {
    renderSlot();
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, email me' }));
    const line = await screen.findByRole('status');
    expect(line).toHaveTextContent('Done. You will get how-to emails. Change this in Settings.');
    expect(screen.queryByRole('button', { name: 'No thanks' })).toBeNull();
    await waitFor(() => expect(postTipsEmailQuestion).toHaveBeenCalledWith('yes'));
    expect(answered).toHaveBeenCalledWith({ answer: 'yes' });
    const cached = client.getQueryData<User>(queryKeys.currentUser);
    expect(cached?.tips_email_question).toBeNull();
    expect(cached?.tips_emails_enabled).toBe(true);
  });

  it('P: No shows the doneNo line, posts no and fires answered{no}', async () => {
    renderSlot();
    await userEvent.click(await screen.findByRole('button', { name: 'No thanks' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Okay, no emails. You can change this in Settings.');
    await waitFor(() => expect(postTipsEmailQuestion).toHaveBeenCalledWith('no'));
    expect(answered).toHaveBeenCalledWith({ answer: 'no' });
    expect(client.getQueryData<User>(queryKeys.currentUser)?.tips_emails_enabled).toBe(false);
  });

  it('P: expired posts ignored once and fires answered{ignored} when the server recorded it', async () => {
    currentUser = { id: 'u1', tips_email_question: 'expired', tips_emails_enabled: false };
    postTipsEmailQuestion.mockResolvedValue({ recorded: true, tips_email_question: null, tips_emails_enabled: false });
    renderSlot();
    await waitFor(() => expect(answered).toHaveBeenCalledWith({ answer: 'ignored' }));
    expect(postTipsEmailQuestion).toHaveBeenCalledTimes(1);
    expect(postTipsEmailQuestion).toHaveBeenCalledWith('ignored');
    expect(screen.queryByText('Get how-to emails?')).toBeNull();
    expect(screen.getByTestId('tips-row-stand-in')).toBeInTheDocument();
  });

  it('N: no card (the Tips row stays) when the question is null, absent (old backend) or expired', async () => {
    for (const q of [null, undefined, 'expired'] as const) {
      resetHowToEmailSession();
      postTipsEmailQuestion.mockClear();
      currentUser = { id: 'u1', tips_email_question: q as User['tips_email_question'] };
      postTipsEmailQuestion.mockResolvedValue({ recorded: false, tips_email_question: null, tips_emails_enabled: false });
      const view = renderSlot();
      expect(await screen.findByTestId('tips-row-stand-in')).toBeInTheDocument();
      expect(screen.queryByText('Get how-to emails?')).toBeNull();
      expect(postTipsEmailQuestion).not.toHaveBeenCalledWith('shown');
      view.unmount();
    }
  });

  it('N: a view-only member never sees the card and nothing is posted or fired', async () => {
    renderSlot(true);
    expect(await screen.findByTestId('tips-row-stand-in')).toBeInTheDocument();
    expect(screen.queryByText('Get how-to emails?')).toBeNull();
    expect(postTipsEmailQuestion).not.toHaveBeenCalled();
    expect(shown).not.toHaveBeenCalled();
  });

  it('N: role not known yet (viewOnly undefined) shows no card and posts / fires nothing', async () => {
    renderSlot('unknown');
    expect(await screen.findByTestId('tips-row-stand-in')).toBeInTheDocument();
    expect(screen.queryByText('Get how-to emails?')).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(postTipsEmailQuestion).not.toHaveBeenCalled();
    expect(shown).not.toHaveBeenCalled();
  });

  it('P: the confirmation is a card with a check icon and a polite status line', async () => {
    renderSlot();
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, email me' }));
    const done = await screen.findByTestId('how-to-email-done');
    expect(done).toHaveAttribute('role', 'status');
    expect(done).toHaveAttribute('aria-live', 'polite');
    expect(done.querySelector('svg')).not.toBeNull();
    expect(done.tagName).not.toBe('P');
  });

  it('N: the card does not come back after answering (next visit: slot shows only the Tips row)', async () => {
    const first = renderSlot();
    await userEvent.click(await screen.findByRole('button', { name: 'No thanks' }));
    await screen.findByRole('status');
    // A new visit: same cache, fresh mount.
    first.unmount();
    render(
      <QueryClientProvider client={client}>
        <HowToEmailSlot viewOnly={false}>
          <p data-testid="tips-row-stand-in">tips row</p>
        </HowToEmailSlot>
      </QueryClientProvider>
    );
    expect(await screen.findByTestId('tips-row-stand-in')).toBeInTheDocument();
    expect(screen.queryByText('Get how-to emails?')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('N: the ignored event is NOT fired when the server did not record it', async () => {
    currentUser = { id: 'u1', tips_email_question: 'expired' };
    postTipsEmailQuestion.mockResolvedValue({ recorded: false, tips_email_question: null, tips_emails_enabled: false });
    renderSlot();
    await waitFor(() => expect(postTipsEmailQuestion).toHaveBeenCalledWith('ignored'));
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).not.toHaveBeenCalled();
  });

  it('N: a refused write does not crash and nothing is retried; analytics payloads carry no *_id keys', async () => {
    postTipsEmailQuestion.mockImplementation((a: string) =>
      a === 'shown' ? Promise.resolve({ recorded: true }) : Promise.reject({ response: { status: 400 } })
    );
    renderSlot();
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, email me' }));
    expect(await screen.findByRole('status')).toBeInTheDocument();
    await waitFor(() => expect(postTipsEmailQuestion).toHaveBeenCalledWith('yes'));
    expect(postTipsEmailQuestion.mock.calls.filter((c) => c[0] === 'yes')).toHaveLength(1);
    for (const call of [...shown.mock.calls, ...answered.mock.calls]) {
      for (const arg of call) {
        expect(Object.keys((arg as object) ?? {}).filter((k) => /(^|_)id$/.test(k))).toEqual([]);
      }
    }
  });
});
