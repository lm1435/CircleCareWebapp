import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
// A US browser regardless of the sweep zone (week start, phone seed): src/test/regionZonePin.ts.
vi.mock('@/lib/regionResolver', async (orig) =>
  (await import('@/test/regionZonePin')).withPinnedRegionZone(await orig<typeof import('@/lib/regionResolver')>())
);
import { apiClient } from '@/lib/api';
import type { EmergencyInfo } from '@/api/emergencyInfo';
import { ToastProvider } from '@/components/ui';
import EmergencyInfoPage from '@/pages/EmergencyInfoPage';

// The export hook is exercised in its own suite (useCareSummaryExport.test.tsx);
// here it is a controllable stub so the page's confirm flow can be asserted
// without an iframe print. `mockExportPdf` is reset per test. `exportPdf` now
// takes the share sheet's options object (task 30) — `careSummaryNotesWindow`
// is re-exported via `importOriginal` since `CareSummaryShareDialog` imports
// it from this same module for its own count queries' window.
const mockExportPdf =
  vi.fn<(options?: { includeVisitNotes: boolean; includeCareNotes: boolean }) => Promise<void>>();
let mockIsExporting = false;
vi.mock('@/hooks/useCareSummaryExport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useCareSummaryExport')>();
  return {
    ...actual,
    useCareSummaryExport: () => ({
      exportPdf: mockExportPdf,
      isExporting: mockIsExporting,
      error: null,
      clearError: vi.fn(),
    }),
  };
});

// CareSummaryShareDialog's own two count queries (task 30) — this file's
// focus is page wiring, not the counting logic itself (that is
// CareSummaryShareDialog's own suite). A quiet, resolved-empty default keeps
// every pre-existing share-flow test's dialog free of "Counting notes…".
const mockUseEventNotesRange = vi.fn();
const mockUseCareNotes = vi.fn();
vi.mock('@/hooks/useEventNotes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useEventNotes')>();
  return { ...actual, useEventNotesRange: (...args: unknown[]) => mockUseEventNotesRange(...args) };
});
vi.mock('@/hooks/useCareNotes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useCareNotes')>();
  return { ...actual, useCareNotes: (...args: unknown[]) => mockUseCareNotes(...args) };
});

// @/lib/api is mocked globally in src/test/setup.ts. The real apiClient's
// response interceptor unwraps to the `{ success, data }` envelope, so the
// mock resolves with the envelope directly.
const mockedGet = vi.mocked(apiClient.get);
const mockedPut = vi.mocked(apiClient.put);
const mockedPost = vi.mocked(apiClient.post);

/** Typed view of the last PUT body for assertions. */
function lastPutBody(): {
  additional_doctors?: { name: string }[];
  emergency_contacts?: { name: string }[];
  insurance_plans?: { carrier: string }[];
} {
  const call = mockedPut.mock.calls[0];
  return (call?.[1] ?? {}) as ReturnType<typeof lastPutBody>;
}

const CIRCLE_ID = 'circle-1';

const circlesEnvelope = {
  success: true,
  data: {
    circles: [{ id: CIRCLE_ID, name: "Rose's Care Team", recipient_name: 'Rose' }],
  },
};

// GET /circles/:circleId — circle detail carries recipient photo/DOB/conditions
// (used by the RecipientHeader card). See src/api/circleMembers.ts.
const circleDetailEnvelope = {
  success: true,
  data: {
    circle: {
      id: CIRCLE_ID,
      name: "Rose's Care Team",
      recipient_name: 'Rose',
      recipient_photo_url: null,
      recipient_dob: '1948-03-12',
      recipient_conditions: ['Hypertension', 'Type 2 diabetes'],
      owner_id: 'owner-1',
      created_at: '2026-01-01T00:00:00.000Z',
      is_self_care: false,
      care_recipient_timezone: 'America/New_York',
      members: [],
      access_level: 'view',
      is_premium_circle: false,
      can_edit: false,
      view_only: true,
    },
  },
};

const fullInfo: EmergencyInfo = {
  id: 'ei-1',
  circle_id: CIRCLE_ID,
  insurance_plans: [
    {
      carrier: 'Blue Cross',
      policy_number: 'POL-123',
      group_number: 'GRP-9',
      phone: '555-0100',
      is_primary: true,
    },
  ],
  primary_doctor_name: 'Dr. Chen',
  primary_doctor_specialty: 'Cardiology',
  primary_doctor_phone: '555-0101',
  primary_doctor_country_code: '+1',
  primary_doctor_address: '1 Main St',
  additional_doctors: [{ name: 'Dr. Patel', specialty: 'Neurology', phone: '555-0102' }],
  allergies: ['Peanuts'],
  medication_allergies: ['Penicillin'],
  medical_conditions: ['Hypertension'],
  blood_type: 'O+',
  emergency_contacts: [
    { name: 'Sarah', relationship: 'Daughter', phone: '555-0103', is_primary: true },
  ],
  advance_directives: 'Living will on file',
  has_dnr: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

/** The medication window GET /circles/:id/events answers (Current medications). */
let mockEvents: unknown[] = [];

function mockApi(emergencyInfo: EmergencyInfo | null, canEdit = false): void {
  const detail = {
    ...circleDetailEnvelope,
    data: {
      circle: {
        ...circleDetailEnvelope.data.circle,
        can_edit: canEdit,
        view_only: !canEdit,
        access_level: canEdit ? 'edit' : 'view',
      },
    },
  };
  mockedGet.mockImplementation(async (url: string) => {
    if (url === '/circles') return circlesEnvelope;
    if (url === `/circles/${CIRCLE_ID}`) return detail;
    if (url === `/circles/${CIRCLE_ID}/emergency-info`) {
      return { success: true, data: { emergency_info: emergencyInfo } };
    }
    // Notes by doctor: the visit counts for the Medical Info cards. This file is
    // about the sections, so the answer is "no counts yet" (providers.test covers them).
    if (url === `/circles/${CIRCLE_ID}/providers`) {
      return { success: true, data: { providers: [] } };
    }
    if (url === `/circles/${CIRCLE_ID}/events`) {
      return { success: true, data: { events: mockEvents } };
    }
    throw new Error(`Unexpected GET in test: ${url}`);
  });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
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

describe('EmergencyInfoPage', () => {
  beforeEach(() => {
    mockedGet.mockReset();
    mockEvents = [];
    mockedPut.mockReset();
    mockedPost.mockReset();
    mockExportPdf.mockReset();
    mockExportPdf.mockResolvedValue(undefined);
    mockIsExporting = false;
    mockUseEventNotesRange.mockReset();
    mockUseCareNotes.mockReset();
    mockUseEventNotesRange.mockReturnValue({ data: [], isLoading: false, isError: false });
    mockUseCareNotes.mockReturnValue({
      data: { notes: [], today: '2026-06-01', timezone: 'America/New_York' },
      isLoading: false,
      isError: false,
    });
  });

  // A circle can hold nothing but an allergy list or a blood type. Those render
  // in the at-a-glance tiles, not in SECTIONS, so the "is this page empty" test
  // has to look at them too — otherwise a VIEW-ONLY member (the hired-caregiver
  // role) gets the download CTA and never sees "Penicillin".
  it('shows allergies to a view-only member when they are the ONLY data present', async () => {
    const allergiesOnly = {
      ...fullInfo,
      insurance_plans: [],
      primary_doctor_name: null,
      primary_doctor_specialty: null,
      primary_doctor_phone: null,
      primary_doctor_country_code: null,
      primary_doctor_address: null,
      additional_doctors: [],
      emergency_contacts: [],
      advance_directives: null,
      has_dnr: null,
      medical_conditions: [],
      blood_type: null,
    } as EmergencyInfo;
    mockApi(allergiesOnly, false);
    renderPage();

    expect(await screen.findByText('Penicillin')).toBeInTheDocument();
    expect(screen.getByText('Peanuts')).toBeInTheDocument();
  });

  it('shows a blood type to a view-only member when it is the ONLY data present', async () => {
    const bloodOnly = {
      ...fullInfo,
      insurance_plans: [],
      primary_doctor_name: null,
      primary_doctor_specialty: null,
      primary_doctor_phone: null,
      primary_doctor_country_code: null,
      primary_doctor_address: null,
      additional_doctors: [],
      emergency_contacts: [],
      advance_directives: null,
      has_dnr: null,
      medical_conditions: [],
      allergies: [],
      medication_allergies: [],
      blood_type: 'O+',
    } as EmergencyInfo;
    mockApi(bloodOnly, false);
    renderPage();

    expect(await screen.findByText('O+')).toBeInTheDocument();
  });

  // Mobile parity: the glance pills keep the pale terracotta fill but carry INK text
  // (EmergencyInfoScreen Badge uses CC.ink). `text-ink!` must out-rank the error
  // Badge's own `text-terracotta-deep`, which a plain `text-ink` would not reliably do.
  it('renders the glance allergy and condition pills with ink text on the pale terracotta fill', async () => {
    mockApi(fullInfo);
    renderPage();

    const glance = await screen.findByRole('region', { name: 'At a glance' });
    for (const label of ['Hypertension']) {
      const pill = within(glance).getByText(label);
      expect(pill.className).toContain('bg-terracotta-soft');
      expect(pill.className).toContain('text-ink!');
    }
  });

  it('renders all three sections with data (Medical Information merged into glance tiles)', async () => {
    mockApi(fullInfo);
    renderPage();

    // Collapsible accordion headers carry a count in their meta slot, so the
    // h2 accessible name includes the number (e.g. "Doctors 2"). Match loosely.
    expect(await screen.findByRole('heading', { level: 2, name: /Doctors/ })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: /Emergency Contacts/ })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Insurance/ })).toBeInTheDocument();

    // Round 7 merge: the Medical Information section is gone — its facts all
    // live in the at-a-glance tiles now.
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Medical Information' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Medical Information' })).not.toBeInTheDocument();
    const glance = screen.getByRole('region', { name: 'At a glance' });
    expect(within(glance).getByText('Hypertension')).toBeInTheDocument();

    // Each fact appears exactly once on the page: blood type, allergies, AND
    // conditions all in the glance tiles. (RecipientHeader renders its own
    // conditions as one combined string, so the exact-match query for the pill
    // text 'Hypertension' cannot collide with it.)
    expect(screen.getAllByText('O+')).toHaveLength(1);
    expect(screen.getAllByText('Penicillin')).toHaveLength(1);
    expect(screen.getAllByText('Peanuts')).toHaveLength(1);
    expect(screen.getAllByText('Hypertension')).toHaveLength(1);

    const contactsSection = screen.getByRole('region', { name: 'Emergency Contacts' });
    expect(within(contactsSection).getByText('Sarah')).toBeInTheDocument();
    expect(screen.getByText('Dr. Chen')).toBeInTheDocument();
    expect(screen.getByText('Dr. Patel')).toBeInTheDocument();
    expect(screen.getByText('Blue Cross')).toBeInTheDocument();
    expect(screen.getByText('POL-123')).toBeInTheDocument();

    // Print header identifies the care recipient
    expect(screen.getByText('Emergency information for Rose')).toBeInTheDocument();
  });

  it('renders phone numbers as tel: links', async () => {
    mockApi(fullInfo);
    renderPage();

    const doctorLink = await screen.findByRole('link', { name: 'Call Dr. Chen' });
    expect(doctorLink).toHaveAttribute('href', 'tel:+15550101');

    const contactLink = screen.getByRole('link', { name: 'Call Sarah' });
    expect(contactLink).toHaveAttribute('href', 'tel:5550103');

    const insuranceLink = screen.getByRole('link', { name: 'Call Blue Cross' });
    expect(insuranceLink).toHaveAttribute('href', 'tel:5550100');

    // The call affordance carries a decorative glyph; the tel href and the
    // accessible name (label) must remain intact alongside it.
    expect(doctorLink.querySelector('svg')).toBeTruthy();
    expect(doctorLink).toHaveTextContent('+1 555-0101');
    expect(doctorLink.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders the care recipient header from circle detail', async () => {
    mockApi(fullInfo);
    renderPage();

    // Name as an h2 and DOB label + formatted value. Conditions are NOT here:
    // the header answers "who is this sheet about", and the at-a-glance tiles
    // are the single conditions list (circle.recipient_conditions is a
    // create-time field that drifts from the maintained emergency-info list).
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Rose' })
    ).toBeInTheDocument();
    expect(screen.getByText('Date of birth')).toBeInTheDocument();
    expect(screen.getByText('March 12, 1948')).toBeInTheDocument();
    // Stacked like the conditions block: a mono <dt> over a <dd> value.
    expect(screen.getByText('Date of birth').tagName).toBe('DT');
    const dobValue = screen.getByText('March 12, 1948');
    expect(dobValue.tagName).toBe('DD');
    expect(dobValue).toHaveClass('text-xs', 'font-normal', 'text-ink');
    expect(screen.queryByText('Hypertension, Type 2 diabetes')).not.toBeInTheDocument();
  });

  it('renders at-a-glance tiles for the highest-priority facts', async () => {
    mockApi(fullInfo);
    renderPage();

    const glance = await screen.findByRole('region', { name: 'At a glance' });
    expect(glance).toBeInTheDocument();
    // Blood type, allergies, and primary contact tiles all present.
    expect(within(glance).getByText('Blood type')).toBeInTheDocument();
    expect(within(glance).getByText('O+')).toBeInTheDocument();
    // Allergies split into two labeled tiles: medication vs other.
    expect(within(glance).getByText('Medication allergies')).toBeInTheDocument();
    expect(within(glance).getByText('Other allergies')).toBeInTheDocument();
    expect(within(glance).getByText('Penicillin')).toBeInTheDocument();
    expect(within(glance).getByText('Peanuts')).toBeInTheDocument();
    expect(within(glance).getByText('Emergency Contact')).toBeInTheDocument();
    expect(within(glance).getByText('Sarah')).toBeInTheDocument();
    // Round 7: conditions returned to the glance tiles (Medical Info section
    // removed).
    expect(within(glance).getByText('Conditions')).toBeInTheDocument();
    expect(within(glance).getByText('Hypertension')).toBeInTheDocument();
  });

  it('omits at-a-glance tiles whose data is absent', async () => {
    mockApi({
      ...fullInfo,
      blood_type: null,
      allergies: null,
      medication_allergies: null,
      medical_conditions: [],
      // Keep a primary contact so the glance region still renders.
    });
    renderPage();

    const glance = await screen.findByRole('region', { name: 'At a glance' });
    // Only the contact tile remains; the absent facts produce no tiles.
    expect(within(glance).getByText('Emergency Contact')).toBeInTheDocument();
    expect(within(glance).queryByText('Blood type')).not.toBeInTheDocument();
    expect(within(glance).queryByText('Allergies')).not.toBeInTheDocument();
    expect(within(glance).queryByText('Conditions')).not.toBeInTheDocument();
  });

  it('renders no conditions tile when conditions are empty; the page stays intact', async () => {
    // Blood type + allergies present but NO conditions: their tiles render,
    // there is no conditions tile, and no Medical Information section exists
    // anywhere (Round 7 merge).
    mockApi({ ...fullInfo, medical_conditions: [] });
    renderPage();

    const glance = await screen.findByRole('region', { name: 'At a glance' });
    expect(within(glance).getByText('O+')).toBeInTheDocument();
    expect(within(glance).getByText('Penicillin')).toBeInTheDocument();
    expect(within(glance).queryByText('Conditions')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Medical Information' })
    ).not.toBeInTheDocument();

    // The rest of the page is unaffected.
    expect(screen.getByText('Dr. Chen')).toBeInTheDocument();
  });

  it('shows per-section empty states when only some sections have data', async () => {
    mockApi({
      ...fullInfo,
      insurance_plans: [],
      allergies: null,
      medication_allergies: null,
      medical_conditions: [],
      blood_type: null,
      emergency_contacts: null,
      advance_directives: null,
      has_dnr: null,
    });
    renderPage();

    // Doctors section still has data
    expect(await screen.findByText('Dr. Chen')).toBeInTheDocument();

    // The other three sections show their (purpose-driven) empty states
    expect(
      screen.getByText('Add the people to call first in an emergency so no one is left guessing.')
    ).toBeInTheDocument();
    expect(
      screen.getByText("Add insurance details so coverage is ready when care can't wait.")
    ).toBeInTheDocument();
    // No code-status empty state / CTA (the section is gone, decision T1).
    expect(screen.queryByText(/code status/i)).not.toBeInTheDocument();
  });

  it('shows the fully-empty state when there is no emergency info record', async () => {
    mockApi(null);
    renderPage();

    expect(await screen.findByText('No emergency information yet')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Keep the details first responders need — allergies, doctors, insurance, and who to call — ready in one place for your loved one. Add them in the CircleCare app and they'll appear here."
      )
    ).toBeInTheDocument();
    // No sections or export action in the fully-empty state — the only h2 on
    // the page is the EmptyState's own title (EmptyState now renders a real
    // <h2>, so this asserts exactly one rather than none).
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('No emergency information yet');
  });

  // ── Share / care summary PDF (docs/plans/pdf-export-parity.md B3) ───────────────────────

  it('shows Share in the masthead, not Print, and never calls window.print', async () => {
    const printSpy = vi.fn();
    window.print = printSpy;

    mockApi(fullInfo);
    renderPage();

    // Two renderings, like every masthead action: the round control below
    // xl and the labelled button at xl. Both carry the accessible name.
    const exportButtons = await screen.findAllByRole('button', { name: 'Share' });
    expect(exportButtons.length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();

    fireEvent.click(exportButtons[0]);
    expect(printSpy).not.toHaveBeenCalled();
    // The click opens the confirm — it does not export on its own.
    expect(mockExportPdf).not.toHaveBeenCalled();
  });

  it('click → share sheet with the privacy copy, as two paragraphs, plus the two note switches', async () => {
    mockApi(fullInfo);
    renderPage();

    const [exportButton] = await screen.findAllByRole('button', { name: 'Share' });
    fireEvent.click(exportButton);

    const dialog = await screen.findByRole('dialog');
    // Notes-first-class (task 30): the plain privacy confirm is replaced by
    // the full share sheet — new title, same privacy sentence verbatim.
    expect(within(dialog).getByText('Share care summary')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'This summary contains sensitive health information including medications, allergies, and insurance details. Only share with people you trust.'
      )
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "By sharing, you confirm you have permission to share this person's health information."
      )
    ).toBeInTheDocument();
    // The two switches, at their documented defaults (visit ON, care OFF).
    expect(within(dialog).getByRole('switch', { name: 'Include visit notes' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(
      within(dialog).getByRole('switch', { name: 'Include daily care notes' })
    ).toHaveAttribute('aria-checked', 'false');
    expect(within(dialog).getByText('Includes 0 visit notes and 0 daily care notes')).toBeInTheDocument();
    // The footer holds Cancel + Share; the shell's close (x) reuses the cancel
    // label as its accessible name, so scope to the footer row.
    const footer = within(dialog.querySelector('[data-modal-footer]') as HTMLElement);
    expect(footer.getByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(footer.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('confirm → export invoked exactly once, with the default switch payload, and the dialog closes', async () => {
    mockApi(fullInfo);
    renderPage();

    const [exportButton] = await screen.findAllByRole('button', { name: 'Share' });
    fireEvent.click(exportButton);
    const dialog = await screen.findByRole('dialog');
    const share = within(dialog).getByRole('button', { name: 'Share' });
    // Two clicks in one tick: the shell's guard admits one.
    fireEvent.click(share);
    fireEvent.click(share);

    await waitFor(() => expect(mockExportPdf).toHaveBeenCalledTimes(1));
    expect(mockExportPdf).toHaveBeenCalledWith({
      includeVisitNotes: true,
      includeCareNotes: false,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('toggling a switch before confirming changes the export payload', async () => {
    const user = userEvent.setup();
    mockApi(fullInfo);
    renderPage();

    const [exportButton] = await screen.findAllByRole('button', { name: 'Share' });
    await user.click(exportButton);
    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('switch', { name: 'Include visit notes' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Include daily care notes' }));
    await user.click(within(dialog).getByRole('button', { name: 'Share' }));

    await waitFor(() =>
      expect(mockExportPdf).toHaveBeenCalledWith({
        includeVisitNotes: false,
        includeCareNotes: true,
      })
    );
  });

  it('cancel → export not invoked and the dialog closes', async () => {
    mockApi(fullInfo);
    renderPage();

    const [exportButton] = await screen.findAllByRole('button', { name: 'Share' });
    fireEvent.click(exportButton);
    const dialog = await screen.findByRole('dialog');
    const footer = within(dialog.querySelector('[data-modal-footer]') as HTMLElement);
    fireEvent.click(footer.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockExportPdf).not.toHaveBeenCalled();
  });

  it('marks the Share control busy and disabled while exporting', async () => {
    mockIsExporting = true;
    mockApi(fullInfo);
    renderPage();

    const exportButtons = await screen.findAllByRole('button', { name: 'Share' });
    for (const button of exportButtons) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-busy', 'true');
    }
  });

  it('renders the in-page navigation with anchors to every section', async () => {
    mockApi(fullInfo);
    renderPage();

    const nav = await screen.findByRole('navigation', { name: 'On this page' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Current medications' })).toHaveAttribute(
      'href',
      '#medications'
    );
    expect(screen.getByRole('link', { name: 'Doctors' })).toHaveAttribute('href', '#doctors');
    expect(screen.getByRole('link', { name: 'Insurance' })).toHaveAttribute('href', '#insurance');
    // Code status is hidden on web (decision T1): no anchor, no target.
    expect(screen.queryByRole('link', { name: 'Code Status' })).not.toBeInTheDocument();
    expect(nav.querySelector('a[href="#directives"]')).toBeNull();
    expect(within(nav).getAllByRole('link')).toHaveLength(4);
    // Round 7: no Medical Information section, so no nav anchor for it.
    expect(screen.queryByRole('link', { name: 'Medical Information' })).not.toBeInTheDocument();
  });

  it('shows the error state with a retry button when the request fails', async () => {
    mockedGet.mockImplementation(async (url: string) => {
      if (url === '/circles') return circlesEnvelope;
      throw { success: false, error: { code: 'SERVER_ERROR', message: 'Internal server error' } };
    });
    renderPage();

    expect(await screen.findByText("Couldn't load emergency info")).toBeInTheDocument();

    // Retry refetches and renders the data
    mockApi(fullInfo);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Dr. Chen')).toBeInTheDocument();
  });

  // ── Edit affordances (canEdit gating + delete flow) ──────────────────────

  it('hides Add / Edit / Delete affordances when the requester cannot edit', async () => {
    mockApi(fullInfo, false);
    renderPage();

    await screen.findByText('Dr. Chen');
    expect(screen.queryByRole('button', { name: 'Add doctor' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add contact' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add insurance' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Edit medical information' })
    ).not.toBeInTheDocument();
    // Read-only notice present instead.
    expect(screen.getByText('This page is read-only.')).toBeInTheDocument();
  });

  it('shows Add buttons and no read-only notice when the requester can edit', async () => {
    mockApi(fullInfo, true);
    renderPage();

    expect(await screen.findByRole('button', { name: 'Add doctor' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add contact' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add insurance' })).toBeInTheDocument();
    // The masthead's right action renders twice by design (spec §5.4): an
    // icon-only control below xl, a labelled one at xl+. Both share the same
    // accessible name, so at least one (not exactly one) must exist.
    expect(
      screen.getAllByRole('button', { name: 'Edit medical information' }).length
    ).toBeGreaterThan(0);
    expect(screen.queryByText('This page is read-only.')).not.toBeInTheDocument();
  });

  it('opens the Edit Medical Info modal from the at-a-glance edit control', async () => {
    mockApi(fullInfo, true);
    renderPage();

    const [editButton] = await screen.findAllByRole('button', { name: 'Edit medical information' });
    fireEvent.click(editButton);

    // The same { kind: 'medical' } modal the removed section used to open.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Medical information')).toBeInTheDocument();
    expect(within(dialog).getByText('Blood type')).toBeInTheDocument();
  });

  it('keeps the medical edit control reachable when conditions (and tiles) are empty', async () => {
    // No glance data at all → GlanceTiles renders nothing, but the edit
    // affordance must still exist as the add path for medical facts.
    mockApi(
      {
        ...fullInfo,
        blood_type: null,
        allergies: null,
        medication_allergies: null,
        medical_conditions: [],
        emergency_contacts: null,
      },
      true
    );
    renderPage();

    const [editButton] = await screen.findAllByRole('button', { name: 'Edit medical information' });
    fireEvent.click(editButton);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Medical information')).toBeInTheDocument();
  });

  it('adds a doctor via the modal, through POST /providers (not the full-array PUT)', async () => {
    mockApi(fullInfo, true);
    mockedPost.mockResolvedValue({
      success: true,
      data: {
        provider: { id: 'new-id', name: 'Dr. Lee' },
        providers: [],
      },
    });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Add doctor' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/^Name \*/), { target: { value: 'Dr. Lee' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save doctor' }));

    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1));
    expect(mockedPost.mock.calls[0][0]).toBe(`/circles/${CIRCLE_ID}/providers`);
    expect(mockedPost.mock.calls[0][1]).toMatchObject({ name: 'Dr. Lee', is_primary: false });
    expect(mockedPut).not.toHaveBeenCalled();
  });

  // WA1 regression test — this is the case that shipped broken: GET resolves
  // `emergency_info: null` (no row for this circle yet, PGRST116), the page
  // settles (not loading, not errored) and falls through to the sectioned
  // view because canEdit is true. Before the fix, EmergencyInfoPage passed
  // `info ?? null` straight to the modal, whose own `if (!props.info) return
  // null` guard then rendered NOTHING — Add contact was a silent no-op with
  // no visible dialog and no way to ever create the first record on web.
  it('loaded-but-empty circle: Add contact opens the dialog and saves (WA1)', async () => {
    mockApi(null, true);
    mockedPut.mockResolvedValue({
      success: true,
      data: {
        emergency_info: {
          id: 'ei-new',
          circle_id: CIRCLE_ID,
          insurance_plans: [],
          additional_doctors: [],
          allergies: [],
          medication_allergies: [],
          medical_conditions: [],
          emergency_contacts: [
            { name: 'Jamie', relationship: 'Son', phone: '555-0199', is_primary: false },
          ],
          created_at: '2026-08-10T00:00:00.000Z',
          updated_at: '2026-08-10T00:00:00.000Z',
        },
      },
    });
    renderPage();

    // The empty-but-editable circle still renders the sectioned view (not the
    // fully-empty CTA card) because canEdit is true.
    const addContactButton = await screen.findByRole('button', { name: 'Add contact' });
    fireEvent.click(addContactButton);

    // The dialog must actually open — this is what failed before the fix.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Add emergency contact')).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Jamie' } });
    fireEvent.change(within(dialog).getByLabelText(/^Relationship/), {
      target: { value: 'Son' },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Phone/), {
      target: { value: '(303) 555-0199' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save contact' }));

    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    expect(mockedPut.mock.calls[0][0]).toBe(`/circles/${CIRCLE_ID}/emergency-info`);
    const body = lastPutBody();
    expect(body.emergency_contacts).toEqual([
      { name: 'Jamie', relationship: 'Son', phone: '(303) 555-0199',
        country_code: '+1', is_primary: false },
    ]);
  });

  it('deletes an additional doctor via confirm, sending the filtered array', async () => {
    mockApi(fullInfo, true);
    mockedPut.mockResolvedValue({ success: true, data: { emergency_info: fullInfo } });
    renderPage();

    // Per-card actions collapse into one MoreMenu (spec §6.6): open the
    // trigger (uniquely labelled per item) then pick Delete from the panel.
    // MoreMenu's items are role="menuitem" (WAI-ARIA menu-button pattern).
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Dr. Patel' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete doctor Dr. Patel' }));

    // Confirm dialog → Delete.
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    // fullInfo had exactly one additional doctor → filtered to empty.
    expect(lastPutBody().additional_doctors).toEqual([]);
    // …and nothing else: fullInfo's DNR / directives are left to the backend's
    // partial merge (a named key would overwrite them).
    expect(Object.keys(lastPutBody())).toEqual(['additional_doctors']);
  });

  // ── Code status: hidden, but the stored data is kept (decision T1,
  // docs/plans/mobile-web-decisions-2026-09-29.md) ─────────────────────────
  it.each([true, false])(
    'never renders code status or advance directives (canEdit=%s), even when on file',
    async (canEdit) => {
      mockApi(fullInfo, canEdit);
      const { container } = renderPage();

      expect(await screen.findByText('Dr. Chen')).toBeInTheDocument();
      expect(screen.queryByText('Living will on file')).not.toBeInTheDocument();
      expect(screen.queryByText(/code status/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/DNR/)).not.toBeInTheDocument();
      expect(screen.queryByText(/advance directives/i)).not.toBeInTheDocument();
      expect(container.querySelector('#directives')).toBeNull();
    }
  );

  it('treats a record holding ONLY code status as empty for a view-only member', async () => {
    mockApi(
      {
        ...fullInfo,
        insurance_plans: [],
        primary_doctor_name: null,
        additional_doctors: [],
        allergies: [],
        medication_allergies: [],
        medical_conditions: [],
        blood_type: null,
        emergency_contacts: [],
        advance_directives: 'Living will on file',
        has_dnr: true,
      },
      false
    );
    renderPage();

    expect(await screen.findByText('No emergency information yet')).toBeInTheDocument();
    expect(screen.queryByText('Living will on file')).not.toBeInTheDocument();
  });

  it.each([
    ['primary doctor', 'Dr. Chen', 'Delete doctor Dr. Chen'],
    ['contact', 'Sarah', 'Delete contact Sarah'],
    ['insurance', 'Blue Cross', 'Delete insurance Blue Cross'],
  ])('deleting a %s never names a code-status key in the PUT', async (_kind, name, menuItem) => {
    mockApi(fullInfo, true);
    mockedPut.mockResolvedValue({ success: true, data: { emergency_info: fullInfo } });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
    fireEvent.click(await screen.findByRole('menuitem', { name: menuItem }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mockedPut).toHaveBeenCalledTimes(1));
    const body = mockedPut.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(body).length).toBeGreaterThan(0);
    for (const key of ['has_dnr', 'advance_directives', 'dnr_document_url']) {
      expect(body).not.toHaveProperty(key);
    }
  });

  // ── Collapsible accordion sections ──────────────────────────────────────

  // ── 1.4.3 mobile parity: sections always open, Current medications, SOS card ──
  it('NEGATIVE: no collapsible sections and no Expand / Collapse all (mobile has none)', async () => {
    mockApi(fullInfo);
    renderPage();
    expect(await screen.findByRole('heading', { level: 2, name: 'Doctors' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Collapse all|Expand all/ })).toBeNull();
    expect(document.querySelector('[aria-expanded][aria-controls$="-accordion-panel"]')).toBeNull();
    expect(screen.getByText('Dr. Chen')).toBeVisible();
    expect(screen.getAllByText("Sarah")[0]).toBeVisible();
  });

  it('POSITIVE: sections in mobile order: At a glance, recipient, medications, doctors, contacts, insurance', async () => {
    mockApi(fullInfo);
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'Insurance' });
    const ids = ['sos-card', 'medications', 'doctors', 'contacts', 'insurance'].map((id) =>
      id === 'sos-card' ? screen.getByTestId('sos-card') : document.getElementById(id)!
    );
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i - 1].compareDocumentPosition(ids[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('POSITIVE: Current medications lists active (cadence + time), as-needed, and stopped (with its stop date)', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    mockEvents = [
      {
        id: 'm1', circle_id: CIRCLE_ID, event_type: 'medication', title: 'Lisinopril',
        medication_name: 'Lisinopril', medication_dosage: '10 mg', scheduled_date: today,
        scheduled_time: '08:00:00', recurrence_rule: 'daily', parent_event_id: null,
      },
      {
        id: 'm2', circle_id: CIRCLE_ID, event_type: 'medication', title: 'Tylenol',
        medication_name: 'Tylenol', medication_dosage: '500 mg', scheduled_date: today,
        scheduled_time: null, recurrence_rule: null, as_needed: true, as_needed_reason: 'pain',
      },
      {
        id: 'm3', circle_id: CIRCLE_ID, event_type: 'medication', title: 'Warfarin',
        medication_name: 'Warfarin', medication_dosage: '5 mg', scheduled_date: today,
        scheduled_time: '20:00:00', recurrence_rule: 'daily', parent_event_id: null,
        discontinued_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      },
    ];
    mockApi(fullInfo);
    renderPage();
    const section = await screen.findByRole('region', { name: 'Current medications' }).catch(() =>
      screen.findByRole('heading', { level: 2, name: 'Current medications' }).then((h) => h.closest('section')!)
    );
    await within(section as HTMLElement).findByText('Lisinopril');
    const rows = within(section as HTMLElement).getAllByTestId('emergency-med-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/Lisinopril.*Daily.*10 mg · 8:00\s?AM/),
      expect.stringMatching(/Tylenol.*As needed · pain.*500 mg/),
      expect.stringMatching(/Warfarin.*Stopped .+5 mg/),
    ]);
    expect(within(section as HTMLElement).getByText('Recent (last 30 days)')).toBeInTheDocument();
  });

  it('NEGATIVE: a viewer gets no Add medication; an empty list reads "No current medications"', async () => {
    mockApi(fullInfo, false);
    renderPage();
    expect(await screen.findByText('No current medications')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add medication' })).toBeNull();
  });

  it('POSITIVE: an editor can add a medication from the section', async () => {
    mockApi(fullInfo, true);
    renderPage();
    expect(await screen.findByText('No current medications')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add medication' })).toBeInTheDocument();
  });

  it('NEGATIVE: medications alone keep a view-only member off the "fully empty" download card', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    mockEvents = [
      {
        id: 'm1', circle_id: CIRCLE_ID, event_type: 'medication', title: 'Lisinopril',
        medication_name: 'Lisinopril', medication_dosage: '10 mg', scheduled_date: today,
        scheduled_time: '08:00:00', recurrence_rule: 'daily', parent_event_id: null,
      },
    ];
    mockApi(null, false);
    renderPage();
    expect(await screen.findByText('Lisinopril')).toBeInTheDocument();
    expect(screen.queryByText('No emergency info yet')).toBeNull();
  });

  it('NEGATIVE: no SOS card when the browser has no verified region (never a guessed number)', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']);
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en');
    try {
      mockApi(fullInfo);
      renderPage();
      expect(await screen.findByRole('heading', { level: 2, name: 'Doctors' })).toBeInTheDocument();
      expect(screen.queryByTestId('sos-card')).toBeNull();
      expect(document.querySelector('a[href^="tel:9"], a[href^="tel:1"]')).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('POSITIVE: the SOS card shows the local number as large, selectable text plus a tel: link', async () => {
    mockApi(fullInfo);
    renderPage();
    const card = await screen.findByTestId('sos-card');
    const number = within(card).getByTestId('sos-number');
    expect(number).toHaveTextContent('Dial 911');
    expect(number.tagName).not.toBe('A');
    expect(number.className).toContain('select-text');
    const dial = within(card).getByRole('link', { name: 'Dial 911' });
    expect(dial).toHaveAttribute('href', 'tel:911');
  });

  it('scopes print styles to this page via a body class', async () => {
    mockApi(fullInfo);
    const { unmount } = renderPage();

    await screen.findByText('Dr. Chen');
    expect(document.body.classList.contains('emergency-print-scope')).toBe(true);

    unmount();
    await waitFor(() =>
      expect(document.body.classList.contains('emergency-print-scope')).toBe(false)
    );
  });

  // ── Per-card MoreMenu (spec §6.6) ────────────────────────────────────────

  it('opens the Edit Doctor modal via the per-card MoreMenu (Edit item)', async () => {
    mockApi(fullInfo, true);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Dr. Patel' }));
    // MoreMenu's items are role="menuitem" (WAI-ARIA menu-button pattern), not role="button".
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit doctor Dr. Patel' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Edit doctor')).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^Name/)).toHaveValue('Dr. Patel');
  });

  it('each doctor/contact/insurance card exposes its own MoreMenu trigger, not a shared one', async () => {
    mockApi(fullInfo, true);
    renderPage();

    // Primary doctor + additional doctor + contact + insurance = 4 distinct
    // triggers, each named after its own item.
    expect(await screen.findByRole('button', { name: 'Actions for Dr. Chen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for Dr. Patel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for Sarah' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for Blue Cross' })).toBeInTheDocument();
  });

  // ── At-a-glance tiles render through the shared IconTile primitive ──────

  it('renders each at-a-glance tile with an IconTile glyph', async () => {
    mockApi(fullInfo);
    renderPage();

    const glance = await screen.findByRole('region', { name: 'At a glance' });
    // IconTile renders a decorative Icon (an inline, aria-hidden svg) ahead of
    // every tile's label/value — no more hand-drawn per-tile <svg> glyphs.
    const tiles = glance.querySelectorAll('svg');
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    for (const svg of tiles) {
      expect(svg).toHaveAttribute('aria-hidden', 'true');
    }
  });

  // ── Print chrome is explicitly marked ─────────────────────────────────────

  it('marks the masthead Export PDF action and per-card MoreMenus with data-print-hide', async () => {
    mockApi(fullInfo, true);
    renderPage();

    // Ctrl+P still prints the fridge sheet (print.css); the export control is
    // chrome and must stay off it, exactly as the old Print button did.
    const exportButtons = await screen.findAllByRole('button', { name: 'Share' });
    expect(exportButtons.length).toBeGreaterThan(0);
    for (const exportButton of exportButtons) {
      expect(exportButton.closest('[data-print-hide]')).not.toBeNull();
    }

    const menuTrigger = screen.getByRole('button', { name: 'Actions for Dr. Patel' });
    expect(menuTrigger.closest('[data-print-hide]')).not.toBeNull();
  });
});
