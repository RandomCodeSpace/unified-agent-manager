import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeLcov, normalizePath, parseGoCoverage } from '../../../scripts/coverage-gate.mjs';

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
  const shard2 = [
    'SF:web/packages/ui/src/lib/a.ts',
    'DA:1,0',
    'DA:2,3',
    'DA:3,0',
    'end_of_record',
  ].join('\n');
  const unit = [
    'SF:web/packages/ui/src/lib/a.ts',
    'DA:3,2',
    'DA:99,1', // non-executable TS type line from node --test
    'end_of_record',
    'SF:web/packages/ui/tests/oxc.mjs',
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
