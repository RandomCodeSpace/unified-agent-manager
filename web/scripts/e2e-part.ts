// Prints the specs of one of the equal parts of the browser pack, for a job of CI: Playwright's own --shard counts
// cases, and a case takes from one second to forty. From web/:
//   node --experimental-strip-types scripts/e2e-part.ts PART/COUNT [e2e/some.spec.ts...]   # no specs: all of them
import { readFileSync, readdirSync } from 'node:fs';
import { split, type Times } from './parts.ts';

const [part, count] = (process.argv[2] ?? '').split('/').map(Number);
if (!(part >= 1 && part <= count)) throw new Error('usage: e2e-part.ts PART/COUNT [SPEC...]');
const { unlisted, files }: Times = JSON.parse(readFileSync('e2e/times.json', 'utf8'));
const specs =
  process.argv.length > 3 ? process.argv.slice(3) : readdirSync('e2e').filter((f) => f.endsWith('.spec.ts'));
const names = specs.map((spec) => spec.replace(/^e2e\//, '')).sort();
const mine = split(names, (name) => files[name] ?? unlisted, count)[part - 1];
// Playwright without a spec runs them all.
if (!mine.length) throw new Error(`part ${part} of ${count} has no spec: ${names.length} specs in all`);
console.log(mine.map((name) => `e2e/${name}`).join(' '));
