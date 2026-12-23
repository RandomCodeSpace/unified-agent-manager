// Names every case that passed only when it ran again, in the CI job's summary and as a warning on the job: the job is
// green, so nothing else shows it. scripts/e2e-repeats counts the warnings of many runs.
import fs from 'node:fs';
import path from 'node:path';
import type { FullConfig, Reporter, Suite } from '@playwright/test/reporter';

const TITLE = 'Passed only when repeated';

/** A value of a workflow command, as GitHub reads it. */
const escaped = (s: string) => s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

export default class RepeatSummary implements Reporter {
  private suite?: Suite;
  private root = '';

  onBegin(config: FullConfig, suite: Suite) {
    this.root = config.rootDir;
    this.suite = suite;
  }

  onEnd() {
    const repeated = (this.suite?.allTests() ?? []).filter((t) => t.outcome() === 'flaky');
    if (!repeated.length) return;
    const lines = repeated.map((t) => {
      const at = `${path.relative(this.root, t.location.file)}:${t.location.line}`;
      // oxlint-disable-next-line no-control-regex -- Playwright colours its messages.
      const why = (t.results[0]?.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0];
      return `    ${at} › ${t.title}\n        ${why}\n`;
    });
    for (const t of repeated) {
      const file = path.relative(this.root, t.location.file);
      // Without its line, which moves, so that the count knows the case again.
      process.stdout.write(
        `\n::warning title=${TITLE},file=web/e2e/${file},line=${t.location.line}::${escaped(`${file} › ${t.title}`)}\n`,
      );
    }
    // Indented, so Markdown shows the titles as they are.
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY!,
      `### Browser cases that passed only when repeated: ${repeated.length}\n\n${lines.join('')}\n`,
    );
  }

  printsToStdio() {
    return false;
  }
}
