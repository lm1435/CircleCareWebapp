// 1.4.6 shared empty state ("Start here"): positive and negative cases, EN + ES.
import { fireEvent, render, screen } from '@testing-library/react';
import '@/i18n';
import { StartHere } from '../StartHere';
import { Analytics } from '@/lib/analytics';
import en from '@/i18n/en/common.json';
import es from '@/i18n/es/common.json';

const base = {
  title: 'What Rosa takes, and when',
  body: 'Anyone in the circle can mark a dose as taken.',
  viewOnlyBody: 'Medications the care team adds will show up here.',
  examples: [{ title: 'Metformin', meta: '8:00 AM', tone: 'clay' as const }],
};

describe('StartHere', () => {
  it('positive: eyebrow, title, sentence, example and ONE button that fires', () => {
    const onClick = vi.fn();
    render(<StartHere {...base} cta={{ label: 'Add medication', onClick, testId: 'cta' }} />);
    expect(screen.getByText('Start here')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: base.title })).toBeInTheDocument();
    expect(screen.getByText(base.body)).toBeInTheDocument();
    expect(screen.getByText('Metformin')).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('cta'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('negative: view-only gets the read-only sentence and NO button', () => {
    render(<StartHere {...base} viewOnly cta={{ label: 'Add medication', onClick: vi.fn(), testId: 'cta' }} />);
    expect(screen.queryByTestId('cta')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(base.viewOnlyBody)).toBeInTheDocument();
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
    expect(screen.queryByText('Start here')).not.toBeInTheDocument();
    expect(screen.queryByText(base.body)).not.toBeInTheDocument();
  });

  it('negative: no example frame when none is given', () => {
    render(<StartHere title="t" body="b" />);
    expect(screen.queryByTestId('start-here-example')).not.toBeInTheDocument();
  });

  it('negative: extra links are hidden from a view-only member', () => {
    const { rerender } = render(<StartHere {...base}><a href="#x">link-x</a></StartHere>);
    expect(screen.getByText('link-x')).toBeInTheDocument();
    rerender(<StartHere {...base} viewOnly><a href="#x">link-x</a></StartHere>);
    expect(screen.queryByText('link-x')).not.toBeInTheDocument();
  });
});

describe('startHere strings (EN + ES)', () => {
  const keys = (o: Record<string, unknown>, p = ''): string[] =>
    Object.entries(o).flatMap(([k, v]) =>
      typeof v === 'object' && v !== null ? keys(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`],
    );
  it('ES has every EN key and the sentences are translated', () => {
    const enKeys = keys((en as { startHere: Record<string, unknown> }).startHere);
    expect(enKeys.length).toBeGreaterThan(40);
    expect(keys((es as { startHere: Record<string, unknown> }).startHere).sort()).toEqual(enKeys.sort());
    expect((es as any).startHere.meds.body).not.toBe((en as any).startHere.meds.body);
    expect((es as any).startHere.activity.title).toBe('Lo que ha pasado');
  });
});

describe('StartHere analytics', () => {
  afterEach(() => vi.restoreAllMocks());

  it('positive: viewed fires once on mount and the action fires on the button, with enums/booleans only', () => {
    const viewed = vi.spyOn(Analytics, 'startHereViewed').mockImplementation(() => undefined);
    const tapped = vi.spyOn(Analytics, 'startHereActionTapped').mockImplementation(() => undefined);
    const { rerender } = render(
      <StartHere {...base} surface="medications" cta={{ label: 'Add medication', onClick: vi.fn(), testId: 'cta' }} />
    );
    rerender(<StartHere {...base} surface="medications" cta={{ label: 'Add medication', onClick: vi.fn(), testId: 'cta' }} />);
    expect(viewed).toHaveBeenCalledTimes(1);
    expect(viewed).toHaveBeenCalledWith('medications', false);
    fireEvent.click(screen.getByTestId('cta'));
    expect(tapped).toHaveBeenCalledWith('medications');
    // No free text: every argument is an enum value or a boolean.
    for (const call of [...viewed.mock.calls, ...tapped.mock.calls]) {
      for (const arg of call) expect(['string', 'boolean']).toContain(typeof arg);
      expect(String(call[0])).not.toContain(base.title);
    }
  });

  it('negative: view-only fires viewed with view_only=true and NEVER the action; no surface fires nothing', () => {
    const viewed = vi.spyOn(Analytics, 'startHereViewed').mockImplementation(() => undefined);
    const tapped = vi.spyOn(Analytics, 'startHereActionTapped').mockImplementation(() => undefined);
    render(<StartHere {...base} surface="tasks" viewOnly cta={{ label: 'x', onClick: vi.fn(), testId: 'cta' }} />);
    expect(viewed).toHaveBeenCalledWith('tasks', true);
    expect(tapped).not.toHaveBeenCalled();
    viewed.mockClear();
    render(<StartHere {...base} />);
    expect(viewed).not.toHaveBeenCalled();
  });
});
