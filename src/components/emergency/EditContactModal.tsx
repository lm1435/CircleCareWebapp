import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useSessionDraft } from '@/hooks/useSessionDraft';
import { useDiscardChangesGuard } from '@/hooks/useDiscardChangesGuard';
import type { EmergencyContact, EmergencyInfo } from '@/api/emergencyInfo';
import {
  relocateIndex,
  toRequestContacts,
  upsertWithPrimaryExclusivity,
  useEmergencyEditSeed,
  useUpdateEmergencyInfo,
  withIfMatch,
} from '@/hooks/useEmergencyInfo';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { getEmergencyInfoConflict } from '@/lib/apiErrors';
import { RELATIONSHIP_KEYS } from '@/lib/quickPicks';
import { initialPhoneValue } from '@/lib/phone';
import { CONTACT_DRAFT_FIELDS, emergencyEntryDraftId } from '@/lib/emergencyDraftKey';
import { Button, ChipSelect, Modal, TextField, Toggle } from '@/components/ui';
import { PhoneField, type PhoneFieldHandle } from './PhoneField';

export interface EditContactModalProps {
  circleId: string;
  info: EmergencyInfo | null;
  /** Index of the contact to edit, or undefined to add a new one. */
  index?: number;
  onClose: () => void;
}

const EMPTY_CONTACT: EmergencyContact = { name: '', relationship: '', phone: '' };

/**
 * Add/edit an emergency contact. Contacts are a read-modify-write array with
 * single-primary exclusivity (setting one primary clears the flag on others).
 * Mirrors mobile EditContactScreen.
 */
type EditContactModalPropsLoaded = Omit<EditContactModalProps, 'info'> & {
  info: EmergencyInfo;
  /** PK5: the save was refused 409; the wrapper re-seeds this form from the server. */
  onConflict: () => void;
};

function EditContactModalForm({
  circleId,
  info,
  index,
  onClose,
  onConflict,
}: EditContactModalPropsLoaded): ReactElement {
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
    index !== undefined ? (info?.emergency_contacts?.[index] ?? EMPTY_CONTACT) : EMPTY_CONTACT;

  const [name, setName] = useState(existing.name ?? '');
  const [relationship, setRelationship] = useState(existing.relationship ?? '');
  // `phone` + `country_code` travel together (see PhoneField).
  const [phoneValue, setPhoneValue] = useState(() =>
    initialPhoneValue(existing.phone, existing.country_code)
  );
  const phone = phoneValue.phone;
  const [isPrimary, setIsPrimary] = useState(existing.is_primary ?? false);
  const [error, setError] = useState<string | undefined>(undefined);

  // PK9: survives a forced sign-out (sessionStorage, same user, 30 min); only
  // saved when the form differs from what it opened with.
  //
  // KEYED BY THE CONTACT, NOT ITS INDEX. Contacts have no id, and an index key let
  // another member's delete of an earlier contact hand this draft to whoever then
  // sat in the slot (`if_match` cannot catch that: its base is read at mount).
  // `info` here is the seed the form was opened with, so the key names the contact
  // the form really holds. See lib/emergencyDraftKey.
  const draftId = emergencyEntryDraftId(info?.emergency_contacts, index, CONTACT_DRAFT_FIELDS);
  const contactSnapshot = { name, relationship, phoneValue, isPrimary };
  const contactBaseline = useRef(JSON.stringify(contactSnapshot));
  // Same baseline the draft compares to: an untouched form is never dirty, a
  // restored draft that differs from the record is.
  const dirty = JSON.stringify(contactSnapshot) !== contactBaseline.current;
  const discardGuard = useDiscardChangesGuard(dirty, onClose);
  useSessionDraft<typeof contactSnapshot>(
    draftId ? `emergency:contact:${circleId}:${draftId}` : null,
    () => (JSON.stringify(contactSnapshot) === contactBaseline.current ? null : contactSnapshot),
    (d) => {
      setName(d.name);
      setRelationship(d.relationship);
      setPhoneValue(d.phoneValue);
      setIsPrimary(d.isPrimary);
    }
  );

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (!name.trim() || !relationship.trim() || !phone.trim()) {
      setError(t('edit.contact.requiredFields'));
      // Move focus to the first empty required field so its error is scrolled
      // into the dialog body's view and announced (WCAG 3.3.1) — Save sits in
      // the pinned footer, so with the body scrolled down (short viewport,
      // 200% text) the name/relationship error would otherwise be out of view.
      const firstEmpty = !name.trim()
        ? 'contact-name'
        : !relationship.trim()
          ? 'contact-relationship'
          : 'contact-phone';
      document.getElementById(firstEmpty)?.focus();
      return;
    }

    // THE PHONE SAVE GATE (owner decision: an invalid number must not be
    // stored). The field owns the verdict and the feedback: inline error,
    // focus, scrolled into view. Before the claim, like every validity gate.
    if (phoneRef.current && !phoneRef.current.validateForSave()) return;

    // Claimed AFTER the validity gate, so a claim is never taken (and then
    // abandoned) on a submit that was going to bail out anyway.
    if (update.isPending || !submitGuard.claim()) return;

    const contact: EmergencyContact = {
      name: name.trim(),
      relationship: relationship.trim(),
      phone: phone.trim(),
      country_code: phoneValue.countryCode ?? undefined,
      is_primary: isPrimary,
    };
    const next = upsertWithPrimaryExclusivity(info?.emergency_contacts ?? [], contact, index);

    update.mutate(withIfMatch(info, { emergency_contacts: toRequestContacts(next) }), {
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
        title={index !== undefined ? t('edit.contact.editTitle') : t('edit.contact.addTitle')}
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
            <Button type="submit" offlineKind="save" form="edit-contact-form" variant="primary" loading={update.isPending}>
              {t('edit.saveContact')}
            </Button>
          </div>
        }
      >
        <form id="edit-contact-form" onSubmit={handleSubmit} className="flex flex-col gap-4">
          <TextField
            id="contact-name"
            label={t('edit.contact.name')}
            required
            value={name}
            maxLength={100}
            error={error && !name.trim() ? error : undefined}
            placeholder={t('edit.contact.namePlaceholder')}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError(undefined);
            }}
          />
          <TextField
            id="contact-relationship"
            label={t('edit.contact.relationship')}
            required
            value={relationship}
            maxLength={100}
            error={error && !relationship.trim() ? error : undefined}
            placeholder={t('edit.contact.relationshipPlaceholder')}
            onChange={(e) => {
              setRelationship(e.target.value);
              if (error) setError(undefined);
            }}
          />
          {/* Quick-fill: chips fill the field above; the field stays the source
              of truth (custom values like "Niece" remain possible). Selected =
              field matches the chip case-insensitively (QP2). */}
          <ChipSelect
            id="contact-relationship-suggestions"
            label={t('relationships.label')}
            options={RELATIONSHIP_KEYS.map((key) => t(key))}
            value={relationship}
            // Quick-fill row (text field stays the source of truth) — re-tapping
            // the selected chip must not clear a required field (WA7).
            allowDeselect={false}
            onChange={(next) => {
              setRelationship(next ?? '');
              if (next && error) setError(undefined);
            }}
          />
          <PhoneField
            ref={phoneRef}
            id="contact-phone"
            label={t('edit.contact.phone')}
            required
            value={phoneValue.phone}
            countryCode={phoneValue.countryCode}
            error={error && !phone.trim() ? error : undefined}
            onChange={(nextPhone, countryCode) => {
              setPhoneValue({ phone: nextPhone, countryCode });
              if (error) setError(undefined);
            }}
          />
          <Toggle
            checked={isPrimary}
            onChange={setIsPrimary}
            label={t('edit.contact.primary')}
            hint={t('edit.contact.primaryHint')}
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
export function EditContactModal(props: EditContactModalProps): ReactElement | null {
  const seed = useEmergencyEditSeed(props.circleId, props.info);
  const [index, setIndex] = useState(props.index);
  if (!seed.info) return null;
  const onConflict = (): void => {
    // Editing an existing contact: find it again in the fresh list. If the other
    // caregiver removed or rewrote it there is nothing left to edit: close (the
    // toast already said why and the list behind shows the latest).
    const fresh = seed.latest();
    if (index !== undefined) {
      const original = seed.info?.emergency_contacts?.[index];
      const at = relocateIndex(
        fresh?.emergency_contacts,
        original,
        index,
        (a, b) => a.name === b.name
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
    <EditContactModalForm
      key={seed.epoch}
      {...props}
      info={seed.info}
      index={index}
      onConflict={onConflict}
    />
  );
}
