// Equal parts of a test suite for the jobs of CI, by the measured time of each file. ci-times.ts writes the times.

/** The seconds of each test file; one that is not listed counts as `unlisted`. */
export interface Times {
  unlisted: number;
  files: Record<string, number>;
}

/** Splits `files` into `count` parts that take about the same time: the longest first, each to the part with the least so far. */
export function split<T>(files: readonly T[], seconds: (file: T) => number, count: number, busy: number[] = []): T[][] {
  const loads = Array.from({ length: count }, (_, i) => busy[i] ?? 0);
  const parts: T[][] = loads.map(() => []);
  for (const file of [...files].sort((a, b) => seconds(b) - seconds(a))) {
    const least = loads.indexOf(Math.min(...loads));
    parts[least].push(file);
    loads[least] += seconds(file);
  }
  return parts;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** The time of each file in the logs of CI jobs, the median of the runs: Vitest's line for a file, or the cases of Playwright's list. */
export function timesIn(logs: readonly string[], pattern: RegExp): Map<string, number> {
  const all = new Map<string, number[]>();
  for (const log of logs) {
    const here = new Map<string, number>();
    // oxlint-disable-next-line no-control-regex -- the tools colour their lines.
    for (const [, file, time] of log.replace(/\u001b\[[0-9;]*m/g, '').matchAll(pattern)) {
      const seconds = [...time.matchAll(/([\d.]+)(ms|s|m)\b/g)].reduce(
        (sum, [, n, unit]) => sum + Number(n) * { ms: 0.001, s: 1, m: 60 }[unit]!,
        0,
      );
      here.set(file, (here.get(file) ?? 0) + seconds);
    }
    for (const [file, seconds] of here) all.set(file, [...(all.get(file) ?? []), seconds]);
  }
  return new Map([...all].map(([file, values]) => [file, median(values)]));
}
export const VITEST_FILE = /[✓❯] packages\/ui\/tests\/dom\/(\S+) \(\d+ tests?[^)]*\)(?: \|[^|]*\|)? ([\d.]+m?s)/g;
export const PLAYWRIGHT_CASE = /✓ +\d+ \[chromium\] › e2e\/([^:]+):.* \(([\d.]+(?:ms|s|m))\)\s*$/gm;
