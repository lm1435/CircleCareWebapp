import { render, screen } from '@testing-library/react';
import '@/i18n';
import type { CalendarEvent } from '@/api/calendarEvents';
import { ToastProvider } from '@/components/ui';

vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));

const { TaskRow } = await import('../TaskRow');

// Design pass 1.4.4 (G3): completing a task eases like mobile (the colour fades, the strike draws in)
// instead of snapping. The strike is always in the cascade and only its colour changes, so the
// transition has something to animate; reduced motion removes the transition.

const TASK = {
  id: 'task-1',
  circle_id: 'circle-1',
  title: 'Refill pill box',
  event_type: 'task',
  scheduled_date: '2026-10-01',
  scheduled_time: '12:00:00',
  status: 'open',
  assigned_to: null,
  completed_at: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as CalendarEvent;

function titleEl(task: CalendarEvent, pending = false): HTMLElement {
  render(
    <ToastProvider>
      <TaskRow
        task={task}
        timezone="America/Denver"
        canEdit
        members={[]}
        onComplete={vi.fn()}
        onUndo={vi.fn()}
        onEdit={vi.fn()}
        isPendingComplete={pending}
      />
    </ToastProvider>
  );
  return screen.getAllByText('Refill pill box')[0] as HTMLElement;
}

describe('TaskRow completion transition', () => {
  it('P11: a completed task draws its strike (decoration-current) and mutes the colour, with a transition', () => {
    const el = titleEl({ ...TASK, completed_at: '2026-10-01T18:00:00Z' } as CalendarEvent);
    const target = el.closest('[class*="decoration-"]') as HTMLElement;
    expect(target).toHaveClass('line-through', 'decoration-current', 'text-ink-3');
    // Done keeps its strike in forced-colors too.
    expect(target).not.toHaveClass('forced-colors:no-underline');
    expect(target).toHaveClass('transition-colors', 'duration-normal');
  });

  it('P: a task pending completion already reads as done (optimistic), so the transition starts at once', () => {
    const el = titleEl(TASK, true);
    expect(el.closest('[class*="decoration-"]')).toHaveClass('decoration-current');
  });

  it('N: an open task shows no visible strike (its decoration colour is transparent) and keeps the ink colour', () => {
    const el = titleEl(TASK);
    const target = el.closest('[class*="decoration-"]') as HTMLElement;
    expect(target).toHaveClass('decoration-transparent');
    expect(target).not.toHaveClass('decoration-current');
    // Forced-colors would paint the transparent strike in the text colour: the line is removed there.
    expect(target).toHaveClass('forced-colors:no-underline');
    expect(target).not.toHaveClass('text-ink-3');
  });

  it('N10: the transition is removed for reduced motion', () => {
    const el = titleEl({ ...TASK, completed_at: '2026-10-01T18:00:00Z' } as CalendarEvent);
    expect(el.closest('[class*="decoration-"]')).toHaveClass('motion-reduce:transition-none');
  });
});
