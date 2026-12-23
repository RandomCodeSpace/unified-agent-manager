// Component tests (packages/ui/tests/dom): the real React tree in happy-dom, driven through the in-browser
// mock of the service. The pure-logic suite stays on `node --test` (npm test).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { split, type Times } from './scripts/parts.ts';

// CI runs these tests in parts of equal time, by the time each file took there (scripts/ci-times.ts); the longest
// files also run first within a part. The first part also runs the unit tests (ci.yml), which take ten seconds.
const times: Times = JSON.parse(readFileSync(new URL('./packages/ui/tests/dom/times.json', import.meta.url), 'utf8'));
const FIRST_PART_SECONDS = 20; // Two of these files run at a time.

const seconds = (spec: TestSpecification) => times.files[path.basename(spec.moduleId)] ?? times.unlisted;
const longestFirst = (a: TestSpecification, b: TestSpecification) =>
  seconds(b) - seconds(a) || a.moduleId.localeCompare(b.moduleId);

class TimedSequencer extends BaseSequencer {
  async shard(files: TestSpecification[]) {
    const { shard } = this.ctx.config;
    if (!shard || shard.count <= 1) return files;
    return split([...files].sort(longestFirst), seconds, shard.count, [FIRST_PART_SECONDS])[shard.index - 1];
  }

  async sort(files: TestSpecification[]) {
    return [...files].sort(longestFirst);
  }
}

export default defineConfig({
  test: {
    environment: 'happy-dom',
    // Worker threads in one process start faster than a process per worker (the full suite: 130 s → 124 s).
    pool: 'threads',
    include: ['packages/ui/tests/dom/**/*.test.tsx'],
    setupFiles: ['packages/ui/tests/dom/setup.ts'],
    sequence: {
      sequencer: TimedSequencer,
    },
    // Each test drives whole flows through the mock; explicit `?slow=` tests can wait over 1 s.
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'],
      exclude: ['packages/ui/src/mock/**'],
      reportsDirectory: 'coverage/dom',
      // Paths relative to the repository root, where the Sonar scan runs.
      reporter: ['text-summary', ['lcovonly', { projectRoot: '..' }]],
    },
  },
});
