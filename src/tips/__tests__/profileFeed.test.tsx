import { render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('@/api/tips', () => ({ patchTips: vi.fn(), TIPS_PATH: '/x' }));
vi.mock('@/api/users', async (orig) => ({
  ...(await orig<typeof import('@/api/users')>()),
  getCurrentUser: vi.fn(),
}));

import { getCurrentUser } from '@/api/users';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { useTipsAccountFeed } from '../TipsProvider';
import { __resetTipsStoreForTests, useTipsStore } from '../tipsStore';

// C: the Profile pages are standalone (no AppLayout, so no TipsProvider). A fresh load of /profile/tips must still
// get the account's tips state, otherwise the Tips page renders empty.
function StandalonePage(): ReactElement {
  useTipsAccountFeed({ sharedClient: true });
  const supported = useTipsStore((s) => s.supported);
  const enabled = useTipsStore((s) => s.enabled);
  return <p data-testid="state">{supported ? (enabled ? 'on' : 'off') : 'unsupported'}</p>;
}

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  __resetTipsStoreForTests();
  useAuthStore.setState({ user: { id: 'u1' } as never });
});

describe('tips store on a standalone page', () => {
  it('POSITIVE: the Profile page (standalone, outside AppLayout) feeds the tips store', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve(__dirname, '../../pages/ProfilePage.tsx'), 'utf8');
    expect(src).toContain('useTipsAccountFeed()');
  });

  it('POSITIVE: a fresh load reads the account and the switch state is there', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'u1', tips_enabled: true, tips_seen: {}, tips_row_until: null } as never);
    render(<StandalonePage />);
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('on'));
  });

  it('NEGATIVE: an old backend stays unsupported (no switch to show)', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'u1' } as never);
    render(<StandalonePage />);
    await waitFor(() => expect(getCurrentUser).toHaveBeenCalled());
    expect(screen.getByTestId('state')).toHaveTextContent('unsupported');
  });
});
