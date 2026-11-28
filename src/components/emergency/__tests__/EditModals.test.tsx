import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { neverSettles, submitFormTwice } from '@/test/doubleSubmit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cloneElement, type ReactElement, type ReactNode } from 'react';
import '@/i18n';
// A US browser regardless of the sweep zone (week start, phone seed): src/test/regionZonePin.ts.
vi.mock('@/lib/regionResolver', async (orig) =>
  (await import('@/test/regionZonePin')).withPinnedRegionZone(await orig<typeof import('@/lib/regionResolver')>())
);

// Mock the WRITE fn only — keep types/read fn + Zod intact. The mutation hook
// (useUpdateEmergencyInfo) calls this; we assert on its argument (the partial
// PUT body) and resolve it so onSuccess (modal close) fires.
vi.mock('@/api/emergencyInfo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/emergencyInfo')>();
  return { ...actual, updateEmergencyInfo: vi.fn() };
});

import { updateEmergencyInfo, type EmergencyInfo } from '@/api/emergencyInfo';
import { createProvider, updateProvider } from '@/api/providers';
import { ToastProvider } from '@/components/ui';
import {
  EditContactModal,
  EditDoctorModal,
  EditInsuranceModal,
  EditMedicalInfoModal,
} from '@/components/emergency';

vi.mock('@/api/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/providers')>();
  return { ...actual, createProvider: vi.fn(), updateProvider: vi.fn() };
});

// The write hook's premium gate routes through usePremiumGate (useNavigate);
// stub it so these modals render without a Router.
vi.mock('@/hooks/usePremiumGate', () => ({
  usePremiumGate: () => ({ promptUpgrade: vi.fn() }),
}));

const CIRCLE_ID = 'circle-1';
const mockUpdate = vi.mocked(updateEmergencyInfo);
const mockCreate = vi.mocked(createProvider);
const mockPatch = vi.mocked(updateProvider);
const SAVED_PROVIDER = {
  id: '77777777-7777-4777-8777-777777777777',
  name: 'Dr. Lee',
  specialty: null,
  phone: null,
  country_code: null,
  phone_extension: null,
  address: null,
  is_primary: false,
  sort_order: 1,
  archived_at: null,
  created_at: '',
  updated_at: '',
};

const baseInfo: EmergencyInfo = {
  id: 'ei-1',
  circle_id: CIRCLE_ID,
  insurance_plans: [],
  primary_doctor_name: null,
  additional_doctors: [
    { name: 'Dr. Patel', specialty: 'Neurology', phone: '(303) 555-0102' },
  ],
  allergies: ['Peanuts'],
  medication_allergies: ['Penicillin'],
  medical_conditions: ['Hypertension'],
  blood_type: 'O+',
  emergency_contacts: [],
  advance_directives: null,
  has_dnr: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function wrap(ui: ReactElement): ReactElement {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
  return <Wrapper>{ui}</Wrapper>;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Resolve with a saved row so the mutation's onSuccess (onClose) runs.
  mockUpdate.mockResolvedValue(baseInfo);
  mockCreate.mockResolvedValue({ provider: SAVED_PROVIDER, providers: [SAVED_PROVIDER] });
  mockPatch.mockResolvedValue({ provider: SAVED_PROVIDER, providers: [SAVED_PROVIDER] });
});

// Regression: these saves are read-modify-write over `info`. With `info` null,
// the mobile equivalents PUT a one-element array over the saved list and wrote
// empty allergies / a reset DNR flag. Nothing may render or submit without it.
describe('emergency modals — null info guard', () => {
  // Each modal is listed with its own required props (EditDoctorModal needs a
  // `target`), so the guard is exercised through the real public signature.
  const renderers = {
    EditContactModal: (info: EmergencyInfo | null) => (
      <EditContactModal circleId={CIRCLE_ID} info={info} onClose={vi.fn()} />
    ),
    EditDoctorModal: (info: EmergencyInfo | null) => (
      <EditDoctorModal circleId={CIRCLE_ID} info={info} target={0} onClose={vi.fn()} />
    ),
    EditInsuranceModal: (info: EmergencyInfo | null) => (
      <EditInsuranceModal circleId={CIRCLE_ID} info={info} onClose={vi.fn()} />
    ),
    EditMedicalInfoModal: (info: EmergencyInfo | null) => (
      <EditMedicalInfoModal circleId={CIRCLE_ID} info={info} onClose={vi.fn()} />
    ),
  };
  const names = Object.keys(renderers) as (keyof typeof renderers)[];

  // Asserted on the dialog rather than the container: `wrap` mounts a
  // ToastProvider, whose live region is always in the container.
  it.each(names)('%s renders no dialog when info has not loaded', (name) => {
    render(wrap(renderers[name](null)));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it.each(names)('%s renders its dialog once info is present', (name) => {
    render(wrap(renderers[name](baseInfo)));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

// Design pass 1.4.4: a button that commits a write names what it saves (never a bare "Save").
describe('emergency modals — submit labels name the object', () => {
  const cases: [string, (info: EmergencyInfo | null) => ReactElement, string][] = [
    ['EditContactModal', (i) => <EditContactModal circleId={CIRCLE_ID} info={i} onClose={vi.fn()} />, 'Save contact'],
    ['EditDoctorModal', (i) => <EditDoctorModal circleId={CIRCLE_ID} info={i} target={0} onClose={vi.fn()} />, 'Save doctor'],
    ['EditInsuranceModal', (i) => <EditInsuranceModal circleId={CIRCLE_ID} info={i} onClose={vi.fn()} />, 'Save insurance'],
    ['EditMedicalInfoModal', (i) => <EditMedicalInfoModal circleId={CIRCLE_ID} info={i} onClose={vi.fn()} />, 'Save medical info'],
  ];

  it.each(cases)('P: %s submit reads "%s"', (_name, make, label) => {
    render(wrap(make(baseInfo)));
    const dialog = screen.getByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: label });
    expect(submit).toHaveAttribute('type', 'submit');
  });

  it.each(cases)('N: %s has no bare "Save" button', (_name, make) => {
    render(wrap(make(baseInfo)));
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

// Modal footer convention (M4): required fields must go through TextField's
// `required` prop (which renders the shared RequiredMarker: a visible red
// aria-hidden asterisk, and sets aria-required on the control) rather than
// baking `${label} *` into the label string by hand — the hand-rolled version
// never announced "required" to a screen reader at all, only the asterisk glyph.
// Each check below asserts BOTH the asterisk and aria-required.
describe('EditMedicalInfoModal — panel width', () => {
  // Four stacked tag fields of 44px chips wrapped into three rows at the default
  // md (512px) panel; the modal opts into the xl panel (768px).
  it('renders in the xl panel', () => {
    render(wrap(<EditMedicalInfoModal circleId={CIRCLE_ID} info={baseInfo} onClose={vi.fn()} />));
    expect(screen.getByRole('dialog').className).toContain('max-w-3xl');
  });
});

describe('required-field labels render via the shared RequiredMarker', () => {
  it('EditContactModal: Name, Relationship and Phone announce as required', () => {
    render(
      wrap(<EditContactModal circleId={CIRCLE_ID} info={baseInfo} index={undefined} onClose={vi.fn()} />)
    );

    expect(screen.getByLabelText(/^Name \*/)).toHaveAttribute('aria-required', 'true');
    expect(screen.getByLabelText(/^Relationship \*/)).toHaveAttribute('aria-required', 'true');
    expect(screen.getByLabelText(/^Phone \*/)).toHaveAttribute('aria-required', 'true');
  });

  it('EditDoctorModal: Name announces as required, Specialty does not', () => {
    render(
      wrap(<EditDoctorModal circleId={CIRCLE_ID} info={baseInfo} target={undefined} onClose={vi.fn()} />)
    );

    expect(screen.getByLabelText(/^Name \*/)).toHaveAttribute('aria-required', 'true');
    // Specialty is optional — no RequiredMarker, and the label carries no
    // stray literal asterisk either.
    expect(screen.getByLabelText('Specialty')).toBeInTheDocument();
  });

  it('EditInsuranceModal: Carrier announces as required', () => {
    render(
      wrap(<EditInsuranceModal circleId={CIRCLE_ID} info={baseInfo} index={undefined} onClose={vi.fn()} />)
    );

    expect(screen.getByLabelText(/^Carrier \*/)).toHaveAttribute('aria-required', 'true');
  });
});

describe('EditDoctorModal — add a doctor', () => {
  it('adds the doctor through POST /providers (an additional doctor), not the full-array PUT', async () => {
    const onClose = vi.fn();
    const onSaved = vi.fn();
    render(
      wrap(
        <EditDoctorModal
          circleId={CIRCLE_ID}
          info={baseInfo}
          target={undefined}
          onSaved={onSaved}
          onClose={onClose}
        />
      )
    );

    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dr. Lee' } });
    fireEvent.change(screen.getByLabelText('Specialty'), { target: { value: 'Oncology' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockUpdate).not.toHaveBeenCalled();
    const [circleId, body] = mockCreate.mock.calls[0];
    expect(circleId).toBe(CIRCLE_ID);
    expect(body).toMatchObject({
      name: 'Dr. Lee',
      specialty: 'Oncology',
      phone: null,
      address: null,
      is_primary: false,
    });

    // The saved doctor is handed back (the appointment form selects it), then it closes.
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED_PROVIDER));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  // Name now carries the real HTML `required` attribute (via TextField's
  // `required` prop, M4), so an empty submit is blocked by the browser's own
  // validation before the component's `onSubmit` ever runs — same contract as
  // CreateCircleModal's "blocks submit ... " test. The component's own
  // `nameRequired` message is still reachable, but only for the case HTML
  // `required` cannot catch: whitespace-only input (see the test below).
  it('blocks submit natively when the name is empty', () => {
    const onClose = vi.fn();
    render(
      wrap(
        <EditDoctorModal circleId={CIRCLE_ID} info={baseInfo} target={undefined} onClose={onClose} />
      )
    );

    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    expect(mockUpdate).not.toHaveBeenCalled();
    const nameInput = screen.getByLabelText(/^Name \*/) as HTMLInputElement;
    expect(nameInput.validity.valid).toBe(false);
  });

  it('shows the custom error for a whitespace-only name, which HTML `required` cannot catch', () => {
    const onClose = vi.fn();
    render(
      wrap(
        <EditDoctorModal circleId={CIRCLE_ID} info={baseInfo} target={undefined} onClose={onClose} />
      )
    );

    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.getByText("Please enter the doctor's name.")).toBeInTheDocument();
  });

  it('edits the flat primary doctor fields (no array) when target=primary', async () => {
    const onClose = vi.fn();
    render(
      wrap(
        <EditDoctorModal circleId={CIRCLE_ID} info={baseInfo} target="primary" onClose={onClose} />
      )
    );

    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dr. Chen' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, body] = mockUpdate.mock.calls[0];
    expect(body).toMatchObject({ primary_doctor_name: 'Dr. Chen' });
    expect(body.additional_doctors).toBeUndefined();
  });
});

// Notes by doctor: a doctor the emergency-info snapshot carries a stable id for is
// edited through PATCH /providers/:id; only a doctor WITHOUT an id (an older
// backend, or no doctor rows yet) keeps the legacy full-array PUT. Both are kept.
describe('EditDoctorModal — edit through /providers (stable ids)', () => {
  const PATEL_ID = '88888888-8888-4888-8888-888888888888';
  const PRIMARY_ID = '99999999-9999-4999-8999-999999999999';
  const withIds: EmergencyInfo = {
    ...baseInfo,
    primary_doctor_id: PRIMARY_ID,
    primary_doctor_name: 'Dr. Ruiz',
    primary_doctor_specialty: 'GP',
    additional_doctors: [{ id: PATEL_ID, name: 'Dr. Patel', specialty: 'Neurology', phone: '(303) 555-0102' }],
  };

  it('an additional doctor is PATCHed by id with every field named (null clears), and no array PUT is sent', async () => {
    const onClose = vi.fn();
    render(wrap(<EditDoctorModal circleId={CIRCLE_ID} info={withIds} target={0} onClose={onClose} />));

    fireEvent.change(screen.getByLabelText('Specialty'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
    const [circleId, providerId, data] = mockPatch.mock.calls[0];
    expect(circleId).toBe(CIRCLE_ID);
    expect(providerId).toBe(PATEL_ID);
    expect(data).toMatchObject({ name: 'Dr. Patel', specialty: null, address: null });
    expect('is_primary' in data).toBe(false);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('the primary doctor is PATCHed by primary_doctor_id', async () => {
    render(wrap(<EditDoctorModal circleId={CIRCLE_ID} info={withIds} target="primary" onClose={vi.fn()} />));
    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dr. Chen' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toBe(PRIMARY_ID);
    expect(mockPatch.mock.calls[0][2]).toMatchObject({ name: 'Dr. Chen', specialty: 'GP' });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('PROVIDER_ARCHIVED (removed by someone else meanwhile) closes the editor: nothing is left to edit', async () => {
    mockPatch.mockRejectedValue({ success: false, error: { code: 'PROVIDER_ARCHIVED' } });
    const onClose = vi.fn();
    render(wrap(<EditDoctorModal circleId={CIRCLE_ID} info={withIds} target={0} onClose={onClose} />));
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('PROVIDER_CONFLICT and PROVIDER_LIMIT_REACHED keep the form open with what was typed, and release Save for a retry', async () => {
    for (const code of ['PROVIDER_CONFLICT', 'PROVIDER_LIMIT_REACHED']) {
      mockCreate.mockReset();
      mockCreate.mockRejectedValueOnce({ success: false, error: { code } });
      const onClose = vi.fn();
      const { unmount } = render(
        wrap(<EditDoctorModal circleId={CIRCLE_ID} info={baseInfo} target={undefined} onClose={onClose} />)
      );
      fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dr. Lee' } });
      fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
      // Still open, still typed, and a second press goes out (the guard was released).
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByLabelText(/^Name \*/)).toHaveValue('Dr. Lee');
      mockCreate.mockResolvedValueOnce({ provider: SAVED_PROVIDER, providers: [SAVED_PROVIDER] });
      await waitFor(() => expect(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
      unmount();
    }
  });

  it('a doctor with no id in the snapshot still takes the legacy array PUT (older backend)', async () => {
    render(wrap(<EditDoctorModal circleId={CIRCLE_ID} info={baseInfo} target={0} onClose={vi.fn()} />));
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockPatch).not.toHaveBeenCalled();
    expect(Object.keys(mockUpdate.mock.calls[0][1])).toEqual(['additional_doctors']);
  });
});

describe('EditContactModal — relationship quick-fill chips vs manual entry', () => {
  const renderAddContact = (onClose = vi.fn()): void => {
    render(
      wrap(
        <EditContactModal circleId={CIRCLE_ID} info={baseInfo} index={undefined} onClose={onClose} />
      )
    );
  };

  const fillNameAndPhone = (): void => {
    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Sarah Smith' } });
    fireEvent.change(screen.getByLabelText(/^Phone \*/), { target: { value: '(303) 555-0101' } });
  };

  it('clicking a chip fills the relationship field and the saved payload contains it', async () => {
    const onClose = vi.fn();
    renderAddContact(onClose);
    fillNameAndPhone();

    fireEvent.click(screen.getByRole('radio', { name: 'Daughter' }));

    // Chip FILLS the field — the text input stays the source of truth.
    expect(screen.getByLabelText(/^Relationship \*/)).toHaveValue('Daughter');
    expect(screen.getByRole('radio', { name: 'Daughter' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, body] = mockUpdate.mock.calls[0];
    expect(Object.keys(body)).toEqual(['emergency_contacts']);
    expect(body.emergency_contacts?.[0]).toMatchObject({
      name: 'Sarah Smith',
      relationship: 'Daughter',
      phone: '(303) 555-0101',
      // PhoneField formats as you type and saves the country with it.
      country_code: '+1',
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('typing a custom relationship leaves every chip unpressed and saves the typed value', async () => {
    renderAddContact();
    fillNameAndPhone();

    fireEvent.change(screen.getByLabelText(/^Relationship \*/), { target: { value: 'Niece' } });

    const group = screen.getByRole('radiogroup', { name: 'Common relationships' });
    for (const chip of within(group).getAllByRole('radio')) {
      expect(chip).not.toBeChecked();
    }

    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1].emergency_contacts?.[0]).toMatchObject({
      relationship: 'Niece',
    });
  });

  it("typing a chip's label in a different case marks that chip pressed", () => {
    renderAddContact();

    fireEvent.change(screen.getByLabelText(/^Relationship \*/), { target: { value: 'dAUGHTER' } });

    expect(screen.getByRole('radio', { name: 'Daughter' })).toBeChecked();
    // Only the matching chip lights up.
    expect(screen.getByRole('radio', { name: 'Son' })).not.toBeChecked();
  });

  // WA7: relationship is a REQUIRED field and this is a quick-fill chip row
  // (the text field stays the source of truth) — ChipSelect's own docstring
  // says allowDeselect should be false here. Before the fix, ChipSelect
  // defaulted to allowDeselect=true, so re-tapping the selected chip silently
  // blanked a required field the user had just filled.
  it('re-tapping the selected chip does NOT clear the field (allowDeselect=false)', async () => {
    renderAddContact();
    fillNameAndPhone();

    fireEvent.click(screen.getByRole('radio', { name: 'Friend' }));
    expect(screen.getByLabelText(/^Relationship \*/)).toHaveValue('Friend');

    fireEvent.click(screen.getByRole('radio', { name: 'Friend' }));
    expect(screen.getByLabelText(/^Relationship \*/)).toHaveValue('Friend');
    expect(screen.getByRole('radio', { name: 'Friend' })).toBeChecked();

    // The field is still populated, so save proceeds normally.
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1].emergency_contacts?.[0]).toMatchObject({
      relationship: 'Friend',
    });
  });
});

describe('EditDoctorModal — specialty quick-fill chips vs manual entry', () => {
  const renderAddDoctor = (onClose = vi.fn()): void => {
    render(
      wrap(
        <EditDoctorModal circleId={CIRCLE_ID} info={baseInfo} target={undefined} onClose={onClose} />
      )
    );
  };

  it('clicking a chip fills the specialty field and the saved payload contains it', async () => {
    const onClose = vi.fn();
    renderAddDoctor(onClose);
    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dr. Lee' } });

    fireEvent.click(screen.getByRole('radio', { name: 'Cardiologist' }));

    // Chip FILLS the field — the text input stays the source of truth.
    expect(screen.getByLabelText('Specialty')).toHaveValue('Cardiologist');
    expect(screen.getByRole('radio', { name: 'Cardiologist' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const [, body] = mockCreate.mock.calls[0];
    expect(body).toMatchObject({
      name: 'Dr. Lee',
      specialty: 'Cardiologist',
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('typing a custom specialty leaves every chip unpressed and saves the typed value', async () => {
    renderAddDoctor();
    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dr. Lee' } });

    fireEvent.change(screen.getByLabelText('Specialty'), {
      target: { value: 'Sports Medicine' },
    });

    const group = screen.getByRole('radiogroup', { name: 'Common specialties' });
    for (const chip of within(group).getAllByRole('radio')) {
      expect(chip).not.toBeChecked();
    }

    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][1]).toMatchObject({
      specialty: 'Sports Medicine',
    });
  });

  it("typing a chip's label in a different case marks that chip pressed", () => {
    renderAddDoctor();

    fireEvent.change(screen.getByLabelText('Specialty'), { target: { value: 'CARDIOLOGIST' } });

    expect(screen.getByRole('radio', { name: 'Cardiologist' })).toBeChecked();
    // Only the matching chip lights up.
    expect(screen.getByRole('radio', { name: 'Dentist' })).not.toBeChecked();
  });

  // WA7: this is a quick-fill chip row (text field stays the source of
  // truth) — ChipSelect's own docstring says allowDeselect should be false
  // here, same as the contact-relationship row, regardless of specialty being
  // an optional field.
  it('re-tapping the selected chip does NOT clear the field (allowDeselect=false)', async () => {
    renderAddDoctor();
    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dr. Lee' } });

    fireEvent.click(screen.getByRole('radio', { name: 'Oncologist' }));
    expect(screen.getByLabelText('Specialty')).toHaveValue('Oncologist');

    fireEvent.click(screen.getByRole('radio', { name: 'Oncologist' }));
    expect(screen.getByLabelText('Specialty')).toHaveValue('Oncologist');
    expect(screen.getByRole('radio', { name: 'Oncologist' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const [, body] = mockCreate.mock.calls[0];
    expect(body.name).toBe('Dr. Lee');
    expect(body.specialty).toBe('Oncologist');
  });
});

describe('EditMedicalInfoModal — tag arrays via TagInput', () => {
  it('seeds pills from the fetched arrays', () => {
    render(wrap(<EditMedicalInfoModal circleId={CIRCLE_ID} info={baseInfo} onClose={vi.fn()} />));

    expect(screen.getByRole('button', { name: 'Remove Penicillin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Peanuts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Hypertension' })).toBeInTheDocument();
    // Already-selected values are excluded from their suggestion groups.
    expect(screen.queryByRole('button', { name: 'Penicillin' })).not.toBeInTheDocument();
  });

  it('sends the arrays directly (no join/split) with suggestion + custom adds', async () => {
    const onClose = vi.fn();
    render(
      wrap(<EditMedicalInfoModal circleId={CIRCLE_ID} info={baseInfo} onClose={onClose} />)
    );

    // Add a curated suggestion to Other allergies.
    fireEvent.click(screen.getByRole('button', { name: 'Latex' }));
    // Add a custom (comma-stripped) condition via Enter in the input.
    const conditionsInput = screen.getByLabelText(/^Medical conditions/, { selector: 'input' });
    fireEvent.change(conditionsInput, { target: { value: 'Chronic migraines, aura' } });
    fireEvent.keyDown(conditionsInput, { key: 'Enter' });

    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, body] = mockUpdate.mock.calls[0];
    expect(body.allergies).toEqual(['Peanuts', 'Latex']);
    expect(body.medical_conditions).toEqual(['Hypertension', 'Chronic migraines aura']);
    // Blood type chip (seeded 'O+') stays selected; medication allergies preserved.
    expect(body.blood_type).toBe('O+');
    expect(body.medication_allergies).toEqual(['Penicillin']);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('blood type chips: selecting a new type and deselecting send value then null', async () => {
    render(wrap(<EditMedicalInfoModal circleId={CIRCLE_ID} info={baseInfo} onClose={vi.fn()} />));

    // Seeded 'O+' is checked; switch to AB-.
    expect(screen.getByRole('radio', { name: 'O+' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'AB-' }));
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1].blood_type).toBe('AB-');

    // Deselect: clicking the now-selected chip clears it → null persists the clear.
    fireEvent.click(screen.getByRole('radio', { name: 'AB-' }));
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockUpdate.mock.calls[1][1].blood_type).toBeNull();
  });

  it('sends empty arrays when every pill is removed', async () => {
    render(wrap(<EditMedicalInfoModal circleId={CIRCLE_ID} info={baseInfo} onClose={vi.fn()} />));

    fireEvent.click(screen.getByRole('button', { name: 'Remove Penicillin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Peanuts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Hypertension' }));
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, body] = mockUpdate.mock.calls[0];
    expect(body.medication_allergies).toEqual([]);
    expect(body.allergies).toEqual([]);
    expect(body.medical_conditions).toEqual([]);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// DOUBLE SUBMIT. These four saves are read-modify-write PUTs computed from the
// same component state, so the second one is idempotent — this is the lowest-
// severity member of the family, fixed for consistency and because "idempotent"
// is a property of today's payloads, not of the form. What it does cost today
// is a wasted PUT against a premium-gated, rate-limited route and a second
// activity-feed write for one edit.
//
// `loading={update.isPending}` cannot stop it: that is React Query state
// committed a render AFTER the submit, and implicit form submission (Enter in
// a field) never consults the footer button at all. `submitFormTwice`
// dispatches both inside one `act()`, which is the production shape.
//
// Every case asserts ONE call, never zero: a modal whose validation refused the
// submit outright would otherwise read green while proving nothing.
// ────────────────────────────────────────────────────────────────────────────
describe('emergency modals — double submit', () => {
  const seeded: EmergencyInfo = {
    ...baseInfo,
    emergency_contacts: [
      { name: 'Ana Lopez', relationship: 'Daughter', phone: '555-0100', is_primary: true },
    ],
    insurance_plans: [{ carrier: 'Blue Cross', is_primary: true }],
  };

  // Each modal is rendered through its real public signature, seeded so its
  // required fields are already valid — the guard, not the validation, is what
  // is under test.
  const cases: [string, string, ReactElement][] = [
    [
      'EditContactModal',
      'edit-contact-form',
      <EditContactModal circleId={CIRCLE_ID} info={seeded} index={0} onClose={vi.fn()} />,
    ],
    [
      'EditDoctorModal',
      'edit-doctor-form',
      <EditDoctorModal circleId={CIRCLE_ID} info={seeded} target={0} onClose={vi.fn()} />,
    ],
    [
      'EditInsuranceModal',
      'edit-insurance-form',
      <EditInsuranceModal circleId={CIRCLE_ID} info={seeded} index={0} onClose={vi.fn()} />,
    ],
    [
      'EditMedicalInfoModal',
      'edit-medical-form',
      <EditMedicalInfoModal circleId={CIRCLE_ID} info={seeded} onClose={vi.fn()} />,
    ],
  ];

  it.each(cases)('%s sends ONE PUT for two submits in one tick', async (_name, formId, ui) => {
    // Never settles: the request has to still be in flight when the second
    // submit arrives, or the guard is legitimately free again.
    mockUpdate.mockImplementation(() => neverSettles());
    render(wrap(ui));

    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement)) throw new Error(`${formId} not found`);
    await submitFormTwice(form);

    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // …AND THE GUARD COMES BACK AFTER A FAILED SAVE. The other half of the same
  // guard: each modal releases it in `onSettled`, and a release that does not
  // actually run on failure (`onSettled: () => submitGuard.release` — a bare
  // reference inside an arrow, never called) jams Save for the life of the
  // modal. That exact edit in EditDoctorModal passed the whole suite, because
  // every test above either succeeded or never settled.
  //
  // Nothing is faked above the network: the real `useUpdateEmergencyInfo`
  // receives a rejected PUT, and React Query runs the hook's onError and the
  // modal's own onError/onSettled exactly as it does in production.
  // ──────────────────────────────────────────────────────────────────────────
  it.each(cases)('%s lets the user save again after a failed save', async (_name, formId, ui) => {
    const onClose = vi.fn();
    // `mockReset`, not just the file's `clearAllMocks`: a `…Once` value left
    // unconsumed by a FAILING sibling case would otherwise leak into this one
    // and fail it too, blurring which modal actually lost its release.
    mockUpdate.mockReset();
    mockUpdate
      .mockRejectedValueOnce({ success: false, error: { code: 'INTERNAL_ERROR', message: 'boom' } })
      .mockResolvedValueOnce(seeded);
    render(wrap(cloneElement(ui as ReactElement<{ onClose: () => void }>, { onClose })));

    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement)) throw new Error(`${formId} not found`);

    fireEvent.submit(form);
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    // The failure has landed and been surfaced, and the modal stayed open…
    expect(
      await screen.findByText("We couldn't save your changes. Please try again.")
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // …and the mutation has fully settled (its per-call callbacks run after
    // the hook's onError), so a still-claimed guard can only mean a missing
    // release, not a race with this test.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ })).not.toHaveAttribute('aria-busy', 'true')
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fireEvent.submit(form);

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

// ────────────────────────────────────────────────────────────────────────────
// PHONE COUNTRY. The additional-doctor save used to rebuild the doctor as
// { name, specialty, phone, address } — dropping `country_code`, so a +52
// doctor edited on web (even a rename) came back as a US number on mobile and
// the web tel: link dialed the wrong country. Every modal now saves
// `country_code` alongside `phone` from the shared PhoneField.
// ────────────────────────────────────────────────────────────────────────────
describe('emergency modals — phone country_code', () => {
  const mxInfo: EmergencyInfo = {
    ...baseInfo,
    primary_doctor_name: 'Dr. Ruiz',
    primary_doctor_phone: '55 1234 5678',
    primary_doctor_country_code: '+52',
    additional_doctors: [
      { name: 'Dr. Garza', specialty: 'Cardiology', phone: '55 8765 4321', country_code: '+52' },
    ],
    emergency_contacts: [
      { name: 'Ana', relationship: 'Daughter', phone: '+52 55 1234 5678', is_primary: true },
    ],
    insurance_plans: [
      { carrier: 'GNP', phone: '+81 3 1234 5678', country_code: null, rx_bin: '123' },
    ],
  };

  it('additional doctor: a rename preserves +52 and the national number', async () => {
    render(wrap(<EditDoctorModal circleId={CIRCLE_ID} info={mxInfo} target={0} onClose={vi.fn()} />));
    expect(screen.getByLabelText('Country code')).toHaveValue('MX');

    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Dra. Garza' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1].additional_doctors?.[0]).toEqual({
      name: 'Dra. Garza',
      specialty: 'Cardiology',
      phone: '55 8765 4321',
      country_code: '+52',
      phone_extension: null,
      address: null,
    });
  });

  it('primary doctor: sends primary_doctor_country_code with the phone', async () => {
    render(wrap(<EditDoctorModal circleId={CIRCLE_ID} info={mxInfo} target="primary" onClose={vi.fn()} />));
    fireEvent.change(screen.getByLabelText('Country code'), { target: { value: 'CO' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1]).toMatchObject({
      primary_doctor_phone: expect.any(String),
      primary_doctor_country_code: '+57',
    });
  });

  it('new contact is saved with the chosen country', async () => {
    render(wrap(<EditContactModal circleId={CIRCLE_ID} info={baseInfo} onClose={vi.fn()} />));
    fireEvent.change(screen.getByLabelText(/^Name \*/), { target: { value: 'Luis' } });
    fireEvent.change(screen.getByLabelText(/^Relationship \*/), { target: { value: 'Son' } });
    fireEvent.change(screen.getByLabelText('Country code'), { target: { value: 'MX' } });
    fireEvent.change(screen.getByLabelText(/^Phone \*/), { target: { value: '5512345678' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1].emergency_contacts?.[0]).toMatchObject({
      name: 'Luis',
      phone: '55 1234 5678',
      country_code: '+52',
    });
  });

  it('existing contact with "+52 …" and no country_code saves normalized MX', async () => {
    render(wrap(<EditContactModal circleId={CIRCLE_ID} info={mxInfo} index={0} onClose={vi.fn()} />));
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1].emergency_contacts?.[0]).toMatchObject({
      phone: '55 1234 5678',
      country_code: '+52',
    });
  });

  it('insurance: an unresolvable Japanese number is saved verbatim; OCR fields survive', async () => {
    render(wrap(<EditInsuranceModal circleId={CIRCLE_ID} info={mxInfo} index={0} onClose={vi.fn()} />));
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const plan = mockUpdate.mock.calls[0][1].insurance_plans?.[0];
    expect(plan).toMatchObject({ phone: '+81 3 1234 5678', rx_bin: '123' });
    expect(plan?.country_code).toBeUndefined();
  });

  it('insurance: a typed number saves with its country', async () => {
    render(wrap(<EditInsuranceModal circleId={CIRCLE_ID} info={baseInfo} onClose={vi.fn()} />));
    fireEvent.change(screen.getByLabelText(/^Carrier \*/), { target: { value: 'Aetna' } });
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '4165551234' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save (doctor|contact|insurance|medical info)$/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][1].insurance_plans?.[0]).toMatchObject({
      phone: '(416) 555-1234',
      country_code: '+1',
    });
  });
});

// ────────────────────────────────────────────────────────────────────────────
// CODE STATUS IS KEPT. Code status / advance directives are no longer shown or
// editable on web (docs/plans/mobile-web-decisions-2026-09-29.md T1), but the
// stored values stay. The backend PUT is a partial merge (`update({...body})`),
// so a key the body never names is untouched — and a body that DID name them
// (a whole-object save, or a form defaulting them to false/empty) would wipe a
// DNR the user can no longer see or restore. Every remaining save path is
// pinned to a body that never mentions them.
// ────────────────────────────────────────────────────────────────────────────
describe('emergency modals — code status is never written', () => {
  const DIRECTIVE_KEYS = ['has_dnr', 'advance_directives', 'dnr_document_url'];
  const withDirectives: EmergencyInfo = {
    ...baseInfo,
    primary_doctor_name: 'Dr. Ruiz',
    has_dnr: true,
    advance_directives: 'No intubation',
    dnr_document_url: 'https://example.com/dnr.pdf',
    emergency_contacts: [
      { name: 'Ana Lopez', relationship: 'Daughter', phone: '555-0100', is_primary: true },
    ],
    insurance_plans: [{ carrier: 'Blue Cross', is_primary: true }],
  };

  const saves: [string, string, ReactElement][] = [
    [
      'EditContactModal',
      'edit-contact-form',
      <EditContactModal circleId={CIRCLE_ID} info={withDirectives} index={0} onClose={vi.fn()} />,
    ],
    [
      'EditDoctorModal (primary)',
      'edit-doctor-form',
      <EditDoctorModal circleId={CIRCLE_ID} info={withDirectives} target="primary" onClose={vi.fn()} />,
    ],
    [
      'EditDoctorModal (additional)',
      'edit-doctor-form',
      <EditDoctorModal circleId={CIRCLE_ID} info={withDirectives} target={0} onClose={vi.fn()} />,
    ],
    [
      'EditInsuranceModal',
      'edit-insurance-form',
      <EditInsuranceModal circleId={CIRCLE_ID} info={withDirectives} index={0} onClose={vi.fn()} />,
    ],
    [
      'EditMedicalInfoModal',
      'edit-medical-form',
      <EditMedicalInfoModal circleId={CIRCLE_ID} info={withDirectives} onClose={vi.fn()} />,
    ],
  ];

  it.each(saves)('%s saves without naming any code-status key', async (_name, formId, ui) => {
    render(wrap(ui));
    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement)) throw new Error(`${formId} not found`);

    fireEvent.submit(form);

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [circleId, body] = mockUpdate.mock.calls[0];
    expect(circleId).toBe(CIRCLE_ID);
    // A real save happened (not an empty body that trivially passes)…
    expect(Object.keys(body).length).toBeGreaterThan(0);
    // …and it leaves the stored code status alone.
    for (const key of DIRECTIVE_KEYS) expect(body).not.toHaveProperty(key);
  });
});
