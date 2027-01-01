import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionSummary } from '../src/api.ts';
import { nameable, readTags, tagName, tagsIn, threadsFor, writeTags } from '../src/lib/threadTags.ts';

const tags = new Map([
  ['Review', 'r1'],
  ['Review the draft', 'r2'],
  ['Fix [UI] *now*', 'f-1'],
]);

test('a name becomes a link with the ID of its Thread, and comes back as the name', () => {
  const text = '@Review the draft, ask (@Review) and @Fix [UI] *now*!';
  const message = writeTags(text, tags);
  assert.equal(
    message,
    '[@Review the draft](#task=r2), ask ([@Review](#task=r1)) and [@Fix \\[UI\\] \\*now\\*](#task=f-1)!',
  );
  assert.deepEqual(readTags(message), {
    text,
    tags: [
      ['Review the draft', 'r2'],
      ['Review', 'r1'],
      ['Fix [UI] *now*', 'f-1'],
    ],
  });
});

test('an address, a path, a longer word and an unknown name are no Thread', () => {
  const text = 'me@Review.com @Reviewer @Review/notes.md @Nobody';
  assert.deepEqual(tagsIn(text, tags), []);
  assert.equal(writeTags(text, tags), text);
  assert.deepEqual(readTags('[a link](#task=r1)').tags, []);
});

test('a second Thread of the same name gets a name of its own', () => {
  assert.equal(tagName('Review', 'r1', 'ask @Review', tags), 'Review');
  assert.equal(tagName('Review', 'abcdef', 'ask @Review', tags), 'Review (abcd)');
  assert.equal(tagName('Review', 'abcdef', 'ask ', tags), 'Review');
});

const thread = (id: string, name: string, more: Partial<SessionSummary> = {}) =>
  ({ id, name, project_id: 'p', stage: 'active', updated_at: '2027-01-01T00:00:00Z', ...more }) as SessionSummary;

test('the list has the active Threads, those of the group first', () => {
  const own = thread('own', 'Own', { thread_group: { id: 'g' } });
  const sessions = [
    own,
    thread('far', 'Draft far', { project_id: 'q', updated_at: '2027-01-02T00:00:00Z' }),
    thread('near', 'Draft near'),
    thread('group', 'Draft group', { project_id: 'q', thread_group: { id: 'g' } }),
    thread('twin', 'Draft near'),
    thread('done', 'Draft done', { stage: 'settled' }),
  ];
  const all = nameable(sessions);
  assert.deepEqual(
    threadsFor(all, 'DRAFT', own).map((t) => t.id),
    ['group', 'near', 'twin', 'far'],
  );
  assert.deepEqual([...all.tags.keys()], ['Own', 'Draft far', 'Draft group']);
  // What a token of another Thread changes is not in the list: the composer does not draw.
  assert.equal(nameable(sessions.map((s) => ({ ...s, tokens: 1 }) as SessionSummary)), all);
});
