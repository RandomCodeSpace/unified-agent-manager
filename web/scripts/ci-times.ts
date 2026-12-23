// Writes the times that parts.ts balances CI by, from the logs of runs that had every test. Run it when the parts of
// test-ui or web-tests end far apart. Needs gh. From web/:
//   node --experimental-strip-types scripts/ci-times.ts RUN_ID...
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PLAYWRIGHT_CASE, VITEST_FILE, timesIn } from './parts.ts';

const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const repo = 'repos/RandomCodeSpace/unified-agent-manager/actions';
const runs = process.argv.slice(2);
if (!runs.length) throw new Error('usage: ci-times.ts RUN_ID...');

/** Under this many seconds a file is left to the default, which keeps the list to what matters. */
const LISTED = 3;
for (const [job, pattern, file] of [
  ['web-tests', VITEST_FILE, 'packages/ui/tests/dom/times.json'],
  ['test-ui', PLAYWRIGHT_CASE, 'e2e/times.json'],
] as const) {
  const logs = runs.map((run) =>
    gh('api', `${repo}/runs/${run}/jobs?per_page=100`, '--jq', `.jobs[] | select(.name | startswith("${job} (")) | .id`)
      .split('\n')
      .filter(Boolean)
      .map((id) => gh('api', `${repo}/jobs/${id}/logs`))
      .join('\n'),
  );
  const times = [...timesIn(logs, pattern)].sort((a, b) => b[1] - a[1]);
  const short = times.filter(([, s]) => s < LISTED).map(([, s]) => s);
  const unlisted = Math.round((short.reduce((a, b) => a + b, 0) / (short.length || 1)) * 10) / 10;
  const files = Object.fromEntries(times.filter(([, s]) => s >= LISTED).map(([name, s]) => [name, Math.round(s)]));
  writeFileSync(file, `${JSON.stringify({ unlisted, files }, null, 2)}\n`);
  console.log(`${file}: ${times.length} files, ${Math.round(times.reduce((sum, [, s]) => sum + s, 0))} s`);
}
