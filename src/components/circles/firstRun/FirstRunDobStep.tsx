import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, DateField } from '@/components/ui';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { updateFirstRunDraft } from '@/lib/firstRunDraft';
import { DOB_MIN_YMD, isUsableDob } from '@/lib/firstRunDob';
import { localDateIn } from '@/lib/firstRunItem';
import { WarmHeading } from './WarmHeading';

/**
 * "When was Rosa born?" (owner 2026-12-07; mobile FirstRunDobScreen). Optional: Continue needs a real past date,
 * "Skip for now" saves none. The app's own DateField, whose value is the literal YYYY-MM-DD (no time zone shift).
 * Analytics only ever learns added or skipped (the funnel), never the date.
 */
export function FirstRunDobStep({
  recipientName,
  isSelfCare,
  initialDob = '',
  onDone,
}: {
  recipientName: string | null;
  isSelfCare: boolean;
  initialDob?: string;
  onDone: () => void;
}): ReactElement {
  const { t } = useTranslation(['circles']);
  const [dob, setDob] = useState(initialDob);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const today = localDateIn();
  const usable = isUsableDob(dob, today);

  useEffect(() => {
    firstRunFunnel.viewed('dob');
    headingRef.current?.focus();
  }, []);

  const leave = (value: string | null): void => {
    updateFirstRunDraft({ recipientDob: value ?? undefined });
    if (value) firstRunFunnel.completed('dob');
    else firstRunFunnel.skipped('dob');
    onDone();
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (usable) leave(dob);
  };

  const placeholder = t('firstRun.v146.dob.placeholder');

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="first-run-dob">
      <WarmHeading
        ref={headingRef}
        id="first-run-dob-heading"
        subtitle={isSelfCare ? t('firstRun.v146.dob.subSelf') : t('firstRun.v146.dob.sub')}
      >
        {isSelfCare ? t('firstRun.v146.dob.titleSelf') : t('firstRun.v146.dob.title', { name: recipientName ?? '' })}
      </WarmHeading>
      {/* A date input has no placeholder of its own: the words sit over it until a date is there or it has focus. */}
      <div className="cc-fr-dob relative" data-empty={dob ? undefined : 'true'}>
        <DateField
          id="fr-dob"
          label={<span className="sr-only">{placeholder}</span>}
          value={dob}
          min={DOB_MIN_YMD}
          max={today}
          onChange={(e) => setDob(e.target.value)}
          data-testid="fr-dob-input"
        />
        {dob ? null : (
          <span aria-hidden="true" className="cc-fr-dob-placeholder" data-testid="fr-dob-placeholder">
            {placeholder}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <Button type="submit" size="md" fullWidth disabled={!usable} data-testid="fr-dob-continue">
          {t('firstRun.continue')}
        </Button>
        <Button type="button" variant="ghost" size="md" fullWidth onClick={() => leave(null)} data-testid="fr-dob-skip">
          {t('firstRun.v146.item.skip')}
        </Button>
      </div>
    </form>
  );
}
