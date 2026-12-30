import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const lock = readFileSync(new URL('../../../pnpm-lock.yaml', import.meta.url), 'utf8');

/** The versions of pkg the lockfile installs. */
const locked = (pkg) => [
  ...new Set([...lock.matchAll(new RegExp(`^ {2}${pkg}@(\\d+\\.\\d+\\.\\d+):`, 'gm'))].map((m) => m[1])),
];

test('mermaid and what it brought (dompurify, lodash-es) are gone', () => {
  assert.deepEqual(['mermaid', 'dompurify', 'lodash-es'].flatMap(locked), []);
});
