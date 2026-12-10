import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// NEGATIVE (1.4.6 rename pass): retired user-facing wording must not come back in any locale value or help article.
// Values only: keys and identifiers (shiftsNudge, tips_and_suggestions) are not scanned.
const I18N = join(__dirname, '..');
const HELP = join(__dirname, '..', '..', 'help', 'content.json');
const BANNED: [string, RegExp][] = [
  ['Premium news', /Premium news/i],
  ['news about Premium', /news about Premium/i],
  ['Daily update & tips', /Daily update & tips/i],
  ['Tips emails', /Tips emails/i],
  ['helpful nudges', /helpful nudges/i],
  ['nudge', /\bnudges?\b/i],
  ['Replay tips (old label)', /Replay tips/],
];

function values(node: unknown, path: string, out: [string, string][]): void {
  if (typeof node === 'string') out.push([path, node]);
  else if (Array.isArray(node)) node.forEach((v, i) => values(v, `${path}[${i}]`, out));
  else if (node && typeof node === 'object')
    for (const [k, v] of Object.entries(node)) values(v, `${path}.${k}`, out);
}

function all(): [string, string][] {
  const out: [string, string][] = [];
  for (const d of readdirSync(I18N).filter((x) => statSync(join(I18N, x)).isDirectory())) {
    for (const f of readdirSync(join(I18N, d)).filter((x) => x.endsWith('.json')))
      values(JSON.parse(readFileSync(join(I18N, d, f), 'utf8')), `${d}/${f}`, out);
  }
  values(JSON.parse(readFileSync(HELP, 'utf8')), 'help', out);
  return out;
}

describe('banned user-facing copy', () => {
  const entries = all();
  it('P: the scan really reads locale values and help content', () => {
    expect(entries.length).toBeGreaterThan(5000);
    expect(entries.some(([p]) => p.startsWith('help'))).toBe(true);
  });
  it.each(BANNED)('N: no locale value or help article contains "%s"', (_name, re) => {
    const hits = entries.filter(([, v]) => re.test(v)).map(([p]) => p);
    expect(hits).toEqual([]);
  });
});
