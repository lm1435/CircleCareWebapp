import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useSessionDraft } from '@/hooks/useSessionDraft';
import { useDiscardChangesGuard } from '@/hooks/useDiscardChangesGuard';
import type { AdditionalDoctor, EmergencyInfo } from '@/api/emergencyInfo';
import {
  appendItem,
  relocateIndex,
  replaceAtIndex,
  useEmergencyEditSeed,
  useUpdateEmergencyInfo,
  withIfMatch,
  type UpdateEmergencyInfoRequest,
} from '@/hooks/useEmergencyInfo';
import { getEmergencyInfoConflict, isProviderArchivedError } from '@/lib/apiErrors';
import type { Provider } from '@/api/providers';
import { useCreateProvider, useUpdateProvider } from '@/hooks/useProviders';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { SPECIALTY_KEYS } from '@/lib/quickPicks';
import { extensionToSave, initialPhoneValue, sanitizeExtension } from '@/lib/phone';
import { DOCTOR_DRAFT_FIELDS, emergencyEntryDraftId } from '@/lib/emergencyDraftKey';
import { Button, ChipSelect, Modal, TextArea, TextField } from '@/components/ui';
import { ExtensionField } from './ExtensionField';
import { PhoneField, type PhoneFieldHandle } from './PhoneField';

export interface EditDoctorModalProps {
  circleId: string;
  info: EmergencyInfo | null;
  /**
   * - `'primary'` → edit the flat primary_doctor_* fields.
   * - a number → edit additional_doctors[index].
   * - `undefined` → add a new additional doctor.
   */
  target: 'primary' | number | undefined;
  onClose: () => void;
  /**
   * An ADD or EDIT saved through /providers: called with the saved doctor, just
   * before the modal closes. The appointment form uses it to select the doctor
   * it just added. Not called on the legacy array path (no doctor comes back).
   */
  onSaved?: (provider: Provider) => void;
}

const EMPTY_DOCTOR: AdditionalDoctor = { name: '' };

/**
 * Add/edit a doctor. The PRIMARY doctor lives in flat primary_doctor_* fields
 * (no array, no primary flag); ADDITIONAL doctors are a read-modify-write array.
 * Mirrors mobile EditDoctorScreen.
 */
type EditDoctorModalPropsLoaded = Omit<EditDoctorModalProps, 'info'> & {
  info: EmergencyInfo;
  /** PK5: the save was refused 409; the wrapper re-seeds this form from the server. */
  onConflict: () => void;
};

function EditDoctorModalForm({
  circleId,
  info,
  target,
  onClose,
  onConflict,
  onSaved,
}: EditDoctorModalPropsLoaded): ReactElement {
  const { t } = useTranslation('emergency');
  // Doctors are written through /providers (notes by doctor): create / patch by
  // the stable id. `update` (the legacy full-array PUT with PK5 conflict handling)
  // remains ONLY for an edit of a doctor the snapshot carries no id for (an older
  // backend, or a circle whose doctors were never projected from care_providers).
  const update = useUpdateEmergencyInfo(circleId);
  const createDoctor = useCreateProvider(circleId);
  const patchDoctor = useUpdateProvider(circleId);
  // THE SYNCHRONOUS DOUBLE-SUBMIT GUARD. `update.isPending` drives `loading` on
  // the footer button, but that is React Query state committed a render AFTER
  // the submit that started the request — and implicit form submission (Enter
  // in a field) never consults the button at all, so two submits in the SAME
  // tick both fire. The payload is recomputed from the same state, so today's
  // second PUT is idempotent; what it costs is a wasted write against a
  // premium-gated, rate-limited route and a second activity-feed entry for one
  // edit. "Idempotent" is a property of this payload, not of the form.
  // `isPending` first, then the ref (`useSubmitGuard`); released in
  // `onSettled`, since `mutate` returns immediately.
  const submitGuard = useSubmitGuard();
  const phoneRef = useRef<PhoneFieldHandle>(null);

  const isPrimary = target === 'primary';
  const editIndex = typeof target === 'number' ? target : undefined;
  // The id of the doctor being edited, from the snapshot the editor opened with.
  const providerId: string | null = isPrimary
    ? (info?.primary_doctor_id ?? null)
    : editIndex !== undefined
      ? (info?.additional_doctors?.[editIndex]?.id ?? null)
      : null;
  const saving = update.isPending || createDoctor.isPending || patchDoctor.isPending;

  const initial: AdditionalDoctor = isPrimary
    ? {
        name: info?.primary_doctor_name ?? '',
        specialty: info?.primary_doctor_specialty ?? '',
        phone: info?.primary_doctor_phone ?? '',
        country_code: info?.primary_doctor_country_code ?? '',
        phone_extension: info?.primary_doctor_phone_extension ?? '',
        address: info?.primary_doctor_address ?? '',
      }
    : editIndex !== undefined
      ? (info?.additional_doctors?.[editIndex] ?? EMPTY_DOCTOR)
      : EMPTY_DOCTOR;

  const [name, setName] = useState(initial.name ?? '');
  const [specialty, setSpecialty] = useState(initial.specialty ?? '');
  // `phone` + `country_code` travel together: seeded (and normalized when the
  // country is knowable) from the record, re-emitted as a pair by PhoneField.
  const [phoneValue, setPhoneValue] = useState(() =>
    initialPhoneValue(initial.phone, initial.country_code)
  );
  // Digits only. Empty when the backend predates the field (key absent).
  const [extension, setExtension] = useState(sanitizeExtension(initial.phone_extension ?? ''));
  const [address, setAddress] = useState(initial.address ?? '');
  const [nameError, setNameError] = useState<string | undefined>(undefined);

  // PK9: survives a forced sign-out (sessionStorage, same user, 30 min); only
  // saved when the form differs from what it opened with.
  //
  // KEYED BY THE DOCTOR, NOT ITS INDEX: another member deleting an earlier doctor
  // while the draft is parked would otherwise hand it to whoever took the slot
  // (see EditContactModal). The primary doctor is flat fields, not a list entry.
  const draftId = isPrimary
    ? 'primary'
    : emergencyEntryDraftId(info?.additional_doctors, editIndex, DOCTOR_DRAFT_FIELDS);
  const doctorSnapshot = { name, specialty, phoneValue, extension, address };
  const doctorBaseline = useRef(JSON.stringify(doctorSnapshot));
  // Same baseline the draft compares to: an untouched form is never dirty, a
  // restored draft that differs from the record is.
  const dirty = JSON.stringify(doctorSnapshot) !== doctorBaseline.current;
  const discardGuard = useDiscardChangesGuard(dirty, onClose);
  useSessionDraft<typeof doctorSnapshot>(
    draftId ? `emergency:doctor:${circleId}:${draftId}` : null,
    () => (JSON.stringify(doctorSnapshot) === doctorBaseline.current ? null : doctorSnapshot),
    (d) => {
      setName(d.name);
      setSpecialty(d.specialty);
      setPhoneValue(d.phoneValue);
      // Drafts saved before the field existed have no `extension`.
      setExtension(sanitizeExtension(d.extension ?? ''));
      setAddress(d.address);
    }
  );

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!name.trim()) {
      setNameError(t('edit.doctor.nameRequired'));
      document.getElementById('doctor-name')?.focus();
      return;
    }

    // THE PHONE SAVE GATE (owner decision: an invalid number must not be
    // stored). The field owns the verdict and the feedback: inline error,
    // focus, scrolled into view. Before the claim, like every validity gate.
    if (phoneRef.current && !phoneRef.current.validateForSave()) return;

    // Claimed AFTER the validity gate, so a claim is never taken (and then
    // abandoned) on a submit that was going to bail out anyway.
    if (saving || !submitGuard.claim()) return;

    const phone = phoneValue.phone.trim();
    const countryCode = phone ? phoneValue.countryCode : null;
    // ALWAYS sent (digits or null): an absent key tells the server "old app, keep
    // what is stored", which would resurrect an extension the user just cleared.
    const phoneExtension = extensionToSave(extension, phone);

    // Every field is named (null clears), so an edit that empties a field really
    // clears it.
    const fields = {
      name: name.trim(),
      specialty: specialty.trim() || null,
      phone: phone || null,
      country_code: countryCode,
      phone_extension: phoneExtension,
      address: address.trim() || null,
    };

    // One try/finally releases the guard on every outcome (success, a refused
    // write, a thrown request), in the same handler that claimed it.
    try {
      if (editIndex === undefined && !isPrimary) {
        // ADD -> POST /providers (the new doctor is an additional one).
        const { provider } = await createDoctor.mutateAsync({ ...fields, is_primary: false });
        onSaved?.(provider);
        discardGuard.closeAfterSave();
        return;
      }
      if (providerId) {
        // EDIT of a doctor with a stable id -> PATCH /providers/:id.
        const { provider } = await patchDoctor.mutateAsync({ providerId, data: fields });
        onSaved?.(provider);
        discardGuard.closeAfterSave();
        return;
      }

      // LEGACY: an edit of a doctor the snapshot carries no id for.
      let partial: UpdateEmergencyInfoRequest;
      if (isPrimary) {
        partial = {
          primary_doctor_name: fields.name,
          primary_doctor_specialty: fields.specialty,
          primary_doctor_phone: fields.phone,
          primary_doctor_country_code: fields.country_code,
          primary_doctor_phone_extension: fields.phone_extension,
          primary_doctor_address: fields.address,
        };
      } else {
        // Every field is named explicitly — this rebuild used to omit
        // `country_code`, so editing a +52 doctor (even a rename) silently
        // turned it into a US number.
        const doctor: AdditionalDoctor = { ...fields };
        const current = info?.additional_doctors ?? [];
        const next =
          editIndex !== undefined
            ? replaceAtIndex(current, editIndex, doctor)
            : appendItem(current, doctor);
        partial = { additional_doctors: next };
      }
      // Saved: close WITHOUT the discard prompt (the form still differs from its
      // baseline — by exactly what was just saved).
      await update.mutateAsync(withIfMatch(info, partial));
      discardGuard.closeAfterSave();
    } catch (err) {
      // The hooks already toasted and reloaded; only the follow-up is decided here.
      if (getEmergencyInfoConflict(err)) onConflict();
      // Removed by someone else while this was open: nothing left to edit.
      else if (isProviderArchivedError(err)) onClose();
    } finally {
      submitGuard.release();
    }
  };

  const title = isPrimary
    ? t('edit.doctor.primaryTitle')
    : editIndex !== undefined
      ? t('edit.doctor.editTitle')
      : t('edit.doctor.addTitle');

  return (
    <>
      <Modal
        title={title}
        // lg, not the md default: the phone row needs a ~17.5rem country column
        // beside the number (see PhoneField).
        size="lg"
        onClose={discardGuard.requestClose}
        closeLabel={t('edit.close')}
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={discardGuard.requestClose} disabled={saving}>
              {t('edit.cancel')}
            </Button>
            <Button type="submit" offlineKind="save" form="edit-doctor-form" variant="primary" loading={saving}>
              {t('edit.saveDoctor')}
            </Button>
          </div>
        }
      >
        <form id="edit-doctor-form" onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
          <TextField
            id="doctor-name"
            label={t('edit.doctor.name')}
            required
            value={name}
            maxLength={100}
            error={nameError}
            placeholder={t('edit.doctor.namePlaceholder')}
            onChange={(e) => {
              setName(e.target.value);
              if (nameError) setNameError(undefined);
            }}
          />
          <TextField
            id="doctor-specialty"
            label={t('edit.doctor.specialty')}
            value={specialty}
            maxLength={100}
            placeholder={t('edit.doctor.specialtyPlaceholder')}
            onChange={(e) => setSpecialty(e.target.value)}
          />
          {/* Quick-fill: chips fill the specialty field above; the field stays
              the source of truth (custom specialties remain possible). Selected
              = field matches the chip case-insensitively (QP3). */}
          <ChipSelect
            id="doctor-specialty-suggestions"
            label={t('specialties.label')}
            options={SPECIALTY_KEYS.map((key) => t(key))}
            value={specialty}
            // Quick-fill row (text field stays the source of truth) — re-tapping
            // the selected chip must not silently clear the field (WA7).
            allowDeselect={false}
            onChange={(next) => setSpecialty(next ?? '')}
          />
          <PhoneField
            ref={phoneRef}
            id="doctor-phone"
            label={t('edit.doctor.phone')}
            value={phoneValue.phone}
            countryCode={phoneValue.countryCode}
            onChange={(phone, countryCode) => setPhoneValue({ phone, countryCode })}
          />
          <ExtensionField
            id="doctor-phone-extension"
            value={extension}
            onChange={setExtension}
            hasPhone={phoneValue.phone.trim() !== ''}
          />
          <TextArea
            id="doctor-address"
            label={t('edit.doctor.address')}
            value={address}
            rows={2}
            maxLength={1000}
            placeholder={t('edit.doctor.addressPlaceholder')}
            onChange={(e) => setAddress(e.target.value)}
          />
        </form>
      </Modal>
      {discardGuard.prompt}
    </>
  );
}

/**
 * Null guard. Self-defence, not redundancy: this form's save is a
 * read-modify-write over `info`, so an unloaded record would write defaults
 * over real data — the exact failure the mobile emergency editors shipped with
 * (a one-element array replacing the saved list; blank allergies; DNR reset).
 * Today EmergencyInfoPage gates on isLoading/isError so `info` is always
 * present; this keeps that true if the modal is ever opened from somewhere else.
 *
 * It is a WRAPPER rather than an early return inside the form because the form
 * seeds its `useState` from `info` at mount. Returning null in place would keep
 * the component mounted with defaults already captured, so a late-arriving
 * `info` would render a blank form over a real record — trading a bad save for
 * a bad form. Mounting the form only once `info` exists avoids both.
 */
export function EditDoctorModal(props: EditDoctorModalProps): ReactElement | null {
  const seed = useEmergencyEditSeed(props.circleId, props.info);
  const [target, setTarget] = useState(props.target);
  if (!seed.info) return null;
  const onConflict = (): void => {
    // Editing an ADDITIONAL doctor: find it again in the fresh list; if the other
    // caregiver removed or rewrote it there is nothing left to edit: close.
    if (typeof target === 'number') {
      const fresh = seed.latest();
      const original = seed.info?.additional_doctors?.[target];
      const at = relocateIndex(
        fresh?.additional_doctors,
        original,
        target,
        (a, b) => a.name === b.name
      );
      if (at < 0) {
        props.onClose();
        return;
      }
      setTarget(at);
    }
    seed.reseed();
  };
  return (
    <EditDoctorModalForm
      key={seed.epoch}
      {...props}
      info={seed.info}
      target={target}
      onConflict={onConflict}
    />
  );
}
