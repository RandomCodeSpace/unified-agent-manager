import assert from 'node:assert/strict';
import test from 'node:test';
import { arrive, threadOpened } from '../src/lib/arrive.ts';

test('answers show in the order in which they came, also when the last one comes after the opening', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 5000;
  t.mock.method(performance, 'now', () => now);
  const pass = (ms: number) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  const shown: string[] = [];
  const show = (name: string) => arrive(() => shown.push(name));

  show('before any thread');
  assert.deepEqual(shown.splice(0), ['before any thread'], 'nothing waits when no thread opens');

  threadOpened();
  show('a');
  pass(60);
  show('b');
  assert.deepEqual(shown, []);
  pass(40);
  assert.deepEqual(shown.splice(0), ['a', 'b'], 'together, once the first waited its time');

  pass(860);
  show('old');
  pass(50);
  show('new');
  assert.deepEqual(shown.splice(0), ['old', 'new'], 'the one that waits goes first');
  pass(200);
  assert.deepEqual(shown, [], 'and only once');
});
