import { useEffect, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Card, Text, Toggle } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { settingsPath } from '@/lib/settingsSections';
import { readFirstRunRequired } from '@/lib/firstRunRequired';
import { dismissTipsNote, markTipsRowShown, setTipsEnabled, tipsForcedOff, tipsNoteVisible, useTipsStore } from './tipsStore';
import { TipsOffer } from './TipsOffer';

/** Is the Today "Tips" row still due? Pure, so the day-30 rule is testable with a fixed clock. */
export function tipsRowVisible(p: { supported: boolean; rowUntil: string | null; now: number }): boolean {
  if (!p.supported || !p.rowUntil) return false;
  const until = Date.parse(p.rowUntil);
  return Number.isFinite(until) && p.now < until;
}

/**
 * The compact "Tips" row with a switch under Today's title, for the account's first 30 days
 * (`tips_row_until` from the backend). After that the switch lives only in Settings. Hidden when the backend does
 * not support tips (the fields are absent).
 */
export function TipsRow({ now = Date.now() }: { now?: number }): ReactElement | null {
  const { t } = useTranslation('common');
  const supported = useTipsStore((s) => s.supported);
  const enabled = useTipsStore((s) => s.enabled);
  const rowUntil = useTipsStore((s) => s.rowUntil);
  const noteUntil = useTipsStore((s) => s.noteUntil);
  const rowShown = useTipsStore((s) => s.rowShown);
  const noteDismissed = useTipsStore((s) => s.noteDismissed);
  const asking = useTipsStore((s) => s.mode === 'ask' && !s.answered);
  const forced = tipsForcedOff();
  const rowDue = !forced && tipsRowVisible({ supported, rowUntil, now });
  // While the REQUIRED first run is open, its item form owns the question (Today is only behind it): never twice.
  const hiddenByFirstRun = rowDue && asking && readFirstRunRequired() !== null;
  const view: 'none' | 'offer' | 'switch' | 'note' = forced
    ? 'none'
    : rowDue
      ? hiddenByFirstRun
        ? 'none'
        : asking
          ? 'offer'
          : 'switch'
      : tipsNoteVisible({ supported, rowUntil, noteUntil, rowShown, noteDismissed, now })
        ? 'note'
        : 'none';

  // The row (switch or question) was shown in this browser: only then may the note follow it later.
  useEffect(() => {
    if (view === 'offer' || view === 'switch') markTipsRowShown();
  }, [view]);

  if (view === 'none') return null;
  // `ask` mode, not answered yet: the question takes the switch's place (same row, same alignment).
  if (view === 'offer') return <TipsOffer surface="today" className="mx-5 mb-5" />;
  if (view === 'note') return <TipsMovedNote />;
  return (
    <Card variant="filled" padding="none" data-testid="tips-row" className="mx-5 mb-5 flex min-h-[64px] items-center px-4 py-1.5">
      <div className="w-full">
        <Toggle
          id="today-tips-switch"
          checked={enabled}
          onChange={(next) => setTipsEnabled(next, 'today')}
          label={t('tips.switch.label')}
          hint={t('tips.switch.hint')}
          compact
        />
      </div>
    </Card>
  );
}

/** "Tips are in Settings now." in the row's place for a few days after the row ends, then gone. */
function TipsMovedNote(): ReactElement {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  useEffect(() => {
    Analytics.tipsMovedNoteShown();
  }, []);
  return (
    <Card
      variant="filled"
      padding="none"
      data-testid="tips-moved-note"
      className="mx-5 mb-5 flex min-h-[64px] flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1.5"
    >
      <Text variant="label" as="p" className="m-0">
        {t('tips.moved.title')}
      </Text>
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          tone="neutral"
          data-testid="tips-moved-open"
          onClick={() => {
            Analytics.tipsMovedNoteAction({ action: 'open_settings' });
            navigate(settingsPath('tips'), { state: { focusTipsSwitch: true } });
          }}
        >
          {t('tips.moved.open')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          data-testid="tips-moved-dismiss"
          onClick={() => {
            Analytics.tipsMovedNoteAction({ action: 'dismiss' });
            dismissTipsNote();
          }}
        >
          {t('tips.moved.gotIt')}
        </Button>
      </div>
    </Card>
  );
}
