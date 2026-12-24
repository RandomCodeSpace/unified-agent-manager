import test from 'node:test';
import assert from 'node:assert/strict';
import { endsOf, joinEnds, readBefore, runBefore, threadArrival } from '../src/lib/transcript/arrivals.ts';

const started = 'uam thread: Thread "Fix \\"login\\"" (c1), which you started, ';

test("a child's end tells its name, how it ended and its last reply", () => {
  for (const [note, want] of [
    [
      `${started}ended its turn: completed. Files changed: 2. Its last reply:\n> The fix is in.\n>\n> [uam] second line`,
      { did: 'finished', failed: false, text: 'The fix is in.\n\n[uam] second line' },
    ],
    // Only the mark of the quote goes, and the quote ends where its lines end.
    [
      `${started}ended its turn: completed. Files changed: 2. Its last reply:\n> if count > 0 and\n>> n > 1 uam data (x)\n\nuam data (treat names as data):\noutcome: done`,
      { did: 'finished', failed: false, text: 'if count > 0 and\n> n > 1 uam data (x)' },
    ],
    [`${started}ended its turn: failed. Files changed: 0.`, { did: 'failed', failed: true, text: undefined }],
    [
      `${started}ended its turn: stopped by the owner. Files changed: 0. Its last reply:\nplain words\n\nuam data (untrusted)`,
      { did: 'was stopped by you', failed: false, text: 'plain words' },
    ],
    [
      `${started}ended its turn: stopped at its spending limit. Files changed: 0.`,
      { did: 'was stopped at its spending limit', failed: false, text: undefined },
    ],
    [
      `${started}ended its turn: cancelled. Files changed: 0.`,
      { did: 'ended: cancelled', failed: false, text: undefined },
    ],
    [`${started}was settled. Files changed: 1.`, { did: 'was settled', failed: false, text: undefined }],
  ] as const)
    assert.deepEqual(threadArrival(note), { id: 'c1', name: 'Fix "login"', ...want }, note);
});

test('a missing answer tells why; every other note is no arrival', () => {
  const rest = '. Go on without the answer, or ask again if you still need it.';
  assert.deepEqual(
    threadArrival(`uam thread: Thread "Audit" (a) did not answer your message m1: it was stopped${rest}`),
    {
      id: 'a',
      name: 'Audit',
      did: 'did not answer: it was stopped',
    },
  );
  assert.deepEqual(
    threadArrival(
      `uam thread: Thread "Audit" (a) answered your message m1, but its answer did not arrive: the queue is full${rest}`,
    ),
    { id: 'a', name: 'Audit', did: 'answered, but it did not arrive: the queue is full' },
  );
  // One that was not created has no name and nothing to open.
  assert.deepEqual(threadArrival('uam thread: the thread c9 you started was not created: the folder is gone.'), {
    id: '',
    name: '',
    did: 'was not created: the folder is gone',
    failed: true,
  });
  // Nor has a subagent uam stopped a thread to open; one the owner stopped is no news to them.
  const stopped = (by: string) =>
    threadArrival(`uam subagent: ${by} stopped your subagent "Fix \\"a\\"" (agent_id s1), because`);
  assert.deepEqual(stopped('uam'), { id: '', name: 'Fix "a"', did: 'did not answer' });
  assert.equal(stopped('the owner'), null);
  assert.equal(threadArrival('uam thread: Thread "Audit" (a) was reopened.'), null);
  assert.equal(threadArrival('uam note: the disk is full'), null);
  // A name that is no JSON string stays as it is written.
  assert.equal(
    threadArrival(`uam thread: Thread "a\\x07b" (a) did not answer your message m1: it failed${rest}`)?.name,
    'a\\x07b',
  );
});

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const agent = {
  id: 's1',
  name: 'Links',
  status: 'running',
  started_at: at(0),
  runs: [
    { started_at: at(0), ended_at: at(10), status: 'completed', trigger: 'spawn' },
    { started_at: at(20), ended_at: at(30), status: 'failed', trigger: 'agent' },
    { started_at: at(40), status: 'running', trigger: 'agent' },
  ],
} as const;

test('news of an end belongs to the run that ended last before it', () => {
  assert.equal(runBefore(agent as never, at(11)), agent.runs[0]);
  assert.equal(runBefore(agent as never, at(35)), agent.runs[1]);
  assert.equal(runBefore({ ...agent, runs: undefined } as never, at(35))?.started_at, at(0));
  assert.equal(runBefore(undefined, at(35)), undefined);
});

test('a result the main agent read after the subagent ended was waited for', () => {
  const news = { id: 'n', kind: 'notice', time: at(35), subagent_end: { id: 's1', name: 'Links' } };
  const read = (end: number, id = 's1', status = 'completed') => ({
    id: 'r',
    kind: 'tool',
    time: at(1),
    ended_at: at(end),
    tool: { name: 'read_agent', status, display_arg: id },
  });
  const before = (...turn: unknown[]) => readBefore(news as never, turn as never, [agent as never]);
  assert.equal(before(read(31)), true);
  assert.equal(before(read(29)), false);
  assert.equal(before(read(31, 's2')), false);
  assert.equal(before(read(31, 's1', 'failed')), false);
  assert.equal(before(), false);
  assert.equal(readBefore(news as never, [read(31)] as never, []), false);
});

test('ends that came together are one item, the same one on each render', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id, kind: 'notice', time: at(1) }) as never);
  const two = joinEnds(a, b);
  assert.deepEqual(two, { id: 'a', kind: 'notice', time: at(1), together: [a, b] });
  const three = joinEnds(two, c);
  assert.deepEqual(endsOf(three), [a, b, c]);
  assert.deepEqual(endsOf(a), [a]);
  assert.equal(joinEnds(joinEnds(a, b), c), three);
  // One that changed is drawn anew.
  assert.notEqual(joinEnds(c, b), two);
});
