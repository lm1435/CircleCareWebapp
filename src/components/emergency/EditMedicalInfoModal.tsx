import { useCallback, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useSessionDraft } from '@/hooks/useSessionDraft';
import { useDiscardChangesGuard } from '@/hooks/useDiscardChangesGuard';
import type { EmergencyInfo } from '@/api/emergencyInfo';
import {
  useEmergencyEditSeed,
  useUpdateEmergencyInfo,
  withIfMatch,
} from '@/hooks/useEmergencyInfo';
import { getEmergencyInfoConflict } from '@/lib/apiErrors';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import {
  CONDITION_TAG_KEYS,
  MED_ALLERGY_TAG_KEYS,
  OTHER_ALLERGY_TAG_KEYS,
} from '@/lib/medicalTags';
import { Button, ChipSelect, Modal, TagInput } from '@/components/ui';

export interface EditMedicalInfoModalProps {
  circleId: string;
  /** Current emergency info snapshot (null when nothing saved yet). */
  info: EmergencyInfo | null;
  onClose: () => void;
}

/**
 * Split a comma-separated text field into a trimmed, non-empty string array.
 * NOTE (stale comment fixed — WB11): this used to say "still used by
 * EditCirclePage — keep exported," but EditCirclePage now carries its OWN
 * local copy of this exact helper (see `pages/EditCirclePage.tsx`) rather
 * than importing this one. No current caller imports this export; it stays
 * `export`ed here only because splitting it out isn't this fix's job.
 */
export function splitCommaList(text: string): string[] {
  return text
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const EMPTY_PENDING: ReadonlySet<string> = new Set();

const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

/**
 * Edit the medical-info slice: blood type + three tag arrays (medication
 * allergies / other allergies / conditions) entered via TagInput (Condition
 * Tags — docs/plans/condition-tags.md). Mirrors mobile EditMedicalInfoScreen —
 * arrays round-trip directly (no comma join/split), and the partial PUT sends
 * ALL four medical keys at once.
 */
type EditMedicalInfoModalPropsLoaded = Omit<EditMedicalInfoModalProps, 'info'> & {
  info: EmergencyInfo;
  /** PK5: the save was refused 409; the wrapper re-seeds this form from the server. */
  onConflict: () => void;
};

function EditMedicalInfoModalForm({
  circleId,
  info,
  onClose,
  onConflict,
}: EditMedicalInfoModalPropsLoaded): ReactElement {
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

  const [bloodType, setBloodType] = useState(info?.blood_type ?? '');
  const [medicationAllergies, setMedicationAllergies] = useState<string[]>(
    info?.medication_allergies ?? []
  );
  const [allergies, setAllergies] = useState<string[]>(info?.allergies ?? []);
  const [conditions, setConditions] = useState<string[]>(info?.medical_conditions ?? []);

  // PK9: survives a forced sign-out (sessionStorage, same user, 30 min); only
  // saved when the form differs from what it opened with.
  const medicalSnapshot = { bloodType, medicationAllergies, allergies, conditions };
  const medicalBaseline = useRef(JSON.stringify(medicalSnapshot));
  // Same baseline the draft compares to: an untouched form is never dirty, a
  // restored draft that differs from the record is.
  // Text typed in a tag field but not added yet is an edit too: closing drops it.
  const [pendingTagText, setPendingTagText] = useState<ReadonlySet<string>>(EMPTY_PENDING);
  const reportPendingTagText = useCallback((field: string, pending: boolean): void => {
    setPendingTagText((prev) => {
      if (prev.has(field) === pending) return prev;
      const next = new Set(prev);
      if (pending) next.add(field);
      else next.delete(field);
      return next;
    });
  }, []);
  const dirty =
    JSON.stringify(medicalSnapshot) !== medicalBaseline.current || pendingTagText.size > 0;
  const discardGuard = useDiscardChangesGuard(dirty, onClose);
  useSessionDraft<typeof medicalSnapshot>(
    `emergency:medical:${circleId}`,
    () => (JSON.stringify(medicalSnapshot) === medicalBaseline.current ? null : medicalSnapshot),
    (d) => {
      setBloodType(d.bloodType);
      setMedicationAllergies(d.medicationAllergies);
      setAllergies(d.allergies);
      setConditions(d.conditions);
    }
  );

  const storedBloodType = bloodType.trim();
  const bloodTypeOptions =
    BLOOD_TYPES.some((bt) => bt.toUpperCase() === storedBloodType.toUpperCase()) || !storedBloodType
      ? BLOOD_TYPES
      : [...BLOOD_TYPES, storedBloodType];

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (update.isPending || !submitGuard.claim()) return;
    update.mutate(
      withIfMatch(info, {
        // null (not undefined) so clearing a previously-set value persists.
        blood_type: bloodType.trim() || null,
        medication_allergies: medicationAllergies,
        allergies,
        medical_conditions: conditions,
      }),
      {
        // Saved: close WITHOUT the discard prompt (the form still differs from
        // its baseline — by exactly what was just saved).
        onSuccess: discardGuard.closeAfterSave,
        onError: (err) => {
          if (getEmergencyInfoConflict(err)) onConflict();
        },
        onSettled: submitGuard.release,
      }
    );
  };

  return (
    <>
      <Modal
        title={t('edit.medical.title')}
        size="xl"
        onClose={discardGuard.requestClose}
        closeLabel={t('edit.close')}
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={discardGuard.requestClose} disabled={update.isPending}>
              {t('edit.cancel')}
            </Button>
            <Button type="submit" offlineKind="save" form="edit-medical-form" variant="primary" loading={update.isPending}>
              {t('edit.saveMedicalInfo')}
            </Button>
          </div>
        }
      >
        <form id="edit-medical-form" onSubmit={handleSubmit} className="flex flex-col gap-4">
          {/* Blood type — single-select chips; clicking the selected chip clears it.
              Legacy free-text values stay visible as an extra chip so they can be
              deselected; new selections are standard types only. */}
          <div className="flex flex-col gap-1.5">
            {/* ChipSelect exposes its accessible name only via `label` → its own
                aria-label (it has no aria-labelledby prop to point at this
                span instead), so this visible span and that aria-label
                necessarily carry the same text — not a component to fix here. */}
            <span id="blood-type-label" className="text-sm font-medium text-ink-2">
              {t('edit.medical.bloodType')}
            </span>
            <ChipSelect
              id="blood_type"
              label={t('edit.medical.bloodType')}
              options={bloodTypeOptions}
              value={storedBloodType || null}
              onChange={(next) => setBloodType(next ?? '')}
            />
          </div>
          <TagInput
            id="medication_allergies"
            onPendingTextChange={(pending) => reportPendingTagText('medication_allergies', pending)}
            label={t('edit.medical.medicationAllergies')}
            values={medicationAllergies}
            onChange={setMedicationAllergies}
            suggestions={MED_ALLERGY_TAG_KEYS.map((key) => t(key))}
            placeholder={t('edit.medical.medicationAllergiesPlaceholder')}
          />
          <TagInput
            id="allergies"
            onPendingTextChange={(pending) => reportPendingTagText('allergies', pending)}
            label={t('edit.medical.otherAllergies')}
            values={allergies}
            onChange={setAllergies}
            suggestions={OTHER_ALLERGY_TAG_KEYS.map((key) => t(key))}
            placeholder={t('edit.medical.otherAllergiesPlaceholder')}
          />
          <TagInput
            id="medical_conditions"
            onPendingTextChange={(pending) => reportPendingTagText('medical_conditions', pending)}
            label={t('edit.medical.conditions')}
            values={conditions}
            onChange={setConditions}
            suggestions={CONDITION_TAG_KEYS.map((key) => t(key))}
            placeholder={t('edit.medical.conditionsPlaceholder')}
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
export function EditMedicalInfoModal(props: EditMedicalInfoModalProps): ReactElement | null {
  const seed = useEmergencyEditSeed(props.circleId, props.info);
  if (!seed.info) return null;
  return (
    <EditMedicalInfoModalForm
      key={seed.epoch}
      {...props}
      info={seed.info}
      onConflict={seed.reseed}
    />
  );
}
