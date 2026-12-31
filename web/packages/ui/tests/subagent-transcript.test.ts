import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runModule } from './oxc.ts';
import * as chart from '../src/lib/chart.ts';
import * as transcript from '../src/lib/transcript.ts';
import * as growingLib from '../src/lib/growing.ts';
import * as cardPressLib from '../src/lib/cardPress.ts';
import * as specKitLib from '../src/lib/specKit.ts';
import * as history from '../src/lib/historyState.ts';
import * as subagentsLib from '../src/lib/subagents.ts';
import * as filePathsLib from '../src/lib/filePaths.ts';
import * as receiptsLib from '../src/lib/receipts.ts';
import * as samePropsLib from '../src/lib/sameProps.ts';
import * as gitlabRefsLib from '../src/lib/gitlabRefs.ts';
import * as turnStateLib from '../src/lib/turnState.ts';
import * as tasksLib from '../src/lib/tasks.ts';
import * as undrawnLib from '../src/lib/undrawn.ts';
import * as pluralLib from '../src/lib/plural.ts';
import * as ownMessagesLib from '../src/lib/ownMessages.ts';
import * as clockLib from '../src/lib/clock.ts';
import * as askedLib from '../src/lib/transcript/asked.ts';
import * as conversationLib from '../src/lib/transcript/conversation.ts';
import * as foldsLib from '../src/lib/transcript/folds.ts';
import * as interactionsLib from '../src/lib/transcript/interactions.ts';
import * as newsLib from '../src/lib/transcript/news.ts';
import * as notesLib from '../src/lib/transcript/notes.ts';
import * as turnsLib from '../src/lib/transcript/turns.ts';
import * as viewsLib from '../src/lib/transcript/views.ts';
import * as stepScaleLib from '../src/state/stepScale.ts';

// Render the real transcript component with local UI shells and no browser or data reads.
const require = createRequire(import.meta.url);
const source = await readFile(new URL('../src/components/Transcript.tsx', import.meta.url), 'utf8');
const exports = {};
let expanded = false;
// What the Task's subagent scope would hand the transcript; unset, the transcript works the replies out itself.
let scopeReplies;
const disclosureValues = new Map();
const disclosureKeys = [];
const shell = ({ children, render }) => (render ? React.cloneElement(render, {}, children) : children);
const menu = { Root: shell, Trigger: shell, Content: shell, Actions: () => null };
const element =
  (tag) =>
  ({ children }) =>
    React.createElement(tag, null, children);
const modules = {
  './Details': {
    BodyNotice: () => null,
    useBodyCopy: () => ({}),
    useDisclosure: (key) => {
      disclosureKeys.push(key);
      return React.useState(disclosureValues.get(key) ?? expanded);
    },
    useItemBody: (item) => ({ item }),
    useWholeText: (item) => ({ status: 'held', text: item.text ?? '', show() {}, read: async () => item.text ?? '' }),
  },
  '../api': { modelName: (_meta, _provider, model) => model },
  '../ApiContext': { useApi: () => ({ viewFileUrl: (id, path) => `/api/sessions/${id}/files/view/${path}` }) },
  '../lib/fileReferences': { localHints: () => [] },
  '../lib/previewContext': { usePreview: () => null },
  '../lib/chart': chart,
  '../lib/cardPress': cardPressLib,
  '../lib/growing': growingLib,
  '../lib/specKit': specKitLib,
  '../lib/undrawn': undrawnLib,
  './SpecKit': { SpecKitNote: () => null },
  './Chart': { ChartCard: () => null },
  './CardPressChip': { CardPressChip: () => null },
  '../lib/clipboard': { useCopied: () => [false, () => {}] },
  '../lib/cn': { cn: (...values) => values.filter((value) => typeof value === 'string').join(' ') },
  '../lib/transcript': transcript,
  '../lib/cost': { formatCount: (n) => String(n) },
  '../lib/failure': { retryText: () => '' },
  '../lib/historyState': history,
  '../lib/turnState': turnStateLib,
  '../lib/tasks': tasksLib,
  '../lib/plural': pluralLib,
  '../lib/ownMessages': ownMessagesLib,
  '../lib/clock': clockLib,
  '../lib/transcript/asked': askedLib,
  '../lib/transcript/conversation': conversationLib,
  '../lib/transcript/folds': foldsLib,
  '../lib/transcript/interactions': interactionsLib,
  '../lib/transcript/news': newsLib,
  '../lib/transcript/notes': notesLib,
  '../lib/transcript/turns': turnsLib,
  '../lib/transcript/views': viewsLib,
  '../state/stepScale': stepScaleLib,
  '../lib/subagents': subagentsLib,
  '../lib/filePaths': filePathsLib,
  '../lib/receipts': receiptsLib,
  '../lib/sameProps': samePropsLib,
  '../lib/gitlabRefs': gitlabRefsLib,
  './GitLabStrip': { GitLabItemsContext: React.createContext(null), TurnStrip: () => null },
  './ReferenceCite': { ReferenceProse: ({ children }) => children },
  './References': { useReferenceLedger: () => ({ open: false, opened: false, toggle() {}, listId: '', list: null }) },
  './Receipts': {
    useReceipts: () => ({ contradicted: [], unrecorded: [] }),
    NoRecord: () => null,
    Receipts: () => null,
  },
  // The subagent UI itself needs its Task scope; here it only reports what the transcript hands it.
  './Subagents': {
    SubagentChip: ({ subagents, calls, reply }) =>
      React.createElement(
        'button',
        { 'data-reply-key': reply },
        `CHIP ${subagents.map((s) => s.name).join(',')} OF ${calls}`,
      ),
    useSubagentReplies: () => scopeReplies,
    useFusionRoute: () => undefined,
    useActions: () => undefined,
    useLocateItem: () => undefined,
    useScope: () => undefined,
    SubagentTag: ({ name }) => React.createElement('span', null, name),
  },
  './AskAside': { AsideChip: () => null, useTurnHasAsides: () => false },
  './Attachments': { ImageThumbs: () => null, ItemAttachments: () => null },
  './common': {
    useSecond: () => Date.now(),
    CodeBlock: element('pre'),
    Markdown: ({ text }) => React.createElement('p', null, text),
    useOpenFile: () => ({}),
    PlainText: ({ text }) => React.createElement('p', null, text),
    SessionContext: React.createContext(''),
    SubagentLinkContext: React.createContext(null),
    WorkdirContext: React.createContext(''),
    Spinner: () => null,
    Dot: () => null,
    SubagentIdleIcon: () => null,
    WorkingMark: () => null,
    useApp: () => ({ meta: null }),
    useMedia: () => false,
    clockTime: (at) => new Date(at).toISOString().slice(11, 19),
    dateTime: (at) => new Date(at).toISOString(),
  },
  './interactions/parts': { DecidedRow: ({ interaction }) => React.createElement('p', null, interaction.id) },
  './LiveOutput': { LiveOutput: () => null },
  './StatusLine': { todoBlocks: () => [], liveLine: () => null, liveClock: (ms) => `${Math.floor(ms / 1000)}s` },
  '../lib/todos': { todoTally: () => ({ done: 0, total: 0, stages: [], open: 0 }) },
  './TurnWaybill': { TurnWaybill: () => null },
  '../lib/lazyAgain': { lazyAgain: React.lazy },
  './VisualBoundary': { VisualBoundary: ({ children }) => children, Contained: ({ children }) => children },
  './Plan': { PlanNotice: () => null },
  './Handoff': { InterruptedCard: () => null },
  './PageCardSkeleton': { PageCardSkeleton: () => null },
  './ui/blocks': {
    Blocks: ({ items }) => React.createElement('span', null, items.map((block) => block.title).join(' ')),
  },
  './ui/button': {
    Button: (props) =>
      React.createElement('button', {
        type: 'button',
        ...props,
        variant: undefined,
        size: undefined,
        loading: undefined,
      }),
    rowClass: '',
  },
  './ui/actions': { ActionItems: () => null },
  './ui/dialog': { PHONE: '(width < 481px)' },
  './ui/collapse': {
    Collapse: ({ open, children }) => (open ? children : null),
    usePresence: (open) => ({ mounted: open, onClosed: () => {} }),
  },
  './ui/menu': { Menu: menu },
  './ui/contextMenu': { ContextActions: () => null, useLazyContextMenu: () => ({ shell: {}, menu: () => null }) },
  './ui/tooltip': { Tip: shell },
  './ui/uam': { Uam: () => 'UAM', UamMark: () => null, uamText: (text) => text },
  './taskActions': {
    useTaskActions: () => ({ select: () => {} }),
    TaskList: React.createContext({ sessions: [] }),
  },
};

const loadFromPart = (name) => {
  if (name.startsWith('./')) return modules[`./transcript/${name.slice(2)}`];
  if (name.startsWith('../../')) return modules[`../${name.slice(6)}`] ?? require(name);
  if (name.startsWith('../')) return modules[`./${name.slice(3)}`] ?? require(name);
  return require(name);
};
// Each part after the ones it takes from.
const transcriptParts = [
  'shared',
  'row',
  'question',
  'tools',
  'toolStep',
  'arrivals',
  'notes',
  'childEvents',
  'childThread',
  'captions',
  'messages',
  'news',
  'timeline',
  'turnOutcome',
  'liveLine',
  'earlyEnd',
  'turnFacts',
  'turnHead',
  'cutLine',
  'settledTurn',
];
for (const part of transcriptParts) {
  const partSource = await readFile(new URL(`../src/components/transcript/${part}.tsx`, import.meta.url), 'utf8');
  modules[`./transcript/${part}`] = await runModule(partSource, `${part}.tsx`, {
    jsx: { runtime: 'automatic' },
    context: { sessionStorage: { getItem: () => null } },
    load: loadFromPart,
  });
}
Object.defineProperties(
  exports,
  Object.getOwnPropertyDescriptors(
    await runModule(source, 'Transcript.tsx', {
      jsx: { runtime: 'automatic' },
      context: { sessionStorage: { getItem: () => null } },
      load: (name) => modules[name] ?? require(name),
    }),
  ),
);

test('subagent transcripts use turn heads, follow-up boundaries and lazy timelines', () => {
  const item = (id, kind, rest = {}) => ({
    id,
    kind,
    agent_id: 'child',
    time: `2026-09-26T12:00:0${id.slice(-1)}Z`,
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
  const question = (id, text, agent_id) => ({
    id,
    kind: 'question',
    state: 'answered',
    agent_id,
    time: '2026-09-26T12:00:06Z',
    questions: [{ text, choices: [], custom: true }],
    resolution: 'Answered',
  });
  const interactions = [
    question('own-question', 'Child question', 'child'),
    question('parent-question', 'Parent question', undefined),
    question('other-question', 'Other child question', 'sibling'),
  ];
  const props = {
    sessionId: 'task',
    provider: 'copilot',
    workdir: '/project',
    agentId: 'child',
    items,
    interactions,
    live: false,
  };
  const draw = () => renderToStaticMarkup(React.createElement(exports.AgentItems, props));
  const compact = draw();
  // No duration is recorded for a subagent's turns: each line is its chevron alone, which opens the details.
  assert.equal((compact.match(/Show this turn&#x27;s details/g) ?? []).length, 2);
  assert.doesNotMatch(compact, /data-activity|PRIVATE_COMMAND|PRIVATE_PATH|Private thought body|Took /);
  assert.match(compact, /First answer/);
  assert.match(compact, /Follow-up request/);
  assert.match(compact, /Follow-up answer/);
  assert.match(compact, /Child question/);
  assert.doesNotMatch(compact, /Parent question|Other child question/);
  expanded = true;
  try {
    assert.match(draw(), /PRIVATE_COMMAND/);
  } finally {
    expanded = false;
  }
  assert.ok(items.every((entry) => entry.agent_id === 'child'));
  const running = { ...items[5], tool: { ...items[5].tool, status: 'running' } };
  const live = renderToStaticMarkup(
    React.createElement(exports.AgentItems, { ...props, items: [...items.slice(0, 5), running], live: true }),
  );
  // The running turn ends in its live line; the running call is a step in its details, not a row at the foot.
  assert.match(live, /data-live-line=""[\s\S]*Working/);
  assert.doesNotMatch(live, />view<[\s\S]*, running/);
  assert.doesNotMatch(live, /Busy for|Took /);
  const main = renderToStaticMarkup(
    React.createElement(exports.Transcript, { ...props, agentId: undefined, items: [], subagents: [], working: false }),
  );
  assert.match(main, /Parent question/);
  // A subagent's settled question stays in the main conversation too, naming who asked.
  assert.match(main, /A subagent<\/span>\s*asked[\s\S]*Child question/);
  assert.match(main, /Other child question/);
});

test('a running turn ends in its live line, never in rows: the running call and its permission wait stay out of the words', () => {
  const items = [
    { id: 'u1', kind: 'user', time: '2026-09-26T12:00:01Z', text: 'Clean up' },
    {
      id: 'c2',
      kind: 'tool',
      time: '2026-09-26T12:00:02Z',
      tool: { name: 'bash', input: '{"command":"rm -rf build"}', status: 'running' },
    },
  ];
  const waiting = {
    id: 'p1',
    kind: 'permission',
    state: 'pending',
    tool_call_id: 'c2',
    title: 'Run shell command',
    time: '2026-09-26T12:00:03Z',
  };
  const draw = (interactions) =>
    renderToStaticMarkup(
      React.createElement(exports.Transcript, {
        sessionId: 'task',
        provider: 'copilot',
        workdir: '/project',
        items,
        interactions,
        subagents: [],
        live: true,
        working: true,
      }),
    );
  const pending = draw([waiting]);
  assert.doesNotMatch(pending, /Show this turn&#x27;s details/);
  // The request is the composer's card, said once: the transcript draws no label for it.
  assert.doesNotMatch(pending, /Waiting for your approval/);
  // Running, the turn's last row is its live line, which opens the steps so far; the call has no row of its own.
  const running = draw([]);
  assert.match(
    running,
    /data-live-line=""[\s\S]*<button[^>]*aria-expanded="false"[\s\S]*>Thinking<\/span><span class="nd-turn-press nd">\. Show the steps so far<\/span>/,
  );
  assert.doesNotMatch(running, />bash<[\s\S]*, running/);
});

test('same-ID main and child turns keep disclosure state and DOM targets independent', () => {
  const mainItems = [
    { id: 'request', kind: 'user', text: 'Request', time: '2026-09-26T12:00:00Z' },
    { id: 'shared', kind: 'reasoning', text: 'Private thought', time: '2026-09-26T12:00:01Z' },
    { id: 'answer', kind: 'assistant', text: 'Answer', time: '2026-09-26T12:00:02Z' },
  ];
  const props = {
    sessionId: 'task',
    provider: 'copilot',
    workdir: '/project',
    interactions: [],
    live: false,
    working: false,
    subagents: [],
  };
  const transcript = (child) =>
    React.createElement(exports.Transcript, {
      ...props,
      key: String(child),
      agentId: child ? 'child' : undefined,
      items: child ? mainItems.map((item) => ({ ...item, agent_id: 'child' })) : mainItems,
    });
  const draw = (child) => renderToStaticMarkup(transcript(child));
  disclosureValues.set('turn:shared', true);
  disclosureKeys.length = 0;
  try {
    const main = draw(false);
    const mainKey = disclosureKeys[0];
    disclosureKeys.length = 0;
    const child = draw(true);
    const childKey = disclosureKeys[0];
    assert.equal(mainKey, 'turn:shared');
    assert.notEqual(childKey, mainKey);
    assert.match(main, /aria-expanded="true"/);
    assert.match(child, /aria-expanded="false"/);
    assert.match(main, /id="turn-shared-timeline"/);
    assert.doesNotMatch(child, /id="[^"]*-timeline"/);
    disclosureValues.set(childKey, true);
    const openChild = draw(true);
    // Both on one page: an id that React gives differs only within one tree.
    const both = renderToStaticMarkup(React.createElement(React.Fragment, null, transcript(false), transcript(true)));
    const ids = [...both.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length);
    // Scroll restoration remains keyed to the original item/group identity.
    assert.match(main, /data-history-anchor="turn-head-shared"/);
    assert.match(openChild, /data-history-anchor="turn-head-shared"/);
    // Each line's button says which element it opens, the child's another one than the main's: the box that holds its
    // own steps.
    const opened = [...both.matchAll(/aria-controls="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(opened.length, 2);
    assert.notEqual(opened[1], opened[0]);
    const places = [
      `id="${opened[0]}"`,
      'id="turn-shared-timeline"',
      `id="${opened[1]}"`,
      `-timeline" role="list"`,
    ].map((text, n) => (n === 3 ? both.lastIndexOf(text) : both.indexOf(text)));
    assert.ok(
      places.every((at, n) => at > (places[n - 1] ?? -1)),
      `each button's box holds its steps: ${places}`,
    );
  } finally {
    disclosureValues.clear();
    disclosureKeys.length = 0;
  }
});

test("a reply's subagents are one step and a chip in its details, which opens the sheet of its agents; no live view", () => {
  const task = (id, description) => ({
    id,
    kind: 'tool',
    time: `2026-09-26T12:00:0${id.slice(-1)}Z`,
    tool: { name: 'task', input: JSON.stringify({ description }), status: id === 'call2' ? 'running' : 'completed' },
  });
  const items = [
    { id: 'request1', kind: 'user', text: 'Request', time: '2026-09-26T12:00:01Z' },
    task('call2', 'RUNNING_AGENT'),
    task('call3', 'SETTLED_AGENT'),
    { id: 'answer4', kind: 'assistant', text: 'Answer', time: '2026-09-26T12:00:04Z' },
  ];
  const subagents = [
    { id: 'a2', name: 'RUNNING_AGENT', status: 'running', parent_tool_call_id: 'call2' },
    { id: 'a3', name: 'SETTLED_AGENT', status: 'completed', parent_tool_call_id: 'call3' },
  ];
  const draw = (working) =>
    renderToStaticMarkup(
      React.createElement(exports.Transcript, {
        sessionId: 'task',
        provider: 'copilot',
        workdir: '/project',
        items,
        interactions: [],
        subagents,
        live: working,
        working,
        liveCard: true,
      }),
    );
  // Running: the words and the live line, nothing for the subagents (the work column shows them).
  const running = draw(true);
  assert.doesNotMatch(running, /CHIP |LIVE|ROW |LISTED /);
  assert.match(running, /Answer[\s\S]*data-live-line/);
  // Settled, the details hold one chip for the reply, in spawn order, keyed to its message.
  expanded = true;
  try {
    const open = draw(false);
    assert.match(open, /data-reply-key="request1"[^>]*>CHIP RUNNING_AGENT,SETTLED_AGENT OF 2</);
    // The step names those that started together. What they do is in the sheet that the chip opens.
    assert.match(open, /Started 2 agents<\/span> RUNNING_AGENT, SETTLED_AGENT/);
    assert.doesNotMatch(open, /LIVE/);
  } finally {
    expanded = false;
  }
  assert.doesNotMatch(draw(false), /CHIP /);
  // A subagent's own transcript draws none of it.
  const child = renderToStaticMarkup(
    React.createElement(exports.AgentItems, {
      sessionId: 'task',
      provider: 'copilot',
      workdir: '/project',
      agentId: 'a2',
      items: items.map((item) => ({ ...item, agent_id: 'a2' })),
      interactions: [],
      live: true,
    }),
  );
  assert.doesNotMatch(child, /CHIP |LIVE<|ROW /);
});

test('a reply past five subagents draws them neutral; a turn of only subagent calls still gets its line', () => {
  const items = [{ id: 'u1', kind: 'user', text: 'Fan out', time: '2026-09-26T12:00:00Z' }];
  const subagents = [];
  for (let n = 1; n <= 6; n++) {
    items.push({
      id: `c${n}`,
      kind: 'tool',
      time: `2026-09-26T12:00:0${n}Z`,
      tool: { name: 'task', status: 'completed' },
    });
    subagents.push({ id: `a${n}`, name: `AGENT_${n}`, status: 'completed', parent_tool_call_id: `c${n}` });
  }
  const draw = () =>
    renderToStaticMarkup(
      React.createElement(exports.Transcript, {
        sessionId: 'task',
        provider: 'copilot',
        workdir: '/project',
        items,
        interactions: [],
        subagents,
        live: false,
        working: false,
      }),
    );
  // The line holds no count of them; it opens the details, where they are.
  assert.match(draw(), /Show this turn&#x27;s details/);
  expanded = true;
  try {
    assert.match(draw(), /CHIP AGENT_1/);
  } finally {
    expanded = false;
  }
});

test("reply membership comes from the scope's identity index: a partly loaded reply says how many calls it has", () => {
  const items = [
    { id: 'u1', kind: 'user', text: 'Fan out', time: '2026-09-26T12:00:00Z' },
    { id: 'c3', kind: 'tool', time: '2026-09-26T12:00:03Z', tool: { name: 'task', status: 'completed' } },
  ];
  const index = [
    items[0],
    ...[1, 2, 3].map((n) => ({ id: `c${n}`, kind: 'tool', time: `2026-09-26T12:00:0${n}Z`, tool: { name: 'task' } })),
  ];
  const subagents = [
    { id: 'a1', name: 'AGENT_1', status: 'running', parent_tool_call_id: 'c1' },
    { id: 'a3', name: 'AGENT_3', status: 'completed', parent_tool_call_id: 'c3' },
  ];
  scopeReplies = subagentsLib.replyIndex(index, subagents);
  expanded = true;
  try {
    const html = renderToStaticMarkup(
      React.createElement(exports.Transcript, {
        sessionId: 'task',
        provider: 'copilot',
        workdir: '/project',
        items,
        identityItems: index,
        interactions: [],
        subagents,
        live: false,
        working: false,
      }),
    );
    // AGENT_1's call is outside the window, yet it belongs to this reply; the chip counts all three calls.
    assert.match(html, /CHIP AGENT_1,AGENT_3 OF 3/);
  } finally {
    scopeReplies = undefined;
    expanded = false;
  }
});
