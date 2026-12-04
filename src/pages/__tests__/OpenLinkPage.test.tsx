import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';

// Email deep links `/open/<target>?c=&src=` on the web. The page and AuthGuard are real; the circle list and the
// analytics sink are stubs. Destinations are probes that print where the viewer ended up.

const mockCircles = vi.fn();
vi.mock('@/hooks/useCircles', () => ({ useCircles: () => mockCircles() }));

const mockTarget = vi.fn();
vi.mock('@/lib/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics')>();
  return {
    ...actual,
    Analytics: { ...actual.Analytics, openLinkResolved: (...a: unknown[]) => mockTarget(...a) },
  };
});

import OpenLinkPage, { __resetOpenLinkReportedForTests } from '@/pages/OpenLinkPage';
import { AuthGuard } from '@/components/AuthGuard';
import { useAuthStore } from '@/store/authStore';

const MINE = 'circle-mine';
const THEIRS = 'circle-theirs';

function Where() {
  const l = useLocation();
  const st = l.state as { from?: { pathname?: string; search?: string }; openCreate?: boolean } | null;
  return (
    <p data-testid="where">
      {l.pathname}
      {l.search}
      {st?.from ? ` from=${st.from.pathname}${st.from.search ?? ''}` : ''}
      {st?.openCreate ? ' openCreate' : ''}
      {(l.state as { circleLinkNotMember?: string } | null)?.circleLinkNotMember
        ? ` notMember=${(l.state as { circleLinkNotMember: string }).circleLinkNotMember}`
        : ''}
    </p>
  );
}

function setCircles(ids: string[] | 'pending' | 'error') {
  if (ids === 'pending') mockCircles.mockReturnValue({ isPending: true, isError: false, data: undefined });
  else if (ids === 'error') mockCircles.mockReturnValue({ isPending: false, isError: true, data: undefined });
  else mockCircles.mockReturnValue({ isPending: false, isError: false, data: ids.map((id) => ({ id })) });
}

function signIn(signedIn: boolean) {
  useAuthStore.setState({
    isAuthenticated: signedIn,
    isBootstrapping: false,
    user: signedIn ? ({ id: 'u1', email: 'a@b.c', first_name: 'A', last_name: 'B' } as never) : null,
  });
}

function renderAt(url: string) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/login" element={<Where />} />
          <Route
            element={
              <AuthGuard>
                <Where />
              </AuthGuard>
            }
          >
            <Route path="/circles" element={<Where />} />
          </Route>
          <Route
            path="/open"
            element={
              <AuthGuard>
                <OpenLinkPage />
              </AuthGuard>
            }
          />
          <Route
            path="/open/:target/*"
            element={
              <AuthGuard>
                <OpenLinkPage />
              </AuthGuard>
            }
          />
          <Route path="/circles/:id/*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const where = async () => (await screen.findByTestId('where')).textContent;

beforeEach(() => {
  vi.clearAllMocks();
  __resetOpenLinkReportedForTests();
  signIn(true);
  setCircles([MINE]);
});

describe('OpenLinkPage: every target lands on the matching page of the viewer\'s circle', () => {
  it.each([
    ['today', `/circles/${MINE}`],
    ['meds', `/circles/${MINE}/meds`],
    ['history', `/circles/${MINE}/meds?tab=history`],
    ['report', `/circles/${MINE}/report?from=today`],
    ['vitals', `/circles/${MINE}/vitals`],
    ['calendar', `/circles/${MINE}/calendar`],
    ['tasks', `/circles/${MINE}/tasks`],
    ['notes', `/circles/${MINE}/notes`],
    ['emergency', `/circles/${MINE}/emergency`],
    ['documents', `/circles/${MINE}/documents`],
    ['members', `/circles/${MINE}/members`],
    ['activity', `/circles/${MINE}/activity`],
  ])('P: /open/%s -> %s, the src tag is not carried to the destination', async (target, expected) => {
    renderAt(`/open/${target}?c=${MINE}&src=weekly_digest`);
    expect(await where()).toBe(expected);
    expect(mockTarget).toHaveBeenCalledTimes(1);
    expect(mockTarget).toHaveBeenCalledWith({ target, src: 'weekly_digest' });
  });

  it('P: new-circle opens the circle list with the Create form requested, no circle needed', async () => {
    renderAt('/open/new-circle?src=welcome');
    expect(await where()).toBe('/circles openCreate');
    expect(mockTarget).toHaveBeenCalledWith({ target: 'new-circle', src: 'welcome' });
  });
});

describe('OpenLinkPage: never another circle\'s data', () => {
  it('N: a circle that is not the viewer\'s goes to the circle list, whatever the target', async () => {
    renderAt(`/open/meds?c=${THEIRS}&src=x`);
    expect(await where()).toBe('/circles');
    expect(screen.queryByText(new RegExp(THEIRS))).not.toBeInTheDocument();
  });

  it('N: a missing c goes to the circle list', async () => {
    renderAt('/open/meds?src=x');
    expect(await where()).toBe('/circles');
  });

  it.each(['../../x', '..%2F..%2Fx', 'a/b', '', 'a%20b'])('N: malformed c=%j goes to the circle list', async (c) => {
    renderAt(`/open/vitals?c=${c}&src=x`);
    expect(await where()).toBe('/circles');
  });

  it('N: a circle list that could not be read is NOT membership: circle list, not the circle', async () => {
    setCircles('error');
    renderAt(`/open/meds?c=${MINE}`);
    expect(await where()).toBe('/circles');
  });

  it('N: while the list is still loading nothing navigates', async () => {
    setCircles('pending');
    renderAt(`/open/meds?c=${MINE}`);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
  });
});

describe('OpenLinkPage: unknown target, bare /open, malformed params', () => {
  it('P: an unknown target is that circle\'s Today, reported as `unknown`', async () => {
    renderAt(`/open/nonsense?c=${MINE}&src=promo`);
    expect(await where()).toBe(`/circles/${MINE}`);
    expect(mockTarget).toHaveBeenCalledWith({ target: 'unknown', src: 'promo' });
  });

  it('P: bare /open with a circle is that circle\'s Today; without one the circle list', async () => {
    renderAt(`/open?c=${MINE}`);
    expect(await where()).toBe(`/circles/${MINE}`);
  });

  it('N: bare /open with no circle is the circle list', async () => {
    renderAt('/open?src=welcome');
    expect(await where()).toBe('/circles');
    expect(mockTarget).toHaveBeenCalledWith({ target: 'unknown', src: 'welcome' });
  });

  it('N: extra path segments are ignored (never a deeper path)', async () => {
    renderAt(`/open/meds/../../admin?c=${MINE}`);
    expect(await where()).toBe(`/circles/${MINE}/meds`);
  });

  it.each([
    ['uppercase and symbols', 'Weekly-Digest!!', 'weeklydigest'],
    ['markup', '"><img src=x onerror=alert(1)>', 'imgsrcxonerroralert1'],
    ['too long', 'a'.repeat(80), 'a'.repeat(40)],
    ['empty', '', 'none'],
  ])('N: src %s is reported as a sanitised token only', async (_n, raw, expected) => {
    renderAt(`/open/meds?c=${MINE}&src=${encodeURIComponent(raw)}`);
    await where();
    expect(mockTarget).toHaveBeenCalledWith({ target: 'meds', src: expected });
    expect(mockTarget.mock.calls[0][0].src).toMatch(/^([a-z0-9_]{1,40}|none)$/);
  });

  it('N: the circle id is never part of the analytics call', async () => {
    renderAt(`/open/meds?c=${MINE}&src=x`);
    await where();
    expect(JSON.stringify(mockTarget.mock.calls)).not.toContain(MINE);
  });

  it('N: one link reports ONE event, even when the page renders again', async () => {
    const { rerender } = renderAt(`/open/meds?c=${MINE}&src=x`);
    await where();
    rerender(<div />);
    expect(mockTarget).toHaveBeenCalledTimes(1);
  });
});

describe('OpenLinkPage: signed out', () => {
  it('P: goes through the existing sign-in with the exact link parked as the return path (target, c and src kept)', async () => {
    signIn(false);
    renderAt(`/open/vitals?c=${MINE}&src=weekly_digest`);
    expect(await where()).toBe(`/login from=/open/vitals?c=${MINE}&src=weekly_digest`);
  });

  it('N: signed out, nothing is read, nothing is reported and no circle page is shown', async () => {
    signIn(false);
    renderAt(`/open/meds?c=${MINE}&src=x`);
    await where();
    expect(mockTarget).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(new RegExp(`/circles/${MINE}`))).not.toBeInTheDocument());
  });

  it('N: while the session is still bootstrapping nothing navigates and nothing is reported', async () => {
    useAuthStore.setState({ isAuthenticated: false, isBootstrapping: true, user: null });
    renderAt(`/open/meds?c=${MINE}`);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
    expect(mockTarget).not.toHaveBeenCalled();
  });
});

describe('OpenLinkPage: the "not in this circle" reason', () => {
  const FOREIGN = '3f2b8c1e-9a4d-4e6b-8f10-2c7d5a9b0e44';

  it('P: a well-formed c that is not mine goes to the list with the reason (email_link with src)', async () => {
    renderAt(`/open/meds?c=${FOREIGN}&src=coach_meds`);
    expect(await where()).toBe('/circles notMember=email_link');
  });

  it('P: without src the reason is deep_link', async () => {
    renderAt(`/open/meds?c=${FOREIGN}`);
    expect(await where()).toBe('/circles notMember=deep_link');
  });

  it('N: list read failed -> the list with no reason', async () => {
    setCircles('error');
    renderAt(`/open/meds?c=${FOREIGN}&src=coach_meds`);
    expect(await where()).toBe('/circles');
  });

  it('N: malformed c or no c -> no reason', async () => {
    for (const url of ['/open/meds?c=nope&src=x', '/open/meds?src=x', '/open/nonsense?c=nope']) {
      const view = renderAt(url);
      expect(await where()).toBe('/circles');
      view.unmount();
      __resetOpenLinkReportedForTests();
    }
  });
});
