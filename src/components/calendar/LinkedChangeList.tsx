import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChangeLine, ChangeRow } from '@/utils/linkedChangeRows';

/** A time added in this save (it takes the new values, whichever answer is chosen). */
export interface NewTimeLine {
  time: string;
  /** "Every day · 400 mg · until Mar 31, 2027". */
  detail: string;
}

export interface LinkedChangeListProps {
  rows: readonly ChangeRow[];
  photo: { from: string | null; to: string | null } | null;
  added: readonly NewTimeLine[];
  discontinued: readonly { time: string }[];
}

function Row({ label, tone, testId, children }: { label: string; tone?: 'new'; testId: string; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-0.5 border-t border-line py-2" data-testid={testId}>
      <span className={`text-sm font-semibold ${tone === 'new' ? 'text-moss-deep' : 'text-ink-2'}`}>{label}</span>
      {children}
    </li>
  );
}

function Line({ line }: { line: ChangeLine }): ReactElement {
  const { t } = useTranslation('calendar');
  const time = line.time ? <span className="tabular-nums">{line.time}: </span> : null;
  if (!line.from && line.time) {
    // "6:00 AM · from tomorrow": the same separator as the mobile sheet.
    return (
      <span className="block text-ink">
        <span className="font-semibold tabular-nums">{line.time}</span> · {line.to}
      </span>
    );
  }
  if (!line.from) {
    return (
      <span className="block font-semibold text-ink">
        {time}
        {line.to}
      </span>
    );
  }
  return (
    <span className="block text-ink">
      {time}
      {/* The strike-through and the arrow are read as words. */}
      <span aria-hidden="true">
        <del className="text-ink-3">{line.from}</del>
        <span className="text-ink-3"> → </span>
        <ins className="font-semibold no-underline">{line.to}</ins>
      </span>
      <span className="sr-only">{t('linkedEdit.changeA11y', { from: line.from, to: line.to })}</span>
    </span>
  );
}

const THUMB = 'h-10 w-10 rounded-lg object-cover';

/**
 * "What changes": one flat list with hairlines, old → new, then the added and discontinued times
 * (docs/mocks-146/edit-times/13-change-sheet-6-web). Mobile draws the same list in its sheet.
 */
export function LinkedChangeList({ rows, photo, added, discontinued }: LinkedChangeListProps): ReactElement {
  const { t } = useTranslation('calendar');
  return (
    <div>
      <h3 className="m-0 mb-1 text-xs font-semibold uppercase tracking-wider text-ink-3">
        {t('linkedEdit.whatChanges')}
      </h3>
      <ul className="m-0 list-none border-b border-line p-0" data-testid="linked-changes">
        {rows.map((row) => (
          <Row key={row.field} label={row.label} testId={`linked-change-${row.field}`}>
            {row.field === 'photo' ? (
              <span className="mt-1 flex flex-wrap items-center gap-2">
                {photo?.from ? <img src={photo.from} alt="" className={THUMB} /> : null}
                {photo?.from && photo.to ? <span className="text-ink-3">→</span> : null}
                {photo?.to ? <img src={photo.to} alt="" className={THUMB} /> : null}
                <span className="text-sm text-ink-2">
                  {photo?.to ? t('linkedEdit.newPhoto') : t('linkedEdit.photoRemoved')}
                </span>
              </span>
            ) : (
              row.lines.map((line, i) => <Line key={line.time ?? i} line={line} />)
            )}
          </Row>
        ))}
        {added.map((x) => (
          <Row key={x.time} label={t('linkedEdit.newTimeEither')} tone="new" testId="linked-edit-new-time">
            <span className="text-ink">
              <strong className="whitespace-nowrap font-semibold tabular-nums">{x.time}</strong> · {x.detail}
            </span>
          </Row>
        ))}
        {discontinued.map((x) => (
          <Row key={x.time} label={t('linkedEdit.discontinuedEither')} testId="linked-edit-discontinued">
            <span className="text-ink">
              <strong className="whitespace-nowrap font-semibold tabular-nums">{x.time}</strong> ·{' '}
              {t('linkedEdit.noMoreDoses')}
            </span>
          </Row>
        ))}
      </ul>
    </div>
  );
}
