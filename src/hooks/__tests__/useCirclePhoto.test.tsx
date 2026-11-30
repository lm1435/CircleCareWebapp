import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCirclePhoto } from '../useCirclePhoto';
import { queryKeys } from '@/lib/queryKeys';

const upload = vi.fn();
const remove = vi.fn();
vi.mock('@/api/circlePhoto', () => ({
  uploadCirclePhoto: (...a: unknown[]) => upload(...a),
  deleteCirclePhoto: (...a: unknown[]) => remove(...a),
}));
const onError = vi.fn();
vi.mock('@/hooks/useCircleAdmin', () => ({ useCircleAdminOnError: () => onError }));

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(queryKeys.circleDetail('c1'), { id: 'c1', recipient_photo_url: 'https://signed/x.jpg' });
  client.setQueryData(queryKeys.circles, [
    { id: 'c1', recipient_photo_url: 'https://signed/x.jpg' },
    { id: 'c2', recipient_photo_url: 'https://signed/y.jpg' },
  ]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...renderHook(() => useCirclePhoto('c1'), { wrapper }) };
}

beforeEach(() => vi.clearAllMocks());

describe('useCirclePhoto', () => {
  it('POSITIVE: a removal writes null into the detail and list caches for THIS circle only, at once', async () => {
    remove.mockResolvedValue(undefined);
    const { result, client } = setup();
    await act(async () => result.current.mutate({ file: null }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('c1'));
    expect((client.getQueryData(queryKeys.circleDetail('c1')) as { recipient_photo_url: unknown }).recipient_photo_url).toBeNull();
    const list = client.getQueryData(queryKeys.circles) as Array<{ id: string; recipient_photo_url: unknown }>;
    expect(list.find((c) => c.id === 'c1')!.recipient_photo_url).toBeNull();
    expect(list.find((c) => c.id === 'c2')!.recipient_photo_url).toBe('https://signed/y.jpg');
  });

  it('NEGATIVE: an upload does not null the photo (the refetch confirms it)', async () => {
    upload.mockResolvedValue(undefined);
    const { result, client } = setup();
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    await act(async () => result.current.mutate({ file }));
    await waitFor(() => expect(upload).toHaveBeenCalledWith('c1', file));
    expect((client.getQueryData(queryKeys.circleDetail('c1')) as { recipient_photo_url: unknown }).recipient_photo_url).toBe(
      'https://signed/x.jpg'
    );
  });

  it('NEGATIVE: a failed removal keeps the photo in the caches and reports through the shared error handler', async () => {
    remove.mockRejectedValue({ error: { code: 'FORBIDDEN' } });
    const { result, client } = setup();
    await act(async () => result.current.mutate({ file: null }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith({ error: { code: 'FORBIDDEN' } }));
    expect((client.getQueryData(queryKeys.circleDetail('c1')) as { recipient_photo_url: unknown }).recipient_photo_url).toBe(
      'https://signed/x.jpg'
    );
  });
});
