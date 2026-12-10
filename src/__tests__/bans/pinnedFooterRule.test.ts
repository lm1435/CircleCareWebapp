/**
 * 1.4.6 footer rule (owner 12-05), web half of mobile's pinnedFooterRule: on a narrow screen a dialog pins
 * nothing unless it passes `secondaryAction` (long form: ONE pinned primary). This pins that census.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..');

const PINS_ONE = [
  'components/calendar/AddEventModal.tsx',
  'components/notes/NoteFormModal.tsx',
  'components/shifts/ShiftFormModal.tsx',
];

const PINS_NOTHING = [
  'components/documents/DocumentEditModal.tsx',
  'components/documents/DocumentUploadModal.tsx',
  'components/emergency/EditContactModal.tsx',
  'components/emergency/EditDoctorModal.tsx',
  'components/emergency/EditInsuranceModal.tsx',
  'components/emergency/EditMedicalInfoModal.tsx',
  'components/vitals/VitalFormModal.tsx',
];

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : files(path);
    return e.name.endsWith('.tsx') ? [path] : [];
  });

// `EmptyState` has its own unrelated `secondaryAction`, so only files that render a `Modal` count.
const opts = (code: string): boolean => /<Modal\b/.test(code) && /\bsecondaryAction=\{/.test(code);

describe('pinned dialog footers (1.4.6)', () => {
  it('only the long add / edit forms keep a pinned button on a narrow screen', () => {
    const found = files(SRC)
      .filter((f) => opts(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f))
      .sort();
    expect(found).toEqual(PINS_ONE);
  });

  it.each(PINS_NOTHING)('NEGATIVE: %s pins nothing', (file) => {
    const code = readFileSync(join(SRC, file), 'utf8');
    expect(code).toMatch(/\bfooter=\{/);
    expect(opts(code)).toBe(false);
  });
});
