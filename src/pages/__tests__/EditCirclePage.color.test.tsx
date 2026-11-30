import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import EditCirclePage from '../EditCirclePage';
import type { CircleDetail } from '@/api/circleMembers';
import { Analytics } from '@/lib/analytics';
import { Avatar } from '@/components/ui';

// Circle colour: the owner (inside the form) and a manager (colour-only view) pick the care recipient's
// shared avatar colour. Mocks useCircle, the admin mutations, the auth store and the toast.

const mockUseCircle = vi.fn();
vi.mock('@/hooks/useCircle', () => ({ useCircle: (id: string) => mockUseCircle(id) }));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));

const updateMutate = vi.fn();
// `mutateAsync` over the same `mutate` mock: onSuccess resolves, onError rejects, onSettled resolves a mock that only settles.
const asAsync = (mutate: (v: unknown, o: { onSuccess?: () => void; onError?: (e: unknown) => void; onSettled?: () => void }) => void) =>
  (v: unknown) => new Promise<void>((res, rej) => mutate(v, { onSuccess: () => res(), onError: (e) => rej(e), onSettled: () => res() }));
vi.mock('@/hooks/useCircleAdmin', () => ({
  useUpdateCircle: () => ({ mutate: updateMutate, mutateAsync: asAsync(updateMutate), isPending: false }),
  useDeleteCircle: () => ({ mutate: vi.fn(), isPending: false }),
}));

const photoMutate = vi.fn();
vi.mock('@/hooks/useCirclePhoto', () => ({
  useCirclePhoto: () => ({ mutate: photoMutate, mutateAsync: asAsync(photoMutate), isPending: false }),
}));

// The re-encode needs a real canvas: the page tests hand the picked file through (a gif is still refused as a type).
vi.mock('@/api/circlePhoto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/circlePhoto')>();
  return {
    ...actual,
    prepareCirclePhoto: async (f: File) => (f.type === 'image/gif' ? { problem: 'type' as const } : { file: f }),
  };
});

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

let currentUser = 'owner-1';
vi.mock('@/store/authStore', () => ({
  useAuthStore: (selector: (s: { user: { id: string } | null }) => unknown) =>
    selector({ user: { id: currentUser } }),
}));

const CIRCLE_ID = 'circle-1';

function makeCircle(overrides: Partial<CircleDetail> = {}): CircleDetail {
  return {
    id: CIRCLE_ID,
    name: 'Rose',
    recipient_name: 'Rose Meza',
    recipient_photo_url: null,
    recipient_avatar_color: null,
    recipient_dob: '1948-05-02',
    recipient_conditions: [],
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

function setViewer(
  circle: CircleDetail,
  extra: Record<string, unknown> = {}
): void {
  mockUseCircle.mockReturnValue({
    circle,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    canEdit: circle.can_edit,
    viewOnly: circle.view_only,
    canEditOwnRecipientDetails: false,
    viewerRole: 'owner',
    ...extra,
  });
}

const asManager = (circle = makeCircle(), extra: Record<string, unknown> = {}): void => {
  currentUser = 'manager-1';
  setViewer(circle, { viewerRole: 'manager', ...extra });
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/edit`]}>
      <Routes>
        <Route path="/circles/:circleId/edit" element={<EditCirclePage />} />
      </Routes>
    </MemoryRouter>
  );
}

// Compare avatars by colour only: the size changes the font size, not the gradient.
const colourOf = (el: Element | null | undefined): string | undefined =>
  el?.getAttribute('style')?.replace(/font-size:[^;]+;?/, '').trim();

let changed: ReturnType<typeof vi.spyOn>;
let photoChanged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  currentUser = 'owner-1';
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
  photoChanged = vi.spyOn(Analytics, 'circlePhotoChanged').mockImplementation(() => {});
  changed = vi.spyOn(Analytics, 'circleColorChanged').mockImplementation(() => {});
  vi.spyOn(Analytics, 'circleDetailsSaved').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const succeed = (_d: unknown, opts?: { onSuccess?: () => void; onSettled?: () => void }) => {
  opts?.onSuccess?.();
  opts?.onSettled?.();
};

describe('EditCirclePage circle colour: owner', () => {
  it('POSITIVE: the owner picks a colour and saves it together with another field in one PATCH', async () => {
    updateMutate.mockImplementation(succeed);
    setViewer(makeCircle());
    renderPage();
    const user = userEvent.setup();
    expect(screen.getByRole('heading', { name: 'Circle color' })).toBeInTheDocument();
    expect(screen.getByText('Everyone in this circle sees it.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Care recipient name/));
    await user.type(screen.getByLabelText(/Care recipient name/), 'Rosa Meza');
    await user.click(screen.getByTestId('avatar-color-coral'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate.mock.calls[0]![0]).toEqual({
      recipient_name: 'Rosa Meza',
      recipient_avatar_color: 'coral',
    });
  });

  it('POSITIVE: a colour-only change enables Save and fires circle_color_changed once on success', async () => {
    updateMutate.mockImplementation(succeed);
    setViewer(makeCircle());
    renderPage();
    const user = userEvent.setup();
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();
    await user.click(screen.getByTestId('avatar-color-dusk'));
    expect(save).toBeEnabled();
    await user.click(save);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith({ color: 'dusk', role: 'owner', cleared: false });
    expect(showToast).toHaveBeenCalledWith('Circle updated.', 'success');
  });

  it('POSITIVE: "Use automatic color" sends null and reports cleared', async () => {
    updateMutate.mockImplementation(succeed);
    setViewer(makeCircle({ recipient_avatar_color: 'coral' }));
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Use automatic color' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateMutate.mock.calls[0]![0]).toMatchObject({ recipient_avatar_color: null });
    expect(changed).toHaveBeenCalledWith({ color: 'none', role: 'owner', cleared: true });
  });

  it('POSITIVE: a custom hue is reported as "hue", never the raw value', async () => {
    updateMutate.mockImplementation(succeed);
    setViewer(makeCircle());
    renderPage();
    const slider = screen.getByTestId('avatar-color-hue-slider');
    fireEvent.change(slider, { target: { value: '200' } });
    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateMutate.mock.calls[0]![0]).toMatchObject({ recipient_avatar_color: 'hue:200' });
    expect(changed).toHaveBeenCalledWith({ color: 'hue', role: 'owner', cleared: false });
  });

  it('POSITIVE: the header avatar renders the saved colour; unset falls back to the name hash', () => {
    setViewer(makeCircle({ recipient_avatar_color: 'coral' }));
    const { unmount } = renderPage();
    const coral = render(<Avatar name="Rose Meza" colorKey="coral" />).container.firstElementChild!;
    const shown = screen.getByTestId('edit-circle-photo').firstElementChild!;
    expect(colourOf(shown)).toBe(colourOf(coral));
    unmount();
    const { recipient_avatar_color: _omit, ...legacy } = makeCircle();
    setViewer(legacy as CircleDetail);
    renderPage();
    const hash = render(<Avatar name="Rose Meza" colorKey={null} />).container.firstElementChild!;
    expect(colourOf(screen.getAllByTestId('edit-circle-photo')[0]!.firstElementChild)).toBe(colourOf(hash));
    expect(colourOf(hash)).not.toBe(colourOf(coral));
  });

  it('NEGATIVE: a name-only save sends no colour field and fires no colour event', async () => {
    updateMutate.mockImplementation(succeed);
    setViewer(makeCircle({ recipient_avatar_color: 'coral' }));
    renderPage();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Care recipient name/), 'x');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateMutate.mock.calls[0]![0]).not.toHaveProperty('recipient_avatar_color');
    expect(changed).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a failed save fires no colour event and the saved colour stays shown', async () => {
    // The hook's onError toasts; the page only ever hears onSettled.
    updateMutate.mockImplementation((_d: unknown, opts?: { onError?: (e: unknown) => void; onSettled?: () => void }) => {
      opts?.onError?.(new Error('failed'));
      opts?.onSettled?.();
    });
    setViewer(makeCircle({ recipient_avatar_color: 'coral' }));
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('avatar-color-dusk'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(changed).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalledWith('Circle updated.', 'success');
    const coral = render(<Avatar name="Rose Meza" colorKey="coral" />).container.firstElementChild!;
    expect(colourOf(screen.getByTestId('edit-circle-photo').firstElementChild)).toBe(colourOf(coral));
  });
});

describe('EditCirclePage circle colour: manager', () => {
  it('POSITIVE: a manager sees ONLY the colour section and the PATCH body is exactly that one field', async () => {
    updateMutate.mockImplementation(succeed);
    asManager();
    renderPage();
    const user = userEvent.setup();
    expect(screen.getByTestId('circle-color-section')).toBeInTheDocument();
    await user.click(screen.getByTestId('avatar-color-plum'));
    await user.click(screen.getByTestId('circle-color-save'));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate.mock.calls[0]![0]).toStrictEqual({ recipient_avatar_color: 'plum' });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith({ color: 'plum', role: 'manager', cleared: false });
    expect(showToast).toHaveBeenCalledWith('Circle updated.', 'success');
  });

  it('POSITIVE: a manager clearing back to automatic sends null', async () => {
    updateMutate.mockImplementation(succeed);
    asManager(makeCircle({ recipient_avatar_color: 'plum' }));
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('circle-color-automatic'));
    await user.click(screen.getByTestId('circle-color-save'));
    expect(updateMutate.mock.calls[0]![0]).toStrictEqual({ recipient_avatar_color: null });
    expect(changed).toHaveBeenCalledWith({ color: 'none', role: 'manager', cleared: true });
  });

  it('NEGATIVE: the manager view exposes no other field, time zone, delete or archive', () => {
    asManager();
    renderPage();
    expect(screen.queryByLabelText(/Care recipient name/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Date of birth')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete circle' })).not.toBeInTheDocument();
    expect(screen.queryByText('Danger zone')).not.toBeInTheDocument();
    expect(screen.queryByText('Only the circle owner can edit this')).not.toBeInTheDocument();
    expect(document.getElementById('danger')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeInTheDocument(); // colour Save only
    expect(screen.getAllByRole('button', { name: 'Save changes' })).toHaveLength(1);
  });

  it('NEGATIVE: Save does nothing until the colour changed, and a double click sends ONE request', async () => {
    updateMutate.mockImplementation(() => undefined); // never settles: still in flight
    asManager();
    renderPage();
    const user = userEvent.setup();
    expect(screen.getByTestId('circle-color-save')).toBeDisabled();
    await user.click(screen.getByTestId('avatar-color-sea'));
    const save = screen.getByTestId('circle-color-save');
    fireEvent.click(save);
    fireEvent.click(save);
    expect(updateMutate).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a failed manager save fires no event and shows no success toast', async () => {
    updateMutate.mockImplementation((_d: unknown, opts?: { onError?: (e: unknown) => void; onSettled?: () => void }) => {
      opts?.onError?.(new Error('failed'));
      opts?.onSettled?.();
    });
    asManager();
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('avatar-color-sea'));
    await user.click(screen.getByTestId('circle-color-save'));
    expect(changed).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a view-only manager gets no editor', () => {
    asManager(makeCircle({ view_only: true }));
    renderPage();
    expect(screen.queryByTestId('circle-color-section')).not.toBeInTheDocument();
    expect(screen.getByText('Only the circle owner can edit this')).toBeInTheDocument();
  });

  it('NEGATIVE: a helper (plain member) gets no editor', () => {
    currentUser = 'helper-1';
    setViewer(makeCircle(), { viewerRole: 'member' });
    renderPage();
    expect(screen.queryByTestId('circle-color-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('avatar-color-picker')).not.toBeInTheDocument();
    expect(screen.getByText('Only the circle owner can edit this')).toBeInTheDocument();
  });
});

describe('EditCirclePage circle colour: backend support and the recipient-manager', () => {
  it('POSITIVE null counts as supported: the owner sees the colour section', () => {
    setViewer(makeCircle({ recipient_avatar_color: null }));
    renderPage();
    expect(screen.getByTestId('circle-color-section')).toBeInTheDocument();
  });

  it('NEGATIVE field absent (backend without it): no colour section for the owner, and a rename never carries a colour key', async () => {
    updateMutate.mockImplementation(succeed);
    const { recipient_avatar_color: _omit, ...legacy } = makeCircle();
    setViewer(legacy as CircleDetail);
    renderPage();
    expect(screen.queryByTestId('circle-color-section')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Care recipient name/), 'x');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate.mock.calls[0]![0]).not.toHaveProperty('recipient_avatar_color');
  });

  it('NEGATIVE field absent: a manager gets no colour card (the read-only notice instead)', () => {
    const { recipient_avatar_color: _omit, ...legacy } = makeCircle();
    asManager(legacy as CircleDetail);
    renderPage();
    expect(screen.queryByTestId('circle-color-save')).not.toBeInTheDocument();
    expect(screen.queryByTestId('circle-color-section')).not.toBeInTheDocument();
  });

  it('POSITIVE a care recipient who is also a manager sees the recipient form AND the colour card; a colour-only change does NOT enable the name / DOB Save but does enable the card\'s own Save', async () => {
    updateMutate.mockImplementation(succeed);
    asManager(makeCircle(), { canEditOwnRecipientDetails: true });
    renderPage();
    const user = userEvent.setup();
    expect(screen.getByLabelText(/Care recipient name/)).toBeInTheDocument();
    expect(screen.getByTestId('circle-color-save')).toBeDisabled();
    await user.click(screen.getByTestId('avatar-color-coral'));
    const formSave = screen.getAllByRole('button', { name: 'Save changes' }).find((b) => b.getAttribute('data-testid') !== 'circle-color-save')!;
    expect(formSave).toBeDisabled();
    expect(screen.getByTestId('circle-color-save')).toBeEnabled();
    await user.click(screen.getByTestId('circle-color-save'));
    expect(updateMutate.mock.calls[0]![0]).toEqual({ recipient_avatar_color: 'coral' });
  });

  it('POSITIVE "Use automatic color" keeps focus (aria-disabled, not disabled) and is described by the helper', () => {
    setViewer(makeCircle({ recipient_avatar_color: null }));
    renderPage();
    const auto = screen.getByTestId('circle-color-automatic');
    expect(auto).not.toBeDisabled();
    expect(auto).toHaveAttribute('aria-disabled', 'true');
    expect(auto).toHaveAttribute('aria-describedby', 'circle-color-helper');
    expect(document.getElementById('circle-color-helper')).not.toBeNull();
  });
});

// ── Photo and color (managers can add, change and remove the photo too) ──
const PNG = (): File => new File([new Uint8Array([137, 80, 78, 71])], 'rose.png', { type: 'image/png' });
const photoOk = (_v: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.();
const photoFail = (_v: unknown, opts?: { onError?: (e: unknown) => void }) =>
  opts?.onError?.({ error: { code: 'FORBIDDEN' } });
const STORED = 'https://signed.example/photo.jpg';

describe('EditCirclePage manager photo and color', () => {
  it('POSITIVE: a manager ADDS a photo: one photo call with the file, NO circle PATCH, event added/manager', async () => {
    photoMutate.mockImplementation(photoOk);
    asManager();
    renderPage();
    const user = userEvent.setup();
    const file = PNG();
    await user.upload(screen.getByTestId('circle-photo-input'), file);
    await user.click(screen.getByTestId('circle-color-save'));
    expect(photoMutate).toHaveBeenCalledTimes(1);
    expect(photoMutate.mock.calls[0]![0]).toStrictEqual({ file });
    expect(updateMutate).not.toHaveBeenCalled();
    expect(photoChanged).toHaveBeenCalledWith({ role: 'manager', action: 'added' });
    expect(showToast).toHaveBeenCalledWith('Photo updated successfully', 'success');
  });

  it('POSITIVE: a manager CHANGES the photo (event changed)', async () => {
    photoMutate.mockImplementation(photoOk);
    asManager(makeCircle({ recipient_photo_url: STORED }));
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByTestId('circle-color-save'));
    expect(photoChanged).toHaveBeenCalledWith({ role: 'manager', action: 'changed' });
  });

  it('POSITIVE: a manager REMOVES the photo: file null, event removed, helper line gone before saving', async () => {
    photoMutate.mockImplementation(photoOk);
    asManager(makeCircle({ recipient_photo_url: STORED }));
    renderPage();
    const user = userEvent.setup();
    expect(screen.getByTestId('circle-color-photo-note')).toHaveTextContent('The color shows when there is no photo.');
    await user.click(screen.getByTestId('circle-photo-remove'));
    expect(screen.queryByTestId('circle-color-photo-note')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('circle-color-save'));
    expect(photoMutate.mock.calls[0]![0]).toStrictEqual({ file: null });
    expect(photoChanged).toHaveBeenCalledWith({ role: 'manager', action: 'removed' });
    expect(showToast).toHaveBeenCalledWith('Photo removed', 'success');
  });

  it('POSITIVE: photo + color: photo first, then a PATCH of ONLY the color key', async () => {
    photoMutate.mockImplementation(photoOk);
    updateMutate.mockImplementation(succeed);
    asManager();
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByTestId('avatar-color-plum'));
    await user.click(screen.getByTestId('circle-color-save'));
    expect(updateMutate.mock.calls[0]![0]).toStrictEqual({ recipient_avatar_color: 'plum' });
    expect(photoMutate.mock.invocationCallOrder[0]).toBeLessThan(updateMutate.mock.invocationCallOrder[0]!);
    expect(showToast).toHaveBeenCalledWith('Circle updated.', 'success');
  });

  it('NEGATIVE: a color-only save never calls the photo route', async () => {
    updateMutate.mockImplementation(succeed);
    asManager(makeCircle({ recipient_photo_url: STORED }));
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('avatar-color-plum'));
    await user.click(screen.getByTestId('circle-color-save'));
    expect(photoMutate).not.toHaveBeenCalled();
    expect(photoChanged).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a FAILED photo does not send the color, fires no event and shows no success toast', async () => {
    photoMutate.mockImplementation((_v: unknown, opts?: { onError?: (e: unknown) => void }) =>
      opts?.onError?.({ error: { code: 'SERVER_ERROR' } })
    );
    asManager();
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByTestId('avatar-color-plum'));
    await user.click(screen.getByTestId('circle-color-save'));
    expect(updateMutate).not.toHaveBeenCalled();
    expect(photoChanged).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    // Both drafts kept: Save is usable again and retries the photo.
    expect(screen.getByTestId('circle-color-save')).toBeEnabled();
    await user.click(screen.getByTestId('circle-color-save'));
    expect(photoMutate).toHaveBeenCalledTimes(2);
  });

  it('NEGATIVE: photo saved but the color fails: photo event + photo toast, NO color event, no "Circle updated."', async () => {
    photoMutate.mockImplementation(photoOk);
    updateMutate.mockImplementation((_d: unknown, opts?: { onError?: (e: unknown) => void; onSettled?: () => void }) => {
      opts?.onError?.(new Error('failed'));
      opts?.onSettled?.();
    });
    asManager();
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByTestId('avatar-color-plum'));
    await user.click(screen.getByTestId('circle-color-save'));
    expect(photoChanged).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    // F6: exactly ONE toast, and it says both facts (toasts replace each other: a second one would hide the first).
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('Photo saved. The color was not saved.', 'error');
    expect(showToast).not.toHaveBeenCalledWith('Circle updated.', 'success');
  });

  it('NEGATIVE: a photo refused with 403 (old backend) drops the draft: the old photo shows again, no event', async () => {
    photoMutate.mockImplementation(photoFail);
    asManager(makeCircle({ recipient_photo_url: STORED }));
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('circle-photo-remove'));
    expect(screen.queryByTestId('circle-photo-remove')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('circle-color-save'));
    expect(photoChanged).not.toHaveBeenCalled();
    expect(screen.getByTestId('circle-photo-remove')).toBeInTheDocument();
    expect(screen.getByTestId('circle-color-photo-note')).toBeInTheDocument();
  });

  it('NEGATIVE: a double click on Save sends ONE photo request', async () => {
    photoMutate.mockImplementation(() => undefined); // never settles
    asManager();
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    const save = screen.getByTestId('circle-color-save');
    fireEvent.click(save);
    fireEvent.click(save);
    expect(photoMutate).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: the helper line shows only with a photo, and the picker is described by it', () => {
    asManager();
    const { unmount } = renderPage();
    expect(screen.queryByTestId('circle-color-photo-note')).not.toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Choose the circle color' })).not.toHaveAttribute('aria-describedby');
    unmount();
    asManager(makeCircle({ recipient_photo_url: STORED }));
    renderPage();
    expect(screen.getByRole('radiogroup', { name: 'Choose the circle color' })).toHaveAttribute(
      'aria-describedby',
      'circle-color-photo-note'
    );
  });

  it('NEGATIVE: a wrong file type is refused inline and never reaches Save', async () => {
    asManager();
    renderPage();
    const input = screen.getByTestId('circle-photo-input');
    fireEvent.change(input, { target: { files: [new File(['x'], 'rose.gif', { type: 'image/gif' })] } });
    expect(await screen.findByTestId('circle-photo-error')).toHaveTextContent('Choose a JPEG, PNG or WebP image.');
    expect(screen.getByTestId('circle-color-save')).toBeDisabled();
    expect(photoMutate).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a manager still reaches no other field (no name, DOB, zone, delete)', () => {
    asManager(makeCircle({ recipient_photo_url: STORED }));
    renderPage();
    expect(screen.queryByLabelText(/Care recipient name/)).not.toBeInTheDocument();
    expect(screen.queryByText('Danger zone')).not.toBeInTheDocument();
  });

  it('NEGATIVE: a helper, a view-only manager, a frozen circle and an old backend get no photo control', () => {
    const cases: Array<() => void> = [
      () => {
        currentUser = 'helper-1';
        setViewer(makeCircle(), { viewerRole: 'member' });
      },
      () => asManager(makeCircle({ view_only: true })),
      () => asManager(makeCircle({ can_edit: false })),
      () => {
        const { recipient_avatar_color: _o, ...legacy } = makeCircle();
        asManager(legacy as CircleDetail);
      },
    ];
    for (const arrange of cases) {
      arrange();
      const { unmount } = renderPage();
      expect(screen.queryByTestId('circle-photo-field')).not.toBeInTheDocument();
      unmount();
    }
  });
});

describe('EditCirclePage owner photo', () => {
  it('POSITIVE: the owner has the photo control; a new photo rides Save, then the PATCH; event says owner', async () => {
    photoMutate.mockImplementation(photoOk);
    updateMutate.mockImplementation(succeed);
    setViewer(makeCircle());
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(photoChanged).toHaveBeenCalledWith({ role: 'owner', action: 'added' });
    expect(updateMutate).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a failed owner photo sends no PATCH', async () => {
    photoMutate.mockImplementation(photoFail);
    setViewer(makeCircle());
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateMutate).not.toHaveBeenCalled();
    expect(photoChanged).not.toHaveBeenCalled();
  });

  it('F6 owner: photo saved but the PATCH fails: ONE toast, "photo saved, color not" for a color-only change', async () => {
    photoMutate.mockImplementation(photoOk);
    updateMutate.mockImplementation((_d: unknown, opts?: { onError?: (e: unknown) => void; onSettled?: () => void }) => {
      opts?.onError?.(new Error('failed'));
      opts?.onSettled?.();
    });
    setViewer(makeCircle());
    renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByTestId('avatar-color-coral'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('Photo saved. The color was not saved.', 'error');
  });

  it('F6 owner: a failed PATCH WITHOUT a photo adds no extra toast (the hook already toasts)', async () => {
    updateMutate.mockImplementation((_d: unknown, opts?: { onError?: (e: unknown) => void; onSettled?: () => void }) => {
      opts?.onError?.(new Error('failed'));
      opts?.onSettled?.();
    });
    setViewer(makeCircle());
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('avatar-color-coral'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(showToast).not.toHaveBeenCalled();
  });

  it('L5: leaving the page while the photo uploads still sends the PATCH afterwards (name, date of birth, color)', async () => {
    let finishPhoto: () => void = () => undefined;
    photoMutate.mockImplementation((_v: unknown, opts?: { onSuccess?: () => void }) => {
      finishPhoto = () => opts?.onSuccess?.();
    });
    updateMutate.mockImplementation(succeed);
    setViewer(makeCircle());
    const { unmount } = renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.type(screen.getByLabelText(/Care recipient name/), ' Jr.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateMutate).not.toHaveBeenCalled();
    unmount(); // the person navigates away mid-upload
    finishPhoto();
    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(1));
    expect(updateMutate.mock.calls[0]![0]).toMatchObject({ recipient_name: 'Rose Meza Jr.' });
  });

  it('L5 manager: leaving mid-upload still sends the color PATCH', async () => {
    let finishPhoto: () => void = () => undefined;
    photoMutate.mockImplementation((_v: unknown, opts?: { onSuccess?: () => void }) => {
      finishPhoto = () => opts?.onSuccess?.();
    });
    updateMutate.mockImplementation(succeed);
    asManager();
    const { unmount } = renderPage();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('circle-photo-input'), PNG());
    await user.click(screen.getByTestId('avatar-color-plum'));
    await user.click(screen.getByTestId('circle-color-save'));
    unmount();
    finishPhoto();
    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(1));
    expect(updateMutate.mock.calls[0]![0]).toStrictEqual({ recipient_avatar_color: 'plum' });
  });
});
