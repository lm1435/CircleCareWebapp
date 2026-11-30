import { useEffect, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Card, Text } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { settingsPath } from '@/lib/settingsSections';
import { readFirstRunRequired } from '@/lib/firstRunRequired';
import { claimNoteShown, dismissTipsNote, tipsForcedOff, tipsNoteVisible, tipsOfferVisible, useTipsStore } from './tipsStore';
import { TipsOffer } from './TipsOffer';
import { TipsReplayButton, useReplayVisible } from './TipsReplayButton';


/**
 * THE TODAY SLOT (owner 2026-11-29, "FINAL DECISIONS"). The Tips on/off switch lives ONLY in Settings. By mode:
 * `ask` and the offer open (`tips_offer_open`) = the one-time question; `on` = a quiet "Replay tips" button (inside the
 * period); `off` with `tips_note_until` in the future = the note "Tips are off. Turn them back on in Settings."; else
 * nothing. Hidden when the backend does not support tips.
 */
export function TipsRow(): ReactElement | null {
  const supported = useTipsStore((s) => s.supported);
  const noteUntil = useTipsStore((s) => s.noteUntil);
  const noteDismissedFor = useTipsStore((s) => s.noteDismissedFor);
  const mode = useTipsStore((s) => s.mode);
  const asking = useTipsStore((s) => tipsOfferVisible(s, 'today'));
  const forced = tipsForcedOff();
  // While the REQUIRED first run is open, its item form owns the question (Today is only behind it): never twice.
  const hiddenByFirstRun = asking && readFirstRunRequired() !== null;
  const view: 'none' | 'offer' | 'replay' | 'note' = forced
    ? 'none'
    : asking
      ? hiddenByFirstRun
        ? 'none'
        : 'offer'
      : mode === 'on'
        ? 'replay'
        : tipsNoteVisible({ supported, mode, noteUntil, noteDismissedFor })
          ? 'note'
          : 'none';


  if (view === 'none') return null;
  // `ask` mode, not answered yet: the question is the slot's content (same place, same alignment).
  if (view === 'offer') return <TipsOffer surface="today" className="mx-5 mb-5" />;
  if (view === 'note') return <TipsPeriodEndedNote />;
  return <TodayReplaySlot />;
}

/** The `on` slot: the quiet Replay button, in a row only while the button itself is showing (no empty gap otherwise). */
function TodayReplaySlot(): ReactElement | null {
  const visible = useReplayVisible('today');
  if (!visible) return null;
  return (
    <div data-testid="tips-row" className="mx-5 mb-5 flex min-h-[44px] items-center">
      <TipsReplayButton surface="today" guide="today" className="-ml-4" />
    </div>
  );
}

/** "Tips are off. Turn them back on in Settings." in the slot for a few days after the period ended by itself, then gone. */
function TipsPeriodEndedNote(): ReactElement {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  // Once per period in this browser (a re-render, a later visit or a reload does not count it again).
  useEffect(() => {
    if (claimNoteShown()) Analytics.tipsPeriodEndedNoteShown();
  }, []);
  return (
    <Card
      variant="filled"
      padding="none"
      data-testid="tips-note"
      className="mx-5 mb-5 flex min-h-[64px] flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1.5"
    >
      <Text variant="label" as="p" className="m-0">
        {t('tips.note.title')}
      </Text>
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          tone="neutral"
          data-testid="tips-note-open"
          onClick={() => {
            Analytics.tipsNoteAction({ action: 'open_settings' });
            navigate(settingsPath('tips'), { state: { focusTipsSwitch: true } });
          }}
        >
          {t('tips.note.open')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          data-testid="tips-note-dismiss"
          onClick={() => {
            Analytics.tipsNoteAction({ action: 'dismiss' });
            dismissTipsNote();
          }}
        >
          {t('tips.note.gotIt')}
        </Button>
      </div>
    </Card>
  );
}
