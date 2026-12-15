import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const lock = readFileSync(new URL('../../../pnpm-lock.yaml', import.meta.url), 'utf8');

/** The versions of pkg the lockfile installs. */
const locked = (pkg) => [
  ...new Set([...lock.matchAll(new RegExp(`^ {2}${pkg}@(\\d+\\.\\d+\\.\\d+):`, 'gm'))].map((m) => m[1])),
];

/** Whether version x.y.z is floor or later. */
const atLeast = (version, floor) => {
  const [a, b] = [version, floor].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

test('dompurify, which mermaid uses to clean diagrams, is locked at 3.5.0 or later', () => {
  const versions = locked('dompurify');
  assert.ok(versions.length > 0, 'the lockfile has no dompurify');
  for (const v of versions) assert.ok(atLeast(v, '3.5.0'), `the lockfile has dompurify ${v}`);
});
