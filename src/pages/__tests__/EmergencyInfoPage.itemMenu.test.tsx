import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import { apiClient } from '@/lib/api';
import { Analytics } from '@/lib/analytics';
import type { EmergencyInfo } from '@/api/emergencyInfo';
import { ToastProvider } from '@/components/ui';
import EmergencyInfoPage from '@/pages/EmergencyInfoPage';

// Per-item "…" menu on Emergency info (1.4.4): Edit, Make primary (only while not primary),
// Remove (confirm first), for insurance plans, doctors and contacts; editors only. The card
// body still opens Edit. Every pick fires `emergency_item_menu` { item_type, action }.

const mockedGet = vi.mocked(apiClient.get);
const mockedPut = vi.mocked(apiClient.put);
const mockedPatch = vi.mocked(apiClient.patch);
const mockedPost = vi.mocked(apiClient.post);

const CIRCLE_ID = 'circle-1';
const CHEN_ID = '11111111-1111-4111-8111-111111111111';
const PATEL_ID = '22222222-2222-4222-8222-222222222222';

const info: EmergencyInfo = {
  id: 'ei-1',
  circle_id: CIRCLE_ID,
  insurance_plans: [
    { carrier: 'Blue Cross', policy_number: 'POL-1', is_primary: true },
    { carrier: 'Aetna', policy_number: 'POL-2', is_primary: false },
  ],
  primary_doctor_id: CHEN_ID,
  primary_doctor_name: 'Dr. Chen',
  primary_doctor_specialty: 'Cardiology',
  primary_doctor_phone: '555-0101',
  primary_doctor_country_code: '+1',
  additional_doctors: [
    { id: PATEL_ID, name: 'Dr. Patel', specialty: 'Neurology', phone: '555-0102' },
    { name: 'Dr. Legacy', specialty: 'Family medicine' },
  ],
  allergies: [],
  medication_allergies: [],
  medical_conditions: [],
  blood_type: 'O+',
  emergency_contacts: [
    { name: 'Sarah', relationship: 'Daughter', phone: '555-0103', is_primary: true },
    { name: 'Jamie', relationship: 'Son', phone: '555-0104', is_primary: false },
  ],
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function mockApi(canEdit: boolean): void {
  mockedGet.mockImplementation(async (url: string) => {
    if (url === '/circles') {
      return {
        success: true,
        data: { circles: [{ id: CIRCLE_ID, name: 'Team', recipient_name: 'Rose' }] },
      };
    }
    if (url === `/circles/${CIRCLE_ID}`) {
      return {
        success: true,
        data: {
          circle: {
            id: CIRCLE_ID,
            name: 'Team',
            recipient_name: 'Rose',
            recipient_photo_url: null,
            recipient_dob: null,
            recipient_conditions: [],
            owner_id: 'o',
            created_at: '2026-01-01T00:00:00.000Z',
            is_self_care: false,
            care_recipient_timezone: 'America/New_York',
            members: [],
            access_level: canEdit ? 'edit' : 'view',
            is_premium_circle: false,
            can_edit: canEdit,
            view_only: !canEdit,
          },
        },
      };
    }
    if (url === `/circles/${CIRCLE_ID}/emergency-info`) {
      return { success: true, data: { emergency_info: info } };
    }
    if (url === `/circles/${CIRCLE_ID}/providers`) return { success: true, data: { providers: [] } };
    if (url === `/circles/${CIRCLE_ID}/events`) return { success: true, data: { events: [] } };
    throw new Error(`Unexpected GET in test: ${url}`);
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/circles/${CIRCLE_ID}/emergency`]}>
          <Routes>
            <Route path="/circles/:circleId/emergency" element={<EmergencyInfoPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

let menuEvent: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockedGet.mockReset();
  mockedPut.mockReset();
  mockedPatch.mockReset();
  mockedPost.mockReset();
  menuEvent = vi.spyOn(Analytics, 'emergencyItemMenu').mockImplementation(() => {});
});

afterEach(() => {
  menuEvent.mockRestore();
});

const trigger = (name: string) => screen.findByRole('button', { name: `Actions for ${name}` });
async function openMenu(name: string): Promise<HTMLElement> {
  fireEvent.click(await trigger(name));
  return screen.findByRole('menu');
}
const itemNames = (menu: HTMLElement): string[] =>
  within(menu)
    .getAllByRole('menuitem')
    .map((el) => el.textContent ?? '');

describe('Emergency info "..." menu: who sees it', () => {
  it('NEGATIVE: a view-only member sees no menu on any card, and cards do not open Edit', async () => {
    mockApi(false);
    renderPage();
    await screen.findByText('Blue Cross');
    expect(screen.queryByRole('button', { name: /^Actions for / })).toBeNull();
    fireEvent.click(screen.getByText('Blue Cross'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(menuEvent).not.toHaveBeenCalled();
  });

  it('POSITIVE: an editor gets one menu per card, labelled with the item name', async () => {
    mockApi(true);
    renderPage();
    for (const name of ['Blue Cross', 'Aetna', 'Dr. Chen', 'Dr. Patel', 'Dr. Legacy', 'Sarah', 'Jamie']) {
      expect(await trigger(name)).toBeInTheDocument();
    }
  });
});

describe('Emergency info "..." menu: items per entity', () => {
  it('POSITIVE: a non-primary plan offers Edit, Make primary, Delete (destructive, last)', async () => {
    mockApi(true);
    renderPage();
    expect(itemNames(await openMenu('Aetna'))).toEqual([
      'Edit insurance Aetna',
      'Make primary',
      'Delete insurance Aetna',
    ]);
  });

  it('NEGATIVE: the primary plan has no Make primary', async () => {
    mockApi(true);
    renderPage();
    expect(itemNames(await openMenu('Blue Cross'))).toEqual([
      'Edit insurance Blue Cross',
      'Delete insurance Blue Cross',
    ]);
  });

  it('NEGATIVE: the primary contact has no Make primary; a non-primary contact has it', async () => {
    mockApi(true);
    renderPage();
    expect(itemNames(await openMenu('Sarah'))).not.toContain('Make primary');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(itemNames(await openMenu('Jamie'))).toContain('Make primary');
  });

  it('NEGATIVE: the primary doctor has no Make primary', async () => {
    mockApi(true);
    renderPage();
    expect(itemNames(await openMenu('Dr. Chen'))).toEqual([
      'Edit doctor Dr. Chen',
      'Delete doctor Dr. Chen',
    ]);
  });

  it('POSITIVE: an additional doctor with a stable id has Make primary', async () => {
    mockApi(true);
    renderPage();
    expect(itemNames(await openMenu('Dr. Patel'))).toContain('Make primary');
  });

  it('NEGATIVE: an additional doctor without a stable id (legacy row) has no Make primary', async () => {
    mockApi(true);
    renderPage();
    expect(itemNames(await openMenu('Dr. Legacy'))).not.toContain('Make primary');
  });
});

describe('Emergency info "..." menu: actions', () => {
  it('Make primary on a plan: one PUT that flips primary and clears the other, event fires', async () => {
    mockApi(true);
    mockedPut.mockResolvedValue({ success: true, data: { emergency_info: info } });
    renderPage();
    await openMenu('Aetna');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make primary' }));
    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    const body = mockedPut.mock.calls[0][1] as {
      insurance_plans: { carrier: string; is_primary: boolean }[];
    };
    expect(Object.keys(body)).toEqual(['insurance_plans']);
    expect(body.insurance_plans.map((p) => [p.carrier, p.is_primary])).toEqual([
      ['Blue Cross', false],
      ['Aetna', true],
    ]);
    expect(menuEvent).toHaveBeenCalledWith(CIRCLE_ID, 'insurance', 'make_primary');
    expect(menuEvent).toHaveBeenCalledTimes(1);
    // Success is confirmed like other web saves: a success toast (mobile: the success haptic).
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('NEGATIVE: a failed Make primary shows no "Saved" toast (only the failure one)', async () => {
    mockApi(true);
    mockedPut.mockRejectedValue({ success: false, error: { code: 'SERVER_ERROR', message: 'x' } });
    renderPage();
    await openMenu('Aetna');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make primary' }));
    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText(/couldn.t save|could not save/i)).toBeInTheDocument());
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('Make primary on a doctor also confirms with the "Saved" toast', async () => {
    mockApi(true);
    mockedPatch.mockResolvedValue({
      success: true,
      data: { provider: { id: PATEL_ID, is_primary: true }, providers: [] },
    });
    renderPage();
    await openMenu('Dr. Patel');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make primary' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('Make primary on a contact: one PUT of emergency_contacts only', async () => {
    mockApi(true);
    mockedPut.mockResolvedValue({ success: true, data: { emergency_info: info } });
    renderPage();
    await openMenu('Jamie');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make primary' }));
    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    const body = mockedPut.mock.calls[0][1] as {
      emergency_contacts: { name: string; is_primary: boolean }[];
    };
    expect(Object.keys(body)).toEqual(['emergency_contacts']);
    expect(body.emergency_contacts.map((c) => [c.name, c.is_primary])).toEqual([
      ['Sarah', false],
      ['Jamie', true],
    ]);
    expect(menuEvent).toHaveBeenCalledWith(CIRCLE_ID, 'contact', 'make_primary');
  });

  it('Make primary on a doctor: PATCH /providers/:id { is_primary: true }, no array PUT', async () => {
    mockApi(true);
    mockedPatch.mockResolvedValue({
      success: true,
      data: { provider: { id: PATEL_ID, is_primary: true }, providers: [] },
    });
    renderPage();
    await openMenu('Dr. Patel');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make primary' }));
    await waitFor(() => expect(mockedPatch).toHaveBeenCalledTimes(1));
    expect(mockedPatch.mock.calls[0][0]).toBe(`/circles/${CIRCLE_ID}/providers/${PATEL_ID}`);
    expect(mockedPatch.mock.calls[0][1]).toEqual({ is_primary: true });
    expect(mockedPut).not.toHaveBeenCalled();
    expect(menuEvent).toHaveBeenCalledWith(CIRCLE_ID, 'doctor', 'make_primary');
  });

  it('Remove: asks first (same copy as the modal), and writes only after Confirm', async () => {
    mockApi(true);
    mockedPut.mockResolvedValue({ success: true, data: { emergency_info: info } });
    renderPage();
    await openMenu('Aetna');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete insurance Aetna' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Remove insurance')).toBeInTheDocument();
    expect(within(dialog).getByText('This removes this insurance plan from the sheet.')).toBeInTheDocument();
    expect(mockedPut).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    const body = mockedPut.mock.calls[0][1] as { insurance_plans: { carrier: string }[] };
    expect(body.insurance_plans.map((p) => p.carrier)).toEqual(['Blue Cross']);
    expect(menuEvent).toHaveBeenCalledWith(CIRCLE_ID, 'insurance', 'remove');
  });

  it('NEGATIVE: Cancel on the Remove confirm writes nothing', async () => {
    mockApi(true);
    renderPage();
    await openMenu('Jamie');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete contact Jamie' }));
    const dialog = await screen.findByRole('dialog');
    const cancels = within(dialog).getAllByRole('button', { name: 'Cancel' });
    fireEvent.click(cancels[cancels.length - 1]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mockedPut).not.toHaveBeenCalled();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockedPatch).not.toHaveBeenCalled();
  });

  it('Remove on a doctor with an id archives through /providers (existing path)', async () => {
    mockApi(true);
    mockedPost.mockResolvedValue({ success: true, data: { provider: { id: PATEL_ID }, providers: [] } });
    renderPage();
    await openMenu('Dr. Patel');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete doctor Dr. Patel' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1));
    expect(String(mockedPost.mock.calls[0][0])).toContain(`/providers/${PATEL_ID}/archive`);
    expect(menuEvent).toHaveBeenCalledWith(CIRCLE_ID, 'doctor', 'remove');
  });

  it('Edit from the menu opens the edit modal and fires the event', async () => {
    mockApi(true);
    renderPage();
    await openMenu('Sarah');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit contact Sarah' }));
    expect(await screen.findByRole('dialog', { name: 'Edit emergency contact' })).toBeInTheDocument();
    expect(menuEvent).toHaveBeenCalledWith(CIRCLE_ID, 'contact', 'edit');
  });
});

describe('Emergency info card body', () => {
  it('POSITIVE: clicking the card body opens Edit, with NO menu event', async () => {
    mockApi(true);
    renderPage();
    fireEvent.click(await screen.findByText('Aetna'));
    expect(await screen.findByRole('dialog', { name: 'Edit insurance' })).toBeInTheDocument();
    expect(menuEvent).not.toHaveBeenCalled();
  });

  it('NEGATIVE: clicking the "..." trigger does not also open Edit', async () => {
    mockApi(true);
    renderPage();
    await openMenu('Aetna');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('NEGATIVE: a click that ends a text selection (copying a member ID) does not open Edit', async () => {
    mockApi(true);
    renderPage();
    const text = await screen.findByText('Aetna');
    const sel = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'Aetna' } as Selection);
    fireEvent.mouseDown(text);
    fireEvent.click(text);
    expect(screen.queryByRole('dialog')).toBeNull();
    sel.mockRestore();
    // With nothing selected the same click opens Edit.
    fireEvent.mouseDown(text);
    fireEvent.click(text);
    expect(await screen.findByRole('dialog', { name: 'Edit insurance' })).toBeInTheDocument();
  });

  it('NEGATIVE: clicking the card body to dismiss an open menu closes it and does not open Edit', async () => {
    mockApi(true);
    renderPage();
    await openMenu('Aetna');
    const text = screen.getByText('Blue Cross');
    fireEvent.mouseDown(text);
    fireEvent.click(text);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    // The next click on the card (no menu open) opens Edit as usual.
    fireEvent.mouseDown(text);
    fireEvent.click(text);
    expect(await screen.findByRole('dialog', { name: 'Edit insurance' })).toBeInTheDocument();
  });

  it('NEGATIVE: clicking a phone link inside the card does not open Edit', async () => {
    mockApi(true);
    renderPage();
    await screen.findByText('Jamie');
    const link = screen.getAllByRole('link', { name: /Call Jamie/ })[0];
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Emergency info "..." menu: keyboard', () => {
  it('Escape closes the menu and focus returns to the trigger', async () => {
    mockApi(true);
    renderPage();
    const user = userEvent.setup();
    const btn = await trigger('Aetna');
    await user.click(btn);
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    await act(async () => {
      await user.keyboard('{Escape}');
    });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(btn).toHaveFocus();
    expect(menuEvent).not.toHaveBeenCalled();
  });
});
