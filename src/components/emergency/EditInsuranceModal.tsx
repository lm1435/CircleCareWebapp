import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useSessionDraft } from '@/hooks/useSessionDraft';
import { useDiscardChangesGuard } from '@/hooks/useDiscardChangesGuard';
import type { EmergencyInfo, InsurancePlan } from '@/api/emergencyInfo';
import {
  relocateIndex,
  toRequestPlans,
  upsertWithPrimaryExclusivity,
  useEmergencyEditSeed,
  useUpdateEmergencyInfo,
  withIfMatch,
} from '@/hooks/useEmergencyInfo';
import { getEmergencyInfoConflict } from '@/lib/apiErrors';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { extensionToSave, initialPhoneValue, sanitizeExtension } from '@/lib/phone';
import { INSURANCE_DRAFT_FIELDS, emergencyEntryDraftId } from '@/lib/emergencyDraftKey';
import { Button, Modal, TextField, Toggle } from '@/components/ui';
import { ExtensionField } from './ExtensionField';
import { PhoneField, type PhoneFieldHandle } from './PhoneField';

export interface EditInsuranceModalProps {
  circleId: string;
  info: EmergencyInfo | null;
  /** Index of the plan to edit, or undefined to add a new one. */
  index?: number;
  onClose: () => void;
}

const EMPTY_PLAN: InsurancePlan = { carrier: '' };

/**
 * Add/edit an insurance plan. Plans are a read-modify-write array with
 * single-primary exclusivity. Web entry is manual only (no card scan); any
 * existing OCR rx_* fields round-trip untouched. Mirrors mobile
 * EditInsuranceScreen.
 */
type EditInsuranceModalPropsLoaded = Omit<EditInsuranceModalProps, 'info'> & {
  info: EmergencyInfo;
  /** PK5: the save was refused 409; the wrapper re-seeds this form from the server. */
  onConflict: () => void;
};

function EditInsuranceModalForm({
  circleId,
  info,
  index,
  onClose,
  onConflict,
}: EditInsuranceModalPropsLoaded): ReactElement {
  const { t } = useTranslation('emergency');
  const update = useUpdateEmergencyInfo(circleId);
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

  const existing =
    index !== undefined ? (info?.insurance_plans?.[index] ?? EMPTY_PLAN) : EMPTY_PLAN;

  const [label, setLabel] = useState(existing.label ?? '');
  const [carrier, setCarrier] = useState(existing.carrier ?? '');
  const [policyNumber, setPolicyNumber] = useState(existing.policy_number ?? '');
  const [groupNumber, setGroupNumber] = useState(existing.group_number ?? '');
  // `phone` + `country_code` travel together (see PhoneField).
  const [phoneValue, setPhoneValue] = useState(() =>
    initialPhoneValue(existing.phone, existing.country_code)
  );
  // Digits only. Empty when the backend predates the field (key absent).
  const [extension, setExtension] = useState(sanitizeExtension(existing.phone_extension ?? ''));
  const [isPrimary, setIsPrimary] = useState(existing.is_primary ?? false);
  const [error, setError] = useState<string | undefined>(undefined);

  // PK9: survives a forced sign-out (sessionStorage, same user, 30 min); only
  // saved when the form differs from what it opened with.
  //
  // KEYED BY THE PLAN, NOT ITS INDEX: another member deleting an earlier plan
  // while the draft is parked would otherwise hand it to whichever plan took the
  // slot (see EditContactModal).
  const draftId = emergencyEntryDraftId(info?.insurance_plans, index, INSURANCE_DRAFT_FIELDS);
  const planSnapshot = { label, carrier, policyNumber, groupNumber, phoneValue, extension, isPrimary };
  const planBaseline = useRef(JSON.stringify(planSnapshot));
  // Same baseline the draft compares to: an untouched form is never dirty, a
  // restored draft that differs from the record is.
  const dirty = JSON.stringify(planSnapshot) !== planBaseline.current;
  const discardGuard = useDiscardChangesGuard(dirty, onClose);
  useSessionDraft<typeof planSnapshot>(
    draftId ? `emergency:insurance:${circleId}:${draftId}` : null,
    () => (JSON.stringify(planSnapshot) === planBaseline.current ? null : planSnapshot),
    (d) => {
      setLabel(d.label);
      setCarrier(d.carrier);
      setPolicyNumber(d.policyNumber);
      setGroupNumber(d.groupNumber);
      setPhoneValue(d.phoneValue);
      // Drafts saved before the field existed have no `extension`.
      setExtension(sanitizeExtension(d.extension ?? ''));
      setIsPrimary(d.isPrimary);
    }
  );

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (!carrier.trim()) {
      setError(t('edit.insurance.carrierRequired'));
      document.getElementById('insurance-carrier')?.focus();
      return;
    }

    // THE PHONE SAVE GATE (owner decision: an invalid number must not be
    // stored). The field owns the verdict and the feedback: inline error,
    // focus, scrolled into view. Before the claim, like every validity gate.
    if (phoneRef.current && !phoneRef.current.validateForSave()) return;

    // Claimed AFTER the validity gate, so a claim is never taken (and then
    // abandoned) on a submit that was going to bail out anyway.
    if (update.isPending || !submitGuard.claim()) return;

    const plan: InsurancePlan = {
      // Preserve any OCR-derived fields from the original plan (web never edits
      // these, but they must survive a read-modify-write).
      ...(index !== undefined ? existing : {}),
      label: label.trim() || undefined,
      carrier: carrier.trim(),
      policy_number: policyNumber.trim() || undefined,
      group_number: groupNumber.trim() || undefined,
      phone: phoneValue.phone.trim() || undefined,
      country_code: (phoneValue.phone.trim() && phoneValue.countryCode) || undefined,
      // ALWAYS sent (digits or null); see EditDoctorModal.
      phone_extension: extensionToSave(extension, phoneValue.phone),
      is_primary: isPrimary,
    };
    const next = upsertWithPrimaryExclusivity(info?.insurance_plans ?? [], plan, index);

    update.mutate(withIfMatch(info, { insurance_plans: toRequestPlans(next) }), {
      // Saved: close WITHOUT the discard prompt (the form still differs from
      // its baseline — by exactly what was just saved).
      onSuccess: discardGuard.closeAfterSave,
      onError: (err) => {
        if (getEmergencyInfoConflict(err)) onConflict();
      },
      onSettled: submitGuard.release,
    });
  };

  return (
    <>
      <Modal
        title={index !== undefined ? t('edit.insurance.editTitle') : t('edit.insurance.addTitle')}
        // lg, not the md default: the phone row needs a ~17.5rem country column
        // beside the number (see PhoneField).
        size="lg"
        onClose={discardGuard.requestClose}
        closeLabel={t('edit.close')}
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={discardGuard.requestClose} disabled={update.isPending}>
              {t('edit.cancel')}
            </Button>
            <Button type="submit" offlineKind="save" form="edit-insurance-form" variant="primary" loading={update.isPending}>
              {t('edit.saveInsurance')}
            </Button>
          </div>
        }
      >
        <form id="edit-insurance-form" onSubmit={handleSubmit} className="flex flex-col gap-4">
          <TextField
            id="insurance-carrier"
            label={t('edit.insurance.carrier')}
            required
            value={carrier}
            maxLength={100}
            error={error}
            placeholder={t('edit.insurance.carrierPlaceholder')}
            onChange={(e) => {
              setCarrier(e.target.value);
              if (error) setError(undefined);
            }}
          />
          <TextField
            id="insurance-label"
            label={t('edit.insurance.label')}
            value={label}
            maxLength={100}
            placeholder={t('edit.insurance.labelPlaceholder')}
            onChange={(e) => setLabel(e.target.value)}
          />
          <TextField
            id="insurance-policy"
            label={t('edit.insurance.policyNumber')}
            value={policyNumber}
            maxLength={100}
            onChange={(e) => setPolicyNumber(e.target.value)}
          />
          <TextField
            id="insurance-group"
            label={t('edit.insurance.groupNumber')}
            value={groupNumber}
            maxLength={100}
            onChange={(e) => setGroupNumber(e.target.value)}
          />
          <PhoneField
            ref={phoneRef}
            id="insurance-phone"
            label={t('edit.insurance.phone')}
            value={phoneValue.phone}
            countryCode={phoneValue.countryCode}
            onChange={(phone, countryCode) => setPhoneValue({ phone, countryCode })}
          />
          <ExtensionField
            id="insurance-phone-extension"
            value={extension}
            onChange={setExtension}
            hasPhone={phoneValue.phone.trim() !== ''}
          />
          <Toggle
            checked={isPrimary}
            onChange={setIsPrimary}
            label={t('edit.insurance.primary')}
            hint={t('edit.insurance.primaryHint')}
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
export function EditInsuranceModal(props: EditInsuranceModalProps): ReactElement | null {
  const seed = useEmergencyEditSeed(props.circleId, props.info);
  const [index, setIndex] = useState(props.index);
  if (!seed.info) return null;
  const onConflict = (): void => {
    // Find the plan again in the fresh list; if the other caregiver removed or
    // rewrote it there is nothing left to edit: close (toast already said why).
    const fresh = seed.latest();
    if (index !== undefined) {
      const original = seed.info?.insurance_plans?.[index];
      const at = relocateIndex(
        fresh?.insurance_plans,
        original,
        index,
        (a, b) => a.carrier === b.carrier
      );
      if (at < 0) {
        props.onClose();
        return;
      }
      setIndex(at);
    }
    seed.reseed();
  };
  return (
    <EditInsuranceModalForm
      key={seed.epoch}
      {...props}
      info={seed.info}
      index={index}
      onConflict={onConflict}
    />
  );
}
