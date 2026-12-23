// The browser regression pack: Chromium drives the built uam (UAM_E2E_BIN)
// running the real Copilot CLI against aimock. See docs/testing/overview.md.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: 'test-results',
  // CI retries a failed case once so a flake does not drop a pull request from the
  // merge queue; the job summary names a case that passed on retry (repeat-summary.ts).
  // Locally a flaky case fails.
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Each worker runs its own uam, Copilot CLI and aimock. Three on the 4-vCPU runners: four
  // was no faster over two runs and made timing-bound cases flaky.
  workers: process.env.CI ? 3 : undefined,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ...(process.env.GITHUB_STEP_SUMMARY ? [['./repeat-summary.ts'] as const] : []),
  ],
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1280, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    // CI retries once, so on-first-retry avoids continuous tracing overhead on passing runs while keeping full traces for failures.
    trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
  },
  projects: [{ name: 'chromium' }],
});
