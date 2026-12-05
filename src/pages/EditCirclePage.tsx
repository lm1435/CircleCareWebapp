import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { updateCircleSchema } from '@/api/circles';
import { useCircle } from '@/hooks/useCircle';
import { useUpdateCircle, useDeleteCircle } from '@/hooks/useCircleAdmin';
import { useCirclePhoto } from '@/hooks/useCirclePhoto';
import { CirclePhotoField } from '@/components/circles/CirclePhotoField';
import { isPermissionDeniedError } from '@/lib/apiErrors';
import { useAuthStore } from '@/store/authStore';
import { useSubmitGuard } from '@/hooks/useGuardedSubmit';
import { useNarrowScreen } from '@/hooks/useNarrowScreen';
import { parseHue } from '@/lib/avatarHue';
import { editPatch } from '@/utils/editPatch';
import { Analytics } from '@/lib/analytics';
import { AvatarColorPicker } from '@/components/profile/AvatarColorPicker';
import { PageMasthead } from '@/components/layout/PageMasthead';
import { CircleTimezoneCard } from '@/components/circles/CircleTimezoneCard';
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  DateField,
  EmptyState,
  Icon,
  IconTile,
  SectionHeader,
  SheetRowPressable,
  Skeleton,
  TextField,
  useToast,
  useZodForm,
} from '@/components/ui';

// Plan Stage 8, Task 8.3 — owner-only circle edit + delete page.
// Mobile-parity Task 22 (spec §6.7 "Settings"): PageMasthead + Card form +
// a settings-row-styled danger zone opening the existing type-to-confirm
// delete dialog.
//
// PORT of mobile/src/screens/circle/EditCircleScreen.tsx (recipient name + DOB).
//
// Conditions are deliberately NOT edited here. They have one input across the
// product — Edit Medical Info (emergency_info.medical_conditions) — after this
// form and that modal spent months writing two lists that drifted apart and
// rendered side by side on the emergency sheet. `splitCommaList` stays exported
// for EditMedicalInfoModal, which shares the comma-separated text ↔ string[]
// round-trip.
//
// The recipient PHOTO (owner and manager): add / change / remove through `CirclePhotoField`; the photo rides the
// photo routes, never the circle PATCH (see api/circlePhoto.ts).
//
// Owner gating: every write is gated on circle.owner_id === current user id
// (the canonical owner check). Non-owners see a read-only notice; the form and
// danger zone are not rendered for them. The backend enforces owner-only
// regardless of UI state.

/** Analytics enum for a colour: the palette key, 'hue' for a custom hue, 'none' when cleared. */
const colorEvent = (value: string | null): string =>
  value === null ? 'none' : parseHue(value) !== null ? 'hue' : value;

/** Split a comma-separated text field into a trimmed, non-empty string array. */
export function splitCommaList(text: string): string[] {
  return text
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export default function EditCirclePage(): ReactElement {
  const { circleId = '' } = useParams<{ circleId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation('circles');
  const { showToast } = useToast();
  const currentUserId = useAuthStore((s) => s.user?.id);

  const { circle, isLoading, isError, refetch, canEditOwnRecipientDetails, canEdit, viewOnly, viewerRole } =
    useCircle(circleId);
  const update = useUpdateCircle(circleId);
  const photo = useCirclePhoto(circleId);
  const remove = useDeleteCircle(circleId);
  const form = useZodForm(updateCircleSchema, ['recipient_name', 'recipient_dob']);
  // See `handleSubmit`: `useZodForm.submit` is synchronous and knows nothing
  // about the request it triggers, so the in-flight guard belongs at the call
  // site that owns the mutation.
  const submitGuard = useSubmitGuard();
  const narrow = useNarrowScreen();

  // Local form state, seeded from the loaded circle on first render with data.
  const [recipientName, setRecipientName] = useState<string | null>(null);
  const [recipientDob, setRecipientDob] = useState<string | null>(null);
  // Shared recipient colour draft: undefined = untouched, null = back to automatic, else key / `hue:N`.
  const [colorDraft, setColorDraft] = useState<string | null | undefined>(undefined);
  // Photo draft: a picked file (previewed through an object URL) or a removal. Saved with the Save button.
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoObjectUrl, setPhotoObjectUrl] = useState<string | null>(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const objectUrlRef = useRef<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmText, setConfirmText] = useState('');

  const isOwner = !!circle && !!currentUserId && circle.owner_id === currentUserId;
  // CARE RECIPIENT MODE (1.4.4): the recipient who joined by invite edits ONLY their own name and date of
  // birth. No time zone card, no danger zone. Server flag, fails closed; never on a read-only circle.
  const isRecipientMode = !isOwner && canEditOwnRecipientDetails && canEdit && !viewOnly;
  // CIRCLE COLOUR: the owner and managers pick the recipient's shared avatar colour. The backend serves
  // `viewer_role: 'manager'` only while the manager switch is on; never on a read-only circle.
  // Production may not serve the field yet: `undefined` (absent, not null) = unsupported, so nothing about the colour shows
  // and the field is never sent.
  const colorSupported = circle?.recipient_avatar_color !== undefined;
  const isManager = !isOwner && viewerRole === 'manager' && canEdit && !viewOnly && colorSupported;
  const backTo = `/circles/${circleId}`;

  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    },
    []
  );

  /**
   * Deep link from Home's settings row (`/circles/:id/settings#danger`).
   * Scrolls the danger-zone Card into view and moves focus to its delete
   * row — but never opens the destructive confirm dialog itself; the hash
   * only gets the user TO the row, the click is still theirs to make.
   *
   * Keyed on `!isLoading` rather than `isOwner`/`circle` so it still fires
   * once the skeleton clears; a non-owner or a still-missing `#danger`
   * element (element not in the DOM) is a silent no-op via the `?.`s below.
   */
  useEffect(() => {
    if (isLoading) return;
    if (location.hash !== '#danger') return;
    const section = document.getElementById('danger');
    section?.scrollIntoView({ block: 'center' });
    section?.querySelector('button')?.focus();
  }, [location.hash, isLoading]);

  /**
   * Map a Zod issue KEY NAME (emitted by `updateCircleSchema`, never prose) to
   * a translated message. Same helper shape as VitalFormModal.messageFor —
   * unknown keys degrade to a generic localized line instead of leaking Zod's
   * English default ("String must contain at least 1 character(s)").
   */
  const messageFor = (key: string | undefined): string | undefined =>
    key ? t(`validation.${key}`, { defaultValue: t('validation.invalid') }) : undefined;

  // Seed the controlled inputs once the circle detail arrives (null = not yet
  // touched → fall back to the loaded value). DOB is sliced to the date-only
  // portion at the seed too — the same normalization the dirty-check below
  // applies — so both sides compare like-for-like by construction.
  const nameValue = recipientName ?? circle?.recipient_name ?? '';
  const dobValue = recipientDob ?? circle?.recipient_dob?.slice(0, 10) ?? '';

  if (isLoading) {
    return (
      <section className="mx-auto max-w-2xl pb-8">
        <PageMasthead section={t('common:nav.settings')} tone="moss" title={t('edit.title')} />
        <div role="status" aria-live="polite" className="mx-5">
          <span className="sr-only">{t('edit.loadingLabel')}</span>
          <Card>
            <Skeleton className="h-5 w-1/3 max-w-48" />
            <Skeleton className="mt-4 h-11 w-full" />
            <Skeleton className="mt-4 h-11 w-full" />
            <Skeleton className="mt-4 h-20 w-full" />
          </Card>
        </div>
      </section>
    );
  }

  if (isError || !circle) {
    return (
      <section className="mx-auto max-w-2xl pb-8">
        <PageMasthead section={t('common:nav.settings')} tone="moss" title={t('edit.title')} />
        <Card className="mx-5 text-center">
          <p className="m-0 font-medium text-ink">{t('edit.errorTitle')}</p>
          <Button variant="ghost" className="mt-4" onClick={() => refetch()}>
            {t('edit.retry')}
          </Button>
        </Card>
      </section>
    );
  }

  // Non-owners cannot edit/delete a circle — show a clear read-only notice.
  if (!isOwner && !isRecipientMode && !isManager) {
    return (
      <section className="mx-auto max-w-2xl pb-8">
        <PageMasthead
          section={t('common:nav.settings')}
          tone="moss"
          title={t('edit.title')}
          backTo={backTo}
        />
        <Card className="mx-5 border-dashed p-8">
          <EmptyState
            icon="lock-closed-outline"
            tone="neutral"
            title={t('edit.ownerOnlyTitle')}
            description={t('edit.ownerOnlyMessage')}
          />
        </Card>
      </section>
    );
  }

  // Save stays disabled until something actually changed — compare the
  // trimmed working values against the seeded circle values. Clearing a stored
  // DOB IS a change: it saves as `recipient_dob: null` (backend nullable since
  // 2026-11-08; before, the clear could not be sent and the page refused it).
  const seededDob = circle.recipient_dob?.slice(0, 10) ?? '';
  const dobPatch = editPatch(seededDob, dobValue, { isEditing: true });
  const savedColor = circle.recipient_avatar_color ?? null;
  const colorDirty = colorSupported && colorDraft !== undefined && colorDraft !== savedColor;
  const shownColor = colorDraft !== undefined ? colorDraft : savedColor;
  const storedPhoto = circle.recipient_photo_url ?? null;
  const previewUrl = photoObjectUrl ?? (photoRemoved ? null : storedPhoto);
  // A new photo picked, or the stored one removed (removing when none is stored changes nothing).
  const photoDirty = photoFile !== null || (photoRemoved && storedPhoto !== null);
  const busy = update.isPending || photo.isPending;
  const photoAction: 'added' | 'changed' | 'removed' = photoFile ? (storedPhoto ? 'changed' : 'added') : 'removed';
  const photoSavedMessage = (): string => t(photoAction === 'removed' ? 'edit.photoRemoved' : 'edit.photoUpdated');
  const clearPhotoDraft = (): void => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = null;
    setPhotoFile(null);
    setPhotoObjectUrl(null);
    setPhotoRemoved(false);
  };
  const pickPhoto = (file: File): void => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(file);
    objectUrlRef.current = url;
    setPhotoFile(file);
    setPhotoObjectUrl(url);
    setPhotoRemoved(false);
  };
  const removePhoto = (): void => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = null;
    setPhotoFile(null);
    setPhotoObjectUrl(null);
    setPhotoRemoved(true);
  };
  /** A refused photo (older backend, lost role): drop the draft so the old photo shows again. */
  const onPhotoFailed = (error: unknown): void => {
    if (isPermissionDeniedError(error)) clearPhotoDraft();
  };
  // The colour rides the form's Save only for the OWNER; a recipient-manager's colour has its own card and its own Save, so a
  // colour-only change never enables the name / date-of-birth Save.
  const isDirty =
    nameValue.trim() !== circle.recipient_name.trim() ||
    dobPatch !== undefined ||
    (isOwner && colorDirty) ||
    (isOwner && photoDirty);
  // The owner's colour rides the form's Save; a manager (who sees no other field) saves it on its own.
  const showForm = isOwner || isRecipientMode;
  const colorSection = (
    <div className="flex flex-col gap-3" data-testid="circle-color-section">
      <div>
        <h2 className="m-0 text-base font-semibold text-ink">{t('edit.colorTitle')}</h2>
        <p id="circle-color-helper" className="m-0 text-sm text-ink-3">
          {t('edit.colorHelper')}
        </p>
      </div>
      {previewUrl ? (
        <p id="circle-color-photo-note" data-testid="circle-color-photo-note" className="m-0 text-sm text-ink-3">
          {t('edit.colorShownWithoutPhoto')}
        </p>
      ) : null}
      <AvatarColorPicker
        value={shownColor}
        name={circle.recipient_name}
        previewLabel={t('edit.colorPreview', { name: circle.recipient_name })}
        groupLabel={t('edit.colorPickerLabel')}
        groupDescribedBy={previewUrl ? 'circle-color-photo-note' : undefined}
        busy={busy}
        onChange={(value) => {
          if (busy) return;
          setColorDraft(value === savedColor ? undefined : value);
        }}
      />
      <div>
        <Button
          type="button"
          variant="ghost"
          data-testid="circle-color-automatic"
          aria-describedby="circle-color-helper"
          aria-disabled={busy || shownColor === null ? true : undefined}
          onClick={() => {
            if (busy || shownColor === null) return;
            setColorDraft(savedColor === null ? undefined : null);
          }}
        >
          {t('edit.colorAutomatic')}
        </Button>
      </div>
    </div>
  );

  /**
   * The manager's Save: photo and color, nothing else. They travel on different routes (photo upload / delete vs a
   * one-field PATCH), so they are two requests, AWAITED IN ORDER here (not chained in per-call callbacks: those die
   * with the page, so leaving mid-upload would drop the color). PARTIAL-FAILURE RULE: the photo goes first. If it
   * fails the color is NOT sent (nothing changed, both drafts stay for a retry, one error toast). If the photo saved
   * but the color fails, the photo stays saved (its draft is cleared) and ONE toast says the photo was saved and the
   * color was not (toasts replace each other, so never two): never a success for both.
   */
  const handleManagerSave = async (): Promise<void> => {
    if (!(colorDirty || photoDirty) || busy || !submitGuard.claim()) return;
    const next = colorDraft ?? null;
    const action = photoAction;
    try {
      if (photoDirty) {
        try {
          await photo.mutateAsync({ file: photoFile });
        } catch (error) {
          onPhotoFailed(error);
          return;
        }
        Analytics.circlePhotoChanged({ role: 'manager', action });
        clearPhotoDraft();
      }
      if (!colorDirty) {
        showToast(photoSavedMessage(), 'success');
        return;
      }
      try {
        await update.mutateAsync({ recipient_avatar_color: next });
      } catch {
        if (photoDirty) showToast(t('edit.photoSavedColorFailed'), 'error');
        return;
      }
      Analytics.circleColorChanged({ color: colorEvent(next), role: 'manager', cleared: next === null });
      setColorDraft(undefined);
      showToast(t('edit.savedToast'), 'success');
    } finally {
      submitGuard.release();
    }
  };

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    form.submit(
      {
        recipient_name: nameValue.trim(),
        // utils/editPatch: a new date is sent, a cleared one is `null`, an
        // unchanged one is left out (an empty string would fail the format check).
        ...(dobPatch !== undefined ? { recipient_dob: dobPatch } : {}),
        // Only an owner's form carries the colour (a care recipient who is no owner cannot set it).
        ...(isOwner && colorSupported && colorDirty ? { recipient_avatar_color: colorDraft ?? null } : {}),
      },
      async (data) => {
        // THE SYNCHRONOUS DOUBLE-SUBMIT GUARD. `useZodForm` calls `onValid` synchronously every time it is handed
        // valid values, so two submits in the SAME tick both reach this line; the second would cost a wasted write
        // and a second "Saved" toast. Released in `finally` below.
        if (busy || !submitGuard.claim()) return;
        // The whole sequence (photo, then the PATCH) is AWAITED here, not chained in per-call callbacks: those die
        // with the page, so leaving mid-upload would drop the name / date-of-birth / color save.
        const action = photoAction;
        try {
          // The photo first (own routes); if it fails nothing else is sent and every draft stays for a retry.
          const withPhoto = isOwner && photoDirty;
          if (withPhoto) {
            try {
              await photo.mutateAsync({ file: photoFile });
            } catch (error) {
              onPhotoFailed(error);
              return;
            }
            Analytics.circlePhotoChanged({ role: 'owner', action });
            clearPhotoDraft();
          }
          try {
            await update.mutateAsync(data);
          } catch {
            // The photo is saved but the rest was not: ONE toast says exactly that (it replaces the generic failure one).
            if (withPhoto) {
              const colorOnly = colorDirty && nameValue.trim() === circle.recipient_name.trim() && dobPatch === undefined;
              showToast(t(colorOnly ? 'edit.photoSavedColorFailed' : 'edit.photoSavedDetailsFailed'), 'error');
            }
            return;
          }
          // A DOB saved here (added or changed, never a clear): `dob_added {surface}`, enum only.
          if (typeof data.recipient_dob === 'string' && data.recipient_dob) {
            Analytics.dobAdded('edit_circle');
          }
          // `circle_details_saved`: who saved and which details changed. Enums and booleans only.
          if (isOwner && colorSupported && colorDirty) {
            Analytics.circleColorChanged({
              color: colorEvent(colorDraft ?? null),
              role: 'owner',
              cleared: colorDraft === null,
            });
            setColorDraft(undefined);
          }
          Analytics.circleDetailsSaved({
            viewer: isOwner ? 'owner' : 'care_recipient',
            name_changed: nameValue.trim() !== circle.recipient_name.trim(),
            dob_changed: dobPatch !== undefined,
          });
          showToast(t('edit.savedToast'), 'success');
        } finally {
          submitGuard.release();
        }
      }
    );
  };

  const handleDelete = (): void => {
    remove.mutate(undefined, {
      onSuccess: () => {
        showToast(t('edit.deletedToast'), 'success');
        // REPLACE, not push: browser Back must not return to the deleted
        // circle's settings (mobile parity: returnToCircleList pops it).
        // `fromSwitcher`: land ON the picker even when one circle is left — no
        // auto-skip into the other circle (mobile shows its list, 2026-10-17).
        navigate('/circles', { replace: true, state: { fromSwitcher: true } });
      },
    });
  };

  /**
   * Cancel goes back to wherever the user came from — EXCEPT when this page
   * was the first entry in the session's history (e.g. opened via a direct
   * link/bookmark), where `navigate(-1)` would leave the app entirely. The
   * history entry's `idx` is 0 only for that first entry, so fall back to the
   * circle overview instead.
   */
  const handleCancel = (): void => {
    const historyState = window.history.state as { idx?: number } | null;
    if (historyState?.idx === 0) {
      navigate(backTo);
    } else {
      navigate(-1);
    }
  };

  const cancelButton = (
    <Button type="button" variant="ghost" onClick={handleCancel}>
      {t('edit.cancel')}
    </Button>
  );

  return (
    <section className="mx-auto max-w-2xl pb-8">
      {/* Compact header: the recipient's photo sits LEFT of the title, in one
          row, and the title names them ("Edit {{name}}"), so the form starts
          higher. Mobile's row also carries a "Change photo" link and a camera
          badge; web has neither because recipient photo upload is out of scope
          here (see the note at the top of this file). */}
      <PageMasthead
        section={t('common:nav.settings')}
        tone="moss"
        title={t('edit.titleNamed', { name: circle.recipient_name })}
        leading={
          <span className="inline-flex rounded-full ring-4 ring-cream" data-testid="edit-circle-photo">
            <Avatar
              size="lg"
              name={circle.recipient_name}
              photoUrl={circle.recipient_photo_url}
              colorKey={circle.recipient_avatar_color ?? null}
            />
          </span>
        }
        backTo={backTo}
      />

      {showForm && (
      <Card padding="lg" className="mx-5">
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {isOwner && (
            <CirclePhotoField
              previewUrl={previewUrl}
              name={circle.recipient_name}
              colorKey={shownColor}
              onPick={pickPhoto}
              onRemove={removePhoto}
              disabled={busy}
            />
          )}
          <TextField
            id="recipient_name"
            label={t('edit.recipientName')}
            value={nameValue}
            maxLength={100}
            required
            error={messageFor(form.errors.recipient_name)}
            placeholder={t('edit.recipientNamePlaceholder')}
            onChange={(e) => {
              setRecipientName(e.target.value);
              form.clearError('recipient_name');
            }}
          />
          <DateField
            id="recipient_dob"
            label={t('edit.recipientDob')}
            value={dobValue}
            error={messageFor(form.errors.recipient_dob)}
            hint={t('edit.recipientDobHint')}
            onChange={(e) => {
              setRecipientDob(e.target.value);
              form.clearError('recipient_dob');
            }}
          />
          {isOwner && colorSupported && colorSection}
          {/* STICKY submit row (the Notes composer's convention, NoteComposer.tsx): with the photo row and the
              colour picker the form is taller than the screen, and a Save you scroll to drags the name / date
              fields up under the top-band error toast (toast-page-overlap.spec.ts). Pinned, Save is on screen at
              scroll 0, so the page never scrolls to reach it. 12px above the nav pill (xl: above the floor),
              4px bottom padding = 16px clear of the root scroll-padding band. */}
          <div
            data-testid="edit-circle-footer"
            className="sticky bottom-[calc(var(--nav-h,64px)+var(--nav-inset,0px)+12px)] z-10 -mx-1 mt-2 flex justify-end gap-3 border-t border-line-2 bg-cream px-1 pt-3 pb-1 xl:bottom-3"
          >
            {!narrow && cancelButton}
            <Button
              type="submit"
              offlineKind="save"
              loading={busy}
              disabled={busy || !isDirty}
            >
              {busy ? t('edit.saving') : t('edit.save')}
            </Button>
          </div>
          {/* Narrow: only Save is pinned (never two pinned buttons); Cancel sits in the page under it. */}
          {narrow && <div className="flex justify-end">{cancelButton}</div>}
        </form>
      </Card>
      )}

      {/* A manager sees ONLY the photo and the colour (own Card + own Save); no other field, no zone, no danger zone. */}
      {!isOwner && isManager && colorSupported && (
        <Card padding="lg" className={`mx-5${showForm ? ' mt-4' : ''}`}>
          <div className="mb-4">
            <CirclePhotoField
              previewUrl={previewUrl}
              name={circle.recipient_name}
              colorKey={shownColor}
              onPick={pickPhoto}
              onRemove={removePhoto}
              disabled={busy}
            />
          </div>
          {colorSection}
          <div className="sticky bottom-[calc(var(--nav-h,64px)+var(--nav-inset,0px)+12px)] z-10 -mx-1 mt-4 flex justify-end border-t border-line-2 bg-cream px-1 pt-3 pb-1 xl:bottom-3">
            <Button
              type="button"
              data-testid="circle-color-save"
              offlineKind="save"
              loading={busy}
              disabled={busy || !(colorDirty || photoDirty)}
              onClick={() => void handleManagerSave()}
            >
              {busy ? t('edit.saving') : t('edit.save')}
            </Button>
          </div>
        </Card>
      )}

      {/* ── Time zone (circle-timezone spec). Its own Card, saved on pick —
          not part of the name/DOB form, so it never rides that Save. ── */}
      {isOwner && <CircleTimezoneCard circleId={circleId} circle={circle} />}

      {/* ── Danger zone (owner-only; type-to-confirm delete). Row styled like
          mobile's settings row (CircleDetailScreen ~L1618-1650): terracotta
          IconTile, terracotta-deep text, trailing chevron.
          `id="danger"` is the target of Home's settings-row deep link
          (`/circles/:id/settings#danger`) — see the scroll/focus effect above. ── */}
      {isOwner && (
        <>
      <SectionHeader title={t('edit.dangerZone')} className="mx-5" />
      <p className="mx-5 -mt-1 mb-3 text-sm text-ink-3">{t('edit.deleteDescription')}</p>
      <Card id="danger" variant="outlined" padding="none" className="mx-5 border-terracotta-deep/30">
        <SheetRowPressable
          onClick={() => setConfirmDelete(true)}
          className="min-h-[52px] gap-3 px-[18px]"
        >
          <IconTile tone="terracotta" name="trash-outline" size={36} />
          <span className="flex-1 text-md font-medium text-terracotta-deep">
            {t('edit.deleteCircle')}
          </span>
          <Icon name="chevron-forward" size="inline" className="text-ink-3" />
        </SheetRowPressable>
      </Card>
        </>
      )}

      {confirmDelete && (
        <ConfirmDialog
          offlineKind="change"
          title={t('edit.deleteConfirmTitle')}
          message={
            <span className="flex flex-col gap-3">
              <span>
                {t('edit.deleteConfirmMessage', { name: circle.recipient_name })}
              </span>
              <span className="text-sm text-ink-3">
                {t('edit.deleteConfirmWarning')}
              </span>
              <TextField
                id="delete-confirm-input"
                label={t('edit.deleteConfirmPrompt', { keyword: t('edit.deleteConfirmKeyword') })}
                value={confirmText}
                placeholder={t('edit.deleteConfirmKeyword')}
                onChange={(e) => setConfirmText(e.target.value)}
              />
            </span>
          }
          confirmLabel={remove.isPending ? t('edit.deleting') : t('edit.deleteCircle')}
          cancelLabel={t('edit.cancel')}
          destructive
          confirmDisabled={
            remove.isPending || confirmText.trim().toUpperCase() !== t('edit.deleteConfirmKeyword')
          }
          onConfirm={handleDelete}
          onCancel={() => {
            setConfirmDelete(false);
            setConfirmText('');
          }}
        />
      )}
    </section>
  );
}
