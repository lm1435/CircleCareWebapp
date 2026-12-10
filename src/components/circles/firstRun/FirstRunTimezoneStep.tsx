import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon } from '@/components/ui';
import { TimezoneCombobox } from '@/components/circles/TimezoneCombobox';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { updateFirstRunDraft } from '@/lib/firstRunDraft';
import { detectBrowserZone, isPickableZone } from '@/lib/firstRunTimezone';
import { zoneOptionLabel } from '@/lib/timezoneOptions';
import { isSameTimezone } from '@/utils/timezone';
import { WarmHeading } from './WarmHeading';

/**
 * 1.4.6 page 3 (owner-approved mock, 2026-12-09): "Where does Rosa live?". Medication times follow the circle's
 * zone, so it is asked once, here, and sent with the create after sign-up (lib/firstRunTimezone has the data rule):
 *
 *   row 1  the zone the browser reports, in plain words ("Denver (GMT-7)"), "From your browser": the default.
 *          Kept = automatic: the draft holds NO zone and the create sends no `timezone` key.
 *   row 2  "Somewhere else": reveals the circle settings' own searchable picker (TimezoneCombobox) inline.
 *
 * The browser reports no usable zone: row 1 is not shown, the list opens with the search focused, and Continue
 * waits for a pick. Page view only for analytics (the funnel's `timezone` step): never the zone, never a name.
 */
export function FirstRunTimezoneStep({
  recipientName,
  initialZone,
  detectZone = detectBrowserZone,
  onDone,
}: {
  recipientName: string | null;
  /** A zone picked earlier (Back from the next page): "Somewhere else" opens with it chosen. */
  initialZone?: string;
  /** The browser's zone, or null when it has none (tests pass their own). */
  detectZone?: () => string | null;
  onDone: () => void;
}): ReactElement {
  const { t } = useTranslation('circles');
  const [browserZone] = useState(detectZone);
  const restored = isPickableZone(initialZone) && !isSameTimezone(initialZone, browserZone) ? initialZone : null;
  const [elsewhere, setElsewhere] = useState(browserZone === null || restored !== null);
  const [zone, setZone] = useState<string | null>(restored);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const browserRowRef = useRef<HTMLButtonElement>(null);
  const elsewhereRowRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef(false);
  const name = recipientName?.trim() ?? '';
  const title = name ? t('timezone.createLabel', { name }) : t('timezone.createLabelNoName');
  // Row 2 opened by a tap (not by a restore or a missing browser zone) moves focus to the search itself.
  const [focusSearch, setFocusSearch] = useState(browserZone === null);

  useEffect(() => {
    firstRunFunnel.viewed('timezone');
    // With the search focused on arrival (no browser zone), the heading must not steal it.
    if (browserZone !== null) headingRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  const canContinue = elsewhere ? zone !== null : browserZone !== null;

  const submit = (event?: FormEvent): void => {
    event?.preventDefault();
    if (!canContinue || doneRef.current) return;
    doneRef.current = true;
    // Absent = automatic. A zone equal to the browser's (however it was reached) is automatic too.
    const explicit = elsewhere && zone && !(browserZone && isSameTimezone(zone, browserZone)) ? zone : undefined;
    updateFirstRunDraft({ timezone: explicit });
    onDone();
  };

  const choose = (next: 'browser' | 'elsewhere'): void => {
    setElsewhere(next === 'elsewhere');
    setFocusSearch(next === 'elsewhere');
  };

  /** Radio group: the arrows move the choice and the focus (selection follows focus). */
  const onRowKeyDown = (event: KeyboardEvent): void => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const toElsewhere = !elsewhere;
    choose(toElsewhere ? 'elsewhere' : 'browser');
    (toElsewhere ? elsewhereRowRef : browserRowRef).current?.focus();
  };

  const rowClass =
    // card-shell-ok: a choice row (same box as the neighbouring answer rows), not a pill
    'flex min-h-[60px] w-full cursor-pointer items-center gap-3.5 rounded-xl border border-line bg-cream px-4 py-2.5 text-left text-ink transition-[color,background-color,border-color,transform] duration-fast hover:bg-bg-2 active:scale-[0.975] motion-reduce:active:scale-100 aria-checked:border-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-moss';

  const row = (
    key: 'browser' | 'elsewhere',
    checked: boolean,
    label: string,
    caption: string | null,
    ref: typeof browserRowRef,
    testId: string
  ): ReactElement => (
    <button
      ref={ref}
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={checked ? 0 : -1}
      data-fr-tz-row=""
      data-row-shape="card"
      data-testid={testId}
      className={rowClass}
      onClick={() => choose(key)}
      onKeyDown={onRowKeyDown}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-base font-medium">{label}</span>
        {caption ? <span className="mt-0.5 block text-sm text-ink-2">{caption}</span> : null}
      </span>
      {checked ? <Icon name="checkmark" size="inline" className="shrink-0" /> : null}
    </button>
  );

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="first-run-timezone">
      <WarmHeading ref={headingRef} id="first-run-timezone-heading" subtitle={t('firstRun.v146.sub.timezone')}>
        {title}
      </WarmHeading>
      {browserZone !== null ? (
        <div role="radiogroup" aria-labelledby="first-run-timezone-heading" className="flex flex-col gap-2.5">
          {row(
            'browser',
            !elsewhere,
            zoneOptionLabel(browserZone),
            t('firstRun.v146.timezone.fromBrowser'),
            browserRowRef,
            'fr-tz-browser'
          )}
          {row('elsewhere', elsewhere, t('firstRun.v146.timezone.elsewhere'), null, elsewhereRowRef, 'fr-tz-elsewhere')}
        </div>
      ) : null}
      {elsewhere ? (
        <TimezoneCombobox
          id="first-run-timezone-search"
          label={<span className="sr-only">{title}</span>}
          displayZone={zone ?? ''}
          selected={zone}
          onSelect={(next) => {
            if (next && isPickableZone(next)) setZone(next);
          }}
          autoFocus={focusSearch}
          testId="fr-tz-picker"
        />
      ) : null}
      <div className="flex flex-col gap-3.5">
        <Button type="submit" size="md" fullWidth disabled={!canContinue} data-testid="fr-tz-continue">
          {t('firstRun.continue')}
        </Button>
        <p className="m-0 text-sm text-ink-2" data-testid="fr-tz-note">
          {t('firstRun.v146.timezone.note')}
        </p>
      </div>
    </form>
  );
}
