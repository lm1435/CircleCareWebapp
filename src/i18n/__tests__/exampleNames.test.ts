// Owner, 2026-12-07: no example, placeholder or What's New text carries the owner's own name.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(process.cwd(), 'src/i18n');
const FILES = readdirSync(ROOT)
  .filter((d) => !d.startsWith('__') && statSync(join(ROOT, d)).isDirectory())
  .flatMap((d) => readdirSync(join(ROOT, d)).map((f) => join(d, f)))
  .filter((f) => f.endsWith('.json'));

describe('example names in copy', () => {
  it('POSITIVE: the Shifts paywall example reads Ana and Marco', () => {
    for (const l of ['en', 'es', 'de', 'fr', 'it', 'pt']) {
      expect(JSON.parse(readFileSync(join(ROOT, l, 'shifts.json'), 'utf8')).teaser.personB).toBe('Marco');
    }
  });

  it('NEGATIVE: no web string says "Luis" or "Meza"', () => {
    expect(FILES.length).toBeGreaterThan(20);
    expect(FILES.filter((f) => /\b(Luis|Meza)\b/.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([]);
  });
});
