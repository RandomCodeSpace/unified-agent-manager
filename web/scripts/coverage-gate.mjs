// Merges Go coverage.out and sharded Web LCOV reports, enforces complete-code
// coverage floors, and writes a Markdown summary when GITHUB_STEP_SUMMARY is set.
import fs from 'node:fs';
import path from 'node:path';

const WEB_SOURCE_RE = /^web\/(?:src|packages\/ui\/src)\//;
const WEB_EXCLUDE_RE = /^web\/packages\/ui\/src\/mock\//;

/** Normalizes a report file path to a forward-slash, repo-relative path. */
export function normalizePath(file, repoRoot = process.cwd()) {
  const slash = file.replaceAll('\\', '/');
  const rootSlash = repoRoot.replaceAll('\\', '/').replace(/\/$/, '') + '/';
  if (slash.startsWith(rootSlash)) return slash.slice(rootSlash.length);
  return slash.replace(/^\.\//, '');
}

/**
 * Parses a Go coverprofile (matching `go tool cover -func` statement accounting).
 * Identical (file, range) blocks merge by summing execution counts.
 */
export function parseGoCoverage(content) {
  const blocks = new Map();
  const byFile = new Map();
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
      blocks.set(key, { file, stmts, count });
    }
  }
  let total = 0;
  let covered = 0;
  for (const { file, stmts, count } of blocks.values()) {
    total += stmts;
    const hit = count > 0 ? stmts : 0;
    covered += hit;
    const entry = byFile.get(file) ?? { total: 0, covered: 0 };
    entry.total += stmts;
    entry.covered += hit;
    byFile.set(file, entry);
  }
  return { total, covered, pct: total ? (covered / total) * 100 : 0, files: byFile.size, byFile };
}

function parseLcovInto(content, target, repoRoot, existingLinesOnly = false) {
  let current = null;
  let restrict = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const rel = normalizePath(line.slice(3), repoRoot);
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
 */
export function mergeLcov(domContents, unitContents = [], repoRoot = process.cwd()) {
  const files = new Map();
  for (const content of domContents) parseLcovInto(content, files, repoRoot, false);
  for (const content of unitContents) parseLcovInto(content, files, repoRoot, true);

  let total = 0;
  let covered = 0;
  const byFile = new Map();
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
  return { total, covered, pct: total ? (covered / total) * 100 : 0, files: files.size, byFile };
}

function parseArgs(argv) {
  const opts = {
    go: '',
    lcov: [],
    unitLcov: [],
    minGo: 85,
    minWeb: 85,
    minTotal: 85,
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
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

const fmt = (n) => `${n.toFixed(2)}%`;

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.go && opts.lcov.length === 0 && opts.unitLcov.length === 0) {
    throw new Error('pass at least one of --go <coverage.out>, --lcov <lcov.info>, or --unit-lcov <lcov.info>');
  }

  const failures = [];
  const rows = [];
  let goRes = null;
  let webRes = null;

  if (opts.go) {
    const content = fs.readFileSync(opts.go, 'utf8');
    goRes = parseGoCoverage(content);
    if (goRes.total === 0) failures.push(`Go coverage report ${opts.go} has 0 statements`);
    else if (goRes.pct < opts.minGo) failures.push(`Go coverage ${fmt(goRes.pct)} is below floor ${opts.minGo}%`);
    rows.push([
      'Go (statements)',
      `${goRes.covered.toLocaleString()} / ${goRes.total.toLocaleString()}`,
      fmt(goRes.pct),
      `>= ${opts.minGo}%`,
      goRes.pct >= opts.minGo ? 'PASS' : 'FAIL',
    ]);
  }

  if (opts.lcov.length > 0 || opts.unitLcov.length > 0) {
    const domContents = opts.lcov.map((p) => fs.readFileSync(p, 'utf8'));
    const unitContents = opts.unitLcov.map((p) => fs.readFileSync(p, 'utf8'));
    webRes = mergeLcov(domContents, unitContents);
    if (webRes.total === 0) failures.push('Merged Web LCOV has 0 tracked lines');
    else if (webRes.pct < opts.minWeb) failures.push(`Web coverage ${fmt(webRes.pct)} is below floor ${opts.minWeb}%`);
    rows.push([
      'Web (merged lines)',
      `${webRes.covered.toLocaleString()} / ${webRes.total.toLocaleString()}`,
      fmt(webRes.pct),
      `>= ${opts.minWeb}%`,
      webRes.pct >= opts.minWeb ? 'PASS' : 'FAIL',
    ]);
  }

  if (goRes && webRes) {
    const total = goRes.total + webRes.total;
    const covered = goRes.covered + webRes.covered;
    const pct = total ? (covered / total) * 100 : 0;
    if (pct < opts.minTotal) failures.push(`Combined coverage ${fmt(pct)} is below floor ${opts.minTotal}%`);
    rows.push([
      '**Combined (complete code)**',
      `**${covered.toLocaleString()} / ${total.toLocaleString()}**`,
      `**${fmt(pct)}**`,
      `>= ${opts.minTotal}%`,
      pct >= opts.minTotal ? 'PASS' : 'FAIL',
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
