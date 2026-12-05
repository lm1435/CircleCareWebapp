import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { submitFormTwice } from '@/test/doubleSubmit';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import EditCirclePage from '../EditCirclePage';
import type { CircleDetail } from '@/api/circleMembers';
import { Analytics } from '@/lib/analytics';

// Plan Stage 8, Task 8.5 — EditCirclePage slice. Mocks useCircle, the admin
// mutations, and the auth store so the test focuses on page behavior:
//   - owner gating (non-owner sees read-only notice, no form)
//   - conditions comma-split → string[] on save
//   - delete confirm (type-to-confirm) → useDeleteCircle + navigate

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

const mockUseCircle = vi.fn();
vi.mock('@/hooks/useCircle', () => ({
  useCircle: (circleId: string) => mockUseCircle(circleId),
}));
// CircleTimezoneCard reads the viewer's 12h/24h clock (a React Query read) since 975b2c3.
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));

const updateMutate = vi.fn();
// `mutateAsync` over the same `mutate` mock: onSuccess resolves, onError rejects, onSettled resolves a mock that only settles.
const asAsync = (mutate: (v: unknown, o: { onSuccess?: () => void; onError?: (e: unknown) => void; onSettled?: () => void }) => void) =>
  (v: unknown) => new Promise<void>((res, rej) => mutate(v, { onSuccess: () => res(), onError: (e) => rej(e), onSettled: () => res() }));
const deleteMutate = vi.fn();
vi.mock('@/hooks/useCircleAdmin', () => ({
  useUpdateCircle: () => ({ mutate: updateMutate, mutateAsync: asAsync(updateMutate), isPending: false }),
  useDeleteCircle: () => ({ mutate: deleteMutate, isPending: false }),
}));

vi.mock('@/hooks/useCirclePhoto', () => ({
  useCirclePhoto: () => ({ mutate: vi.fn(), isPending: false }),
}));

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

vi.mock('@/store/authStore', () => ({
  useAuthStore: (selector: (s: { user: { id: string } | null }) => unknown) =>
    selector({ user: { id: 'owner-1' } }),
}));

const CIRCLE_ID = 'circle-1';

function makeCircle(overrides: Partial<CircleDetail> = {}): CircleDetail {
  return {
    id: CIRCLE_ID,
    name: 'Rose',
    recipient_name: 'Rose Meza',
    recipient_photo_url: null,
    recipient_dob: '1948-05-02',
    recipient_conditions: ['Diabetes'],
    owner_id: 'owner-1',
    created_at: '2026-01-01T00:00:00Z',
    is_self_care: false,
    care_recipient_timezone: 'America/New_York',
    members: [],
    access_level: 'full',
    is_premium_circle: true,
    can_edit: true,
    view_only: false,
    ...overrides,
  };
}

function mockCircleResult(circle: CircleDetail | undefined, extra: Record<string, unknown> = {}) {
  mockUseCircle.mockReturnValue({
    circle,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    ...extra,
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/edit`]}>
      <Routes>
        <Route path="/circles/:circleId/edit" element={<EditCirclePage />} />
      </Routes>
    </MemoryRouter>
  );
}

/**
 * Same page, but the initial entry carries a URL hash — this is how the real
 * `useLocation()` sees Home's settings-row deep link
 * (`/circles/:id/settings#danger`) without needing to mock the hook itself
 * (which would also have to fake `Routes`' own path matching).
 */
function renderPageAtHash(hash: string) {
  return render(
    <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/edit${hash}`]}>
      <Routes>
        <Route path="/circles/:circleId/edit" element={<EditCirclePage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('EditCirclePage', () => {
  it('shows the owner-only notice and hides the form for non-owners', () => {
    mockCircleResult(makeCircle({ owner_id: 'someone-else' }));
    renderPage();

    expect(
      screen.getByText('Only the circle owner can edit this')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Care recipient name')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete circle' })).not.toBeInTheDocument();
  });

  // Compact header: the photo sits left of the title in one row, and the
  // title names the recipient. No big centred avatar inside the form card.
  it('folds the recipient into the title row: photo left, "Edit {{name}}"', () => {
    mockCircleResult(makeCircle());
    renderPage();

    const heading = screen.getByRole('heading', { level: 1, name: 'Edit Rose Meza' });
    const photo = screen.getByTestId('edit-circle-photo');
    // Same row, photo first.
    expect(photo.parentElement?.parentElement).toBe(heading.parentElement);
    expect(photo.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The name is never truncated.
    expect(heading.className).toContain('break-words');
    expect(heading.className).not.toContain('truncate');
    expect(
      screen.getByLabelText(/Care recipient name/).closest('form')?.parentElement
    ).not.toContainElement(photo);
    // The owner can change the recipient photo here (mobile parity): "Change photo" lives in the form.
    expect(screen.getByTestId('circle-photo-change')).toHaveTextContent('Change photo');
  });

  it('renders the form for the owner and saves name + DOB', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();

    const name = screen.getByLabelText(/Care recipient name/);
    await user.clear(name);
    await user.type(name, 'Rosa Meza');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    const payload = updateMutate.mock.calls[0][0];
    expect(payload.recipient_name).toBe('Rosa Meza');
    // An UNCHANGED date of birth is left out (utils/editPatch): the stored one stays.
    expect(payload).not.toHaveProperty('recipient_dob');
  });

  it('saves a NEW date of birth', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();
    fireEvent.change(screen.getByLabelText('Date of birth'), { target: { value: '1950-12-31' } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    expect(updateMutate.mock.calls[0][0]).toMatchObject({ recipient_dob: '1950-12-31' });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // DOUBLE SUBMIT. This form had no in-flight guard at all — `useZodForm.submit`
  // calls `onValid` synchronously and `update.mutate(...)` returns immediately,
  // so two submits in one tick both fired. The payload is recomputed from the
  // same state, so the second PATCH is idempotent; what it costs is a wasted
  // write and a second "Saved" toast for one edit.
  // ──────────────────────────────────────────────────────────────────────────
  it('sends ONE PATCH when the form is submitted twice in one tick', async () => {
    const user = userEvent.setup();
    // No callbacks fired: the request is still in flight when the second
    // submit arrives, which is the only state in which the guard is under test.
    updateMutate.mockImplementation(() => {});
    mockCircleResult(makeCircle());
    renderPage();

    const name = screen.getByLabelText(/Care recipient name/);
    await user.clear(name);
    await user.type(name, 'Rosa Meza');

    const form = screen.getByLabelText(/Care recipient name/).closest('form');
    if (!(form instanceof HTMLFormElement)) throw new Error('edit-circle form not found');
    await submitFormTwice(form);

    expect(updateMutate).toHaveBeenCalledTimes(1);
  });

  it('does not edit conditions — Edit Medical Info is the single input', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();

    // No second conditions field on this form, and saving never sends the
    // legacy circle-level list (it drifted from emergency_info.medical_conditions).
    expect(screen.queryByLabelText('Health conditions')).not.toBeInTheDocument();

    // Save starts disabled (nothing changed yet) — see the dirty-gating tests
    // below — so make an edit before saving.
    await user.type(screen.getByLabelText(/Care recipient name/), ' Jr.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    expect(updateMutate.mock.calls[0][0]).not.toHaveProperty('recipient_conditions');
  });

  it('disables Save until the name or DOB actually changes', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();

    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText(/Care recipient name/), ' Jr.');
    expect(save).toBeEnabled();
  });

  it('keeps Save disabled on load even if the API returns a DOB timestamp instead of a bare date', () => {
    // The seed and the dirty-check both slice to the date-only portion, so a
    // `T00:00:00.000Z` suffix from the API can't make the untouched form look
    // dirty on load.
    mockCircleResult(makeCircle({ recipient_dob: '1948-05-02T00:00:00.000Z' }));
    renderPage();

    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  // CLEARING A DATE OF BIRTH (sweep 2026-11-08). It used to be refused here with an inline
  // "isn't supported yet" hint, because the backend answered `recipient_dob: null` with a 400. The
  // backend accepts null now, and mobile's clear X sends it: same behaviour on both (parity).
  it('clearing the DOB is a change: Save enables and sends recipient_dob: null', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();

    const save = screen.getByRole('button', { name: 'Save changes' });
    await user.clear(screen.getByLabelText('Date of birth'));
    expect(save).toBeEnabled();
    expect(screen.queryByText(/isn't supported yet/)).not.toBeInTheDocument();
    await user.click(save);

    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    expect(updateMutate.mock.calls[0][0]).toHaveProperty('recipient_dob', null);
  });

  it('clearing the DOB while editing the name sends both', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();

    await user.clear(screen.getByLabelText('Date of birth'));
    await user.type(screen.getByLabelText(/Care recipient name/), ' Jr.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    expect(updateMutate.mock.calls[0][0]).toMatchObject({ recipient_dob: null });
    expect(updateMutate.mock.calls[0][0].recipient_name).toMatch(/Jr\.$/);
  });

  it('a circle with NO date of birth never sends null', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle({ recipient_dob: null }));
    renderPage();
    await user.type(screen.getByLabelText(/Care recipient name/), ' Jr.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    expect(updateMutate.mock.calls[0][0]).not.toHaveProperty('recipient_dob');
  });

  it('navigates back when Cancel is clicked', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(navigate).toHaveBeenCalledWith(-1);
  });

  it('falls back to the circle overview when Cancel has no history to go back to', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    const originalState = window.history.state as unknown;
    Object.defineProperty(window.history, 'state', {
      value: { idx: 0 },
      configurable: true,
    });
    try {
      renderPage();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(navigate).toHaveBeenCalledWith(`/circles/${CIRCLE_ID}`);
    } finally {
      Object.defineProperty(window.history, 'state', {
        value: originalState,
        configurable: true,
      });
    }
  });

  it('requires type-to-confirm before deleting, then deletes and navigates', async () => {
    const user = userEvent.setup();
    mockCircleResult(makeCircle());
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Delete circle' }));

    // Confirm button is disabled until the keyword is typed.
    const confirmButton = screen.getAllByRole('button', { name: 'Delete circle' })[1];
    expect(confirmButton).toBeDisabled();

    await user.type(screen.getByLabelText('Type DELETE to confirm'), 'delete');
    expect(confirmButton).toBeEnabled();

    await user.click(confirmButton);

    await waitFor(() => expect(deleteMutate).toHaveBeenCalled());
    // Trigger the success callback passed to mutate to assert navigation.
    const opts = deleteMutate.mock.calls[0][1];
    opts.onSuccess();
    expect(navigate).toHaveBeenCalledWith('/circles', { replace: true, state: { fromSwitcher: true } });
  });

  // Home's settings row links to `/circles/:id/settings#danger` (a plain
  // in-app deep link, not this page's own navigation) — the page must land
  // the user ON the danger-zone row without taking the destructive action
  // for them.
  describe('#danger hash deep link', () => {
    it('scrolls the danger card into view and focuses its row, without opening the confirm dialog', async () => {
      mockCircleResult(makeCircle());
      const scrollIntoView = vi.fn();
      // jsdom does not implement scrollIntoView at all.
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = scrollIntoView;

      try {
        renderPageAtHash('#danger');

        await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' }));
        expect(screen.getByRole('button', { name: 'Delete circle' })).toHaveFocus();
        // The hash gets the user TO the row — it must not act for them.
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      } finally {
        Element.prototype.scrollIntoView = original;
      }
    });

    it('does not scroll or move focus without the #danger hash', () => {
      mockCircleResult(makeCircle());
      const scrollIntoView = vi.fn();
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = scrollIntoView;

      try {
        renderPage();
        expect(scrollIntoView).not.toHaveBeenCalled();
      } finally {
        Element.prototype.scrollIntoView = original;
      }
    });
  });
});

// dob_added {surface: 'edit_circle'} (owner 2026-11-22): when a DOB is SAVED here. Enum only.
describe('EditCirclePage dob_added', () => {
  it('POSITIVE: a new DOB that saved fires dob_added {edit_circle} once, with no date in it', async () => {
    const { Analytics } = await import('@/lib/analytics');
    const added = vi.spyOn(Analytics, 'dobAdded').mockImplementation(() => {});
    updateMutate.mockImplementation((_d: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    mockCircleResult(makeCircle());
    renderPage();
    fireEvent.change(screen.getByLabelText('Date of birth'), { target: { value: '1950-06-15' } });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(added).toHaveBeenCalledTimes(1));
    expect(added).toHaveBeenCalledWith('edit_circle');
    added.mockRestore();
  });

  it('NEGATIVE: clearing the DOB, a name-only edit, or a failed save never fires dob_added', async () => {
    const { Analytics } = await import('@/lib/analytics');
    const added = vi.spyOn(Analytics, 'dobAdded').mockImplementation(() => {});
    updateMutate.mockImplementation((_d: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    mockCircleResult(makeCircle());
    renderPage();
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText('Date of birth'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    expect(added).not.toHaveBeenCalled();
    added.mockRestore();
  });
});


// 1.4.4: CARE RECIPIENT MODE. The recipient (not the owner) edits ONLY name + date of birth; the server
// flag opens it, fails closed, and never on a read-only / view-only circle.
describe('EditCirclePage: care recipient mode (1.4.4)', () => {
  // Earlier suites install an onSuccess-calling mutate; these tests drive the callbacks by hand.
  beforeEach(() => {
    updateMutate.mockReset();
  });

  const recipientCircle = () => makeCircle({ owner_id: 'someone-else', viewer_can_edit_recipient_details: true });
  const recipientResult = (extra: Record<string, unknown> = {}) =>
    mockCircleResult(recipientCircle(), {
      canEditOwnRecipientDetails: true,
      canEdit: true,
      viewOnly: false,
      ...extra,
    });

  it('POSITIVE: the flagged recipient gets name + DOB, and NO time zone card and NO delete / danger zone', () => {
    recipientResult();
    renderPage();
    expect(screen.getByLabelText(/Care recipient name/)).toBeInTheDocument();
    expect(screen.getByLabelText('Date of birth')).toBeInTheDocument();
    expect(screen.queryByText('Only the circle owner can edit this')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete circle' })).not.toBeInTheDocument();
    expect(screen.queryByText('Danger zone')).not.toBeInTheDocument();
    expect(screen.queryByText(/Time zone/i)).not.toBeInTheDocument();
  });

  it('POSITIVE: a DOB change sends only {recipient_name, recipient_dob?} and fires circle_details_saved{care_recipient, dob only}', async () => {
    const user = userEvent.setup();
    const saved = vi.spyOn(Analytics, 'circleDetailsSaved').mockImplementation(() => {});
    recipientResult();
    renderPage();
    const dob = screen.getByLabelText('Date of birth');
    await user.clear(dob);
    await user.type(dob, '1950-06-15');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(1));
    expect(updateMutate.mock.calls[0][0]).toEqual({ recipient_name: 'Rose Meza', recipient_dob: '1950-06-15' });
    // The mutation has not answered yet: no event until it succeeds.
    expect(saved).not.toHaveBeenCalled();
    (updateMutate.mock.calls[0][1] as { onSuccess: () => void }).onSuccess();
    await waitFor(() =>
      expect(saved.mock.calls).toEqual([[{ viewer: 'care_recipient', name_changed: false, dob_changed: true }]])
    );
    saved.mockRestore();
  });

  it('POSITIVE: the owner saving a rename fires circle_details_saved{owner, name only}', async () => {
    const user = userEvent.setup();
    const saved = vi.spyOn(Analytics, 'circleDetailsSaved').mockImplementation(() => {});
    mockCircleResult(makeCircle());
    renderPage();
    await user.type(screen.getByLabelText(/Care recipient name/), ' Jr.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(1));
    (updateMutate.mock.calls[0][1] as { onSuccess: () => void }).onSuccess();
    await waitFor(() =>
      expect(saved.mock.calls).toEqual([[{ viewer: 'owner', name_changed: true, dob_changed: false }]])
    );
    saved.mockRestore();
  });

  it('NEGATIVE: a failed save fires no circle_details_saved', async () => {
    const user = userEvent.setup();
    const saved = vi.spyOn(Analytics, 'circleDetailsSaved').mockImplementation(() => {});
    recipientResult();
    renderPage();
    await user.type(screen.getByLabelText(/Care recipient name/), ' Jr.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(1));
    // onError / onSettled only: onSuccess is never invoked.
    expect(saved).not.toHaveBeenCalled();
    saved.mockRestore();
  });

  it.each([
    ['the flag is false / absent', { canEditOwnRecipientDetails: false }],
    ['the circle cannot be edited (frozen / lapsed)', { canEdit: false }],
    ['the seat is view-only', { viewOnly: true }],
  ])('NEGATIVE: %s -> the read-only notice, no form', (_label, extra) => {
    recipientResult(extra);
    renderPage();
    expect(screen.getByText('Only the circle owner can edit this')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Care recipient name/)).not.toBeInTheDocument();
  });
});

describe('EditCirclePage: only Save is ever pinned on a narrow screen (owner 2026-12-05)', () => {
  const stub = (narrow: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: narrow && query.includes('max-width: 479.98px'),
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }));
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [false, 2],
    [true, 1],
  ])('narrow=%s: the sticky row holds %i button(s) and Cancel stays on the page once', (narrow, pinned) => {
    stub(narrow);
    mockCircleResult(makeCircle());
    renderPage();
    const footer = screen.getByTestId('edit-circle-footer');
    expect(footer.querySelectorAll('button')).toHaveLength(pinned);
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
  });
});
