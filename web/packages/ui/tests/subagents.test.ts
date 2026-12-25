import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agentCounts,
  agentCountText,
  countParts,
  countSubagents,
  families,
  followUps,
  indexGroups,
  inFilter,
  mainCall,
  matches,
  mergeOutline,
  namedSubagent,
  parentMap,
  replyIndex,
  runLines,
  subagentName,
  totalTokens,
} from '../src/lib/subagents.ts';

const at = (m) => `2026-10-02T17:${String(m).padStart(2, '0')}:00Z`;
const user = (id, m, text = `Message ${id}`) => ({ id, kind: 'user', time: at(m), text });
const call = (id, m) => ({ id, kind: 'tool', time: at(m), tool: { name: 'task', status: 'completed' } });
const agent = (id, parent, status = 'completed', extra = {}) => ({
  id,
  name: `Agent ${id}`,
  parent_tool_call_id: parent,
  status,
  ...extra,
});

test('a reply counts its subagents: finished is completed or idle, stopped is cancelled, only the parts that are not zero', () => {
  const c = countSubagents([
    agent('a', 'c1'),
    agent('b', 'c2', 'idle'),
    agent('c', 'c3', 'failed'),
    agent('d', 'c4', 'running'),
    agent('e', 'c5', 'cancelled'),
  ]);
  assert.deepEqual(c, { total: 5, running: 1, done: 2, failed: 1, stopped: 1 });
  assert.deepEqual(countParts(c), [
    { text: '2 finished', tone: 'success' },
    { text: '1 failed', tone: 'error' },
    { text: '1 running', tone: 'accent' },
    { text: '1 stopped', tone: 'muted' },
  ]);
  assert.deepEqual(countParts(countSubagents([agent('a', 'c1')])), [{ text: '1 finished', tone: 'success' }]);
});

test('the Agents head counts the subagents, and names the commands and the started threads: what runs, or all when nothing does', () => {
  const words = (subagents, commands, threads = []) =>
    agentCountText(
      agentCounts(
        subagents.map((status) => ({ status })),
        commands.map((status) => ({ status })),
        threads.map((running) => ({ running })),
      ),
    );
  assert.equal(words(['running', 'running'], []), '2 running');
  assert.equal(words(['running', 'running', 'completed'], ['running', 'completed']), '2 running · 1 command');
  assert.equal(words(['completed'], ['running', 'running']), '2 commands running');
  assert.equal(words(['completed', 'failed'], ['completed', 'cancelled']), '2 · 2 commands');
  assert.equal(words(['completed'], []), '1');
  assert.equal(words([], ['completed']), '1 command');
  assert.equal(words([], []), '');
  assert.equal(words(['running'], [], [true, false]), '1 running · 1 thread');
  assert.equal(words([], [], [true, true, false]), '2 threads running');
  assert.equal(words(['completed'], ['completed'], [false, false]), '1 · 1 command · 2 threads');
});

test('one call shared by two subagent records keeps the later', () => {
  const twice = [agent('old', 'c1'), agent('new', 'c1')];
  assert.equal(parentMap(twice).get('c1').id, 'new');
  assert.equal(parentMap(twice), parentMap(twice));
});

test('replies come from the identity index: every call counts, loaded or not, and a steer stays in its reply', () => {
  const index = [
    call('c0', 0),
    user('u1', 1),
    call('c1', 2),
    { ...user('s', 3), delivery: 'steer' },
    call('c2', 4),
    call('c3', 5),
    user('u2', 6),
  ];
  const r = replyIndex(index, [agent('a1', 'c1'), agent('a3', 'c3'), agent('a0', 'c0')]);
  assert.deepEqual(
    r.list.map((x) => [x.key, x.time, x.calls, x.subagents.map((s) => s.id)]),
    [
      ['start', undefined, ['c0'], ['a0']],
      ['u1', at(1), ['c1', 'c2', 'c3'], ['a1', 'a3']],
      ['u2', at(6), [], []],
    ],
  );
  assert.equal(r.ofCall.get('c2').key, 'u1');
  assert.equal(r.byKey.get('u2').calls.length, 0);
});

test('a task call that failed before a subagent started is no call of its reply; one whose subagent failed is', () => {
  const refused = { ...call('c1', 2), tool: { name: 'task', status: 'failed' } };
  const crashed = { ...call('c2', 3), tool: { name: 'task', status: 'failed' } };
  const r = replyIndex(
    [user('u1', 1), refused, crashed, call('c3', 4)],
    [agent('a2', 'c2', 'failed'), agent('a3', 'c3')],
  );
  assert.deepEqual(
    r.list.map((x) => [x.calls, x.subagents.map((s) => s.id)]),
    [
      [
        ['c2', 'c3'],
        ['a2', 'a3'],
      ],
    ],
  );
  assert.equal(r.ofCall.has('c1'), false);
});

test("a subagent's mark is its call's place in the reply, for any number of them; one alone has none", () => {
  const items = [
    user('u1', 0),
    call('c1', 1),
    call('c2', 2),
    user('u2', 3),
    ...Array.from({ length: 6 }, (_, n) => call(`d${n}`, 4 + n)),
    user('u3', 12),
    call('e1', 13),
  ];
  const { places } = replyIndex(items, [
    agent('a2', 'c2'),
    agent('a1', 'c1'),
    // Of six calls two are loaded: each keeps its place.
    agent('b0', 'd0'),
    agent('b5', 'd5'),
    agent('alone', 'e1'),
  ]);
  assert.deepEqual(Object.fromEntries(places), { a1: 1, a2: 2, b0: 1, b5: 6 });
});

test('background commands join the reply whose span holds their start, Fusion turns the message they routed; one without a start, the last group', () => {
  const index = [user('u1', 0), call('c1', 1), user('u2', 10)];
  const groups = indexGroups(index, [], [agent('a', 'c1')], new Map(), {
    commands: [
      { id: 'early', command: 'make', status: 'completed', started_at: at(2) },
      { id: 'late', command: 'npm test', status: 'running', started_at: at(12) },
      { id: 'unknown', command: 'ls', status: 'completed' },
    ],
    // Fusion routes the prompt before Copilot records it.
    fusions: [{ id: 'f', pattern: 'critique', started_at: at(9), phases: [] }],
  });
  assert.deepEqual(
    groups.map((g) => [g.key, g.subagents.map((s) => s.id), g.commands.map((c) => c.id), g.fusions.map((f) => f.id)]),
    [
      ['u2', [], ['late'], ['f']],
      ['u1', ['a'], ['early'], []],
      ['', [], ['unknown'], []],
    ],
  );
});

test('a subagent with several runs lists each: when, who started it, and how it ended', () => {
  assert.deepEqual(
    runLines(agent('a', 'c', 'running', { runs: [{ started_at: at(5), status: 'running', trigger: 'spawn' }] })),
    [],
  );
  const lines = runLines(
    agent('a', 'c', 'running', {
      runs: [
        { started_at: at(5), ended_at: '2026-10-02T17:07:40Z', status: 'completed', trigger: 'spawn' },
        { started_at: at(14), ended_at: at(15), status: 'failed', trigger: 'user' },
        { started_at: at(20), ended_at: at(21), status: 'cancelled', trigger: 'agent' },
        { started_at: at(26), status: 'running', trigger: 'agent' },
      ],
    }),
  );
  assert.deepEqual(
    lines.map((l) => [l.n, l.started_at, l.trigger, l.outcome, l.tone]),
    [
      [1, at(5), 'started by the agent', '✓ 2m 40s', 'success'],
      [2, at(14), 'your follow-up', '✗ failed · 1m 0s', 'error'],
      [3, at(20), 'resumed by the agent', 'stopped', 'muted'],
      [4, at(26), 'resumed by the agent', 'running', 'accent'],
    ],
  );
});

test('the filter reads name and summary; the index filters by status', () => {
  assert.equal(matches(agent('a', 'c', 'completed', { name: 'Audit internal/Store' }), '', 'store'), true);
  assert.equal(matches(agent('a', 'c'), 'go vet: undefined: pageCursor', 'PAGECURSOR'), true);
  assert.equal(matches(agent('a', 'c'), 'nothing', 'store'), false);
  assert.equal(matches(agent('a', 'c'), 'nothing', '  '), true);
  // The Utility name and the agent's own both match.
  const named = agent('a', 'c', 'completed', { name: 'inventory-bug-review', label: 'Inventory bug review' });
  assert.equal(matches(named, '', 'bug review'), true);
  assert.equal(matches(named, '', 'bug-review'), true);
  assert.equal(subagentName(named), 'Inventory bug review');
  assert.equal(subagentName(agent('a', 'c', 'completed', { name: 'inventory-bug-review' })), 'inventory-bug-review');
  assert.equal(inFilter(agent('a', 'c', 'idle'), 'done'), true);
  assert.equal(inFilter(agent('a', 'c', 'cancelled'), 'done'), false);
  assert.equal(inFilter(agent('a', 'c', 'cancelled'), 'all'), true);
  assert.equal(inFilter(agent('a', 'c', 'cancelled'), 'stopped'), true);
  assert.equal(inFilter(agent('a', 'c', 'failed'), 'stopped'), false);
});

test('the header index groups subagents by the user message that started their reply, newest first, never by turn number', () => {
  const index = [
    user('u1', 0),
    call('c1', 1),
    call('c2', 2),
    user('u2', 5),
    { ...user('s', 6), delivery: 'steer' },
    call('c3', 7),
  ];
  const items = [
    user('u1', 0, 'Audit every package.\nOne subagent each.'),
    user('u2', 5, '  Retry the failed ones.  '),
  ];
  const subagents = [
    agent('a3', 'c3', 'running'),
    agent('a1', 'c1'),
    agent('a2', 'c2', 'failed'),
    agent('lost', 'c-gone'),
  ];
  const groups = indexGroups(index, items, subagents);
  assert.deepEqual(
    groups.map((g) => [g.key, g.text, g.time, g.subagents.map((s) => s.id)]),
    [
      ['u2', 'Retry the failed ones.', at(5), ['a3']],
      ['u1', 'Audit every package.', at(0), ['a1', 'a2']],
      ['', '', undefined, ['lost']],
    ],
  );
  // A message whose text is neither loaded nor outlined keeps its time; the caller words it.
  const bare = index.map((i) => (i.kind === 'user' ? { ...i, text: undefined } : i));
  assert.deepEqual(
    indexGroups(bare, [], [agent('a1', 'c1')]).map((g) => [g.key, g.text, g.time]),
    [['u1', '', at(0)]],
  );
});

test('a full run record marks where earlier runs were dropped', () => {
  const run = (m, trigger = 'agent') => ({
    started_at: at(m % 60),
    ended_at: at(m % 60),
    status: 'completed',
    trigger,
  });
  const full = agent('a', 'c', 'completed', {
    runs: [run(0, 'spawn'), ...Array.from({ length: 49 }, (_, i) => run(i + 1))],
  });
  const lines = runLines(full);
  assert.deepEqual(
    lines.slice(0, 3).map((l) => [l.n, l.gapBefore]),
    [
      [1, false],
      [null, true],
      [null, false],
    ],
  );
  assert.equal(lines.at(-1).n, null);
});

test('a run without a recorded start keeps its line without a time', () => {
  const lines = runLines(
    agent('a', 'c', 'running', {
      runs: [
        { status: 'completed', trigger: 'spawn' },
        { started_at: at(20), status: 'running', trigger: 'user' },
      ],
    }),
  );
  assert.deepEqual(
    lines.map((l) => [l.n, l.started_at, l.outcome]),
    [
      [1, undefined, '✓'],
      [2, at(20), 'running'],
    ],
  );
});

test("a subagent another one spawned joins its top-level ancestor's reply and index group, its call with it", () => {
  const index = [user('u1', 0), call('c1', 1), user('u2', 5), call('c2', 6)];
  const outer = agent('outer', 'c1');
  const inner = agent('inner', 'k1', 'completed', { parent_agent_id: 'outer' });
  const deeper = agent('deeper', 'k2', 'failed', { parent_agent_id: 'inner' });
  const lost = agent('lost', 'k3', 'completed', { parent_agent_id: 'not-loaded' });
  const subagents = [outer, agent('later', 'c2'), inner, deeper, lost];
  assert.equal(mainCall(deeper, subagents), 'c1');
  assert.equal(mainCall(lost, subagents), undefined);
  const r = replyIndex(index, subagents);
  assert.deepEqual(
    r.byKey.get('u1').subagents.map((s) => s.id),
    ['outer', 'inner', 'deeper'],
  );
  assert.deepEqual(r.byKey.get('u1').calls, ['c1', 'k1', 'k2']);
  assert.equal(r.ofCall.get('k2').key, 'u1');
  const groups = indexGroups(index, index, subagents);
  assert.deepEqual(
    groups.map((g) => [g.key, g.subagents.map((s) => s.id)]),
    [
      ['u2', ['later']],
      ['u1', ['outer', 'inner', 'deeper']],
      ['', ['lost']],
    ],
  );
});

test("the server's outline places subagents whose reply is not loaded; loaded items it lacks go by time", () => {
  const server = [
    { id: 'u1', kind: 'user', time: at(10), text: 'Audit every package' },
    { id: 'c1', kind: 'tool', time: at(11), tool: { name: 'task' } },
    { id: 'u2', kind: 'user', time: at(15), text: 'Thanks' },
  ];
  const held = [{ ...server[2], text: 'Thanks, all of it' }, call('c2', 16)];
  const older = user('u0', 1);
  const merged = mergeOutline(server, [older, ...held]);
  assert.deepEqual(
    merged.map((i) => i.id),
    ['u0', 'u1', 'c1', 'u2', 'c2'],
  );
  assert.equal(mergeOutline(undefined, held), held);
  const subagents = [agent('a1', 'c1'), agent('a2', 'c2')];
  assert.deepEqual(
    replyIndex(merged, subagents)
      .byKey.get('u1')
      .subagents.map((s) => s.id),
    ['a1'],
  );
  const groups = indexGroups(merged, held, subagents);
  assert.deepEqual(
    groups.map((g) => [g.key, g.text]),
    [
      ['u2', 'Thanks, all of it'],
      ['u1', 'Audit every package'],
    ],
  );
});

test('a list draws families: each subagent then the ones it spawned, running families first, then failed, done and stopped ones, else in spawn order', () => {
  const list = [
    agent('stop1', 'c0', 'cancelled'),
    agent('done1', 'c1'),
    agent('outer', 'c2'),
    agent('run1', 'c3', 'running'),
    agent('inner', 'k1', 'failed', { parent_agent_id: 'outer' }),
    agent('deeper', 'k2', 'completed', { parent_agent_id: 'inner' }),
    agent('orphan', 'k3', 'completed', { parent_agent_id: 'gone' }),
  ];
  assert.deepEqual(
    families(list).map((f) => f.rows.map((r) => `${r.subagent.id}:${r.depth}`)),
    [['run1:0'], ['outer:0', 'inner:1', 'deeper:2'], ['done1:0'], ['orphan:0'], ['stop1:0']],
  );
  // Unranked, they nest the same way but keep spawn order.
  assert.deepEqual(
    families(list, false).map((f) => f.head.id),
    ['stop1', 'done1', 'outer', 'run1', 'orphan'],
  );
  assert.equal(
    totalTokens([
      agent('a', 'c', 'completed', { tokens: 1200 }),
      agent('b', 'c'),
      agent('d', 'c', 'running', { tokens: 800 }),
    ]),
    2000,
  );
});

test("a reply's span names a subagent only as its whole exact name, unique in the reply, or in code its id or the id's first 8 characters", () => {
  const lister = { id: '28329ff5-1111-4222-8333-444455556666', name: 'Quick lister', status: 'completed' };
  const twins = [
    { id: 'd1', name: 'Reviewer', status: 'completed' },
    { id: 'd2', name: 'Reviewer', status: 'completed' },
  ];
  const all = [lister, ...twins];
  assert.equal(namedSubagent('Quick lister', all, false), lister);
  assert.equal(namedSubagent('Quick lister', all, true), lister);
  // More words, another case or a shared name: plain.
  for (const text of ['Quick lister.', 'the Quick lister', 'quick lister', 'Reviewer', ''])
    assert.equal(namedSubagent(text, all, false), undefined, text);
  // An id only in code: the full one or its 8-character prefix, never a shorter one.
  assert.equal(namedSubagent('28329ff5', all, true), lister);
  assert.equal(namedSubagent(lister.id, all, true), lister);
  assert.equal(namedSubagent('28329ff5', all, false), undefined);
  assert.equal(namedSubagent('28329f', all, true), undefined);
  assert.equal(namedSubagent('d1', all, true), twins[0]);
  assert.equal(namedSubagent('Reviewer', all, true), undefined);
});

test('a later run belongs to the reply whose span holds its start; the spawn run, an unrecorded start and one before the first message point nowhere', () => {
  const index = [call('c0', 0), user('u1', 1), call('c1', 2), user('u2', 10), user('u3', 20), call('c3', 21)];
  const run = (m, trigger = 'agent', status = 'completed') => ({
    started_at: m === undefined ? undefined : at(m),
    status,
    trigger,
  });
  const subagents = [
    // Spawned in turn 1, run again in turn 1 (stays), twice in turn 3 (one reference, the latest run), once without a start.
    agent('a1', 'c1', 'running', {
      runs: [run(2, 'spawn'), run(5), run(21, 'user'), run(undefined), run(25, 'agent', 'running')],
    }),
    // Before the first message: its later run points to turn 2 without a turn of its own.
    agent('a0', 'c0', 'completed', { runs: [run(0, 'spawn'), run(12, 'user')] }),
    agent('a3', 'c3', 'completed', { runs: [run(21, 'spawn')] }),
  ];
  // Turns are numbered as the todo reader numbers them, by the turn timings: a turn no message started still counts.
  const timings = [
    { id: 't1', user_item_id: 'u1' },
    { id: 'tx', user_item_id: '' },
    { id: 't2', user_item_id: 'u2' },
    { id: 't3', user_item_id: 'u3' },
  ];
  assert.deepEqual(
    [...replyIndex(index, subagents, timings).turns].filter(([k]) => k),
    [
      ['u1', 1],
      ['u2', 3],
      ['u3', 4],
    ],
  );
  const replies = replyIndex(
    index,
    subagents,
    timings.filter((t) => t.user_item_id),
  );
  assert.deepEqual(
    [...replies.turns],
    [
      ['u1', 1],
      ['u2', 2],
      ['u3', 3],
    ],
  );
  const follow = followUps(replies);
  assert.deepEqual(
    [...follow].map(([key, refs]) => [key, refs.map((f) => [f.subagent.id, f.turn, f.run.started_at, f.run.status])]),
    [
      ['u2', [['a0', undefined, at(12), 'completed']]],
      ['u3', [['a1', 1, at(25), 'running']]],
    ],
  );
  // A run before the first message, with only a reply after it, still lands nowhere.
  const early = [agent('b', 'c1', 'completed', { runs: [run(2, 'spawn'), run(0)] })];
  assert.equal(followUps(replyIndex(index, early)).size, 0);
});

test("a reply's follow-ups join its index group, and open one for a reply that spawned none", () => {
  const index = [user('u1', 0), call('c1', 1), user('u2', 10), user('u3', 20), call('c3', 21)];
  const items = [user('u2', 10, 'Ask the reviewer again.')];
  const subagents = [
    agent('a1', 'c1', 'completed', {
      runs: [
        { started_at: at(1), status: 'completed', trigger: 'spawn' },
        { started_at: at(11), status: 'completed', trigger: 'user' },
        { started_at: at(22), status: 'completed', trigger: 'agent' },
      ],
    }),
    agent('a3', 'c3'),
  ];
  const groups = indexGroups(index, items, subagents, followUps(replyIndex(index, subagents)));
  assert.deepEqual(
    groups.map((g) => [g.key, g.text, g.subagents.map((s) => s.id), g.refs.map((f) => f.subagent.id)]),
    [
      ['u3', 'Message u3', ['a3'], ['a1']],
      ['u2', 'Ask the reviewer again.', [], ['a1']],
      ['u1', 'Message u1', ['a1'], []],
    ],
  );
});
