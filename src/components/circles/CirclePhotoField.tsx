import { useId, useRef, useState, type ChangeEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Button } from '@/components/ui';
import { INPUT_ERROR } from '@/components/ui/inputStyles';
import { CIRCLE_PHOTO_ACCEPT, circlePhotoMaxLabel, prepareCirclePhoto } from '@/api/circlePhoto';

export interface CirclePhotoFieldProps {
  /** What to show: an object URL of a newly picked file, or the stored photo's signed URL; null = no photo. */
  previewUrl: string | null;
  name: string;
  /** The shared color, shown when there is no photo. */
  colorKey: string | null;
  onPick: (file: File) => void;
  onRemove: () => void;
  disabled?: boolean;
}

/**
 * The care recipient's photo: add / change / remove (mobile twin: the photo row of Edit circle, same wording).
 * The native file input stays in the DOM, labelled, and the visible "Change photo" Button forwards its click.
 * The image is always re-encoded (800 px, JPEG, metadata stripped, under the bucket's 512 KB); a refusal is said
 * inline, never as a toast. The preview is the avatar itself, so removing the photo shows the color at once.
 */
export function CirclePhotoField({
  previewUrl,
  name,
  colorKey,
  onPick,
  onRemove,
  disabled = false,
}: CirclePhotoFieldProps): ReactElement {
  const { t } = useTranslation('circles');
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const errorId = `${id}-error`;

  async function handleChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    setPreparing(true);
    const prepared = await prepareCirclePhoto(picked);
    setPreparing(false);
    if ('problem' in prepared) {
      setError(prepared.problem === 'type' ? t('edit.photoTypeError') : t('edit.photoSizeError', { size: circlePhotoMaxLabel() }));
      return;
    }
    setError(null);
    onPick(prepared.file);
  }

  const busy = disabled || preparing;
  return (
    <div className="flex items-center gap-4" data-testid="circle-photo-field">
      <Avatar size="lg" name={name} photoUrl={previewUrl} colorKey={colorKey} />
      <div className="flex min-w-0 flex-col items-start gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="circle-photo-change"
            busy={busy}
            loading={preparing}
            aria-describedby={error ? errorId : undefined}
            onClick={() => inputRef.current?.click()}
          >
            {t('edit.photoChange')}
          </Button>
          {previewUrl ? (
            <Button
              type="button"
              variant="ghost"
              tone="neutral"
              size="sm"
              data-testid="circle-photo-remove"
              busy={busy}
              onClick={() => {
                setError(null);
                onRemove();
              }}
            >
              {t('edit.photoRemove')}
            </Button>
          ) : null}
        </div>
        <input
          ref={inputRef}
          type="file"
          data-testid="circle-photo-input"
          // Hidden from assistive technology: the Button above is the ONE control named "Change photo".
          aria-hidden="true"
          accept={CIRCLE_PHOTO_ACCEPT}
          disabled={busy}
          // The Button above is the keyboard / screen-reader control; this one is driven through it.
          tabIndex={-1}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => void handleChange(e)}
          className="sr-only"
        />
        {error ? (
          <p id={errorId} role="alert" data-testid="circle-photo-error" className={INPUT_ERROR}>
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
