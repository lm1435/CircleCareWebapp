import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { Mock } from 'vitest';
import { apiClient } from '@/lib/api';
import { useMedicationRoster } from '@/hooks/useCalendarEvents';
import { useMedicationRosterLookup } from '@/hooks/useMedicationRosterLookup';

// EXACT CONFIRMATIONS (owner decision 2026-12-02): the Delete / Discontinue /
// Reactivate dialogs and the edit form's linked note read the dose times off
// the SAME roster request the Medications page lists from, never a calendar
// window. `apiClient.get` is globally mocked in src/test/setup.ts.

const get = apiClient.get as unknown as Mock;
const CIRCLE = 'circle-1';
const EVENTS_URL = `/circles/${CIRCLE}/events`;
const eventsCalls = () => get.mock.calls.filter(([url]) => url === EVENTS_URL);
const ROW = { id: 'm1', circle_id: CIRCLE, event_type: 'medication', title: 'Ibuprofen' };

function makeWrapper() {
  // The app's own freshness window (lib/queryClient): a second reader inside it
  // is answered from the cache, with no refetch and so no loading state.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60 * 1000 } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ success: true, data: { events: [ROW] } });
});

describe('useMedicationRosterLookup', () => {
  it('POSITIVE pending first (no rows offered), then the complete roster, from the roster request', async () => {
    const { result } = renderHook(() => useMedicationRosterLookup(CIRCLE), { wrapper: makeWrapper() });
    expect(result.current).toMatchObject({ roster: null, pending: true });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.roster).toEqual([ROW]);
    expect(eventsCalls()).toHaveLength(1);
    expect(eventsCalls()[0][1]).toEqual({
      params: { includeDiscontinued: 'true', includeInactiveRoots: 'true', includeAsNeeded: 'true' },
    });
  });

  it('POSITIVE it shares the Medications page cache entry: one request for both readers', async () => {
    const wrapper = makeWrapper();
    const page = renderHook(() => useMedicationRoster(CIRCLE), { wrapper });
    await waitFor(() => expect(page.result.current.data).toEqual([ROW]));
    const { result } = renderHook(() => useMedicationRosterLookup(CIRCLE), { wrapper });
    await waitFor(() => expect(result.current).toMatchObject({ roster: [ROW], pending: false }));
    expect(eventsCalls()).toHaveLength(1);
  });

  it('POSITIVE fallback: a failed read is NOT pending and offers no rows (the caller says "all of this medication\'s times")', async () => {
    get.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useMedicationRosterLookup(CIRCLE), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.roster).toBeNull();
  });

  it('NEGATIVE disabled (a task delete): no request, not pending, no rows', async () => {
    const { result } = renderHook(() => useMedicationRosterLookup(CIRCLE, false), {
      wrapper: makeWrapper(),
    });
    expect(result.current).toMatchObject({ roster: null, pending: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(eventsCalls()).toHaveLength(0);
  });
});
