import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeLcov, normalizePath, parseDiff, parseGoCoverage } from '../../../scripts/coverage-gate.ts';

test('parseGoCoverage merges identical blocks and computes statement percentage', () => {
  const profile = [
    'mode: atomic',
    'github.com/example/pkg/a.go:10.1,15.2 4 0',
    'github.com/example/pkg/a.go:10.1,15.2 4 2',
    'github.com/example/pkg/a.go:20.1,22.2 2 0',
    'github.com/example/pkg/b.go:5.1,9.2 4 1',
  ].join('\n');
  const res = parseGoCoverage(profile);
  assert.equal(res.total, 10);
  assert.equal(res.covered, 8);
  assert.equal(res.pct, 80);
  assert.equal(res.files, 2);
});

test('mergeLcov merges sharded DOM LCOV and credits unit hits without inflating lines', () => {
  const shard1 = [
    'SF:web/packages/ui/src/lib/a.ts',
    'DA:1,1',
    'DA:2,0',
    'DA:3,0',
    'end_of_record',
    'SF:web/packages/ui/src/mock/install.ts',
    'DA:1,0',
    'end_of_record',
  ].join('\n');
  const shard2 = ['SF:web/packages/ui/src/lib/a.ts', 'DA:1,0', 'DA:2,3', 'DA:3,0', 'end_of_record'].join('\n');
  const unit = [
    'SF:web/packages/ui/src/lib/a.ts',
    'DA:3,2',
    'DA:99,1', // non-executable TS type line from node --test
    'end_of_record',
    'SF:web/packages/ui/tests/oxc.ts',
    'DA:1,1',
    'end_of_record',
  ].join('\n');
  const res = mergeLcov([shard1, shard2], [unit]);
  assert.equal(res.files, 1);
  assert.equal(res.total, 3);
  assert.equal(res.covered, 3);
  assert.equal(res.pct, 100);
});

test('normalizePath strips repo root and converts backslashes', () => {
  assert.equal(normalizePath('/repo/web/src/main.tsx', '/repo'), 'web/src/main.tsx');
  assert.equal(normalizePath(String.raw`web\packages\ui\src\App.tsx`, '/repo'), 'web/packages/ui/src/App.tsx');
});

test('parseDiff reads added and modified lines, not deletions or content that looks like a header', () => {
  const diff = [
    'diff --git a/a.go b/a.go',
    '--- a/a.go',
    '+++ b/a.go',
    '@@ -3 +3,2 @@',
    '-old',
    '+new',
    '+++ b/not-a-file',
    '@@ -9,2 +9,0 @@',
    '-gone',
    '-gone',
    'diff --git a/new file.ts b/new file.ts',
    '--- /dev/null',
    '+++ b/new file.ts\t',
    '@@ -0,0 +1 @@',
    '+x',
    'diff --git a/dead.go b/dead.go',
    '--- a/dead.go',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-x',
  ].join('\n');
  assert.deepEqual(
    [...parseDiff(diff)],
    [
      ['a.go', [3, 4]],
      ['new file.ts', [1]],
    ],
  );
});

const GATE = fileURLToPath(new URL('../../../scripts/coverage-gate.ts', import.meta.url));
const numbered = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `// line ${from + i}\n`).join('');

/** A git repository with a base commit and a HEAD commit; returns its path. */
function makeRepo(t, base, head) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-gate-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull };
  const commit = (files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.join(dir, path.dirname(name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    execFileSync('git', ['add', '-A'], { cwd: dir, env });
    const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
    execFileSync('git', [...identity, 'commit', '-q', '--allow-empty', '-m', 'commit'], { cwd: dir, env });
  };
  execFileSync('git', ['init', '-q'], { cwd: dir, env });
  commit({ 'go.mod': 'module example.com/mod\n\ngo 1.26\n', ...base });
  commit(head);
  return dir;
}

/** Runs the gate in `dir` against the previous commit with the given report files. */
function runGate(dir, reports, ...args) {
  for (const [name, lines] of Object.entries(reports)) fs.writeFileSync(path.join(dir, name), lines.join('\n'));
  const env = { ...process.env, GITHUB_STEP_SUMMARY: '' };
  return spawnSync(process.execPath, ['--experimental-strip-types', GATE, ...args], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
}

test('new Go code passes at the floor and fails below it, listing the uncovered changed lines', (t) => {
  // HEAD rewrites lines 5-14; the profile covers the whole file apart from the last changed lines.
  const dir = makeRepo(t, { 'pkg/a.go': numbered(1, 14) }, { 'pkg/a.go': numbered(1, 4) + 'changed\n'.repeat(10) });
  const profile = (covered) => [
    'mode: atomic',
    `example.com/mod/pkg/a.go:2.1,${covered}.2 5 1`,
    `example.com/mod/pkg/a.go:${covered + 1}.1,14.2 2 0`,
    `example.com/mod/pkg/a.go:${covered + 1}.1,14.2 2 0`,
  ];
  const args = ['--go', 'cover.out', '--diff-base', 'HEAD~1', '--summary', 'summary.md'];

  const pass = runGate(dir, { 'cover.out': profile(13) }, ...args);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /\| Go \(statements\) \| 5 \/ 7 \| 71\.43% \| not checked \| - \|/);
  assert.match(pass.stdout, /\| Go \| 9 \/ 10 \| 90\.00% \| >= 90% \| PASS \|/);
  assert.match(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8'), /### New code coverage \(since HEAD~1\)/);

  const fail = runGate(dir, { 'cover.out': profile(12) }, ...args);
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /\| Go \| 8 \/ 10 \| 80\.00% \| >= 90% \| FAIL \|/);
  assert.match(fail.stderr, /New Go code coverage 80\.00% \(8 \/ 10 changed executable lines\) is below floor 90%/);
  assert.match(fail.stderr, /^ {2}pkg\/a\.go:13-14$/m);

  assert.equal(runGate(dir, { 'cover.out': profile(12) }, ...args, '--min-new-go', '80').status, 0);
  // A whole-project floor is checked in diff mode only when it is passed.
  const floor = runGate(dir, { 'cover.out': profile(13) }, ...args, '--min-go', '85');
  assert.equal(floor.status, 1);
  assert.match(floor.stderr, /Go coverage 71\.43% is below floor 85%/);
});

test('new Web code reads absolute, repository-relative and web-relative LCOV paths', (t) => {
  const files = ['web/src/a.ts', 'web/packages/ui/src/b.ts', 'web/packages/ui/src/c.tsx'];
  const dir = makeRepo(t, {}, Object.fromEntries(files.map((file) => [file, 'one\ntwo\n'])));
  const lcov = (lastHits) => [
    `SF:${dir}/web/src/a.ts`,
    'DA:1,1',
    'DA:2,1',
    'end_of_record',
    'SF:web/packages/ui/src/b.ts',
    'DA:1,3',
    'end_of_record',
    'SF:packages/ui/src/c.tsx',
    'DA:1,1',
    `DA:2,${lastHits}`,
    'end_of_record',
  ];
  const args = ['--lcov', 'lcov.info', '--diff-base', 'HEAD~1'];

  const pass = runGate(dir, { 'lcov.info': lcov(1) }, ...args);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /\| Web \| 5 \/ 5 \| 100\.00% \| >= 90% \| PASS \|/);

  const fail = runGate(dir, { 'lcov.info': lcov(0) }, ...args);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /New Web code coverage 80\.00% .* is below floor 90%/);
  assert.match(fail.stderr, /^ {2}web\/packages\/ui\/src\/c\.tsx:2$/m);
});

test('a changed source file missing from every report counts as uncovered', (t) => {
  const dir = makeRepo(
    t,
    {},
    {
      'pkg/a.go': 'package pkg\n\nfunc A() {}\n',
      'newpkg/x.go': 'package newpkg\n\nfunc X() {}\n',
      'web/src/new.ts': 'export const one = 1;\n',
    },
  );
  const reports = {
    'cover.out': ['mode: atomic', 'example.com/mod/pkg/a.go:3.10,3.12 1 1'],
    'lcov.info': ['SF:web/src/old.ts', 'DA:1,1', 'end_of_record'],
  };
  const res = runGate(dir, reports, '--go', 'cover.out', '--lcov', 'lcov.info', '--diff-base', 'HEAD~1');
  assert.equal(res.status, 1);
  assert.match(res.stdout, /\| Go \| 1 \/ 4 \| 25\.00% \| >= 90% \| FAIL \|/);
  assert.match(res.stdout, /\| Web \| 0 \/ 1 \| 0\.00% \| >= 90% \| FAIL \|/);
  assert.match(res.stderr, /^ {2}newpkg\/x\.go:1-3$/m);
  assert.match(res.stderr, /^ {2}web\/src\/new\.ts:1$/m);
});

test('changes with no executable line, test files and files outside the scope pass', (t) => {
  const dir = makeRepo(
    t,
    { 'pkg/a.go': 'package pkg\n\nfunc A() {}\n', 'web/src/a.ts': '// old\nexport const one = 1;\n' },
    {
      'pkg/a.go': 'package pkg\n// A does nothing.\nfunc A() {}\n',
      'web/src/a.ts': '// new\nexport const one = 1;\n',
      // Never measured, so no report: tests, generated code, mocks, other platforms, types.
      'pkg/a_test.go': 'package pkg\n\nfunc TestA() {}\n',
      'pkg/zz_generated.go': '// Code generated by tool. DO NOT EDIT.\npackage pkg\n\nfunc G() {}\n',
      'pkg/a_darwin.go': 'package pkg\n\nfunc D() {}\n',
      'pkg/testdata/t.go': 'package t\n\nfunc T() {}\n',
      'types/types.go': 'package types\n\ntype T struct{}\n',
      'web/src/a.test.ts': 'export {};\n',
      'web/e2e/a.spec.ts': 'export {};\n',
      'web/packages/ui/tests/dom/a.test.tsx': 'export {};\n',
      'web/packages/ui/src/mock/install.ts': 'export {};\n',
      'web/scripts/tool.ts': 'export {};\n',
      'docs/a.md': 'text\n',
    },
  );
  const reports = {
    'cover.out': ['mode: atomic', 'example.com/mod/pkg/a.go:3.10,3.12 1 0'],
    'lcov.info': ['SF:web/src/a.ts', 'DA:2,0', 'end_of_record'],
  };
  const res = runGate(dir, reports, '--go', 'cover.out', '--lcov', 'lcov.info', '--diff-base', 'HEAD~1');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /\| Go \| 0 \/ 0 \| n\/a \| >= 90% \| PASS \(no executable changed lines\) \|/);
  assert.match(res.stdout, /\| Web \| 0 \/ 0 \| n\/a \| >= 90% \| PASS \(no executable changed lines\) \|/);
});

test('without --diff-base the gate checks only the complete-code floors', (t) => {
  const dir = makeRepo(t, {}, { 'pkg/a.go': 'package pkg\n\nfunc A() {}\n' });
  const reports = {
    'cover.out': ['mode: atomic', 'example.com/mod/pkg/a.go:3.10,3.12 4 1', 'example.com/mod/pkg/a.go:5.1,6.2 1 0'],
    'lcov.info': ['SF:web/src/a.ts', 'DA:1,1', 'end_of_record'],
  };
  const res = runGate(dir, reports, '--go', 'cover.out', '--lcov', 'lcov.info');
  assert.equal(res.status, 1);
  assert.equal(
    res.stdout,
    [
      '### Complete-Code Coverage Gate',
      '',
      '| Scope | Covered / Total | Coverage | Floor | Status |',
      '|---|---:|---:|---:|---|',
      '| Go (statements) | 4 / 5 | 80.00% | >= 85% | FAIL |',
      '| Web (merged lines) | 1 / 1 | 100.00% | >= 85% | PASS |',
      '| **Combined (complete code)** | **5 / 6** | **83.33%** | >= 85% | FAIL |',
      '',
    ].join('\n'),
  );
  assert.equal(
    res.stderr,
    'ERROR: Go coverage 80.00% is below floor 85%\nERROR: Combined coverage 83.33% is below floor 85%\n',
  );
  assert.throws(() =>
    execFileSync(process.execPath, ['--experimental-strip-types', GATE, '--go', 'cover.out', '--diff-base', ''], {
      cwd: dir,
      stdio: 'pipe',
    }),
  );
});
