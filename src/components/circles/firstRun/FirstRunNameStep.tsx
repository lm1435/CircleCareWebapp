import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, TextField } from '@/components/ui';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { setFirstRunDraft, type FirstRunRelationship } from '@/lib/firstRunDraft';

import { WarmHeading } from './WarmHeading';
/**
 * 1.4.6 page 3 (mock 03 / 10-web): "What is their first name?". Typing-page rules: short title, one supporting line, ONE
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
  const { t } = useTranslation(['circles', 'auth']);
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

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="first-run-name">
      <WarmHeading ref={headingRef} id="first-run-name-heading" subtitle={t('firstRun.v146.sub.name')}>
        {t('firstRun.v146.name.title')}
      </WarmHeading>
      <TextField
        id="first-run-recipient-name"
        name="recipient_first_name"
        label={<span className="sr-only">{t('firstRun.v146.name.title')}</span>}
        // Never the question again, and never "Mom, Dad" under a question that asks for a first name.
        placeholder={t('auth:signup.firstNamePlaceholder')}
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
