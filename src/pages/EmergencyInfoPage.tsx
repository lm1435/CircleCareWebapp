import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { AdditionalDoctor, EmergencyContact, EmergencyInfo, InsurancePlan } from '@/api/emergencyInfo';
import {
  ContactCard,
  DoctorCard,
  type DoctorCardProps,
  EditContactModal,
  EditDoctorModal,
  EditInsuranceModal,
  EditMedicalInfoModal,
  GlanceTiles,
  InsuranceCard,
  RecipientHeader,
} from '@/components/emergency';
// Not (yet) re-exported from the barrel above — see EmergencySection.tsx.
import { EmergencyListSection } from '@/components/emergency/EmergencySection';
import { EmergencyMedications } from '@/components/emergency/EmergencyMedications';
import { SosCard } from '@/components/emergency/SosCard';
import { AddEventModal } from '@/components/calendar/AddEventModal';
import { useEmergencyMedications } from '@/hooks/useEmergencyMedications';
import { getEmergencyNumber } from '@/lib/emergencyNumber';
import { synthesizeEmptyEmergencyInfo } from '@/components/emergency/emptyEmergencyInfo';
import {
  buildEmergencyDelete,
  toRequestContacts,
  toRequestPlans,
  upsertWithPrimaryExclusivity,
  useUpdateEmergencyInfo,
  withIfMatch,
  type EmergencyDeleteTarget,
} from '@/hooks/useEmergencyInfo';
import { getEmergencyInfoConflict } from '@/lib/apiErrors';
import {
  Button,
  CHIP_BASE,
  CHIP_UNSELECTED,
  Card,
  ConfirmDialog,
  StartHere,
  Skeleton,
} from '@/components/ui';
import { PageMasthead, type MastheadAction } from '@/components/layout/PageMasthead';
import { HealthTabs } from '@/components/layout/HealthTabs';
import { useCircle } from '@/hooks/useCircle';
import { useAuthStore } from '@/store/authStore';
import { useIsOffline } from '@/hooks/useIsOffline';
import { RecipientDobDialog } from '@/components/emergency/RecipientDobDialog';
import { doctorReportPath } from '@/lib/doctorReport';
import { useCircleMembers } from '@/hooks/useCircleMembers';
import { useCircles } from '@/hooks/useCircles';
import { useEmergencyInfo } from '@/hooks/useEmergencyInfo';
import { useArchiveProvider, useProviders, useUpdateProvider } from '@/hooks/useProviders';
import { isProviderArchivedError } from '@/lib/apiErrors';
import { Analytics } from '@/lib/analytics';
import { useToast } from '@/components/ui';
import '@/styles/print.css';

// PHI page: never log the payload, never attach any of it to analytics.

// Code status / advance directives (`has_dnr`, `advance_directives`,
// `dnr_document_url`) are NOT shown or editable on web (product decision
// 2026-09-29, docs/plans/mobile-web-decisions-2026-09-29.md T1; mobile hides the
// same section). The stored values are kept: every edit modal on this page
// sends a partial PUT that never names those keys, so a save leaves them as-is.

const SKELETON_SECTIONS = [0, 1, 2];

// Section ids double as in-page nav anchors; order mirrors triage priority
// (this page is read under stress). Medical facts (blood type, allergies,
// conditions) live in the always-visible at-a-glance tiles, not a section
// (Round 7 merge — docs/plans/condition-tags.md R7-4).
const SECTIONS = [
  { id: 'medications', key: 'medications' },
  { id: 'doctors', key: 'doctors' },
  { id: 'contacts', key: 'contacts' },
  { id: 'insurance', key: 'insurance' },
] as const;

// Print break-avoidance for one section inside the `.emergency-sections`
// masonry (spec §6.6). Sections are always open, as on mobile (1.4.3: the
// web-only collapsible accordions are gone).
const SECTION_WRAP_CLASS = 'mb-10 break-inside-avoid lg:mt-0';

// Open-modal descriptor. `target` is the doctor target ('primary' | index |
// undefined-for-add) or the array index for contacts/insurance.
type OpenModal =
  | { kind: 'doctor'; target: 'primary' | number | undefined }
  | { kind: 'contact'; index?: number }
  | { kind: 'insurance'; index?: number }
  | { kind: 'medical' }
  | { kind: 'medication' };

// Pending delete descriptor (per-item, confirmed via ConfirmDialog). `base` is the
// emergency-info snapshot the list was rendered from when the user picked Delete:
// the delete is built from IT (array and versions together), never from the live
// cache, so a refetch under the open confirm cannot re-point `index` at another
// entry. See buildEmergencyDelete in hooks/useEmergencyInfo.
//
// `providerId` (notes by doctor): the doctor's stable id when the snapshot carries
// one. A doctor with an id is REMOVED through POST /providers/:id/archive (its
// linked visits keep the link and show "(removed)"); one without (an older
// backend, or a circle with no doctor rows yet) takes the legacy array write.
type PendingDelete = EmergencyDeleteTarget & {
  base: EmergencyInfo | null;
  providerId?: string | null;
};

// One row of the doctors section: the primary doctor (flat fields on
// `EmergencyInfo`, at most one) or an entry from `additional_doctors` (needs
// its array index for edit/delete). Unified so both can share one
// `EmergencyListSection<DoctorRow>` instead of a special-cased primary
// slot outside the generic list.
type DoctorRow =
  | ({ kind: 'primary' } & Pick<
      EmergencyInfo,
      | 'primary_doctor_id'
      | 'primary_doctor_name'
      | 'primary_doctor_specialty'
      | 'primary_doctor_phone'
      | 'primary_doctor_country_code'
      | 'primary_doctor_phone_extension'
      | 'primary_doctor_address'
    >)
  | { kind: 'additional'; index: number; doctor: AdditionalDoctor };

// Conditions render only in the at-a-glance tiles (Round 7 merge), but they
// still count toward "has any data" — a conditions-only circle must get the
// full page, not the fully-empty CTA.
function hasConditions(info: EmergencyInfo): boolean {
  return (info.medical_conditions?.length ?? 0) > 0;
}

/**
 * Everything the at-a-glance tiles can render: conditions, blood type and both
 * allergy lists. This is the "is there anything medical here at all" test, and
 * it must stay in step with GlanceTiles — a fact shown there but missing here
 * is a fact a view-only member never sees.
 */
function hasCriticalInfo(info: EmergencyInfo): boolean {
  return (
    hasConditions(info) ||
    !!info.blood_type ||
    (info.medication_allergies?.length ?? 0) > 0 ||
    (info.allergies?.length ?? 0) > 0
  );
}

function hasDoctors(info: EmergencyInfo): boolean {
  return !!info.primary_doctor_name || (info.additional_doctors?.length ?? 0) > 0;
}

function hasContacts(info: EmergencyInfo): boolean {
  return (info.emergency_contacts?.length ?? 0) > 0;
}

function hasInsurance(info: EmergencyInfo): boolean {
  return (info.insurance_plans?.length ?? 0) > 0;
}

/**
 * Shared masthead (spec §6.6): terracotta section eyebrow, the page title +
 * subtitle, `HealthTabs` (Emergency · Documents, below xl), and — only when
 * the requester can edit AND there is somewhere for the affordance to go
 * (the modals only mount past the loading/error states) — the "Edit medical
 * info" right action.
 */
function EmergencyMasthead({
  title,
  subtitle,
  rightAction,
  secondaryAction,
}: {
  title: string;
  subtitle: string;
  rightAction?: MastheadAction;
  secondaryAction?: MastheadAction;
}): ReactElement {
  const { t } = useTranslation('common');
  return (
    <PageMasthead
      section={t('nav.emergency')}
      tone="terracotta"
      title={title}
      subtitle={subtitle}
      rightAction={rightAction}
      secondaryAction={secondaryAction}
    >
      <HealthTabs />
    </PageMasthead>
  );
}

/**
 * Emergency Info page (plan Stage 4): sectioned layout with in-page nav (desktop only), a
 * Share action that opens the "Report for the doctor" page (docs/plans/unified-doctor-report.md),
 * per-section empty states. When the requester can edit, per-section
 * Add buttons + per-item MoreMenu (Edit/Delete) affordances drive the section
 * edit modals (all backed by the single partial-merge PUT). When the
 * requester cannot edit, the read-only view + download-app CTA is preserved.
 */
export default function EmergencyInfoPage(): ReactElement {
  const { circleId = '' } = useParams<{ circleId: string }>();
  const { t, i18n } = useTranslation(['emergency', 'common']);
  const { data: info, isLoading, isError, refetch } = useEmergencyInfo(circleId);
  const { data: circles } = useCircles();
  // Circle detail carries the recipient's photo, DOB, and conditions — the
  // GET /circles list does NOT. (verified: src/api/circleMembers.ts)
  const { data: circleDetail } = useCircleMembers(circleId);
  const {
    canEdit,
    circle: circleSummary,
    viewOnly,
    readOnly,
    canEditOwnRecipientDetails,
    timezone: careRecipientTimezone,
  } = useCircle(circleId);
  const isOffline = useIsOffline();
  // DATE OF BIRTH PROMPT (owner 2026-11-22): onboarding no longer asks for it, and this page and the care
  // summary are where an EMT identifies the patient by name + DOB. Offered only to whoever may edit the
  // circle (the same rule as Edit circle: the owner, or the care recipient themself (1.4.4, server flag
  // `viewer_can_edit_recipient_details`; PATCH with only recipient_dob), not view-only), only while none is on file. Mobile
  // parity (2026-11-22): never on a LAPSED / read-only circle, never a view-only seat, never offline.
  const currentUserId = useAuthStore((s) => s.user?.id);
  const canEditCircle =
    canEdit &&
    !viewOnly &&
    !readOnly &&
    !isOffline &&
    !!currentUserId &&
    !!circleSummary &&
    (circleSummary.owner_id === currentUserId || canEditOwnRecipientDetails);
  const dobMissing = !!circleDetail && !circleDetail.recipient_dob;
  const offerDob = canEditCircle && dobMissing;
  const [dobDialog, setDobDialog] = useState<'emergency_prompt' | 'export_prompt' | null>(null);
  const [dobNoteOpen, setDobNoteOpen] = useState(false);
  const dobViewedRef = useRef<{ emergency: boolean; export: boolean }>({ emergency: false, export: false });
  useEffect(() => {
    if (!offerDob || dobViewedRef.current.emergency) return;
    dobViewedRef.current.emergency = true;
    Analytics.dobPromptViewed('emergency');
  }, [offerDob]);
  // Current medications (mobile parity, 1.4.3): the care summary's own window and selection.
  const medications = useEmergencyMedications(circleId, careRecipientTimezone);
  // SOS card: the browser's verified local number, or nothing (never a guess). Read once.
  const [emergencyNumber] = useState(getEmergencyNumber);
  const update = useUpdateEmergencyInfo(circleId);
  // Notes by doctor: removing a doctor archives it (its visits keep the link);
  // the active list also carries each doctor's visit count for the card rows.
  const archive = useArchiveProvider(circleId);
  const updateProvider = useUpdateProvider(circleId);
  const { showToast } = useToast();
  // Make primary from the card menu has no modal to close: confirm it the way the web confirms a
  // finished save elsewhere (a success toast; mobile's twin is the success haptic). Failures toast
  // from the mutation hooks themselves, so this runs on success only.
  const primarySaved = { onSuccess: () => showToast(t('common:saved'), 'success') };
  const { providers } = useProviders(circleId);
  const navigate = useNavigate();
  // The Share control opens the unified "Report for the doctor" page (About + Current medications pre-ticked).
  const openReport = (): void => navigate(doctorReportPath(circleId, 'emergency_icon'));

  const [openModal, setOpenModal] = useState<OpenModal | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);

  const recipientName =
    circles?.find((circle) => circle.id === circleId)?.recipient_name ??
    circleDetail?.recipient_name ??
    '';

  // Scope print.css rules to this page only (see src/styles/print.css).
  useEffect(() => {
    document.body.classList.add('emergency-print-scope');
    return () => {
      document.body.classList.remove('emergency-print-scope');
    };
  }, []);

  // Instrumented from day one (the vitals lesson) — ids only, never content.
  useEffect(() => {
    if (circleId) Analytics.emergencyInfoViewed(circleId);
  }, [circleId]);

  const openEditMedical = (): void => setOpenModal({ kind: 'medical' });

  const editMedicalAction: MastheadAction = {
    name: 'create-outline',
    label: t('edit.editMedicalInfo'),
    onClick: openEditMedical,
    offlineKind: 'change',
  };

  // The Share control: opens the report page. (`print.css` still serves Ctrl+P, the fridge sheet, plan
  // decision 8.) No DOB on file and the viewer can add one: ONE non-blocking note first ("Add" /
  // "Export anyway"), the same rule and event as before the report page existed.
  const exportAction: MastheadAction = {
    // "Share", not "Export PDF": it is mobile's label for this exact action (Shell
    // rightIcon="share"). It also has to stay SHORT: at 1024px the page toast sits
    // top-left of <main> (Toast.tsx) and was tuned around this slot
    // (e2e/unhappy/writes/toast-page-gate-overlap.spec.ts, Emergency, tablet).
    name: 'share-outline',
    label: t('careSummary.share'),
    onClick: () => {
      if (!offerDob) {
        openReport();
        return;
      }
      if (!dobViewedRef.current.export) {
        dobViewedRef.current.export = true;
        Analytics.dobPromptViewed('export');
      }
      setDobNoteOpen(true);
    },
  };

  // Freeze what the user is looking at the moment they pick Delete (`info` is the
  // data this render's list was built from).
  const askDelete = (target: EmergencyDeleteTarget, providerId?: string | null): void =>
    setPendingDelete({ ...target, base: info ?? null, providerId: providerId ?? null });

  const confirmDelete = (): void => {
    if (!pendingDelete) return;
    const onSuccess = () => setPendingDelete(null);
    // A doctor with a stable id is archived by id: no array position to go stale,
    // no version race (the per-item endpoint is last-write-wins per field set).
    if (pendingDelete.providerId) {
      archive.mutate({ providerId: pendingDelete.providerId, wasPrimary: pendingDelete.kind === 'doctor-primary' }, {
        onSuccess,
        // Already removed by someone else: the hook reloaded the lists, so drop
        // the confirm. Any other failure keeps it open for a retry.
        onError: (err) => {
          if (isProviderArchivedError(err)) setPendingDelete(null);
        },
      });
      return;
    }
    // PK5: a 409 means the section changed under us; the hook toasts + reloads,
    // so drop the stale confirm (the list behind it now shows the latest).
    const cbs = {
      onSuccess,
      onError: (err: unknown) => {
        if (getEmergencyInfoConflict(err)) setPendingDelete(null);
      },
    };
    update.mutate(buildEmergencyDelete(pendingDelete.base, pendingDelete), cbs);
  };

  // "Make primary" from the card menu: the same writes the edit modals make on save (single-primary
  // exclusivity over the list the card was rendered from, with its versions), or the per-doctor
  // PATCH, which demotes the current primary server-side.
  const makeContactPrimary = (index: number): void => {
    const list = info?.emergency_contacts ?? [];
    const contact = list[index];
    if (!contact) return;
    const next = upsertWithPrimaryExclusivity(list, { ...contact, is_primary: true }, index);
    update.mutate(withIfMatch(info, { emergency_contacts: toRequestContacts(next) }), primarySaved);
  };
  const makeInsurancePrimary = (index: number): void => {
    const list = info?.insurance_plans ?? [];
    const plan = list[index];
    if (!plan) return;
    const next = upsertWithPrimaryExclusivity(list, { ...plan, is_primary: true }, index);
    update.mutate(withIfMatch(info, { insurance_plans: toRequestPlans(next) }), primarySaved);
  };
  const makeDoctorPrimary = (providerId: string): void =>
    updateProvider.mutate({ providerId, data: { is_primary: true } }, primarySaved);

  const deleteCopy: Record<PendingDelete['kind'], { title: string; message: string }> = {
    'doctor-primary': {
      title: t('edit.doctor.removePrimaryTitle'),
      message: t('edit.doctor.removePrimaryMessage'),
    },
    doctor: { title: t('edit.doctor.removeTitle'), message: t('edit.doctor.removeMessage') },
    contact: { title: t('edit.contact.removeTitle'), message: t('edit.contact.removeMessage') },
    insurance: {
      title: t('edit.insurance.removeTitle'),
      message: t('edit.insurance.removeMessage'),
    },
  };

  if (isLoading) {
    return (
      <section className="mx-auto max-w-5xl pb-10">
        <EmergencyMasthead title={t('title')} subtitle={t('subtitle')} />
        <div role="status" aria-live="polite" className="mt-6 px-5">
          <span className="sr-only">{t('loadingLabel')}</span>
          <div className="grid gap-4">
            {SKELETON_SECTIONS.map((section) => (
              <Card key={section} padding="lg">
                <Skeleton className="h-5 w-1/3 max-w-48" />
                <Skeleton className="mt-3 h-4 w-2/3 max-w-80" />
                <Skeleton className="mt-2 h-4 w-1/2 max-w-64" />
              </Card>
            ))}
          </div>
        </div>
      </section>
    );
  }

  if (isError) {
    return (
      <section className="mx-auto max-w-5xl pb-10">
        <EmergencyMasthead title={t('title')} subtitle={t('subtitle')} />
        <div className="px-5">
          <Card padding="lg" className="mt-6 text-center">
            <p className="m-0 font-medium text-ink">{t('errorTitle')}</p>
            <Button variant="ghost" className="mt-4" onClick={() => void refetch()}>
              {t('retry')}
            </Button>
          </Card>
        </div>
      </section>
    );
  }

  // Reached only once the GET has settled successfully (isLoading/isError both
  // returned above), so `info` being null here means "settled, no row yet" —
  // synthesize a blank record for the modals rather than passing null through.
  const infoForModals = info ?? synthesizeEmptyEmergencyInfo(circleId);

  // Medications count as data (a view-only member must see them, never the download card), and
  // while their read is still in flight the page is NOT called empty (no card swapped under them).
  const hasMedications =
    medications.isLoading ||
    medications.active.length + medications.asNeeded.length + medications.recent.length +
      medications.stopped.length >
      0;
  const sectionHasData: Record<(typeof SECTIONS)[number]['key'], boolean> = info
    ? {
        medications: hasMedications,
        doctors: hasDoctors(info),
        contacts: hasContacts(info),
        insurance: hasInsurance(info),
      }
    : { medications: hasMedications, doctors: false, contacts: false, insurance: false };


  // Items + renderItem for the three list sections' shared
  // `EmergencyListSection`. The primary doctor is prepended as its own
  // `DoctorRow` so it renders through the same list as `additional_doctors`.
  const doctorItems: DoctorRow[] = [
    ...(info?.primary_doctor_name
      ? [
          {
            kind: 'primary' as const,
            primary_doctor_id: info.primary_doctor_id,
            primary_doctor_name: info.primary_doctor_name,
            primary_doctor_specialty: info.primary_doctor_specialty,
            primary_doctor_phone: info.primary_doctor_phone,
            primary_doctor_country_code: info.primary_doctor_country_code,
            primary_doctor_phone_extension: info.primary_doctor_phone_extension,
            primary_doctor_address: info.primary_doctor_address,
          },
        ]
      : []),
    ...(info?.additional_doctors ?? []).map(
      (doctor, index): DoctorRow => ({ kind: 'additional', index, doctor })
    ),
  ];
  // "Visits & notes · N": the stable id comes from the emergency-info projection,
  // the count from GET /providers (hidden at 0, and while that read is pending).
  const visitsFor = (id: string | null | undefined): DoctorCardProps['visits'] =>
    id
      ? {
          to: `/circles/${circleId}/providers/${encodeURIComponent(id)}`,
          count: providers.find((p) => p.id === id)?.visit_count ?? 0,
        }
      : undefined;
  const renderDoctorRow = (row: DoctorRow): ReactNode =>
    row.kind === 'primary' ? (
      <DoctorCard
        name={row.primary_doctor_name as string}
        specialty={row.primary_doctor_specialty}
        phone={row.primary_doctor_phone}
        countryCode={row.primary_doctor_country_code}
        extension={row.primary_doctor_phone_extension}
        address={row.primary_doctor_address}
        isPrimary
        visits={visitsFor(row.primary_doctor_id)}
        onEdit={canEdit ? () => setOpenModal({ kind: 'doctor', target: 'primary' }) : undefined}
        onDelete={
          canEdit
            ? () => askDelete({ kind: 'doctor-primary' }, row.primary_doctor_id)
            : undefined
        }
      />
    ) : (
      <DoctorCard
        name={row.doctor.name}
        specialty={row.doctor.specialty}
        phone={row.doctor.phone}
        countryCode={row.doctor.country_code}
        extension={row.doctor.phone_extension}
        address={row.doctor.address}
        visits={visitsFor(row.doctor.id)}
        onEdit={canEdit ? () => setOpenModal({ kind: 'doctor', target: row.index }) : undefined}
        onDelete={
          canEdit ? () => askDelete({ kind: 'doctor', index: row.index }, row.doctor.id) : undefined
        }
        onMakePrimary={
          canEdit && row.doctor.id
            ? () => makeDoctorPrimary(row.doctor.id as string)
            : undefined
        }
      />
    );

  const contactItems: EmergencyContact[] = info?.emergency_contacts ?? [];
  const renderContactRow = (contact: EmergencyContact, index: number): ReactNode => (
    <ContactCard
      name={contact.name}
      relationship={contact.relationship}
      phone={contact.phone}
      countryCode={contact.country_code}
      isPrimary={contact.is_primary}
      onEdit={canEdit ? () => setOpenModal({ kind: 'contact', index }) : undefined}
      onDelete={canEdit ? () => askDelete({ kind: 'contact', index }) : undefined}
      onMakePrimary={
        canEdit && !contact.is_primary ? () => makeContactPrimary(index) : undefined
      }
    />
  );

  const insuranceItems: InsurancePlan[] = info?.insurance_plans ?? [];
  const renderInsuranceRow = (plan: InsurancePlan, index: number): ReactNode => (
    <InsuranceCard
      plan={plan}
      onEdit={canEdit ? () => setOpenModal({ kind: 'insurance', index }) : undefined}
      onDelete={canEdit ? () => askDelete({ kind: 'insurance', index }) : undefined}
      onMakePrimary={
        canEdit && !plan.is_primary ? () => makeInsurancePrimary(index) : undefined
      }
    />
  );

  // BLOOD TYPE AND ALLERGIES COUNT AS DATA. They render in the at-a-glance tiles
  // (GlanceTiles) rather than in SECTIONS, so neither `sectionHasData` nor
  // `hasConditions` can see them. Leaving them out classified a circle that
  // holds only an allergy list as "fully empty" — and the branch below then
  // showed a VIEW-ONLY member the download CTA instead of "Penicillin". Editors
  // never saw it, because `&& !canEdit` falls through for them.
  const isFullyEmpty =
    (!info || !hasCriticalInfo(info)) &&
    SECTIONS.every((section) => !sectionHasData[section.key]);

  // Fully-empty AND can't edit: one clear card with the download CTA. (When the
  // user CAN edit, fall through to the sectioned view so the Add buttons show.)
  if (isFullyEmpty && !canEdit) {
    return (
      <section className="mx-auto max-w-5xl pb-10">
        <EmergencyMasthead title={t('title')} subtitle={t('subtitle')} />
        <div className="px-5">
          {/* 1.4.6: the shared Start here block (view-only wording, no button). The "Download the app"
              card text is gone: the read-only notice on a filled page already says it. */}
          <div className="mt-6">
            <StartHere
              testId="emergency-start-here"
              surface="emergency"
              title={t('common:startHere.emergency.title')}
              body={t('common:startHere.emergency.body')}
              viewOnlyBody={t('common:startHere.emergency.viewBody')}
              viewOnly
              examples={[{ title: t('common:startHere.emergency.exTitle'), meta: t('common:startHere.emergency.exMeta'), tone: 'terracotta' }]}
            />
          </div>
        </div>
      </section>
    );
  }

  const generatedDate = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(
    new Date()
  );

  return (
    <section className="mx-auto max-w-5xl pb-10">
      {/* Print-only header: whose info this is + when the sheet was generated. */}
      <div className="print-only print-header">
        <p className="text-lg font-semibold">{t('printHeading')}</p>
        {recipientName && <p>{t('preparedFor', { name: recipientName })}</p>}
        <p>{t('printedOn', { date: generatedDate })}</p>
      </div>

      <EmergencyMasthead
        title={t('title')}
        subtitle={t('subtitle')}
        rightAction={canEdit ? (isFullyEmpty ? { ...editMedicalAction, variant: 'outline' } : editMedicalAction) : exportAction}
        // Share rides beside Edit in the masthead's own action row.
        // Without edit rights it IS the right action, so nothing doubles up.
        // The masthead marks both slots `data-print-hide` (spec §6.6), so
        // Ctrl+P still hides the control on the fridge sheet.
        secondaryAction={canEdit ? exportAction : undefined}
      />

      <div className="px-5">
        {/* Section jump links as pills — the same hairline chip the filter rows
            use, not secondary buttons, so the row reads as navigation rather
            than five commands. DESKTOP ONLY (xl, where the sidebar is): on a phone the row of pills
            read as action buttons beside the Share control (owner 2026-11-30). */}
        <nav aria-label={t('onThisPage')} className="no-print mt-4 hidden xl:block" data-testid="emergency-jump-nav">
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  className={`${CHIP_BASE} ${CHIP_UNSELECTED} no-underline`}
                >
                  {t(`sections.${section.key}`)}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        {isFullyEmpty && canEdit && (
          <div className="no-print mt-6">
            <StartHere
              testId="emergency-start-here"
              surface="emergency"
              title={t('common:startHere.emergency.title')}
              body={t('common:startHere.emergency.body')}
              viewOnlyBody={t('common:startHere.emergency.viewBody')}
              examples={[{ title: t('common:startHere.emergency.exTitle'), meta: t('common:startHere.emergency.exMeta'), tone: 'terracotta' }]}
              cta={{
                label: t('common:startHere.emergency.cta'),
                testId: 'emergency-empty-add-contact',
                onClick: () => setOpenModal({ kind: 'contact' }),
              }}
            />
          </div>
        )}

        {/* Read-only notice only when the requester can't edit. */}
        {!canEdit && (
          <Card
            padding="lg"
            className="no-print mt-6 flex flex-wrap items-baseline gap-x-2 gap-y-1 bg-bg-2"
          >
            <p className="m-0 text-sm font-medium text-ink">{t('readOnlyNotice')}</p>
            <p className="m-0 text-sm text-ink-3">
              {t('downloadToEdit')}{' '}
              <a
                href="https://circlecare.app"
                className="font-medium text-moss-deep underline underline-offset-2 hover:text-ink"
              >
                {t('downloadCta')}
              </a>
            </p>
          </Card>
        )}

        <div className="emergency-content mt-8 flex flex-col gap-10">
          {/* SOS card first, as on mobile (only when the browser's region has a verified number;
              never a guess). Off the printed fridge sheet, which is unchanged. */}
          {emergencyNumber ? (
            <div className="no-print">
              <SosCard number={emergencyNumber} />
            </div>
          ) : null}

          {/* At-a-glance tiles absorb the former Medical Information section
              (Round 7 merge). The Edit affordance now lives in the masthead's
              right action, which keeps the add path reachable even when
              nothing medical is recorded yet (tiles absent). Mobile order: At a
              glance, then the care recipient. */}
          {info && <GlanceTiles info={info} />}

          {circleDetail && (
            <RecipientHeader
              name={recipientName}
              photoUrl={circleDetail.recipient_photo_url}
              colorKey={circleDetail.recipient_avatar_color ?? null}
              dob={circleDetail.recipient_dob}
              onAddDob={offerDob ? () => setDobDialog('emergency_prompt') : undefined}
            />
          )}

          {/* Every section is always open, as on mobile (1.4.3: the web-only collapsible
              accordions and Expand / Collapse all are gone). Mobile order: Current medications,
              Doctors, Emergency contacts, Insurance. */}
          <div className="emergency-sections lg:columns-2 lg:gap-x-8">
            <div className={SECTION_WRAP_CLASS}>
              {careRecipientTimezone !== null ? (
                <EmergencyMedications
                  meds={medications}
                  timezone={careRecipientTimezone}
                  canEdit={canEdit}
                  onAdd={() => setOpenModal({ kind: 'medication' })}
                />
              ) : null}
            </div>

            <div className={SECTION_WRAP_CLASS}>
              <EmergencyListSection
                id="doctors"
                title={t('sections.doctors')}
                items={doctorItems}
                renderItem={renderDoctorRow}
                canEdit={canEdit}
                onAdd={() => setOpenModal({ kind: 'doctor', target: undefined })}
                addLabel={t('edit.addDoctor')}
                emptyMessage={t('common:startHere.emergency.sectionDoctors')}
              />
            </div>

            <div className={SECTION_WRAP_CLASS}>
              <EmergencyListSection
                id="contacts"
                title={t('sections.contacts')}
                items={contactItems}
                renderItem={renderContactRow}
                canEdit={canEdit}
                onAdd={() => setOpenModal({ kind: 'contact' })}
                addLabel={t('edit.addContact')}
                emptyMessage={t('common:startHere.emergency.sectionContacts')}
              />
            </div>

            <div className={SECTION_WRAP_CLASS}>
              <EmergencyListSection
                id="insurance"
                title={t('sections.insurance')}
                items={insuranceItems}
                renderItem={renderInsuranceRow}
                canEdit={canEdit}
                onAdd={() => setOpenModal({ kind: 'insurance' })}
                addLabel={t('edit.addInsurance')}
                emptyMessage={t('common:startHere.emergency.sectionInsurance')}
              />
            </div>
          </div>
        </div>
      </div>

      {/* ── Section edit modals (gated on canEdit at the call sites). ── */}
      {openModal?.kind === 'medication' && (
        // The add-medication form, over Emergency info (mobile navigates to AddEvent and back).
        <AddEventModal
          circleId={circleId}
          initialType="medication"
          onClose={() => setOpenModal(null)}
        />
      )}
      {openModal?.kind === 'medical' && (
        <EditMedicalInfoModal
          circleId={circleId}
          info={infoForModals}
          onClose={() => setOpenModal(null)}
        />
      )}
      {openModal?.kind === 'doctor' && (
        <EditDoctorModal
          circleId={circleId}
          info={infoForModals}
          target={openModal.target}
          onClose={() => setOpenModal(null)}
        />
      )}
      {openModal?.kind === 'contact' && (
        <EditContactModal
          circleId={circleId}
          info={infoForModals}
          index={openModal.index}
          onClose={() => setOpenModal(null)}
        />
      )}
      {openModal?.kind === 'insurance' && (
        <EditInsuranceModal
          circleId={circleId}
          info={infoForModals}
          index={openModal.index}
          onClose={() => setOpenModal(null)}
        />
      )}

      {/* ── Report without a DOB (owner 2026-11-22): one note, never a block. ── */}
      {dobNoteOpen && (
        <ConfirmDialog
          title={t('dobPrompt.missing')}
          message={t('dobPrompt.missingBody', {
            name: recipientName || circleSummary?.name || '',
          })}
          confirmLabel={t('dobPrompt.add')}
          cancelLabel={t('dobPrompt.exportAnyway')}
          // The x only closes (onDismiss): it must not be announced as "Export anyway", which exports.
          closeLabel={t('common:close')}
          cornerClose
          onConfirm={() => {
            setDobNoteOpen(false);
            setDobDialog('export_prompt');
          }}
          onCancel={() => {
            setDobNoteOpen(false);
            openReport();
          }}
          // Closed with x / Escape: nothing exported, nothing written.
          onDismiss={() => setDobNoteOpen(false)}
        />
      )}

      {/* ── Add date of birth: the Edit circle field and save, from here. ── */}
      {dobDialog && (
        <RecipientDobDialog
          circleId={circleId}
          surface={dobDialog}
          onSaved={() => {
            const fromExport = dobDialog === 'export_prompt';
            setDobDialog(null);
            // "Add" from the export note continues to the export once the DOB is saved.
            if (fromExport) openReport();
          }}
          onCancel={() => {
            const fromExport = dobDialog === 'export_prompt';
            setDobDialog(null);
            // Never a block: backing out of the picker still continues to the export.
            if (fromExport) openReport();
          }}
        />
      )}

      {/* ── Per-item delete confirmation. ── */}
      {pendingDelete && (
        <ConfirmDialog
          offlineKind="change"
          title={deleteCopy[pendingDelete.kind].title}
          message={deleteCopy[pendingDelete.kind].message}
          confirmLabel={t('edit.delete')}
          cancelLabel={t('edit.cancel')}
          destructive
          confirmDisabled={update.isPending || archive.isPending}
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </section>
  );
}
