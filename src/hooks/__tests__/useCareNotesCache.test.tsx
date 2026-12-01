// The notes cache after a write (owner 2026-11-30, review defects 1 and 4):
//  - an UPDATE writes the returned note into EVERY cached window (inactive older pages too), so no
//    window keeps the old text for the next Edit to seed from;
//  - a CREATE swaps the server's note in for the provisional row (the provisional id cannot be edited
//    or deleted; the real one can).
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/api/careNotes', () => ({
  getCareNotes: vi.fn(),
  createCareNote: vi.fn(),
  updateCareNote: vi.fn(),
  deleteCareNote: vi.fn(),
}));
vi.mock('@/store/authStore', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'u', first_name: 'A', last_name: 'B' } }) },
}));
vi.mock('@/lib/analytics', () => ({ Analytics: { errorOccurred: vi.fn() } }));

import { createCareNote, deleteCareNote, updateCareNote } from '@/api/careNotes';
import { useCreateCareNote, useDeleteCareNote, useUpdateCareNote } from '../useCareNotes';

type N = { id: string; note_date: string; body: string | null; updated_at: string; author?: unknown; seen_by?: unknown };
const TODAY = '2026-08-08';
const OLDER = { from: '2026-02-05', to: '2026-05-07' };
const n = (id: string, body: string, d = TODAY): N => ({ id, note_date: d, body, updated_at: '2026-08-08T10:00:00Z' });
const wrapper = (qc: QueryClient) =>
  function W({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
const win = (qc: QueryClient, key: unknown) => (qc.getQueryData(['careNotes', 'c1', key]) as { notes: N[] }).notes;
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

describe('useUpdateCareNote: the saved note goes into every cached window', () => {
  it('P: the base window AND an inactive older window both carry the new text; author and seen_by survive', async () => {
    const qc = client();
    const old = { ...n('a', 'old text'), author: { id: 'u' }, seen_by: [{ user_id: 'x' }] };
    qc.setQueryData(['careNotes', 'c1', {}], { notes: [old, n('b', 'other')], today: TODAY, timezone: 'UTC' });
    // The same note also sits in an inactive older window (an overlap while a refetch is in flight).
    qc.setQueryData(['careNotes', 'c1', OLDER], { notes: [n('a', 'old text')], today: TODAY, timezone: 'UTC' });
    (updateCareNote as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'a', note_date: TODAY, body: 'NEW text', updated_at: '2026-08-08T11:00:00Z',
    });
    const { result } = renderHook(() => useUpdateCareNote(), { wrapper: wrapper(qc) });
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', noteId: 'a', input: { body: 'NEW text' } });
    });
    expect(win(qc, {}).find((x) => x.id === 'a')).toMatchObject({
      body: 'NEW text',
      updated_at: '2026-08-08T11:00:00Z',
      author: { id: 'u' },
      seen_by: [{ user_id: 'x' }],
    });
    expect(win(qc, OLDER)[0].body).toBe('NEW text');
  });

  it('N: other notes are untouched, and a failed update changes nothing in any window', async () => {
    const qc = client();
    qc.setQueryData(['careNotes', 'c1', {}], { notes: [n('a', 'old text'), n('b', 'other')], today: TODAY, timezone: 'UTC' });
    (updateCareNote as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => useUpdateCareNote(), { wrapper: wrapper(qc) });
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', noteId: 'a', input: { body: 'NEW' } }).catch(() => {});
    });
    expect(win(qc, {}).map((x) => x.body)).toEqual(['old text', 'other']);
    // And a success elsewhere leaves a sibling alone.
    (updateCareNote as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'a', note_date: TODAY, body: 'NEW', updated_at: 'z' });
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', noteId: 'a', input: { body: 'NEW' } });
    });
    expect(win(qc, {}).find((x) => x.id === 'b')!.body).toBe('other');
  });

  it('N: another circle\'s cache is never touched', async () => {
    const qc = client();
    qc.setQueryData(['careNotes', 'c2', {}], { notes: [n('a', 'c2 text')], today: TODAY, timezone: 'UTC' });
    qc.setQueryData(['careNotes', 'c1', {}], { notes: [n('a', 'old')], today: TODAY, timezone: 'UTC' });
    (updateCareNote as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'a', note_date: TODAY, body: 'NEW', updated_at: 'z' });
    const { result } = renderHook(() => useUpdateCareNote(), { wrapper: wrapper(qc) });
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', noteId: 'a', input: { body: 'NEW' } });
    });
    expect((qc.getQueryData(['careNotes', 'c2', {}]) as { notes: N[] }).notes[0].body).toBe('c2 text');
  });
});

describe('useCreateCareNote: the server note replaces the provisional row', () => {
  it('P: the provisional id is swapped for the server id in the window, and only that row', async () => {
    const qc = client();
    qc.setQueryData(['careNotes', 'c1', {}], { notes: [n('keep', 'kept')], today: TODAY, timezone: 'UTC' });
    let release: (v: unknown) => void = () => {};
    (createCareNote as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((r) => (release = r)));
    const { result } = renderHook(() => useCreateCareNote(), { wrapper: wrapper(qc) });
    act(() => {
      result.current.mutate({ circleId: 'c1', input: { body: 'fresh' } });
    });
    await waitFor(() => expect(win(qc, {}).some((x) => x.id.startsWith('optimistic-'))).toBe(true));
    await act(async () => {
      release({ id: 'server-1', note_date: TODAY, body: 'fresh', updated_at: '2026-08-08T12:00:00Z' });
    });
    await waitFor(() => expect(win(qc, {}).some((x) => x.id === 'server-1')).toBe(true));
    expect(win(qc, {}).some((x) => x.id.startsWith('optimistic-'))).toBe(false);
    expect(win(qc, {}).find((x) => x.id === 'keep')!.body).toBe('kept');
  });

  it('N: a failed create rolls the provisional row back and never invents a server note', async () => {
    const qc = client();
    qc.setQueryData(['careNotes', 'c1', {}], { notes: [n('keep', 'kept')], today: TODAY, timezone: 'UTC' });
    (createCareNote as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error('400'), { status: 400 }));
    const { result } = renderHook(() => useCreateCareNote(), { wrapper: wrapper(qc) });
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', input: { body: 'fresh' } }).catch(() => {});
    });
    expect(win(qc, {}).map((x) => x.id)).toEqual(['keep']);
  });
});

describe('useDeleteCareNote: the note leaves every cached window', () => {
  it('P: gone from the base window AND an inactive older window, siblings kept', async () => {
    const qc = client();
    qc.setQueryData(['careNotes', 'c1', {}], { notes: [n('a', 'x'), n('b', 'keep')], today: TODAY, timezone: 'UTC' });
    qc.setQueryData(['careNotes', 'c1', OLDER], { notes: [n('a', 'x'), n('c', 'keep too')], today: TODAY, timezone: 'UTC' });
    (deleteCareNote as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeleteCareNote(), { wrapper: wrapper(qc) });
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', noteId: 'a' });
    });
    expect(win(qc, {}).map((x) => x.id)).toEqual(['b']);
    expect(win(qc, OLDER).map((x) => x.id)).toEqual(['c']);
  });

  it('N: a failed delete removes nothing, and another circle is never touched', async () => {
    const qc = client();
    qc.setQueryData(['careNotes', 'c1', {}], { notes: [n('a', 'x')], today: TODAY, timezone: 'UTC' });
    qc.setQueryData(['careNotes', 'c2', {}], { notes: [n('a', 'c2')], today: TODAY, timezone: 'UTC' });
    (deleteCareNote as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => useDeleteCareNote(), { wrapper: wrapper(qc) });
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', noteId: 'a' }).catch(() => {});
    });
    expect(win(qc, {}).map((x) => x.id)).toEqual(['a']);
    (deleteCareNote as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    await act(async () => {
      await result.current.mutateAsync({ circleId: 'c1', noteId: 'a' });
    });
    expect((qc.getQueryData(['careNotes', 'c2', {}]) as { notes: N[] }).notes).toHaveLength(1);
  });
});
