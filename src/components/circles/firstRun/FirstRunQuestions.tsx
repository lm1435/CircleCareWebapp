import { useState, type ReactElement, type ReactNode } from 'react';
import { peekFirstRunDraft } from '@/lib/firstRunDraft';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import type { FirstRunFunnelStep } from '@/lib/analytics';
import { FirstRunTopBar } from './FirstRunTopBar';
import { FirstRunWhoStep } from './FirstRunWhoStep';
import { FirstRunNameStep } from './FirstRunNameStep';
import { FirstRunNeedStep } from './FirstRunNeedStep';
import { FirstRunItemStep } from './FirstRunItemStep';

/**
 * 1.4.6 pages 2 to 5, in order: who > their first name (skipped for "It's for me") > what they need first > the
 * first item (or Skip for now). Everything goes to the draft (lib/firstRunDraft); nothing is sent. The host shows
 * what comes after (the account page signed out; the circle forming when already signed in).
 *
 * The back arrow walks back one page; on the first page it calls `onExit`. Progress: who 1, name 2, need 3, item 4.
 */
export type QuestionStage = 'who' | 'name' | 'need' | 'item';

export interface FirstRunQuestionsProps {
  entry: 'web' | 'signed_in';
  /** Back on the first page. */
  onExit: () => void;
  /** The item page was answered (added or skipped). */
  onDone: () => void;
  /** Where to start (Back from the account page returns to the item). */
  initialStage?: QuestionStage;
  /** Extra content under the "who" rows (the invite-code door). */
  whoFooter?: ReactNode;
  /** Runs before the "who" answer is stored (the signed-in Terms/health gate); false keeps the page. */
  whoGate?: () => Promise<boolean>;
}

const FUNNEL: Record<QuestionStage, FirstRunFunnelStep> = {
  who: 'who',
  name: 'name',
  need: 'need',
  item: 'first_item',
};
const STEP: Record<QuestionStage, number> = { who: 1, name: 2, need: 3, item: 4 };
/** Self-care (mock 07): who 1/4, need 2/4, item 3/4, account 4/4. */
const SELF_STEP: Record<QuestionStage, number> = { who: 1, name: 2, need: 2, item: 3 };

export function FirstRunQuestions({
  entry,
  onExit,
  onDone,
  initialStage = 'who',
  whoFooter,
  whoGate,
}: FirstRunQuestionsProps): ReactElement {
  const [stage, setStage] = useState<QuestionStage>(initialStage);
  const draft = peekFirstRunDraft();

  const back = (): void => {
    firstRunFunnel.back(FUNNEL[stage]);
    if (stage === 'who') onExit();
    else if (stage === 'name') setStage('who');
    else if (stage === 'need') setStage(draft?.isSelfCare ? 'who' : 'name');
    else setStage('need');
  };

  return (
    <div className="flex flex-col" data-testid="first-run-questions" data-stage={stage}>
      {draft?.isSelfCare === true && stage !== 'who' ? (
        <FirstRunTopBar onBack={back} step={SELF_STEP[stage]} total={4} />
      ) : (
        <FirstRunTopBar onBack={back} step={STEP[stage]} />
      )}
      {stage === 'who' && (
        <>
          <FirstRunWhoStep
            entry={entry}
            beforeAnswer={whoGate}
            onDone={({ isSelfCare }) => setStage(isSelfCare ? 'need' : 'name')}
          />
          {whoFooter}
        </>
      )}
      {stage === 'name' && (
        <FirstRunNameStep
          relationship={draft?.relationship ?? null}
          initialName={draft?.isSelfCare ? '' : (draft?.recipientName ?? '')}
          onDone={() => setStage('need')}
        />
      )}
      {stage === 'need' && <FirstRunNeedStep onDone={() => setStage('item')} />}
      {stage === 'item' && (
        <FirstRunItemStep
          need={draft?.need ?? 'medication'}
          recipientName={draft?.recipientName ?? null}
          isSelfCare={draft?.isSelfCare === true}
          onDone={() => onDone()}
        />
      )}
    </div>
  );
}
