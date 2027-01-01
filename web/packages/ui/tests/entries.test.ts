import assert from 'node:assert/strict';
import test from 'node:test';
import { createTexts } from '@nodaic/ui';
import type { Interaction, Item, Subagent, TurnTiming } from '../src/api.ts';
import { perfTask, seed, type MockTask } from '../src/mock/data.ts';
import { conversationEntries, type ConversationEntry, type EntryFacts } from '../src/state/entries.ts';
import type { Icons, TimedStep } from '../src/state/entryNews.ts';
import { itemAt, placeOfEnd, placeOfItem, placeOfReply } from '../src/state/entryPlaces.ts';

/** A moment after all of the turns here. */
const NOW = Date.UTC(2026, 0, 5, 10, 30);
/** Each picture is its own name. */
const icons = new Proxy({}, { get: (_, name) => name }) as Icons;
const demo = seed();
const demoOf = (id: string) => demo.tasks.find((task) => task.id === id)!;

function factsOf(task: MockTask, more: Partial<EntryFacts> = {}): EntryFacts {
  const live = ['starting', 'working', 'waiting'].includes(task.state);
  return {
    sessionId: task.id,
    icons,
    changedLine: true,
    sessions: demo.tasks,
    identityItems: task.history_index,
    turnTimings: task.turn_timings,
    steeredPeers: task.steered_peers,
    childThreads: task.child_threads,
    forkWakes: task.fork_wakes,
    interactions: task.interactions,
    subagents: task.subagents,
    planPath: task.plan_path,
    workdir: task.workdir,
    live,
    working: live,
    liveCard: true,
    ...more,
  };
}

const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 0, 5, 10, minute, second)).toISOString();
const say = (id: string, kind: Item['kind'], minute: number, text: string, more: Partial<Item> = {}): Item => ({
  id,
  kind,
  time: at(minute),
  text,
  ...more,
});
const ran = (id: string, minute: number, command: string, more: Partial<NonNullable<Item['tool']>> = {}): Item => ({
  id,
  kind: 'tool',
  time: at(minute),
  ended_at: at(minute, 4),
  tool: { name: 'bash', status: 'completed', input: JSON.stringify({ command }), ...more },
});
const turn = (id: string, user: string, from: number, to: number, more: Partial<TurnTiming> = {}): TurnTiming => ({
  id,
  user_item_id: user,
  started_at: at(from),
  ended_at: at(to),
  state: 'completed',
  ...more,
});
const facts = (more: Partial<EntryFacts> = {}): EntryFacts => ({
  sessionId: 's',
  icons,
  changedLine: true,
  sessions: [],
  interactions: [],
  subagents: [],
  workdir: '/work/app',
  live: false,
  working: false,
  liveCard: true,
  ...more,
});
/** The entries of a conversation that is read one time. */
const once: (...told: Parameters<ReturnType<typeof conversationEntries>>) => ConversationEntry[] = (items, more) =>
  conversationEntries()(items, more).entries;
/** The entries without the fields that say nothing. */
const plain = (entries: readonly ConversationEntry[]) =>
  JSON.parse(JSON.stringify(entries)) as Record<string, unknown>[];
function* all(entries: readonly ConversationEntry[]): Generator<ConversationEntry> {
  for (const entry of entries) {
    yield entry;
    if ('steps' in entry && entry.steps) yield* all(entry.steps);
  }
}

test('a finished turn is the message, the answer, and one line that has the steps', () => {
  const items = [
    say('u', 'user', 0, 'Run the tests.'),
    say('r', 'reasoning', 1, 'The suite is small.', { ended_at: at(1, 9) }),
    ran('c', 2, 'make test'),
    say('a', 'assistant', 3, 'All tests pass.'),
  ];
  const make = conversationEntries();
  const entries = (...told: Parameters<typeof make>) => make(...told).entries;
  assert.deepEqual(plain(entries(items, facts({ turnTimings: [turn('t', 'u', 0, 4)] }))), [
    { kind: 'user', id: 'u', text: 'Run the tests.', time: at(0) },
    { kind: 'answer', id: 'a', text: 'All tests pass.' },
    {
      kind: 'turn',
      id: 'turn:r',
      took: 240_000,
      time: at(4),
      opens: true,
      scale: { length: 240_000 },
      head: { text: '2 steps', from: '10:00 AM', to: '10:04 AM', total: '4m' },
      steps: [
        {
          kind: 'step',
          id: 'step:r',
          icon: 'thought',
          action: 'Thought',
          subject: 'The suite is small.',
          quiet: true,
          since: at(1),
          at: Date.parse(at(1)),
          to: Date.parse(at(1, 9)),
          took: 9000,
          opens: true,
          bar: { at: 60_000, took: 9000 },
        },
        {
          kind: 'step',
          id: 'step:c',
          icon: 'command',
          action: 'Ran',
          subject: 'make test',
          code: true,
          since: at(2),
          at: Date.parse(at(2)),
          to: Date.parse(at(2, 4)),
          took: 4000,
          opens: true,
          bar: { at: 120_000, took: 4000 },
        },
      ],
    },
  ]);
});

test('each entry has a name of its own, and what it opens is known', () => {
  for (const task of [...demo.tasks, perfTask('/work/app', 400)]) {
    const { entries, running, source } = conversationEntries()(task.items, factsOf(task));
    const every = [...all([...entries, ...(running?.steps(NOW).steps ?? [])])];
    const names = every.map((entry) => entry.id);
    assert.equal(new Set(names).size, names.length, `${task.id}: two entries have the same name`);
    for (const entry of every)
      if ('opens' in entry && entry.opens) assert.ok(source(entry.id), `${task.id}: nothing is known of ${entry.id}`);
  }
});

test('the same items give the same entries, and a new item changes only its own turn', () => {
  const task = perfTask('/work/app', 400);
  const make = conversationEntries();
  const entries = (...told: Parameters<typeof make>) => make(...told).entries;
  const before = entries(task.items, factsOf(task));
  assert.equal(entries([...task.items], factsOf(task)), before, 'a frame without news gives the same list');

  const next = say('new', 'user', 0, 'Once more.', { time: new Date().toISOString() });
  const after = entries([...task.items, next], factsOf(task, { identityItems: undefined }));
  assert.equal(after.length, before.length + 1);
  assert.deepEqual(
    after.filter((entry, i) => entry !== before[i]).map((entry) => entry.id),
    ['new'],
  );
});

test('a new step leaves the steps before it as they are', () => {
  const items = [
    say('u', 'user', 0, 'Look.'),
    ran('c1', 1, 'make lint'),
    say('n', 'notice', 1, 'Warning: x'),
    ran('c2', 2, 'ls'),
  ];
  const make = conversationEntries();
  const steps = (...told: Parameters<typeof make>) => make(...told).running!.steps(NOW).steps;
  const running = facts({
    live: true,
    working: true,
    turnTimings: [{ id: 't', user_item_id: 'u', started_at: at(0), state: 'working' }],
  });
  const before = steps(items, running);
  const after = steps([...items, say('r', 'reasoning', 2, 'What now?')], running);
  assert.equal(after.length, before.length + 1);
  for (const entry of before) assert.ok(after.includes(entry), `${entry.id} is a new object`);
});

test('while the newest step grows, only its own object is new, so a list draws one row', () => {
  const reading = [
    ran('f1', 1, '', { name: 'view', input: JSON.stringify({ path: '/work/app/a.ts' }) }),
    ran('f2', 1, '', { name: 'view', input: JSON.stringify({ path: '/work/app/b.ts' }) }),
  ];
  const agents = (two: Partial<Subagent>): Subagent[] => [
    { id: 'one', name: 'one', parent_tool_call_id: 'a1', status: 'running', started_at: at(2) },
    { id: 'two', name: 'two', parent_tool_call_id: 'a2', status: 'running', started_at: at(2), ...two },
  ];
  const starts = ['a1', 'a2'].map((id) => ran(id, 2, '', { name: 'task', input: '{}' }));
  const items = [say('u', 'user', 0, 'Go'), ...reading, ...starts, ran('c', 3, 'make')];
  const make = conversationEntries();
  const steps = (newest: Item[], two: Partial<Subagent> = {}) =>
    make(
      [...items, ...newest],
      facts({
        live: true,
        working: true,
        subagents: agents(two),
        turnTimings: [{ id: 't', user_item_id: 'u', started_at: at(0), state: 'working' }],
      }),
    ).running!.steps(NOW).steps as TimedStep[];
  const isNew = (now: readonly TimedStep[], before: readonly TimedStep[]) =>
    now.filter((step) => !before.includes(step)).map((step) => step.id);

  const thinks = (text: string, more: Partial<Item> = {}) => say('r', 'reasoning', 4, text, { partial: true, ...more });
  let before = steps([thinks('The')]);
  assert.ok(before.length >= 4);
  for (const text of ['The first', 'The first call', 'The first call failed']) {
    const now = steps([thinks(text)]);
    assert.deepEqual(isNew(now, before), ['step:r']);
    before = now;
  }
  assert.equal(steps([thinks('The first call failed\nSo I look')]), before, 'its row has only the first line');

  const call = (output: string): Item => ran('d', 5, 'make test', { status: 'running', tail: [{ text: output }] });
  const done = thinks('The first call failed', { partial: undefined, ended_at: at(4, 9) });
  before = steps([done, call('1 of 3')]);
  const output = steps([done, call('2 of 3')]);
  assert.deepEqual(isNew(output, before), ['step:d'], 'the newest line of its output stands under it');
  before = output;

  // An agent that ends changes its own step and the one that holds it.
  const now = steps([done, call('2 of 3')], { status: 'completed', ended_at: at(5) });
  const held = (list: readonly TimedStep[]) => list.find((step) => step.id.startsWith('agents:'))!;
  assert.deepEqual(isNew(now, before), [held(now).id]);
  assert.deepEqual(isNew(held(now).steps!, held(before).steps!), ['step:a2']);
});

test('an answer that grows is a source, so new words make no new entry', () => {
  const texts = createTexts();
  const items = [say('u', 'user', 0, 'Hello'), say('a', 'assistant', 1, 'One', { partial: true })];
  const make = conversationEntries();
  const entries = (...told: Parameters<typeof make>) => make(...told).entries;
  const told = facts({
    live: true,
    working: true,
    textOf: (item) => texts.of(item.id),
    turnTimings: [{ id: 't', user_item_id: 'u', started_at: at(0), state: 'working' }],
  });
  texts.set('a', 'One');
  const before = entries(items, told);
  texts.append('a', ' two');
  const after = entries([items[0], { ...items[1], text: 'One two' }], told);
  assert.equal(after.length, 2);
  assert.ok(after.every((entry, i) => entry === before[i]));
  assert.equal(after[1].kind === 'answer' && after[1].text, texts.of('a'));

  const done = entries([items[0], { ...items[1], text: 'One two', partial: undefined }], told);
  assert.equal(done[0], before[0]);
  assert.equal(done[1].kind === 'answer' && done[1].text, 'One two');
});

test('while a turn runs it has no line, and its steps are not in the conversation', () => {
  const task = demoOf('t1');
  const { entries, running, source } = conversationEntries()(task.items, factsOf(task));
  assert.ok(!entries.some((entry) => entry.kind === 'turn' || entry.kind === 'step'));
  const steps = running!.steps(NOW).steps;
  assert.ok(steps.length > 5 && steps.some((step) => step.state === 'running'));
  assert.equal(steps, running!.steps(NOW).steps, 'they are made one time');
  assert.equal(source(running!.id)?.kind, 'turn');
});

test('a step tells when its work began and how long it took, without the wait for the owner', () => {
  const items = [say('u', 'user', 0, 'Go'), { ...ran('c', 1, 'make'), ended_at: at(4) }, ran('d', 5, 'ls')];
  const allowed = {
    ...{ id: 'ix', tool_call_id: 'c', kind: 'permission', title: 'Run make', state: 'approved' },
    ...{ time: at(1), decided_at: at(3) },
  } as unknown as Interaction;
  const list = (over: boolean) => {
    const told = { interactions: [allowed], live: !over, working: !over };
    const timing = over ? turn('t', 'u', 0, 6) : { id: 't', user_item_id: 'u', started_at: at(0), state: 'working' };
    const { entries, running } = conversationEntries()(items, facts({ ...told, turnTimings: [timing as TurnTiming] }));
    const last = entries.at(-1)!;
    return over ? last.kind === 'turn' && last.steps! : running!.steps(Date.parse(at(6))).steps;
  };
  const over = list(true);
  assert.deepEqual(over, list(false), 'they are the same while the turn runs and when it is over');
  const step = (over as TimedStep[]).find((one) => one.id === 'step:c')!;
  assert.deepEqual([step.at, step.took], [Date.parse(at(3)), 60_000]);
  assert.match(step.result!, /waited 2m 0s for you/);
});

/** The step of one call that asked the owner, while its turn runs. The times are seconds. */
function asked(call: { from: number; to?: number }, asks: { from: number; to?: number }[]) {
  const s = (second: number) => at(0, second);
  const item = {
    ...ran('c', 0, 'make', call.to === undefined ? { status: 'running' } : {}),
    time: s(call.from),
    ended_at: call.to === undefined ? undefined : s(call.to),
  };
  const interactions = asks.map(({ from, to }, i) => ({
    ...{ id: `ix${i}`, tool_call_id: 'c', kind: 'permission', title: 'Run make', time: s(from) },
    ...(to === undefined ? { state: 'pending' } : { state: 'answered', decided_at: s(to) }),
  })) as unknown as Interaction[];
  const turnTimings = [{ id: 't', user_item_id: 'u', started_at: s(0), state: 'working' } as TurnTiming];
  const items = [say('u', 'user', 0, 'Go'), item];
  const { running } = conversationEntries()(items, facts({ live: true, working: true, interactions, turnTimings }));
  const step = running!.steps(NOW).steps.find((one) => one.id === 'step:c') as TimedStep;
  const second = (ms: number | undefined) => ms !== undefined && (ms - Date.parse(s(0))) / 1000;
  return { step, at: second(step.at), to: second(step.to), since: second(Date.parse(String(step.since))) };
}

test('the work of a call goes on at the answer, and only the wait inside the call is taken away', () => {
  const inside = asked({ from: 10, to: 50 }, [{ from: 20, to: 40 }]);
  assert.deepEqual([inside.at, inside.to, inside.step.took], [40, 50, 20_000]);
  assert.match(inside.step.result!, /waited 20s for you/);

  const before = asked({ from: 20, to: 30 }, [{ from: 0, to: 20 }]);
  assert.deepEqual([before.at, before.to, before.step.took], [20, 30, 10_000]);
  assert.doesNotMatch(before.step.result ?? '', /waited/);

  const across = asked({ from: 10, to: 30 }, [{ from: 0, to: 15 }]);
  assert.deepEqual([across.at, across.step.took], [15, 15_000]);

  const twice = asked({ from: 10, to: 55 }, [
    { from: 20, to: 40 },
    { from: 30, to: 45 },
  ]);
  assert.deepEqual([twice.at, twice.step.took], [45, 20_000], 'two waits at the same time count one time');
});

test('the clock of a running call leaves the wait for the owner out', () => {
  const on = asked({ from: 10 }, [{ from: 20, to: 40 }]);
  assert.deepEqual([on.at, on.to, on.step.took], [40, false, undefined]);
  assert.equal(on.since, 30, 'ten seconds before the wait and all after it');
  assert.equal(on.step.state, 'running');
  assert.equal(asked({ from: 10 }, [{ from: 20 }]).step.state, 'waiting', 'nothing counts while it waits');
});

test('agents that start one after the other are one step, with the time of their work', () => {
  const agent = (id: string, more: Partial<Subagent>): Subagent => ({
    id,
    name: id,
    parent_tool_call_id: `call-${id}`,
    status: 'completed',
    background: true,
    started_at: at(1),
    ended_at: at(7),
    ...more,
  });
  const starts = (id: string): Item => ran(`call-${id}`, 1, '', { name: 'task', status: 'completed', input: '{}' });
  const items = [say('u', 'user', 0, 'Survey it'), starts('one'), starts('two'), ran('c', 8, 'ls')];
  const steps = (two: Partial<Subagent>) =>
    conversationEntries()(
      items,
      facts({
        live: true,
        working: true,
        subagents: [agent('one', {}), agent('two', two)],
        turnTimings: [{ id: 't', user_item_id: 'u', started_at: at(0), state: 'working' }],
      }),
    ).running!.steps(NOW).steps as TimedStep[];
  const said = ({ action, subject, state, result, took }: TimedStep) => ({ action, subject, state, result, took });
  const [ended] = steps({ status: 'failed', error: 'It is not installed.', ended_at: at(2) });
  assert.deepEqual(said(ended), {
    action: 'Started 2 agents',
    subject: 'one, two',
    state: undefined,
    result: '1 failed',
    took: 360_000,
  });
  assert.equal(ended.at, Date.parse(at(1)));
  assert.deepEqual(ended.steps!.map(said), [
    { action: 'Started', subject: 'one', state: undefined, result: undefined, took: 360_000 },
    { action: 'Started', subject: 'two', state: 'failed', result: 'It is not installed.', took: 60_000 },
  ]);
  const [runs] = steps({ status: 'running', ended_at: undefined });
  assert.deepEqual([runs.state, runs.took], ['running', undefined]);
  // Started again later, it goes on; what this step started was over after a minute.
  const [again] = steps({
    status: 'running',
    ended_at: undefined,
    runs: [
      { started_at: at(1), ended_at: at(2), status: 'completed', trigger: 'spawn' },
      { started_at: at(6), status: 'running', trigger: 'agent' },
    ],
  });
  assert.deepEqual(said(again.steps![1]), {
    action: 'Started',
    subject: 'two',
    state: undefined,
    result: undefined,
    took: 60_000,
  });
  assert.equal(again.state, undefined);
});

test('a group has no time when the end of one call in it is not known', () => {
  const read = (id: string, minute: number, ended_at?: string): Item => ({
    ...ran(id, minute, '', { name: 'view', input: JSON.stringify({ path: `/work/app/${id}.ts` }) }),
    ended_at,
  });
  const group = (last?: string) => {
    const items = [
      say('u', 'user', 0, 'Go'),
      read('a', 1, at(1, 4)),
      read('b', 2, last),
      say('x', 'assistant', 9, 'Ok.'),
    ];
    const turnTimings = [turn('t', 'u', 0, 10)];
    const end = once(items, facts({ turnTimings })).at(-1)!;
    const [step, next] = end.kind === 'turn' ? (end.steps as TimedStep[]) : [];
    assert.deepEqual([step.action, step.subject], ['Read 2 files', 'a.ts, b.ts']);
    return { took: step.took, to: step.to, next: next?.id };
  };
  assert.deepEqual(group(at(2, 5)), { took: 65_000, to: Date.parse(at(2, 5)), next: undefined });
  assert.deepEqual(group(), { took: undefined, to: undefined, next: undefined });
});

test('the line of a turn says how it ended', () => {
  const items = [say('u', 'user', 0, 'Go'), ran('c', 1, 'make', { status: 'failed', output: 'no rule' })];
  const line = (more: Partial<EntryFacts>) => {
    const list = plain(once(items, facts(more)));
    const { steps: _steps, scale: _scale, head: _head, ...said } = list.at(-1)!;
    return { said, before: list.at(-2) };
  };
  assert.deepEqual(line({ turnTimings: [turn('t', 'u', 0, 2, { state: 'cancelled' })] }).said, {
    kind: 'turn',
    id: 'turn:c',
    state: 'stopped',
    stateLabel: 'Stopped',
    took: 120_000,
    time: at(2),
    opens: true,
  });
  const short = line({ ending: { word: 'Failed', sentence: 'The key is not valid.' } }).said;
  assert.equal(short.stateLabel, 'Failed: The key is not valid.');
  assert.equal(short.tone, 'danger');
  const sentence = 'The provider did not answer for a long time, and the connection was closed.';
  const long = line({ ending: { word: 'Failed', sentence } });
  assert.deepEqual(long.before, {
    kind: 'line',
    id: 'cause:c',
    text: `Failed: ${sentence}`,
    tone: 'danger',
    alert: true,
  });
  assert.equal(long.said.state, undefined, 'the cause is said once');
});

test('the turns after a message are one line, with one step for each turn', () => {
  const peer = { from: 'docs', from_name: 'Write the docs' };
  const items = [
    say('u', 'user', 0, 'Start.'),
    ran('c1', 1, 'make'),
    say('a1', 'assistant', 2, 'Started.'),
    say('p', 'user', 5, 'Is the build ready?'),
    ran('c2', 6, 'make check'),
    say('a2', 'assistant', 7, 'It is.'),
  ];
  const told = facts({ turnTimings: [turn('t1', 'u', 0, 3), turn('t2', 'p', 5, 8, { peer })] });
  const list = once(items, told);
  assert.deepEqual(
    list.map((entry) => entry.kind),
    ['user', 'answer', 'incoming', 'turn'],
    'the incoming question is visible while the response to its sender stays in the details',
  );
  assert.equal(list[2].label, 'Thread · Write the docs');
  const line = list[3];
  assert.ok(line.kind === 'turn' && line.steps);
  assert.deepEqual(
    line.steps.map(({ id, action, subject, took }) => ({ id, action, subject, took })),
    [
      { id: 'part:u', action: 'Your message', subject: undefined, took: 180_000 },
      { id: 'part:p', action: 'Write the docs', subject: 'asked: “Is the build ready?”', took: 180_000 },
    ],
  );
  // Its head says the question: no step says it again.
  assert.deepEqual(
    line.steps[1].steps?.map((step) => step.id),
    ['step:c2', 'step:a2'],
  );
});

test('the changed files and the wrong claims are parts of the line', () => {
  const task = demoOf('t20');
  const reply = task.items.at(-1)!;
  const claim = { kind: 'command' as const, claim: 'go vet is clean', note: 'exit 1' };
  const list = once(
    task.items,
    factsOf(task, {
      claims: new Map([[reply.id, { contradicted: [claim], unrecorded: [] }]]),
      onOpenChanges: () => {},
    }),
  );
  const line = list.at(-1)!;
  assert.deepEqual(plain([line])[0].parts, [
    { id: 'claims', text: '1 claim contradicted', tone: 'danger' },
    { id: 'files', text: '2 files', added: 52, removed: 3, opens: true },
  ]);
});

test('a turn without steps opens when a claim of it has no record, or when it has side questions', () => {
  const items = [say('u', 'user', 0, 'Is it green?'), say('a', 'assistant', 1, 'Yes, the tests pass.')];
  const told = { turnTimings: [turn('t', 'u', 0, 2)] };
  const opens = (list: readonly ConversationEntry[]) => list[2].kind === 'turn' && list[2].opens;
  assert.equal(opens(once(items, facts(told))), undefined);
  const claim = { kind: 'tests' as const, claim: 'the tests pass', note: 'no record' };
  const claims = new Map([['a', { contradicted: [], unrecorded: [claim] }]]);
  assert.equal(opens(once(items, facts({ ...told, claims }))), true);
  assert.equal(opens(once(items, facts({ ...told, asides: new Map([['u', 1]]) }))), true);
});

test('a message says what became of it', () => {
  const one = (item: Partial<Item>, more: Partial<EntryFacts> = {}) => {
    const [first] = plain(once([say('u', 'user', 0, 'Hello', item)], facts(more)));
    const { id: _id, kind: _kind, time: _time, ...rest } = first;
    return rest;
  };
  assert.deepEqual(one({ steer_status: 'not_delivered' }), { text: 'Hello', state: 'failed', note: 'Not delivered' });
  assert.equal(one({ steer_status: 'accepted' }).state, 'sending');
  assert.deepEqual(one({ clipped: true }), { text: 'Hello', shortened: true });
  assert.deepEqual(one({ clipped: true }, { whole: new Map([['u', { text: 'Hello world' }]]) }), {
    text: 'Hello world',
  });
  assert.equal(one({ clipped: true }, { whole: new Map([['u', {}]]) }).note, 'Loading the full message…');
  const failed = one({ clipped: true }, { whole: new Map([['u', { error: 'It could not be read.' }]]) });
  assert.deepEqual([failed.note, failed.fix], ['It could not be read.', { value: 'whole', label: 'Retry' }]);
  assert.deepEqual(one({}, { asides: new Map([['u', 2]]) }).fix, { value: 'asides', label: '2 side questions' });
  assert.deepEqual(one({ text: '' }), { text: 'No text' });
  const file = { id: 'log', name: 'run.txt', mime: 'text/plain' };
  assert.deepEqual(one({ attachments: [file] }, { fileUrl: (id) => `/files/${id}` }).files, [
    { id: 'log', name: 'run.txt', href: '/files/log' },
  ]);
  const missing = { name: 'absent.txt', mime: 'text/plain' };
  assert.equal(plain(once([say('u', 'user', 0, 'Read', { attachments: [missing] })], facts())).length, 1);
  assert.deepEqual(one({ attachments: [missing] }).files, [
    { id: 'gone:0', name: 'absent.txt', detail: 'no copy stored', opens: false },
  ]);
  const picture = { id: 'f1', name: 'shot.png', mime: 'image/png', size: 2048 };
  assert.deepEqual(one({ attachments: [picture] }, { fileUrl: (id) => `/files/${id}` }).files, [
    {
      id: 'f1',
      name: 'shot.png',
      detail: '2 KB',
      picture: '/files/f1',
      original: '/files/f1',
      download: '/files/f1?download=1',
    },
  ]);
});

test('a question with its answer stands in the conversation, and one that waits does not', () => {
  const ask = (state: Interaction['state']): Interaction => ({
    id: 'q',
    kind: 'question',
    title: 'Which port?',
    questions: [{ text: 'Which **port**?', choices: ['8000', '9000'] }],
    state,
    resolution: state === 'answered' ? 'Answered: 8000' : undefined,
    time: at(1),
  });
  const list = (state: Interaction['state']) =>
    plain(
      once(
        [say('u', 'user', 0, 'Serve it.'), say('a', 'assistant', 2, 'Done.')],
        facts({ interactions: [ask(state)] }),
      ),
    );
  assert.deepEqual(list('answered')[1], {
    kind: 'asked',
    id: 'asked:q',
    question: 'Which port?',
    answer: '8000',
    opens: true,
  });
  assert.ok(!list('pending').some((entry) => entry.kind === 'asked'));
});

test('nothing folds for a reader who is further up', () => {
  const items = [
    say('u', 'user', 0, 'Go'),
    ran('c', 1, 'make'),
    say('m', 'assistant', 2, 'Now I run the tests.'),
    ran('d', 3, 'make test'),
  ];
  const timing: TurnTiming = { id: 't', user_item_id: 'u', started_at: at(0), state: 'working' };
  const kinds = (list: readonly ConversationEntry[]) => list.map((entry) => entry.id);
  const ended = [...items, say('a', 'assistant', 4, 'All pass.')];
  const over = facts({ turnTimings: [turn('t', 'u', 0, 5)] });
  const make = conversationEntries();
  const entries = (...told: Parameters<typeof make>) => make(...told).entries;
  const up = { atEnd: false };
  assert.deepEqual(kinds(entries(items, facts({ live: true, working: true, turnTimings: [timing], ...up }))), [
    'u',
    'm',
  ]);
  assert.deepEqual(kinds(entries(ended, { ...over, ...up })), ['u', 'm', 'a', 'turn:c']);
  assert.deepEqual(kinds(entries(ended, over)), ['u', 'a', 'turn:c'], 'the remark is a step once the end is in view');
});

test('each item of a Thread has a place to go to: its entry, its step, or the line of its turn', () => {
  const peer = { from: 'docs', from_name: 'Write the docs' };
  const items = [
    say('u', 'user', 0, 'Start.'),
    ran('c1', 1, 'make'),
    say('a1', 'assistant', 2, 'Started.'),
    say('p', 'user', 5, 'Is the build ready?'),
    ran('c2', 6, 'make check'),
    say('a2', 'assistant', 7, 'It is.'),
    say('v', 'user', 9, 'Thanks.'),
    say('a3', 'assistant', 10, 'You are welcome.'),
    ran('late', 11, 'make clean'),
  ];
  const turnTimings = [turn('t1', 'u', 0, 3), turn('t2', 'p', 5, 8, { peer }), turn('t3', 'v', 9, 12)];
  const all = conversationEntries()(items, facts({ turnTimings }));
  const place = (id: string) => placeOfItem(all, id)?.id;
  assert.deepEqual(['u', 'a1', 'c1', 'c2', 'a3', 'late'].map(place), [
    'u',
    'a1',
    'step:c1',
    'step:c2',
    'a3',
    'step:late',
  ]);
  assert.equal(place('unknown'), undefined);
  // The reply starts after the message. The reply to another thread stays in its turn details.
  assert.equal(placeOfReply(all, 'u'), 'a1');
  assert.equal(placeOfReply(all, 'v'), 'a3');
  assert.equal(place('p'), 'p');
  assert.equal(placeOfReply(all, 'p'), 'turn:c1');
  assert.equal(placeOfReply(all, 'start'), 'u');
  assert.equal(placeOfEnd(all, 'a2'), 'part:p');
  assert.equal(itemAt(all.entries, 'step:c2'), 'p');
  assert.equal(itemAt(all.entries, 'a3'), 'a3');
  assert.equal(itemAt(all.entries, 'v'), 'v');
});

test('a step of the turn that runs has its place over the message field', () => {
  const items = [say('u', 'user', 0, 'Start.'), ran('c', 1, 'make', { status: 'running' })];
  const all = conversationEntries()(items, facts({ live: true, working: true, turnTimings: [] }));
  assert.deepEqual(placeOfItem(all, 'c'), { id: 'step:c', running: true });
});

test('a change outside the finished turns keeps their answers and their work', () => {
  const read = conversationEntries();
  const ids = Array.from({ length: 50 }, (_, n) => n);
  const items = ids.flatMap((n) => [
    say(`u${n}`, 'user', n * 2, 'What changed?'),
    say(`a${n}`, 'assistant', n * 2 + 1, `Answer ${n}`, { clipped: n === 4 }),
  ]);
  const drawn: string[] = [];
  const base = facts({
    drawn: (text) => {
      drawn.push(text);
      return text;
    },
    turnTimings: ids.map((n) => turn(`t${n}`, `u${n}`, n * 2, n * 2 + 1)),
    sessions: [demo.tasks[0]],
  });
  read(items, base);
  assert.equal(drawn.length, 50);
  const changes: Record<string, number> = {};
  const check = (name: string, extra: Partial<EntryFacts>, list = items) => {
    read(items, base);
    drawn.length = 0;
    read(list, { ...base, ...extra });
    changes[name] = drawn.length;
  };
  check('sidebar', { sessions: [{ ...demo.tasks[0], title: 'New title' }] });
  check('copy', { turnTimings: structuredClone(base.turnTimings) });
  check('otherAgent', { subagents: [{ id: 'new', name: 'News', status: 'completed' } as Subagent] });
  check('whole', { whole: new Map([['a4', { text: 'The complete answer' }]]) });
  check('working', { working: true });
  check(
    'start',
    {
      working: true,
      live: true,
      turnTimings: [...base.turnTimings!, { id: 't50', user_item_id: 'u50', started_at: at(100), state: 'working' }],
    },
    [...items, say('u50', 'user', 100, 'New turn')],
  );
  assert.deepEqual(changes, { sidebar: 0, copy: 0, otherAgent: 0, whole: 1, working: 0, start: 0 });
});

test('a shortened notice says that the full notice is loading or why it failed', () => {
  const items = [say('n', 'notice', 1, 'Short preview', { clipped: true })];
  const read = (answer: { error?: string }) => plain(once(items, facts({ whole: new Map([['n', answer]]) })));
  assert.ok(read({}).some((one) => one.text === 'Loading the full message…'));
  const error = 'The file cannot be read.';
  assert.ok(read({ error }).some((one) => one.text === error && (one.fix as { label: string }).label === 'Retry'));
});

test('a file action survives the folder in a file declaration or a patch', () => {
  for (const [name, path] of [
    ['uam_show_file', 'docs/report.html'],
    ['apply_patch', 'src/app.go'],
  ]) {
    const call = ran('c', 1, '', {
      name,
      input:
        name === 'apply_patch'
          ? JSON.stringify('*** Begin Patch\n*** Update File: src/app.go\n@@\n-a\n+b\n*** End Patch')
          : JSON.stringify({ path }),
      file_paths: [`/work/app/${path}`],
      declaration: name === 'uam_show_file' ? { artifact_id: 'report', path: `/work/app/${path}` } : undefined,
    });
    const list = once(
      [say('u', 'user', 0, 'Go'), call, say('a', 'assistant', 2, 'Done.')],
      facts({ turnTimings: [turn('t', 'u', 0, 3)] }),
    );
    const step = [...all(list)].find((one) => one.id === 'step:c');
    assert.ok(step?.kind === 'step' && step.file && step.subjectOpens, JSON.stringify(step));
  }
});

test('a note about a change or a selection keeps the path as an action', () => {
  for (const text of [
    'uam trail: Thread "Build" (other) edited docs/a.html 2 min ago and is still running.',
    'The user edited docs/a.html since your version (v2 → v3): changed.',
    'The user selected in docs/a.html: box. Their message refers to these.',
  ]) {
    const list = conversationEntries()(
      [say('u', 'user', 0, 'Go'), say('n', 'notice', 1, text), say('a', 'assistant', 2, 'Done.')],
      facts({ turnTimings: [turn('t', 'u', 0, 3)] }),
    );
    const source = list.source('step:n') ?? list.source('n');
    assert.ok(source && 'file' in source && source.file === 'docs/a.html', JSON.stringify(list.entries));
  }
});

test('a turn that only has a long cause of failure has no empty line below it', () => {
  const list = once(
    [say('u', 'user', 0, 'Go'), say('a', 'notice', 1, 'Waiting for a reply.')],
    facts({
      ending: {
        word: 'Failed',
        sentence: 'The provider did not answer for a long time, and the connection was closed.',
      },
    }),
  );
  assert.equal(list.filter((one) => one.id.startsWith('cause:')).length, 1);
  assert.ok(
    !list.some(
      (one) => one.kind === 'turn' && !one.steps && !one.opens && !one.took && !one.parts && !one.state && !one.text,
    ),
  );
});

test('the last of two turns shows that it runs, with the time of its start', () => {
  const items = [
    say('u', 'user', 0, 'Go'),
    say('a', 'assistant', 1, 'Ready.'),
    say('p', 'user', 3, 'Can I start?'),
    ran('c', 4, 'make', { status: 'running' }),
  ];
  const list = conversationEntries()(
    items,
    facts({
      live: true,
      working: true,
      turnTimings: [
        turn('t', 'u', 0, 2),
        {
          id: 'other',
          user_item_id: 'p',
          started_at: at(3),
          state: 'working',
          peer: { from: 'other', from_name: 'Build' },
        },
      ],
    }),
  );
  const step = list.running?.steps(Date.parse(at(5))).steps.find((one) => one.id === 'part:p');
  assert.equal(step?.state, 'running');
  assert.equal(step?.since, at(3));
});

test('a failed question has a danger result', () => {
  const call = ran('q', 1, '', {
    name: 'ask_user',
    input: JSON.stringify({ question: 'Which?' }),
    output: 'No answer',
    status: 'failed',
  });
  const entries = once([say('u', 'user', 0, 'Go'), call, say('a', 'assistant', 2, 'Done.')], facts());
  const question = entries.find((entry) => entry.kind === 'asked');
  assert.equal(question?.tone, 'danger', JSON.stringify(entries));
});

test('the name of a thread a turn mentions still follows a rename', () => {
  const read = conversationEntries();
  const items = [
    say('u', 'user', 0, 'Check.'),
    say('n', 'notice', 1, 'uam thread: Thread "Initial" (child-1), which you started, was settled.'),
    say('a', 'assistant', 2, 'Done.'),
  ];
  const base = facts({ turnTimings: [turn('t', 'u', 0, 3)] });
  const view = (name: string) => read(items, { ...base, sessions: [{ ...demo.tasks[0], id: 'child-1', name }] });
  const before = view('Read one');
  assert.match(JSON.stringify(before.entries), /Read one/);
  const after = view('Read two');
  assert.match(JSON.stringify(after.entries), /Read two/);
  assert.doesNotMatch(JSON.stringify(after.entries), /Read one/);
});
