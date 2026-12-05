// Component tests (packages/ui/tests/dom): the real React tree in happy-dom, driven through the in-browser
// mock of the service. The pure-logic suite stays on `node --test` (npm test).
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

// Measured CI durations (ms) of the heaviest DOM test files so --shard packs
// shards evenly by time instead of hashing file paths. Any unlisted file gets
// DEFAULT_FILE_MS; longest files also run first within each shard.
const FILE_DURATION_MS: Record<string, number> = {
  'federation-navigation.test.tsx': 44_500,
  'panels-subagents.test.tsx': 39_200,
  'federation.test.tsx': 39_000,
  'composer-controls.test.tsx': 38_300,
  'transcript.test.tsx': 36_600,
  'composer.test.tsx': 36_100,
  'settings.test.tsx': 34_800,
  'configuration.test.tsx': 33_500,
  'federation-settings.test.tsx': 33_100,
  'panels.test.tsx': 26_300,
  'app.test.tsx': 26_000,
  'copilot-account.test.tsx': 25_600,
  'app-tasks.test.tsx': 25_200,
  'questions.test.tsx': 24_600,
  'place-foot.test.tsx': 23_600,
  'finish.test.tsx': 22_100,
  'projects.test.tsx': 20_900,
  'configuration-files.test.tsx': 20_300,
  'routines.test.tsx': 20_200,
  'federation-lifecycle.test.tsx': 20_100,
  'edit-resend.test.tsx': 19_700,
  'mcp.test.tsx': 19_300,
  'copilot-cli.test.tsx': 16_300,
  'ask-aside.test.tsx': 14_600,
  'task-agent.test.tsx': 14_400,
  'usage.test.tsx': 13_900,
  'autopilot-setting.test.tsx': 13_900,
  'configuration-ai.test.tsx': 12_300,
  'needs-you.test.tsx': 12_100,
  'settle-guard.test.tsx': 10_200,
  'terminal.test.tsx': 10_100,
  'background-output.test.tsx': 10_000,
  'fork.test.tsx': 9_900,
  'handoff.test.tsx': 9_900,
  'web-ui-fixes.test.tsx': 9_700,
  'assist.test.tsx': 9_400,
  'archived-settings.test.tsx': 9_300,
  'settings-groups.test.tsx': 9_100,
  'plans.test.tsx': 9_100,
  'session-stats-settings.test.tsx': 9_100,
  'branch-link.test.tsx': 8_500,
  'rewind.test.tsx': 8_000,
  'subagent-view.test.tsx': 7_200,
  'assisted-default.test.tsx': 7_100,
  'charts.test.tsx': 7_000,
};
const DEFAULT_FILE_MS = 2_000;
// Shard 1 also runs web lint and Node unit tests in CI before Vitest starts.
const SHARD_1_OFFSET_MS = 20_000;

const fileWeight = (spec: TestSpecification) => FILE_DURATION_MS[path.basename(spec.moduleId)] ?? DEFAULT_FILE_MS;

const byWeightDesc = (a: TestSpecification, b: TestSpecification) => {
  const diff = fileWeight(b) - fileWeight(a);
  return diff !== 0 ? diff : a.moduleId.localeCompare(b.moduleId);
};

class DurationSequencer extends BaseSequencer {
  async shard(files: TestSpecification[]) {
    const shard = this.ctx.config.shard;
    if (!shard || shard.count <= 1) return files;
    const loads = Array.from({ length: shard.count }, (_, i) => (i === 0 ? SHARD_1_OFFSET_MS : 0));
    const buckets: TestSpecification[][] = Array.from({ length: shard.count }, () => []);
    for (const spec of [...files].sort(byWeightDesc)) {
      let best = 0;
      for (let i = 1; i < shard.count; i++) {
        if (loads[i] < loads[best]) best = i;
      }
      buckets[best].push(spec);
      loads[best] += fileWeight(spec);
    }
    return buckets[shard.index - 1] ?? [];
  }

  async sort(files: TestSpecification[]) {
    return [...files].sort(byWeightDesc);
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
      sequencer: DurationSequencer,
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
