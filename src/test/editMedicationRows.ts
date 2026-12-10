import { fireEvent, screen } from '@testing-library/react';

/**
 * EDIT MEDICATION, FOLDED ROWS (1.4.6): on an edit, "When?" and "What time?" are summary rows whose panels are
 * `hidden` until opened. Suites that drive those controls on an edit open both first (a no-op on a new
 * medication, which has no rows).
 */
export function openEditMedicationRows(): void {
  for (const id of ['edit-when-row', 'edit-times-row']) {
    const row = screen.queryByTestId(id);
    if (row && row.getAttribute('aria-expanded') !== 'true') fireEvent.click(row);
  }
}

/**
 * An edit's time: the opened time's "Change time" is a picker over the hidden `#scheduled_time` (the edit has no
 * chips any more). `clock` is the recipient's `HH:MM`, what a chip of that time used to save.
 */
export function changeEditTime(clock: string): void {
  openEditMedicationRows();
  const input = document.getElementById('scheduled_time') as HTMLInputElement | null;
  if (!input) throw new Error('changeEditTime: no #scheduled_time on the form');
  fireEvent.change(input, { target: { value: clock } });
}

/** The recipient clock each preset chip saved. */
export const CHIP_CLOCK = { Morning: '08:00', Midday: '12:00', Evening: '18:00', Bedtime: '21:00' } as const;
