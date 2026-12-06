import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, TEXT_CLASS, TextField } from '@/components/ui';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { setFirstRunDraft, type FirstRunRelationship } from '@/lib/firstRunDraft';

/**
 * 1.4.6 page 3 (mock 03 / 10-web): "What is their first name?". Typing-page rules: short title, no subtitle, ONE
 * field and Continue directly under it (`md`, no pinned footer), Enter continues. A blank or spaces-only name never
 * continues. Autofill off (it is THEIR name, not the person's own). Max 50 (profile limit).
 */
export const NAME_MAX = 50;


export function FirstRunNameStep({
  relationship,
  initialName = '',
  onDone,
}: {
  relationship: FirstRunRelationship | null;
  initialName?: string;
  onDone: () => void;
}): ReactElement {
  const { t } = useTranslation('circles');
  const [name, setName] = useState(initialName);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const trimmed = name.trim();

  useEffect(() => {
    firstRunFunnel.viewed('name');
    headingRef.current?.focus();
  }, []);

  const submit = (event?: FormEvent): void => {
    event?.preventDefault();
    if (!trimmed) {
      firstRunFunnel.failed('name', 'validation');
      return;
    }
    setFirstRunDraft({
      recipientName: trimmed,
      isSelfCare: false,
      relationship: relationship && relationship !== 'self' ? relationship : 'someone',
    });
    firstRunFunnel.completed('name');
    onDone();
  };

  // Literal keys (the translation-key guard resolves each one statically).
  const placeholder =
    relationship === 'parent'
      ? t('create.personalizedPlaceholder.parent')
      : relationship === 'partner'
        ? t('create.personalizedPlaceholder.spouse')
        : relationship === 'child'
          ? t('create.personalizedPlaceholder.child')
          : t('create.personalizedPlaceholder.other');

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="first-run-name">
      <h1
        ref={headingRef}
        id="first-run-name-heading"
        tabIndex={-1}
        className={`${TEXT_CLASS.pageTitle} m-0 outline-none`}
      >
        {t('firstRun.v146.name.title')}
      </h1>
      <TextField
        id="first-run-recipient-name"
        name="recipient_first_name"
        label={<span className="sr-only">{t('firstRun.v146.name.title')}</span>}
        placeholder={placeholder}
        autoComplete="off"
        autoCorrect="off"
        maxLength={NAME_MAX}
        value={name}
        onChange={(e) => setName(e.target.value)}
        data-testid="fr-name-input"
      />
      <Button type="submit" size="md" fullWidth disabled={!trimmed} data-testid="fr-name-continue">
        {t('firstRun.continue')}
      </Button>
    </form>
  );
}
