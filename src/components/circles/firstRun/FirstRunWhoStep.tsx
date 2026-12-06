import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { TEXT_CLASS } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { setFirstRunDraft, updateFirstRunDraft, type FirstRunRelationship } from '@/lib/firstRunDraft';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { FirstRunRows } from './FirstRunRows';

/**
 * 1.4.6 page 2 (mock 03): "Who are you caring for?" as tap rows. A parent / My partner / My child / Someone else go
 * on to their first name; "It's for me" (with "Track your own care. Invite help later.") skips it. The relationship
 * only changes wording: it is kept in the draft (lib/firstRunDraft), never sent to the server or analytics (only
 * `is_self_care`). The host decides what comes next.
 */
export interface FirstRunWhoStepProps {
  /** `first_run_recipient_viewed.entry`: 'web' signed out, 'signed_in' on the circle picker. */
  entry?: 'welcome' | 'web' | 'signed_in';
  onDone: (answer: { isSelfCare: boolean; relationship: FirstRunRelationship }) => void;
  /** Runs before an answer is stored; false keeps the page (the signed-in consent gate). */
  beforeAnswer?: () => Promise<boolean>;
}

const ROWS: Array<{ id: FirstRunRelationship; key: string; testId: string }> = [
  { id: 'parent', key: 'firstRun.v146.who.parent', testId: 'fr-who-parent' },
  { id: 'partner', key: 'firstRun.v146.who.partner', testId: 'fr-who-partner' },
  { id: 'child', key: 'firstRun.v146.who.child', testId: 'fr-who-child' },
  { id: 'someone', key: 'firstRun.v146.who.someoneElse', testId: 'fr-who-someone' },
];

export function FirstRunWhoStep({ entry = 'web', onDone, beforeAnswer }: FirstRunWhoStepProps): ReactElement {
  const { t } = useTranslation('circles');
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    Analytics.firstRunRecipientViewed(entry);
    firstRunFunnel.viewed('who');
    headingRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  const pick = async (id: string): Promise<void> => {
    if (beforeAnswer && !(await beforeAnswer())) return;
    const relationship = id as FirstRunRelationship;
    if (relationship === 'self') {
      setFirstRunDraft({ recipientName: null, isSelfCare: true, relationship: 'self' });
    } else {
      updateFirstRunDraft({ relationship });
    }
    Analytics.firstRunRecipientSubmitted(relationship === 'self');
    firstRunFunnel.completed('who');
    onDone({ isSelfCare: relationship === 'self', relationship });
  };

  return (
    <div className="flex flex-col gap-5" data-testid="first-run-who">
      <h1
        ref={headingRef}
        id="first-run-who-heading"
        tabIndex={-1}
        className={`${TEXT_CLASS.pageTitle} m-0 outline-none`}
      >
        {t('create.whoCaringFor')}
      </h1>
      <FirstRunRows
        labelledBy="first-run-who-heading"
        onPick={(id) => void pick(id)}
        options={[
          ...ROWS.map((r) => ({ id: r.id, label: t(r.key), testId: r.testId })),
          {
            id: 'self',
            label: t('firstRun.who.forMe'),
            sub: t('firstRun.v146.who.forMeSub'),
            icon: 'person-outline',
            tone: 'moss',
            iconSize: 36,
            testId: 'fr-who-self',
          },
        ]}
      />
    </div>
  );
}
