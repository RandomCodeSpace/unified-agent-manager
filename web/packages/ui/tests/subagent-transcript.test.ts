import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction, Item, Subagent } from '../src/api.ts';
import { replyIndex } from '../src/lib/subagents.ts';
import { conversationEntries, type ConversationEntry, type EntryFacts } from '../src/state/entries.ts';
import type { Icons } from '../src/state/entryNews.ts';

// The entries of a subagent's transcript, and what the ones of a Thread tell of its subagents.
const icons = new Proxy({}, { get: (_, name) => name }) as Icons;
const facts = (more: Partial<EntryFacts> = {}): EntryFacts => ({
  sessionId: 'task',
  icons,
  changedLine: true,
  sessions: [],
  interactions: [],
  subagents: [],
  workdir: '/project',
  live: false,
  working: false,
  liveCard: true,
  ...more,
});
const make = (items: Item[], more?: Partial<EntryFacts>) => conversationEntries()(items, facts(more));
const words = (entries: readonly ConversationEntry[]) => JSON.stringify(entries);
const kinds = (entries: readonly ConversationEntry[]) => entries.map(({ kind }) => kind);
const at = (second: number) => `2026-09-26T12:00:0${second}Z`;
const lineOf = (all: ReturnType<typeof make>) => {
  const { id } = all.entries.find(({ kind }) => kind === 'turn')!;
  const of = all.source(id);
  assert.equal(of?.kind, 'turn');
  return of;
};

test('the transcript of a subagent has its turns, its follow-ups and its own requests', () => {
  const item = (id: string, kind: Item['kind'], rest: Partial<Item> = {}): Item => ({
    id,
    kind,
    agent_id: 'child',
    time: at(Number(id.slice(-1))),
    ...rest,
  });
  const items = [
    item('user1', 'user', { text: 'First request' }),
    item('think2', 'reasoning', { text: 'Private thought body' }),
    item('tool3', 'tool', { tool: { name: 'bash', input: 'PRIVATE_COMMAND', status: 'completed' } }),
    item('answer4', 'assistant', { text: 'First answer' }),
    item('user5', 'user', { text: 'Follow-up request' }),
    item('tool6', 'tool', { tool: { name: 'view', input: 'PRIVATE_PATH', status: 'completed' } }),
    item('answer7', 'assistant', { text: 'Follow-up answer' }),
  ];
  const question = (id: string, text: string, agent_id?: string): Interaction => ({
    id,
    kind: 'question',
    title: text,
    state: 'answered',
    agent_id,
    time: at(6),
    questions: [{ text, choices: [], custom: true }],
    resolution: 'Answered',
  });
  const interactions = [
    question('own-question', 'Child question', 'child'),
    question('parent-question', 'Parent question'),
    question('other-question', 'Other child question', 'sibling'),
  ];
  const { entries } = make(items, { agentId: 'child', interactions });
  assert.deepEqual(kinds(entries), ['user', 'answer', 'turn', 'user', 'asked', 'answer', 'turn']);
  // Its calls and its thoughts are only in the steps that the line of a turn opens.
  const standing = entries.filter(({ kind }) => kind !== 'turn');
  assert.doesNotMatch(words(standing), /PRIVATE_|Private thought/);
  assert.match(words(standing), /First answer.*Follow-up request.*Child question.*Follow-up answer/);
  assert.doesNotMatch(words(entries), /Parent question|Other child question/);
  assert.match(words(entries.filter(({ kind }) => kind === 'turn')), /PRIVATE_COMMAND/);

  // While it runs, its last turn has no line: its steps are over the message field.
  const open = { ...items[5], tool: { ...items[5].tool!, status: 'running' as const } };
  const live = make([...items.slice(0, 5), open], { agentId: 'child', live: true, working: true });
  assert.deepEqual(kinds(live.entries), ['user', 'answer', 'turn', 'user']);
  assert.ok(live.running?.steps(Date.parse(at(9))).steps.some((step) => step.id === 'step:tool6'));

  // The Thread has the settled questions of its subagents too, and says who asked.
  const main = words(make([], { interactions }).entries);
  assert.match(main, /Parent question/);
  assert.match(main, /A subagent asked [^"]*Child question/);
  assert.match(main, /Other child question/);
});

test('a running call and the request that it waits for stay out of the conversation', () => {
  const items: Item[] = [
    { id: 'u1', kind: 'user', time: at(1), text: 'Clean up' },
    {
      id: 'c2',
      kind: 'tool',
      time: at(2),
      tool: { name: 'bash', input: '{"command":"rm -rf build"}', status: 'running' },
    },
  ];
  const waiting: Interaction = {
    id: 'p1',
    kind: 'permission',
    state: 'pending',
    tool_call_id: 'c2',
    title: 'Run shell command',
    time: at(3),
  };
  // The request is the composer's card, said once.
  for (const interactions of [[waiting], []]) {
    const { entries, running } = make(items, { interactions, live: true, working: true });
    assert.deepEqual(kinds(entries), ['user']);
    assert.ok(running);
  }
});

const call = (n: number, more: Partial<Item> = {}, status: 'running' | 'completed' = 'completed'): Item => ({
  id: `call${n}`,
  kind: 'tool',
  time: at(n),
  tool: { name: 'task', input: JSON.stringify({ description: `AGENT_${n}` }), status },
  ...more,
});
const agent = (n: number, status: Subagent['status'] = 'completed'): Subagent =>
  ({ id: `a${n}`, name: `AGENT_${n}`, status, parent_tool_call_id: `call${n}` }) as Subagent;

test("a reply's subagents are one step, and its details have the chip that opens the sheet of its agents", () => {
  const items: Item[] = [
    { id: 'request1', kind: 'user', text: 'Request', time: at(1) },
    call(2, {}, 'running'),
    call(3),
    { id: 'answer4', kind: 'assistant', text: 'Answer', time: at(4) },
  ];
  const subagents = [agent(2, 'running'), agent(3)];
  // Running: the words alone, nothing for the subagents (the work column shows them).
  assert.deepEqual(kinds(make(items, { subagents, live: true, working: true }).entries), ['user', 'answer']);
  const settled = make(items, { subagents });
  // The step names those that started together. What they do is in the sheet that the chip opens.
  assert.match(words(settled.entries), /Started 2 agents","subject":"AGENT_2, AGENT_3/);
  const { turn } = lineOf(settled).said;
  assert.deepEqual(
    turn.spawned.map(({ name }) => name),
    ['AGENT_2', 'AGENT_3'],
  );
  // The chip is keyed to the message of the reply.
  assert.equal(turn.key, 'request1');
  // The transcript of a subagent has none of it.
  const own = items.map((item) => ({ ...item, agent_id: 'a2' }));
  assert.deepEqual(lineOf(make(own, { agentId: 'a2' })).said.turn.spawned, []);
});

test('a turn of only subagent calls still gets its line, which opens', () => {
  const some = [1, 2, 3, 4, 5, 6];
  const items: Item[] = [{ id: 'u1', kind: 'user', text: 'Fan out', time: at(0) }, ...some.map((n) => call(n))];
  const all = make(items, { subagents: some.map((n) => agent(n)) });
  assert.equal(lineOf(all).said.turn.spawned.length, 6);
  assert.equal(all.entries.findLast((entry) => entry.kind === 'turn')?.opens, true);
});

test('which reply a subagent belongs to comes from the identity index: a partly loaded reply says how many calls it has', () => {
  const items: Item[] = [{ id: 'u1', kind: 'user', text: 'Fan out', time: at(0) }, call(3)];
  const index = [items[0], call(1), call(2), call(3)];
  const subagents = [agent(1, 'running'), agent(3)];
  const { turn } = lineOf(make(items, { identityItems: index, subagents, replies: replyIndex(index, subagents) })).said;
  // AGENT_1's call is outside the window, yet it belongs to this reply; the chip counts all three calls.
  assert.deepEqual(
    turn.spawned.map(({ name }) => name),
    ['AGENT_1', 'AGENT_3'],
  );
  assert.equal(turn.calls, 3);
});
