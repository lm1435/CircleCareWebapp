import { useCallback, useRef, type ReactElement, type ReactNode } from 'react';
import { Button } from './Button';
import type { OfflineWriteKind } from '@/lib/offlineWrite';
import { IconTile, type IconTileTone } from './IconTile';
import { Modal } from './Modal';
import { useGuardedSubmit } from '@/hooks/useGuardedSubmit';
import { captureException } from '@/lib/posthog';
import type { IconName } from './iconNames';

export type ConfirmDialogVariant = 'confirm' | 'destructive' | 'success' | 'error';

export interface ConfirmDialogProps {
  /** Dialog title — supply an i18n string. */
  title: ReactNode;
  /** Body message — supply an i18n string. */
  message: ReactNode;
  /** Confirm button text. */
  confirmLabel: string;
  /** Cancel button text. */
  cancelLabel: string;
  /** Accessible label for the close (×) button. Falls back to cancelLabel. */
  closeLabel?: string;
  /**
   * Show `closeLabel` as quiet text at the far left, under the answers (never a full button) and drop the ×,
   * for questions whose two buttons are BOTH answers (the linked-medication question). It closes WITHOUT
   * choosing (`onDismiss`), saving nothing. Needs `onDismiss`.
   */
  closeAsText?: boolean;
  /**
   * A question about HOW to apply a change ("All 3 times" / "Only 8:00 AM"), never a destructive one: the
   * answers sit in one row (leave, other answer, filled) instead of the stacked card. Mobile draws these as
   * a bottom sheet; on web they stay a centred dialog (owner 2026-12-05).
   */
  choice?: boolean;
  /**
   * Keep the corner × beside two answers: `cancelLabel` is an outline button that DOES something ("Export
   * anyway") and the × is the labelled way out. Needs `onDismiss`.
   */
  cornerClose?: boolean;
  /**
   * The action. May return a PROMISE — when it does, the shell's double-submit
   * guard is held for as long as that promise is pending, which is strictly
   * better than the same-tick-only protection a synchronous handler gets. Every
   * caller whose confirm fires a request should return it.
   */
  onConfirm: () => void | Promise<unknown>;
  onCancel: () => void;
  /**
   * Closed WITHOUT choosing: the backdrop, Escape or the × button. Defaults to `onCancel` (every
   * existing caller). Set it only where that must read differently from the Cancel button.
   */
  onDismiss?: () => void;
  /**
   * When true, the confirm button uses the `danger` variant and a terracotta
   * mark is shown. Alias for `variant="destructive"` — kept so no existing
   * call site needs to change.
   */
  destructive?: boolean;
  /**
   * Dialog intent: `'confirm'` (default) is a plain question with a neutral
   * question mark; `'destructive'` and `'error'` show a terracotta mark;
   * `'success'` shows a moss check. `destructive={true}` is equivalent to
   * `variant="destructive"`.
   */
  variant?: ConfirmDialogVariant;
  /** Disables the confirm button (e.g. while the mutation is pending). */
  confirmDisabled?: boolean;
  /** Disables both buttons and swaps the confirm label to `loadingLabel` (if given). */
  loading?: boolean;
  /** Confirm button label to show while `loading` is true. Falls back to `confirmLabel`. */
  loadingLabel?: string;
  /**
   * The mark, when the variant's default is not the right glyph for the
   * question: `log-out-outline` for signing out, `person-outline` for removing
   * a member, `time-outline` for a past-time notice. A plain `confirm` shows
   * no mark unless one is given here.
   */
  icon?: IconName;
  /** Tint for `icon`. Defaults to the variant's tone (`dusk` for a plain confirm). */
  iconTone?: IconTileTone;
  /**
   * The confirm WRITES (delete, remove, discontinue, change an answer): while
   * offline it is refused with this sentence instead of running `onConfirm`
   * (Button `offlineKind`, lib/offlineWrite.ts). Omit for a confirm that
   * writes nothing (sign out, an acknowledgment, discard changes).
   */
  offlineKind?: OfflineWriteKind;
}

/**
 * Spec §4.5: the mark is an `IconTile` at the 44 chrome size — for the
 * variants that MEAN something (a bin, a warning, a check). A plain question
 * has no mark: the grey "?" tile said nothing the title did not, and read as a
 * placeholder. Mobile's plain confirm is a bare alert for the same reason.
 */
const MARK: Record<ConfirmDialogVariant, { tone: IconTileTone; name: IconName } | null> = {
  destructive: { tone: 'terracotta', name: 'trash-outline' },
  error: { tone: 'terracotta', name: 'alert-circle-outline' },
  success: { tone: 'moss', name: 'checkmark-circle' },
  confirm: null,
};

/**
 * Confirmation dialog built on top of the shared Modal, with confirm/destructive/success/error variants.
 * Always a centred card, everything left-aligned: mark, title, message, answers.
 *
 * Owner 2026-12-09, parity with mobile: a NON-destructive dialog is a stacked card of full-width buttons, the
 * ONE filled moss primary LAST (at the thumb): Cancel (outlined), other answers (outlined), then confirm.
 * DOM order equals screen order. `choice` (the one-row layout) applies to destructive questions only.
 *   - default: `cancelLabel` is the outlined Cancel;
 *   - `closeAsText`: `cancelLabel` is an outlined answer and `closeLabel` the outlined Cancel (`onDismiss`);
 *   - `cornerClose`: `cancelLabel` is an outlined answer and the x is the way out.
 * Destructive: Delete outlined red on top, Cancel the filled moss button at the bottom (a destructive QUESTION
 * keeps filled danger answer, other answer, quiet text).
 *
 * Escape and the backdrop call `onDismiss ?? onCancel` (backdrop disabled for destructive). All copy comes
 * from props — no English literals are embedded (`closeLabel` falls back to `cancelLabel`).
 *
 * The actions are part of the scrolling body, so nothing is pinned and a tall dialog scrolls as one card.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  closeLabel,
  closeAsText,
  choice: choiceProp = false,
  cornerClose = false,
  onConfirm,
  onCancel,
  onDismiss,
  destructive = false,
  variant,
  confirmDisabled = false,
  loading = false,
  loadingLabel,
  icon,
  iconTone,
  offlineKind,
}: ConfirmDialogProps): ReactElement {
  const resolvedVariant: ConfirmDialogVariant =
    variant ?? (destructive ? 'destructive' : 'confirm');
  // Only `destructive` is an irreversible/dangerous action — `error` shows the
  // same terracotta mark (something went wrong) but its confirm is just an
  // acknowledgment, so it stays primary.
  const isDestructive = resolvedVariant === 'destructive';
  // Owner 2026-12-09: a NON-destructive dialog is always the stacked card (other answers and Cancel as full-width
  // outlined buttons, the filled primary last, at the thumb). The one-row `choice` layout is only for a
  // destructive question.
  const choice = choiceProp && isDestructive;
  // THE SYNCHRONOUS DOUBLE-CONFIRM GUARD. `loading` puts `disabled` on the
  // confirm button below, but that is React state committed a render AFTER the
  // click that started the action — so two clicks dispatched in the SAME tick
  // both reach `onConfirm` with the button still enabled. Every destructive
  // action in the app comes through this shell, and for some of them the second
  // call is not harmless: DeleteEventDialog's delete-one-occurrence hits one of
  // the three backend routes that write against the partial unique index with
  // no 23505 recovery, so the losing racer is answered with a 500 over a delete
  // that already succeeded.
  //
  // Guarding HERE rather than at each call site is deliberate: the shell owns
  // the button, so no caller can forget. A caller that returns its promise (see
  // `onConfirm`) additionally gets the guard held for the whole request rather
  // than just the tick. `loading` stays exactly where it is — it is the VISUAL
  // guard; this is the correctness one.
  const guardedConfirm = useGuardedSubmit(onConfirm);
  // …AND THE ONE PLACE THE PROMISE IS DROPPED ON THE FLOOR HAS TO CATCH IT.
  //
  // `onConfirm` may return a promise (that is the point — the guard is then
  // held for the whole request), this shell calls it from an `onClick` and
  // discards what comes back, and `useGuardedSubmit` deliberately does not
  // catch: it is a re-entrancy guard, and swallowing there would make a failed
  // submit indistinguishable from a successful one for every caller that
  // awaits. So a caller written the obvious way — `onConfirm={() =>
  // thing.mutateAsync(id)}` — produced a browser-level unhandled rejection,
  // which `capture_exceptions: true` turns into a context-free `$exception` in
  // the admin digest, duplicating a failure the mutation's own onError has
  // already toasted.
  //
  // Reported, not swallowed: a genuine bug stays visible and carries a
  // boundary that says where it came from.
  const handleConfirm = useCallback((): void => {
    void guardedConfirm().catch((err: unknown) => {
      captureException(
        err instanceof Error ? err : new Error(String(err)),
        'ConfirmDialog.onConfirm'
      );
    });
  }, [guardedConfirm]);
  const disabled = confirmDisabled || loading;
  const confirmText = loading ? (loadingLabel ?? confirmLabel) : confirmLabel;
  const defaultMark = MARK[resolvedVariant];
  const mark = icon
    ? { name: icon, tone: iconTone ?? defaultMark?.tone ?? 'dusk' }
    : defaultMark;
  // `cancelLabel` is a second ANSWER (an outline button) only where there is a separate labelled way out:
  // the quiet `closeLabel` text, or the ×. Everywhere else it is itself the way out, as quiet text.
  const textClose = !!(closeAsText && closeLabel && onDismiss);
  const withX = !!(cornerClose && onDismiss && !textClose);
  const cancelIsAnswer = textClose || withX;
  // The outlined-red look is for the plain two-button delete confirm only; a destructive QUESTION (both answers
  // are buttons) keeps its filled danger answer.
  const outlinedDelete = isDestructive && !choice && !cancelIsAnswer;
  const leaveRef = useRef<HTMLButtonElement>(null);
  const leaveClass = choice
    ? 'mr-auto !px-0 hover:!bg-transparent hover:underline max-[479px]:self-start'
    : 'self-start !px-0 hover:!bg-transparent hover:underline';

  const leave = textClose ? (
    isDestructive ? (
      <Button
        key="leave"
        ref={leaveRef}
        variant="ghost"
        tone="neutral"
        onClick={onDismiss}
        disabled={loading}
        data-testid="confirm-dialog-close"
        className={leaveClass}
      >
        {closeLabel}
      </Button>
    ) : (
      <Button
        key="leave"
        ref={leaveRef}
        variant="secondary"
        size="lg"
        fullWidth
        onClick={onDismiss}
        disabled={loading}
        data-testid="confirm-dialog-close"
      >
        {closeLabel}
      </Button>
    )
  ) : outlinedDelete ? (
    // Destructive two-button confirm (owner 2026-12-08, parity with mobile): Delete is the outlined warm-red button
    // on top, Cancel the ONE filled moss button, full width, at the bottom.
    <Button
      key="leave"
      ref={leaveRef}
      variant="primary"
      size="lg"
      fullWidth
      onClick={onCancel}
      disabled={loading}
    >
      {cancelLabel}
    </Button>
  ) : !cancelIsAnswer ? (
    isDestructive ? (
      <Button
        key="leave"
        ref={leaveRef}
        variant="ghost"
        tone="neutral"
        onClick={onCancel}
        disabled={loading}
        className={leaveClass}
      >
        {cancelLabel}
      </Button>
    ) : (
      <Button
        key="leave"
        ref={leaveRef}
        variant="secondary"
        size="lg"
        fullWidth
        onClick={onCancel}
        disabled={loading}
      >
        {cancelLabel}
      </Button>
    )
  ) : null;
  const other = cancelIsAnswer ? (
    <Button
      key="other"
      variant="secondary"
      size={choice ? 'md' : 'lg'}
      fullWidth={!choice}
      onClick={onCancel}
      disabled={loading}
    >
      {cancelLabel}
    </Button>
  ) : null;
  const confirm = (
    <Button
      // Keyed: a dialog that turns from "loading" into a question must never hand focus to an answer.
      key="confirm"
      variant={outlinedDelete ? 'dangerOutline' : isDestructive ? 'dangerFilled' : 'primary'}
      size={choice ? 'md' : 'lg'}
      fullWidth={!choice}
      onClick={handleConfirm}
      disabled={disabled}
      loading={loading}
      offlineKind={offlineKind}
    >
      {confirmText}
    </Button>
  );

  return (
    <Modal
      title={title}
      onClose={onDismiss ?? onCancel}
      closeLabel={closeLabel ?? cancelLabel}
      hideClose={!withX}
      // With no ×, focus lands on the way out, never on an answer: where `onCancel` means something other
      // than "closed" (`onDismiss`), it stays on the panel.
      initialFocusRef={onDismiss ? undefined : leaveRef}
      // The one-row choice is wider (mockup 04 B), so the three controls share the row.
      size={choice ? 'md' : 'sm'}
      plain
      lead={mark ? <IconTile tone={mark.tone} name={mark.name} size={44} /> : undefined}
      closeOnBackdropClick={!isDestructive}
      dismissible={!loading}
    >
      <div
        className={
          typeof message === 'string'
            ? 'whitespace-pre-line break-words text-base text-ink-2'
            : 'break-words text-base text-ink-2'
        }
      >
        {message}
      </div>
      {/* `inline`: part of the body, not a pinned band (see Modal's footer notes). */}
      {choice ? (
        <div
          data-modal-footer="inline"
          data-layout="choice"
          className="mr-1 mt-2 flex shrink-0 flex-wrap-reverse justify-end gap-3 max-[479px]:flex-col-reverse [&_button]:px-5"
        >
          {leave}
          {other}
          {confirm}
        </div>
      ) : (
        <div data-modal-footer="inline" data-layout="card" className="mr-1 mt-2 flex shrink-0 flex-col gap-3">
          {isDestructive ? (
            <>
              {confirm}
              {other}
              {leave}
            </>
          ) : (
            // Non-destructive: Cancel first (the escape), then the other answer, then the filled primary last, so the
            // two real answers sit together (owner, final 2026-12-09; same order in the DOM).
            <>
              {leave}
              {other}
              {confirm}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
