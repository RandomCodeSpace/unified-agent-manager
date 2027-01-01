import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_OUTPUT,
  MAX_RUNS,
  appendOutput,
  capRuns,
  commandHistory,
  formatDuration,
  streamSse,
  type Logged,
} from '../src/lib/commandRunner.ts';

test('standard error stays with its part of the retained output', () => {
  let run: Logged = { output: '' };
  run = appendOutput(run, 'stderr', 'first\n');
  run = appendOutput(run, 'stdout', 'x'.repeat(MAX_OUTPUT) + '\n');
  run = appendOutput(run, 'stderr', 'sec');
  run = appendOutput(run, 'stderr', 'ond\n');
  run = appendOutput(run, 'stdout', 'done');
  const [kept] = capRuns([run]);
  assert.equal(kept.output, 'second\ndone');
  assert.deepEqual(kept.stderr, [{ start: 0, end: 7 }]);
});

/** The events `streamSse` reads from `text`, sent as byte chunks of `size`. */
async function events(text, size) {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
  const heard = [];
  await streamSse(body, (event, data) => heard.push([event, data]));
  return heard;
}

test('events are read whole wherever the stream is cut, a multi-byte character included', async () => {
  const stream =
    'event: start\ndata: {"cwd":"/tmp/€"}\n\nevent: output\ndata: {"data":"héllo"}\n\nevent: done\ndata: {}\n\n';
  const want = [
    ['start', '{"cwd":"/tmp/€"}'],
    ['output', '{"data":"héllo"}'],
    ['done', '{}'],
  ];
  for (const size of [1, 2, 3, 7, 16, stream.length * 4])
    assert.deepEqual(await events(stream, size), want, `chunks of ${size}`);
});

test('lines end in LF or CRLF, data lines join, and comments and unknown fields are skipped', async () => {
  assert.deepEqual(await events('event: output\r\ndata: one\r\ndata: two\r\n\r\n', 5), [['output', 'one\ntwo']]);
  assert.deepEqual(await events(': heartbeat\nid: 7\nretry: 100\ndata:no space\n\n', 4), [['message', 'no space']]);
  assert.deepEqual(await events('data:  two spaces\n\n', 3), [['message', ' two spaces']]);
});

test('an event without data, or one the stream ends inside, is not reported', async () => {
  assert.deepEqual(await events('event: keep-alive\n\nevent: done\ndata: {}', 6), []);
  assert.deepEqual(await events('', 1), []);
});

test('history steps back and forward, and returns what was being typed', () => {
  const history = commandHistory();
  assert.equal(history.step(-1, 'draft'), null);
  assert.equal(history.step(1, 'draft'), null);
  history.push('ls');
  history.push('pwd');
  assert.equal(history.step(-1, 'git st'), 'pwd');
  assert.equal(history.step(-1, 'pwd'), 'ls');
  assert.equal(history.step(-1, 'ls'), null);
  assert.equal(history.step(1, 'ls'), 'pwd');
  assert.equal(history.step(1, 'pwd'), 'git st');
  assert.equal(history.step(1, 'git st'), null);
});

test('a command run twice in a row is one entry, and running one returns to the newest', () => {
  const history = commandHistory();
  history.push('ls');
  history.push('ls');
  history.push('pwd');
  history.push('ls');
  assert.equal(history.step(-1, ''), 'ls');
  assert.equal(history.step(-1, ''), 'pwd');
  history.push('date');
  assert.equal(history.step(-1, 'typed'), 'date');
  assert.equal(history.step(1, 'date'), 'typed');
  assert.equal(history.step(-1, ''), 'date');
  assert.equal(history.step(-1, ''), 'ls');
  assert.equal(history.step(-1, ''), 'pwd');
  assert.equal(history.step(-1, ''), 'ls');
  assert.equal(history.step(-1, ''), null);
});

test(`history keeps the newest ${MAX_RUNS} commands`, () => {
  const history = commandHistory();
  for (let i = 0; i < MAX_RUNS + 5; i++) history.push(`echo ${i}`);
  let oldest = '';
  for (let next = history.step(-1, ''); next !== null; next = history.step(-1, '')) oldest = next;
  assert.equal(oldest, 'echo 5');
});

test('a duration reads as milliseconds, seconds, or minutes and seconds', () => {
  assert.equal(formatDuration(0), '0ms');
  assert.equal(formatDuration(12), '12ms');
  assert.equal(formatDuration(999), '999ms');
  assert.equal(formatDuration(1000), '1.0s');
  assert.equal(formatDuration(1449), '1.4s');
  assert.equal(formatDuration(59_999), '59.9s');
  assert.equal(formatDuration(60_000), '1m 00s');
  assert.equal(formatDuration(65_400), '1m 05s');
  assert.equal(formatDuration(3_725_000), '62m 05s');
});

test('the log keeps the newest commands and output, dropping the oldest output first', () => {
  const few = [{ output: 'a' }, { output: 'b' }];
  assert.equal(capRuns(few), few);
  assert.equal(capRuns(Array.from({ length: MAX_RUNS + 3 }, (_, i) => ({ output: String(i) })))[0].output, '3');

  // A quarter of the room is free again after a cut, so the next letter cuts nothing.
  const capped = capRuns([{ output: 'x'.repeat(MAX_OUTPUT) }, { output: '' }, { output: 'the tail' }]);
  assert.deepEqual(
    capped.map((r) => [r.output.length, !!r.cut]),
    [
      [(MAX_OUTPUT * 3) / 4 - 8, true],
      [0, false],
      [8, false],
    ],
  );
  assert.equal(capRuns(capped), capped);
  // One command over the cap loses its start, up to the end of a line, and keeps its end.
  const line = `${'z'.repeat(99)}\n`;
  const [alone] = capRuns([{ output: `${line.repeat(MAX_OUTPUT / 100 + 1)}end` }]);
  assert.equal(alone.cut, true);
  assert.ok(alone.output.startsWith(line) && alone.output.endsWith('\nend'));
  assert.ok(alone.output.length <= (MAX_OUTPUT * 3) / 4);
});
