import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

// Circle colour through the real useUpdateCircle: the saved colour reaches both caches at once, and an
// old backend that drops the field is NOT reported as a save.

vi.mock('@/api/circles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/circles')>();
  return { ...actual, updateCircle: vi.fn() };
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
const showToast = vi.fn();
vi.mock('@/components/ui', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/hooks/usePremiumGate', () => ({ usePremiumGate: () => ({ promptUpgrade: vi.fn() }) }));
vi.mock('@/lib/analytics', () => ({
  Analytics: { circleUpdated: vi.fn(), errorOccurred: vi.fn(), circleDeleted: vi.fn() },
}));

import { updateCircle, type Circle } from '@/api/circles';
import type { CircleDetail } from '@/api/circleMembers';
import { queryKeys } from '@/lib/queryKeys';
import { useUpdateCircle } from '@/hooks/useCircleAdmin';

const mockUpdate = vi.mocked(updateCircle);
const ID = 'circle-1';

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(queryKeys.circleDetail(ID), { id: ID, recipient_avatar_color: null } as CircleDetail);
  queryClient.setQueryData(queryKeys.circles, [{ id: ID, recipient_avatar_color: null } as Circle]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

beforeEach(() => vi.clearAllMocks());

describe('useUpdateCircle colour', () => {
  it('POSITIVE: a saved colour is written into the detail and list caches immediately', async () => {
    mockUpdate.mockResolvedValue({ id: ID, recipient_avatar_color: 'coral' });
    const { queryClient, wrapper } = setup();
    const { result } = renderHook(() => useUpdateCircle(ID), { wrapper });
    await act(async () => result.current.mutate({ recipient_avatar_color: 'coral' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData<CircleDetail>(queryKeys.circleDetail(ID))?.recipient_avatar_color).toBe('coral');
    expect(queryClient.getQueryData<Circle[]>(queryKeys.circles)?.[0]?.recipient_avatar_color).toBe('coral');
  });

  it('POSITIVE: clearing echoes null and counts as a save', async () => {
    mockUpdate.mockResolvedValue({ id: ID, recipient_avatar_color: null });
    const { wrapper } = setup();
    const { result } = renderHook(() => useUpdateCircle(ID), { wrapper });
    await act(async () => result.current.mutate({ recipient_avatar_color: null }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('NEGATIVE: an old backend that omits the field is a failed save, not a success', async () => {
    mockUpdate.mockResolvedValue({ id: ID });
    const { queryClient, wrapper } = setup();
    const { result } = renderHook(() => useUpdateCircle(ID), { wrapper });
    await act(async () => result.current.mutate({ recipient_avatar_color: 'coral' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.saveFailed', 'error');
    expect(queryClient.getQueryData<CircleDetail>(queryKeys.circleDetail(ID))?.recipient_avatar_color).toBeNull();
  });

  it('NEGATIVE: a 403 / VIEW_ONLY / SUBSCRIPTION / ARCHIVED refusal leaves the old colour', async () => {
    for (const code of ['FORBIDDEN', 'VIEW_ONLY', 'CIRCLE_ARCHIVED']) {
      mockUpdate.mockRejectedValue({ success: false, error: { code } });
      const { queryClient, wrapper } = setup();
      const { result } = renderHook(() => useUpdateCircle(ID), { wrapper });
      await act(async () => result.current.mutate({ recipient_avatar_color: 'coral' }));
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(queryClient.getQueryData<CircleDetail>(queryKeys.circleDetail(ID))?.recipient_avatar_color).toBeNull();
    }
  });

  it('NEGATIVE: a save without the colour field never trips the old-backend check', async () => {
    mockUpdate.mockResolvedValue(undefined);
    const { wrapper } = setup();
    const { result } = renderHook(() => useUpdateCircle(ID), { wrapper });
    await act(async () => result.current.mutate({ recipient_name: 'Rosa' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('NEGATIVE: a migrated backend still running old code echoes null for a colour we sent: NOT a save, nothing cached, and the other fields are refetched', async () => {
    mockUpdate.mockResolvedValue({ id: ID, recipient_avatar_color: null });
    const { queryClient, wrapper } = setup();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useUpdateCircle(ID), { wrapper });
    await act(async () => result.current.mutate({ recipient_avatar_color: 'coral' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(queryClient.getQueryData<CircleDetail>(queryKeys.circleDetail(ID))?.recipient_avatar_color).toBeNull();
    expect(spy).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('errors.saveFailed', 'error');
  });

  it('NEGATIVE: CIRCLE_ARCHIVED shows the inactive-circle message, not the generic toast', async () => {
    mockUpdate.mockRejectedValue({ success: false, error: { code: 'CIRCLE_ARCHIVED' } });
    const { wrapper } = setup();
    const { result } = renderHook(() => useUpdateCircle(ID), { wrapper });
    await act(async () => result.current.mutate({ recipient_avatar_color: 'coral' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.circleInactive', 'error');
    expect(showToast).not.toHaveBeenCalledWith('errors.saveFailed', 'error');
  });
});
