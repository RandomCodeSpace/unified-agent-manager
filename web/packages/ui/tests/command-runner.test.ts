import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_OUTPUT,
  MAX_RUNS,
  appendChunk,
  capRuns,
  commandHistory,
  formatDuration,
  streamSse,
} from '../src/lib/commandRunner.ts';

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

test('output joins the last chunk of its stream until that is long', () => {
  let chunks = appendChunk([], { stream: 'stdout', data: 'a' });
  chunks = appendChunk(chunks, { stream: 'stdout', data: 'b' });
  chunks = appendChunk(chunks, { stream: 'stderr', data: 'c' });
  chunks = appendChunk(chunks, { stream: 'stdout', data: 'd' });
  assert.deepEqual(chunks, [
    { stream: 'stdout', data: 'ab' },
    { stream: 'stderr', data: 'c' },
    { stream: 'stdout', data: 'd' },
  ]);
  const long = 'x'.repeat(16 * 1024);
  assert.equal(appendChunk([{ stream: 'stdout', data: long }], { stream: 'stdout', data: 'y' }).length, 2);
});

test('the log keeps the newest commands and output, dropping the oldest output first', () => {
  const run = (data) => ({ chunks: data ? [{ stream: 'stdout', data }] : [] });
  const few = [run('a'), run('b')];
  assert.deepEqual(capRuns(few), few);
  assert.equal(capRuns(Array.from({ length: MAX_RUNS + 3 }, (_, i) => run(String(i)))).at(0).chunks[0].data, '3');

  const capped = capRuns([run('x'.repeat(MAX_OUTPUT)), run(''), run(`${'y'.repeat(10)}tail`)]);
  assert.deepEqual(
    capped.map((r) => [r.chunks.reduce((n, c) => n + c.data.length, 0), !!r.cut]),
    [
      [MAX_OUTPUT - 14, true],
      [0, false],
      [14, false],
    ],
  );
  // One command over the cap on its own loses its start and keeps its end.
  const [alone] = capRuns([
    {
      chunks: [
        { stream: 'stderr', data: 'gone' },
        { stream: 'stdout', data: `${'z'.repeat(MAX_OUTPUT)}end` },
      ],
    },
  ]);
  assert.equal(alone.cut, true);
  assert.equal(alone.chunks.length, 1);
  assert.equal(alone.chunks[0].data.length, MAX_OUTPUT);
  assert.ok(alone.chunks[0].data.endsWith('end'));
});
