import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { updateProfile } from '@/api/users';
import { Button, TEXT_CLASS, TextField } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { firstRunFailReason, firstRunFunnel, getFirstRunPath } from '@/lib/firstRunFunnel';
import { useAuthStore } from '@/store/authStore';
import { NAME_MAX } from './FirstRunNameStep';

/**
 * 1.4.6 "What's your first name?" (contract decision 7): after sign-in, before the circle is created, ONLY when
 * GET /users/me has no first name (Apple sends it only the first time; never decided from the session object).
 * No back. Never prefilled (never the email prefix). Autofill ON (`given-name`): it is the person's OWN name.
 * Saved with PATCH /users/me (max 50). Typing-page rules: Continue directly under the field, Enter continues.
 */
export function OwnFirstNameStep({ onDone }: { onDone: (firstName: string) => void }): ReactElement {
  const { t } = useTranslation(['circles', 'auth', 'common']);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const trimmed = name.trim();

  useEffect(() => {
    firstRunFunnel.viewed('own_name');
    const path = getFirstRunPath();
    Analytics.firstRunOwnNameAsked(path === 'apple' || path === 'google' ? path : 'email');
    headingRef.current?.focus();
  }, []);

  const submit = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    if (!trimmed || saving) {
      if (!trimmed) firstRunFunnel.failed('own_name', 'validation');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const user = await updateProfile({ first_name: trimmed.slice(0, NAME_MAX) });
      const current = useAuthStore.getState().user;
      if (current) useAuthStore.setState({ user: { ...current, first_name: user.first_name ?? trimmed } });
      firstRunFunnel.completed('own_name');
      onDone(user.first_name ?? trimmed);
    } catch (err) {
      firstRunFunnel.failed('own_name', firstRunFailReason(err));
      setError(t('common:errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      noValidate
      className="mx-auto flex w-full max-w-[480px] flex-col gap-4 pt-2 md:pt-8"
      data-testid="first-run-own-name"
    >
      <h1
        ref={headingRef}
        id="first-run-own-name-heading"
        tabIndex={-1}
        className={`${TEXT_CLASS.pageTitle} m-0 outline-none`}
      >
        {t('circles:firstRun.v146.ownName.title')}
      </h1>
      <TextField
        id="first-run-own-name"
        name="given-name"
        label={<span className="sr-only">{t('auth:signup.firstNameLabel')}</span>}
        placeholder={t('auth:signup.firstNamePlaceholder')}
        autoComplete="given-name"
        maxLength={NAME_MAX}
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={error ?? undefined}
        data-testid="fr-own-name-input"
      />
      <Button type="submit" size="md" fullWidth disabled={!trimmed} loading={saving} data-testid="fr-own-name-continue">
        {t('circles:firstRun.continue')}
      </Button>
    </form>
  );
}
