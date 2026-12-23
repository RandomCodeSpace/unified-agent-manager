import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commentsMessage,
  emptyReview,
  lensFile,
  parseReview,
  riskOf,
  turnFile,
  serializeReview,
  statusLetter,
  viewState,
} from '../src/lib/review.ts';
import { staleReviewKeys } from '../src/lib/reviewKeys.ts';
import { placeOf } from '../src/components/changes/patch.ts';

test('risky paths get a short reason; ordinary ones none', () => {
  const label = (p) => riskOf(p)?.label ?? null;
  assert.equal(label('.github/workflows/ci.yml'), 'CI workflow');
  assert.equal(label('.gitlab-ci.yml'), 'CI workflow');
  assert.equal(label('web/package-lock.json'), 'Lockfile');
  assert.equal(label('go.sum'), 'Lockfile');
  assert.equal(label('Dockerfile'), 'Docker');
  assert.equal(label('deploy/Dockerfile.web'), 'Docker');
  assert.equal(label('db/migrations/0003_users.sql'), 'Migration');
  assert.equal(label('deploy/run.sh'), 'Deploy');
  assert.equal(label('infra/main.tf'), 'Deploy');
  assert.equal(label('internal/web/auth.go'), 'Auth/security');
  assert.equal(label('src/lib/crypto.ts'), 'Auth/security');
  assert.equal(label('src/author.ts'), null);
  assert.equal(label('AUTHORS.md'), null);
  assert.equal(label('internal/authorization/policy.go'), 'Auth/security');
  assert.equal(label('middleware/authorize.go'), 'Auth/security');
  assert.equal(label('pkg/authority/ca.go'), 'Auth/security');
  assert.equal(label('.env'), 'Auth/security');
  assert.equal(label('web/.env.production'), 'Auth/security');
  assert.equal(label('.npmrc'), 'Auth/security');
  assert.equal(label('.github/actions/setup/action.yml'), 'CI workflow');
  assert.equal(label('src/environment.ts'), null);
  assert.equal(label('README.md'), null);
});

test('review state round-trips, drops malformed parts, and empties to no key', () => {
  const r = parseReview(
    JSON.stringify({
      viewed: { 'a.go': 'd1', bad: 3 },
      comments: [
        { id: 'c', path: 'a.go', line: 2, side: 'new', code: 'x', body: 'fix' },
        { id: 'e', path: 'a.go', line: 2, side: 'new', body: '  ' },
      ],
    }),
  );
  assert.deepEqual(r.viewed, { 'a.go': 'd1' });
  assert.equal(r.comments.length, 1);
  assert.equal(serializeReview(emptyReview()), null);
  assert.deepEqual(parseReview('{nope'), emptyReview());
  assert.deepEqual(staleReviewKeys(['uam.review.a', 'uam.review.b', 'uam.draft.b'], ['a']), ['uam.review.b']);
});

test('a comment that is being written is kept with the review, once it has words', () => {
  const draft = { id: 'd', path: 'a.go', line: 2, side: 'new' as const, code: 'x', body: 'Why ' };
  const open = { ...draft, id: 'e', body: ' ' };
  const kept = serializeReview({ ...emptyReview(), drafts: [draft, open] });
  assert.deepEqual(parseReview(kept), { ...emptyReview(), drafts: [draft] });
  assert.equal(serializeReview({ ...emptyReview(), drafts: [open] }), null);
  assert.equal(
    serializeReview({ viewed: { 'a.go': 'd1' }, comments: [], drafts: [open] }),
    '{"viewed":{"a.go":"d1"},"comments":[]}',
  );
  assert.deepEqual(parseReview('{"drafts":[{"id":"d","path":"a.go","line":"2"}]}'), emptyReview());
});

test('a comment follows the text of its line, and only where that is certain', () => {
  const lines = (side: 'new' | 'old', from: number, ...code: string[]) =>
    code.map((text, i) => ({ side, line: from + i, code: text }));
  const at = { side: 'new' as const, line: 2, code: 'b()' };
  const [first] = lines('new', 2, 'b()');
  assert.deepEqual(placeOf(lines('new', 1, 'a()', 'b()', 'b()'), at), first);
  // Lines above it came or went.
  assert.deepEqual(placeOf(lines('new', 1, 'a()', 'x', 'y', 'b()'), at), { ...at, line: 4 });
  // The other side of the diff has it: it was removed.
  assert.equal(placeOf([...lines('new', 1, 'a()', 'c()'), ...lines('old', 2, 'b()')], at), null);
  assert.equal(placeOf(lines('new', 1, 'a()', 'c()'), at), null);
  // Two lines have the text, it is far away, or it says nothing.
  assert.equal(placeOf(lines('new', 1, 'b()', 'x', 'b()'), at), null);
  assert.equal(placeOf(lines('new', 300, 'b()'), at), null);
  assert.equal(placeOf(lines('new', 1, 'a()', 'x', '}'), { ...at, code: '}' }), null);
});

test('viewed follows the digest, or status and counts without one', () => {
  const r = { viewed: { 'a.go': 'd1', 'b.go': 'modified:1:0' }, comments: [] };
  assert.equal(viewState(r, { path: 'a.go', status: 'modified', additions: 1, deletions: 0, digest: 'd1' }), 'viewed');
  assert.equal(viewState(r, { path: 'a.go', status: 'modified', additions: 1, deletions: 0, digest: 'd2' }), 'changed');
  assert.equal(viewState(r, { path: 'b.go', status: 'modified', additions: 1, deletions: 0 }), 'viewed');
  assert.equal(viewState(r, { path: 'c.go', status: 'modified', additions: 1, deletions: 0 }), 'unviewed');
  assert.equal(statusLetter('untracked'), 'U');
  assert.equal(statusLetter('M'), 'M');
});

test('one comment reads in the singular', () => {
  assert.equal(
    commentsMessage([{ id: 'c', path: 'a.go', line: 4, side: 'new', code: '', body: 'Add a test.' }]),
    'I reviewed your changes and have 1 comment. Please address it.\n\n1. a.go, line 4:\n   Add a test.',
  );
});

test("a turn's edits find their row in Changes, absolute or relative to a folder below the repository root", () => {
  const listed = ['.github/workflows/ci.yml', 'web/src/a.ts', 'docs/terminal.md'];
  assert.equal(turnFile(listed, ['/home/u/p/docs/terminal.md']), 'docs/terminal.md');
  assert.equal(turnFile(listed, ['src/a.ts']), 'web/src/a.ts');
  assert.equal(turnFile(listed, ['docs/terminal.md', 'web/src/a.ts']), 'web/src/a.ts');
  assert.equal(turnFile(listed, ['/elsewhere/other.go']), null);
  assert.equal(turnFile(listed, ['/a.ts']), null);
});

test('the viewer shows the changes of the file it has open, never of another file with the same ending', () => {
  const listed = ['a/index.ts', 'index.ts', 'web/package.json', 'web/src/a.ts'];
  const dir = '/home/u/p';
  assert.equal(lensFile(listed, '', dir, 'index.ts'), 'index.ts');
  assert.equal(lensFile(listed, '', dir, 'a/index.ts'), 'a/index.ts');
  assert.equal(lensFile(listed, '', dir, './index.ts'), 'index.ts');
  assert.equal(lensFile(listed, '', dir, '/home/u/p/a/index.ts'), 'a/index.ts');
  // Not listed itself: a listed file that ends the same way is another file.
  assert.equal(lensFile(listed, '', dir, 'package.json'), null);
  assert.equal(lensFile(listed, '', dir, 'src/a.ts'), null);
  assert.equal(lensFile(listed, '', dir, '/elsewhere/index.ts'), null);
  // A Thread in a folder below the repository root: listed paths carry the folder.
  assert.equal(lensFile(listed, 'web/', '/home/u/p/web', 'src/a.ts'), 'web/src/a.ts');
  assert.equal(lensFile(listed, 'web/', '/home/u/p/web', 'package.json'), 'web/package.json');
  assert.equal(lensFile(listed, 'web/', '/home/u/p/web', 'index.ts'), null);
});
