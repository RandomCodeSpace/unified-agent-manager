// Merges Go coverage.out and sharded Web LCOV reports, enforces complete-code
// coverage floors, and writes a Markdown summary when GITHUB_STEP_SUMMARY is set.
// With --diff-base <rev> it gates new code instead: the share of the executable
// lines added or modified since the merge base with <rev> that the tests ran,
// for Go and for Web separately (see docs/testing/overview.md "New-code coverage").
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WEB_SOURCE_RE = /^web\/(?:src|packages\/ui\/src)\//;
const WEB_EXCLUDE_RE = /^web\/packages\/ui\/src\/mock\//;
// An LCOV path written from web/ instead of the repository root.
const WEB_DIR_RELATIVE_RE = /^(?:src|packages\/ui\/src)\//;
const TEST_FILE_RE = /(?:_test\.go|\.test\.tsx?|\.spec\.ts)$|^web\/e2e\/|(?:^|\/)tests\//;
// Directories `go test ./...` does not build.
const GO_SKIP_DIR_RE = /(?:^|\/)(?:testdata|vendor|[._][^/]*)\//;
const GENERATED_RE = /^\/\/ Code generated .* DO NOT EDIT\.$/m;
// Uncovered files listed per failing area; two areas keep the output near 50 lines.
const MAX_UNCOVERED_FILES = 25;

type Counts = { total: number; covered: number };
type LineHits = Map<number, number>;
type CoverageLines = Map<string, LineHits>;
type ChangedLines = Map<string, number[]>;

/** Normalizes a report file path to a forward-slash, repo-relative path. */
export function normalizePath(file: string, repoRoot = process.cwd()) {
  const slash = file.replaceAll('\\', '/');
  const rootSlash = repoRoot.replaceAll('\\', '/').replace(/\/$/, '') + '/';
  if (slash.startsWith(rootSlash)) return slash.slice(rootSlash.length);
  return slash.replace(/^\.\//, '');
}

/**
 * Parses a Go coverprofile (matching `go tool cover -func` statement accounting).
 * Identical (file, range) blocks merge by summing execution counts. `lines` maps
 * each file to the lines inside its blocks that hold statements, with their hits.
 */
export function parseGoCoverage(content: string) {
  const blocks = new Map<string, { file: string; range: string; stmts: number; count: number }>();
  const byFile = new Map<string, Counts>();
  const lines: CoverageLines = new Map();
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('mode:')) continue;
    const match = /^(.+):(\d+\.\d+,\d+\.\d+)\s+(\d+)\s+(\d+)$/.exec(line);
    if (!match) continue;
    const [, file, range, stmtsStr, countStr] = match;
    const key = `${file}:${range}`;
    const stmts = Number(stmtsStr);
    const count = Number(countStr);
    const prev = blocks.get(key);
    if (prev) {
      prev.count += count;
    } else {
      blocks.set(key, { file, range, stmts, count });
    }
  }
  let total = 0;
  let covered = 0;
  for (const { file, range, stmts, count } of blocks.values()) {
    const fileLines = lines.get(file) ?? new Map<number, number>();
    lines.set(file, fileLines);
    if (stmts > 0) {
      const [start, end] = range.split(',').map((pos) => Number.parseInt(pos, 10));
      for (let ln = start; ln <= end; ln++) fileLines.set(ln, (fileLines.get(ln) ?? 0) + count);
    }
    total += stmts;
    const hit = count > 0 ? stmts : 0;
    covered += hit;
    const entry = byFile.get(file) ?? { total: 0, covered: 0 };
    entry.total += stmts;
    entry.covered += hit;
    byFile.set(file, entry);
  }
  return { total, covered, pct: total ? (covered / total) * 100 : 0, files: byFile.size, byFile, lines };
}

function parseLcovInto(content: string, target: CoverageLines, repoRoot: string, existingLinesOnly = false) {
  let current: LineHits | null = null;
  let restrict = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      let rel = normalizePath(line.slice(3), repoRoot);
      if (WEB_DIR_RELATIVE_RE.test(rel)) rel = `web/${rel}`;
      if (WEB_SOURCE_RE.test(rel) && !WEB_EXCLUDE_RE.test(rel)) {
        const existing = target.get(rel);
        if (existing) {
          current = existing;
          restrict = existingLinesOnly;
        } else {
          current = new Map();
          target.set(rel, current);
          restrict = false;
        }
      } else {
        current = null;
        restrict = false;
      }
    } else if (line === 'end_of_record') {
      current = null;
      restrict = false;
    } else if (current && line.startsWith('DA:')) {
      const [lnStr, hitsStr] = line.slice(3).split(',');
      const ln = Number(lnStr);
      const hits = Number(hitsStr);
      if (Number.isFinite(ln) && Number.isFinite(hits)) {
        if (!restrict || current.has(ln)) {
          current.set(ln, (current.get(ln) ?? 0) + hits);
        }
      }
    }
  }
}

/**
 * Merges Vitest LCOV files (`domContents`) across shards, plus optional `node --test`
 * LCOV files (`unitContents`). Unit hits credit executable lines already known to
 * Vitest without inflating denominators with non-executable TS type/comment lines.
 * `lines` maps each file to its executable lines with their hits.
 */
export function mergeLcov(domContents: string[], unitContents: string[] = [], repoRoot = process.cwd()) {
  const files: CoverageLines = new Map();
  for (const content of domContents) parseLcovInto(content, files, repoRoot, false);
  for (const content of unitContents) parseLcovInto(content, files, repoRoot, true);

  let total = 0;
  let covered = 0;
  const byFile = new Map<string, Counts>();
  for (const [file, lines] of files) {
    let fTotal = 0;
    let fCovered = 0;
    for (const hits of lines.values()) {
      fTotal += 1;
      if (hits > 0) fCovered += 1;
    }
    total += fTotal;
    covered += fCovered;
    byFile.set(file, { total: fTotal, covered: fCovered });
  }
  return { total, covered, pct: total ? (covered / total) * 100 : 0, files: files.size, byFile, lines: files };
}

/** Parses `git diff -U0` output into repo path -> added or modified line numbers, ascending. */
export function parseDiff(diff: string) {
  const changed: ChangedLines = new Map();
  let lines: number[] | null = null;
  // File names are read only above a file's first hunk: an added line can start with `++ `.
  let header = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      header = true;
      lines = null;
    } else if (header && raw.startsWith('+++ ')) {
      const file = raw.slice(4).replace(/\t$/, '');
      if (file.startsWith('b/')) {
        lines = [];
        changed.set(file.slice(2), lines);
      } else if (file !== '/dev/null') {
        throw new Error(`cannot read the file name in diff line: ${raw}`);
      }
    } else if (raw.startsWith('@@ ')) {
      header = false;
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      if (!match) throw new Error(`cannot read diff hunk: ${raw}`);
      const start = Number(match[1]);
      const count = match[2] === undefined ? 1 : Number(match[2]);
      for (let i = 0; lines && i < count; i++) lines.push(start + i);
    }
  }
  return changed;
}

/** Formats ascending line numbers as `3-5,9`. */
function lineRanges(lines: number[]) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i];
    while (lines[i + 1] === lines[i] + 1) i++;
    out.push(start === lines[i] ? `${start}` : `${start}-${lines[i]}`);
  }
  return out.join(',');
}

/**
 * New-code coverage of one area: of the changed lines that are executable in
 * `lines` (repo path -> line -> hits), how many ran. A changed file in scope with
 * no report counts every changed line as uncovered when `unreported(file)` holds.
 */
export function newCodeCoverage(
  changed: ChangedLines,
  lines: CoverageLines,
  inScope: (file: string) => boolean,
  unreported: (file: string) => boolean,
) {
  let total = 0;
  let covered = 0;
  const uncovered: string[] = [];
  for (const [file, changedLines] of changed) {
    if (!inScope(file)) continue;
    const known = lines.get(file);
    if (!known && !unreported(file)) continue;
    const missed = [];
    for (const ln of changedLines) {
      const hits = known ? known.get(ln) : 0;
      if (hits === undefined) continue;
      total += 1;
      if (hits > 0) covered += 1;
      else missed.push(ln);
    }
    if (missed.length > 0) uncovered.push(`${file}:${lineRanges(missed)}`);
  }
  return { total, covered, pct: total ? (covered / total) * 100 : 100, uncovered };
}

interface Options {
  go: string;
  lcov: string[];
  unitLcov: string[];
  minGo?: number;
  minWeb?: number;
  minTotal?: number;
  diffBase: string;
  minNewGo: number;
  minNewWeb: number;
  summary: string;
}

function parseArgs(argv: string[]) {
  const opts: Options = {
    go: '',
    lcov: [],
    unitLcov: [],
    diffBase: '',
    minNewGo: 90,
    minNewWeb: 90,
    summary: process.env.GITHUB_STEP_SUMMARY ?? '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--go') opts.go = argv[++i];
    else if (a === '--lcov') opts.lcov.push(argv[++i]);
    else if (a === '--unit-lcov') opts.unitLcov.push(argv[++i]);
    else if (a === '--min-go') opts.minGo = Number(argv[++i]);
    else if (a === '--min-web') opts.minWeb = Number(argv[++i]);
    else if (a === '--min-total') opts.minTotal = Number(argv[++i]);
    else if (a === '--summary') opts.summary = argv[++i];
    else if (a === '--min-new-go') opts.minNewGo = Number(argv[++i]);
    else if (a === '--min-new-web') opts.minNewWeb = Number(argv[++i]);
    else if (a === '--diff-base') {
      opts.diffBase = argv[++i];
      // An empty value would silently switch the new-code gate off.
      if (!opts.diffBase) throw new Error('--diff-base needs a revision');
    } else throw new Error(`unknown argument: ${a}`);
  }
  // With --diff-base the whole-project floors apply only when passed.
  if (!opts.diffBase) {
    opts.minGo ??= 85;
    opts.minWeb ??= 85;
    opts.minTotal ??= 85;
  }
  return opts;
}

const fmt = (n: number) => `${n.toFixed(2)}%`;
const floorCells = (pct: number, min: number | undefined) =>
  min === undefined ? ['not checked', '-'] : [`>= ${min}%`, pct >= min ? 'PASS' : 'FAIL'];

/** The lines the commits on HEAD add or modify since its merge base with `base`. */
function changedLines(base: string) {
  // The prefixes and quotePath are pinned so that a local git configuration cannot hide files.
  const args = ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff'];
  args.push('--src-prefix=a/', '--dst-prefix=b/', `${base}...HEAD`);
  return parseDiff(execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 ** 3 }));
}

const inSourceScope = (file: string) => !TEST_FILE_RE.test(file) && !GENERATED_RE.test(fs.readFileSync(file, 'utf8'));

function newGoCoverage(changed: ChangedLines, goRes: ReturnType<typeof parseGoCoverage>) {
  const modulePath = /^module\s+(\S+)/m.exec(fs.readFileSync('go.mod', 'utf8'))?.[1];
  if (!modulePath) throw new Error('go.mod has no module line');
  const lines: CoverageLines = new Map();
  for (const [file, fileLines] of goRes.lines) {
    lines.set(file.startsWith(`${modulePath}/`) ? file.slice(modulePath.length + 1) : file, fileLines);
  }
  const measuredDirs = new Set([...lines.keys()].map((file) => path.posix.dirname(file)));
  const inScope = (file: string) => file.endsWith('.go') && !GO_SKIP_DIR_RE.test(file) && inSourceScope(file);
  // A measured package reports every file it builds that holds a statement, so a
  // file it leaves out has none (or another platform's build tag). A file of an
  // unmeasured package is uncovered unless it has no function to hold a statement.
  const unreported = (file: string) =>
    !measuredDirs.has(path.posix.dirname(file)) && /\bfunc\b/.test(fs.readFileSync(file, 'utf8'));
  return newCodeCoverage(changed, lines, inScope, unreported);
}

function newWebCoverage(changed: ChangedLines, webRes: ReturnType<typeof mergeLcov>) {
  const inScope = (file: string) =>
    WEB_SOURCE_RE.test(file) && !WEB_EXCLUDE_RE.test(file) && /\.tsx?$/.test(file) && inSourceScope(file);
  return newCodeCoverage(changed, webRes.lines, inScope, () => true);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.go && opts.lcov.length === 0 && opts.unitLcov.length === 0) {
    throw new Error('pass at least one of --go <coverage.out>, --lcov <lcov.info>, or --unit-lcov <lcov.info>');
  }

  const failures: string[] = [];
  const rows: string[][] = [];
  let goRes = null;
  let webRes = null;

  if (opts.go) {
    const content = fs.readFileSync(opts.go, 'utf8');
    goRes = parseGoCoverage(content);
    if (goRes.total === 0) failures.push(`Go coverage report ${opts.go} has 0 statements`);
    else if (opts.minGo !== undefined && goRes.pct < opts.minGo)
      failures.push(`Go coverage ${fmt(goRes.pct)} is below floor ${opts.minGo}%`);
    rows.push([
      'Go (statements)',
      `${goRes.covered.toLocaleString()} / ${goRes.total.toLocaleString()}`,
      fmt(goRes.pct),
      ...floorCells(goRes.pct, opts.minGo),
    ]);
  }

  if (opts.lcov.length > 0 || opts.unitLcov.length > 0) {
    const domContents = opts.lcov.map((p) => fs.readFileSync(p, 'utf8'));
    const unitContents = opts.unitLcov.map((p) => fs.readFileSync(p, 'utf8'));
    webRes = mergeLcov(domContents, unitContents);
    if (webRes.total === 0) failures.push('Merged Web LCOV has 0 tracked lines');
    else if (opts.minWeb !== undefined && webRes.pct < opts.minWeb)
      failures.push(`Web coverage ${fmt(webRes.pct)} is below floor ${opts.minWeb}%`);
    rows.push([
      'Web (merged lines)',
      `${webRes.covered.toLocaleString()} / ${webRes.total.toLocaleString()}`,
      fmt(webRes.pct),
      ...floorCells(webRes.pct, opts.minWeb),
    ]);
  }

  if (goRes && webRes) {
    const total = goRes.total + webRes.total;
    const covered = goRes.covered + webRes.covered;
    const pct = total ? (covered / total) * 100 : 0;
    if (opts.minTotal !== undefined && pct < opts.minTotal)
      failures.push(`Combined coverage ${fmt(pct)} is below floor ${opts.minTotal}%`);
    rows.push([
      '**Combined (complete code)**',
      `**${covered.toLocaleString()} / ${total.toLocaleString()}**`,
      `**${fmt(pct)}**`,
      ...floorCells(pct, opts.minTotal),
    ]);
  }

  const lines = [
    '### Complete-Code Coverage Gate',
    '',
    '| Scope | Covered / Total | Coverage | Floor | Status |',
    '|---|---:|---:|---:|---|',
    ...rows.map((r) => `| ${r.join(' | ')} |`),
    '',
  ];

  if (opts.diffBase) {
    const changed = changedLines(opts.diffBase);
    lines.push(
      `### New code coverage (since ${opts.diffBase})`,
      '',
      '| Area | Covered / Changed executable lines | Coverage | Floor | Status |',
      '|---|---:|---:|---:|---|',
    );
    const check = (area: string, res: ReturnType<typeof newCodeCoverage>, min: number) => {
      const ok = res.pct >= min;
      const share = `${res.covered.toLocaleString()} / ${res.total.toLocaleString()}`;
      const pass = res.total === 0 ? 'PASS (no executable changed lines)' : 'PASS';
      lines.push(
        `| ${area} | ${share} | ${res.total === 0 ? 'n/a' : fmt(res.pct)} | >= ${min}% | ${ok ? pass : 'FAIL'} |`,
      );
      if (ok) return;
      const more = res.uncovered.length - MAX_UNCOVERED_FILES;
      failures.push(
        [
          `New ${area} code coverage ${fmt(res.pct)} (${share} changed executable lines) is below floor ${min}%. Uncovered changed lines:`,
          ...res.uncovered.slice(0, MAX_UNCOVERED_FILES),
          ...(more > 0 ? [`... and ${more} more files`] : []),
        ].join('\n  '),
      );
    };
    if (goRes) check('Go', newGoCoverage(changed, goRes), opts.minNewGo);
    if (webRes) check('Web', newWebCoverage(changed, webRes), opts.minNewWeb);
    lines.push('');
  }
  const report = lines.join('\n');
  process.stdout.write(report);

  if (opts.summary) {
    fs.appendFileSync(opts.summary, report + '\n');
  }

  if (failures.length > 0) {
    for (const msg of failures) console.error(`ERROR: ${msg}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main();
}
