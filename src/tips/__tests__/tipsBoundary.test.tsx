import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';

vi.mock('@/api/tips', () => ({ patchTips: vi.fn(), TIPS_PATH: '/users/me/tips' }));
vi.mock('@/api/users', async (orig) => ({ ...(await orig<typeof import('@/api/users')>()), getCurrentUser: vi.fn() }));
vi.mock('../TipOverlay', () => ({
  TipOverlay: () => {
    throw new Error('overlay exploded');
  },
}));

import { useAuthStore } from '@/store/authStore';
import { queryClient } from '@/lib/queryClient';
import { GUIDES } from '../guides';
import { TipsProvider } from '../TipsProvider';
import { __resetTipsStoreForTests, adoptUser, beginGuide, useTipsStore } from '../tipsStore';

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  __resetTipsStoreForTests();
  useAuthStore.setState({ user: { id: 'u1' } as never });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('L6: an overlay that throws', () => {
  it('POSITIVE: the guide is interrupted (active cleared, nothing marked) and the page stays up; a retry starts a fresh guide that is caught the same way', async () => {
    adoptUser('u1', { tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z', tips_mode: 'on' } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TipsProvider>
            <p>page</p>
          </TipsProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    beginGuide('form_task', [...GUIDES.form_task.tips]);
    await waitFor(() => expect(useTipsStore.getState().active).toBeNull());
    expect(useTipsStore.getState().seen.form_task).toBeUndefined();
    beginGuide('form_task', [...GUIDES.form_task.tips]);
    await waitFor(() => expect(useTipsStore.getState().active).toBeNull());
  });
});
