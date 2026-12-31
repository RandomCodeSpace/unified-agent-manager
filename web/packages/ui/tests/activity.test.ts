import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agentIdOf,
  callState,
  callWords,
  changedFiles,
  currentStep,
  firstErrorLine,
  foldLabel,
  formatMs,
  itemLive,
  promoted,
  scratchPlan,
  stepFailed,
  timelineRows,
  toolKind,
  waitedWords,
  workOf,
} from '../src/lib/transcript.ts';
import { DECLINED_OUTPUT } from '../src/lib/transcript.ts';
import { checkReceipt } from '../src/lib/receipts.ts';

const at = (s) => `2026-09-25T10:00:${String(s).padStart(2, '0')}Z`;
const tool = (name, input, extra = {}) => ({ name, status: 'completed', input, ...extra });
const call = (id, t, time = at(2), extra = {}) => ({ id, kind: 'tool', tool: t, time, ...extra });
const thought = (id, time, text = 'Because.', ended) => ({
  id,
  kind: 'reasoning',
  time,
  text,
  ...(ended ? { ended_at: ended } : {}),
});
const prose = (id, time, text = 'Done.') => ({ id, kind: 'assistant', time, text });
const user = (id, time, text = 'Do it', extra = {}) => ({ id, kind: 'user', time, text, ...extra });
const perm = (id, extra = {}) => ({
  id,
  kind: 'permission',
  title: 'Run shell command',
  detail: 'ls',
  state: 'answered',
  resolution: 'allowed (yolo)',
  time: at(3),
  ...extra,
});
const q = (id, text, extra = {}) => ({
  id,
  kind: 'question',
  title: 'Question',
  state: 'answered',
  resolution: 'Answered: red',
  time: at(5),
  questions: [{ text, choices: ['red', 'blue'], custom: false }],
  ...extra,
});
const asked = (id, question, time, extra = {}) =>
  call(
    id,
    tool('ask_user', JSON.stringify({ question, choices: ['red', 'blue'] }), {
      output: 'User selected: blue',
      ...extra,
    }),
    time,
  );
const bash = (id, cmd, time = at(2), extra = {}) =>
  call(id, tool('bash', JSON.stringify({ command: cmd }), extra), time);
const read = (id, path, time = at(2)) => call(id, tool('view', JSON.stringify({ path })), time);
const edit = (id, path, time = at(2), extra = {}) => call(id, tool('edit', JSON.stringify({ path }), extra), time);
const entries = (...items) => items.map((item) => ({ item }));

test('a tool call is a command, a file, a search, a subagent or a question by its name; anything else is a tool', () => {
  assert.equal(toolKind('bash'), 'command');
  assert.equal(toolKind('PowerShell'), 'command');
  for (const n of ['view', 'read', 'edit', 'write', 'create', 'list']) assert.equal(toolKind(n), 'file');
  for (const n of ['grep', 'glob', 'web_fetch', 'web_search']) assert.equal(toolKind(n), 'search');
  assert.equal(toolKind('task'), 'subagent');
  assert.equal(toolKind('ask_user'), 'question');
  assert.equal(toolKind('mcp__x__y'), 'tool');
});

/** What of a turn's steps failed, by the key of its line. */
const failedSteps = (turn, ctx = {}) =>
  timelineRows(turn, { live: false, all: true, ...ctx })
    .filter((row) => stepFailed(row, { live: false, ...ctx }))
    .map((row) => row.key);

test('the steps keep the original SQL results of the todo list', () => {
  const turn = entries(
    call('s1', tool('sql', JSON.stringify({ query: "INSERT INTO todos (id, title) VALUES ('a', 'A')" })), at(1)),
    bash('c1', 'git status', at(2)),
    call('s2', tool('sql', JSON.stringify({ query: "UPDATE todos SET status = 'done' WHERE id = 'a'" })), at(3)),
    call('s3', tool('sql', JSON.stringify({ query: 'INSERT INTO todo_deps VALUES (1, 2)' })), at(4)),
    call('s4', tool('sql', JSON.stringify({ query: 'SELECT count(*) FROM orders' })), at(5)),
    prose('m1', at(6)),
  );
  assert.deepEqual(
    timelineRows(turn, { live: false }).map((r) => (r.type === 'entry' ? r.entry.item.id : r.type)),
    ['s1', 'c1', 's2', 's3', 's4'],
  );
});

test('a step failed when its line says so: a failed call or question, not one that has no result or that a stop cut', () => {
  const turn = entries(
    bash('c1', 'ls', at(1), { status: 'failed', output: 'boom' }),
    bash('c2', 'ls', at(2)),
    asked('a1', 'Which?', at(3)),
    asked('a2', 'Which?', at(4), { status: 'failed', output: 'boom' }),
    asked('a3', 'Which?', at(5), { output: `User responded: ${DECLINED_OUTPUT}` }),
    asked('a4', 'Which?', at(6), { status: 'running', output: undefined }),
    bash('c3', 'npm test', at(7), { status: 'running', output: undefined }),
    bash('c4', 'sleep 120', at(8), { status: 'stopped' }),
    thought('r1', at(9)),
    prose('m1', at(10)),
  );
  assert.deepEqual(failedSteps(turn), ['c1', 'a2']);
  assert.deepEqual(failedSteps(turn, { live: true }), ['c1', 'a2']);
});

test('a call the owner denied, or the budget stopped, is no failed step (F-05)', () => {
  const denied = bash('c1', 'rm -rf build', at(1), {
    status: 'failed',
    exit_code: 1,
    output: 'Permission denied by the user',
  });
  const approvals = new Map([['c1', [perm('p1', { tool_call_id: 'c1', state: 'rejected', resolution: 'denied' })]]]);
  assert.deepEqual(failedSteps(entries(denied), { approvals }), []);
  // Allowed, then failed on its own: still a failure.
  const allowed = new Map([
    ['c1', [perm('p1', { tool_call_id: 'c1', state: 'answered', resolution: 'allowed once' })]],
  ]);
  assert.deepEqual(failedSteps(entries(denied), { approvals: allowed }), ['c1']);
  const budget = bash('c5', 'sleep 8', at(5), { status: 'failed', budget_stopped: true, exit_code: 1 });
  assert.deepEqual(failedSteps(entries(budget)), []);
});

test('a command that completed with a non-zero exit, or with failing tests, is a failed step', () => {
  const turn = entries(
    bash('c1', 'false', at(1), { exit_code: 1, output: 'boom' }),
    bash('c2', 'ls', at(2), { exit_code: 0 }),
  );
  assert.deepEqual(failedSteps(turn), ['c1']);
  const run = bash('c3', 'go test ./...', at(3), {
    exit_code: 1,
    test_tool: 'go test',
    tests: { passed: 3, failed: 1 },
  });
  assert.deepEqual(failedSteps(entries(run)), ['c3']);
  assert.equal(checkReceipt([run])?.text, 'go test: 1 failed');
  assert.equal(callWords(run, false).tone, 'error');
});

test('a call the owner denied reads as denied in its step, never as failed', () => {
  const denied = bash('c1', 'touch saf-06.txt', at(1), {
    status: 'failed',
    output: 'The user rejected this tool call.',
  });
  const rejected = [perm('p1', { tool_call_id: 'c1', state: 'rejected', resolution: 'denied' })];
  const w = callWords(denied, false, rejected);
  assert.deepEqual([w.label, w.result, w.tone], ['Ran touch saf-06.txt', [{ text: 'denied', tone: 'muted' }], 'muted']);
  // Allowed, then failed on its own: still a failure.
  const allowed = [perm('p1', { tool_call_id: 'c1', state: 'answered', resolution: 'allowed once' })];
  assert.equal(callWords(denied, false, allowed).tone, 'error');
  assert.ok(callWords(denied, false, allowed).result.some((r) => r.text === 'failed'));
  // Refused without a request (uam's own hook): still a failure.
  assert.equal(callWords(denied, false).tone, 'error');
});

test('the foot line names thinking that streams or the last open call, waiting for the user when its request does', () => {
  const streaming = thought('r1', at(1));
  // A streaming thought and a running call carry their item: the foot shows them unfolded.
  assert.deepEqual(currentStep([user('u1', at(0)), streaming], { live: true, streamingId: 'r1' }), {
    label: 'Thinking…',
    tone: 'muted',
    shimmer: true,
    item: streaming,
  });
  assert.equal(currentStep([user('u1', at(0)), thought('r1', at(1))], { live: true, streamingId: 'm9' }), null);
  const running = bash('c1', 'npm test', at(2), { status: 'running' });
  assert.deepEqual(currentStep([running], { live: true }), {
    label: 'Running: bash npm test',
    tone: 'muted',
    shimmer: false,
    item: running,
  });
  // A question keeps its own place: the foot names it but does not unfold it.
  assert.equal(
    currentStep([asked('a1', 'Which?', at(2), { status: 'running', output: undefined })], { live: true }).item,
    undefined,
  );
  // A subagent's call is never the step: the live subagent card shows it.
  assert.equal(
    currentStep([call('t1', tool('task', '{"description":"d"}', { status: 'running' }))], { live: true }),
    null,
  );
  const approvals = new Map([['c1', [perm('p1', { tool_call_id: 'c1', state: 'pending', resolution: undefined })]]]);
  assert.deepEqual(currentStep([running], { live: true, approvals }), {
    label: 'Waiting for your approval: bash npm test',
    tone: 'attention',
    shimmer: false,
  });
  const question = new Map([['c1', [q('q1', 'Which?', { tool_call_id: 'c1', state: 'pending' })]]]);
  assert.equal(
    currentStep([running], { live: true, approvals: question }).label,
    'Waiting for your answer: bash npm test',
  );
  // Not live, completed, prose, or a subagent's call: the verb stands.
  assert.equal(currentStep([running], { live: false }), null);
  assert.equal(currentStep([bash('c2', 'ls', at(2))], { live: true }), null);
  assert.equal(currentStep([prose('m1', at(3))], { live: true, streamingId: 'm1' }), null);
  assert.equal(
    currentStep([running], { live: true }, (item) => item.id === 'c1'),
    null,
  );
  assert.equal(currentStep([], { live: true }), null);
});

test('promotion: failures, answered questions, images, subagents, question requests and prose stand in the answer; routine work and thoughts fold', () => {
  const ctx = { live: false };
  assert.equal(promoted({ item: prose('m1', at(1)) }, ctx), true);
  assert.equal(promoted({ item: { id: 'n1', kind: 'notice', time: at(1), text: 'Turn stopped.' } }, ctx), true);
  assert.equal(promoted({ item: user('u2', at(1), 'steer', { delivery: 'steer' }) }, ctx), true);
  assert.equal(promoted({ item: thought('r1', at(1)) }, ctx), false);
  assert.equal(promoted({ item: bash('c1', 'ls') }, ctx), false);
  assert.equal(promoted({ item: read('c2', 'a.ts') }, ctx), false);
  assert.equal(promoted({ item: edit('c3', 'a.ts') }, ctx), false);
  // A failed call folds like any other; the turn line's "1 failed" carries it.
  assert.equal(promoted({ item: bash('c4', 'ls', at(2), { status: 'failed' }) }, ctx), false);
  assert.equal(promoted({ item: { ...read('c5', 'x.png'), images: [{ id: 'i1' }] } }, ctx), true);
  assert.equal(promoted({ item: { ...read('c6', 'x.png'), images_note: '1 image was left out' } }, ctx), true);
  assert.equal(promoted({ item: asked('a1', 'Which?', at(3)) }, ctx), true);
  // A question still waiting is the action card; its call folds until it is answered.
  assert.equal(
    promoted({ item: asked('a2', 'Which?', at(3), { status: 'running', output: undefined }) }, { live: true }),
    false,
  );
  assert.equal(
    promoted({ item: call('t1', tool('task', '{"description":"d"}')) }, ctx, (item) => item.id === 't1'),
    true,
  );
  assert.equal(promoted({ item: call('t1', tool('task', '{"description":"d"}')) }, ctx), false);
  assert.equal(promoted({ interaction: q('q1', 'Then?') }, ctx), true);
  assert.equal(promoted({ interaction: perm('p1') }, ctx), false);
});

test('a turn changed the distinct paths its completed edit, write and create calls named', () => {
  const turn = entries(
    edit('c1', 'a.ts'),
    edit('c2', 'a.ts'),
    call('c3', tool('write', '{"path":"b.ts"}')),
    call('c4', tool('create', '{"file_path":"c.ts"}')),
    edit('c5', 'd.ts', at(2), { status: 'failed' }),
    read('c6', 'e.ts'),
    edit('c7', 'f.ts', at(2), { status: 'running' }),
  );
  assert.deepEqual(changedFiles(turn), ['a.ts', 'b.ts', 'c.ts']);
  assert.deepEqual(changedFiles(entries(prose('m1', at(1)))), []);
});

test('a step reads as plain words with its recorded result: the call kind, the file, the outcome, a decision', () => {
  const words = (item, live = false, approvals) => {
    const w = callWords(item, live, approvals);
    return [w.label, w.result.map((r) => r.text).join(' · '), w.tone];
  };
  assert.deepEqual(words(read('v1', 'internal/vterm/redraw.go')), ['Read redraw.go', '', 'muted']);
  assert.deepEqual(words(read('v2', 'docs/attach-flow.png')), ['Viewed attach-flow.png', '', 'muted']);
  assert.deepEqual(words(call('g1', tool('grep', '{"pattern":"1004"}'))), ['Searched “1004”', '', 'muted']);
  assert.deepEqual(
    words(call('g2', tool('grep', '', { title: 'Search "<h1>" in templates' }))),
    ['Searched "<h1>" in templates', '', 'muted'],
    'a title that already says what was searched',
  );
  assert.deepEqual(words(call('g3', tool('glob', '{"pattern":"**/*_test.go"}'))), ['Found **/*_test.go', '', 'muted']);
  assert.deepEqual(words(call('f1', tool('web_fetch', '{"url":"https://example.com/a"}'))), [
    'Fetched example.com/a',
    '',
    'muted',
  ]);
  assert.deepEqual(words(call('s1', tool('skill', '{"skill":"tdd"}'))), ['Loaded skill tdd', '', 'muted']);
  assert.deepEqual(words(bash('b1', 'go test ./...', at(2), { tests: { passed: 12, failed: 0 } })), [
    'Ran go test ./...',
    'ok · 12 passed',
    'muted',
  ]);
  assert.deepEqual(
    words(
      bash('b2', 'go vet ./...', at(2), {
        status: 'failed',
        exit_code: 1,
        output: '# pkg\nredraw.go:88:2: unreachable code\nexit status 1',
      }),
    ),
    ['Ran go vet ./...', 'exit 1 · redraw.go:88:2: unreachable code', 'error'],
  );
  assert.deepEqual(
    words(bash('b6', 'make', at(2), { exit_code: 2, output: 'make: *** [all] Error 2' })),
    ['Ran make', 'exit 2 · make: *** [all] Error 2', 'error'],
    'a completed call that exited non-zero failed',
  );
  assert.deepEqual(words(bash('b7', 'go test', at(2), { tests: { passed: 3, failed: 1 } })), [
    'Ran go test',
    '1 failed · 3 passed',
    'error',
  ]);
  // A pipe exits with its last command: exit 0 claims nothing of the test run before it.
  assert.deepEqual(
    words(
      bash('b8', 'python -m pytest tests/ | tail -20', at(2), {
        exit_code: 0,
        output: 'json.decoder.JSONDecodeError: Expecting value',
      }),
    ),
    ['Ran python -m pytest tests/ | tail -20', 'exit 0 · piped', 'muted'],
  );
  assert.deepEqual(
    words(bash('b9', 'go test ./... || true', at(2), { exit_code: 0 })),
    ['Ran go test ./... || true', 'ok', 'muted'],
    'an or-list is not a pipe',
  );
  assert.deepEqual(words(bash('b3', 'sleep 9', at(2), { status: 'running' }), true), ['Running sleep 9', '', 'muted']);
  assert.deepEqual(words(bash('b4', 'sleep 9', at(2), { status: 'running' })), ['Ran sleep 9', 'no result', 'muted']);
  assert.deepEqual(
    words(
      edit('e1', 'a/redraw.go', at(2), {
        file_edits: [{ path: 'a/redraw.go', kind: 'update', diff_status: 'available', additions: 12, deletions: 3 }],
      }),
      false,
      [perm('p1')],
    ),
    ['Edited redraw.go', '+12 −3 · auto-approved', 'muted'],
  );
  assert.deepEqual(words(bash('b5', 'rm -rf build/'), false, [perm('p2', { resolution: 'allowed once' })]), [
    'Ran rm -rf build/',
    'allowed',
    'muted',
  ]);
  assert.deepEqual(words(asked('a1', 'Which?', at(2))), ['Which?', 'answered', 'muted']);
  const intent = callWords(call('i1', tool('report_intent', '{"intent":"Running the tests"}')), false);
  assert.equal(intent.intent, true);
  assert.equal(intent.label, 'Running the tests');
  assert.equal(firstErrorLine('\nok\n'), 'ok');
});

test('the timeline folds runs of one kind, marks gaps over 30s and caps at 20 steps, every step one press away', () => {
  const sec = (s) => new Date(Date.parse('2026-09-25T10:00:00Z') + s * 1000).toISOString();
  const done = (item, s, took = 1) => ({ ...item, time: sec(s), ended_at: sec(s + took) });
  const turn = entries(
    done(thought('r1', sec(0), 'Plan.'), 0, 2),
    done(read('c1', 'a.go'), 3),
    done(read('c2', 'b.go'), 5),
    done(read('c3', 'c.go'), 7),
    done(bash('c4', 'go test'), 50), // 42s after the last read ended
    done(bash('c5', 'rm -rf x'), 52), // a person allowed it: it stands alone
    done(bash('c6', 'ls'), 200),
  );
  const approvals = new Map([['c5', [perm('p5', { resolution: 'allowed once' })]]]);
  const rows = timelineRows(turn, { live: false, approvals });
  assert.deepEqual(
    rows.map((r) =>
      r.type === 'fold'
        ? `fold:${r.items.length}`
        : r.type === 'gap'
          ? `gap:${r.ms / 1000}:${r.you ? 'you' : 'model'}`
          : `entry:${r.key}`,
    ),
    ['entry:r1', 'fold:3', 'gap:42:model', 'entry:c4', 'entry:c5', 'gap:147:model', 'entry:c6'],
  );
  // The person was asked before the call ran: the gap after it is the model's. Asked within the gap, it was theirs; a yolo answer never is.
  const later = new Map([['c5', [perm('p5', { resolution: 'allowed once', time: sec(100) })]]]);
  assert.equal(
    timelineRows(turn, { live: false, approvals: later }).find((r) => r.type === 'gap' && r.ms === 147_000).you,
    true,
  );
  const yolo = new Map([['c5', [perm('p5', { time: sec(100) })]]]);
  assert.equal(
    timelineRows(turn, { live: false, approvals: yolo }).find((r) => r.type === 'gap' && r.ms === 147_000).you,
    false,
  );
  // Right after a decided request standing alone, the gap is the person's.
  assert.deepEqual(
    timelineRows(
      [
        ...entries(done(bash('d1', 'a'), 0)),
        { interaction: perm('p9', { time: sec(2), resolution: 'allowed once' }) },
        ...entries(done(bash('d2', 'b'), 60)),
      ],
      { live: false },
    )
      .filter((r) => r.type === 'gap')
      .map((r) => r.you),
    [true],
  );
  assert.equal(foldLabel('read', 3), 'Read 3 files');
  // No recorded end, no gap: nothing is inferred from what followed.
  assert.equal(
    timelineRows(entries(read('x1', 'a.go', sec(0)), bash('x2', 'ls', sec(90))), { live: false }).filter(
      (r) => r.type === 'gap',
    ).length,
    0,
  );
  // A failed call never folds into a run, nor one that completed with a non-zero exit or failed tests.
  assert.equal(
    timelineRows(entries(done(bash('f1', 'a'), 0), done(bash('f2', 'b', at(2), { status: 'failed' }), 2)), {
      live: false,
    }).length,
    2,
  );
  assert.equal(
    timelineRows(entries(done(bash('f3', 'a'), 0), done(bash('f4', 'b', at(2), { exit_code: 2 }), 2)), { live: false })
      .length,
    2,
  );
  assert.equal(
    timelineRows(
      entries(done(bash('f5', 'a'), 0), done(bash('f6', 'b', at(2), { tests: { passed: 3, failed: 1 } }), 2)),
      { live: false },
    ).length,
    2,
  );
  // Subagents that started one after the other are one row, which has each of them.
  const task = (id: string) => call(id, tool('task', '{"description":"d"}'));
  const agent = { id: 'a' };
  const started = timelineRows(entries(task('t1'), task('t2'), done(bash('t3', 'a'), 9), task('t4')), {
    live: false,
    subagentOf: (item) => (item.id === 't3' ? undefined : agent),
  });
  assert.deepEqual(
    started.flatMap((row) => (row.type === 'agents' ? [row.agents.map(({ item }) => item.id)] : row.type)),
    [['t1', 't2'], 'entry', ['t4']],
  );
  // 30 steps of alternating kinds: the first, "17 earlier steps · Show all 30 calls", the last 12.
  const many = entries(
    ...Array.from({ length: 30 }, (_, i) => done(i % 2 ? read(`m${i}`, `${i}.go`) : bash(`m${i}`, `echo ${i}`), i * 2)),
  );
  const capped = timelineRows(many, { live: false });
  assert.equal(capped.length, 14);
  assert.equal(capped[0].key, 'm0');
  assert.deepEqual(capped[1], { type: 'more', key: 'more', hidden: 17, calls: 30 });
  assert.deepEqual(
    capped.slice(2).map((r) => r.key),
    Array.from({ length: 12 }, (_, i) => `m${18 + i}`),
  );
  assert.equal(timelineRows(many, { live: false, all: true }).length, 30);
});

test('a step took the span from its recorded start to its recorded end; nothing is inferred without an end', () => {
  const took = (item) => workOf(item, undefined).work.took;
  assert.equal(took(thought('r1', at(1), 'Plan.', at(4))), 3000);
  assert.equal(took({ ...bash('c1', 'npm test', at(2)), ended_at: at(12) }), 10_000);
  assert.equal(took(bash('c2', 'ls', at(2))), undefined);
  assert.equal(took(thought('r2', at(5))), undefined);
});

test("a call's row keeps the time its requests waited for the owner apart from its own", () => {
  const edit = { ...bash('c1', 'rm -rf tmp', at(0)), ended_at: at(37) };
  const asked = (time: string, decided_at?: string) =>
    ({
      id: 'p',
      kind: 'permission',
      title: 'Run',
      state: decided_at ? 'answered' : 'pending',
      time,
      decided_at,
    }) as const;
  const callTook = (item, approvals?) => {
    const { work, waited } = workOf(item, approvals);
    return [work.took === undefined ? null : formatMs(work.took), waitedWords(waited)];
  };
  assert.deepEqual(callTook(edit, [asked(at(1), at(37))]), ['1s', 'waited 36s for you']);
  // Under a second of waiting, or none recorded, the row keeps its plain time.
  assert.deepEqual(callTook(edit, [asked(at(1), at(1))]), ['37s', false]);
  assert.deepEqual(callTook(edit, [asked(at(1))]), ['37s', false]);
  assert.deepEqual(callTook(edit), ['37s', false]);
  assert.deepEqual(callTook(bash('c2', 'ls', at(2)), [asked(at(2), at(9))]), [null, 'waited 7s for you']);
  // A wait before the call is none of its time, and two at the same time count one time.
  const later = { ...bash('c3', 'make', at(20)), ended_at: at(30) };
  assert.deepEqual(callTook(later, [asked(at(0), at(20))]), ['10s', false]);
  assert.deepEqual(callTook(edit, [asked(at(1), at(21)), asked(at(11), at(31))]), ['7s', 'waited 30s for you']);
});

test('an apply_patch call changes every file its patch names, framed loosely or not', async () => {
  const { completedChanges, patchPaths } = await import('../src/lib/transcript.ts');
  const patch =
    '*** Begin Patch\n*** Add File: new.ts\n+x\n*** Update File: a.ts\n*** Move to: b.ts\n@@\n-x\n+y\n*** Delete File: old.ts\n*** End Patch';
  assert.deepEqual([...patchPaths(patch)], ['new.ts', 'a.ts', 'b.ts', 'old.ts']);
  assert.deepEqual([...patchPaths(JSON.stringify(patch))], ['new.ts', 'a.ts', 'b.ts', 'old.ts']);
  assert.deepEqual([...patchPaths(JSON.stringify({ input: patch }))], ['new.ts', 'a.ts', 'b.ts', 'old.ts']);
  assert.deepEqual(
    [...patchPaths(JSON.stringify(patch).slice(0, -12))],
    ['new.ts', 'a.ts', 'b.ts', 'old.ts'],
    'a clipped JSON string keeps the headers before the cut',
  );
  assert.deepEqual(
    [...patchPaths(JSON.stringify(patch).slice(0, -20))],
    ['new.ts', 'a.ts', 'b.ts'],
    'and drops a header the cut went through',
  );
  const turn = entries(
    call('p1', tool('apply_patch', patch)),
    call('p2', tool('apply_patch', '', { file_paths: ['z.ts'] })),
    edit('c1', 'a.ts'),
  );
  assert.deepEqual(changedFiles(turn), ['new.ts', 'a.ts', 'b.ts', 'old.ts', 'z.ts']);
  assert.equal(completedChanges(turn.map((e) => e.item)), 3);
  assert.equal(toolKind('apply_patch'), 'file');
});

test("the Task's scratch plan, by its exact path, is not a changed file of the turn", () => {
  const isScratch = scratchPlan('/home/u/.copilot/session-state/s1/plan.md', '/home/u/.copilot/session-state/s1');
  const turn = entries(
    edit('e1', '/w/a.go'),
    edit('e2', 'b.go'),
    call('e3', tool('create', JSON.stringify({ path: '/home/u/.copilot/session-state/s1/plan.md' }))),
    edit('e4', 'plan.md'),
  );
  assert.deepEqual(changedFiles(turn, isScratch), ['/w/a.go', 'b.go']);
  assert.equal(changedFiles(turn).length, 4);
  assert.equal(scratchPlan(undefined, '/w'), undefined);
  assert.equal(scratchPlan('/w/plan.md', '/w')('./plan.md'), true);
  assert.equal(scratchPlan('/w/plan.md', '/w')('docs/plan.md'), false);
});

test("an agent tool's step names the subagent its agent_id matches exactly, else keeps the tool and the id", () => {
  const id = 'c175474e-5fca-492b-b6b8-c4433b665ebf';
  const sub = { id, name: 'Quick lister', status: 'completed' };
  const read = call('r1', tool('read_agent', JSON.stringify({ wait: true, agent_id: id })));
  assert.equal(agentIdOf(read.tool), id);
  // The compact view keeps no input: the server's argument is the id.
  assert.equal(agentIdOf({ name: 'read_agent', status: 'completed', display_arg: id }), id);
  const known = callWords(read, false, undefined, sub);
  assert.deepEqual([known.icon, known.label, known.agent], ['subagent', 'Read result', sub]);
  assert.deepEqual(
    [
      callWords(
        call('w1', tool('write_agent', JSON.stringify({ message: 'Also Python', agent_id: id }))),
        false,
        undefined,
        sub,
      ).label,
    ],
    ['Messaged'],
  );
  // Unknown or another subagent's id: today's label, the tool and its id.
  for (const other of [undefined, { ...sub, id: 'c175474e' }]) {
    const w = callWords(read, false, undefined, other);
    assert.deepEqual([w.label, w.agent], [`read_agent · ${id}`, undefined]);
  }
  assert.equal(agentIdOf(tool('bash', JSON.stringify({ agent_id: id }))), '');
});

test("a UAM tool's step carries its word for the mark; the uam skill drops its repeated argument; other steps keep their names", () => {
  const publish = callWords(call('u1', tool('uam_publish', '{"path":"report.html"}')), false);
  assert.equal(publish.label, 'Publish · report.html');
  assert.equal(publish.icon, 'tool');
  assert.deepEqual(publish.uam, { name: 'uam_publish', word: 'Publish', arg: 'report.html' });
  const guide = callWords(call('u2', tool('skill', '{"skill":"uam"}')), false);
  assert.equal(guide.label, 'UAM guide');
  assert.equal(guide.icon, 'skill');
  assert.deepEqual(guide.uam, { name: 'skill', word: 'UAM guide', arg: '' });
  const other = callWords(call('u3', tool('skill', '{"skill":"docs"}')), false);
  assert.equal(other.label, 'Loaded skill docs');
  assert.equal(other.uam, undefined);
  const mcp = callWords(call('u4', tool('github-list_issues', '{"query":"uam"}')), false);
  assert.equal(mcp.label, 'github-list_issues · uam');
  assert.equal(mcp.uam, undefined);
});

test('an open call from before the turn boundary has no result, one after it still runs or waits', () => {
  const old = bash('old', 'same command', at(1), { status: 'running' });
  const current = bash('new', 'same command', at(5), { status: 'running' });
  const waiting = bash('pending', 'ask me', at(7), { status: 'pending' });
  const ctx = { live: true, liveSince: Date.parse(at(4)) };
  const stateOf = (item) => {
    const live = itemLive(item, ctx);
    return callState(item, live, callWords(item, live));
  };
  assert.deepEqual([old, current, waiting].map(stateOf), ['lost', 'running', 'waiting']);
});

test('a failed launch without a subagent and a failed todo update keep their evidence', () => {
  const task = call('task', tool('task', '{}', { status: 'failed', output: 'Invalid launch' }));
  const sql = call('todo', tool('sql', 'UPDATE todos SET status = 1', { status: 'failed', output: 'Invalid status' }));
  const turn = entries(task, sql);
  assert.deepEqual(failedSteps(turn, { subagentOf: () => undefined }), ['task', 'todo']);
  assert.deepEqual(
    timelineRows(turn, { live: false }).map((r) => r.key),
    ['task', 'todo'],
  );
});

test('agents that started together are one step, which failed when all of them did', () => {
  const start = (id, s) => call(id, tool('task', `{"description":"${id}"}`), at(s));
  const turn = entries(start('t1', 1), start('t2', 2), bash('c1', 'ls', at(3)), start('t3', 4));
  const ended = (states) => ({
    subagentOf: ({ id }) => (states[id] ? { id, name: id, status: states[id] } : undefined),
  });
  assert.deepEqual(failedSteps(turn, ended({ t1: 'failed', t2: 'failed', t3: 'completed' })), ['agents:t1']);
  assert.deepEqual(failedSteps(turn, ended({ t1: 'failed', t2: 'completed', t3: 'failed' })), ['agents:t3']);
});
