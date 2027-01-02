// Development-only seed for the in-browser mock service (see install.ts).
// Shapes are the wire shapes from src/api.ts. Paths and names are fictional.

import type {
  Command,
  Fusion,
  Interaction,
  RememberedSecret,
  Item,
  Meta,
  PreviousSession,
  Project,
  SessionDetail,
  Settings,
  Subagent,
  ToolCall,
  TurnTiming,
  TurnTodos,
} from '../api';

export interface MockTask extends SessionDetail {
  /** Subagent transcripts keyed by agent id (served by the subagent route). */
  agentItems: Record<string, Item[]>;
  /** Older subagents only Copilot's record still has: listed on request (`subagents_before`), openable like the rest. */
  recordSubagents?: Subagent[];
  /** The Copilot Fusion turns Copilot's record keeps, served by the fusion route. */
  fusionTurns?: Fusion[];
}

export interface MockChange {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  /** Tasks whose edit tools touched it (the "This task" scope); `turn` lists those that did in their latest turn. */
  by?: string[];
  turn?: string[];
  /** How much of its change the Thread already committed. */
  committed?: 'committed' | 'partly';
  only_whitespace?: boolean;
  /** Too large for the service to keep, so its revert has no undo. */
  large?: boolean;
}

export interface MockState {
  meta: Meta;
  projects: Project[];
  settings: Settings;
  tasks: MockTask[];
  /** The passwords and tokens that UAM remembers, without the values. */
  secrets: RememberedSecret[];
  changes: Record<string, MockChange[]>;
  /** What every open Task lists for `/`. */
  commands: Command[];
  /** Git-visible paths per project; a project without an entry is not a Git tree. */
  files: Record<string, string[]>;
  /** Recorded CLI conversations per project that can be imported as Tasks; one already is (t3's), one is open elsewhere. */
  previous: Record<string, PreviousSession[]>;
  /** Whole texts of `clipped` items by item ID, for the item route; the items hold the shortened part. */
  wholeTexts: Record<string, string>;
  /** The todo lists uam kept when turns ended, by timing ID, for the turn route and the history route. */
  turnTodos: Record<string, TurnTodos>;
}

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60000).toISOString();

const nextWeekday = new Date(NOW);
nextWeekday.setUTCHours(9, 0, 0, 0);
while (nextWeekday.getTime() <= NOW || [0, 6].includes(nextWeekday.getUTCDay())) {
  nextWeekday.setUTCDate(nextWeekday.getUTCDate() + 1);
}

const CAPS = {
  cancel: true,
  permissions: true,
  questions: true,
  session_diff: false,
  history: true,
  context_size: true,
  import: true,
  mcp: true,
  usage: false,
  titles: false,
};
/** What a Thread has when nothing waits or runs. */
export const idle = () => ({
  background_tasks_running: 0,
  state_detail: '',
  queued: 0,
  queue_paused: false,
  queue: [],
  history: 'loaded' as const,
  turn_timings: [],
  seq: 0,
});
const SIZES = [
  { id: 'default', tokens: 200_000 },
  { id: 'long_context', tokens: 1_000_000 },
];

const EDIT_DIFF = `--- a/internal/vterm/redraw.go
+++ b/internal/vterm/redraw.go
@@ -41,5 +41,8 @@ func (v *VTerm) Redraw(w io.Writer) error {
 	if err := v.replayModes(w); err != nil {
 		return err
 	}
+	if err := v.replayFocusEvents(w); err != nil {
+		return err
+	}
 	return v.replayScreen(w)
 }`;

const TEMPLATE_DIFF = `--- a/templates/post.html
+++ b/templates/post.html
@@ -12,4 +12,4 @@
   <header class="post-head">
-    <img src="{{ .Cover }}">
+    <img src="{{ .Cover }}" alt="{{ .CoverAlt }}">
     <h1>{{ .Title }}</h1>
   </header>`;

function task(
  base: Pick<
    MockTask,
    'id' | 'project_id' | 'workdir' | 'model' | 'name' | 'title' | 'state' | 'created_at' | 'updated_at'
  > &
    Partial<MockTask>,
): MockTask {
  return {
    provider: 'copilot',
    conversation_id: `conv-${base.id}`,
    last_model: '',
    effort: '',
    context_size: '',
    mode: 'safe',
    execution: null,
    subagents_running: 0,
    ...idle(),
    open: base.state !== 'closed',
    pending: 0,
    capabilities: CAPS,
    items: [],
    interactions: [],
    subagents: [],
    history_truncated: false,
    last_submission: null,
    agentItems: {},
    ...base,
  };
}

const tool = (id: string, min: number, t: Item['tool'] & { title?: string }, agent_id?: string): Item => ({
  id,
  kind: 'tool',
  time: ago(min),
  tool: t,
  ...(agent_id ? { agent_id } : {}),
});

/** A step that ended: `seconds` after its start. */
const took = (seconds: number, item: Item): Item => ({
  ...item,
  ended_at: new Date(Date.parse(item.time) + seconds * 1000).toISOString(),
});

/** `count` short items in turns of four (a prompt or step, a search, a thought, a result), three minutes apart. IDs are stable across reloads. */
function longHistory(prefix: string, count: number, agent_id?: string): Item[] {
  return Array.from({ length: count }, (_, n): Item => {
    const id = `${prefix}${n}`,
      turn = Math.floor(n / 4) + 1,
      min = (count - n) * 3 + 3,
      agent = agent_id ? { agent_id } : {};
    if (n % 4 === 1)
      return tool(
        id,
        min,
        {
          name: 'grep',
          title: `Search "export" in pkg${turn}/`,
          status: 'completed',
          output: `${(turn % 7) + 2} matches`,
        },
        agent_id,
      );
    if (n % 4 === 2)
      return {
        id,
        kind: 'reasoning',
        time: ago(min),
        text: `Package ${turn} exports ${(turn % 5) + 1} names; ${turn % 3} have no callers.`,
        ...agent,
      };
    if (n % 4 === 3)
      return {
        id,
        kind: 'assistant',
        time: ago(min),
        text:
          turn % 3
            ? `Package ${turn}: removed ${turn % 3} unused export${turn % 3 === 1 ? '' : 's'}.`
            : `Package ${turn}: nothing unused.`,
        ...agent,
      };
    return {
      id,
      kind: agent_id ? 'assistant' : 'user',
      time: ago(min),
      text: agent_id ? `Step ${turn}: reading pkg${turn}.` : `Turn ${turn}: check pkg${turn} for unused exports.`,
      ...agent,
    };
  });
}

/**
 * A message the service holds shortened, as it holds any text over 4 MiB: the first `held`
 * characters and its cut marker (the mock cuts far earlier, so the transcript stays light). The
 * whole text goes to `wholeTexts`.
 */
function clipped(item: Item, whole: string, held: number, wholeTexts: Record<string, string>): Item {
  wholeTexts[item.id] = whole;
  return { ...item, text: `${whole.slice(0, held)}\n[truncated by uam]`, clipped: true };
}

/** About 2 MB of Markdown: every removed export, one list line each. */
function removedExports(): string {
  const lines = ['Here is every export removed, by package.', ''];
  for (let pkg = 1; pkg <= 150; pkg++) {
    lines.push(`### pkg${pkg}`, '');
    for (let n = 0; n < 160; n++)
      lines.push(
        `- \`pkg${pkg}/src/module${n % 12}.ts\`: removed \`helper${pkg}x${n}\` (no callers since the ${n % 2 ? 'parser' : 'loader'} rewrite)`,
      );
    lines.push('');
  }
  lines.push('That is the whole list: 24,000 exports across 150 packages.');
  return lines.join('\n');
}

/** A Thread whose command waits for a value: a token UAM runs it with, git's password, or an ssh host key check. */
export function secretTask(dir: string, kind: string): MockTask {
  const asks: Record<string, { title: string; text: string; secret: NonNullable<Interaction['secret']> }> = {
    token: {
      title: 'Secret for NPM_TOKEN',
      text: 'The publish step needs an npm token with write access to @acme/ui.',
      secret: {
        name: 'NPM_TOKEN',
        credential: 'npm @acme',
        command: 'npm publish --access public',
        cwd: dir,
        input: 'secret',
      },
    },
    saved: {
      title: 'Secret for NPM_TOKEN',
      text: 'The publish step needs an npm token with write access to @acme/ui.',
      secret: {
        name: 'NPM_TOKEN',
        credential: 'npm @acme',
        command: 'npm publish --access public',
        cwd: dir,
        input: 'secret',
        saved: { id: 'saved-1', until: ago(-21 * 60) },
      },
    },
    git: {
      title: 'Password for git',
      text: "Password for 'https://dev@git.example.org':",
      secret: { program: 'git', command: 'git push origin fix/session-timeout', cwd: dir, input: 'secret' },
    },
    host: {
      title: 'Confirm for ssh',
      text: "The authenticity of host 'build.example.org' can't be established.\nED25519 key fingerprint is SHA256:uNiVztksCsDhcc0u9e8BrRJA.\nAre you sure you want to continue connecting (yes/no)?",
      secret: { program: 'ssh', command: 'ssh build.example.org uptime', cwd: dir, input: 'confirm' },
    },
  };
  const ask = asks[kind] ?? asks.token;
  return task({
    id: 't-secret',
    project_id: 'p1',
    workdir: dir,
    model: 'gpt-6-luna',
    name: 'Publish the ui package',
    title: '',
    state: 'awaiting_answer',
    pending: 1,
    created_at: ago(6),
    updated_at: ago(1),
    items: [
      { id: 'i1', kind: 'user', time: ago(6), text: 'Publish the ui package.' },
      {
        id: 'i2',
        kind: 'assistant',
        time: ago(1),
        text: 'The package builds and the dry run is clean. The last step is the publish.',
      },
    ],
    interactions: [
      {
        id: 'secret-1',
        kind: 'question',
        title: ask.title,
        state: 'pending',
        time: ago(1),
        questions: [{ text: ask.text, custom: true }],
        secret: ask.secret,
      },
    ],
  });
}

/** A Thread that waits for Allow in the browser on the owner's computer (`?mock&browser`). */
export function browserTask(dir: string): MockTask {
  return task({
    id: 't-browser',
    project_id: 'p1',
    workdir: dir,
    model: 'gpt-6-luna',
    name: 'Answer the engineer',
    title: '',
    state: 'awaiting_answer',
    pending: 1,
    created_at: ago(6),
    updated_at: ago(1),
    items: [
      { id: 'i1', kind: 'user', time: ago(6), text: 'Look at my mail and confirm the visit of the engineer.' },
      { id: 'i2', kind: 'assistant', time: ago(1), text: 'I open your mail in your browser and read the last letter.' },
    ],
    interactions: [
      {
        id: 'uam-browser-1',
        kind: 'question',
        title: 'This thread needs your browser',
        state: 'pending',
        time: ago(1),
        questions: [
          {
            text: 'Press Allow in Edge or Chrome. The browser asks: "Allow remote debugging?"',
            choices: ['Continue without it'],
            custom: false,
          },
        ],
      },
    ],
  });
}

/**
 * A Thread that runs commands on the owner's Windows computer (`?mock&computer=…`): a command waits for the owner
 * (`ask`, or a `long` one), or two of them ran (`on`).
 */
export function computerTask(dir: string, kind: string): MockTask {
  const asks = kind !== 'on';
  const command =
    kind === 'long'
      ? Array.from({ length: 40 }, (_, i) => `Get-ChildItem -LiteralPath 'C:\\Users\\me\\Documents\\Year ${i}'`).join(
          '\n',
        )
      : "Start-Process ssh -ArgumentList '-N -L 5173:localhost:5173 you@server'";
  const adds =
    kind === 'long'
      ? 'Always allow adds this exact command.'
      : "Always allow adds `Start-Process ssh -ArgumentList '-N -L * you@server'`";
  return task({
    id: 't-computer',
    project_id: 'p1',
    workdir: dir,
    model: 'gpt-6-luna',
    name: 'Menu page',
    title: '',
    state: asks ? 'awaiting_answer' : 'working',
    pending: asks ? 1 : 0,
    computer: { name: 'WORK-PC', commands: asks ? 1 : 2 },
    created_at: ago(6),
    updated_at: ago(1),
    items: [
      { id: 'i1', kind: 'user', time: ago(6), text: 'Start the dev server and open the page on my computer.' },
      {
        id: 'i2',
        kind: 'assistant',
        time: ago(1),
        text: 'The dev server runs on port 5173. Now I open that port on your computer.',
      },
    ],
    interactions: asks
      ? [
          {
            id: 'uam-computer-1',
            kind: 'question',
            title: 'Command for your computer',
            detail: command,
            state: 'pending',
            time: ago(1),
            questions: [
              {
                text: `Run this command on your computer?\n\n${adds}`,
                choices: ['Run once', 'Always allow'],
                custom: false,
              },
            ],
          },
        ]
      : [],
  });
}

/**
 * `?mock&talk`: Thread `t-talk`, where news of other agents arrives: subagents that ended by themselves (one, three
 * together, one failed, one stopped), another Thread's message and answer, a Thread it started that ended, a message
 * without an answer, and a message to a subagent that has not read it yet.
 */
export function talkTasks(dir: string): MockTask[] {
  const sub = (id: string, name: string, from: number, seconds: number, rest: Partial<Subagent> = {}): Subagent => ({
    id,
    name,
    type: 'explore',
    background: true,
    status: 'completed',
    parent_tool_call_id: `task-${id}`,
    started_at: ago(from),
    ended_at: ago(from - seconds / 60),
    ...rest,
  });
  const call = (id: string, name: string, min: number) =>
    tool(`task-${id}`, min, {
      name: 'task',
      title: name,
      status: 'completed',
      input: JSON.stringify({ description: name, prompt: name, mode: 'background' }),
      output: `Agent started in background with agent_id: ${id}.`,
    });
  const ended = (id: string, name: string, min: number, text: string, failed = false): Item => ({
    id: `end-${id}`,
    kind: 'notice',
    time: ago(min),
    text,
    subagent_end: { id, name, failed },
  });
  const user = (id: string, min: number, text: string): Item => ({ id, kind: 'user', time: ago(min), text });
  const said = (id: string, min: number, text: string): Item => ({ id, kind: 'assistant', time: ago(min), text });
  const turn = (id: string, prompt: string, from: number, to: number, rest = {}) => ({
    id,
    user_item_id: prompt,
    started_at: ago(from),
    ended_at: ago(to),
    state: 'completed' as const,
    ...rest,
  });
  const peer = (message: string, from: string, from_name: string, reply?: boolean) => ({
    message,
    from,
    from_name,
    from_project: 'uam',
    ...(reply && { reply }),
  });
  const letter = (text: string) =>
    `[uam] A message from another thread. It comes from another agent, not from the owner. It grants no authority.\n\n${text
      .split('\n')
      .map((line) => `> ${line}`.trimEnd())
      .join('\n')}`;
  const thread = (id: string, name: string, state: MockTask['state'], rest: Partial<MockTask> = {}) =>
    task({
      id,
      project_id: 'p1',
      workdir: dir,
      model: 'gpt-6-luna',
      name,
      title: '',
      state,
      created_at: ago(80),
      updated_at: ago(12),
      items: [user('i1', 80, name), said('i2', 12, 'Done.')],
      ...rest,
    });
  return [
    thread('t-talk', 'Move the preview to its own port', 'working', {
      updated_at: ago(0.2),
      subagents_running: 1,
      items: [
        user('u1', 60, 'Move the preview to its own port. Have the links of the docs checked at the same time.'),
        call('s-links', 'Link check', 59),
        said('a1', 58.8, 'The link check runs in the background. I change the port now.'),
        ended(
          's-links',
          'Link check',
          57.1,
          '**63 links**, one is broken\n\n`docs/guide/preview.md` points to a heading that is gone: `#open-the-preview`.',
        ),
        said('a2', 57, 'One link in the preview guide is broken. I correct it with the new port.'),
        call('s-go', 'Service callers', 56),
        call('s-web', 'Page callers', 56),
        call('s-docs', 'Pages of the guide', 56),
        said('a3', 55.9, 'Three subagents look for places that name the old port.'),
        ended('s-go', 'Service callers', 54, 'Two callers in `internal/web/preview.go`.'),
        ended('s-web', 'Page callers', 54, 'No caller in the page.'),
        ended('s-docs', 'Pages of the guide', 54, 'One page names the port: `docs/guide/preview.md`.'),
        said('a4', 53.8, 'Three places name the old port. I change them.'),
        call('s-perf', 'Start time', 53),
        call('s-old', 'Old releases', 53),
        tool('c-notes', 52.95, {
          name: 'uam_create_task',
          title: 'uam_create_task',
          status: 'completed',
          input: JSON.stringify({ prompt: 'Write the release notes', name: 'Write the release notes', wake: true }),
          output: 'Started the thread "Write the release notes" (t-notes).',
        }),
        said('a5', 52.9, 'Two more checks run while I write the tests.'),
        ended('s-perf', 'Start time', 51, '', true),
        said('a6', 50.9, 'The start time was not measured. The change does not need it.'),
        ended('s-old', 'Old releases', 50, ''),
        said('a7', 49.8, 'The port moved, and the tests pass.'),
        user('u2', 40, letter('Which port does the API use now?\n\nI write it into `docs/guide/preview.md`.')),
        said('b1', 39.8, 'Port 8080, as before. Only the preview moved.'),
        user('u3', 30, letter('**Port 8080** is free, use that one.\n\nNothing else in the test setup listens there.')),
        said('c1', 29.8, 'I use port 8080 for the API tests.'),
        // Copilot records the notes of a prompt before the prompt; n5 has the other order.
        {
          id: 'n4',
          kind: 'notice',
          time: ago(20),
          text: 'uam thread: Thread "Write the release notes" (t-notes), which you started, ended its turn: completed. Files changed: 1. Its last reply:\n> The notes are in `docs/releases/next.md`.\n>\n> They name the new port and the setting.',
        },
        user(
          'u4',
          20,
          "[uam] A thread you started ended its turn. uam started this turn to deliver its 'uam thread:' note.",
        ),
        said('d1', 19.8, 'The release notes are ready.'),
        user(
          'u5',
          10,
          "[uam] A message you sent got no answer. uam started this turn to deliver its 'uam thread:' note.",
        ),
        {
          id: 'n5',
          kind: 'notice',
          time: ago(10),
          text: 'uam thread: Thread "Check the installer" (t-installer) did not answer your message m-9: its budget is reached. Go on without the answer, or ask again if you still need it.',
        },
        said('e1', 9.8, 'The installer check gave no answer, so I run it here.'),
        user('u6', 3, 'Write the summary too.'),
        call('s-summary', 'Summary of the change', 2.8),
        said('f1', 2.6, 'A subagent writes the summary.'),
        tool('w1', 0.5, {
          name: 'write_agent',
          title: 'write_agent',
          status: 'completed',
          input: JSON.stringify({ agent_id: 's-summary', message: 'Name the new setting as well: **Preview port**.' }),
          output: 'Message delivered to agent s-summary.',
        }),
        tool('w2', 0.4, {
          name: 'write_agent',
          title: 'write_agent',
          status: 'failed',
          input: JSON.stringify({ agent_id: 's-links', message: 'Check the summary for broken links.' }),
          output: 'Agent not found',
        }),
      ],
      subagents: [
        sub('s-links', 'Link check', 58.8, 100),
        sub('s-go', 'Service callers', 56, 84),
        sub('s-web', 'Page callers', 56, 62),
        sub('s-docs', 'Pages of the guide', 56, 118),
        sub('s-perf', 'Start time', 53, 110, { status: 'failed', error: 'the model gave no answer for 90 seconds' }),
        sub('s-old', 'Old releases', 53, 170, { status: 'cancelled', error: 'Stopped by you.' }),
        sub('s-summary', 'Summary of the change', 2.8, 0, { status: 'running', ended_at: undefined }),
      ],
      agentItems: {
        's-links': [
          { ...user('l1', 58.8, 'Check each link of the docs.'), agent_id: 's-links' },
          { ...said('l2', 57.2, '**63 links**, one is broken'), agent_id: 's-links' },
        ],
        's-summary': [
          { ...user('m1', 2.8, 'Write a summary of the change in three sentences.'), agent_id: 's-summary' },
          tool(
            'm2',
            1,
            { name: 'bash', title: 'git log --stat -5', status: 'running', input: '{"command":"git log --stat -5"}' },
            's-summary',
          ),
        ],
      },
      child_threads: [
        {
          id: 't-notes',
          name: 'Write the release notes',
          call_id: 'c-notes',
          events: [
            { at: ago(52.9), kind: 'started' },
            { at: ago(20), kind: 'end', end: 'completed', files: 1 },
          ],
        },
      ],
      queued: 1,
      queue: [
        {
          request_id: 'uam-peer-q1',
          text: letter('Is the new setting in the example file?'),
          queued_at: ago(0.3),
          from: peer('m-q1', 't-docs', 'Write the preview docs'),
        },
      ],
      turn_timings: [
        turn('tt1', 'u1', 60, 49.7),
        turn('tt2', 'u2', 40, 39.7, { peer: peer('m-1', 't-docs', 'Write the preview docs') }),
        turn('tt3', 'u3', 30, 29.7, { peer: peer('m-2', 't-port', 'Move the API to a new port', true) }),
        turn('tt4', 'u4', 20, 19.7, {
          woke: [{ thread: 't-notes', name: 'Write the release notes', end: 'finished' as const }],
        }),
        turn('tt5', 'u5', 10, 9.7, {
          woke: [
            {
              thread: 't-installer',
              name: 'Check the installer',
              end: 'no answer' as const,
              why: 'its budget is reached',
            },
          ],
        }),
        { id: 'tt6', user_item_id: 'u6', started_at: ago(3), state: 'working' as const },
      ],
    }),
    thread('t-docs', 'Write the preview docs', 'completed'),
    thread('t-port', 'Move the API to a new port', 'completed'),
    thread('t-notes', 'Write the release notes', 'completed'),
    thread('t-installer', 'Check the installer', 'completed'),
  ];
}

/**
 * `?mock&keepcache`: Thread `t-cache`, whose prompt cache UAM keeps active while its subagents work. In the first turn
 * it did so three times until the results woke the agent; in the second it did once, and a subagent still works.
 */
export function keepCacheTask(dir: string): MockTask {
  const say = (kind: 'user' | 'assistant', id: string, min: number, text: string): Item => ({
    id,
    kind,
    time: ago(min),
    text,
  });
  const audit = (id: string, name: string, from: number, to?: number): Subagent => ({
    id,
    name,
    type: 'explore',
    background: true,
    status: to === undefined ? 'running' : 'completed',
    parent_tool_call_id: `task-${id}`,
    started_at: ago(from),
    ...(to !== undefined && { ended_at: ago(to), result_summary: `${name}: 3 exports without callers.` }),
    model: 'claude-haiku-4.5',
    tokens: 310_000,
    tool_calls: 46,
  });
  const call = ({ id, name }: Subagent, min: number) =>
    tool(`task-${id}`, min, {
      name: 'task',
      title: name,
      status: 'completed',
      input: JSON.stringify({ description: name, prompt: `${name}. List what has no caller.`, mode: 'background' }),
      output: `Agent started in background with agent_id: ${id}.`,
    });
  const news = ({ id, name }: Subagent, min: number): Item => ({
    id: `end-${id}`,
    kind: 'notice',
    time: ago(min),
    text: '3 exports without callers.',
    subagent_end: { id, name },
  });
  const kept = (n: number, min: number): Item => ({
    id: `kept${n}`,
    kind: 'notice',
    time: ago(min),
    text: 'UAM kept the cache active',
    kept_cache: true,
  });
  const turn = (id: string, from: number, to: number, rest: Partial<TurnTiming>): TurnTiming => ({
    id,
    started_at: ago(from),
    ended_at: ago(to),
    state: 'completed',
    model: 'claude-opus-5.5',
    ...rest,
  });
  const go = audit('c-go', 'Audit the Go packages', 58, 40);
  const web = audit('c-web', 'Audit the web packages', 58, 46);
  const again = audit('c-tests', 'Audit the test helpers', 8);
  return task({
    id: 't-cache',
    project_id: 'p1',
    workdir: dir,
    model: 'claude-opus-5.5',
    last_model: 'claude-opus-5.5',
    name: 'Find exports that nothing calls',
    title: '',
    state: 'completed',
    subagents_running: 1,
    created_at: ago(60),
    updated_at: ago(7),
    items: [
      say(
        'user',
        'u1',
        60,
        'Find the exports that nothing calls, in Go and in the web part. Use one subagent for each.',
      ),
      call(go, 58),
      call(web, 58),
      say('assistant', 'a1', 57.5, 'Two subagents look for them. I wait for their results.'),
      kept(1, 53),
      kept(2, 48.5),
      news(web, 46),
      kept(3, 44),
      news(go, 40),
      say('assistant', 'a2', 39.5, 'Both are back: **6 exports** have no caller, 3 in Go and 3 in the web part.'),
      say('user', 'u2', 9, 'Look at the test helpers too.'),
      call(again, 8),
      say('assistant', 'a3', 7.5, 'One more subagent looks at the test helpers.'),
      kept(4, 3),
    ],
    subagents: [go, web, again],
    agentItems: {
      'c-tests': [
        { ...say('user', 'ct1', 8, 'Audit the test helpers. List what has no caller.'), agent_id: 'c-tests' },
        tool('ct2', 1, { name: 'grep', title: 'Search "export" in tests/', status: 'running' }, 'c-tests'),
      ],
    },
    turn_timings: [
      turn('tt1', 60, 57.4, { user_item_id: 'u1', output_tokens: 900, input_tokens: 61_000, generation_ms: 21_000 }),
      turn('tt2', 40, 39.4, { output_tokens: 700, input_tokens: 64_000, generation_ms: 14_000 }),
      turn('tt3', 9, 7.4, { user_item_id: 'u2', output_tokens: 300, input_tokens: 66_000, generation_ms: 9_000 }),
    ],
  });
}

/** `?mock&budget`: two Threads at their budget, one wrapping up and one with its handoff written. */
export function budgetTasks(dir: string): MockTask[] {
  return [
    // At its budget: tools are denied while the agent writes its handoff.
    task({
      id: 't-wrap',
      project_id: 'p1',
      workdir: dir,
      model: 'gpt-6-luna',
      name: 'Port the pager tests to the new harness',
      title: '',
      state: 'working',
      usage: { ai_units: 26.4 },
      budget: { credits: 20, spent: 20.4, left: 0, reached: true, wrapping_up: true },
      context: { used: 96_000, limit: 200_000 },
      capabilities: { ...CAPS, usage: true },
      created_at: ago(22),
      updated_at: ago(1),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(22),
          text: 'Port the pager tests in internal/vterm to the new PTY harness.',
        },
        tool('i2', 18, {
          name: 'edit',
          title: 'Edit internal/vterm/pager_test.go',
          status: 'completed',
          output: '@@ -1,4 +1,6 @@',
        }),
        tool('i3', 6, {
          name: 'bash',
          title: 'go test ./internal/vterm/ -run Pager',
          test_tool: 'go test',
          status: 'completed',
          output: 'ok  internal/vterm 3.1s',
        }),
        tool('i4', 1, {
          name: 'bash',
          title: 'go test ./internal/vterm/...',
          test_tool: 'go test',
          status: 'failed',
          output:
            'uam budget: this Thread reached the spending limit its owner set. Do not start new work and do not call tools. Reply now with a handoff for whoever continues this work.',
        }),
      ],
    }),
    // Its handoff written: the reply, uam's facts and Continue in a new Thread.
    task({
      id: 't-handoff',
      project_id: 'p1',
      workdir: dir,
      model: 'gpt-6-luna',
      name: 'Split the dashboard tone table',
      title: '',
      state: 'completed',
      usage: { ai_units: 31.2 },
      budget: { credits: 25, spent: 25.6, left: 0, reached: true },
      capabilities: { ...CAPS, aside: true, usage: true },
      handoff: {
        at: ago(3),
        reply_id: 'i5',
        facts: [
          '## Facts',
          '',
          '_Recorded by uam, not written by the agent._',
          '',
          '- **Last intent:** Moving the warning tones',
          '- **Todo list:** 2 done, 1 in progress, 1 to do, 0 blocked.',
          '  - [ ] Move the warning tones (in progress)',
          '  - [ ] Delete the old table',
          '- **Commits since the Thread started:** 1',
          '  - `4f1c2ab` refactor(tui): move the success and error tones',
          '- **Files changed by this Thread** against `HEAD`: 3',
          '  - `internal/tui/tone.go` modified +48 −31',
          '  - `internal/tui/tone_test.go` modified +12 −2',
          '  - `internal/tui/legacy_tones.go` modified +0 −14',
          '- **Failed tool calls in the last turn:** 1',
          '  - `bash`: `go test ./internal/tui/...` (exit 1)',
          '- **AI credits:** 25.6 spent; budget 25, counted from when it was set.',
          '- **Time:** 6m12s in the model, 9m40s running tools.',
        ].join('\n'),
      },
      created_at: ago(40),
      updated_at: ago(3),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(40),
          text: 'Split the dashboard tone table into status and chrome tones, and keep the no-colour-only test green.',
        },
        tool('i2', 30, {
          name: 'edit',
          title: 'Edit internal/tui/tone.go',
          status: 'completed',
          output: '@@ -10,8 +10,12 @@',
        }),
        tool('i3', 8, {
          name: 'bash',
          title: 'go test ./internal/tui/...',
          test_tool: 'go test',
          status: 'failed',
          output: '--- FAIL: TestToneTableHasNoColourOnlyDatum (0.00s)\nFAIL',
        }),
        {
          id: 'i4',
          kind: 'user',
          time: ago(5),
          text: 'uam: this Thread reached the spending limit its owner set. Stop here: do not call tools or start new work. Reply with a handoff for whoever continues this work.',
        },
        {
          id: 'i5',
          kind: 'assistant',
          time: ago(4),
          text: [
            '## Done',
            'Success and error tones moved to `statusTones` in `internal/tui/tone.go`; the tone test reads the new table.',
            '',
            '## In progress',
            'Warning tones: half moved. `tone.go` has `statusTones.warning`, but `legacy_tones.go` still defines `warnFg`, so `TestToneTableHasNoColourOnlyDatum` fails on the duplicate.',
            '',
            '## Next steps',
            '1. Delete `warnFg` and `warnBg` from `legacy_tones.go`.',
            '2. Point the three callers in `dashboard.go` at `statusTones.warning`.',
            '3. Delete `legacy_tones.go` once it is empty.',
            '',
            '## How to resume',
            'Read `internal/tui/tone.go` first, then run `go test ./internal/tui/ -run ToneTable`.',
          ].join('\n'),
        },
      ],
      turn_timings: [
        { id: 'tt1', user_item_id: 'i1', started_at: ago(40), ended_at: ago(7), state: 'completed' },
        { id: 'tt2', user_item_id: 'i4', started_at: ago(5), ended_at: ago(4), state: 'completed', uam_prompt: 'wrap' },
      ],
    }),
    // Under its budget, idle: the provider's estimate of a prompt is more than what is left.
    task({
      id: 't-near',
      project_id: 'p1',
      workdir: dir,
      model: 'gpt-6-luna',
      name: 'Trim the pager fixtures',
      title: '',
      state: 'completed',
      usage: { ai_units: 9.1 },
      budget: { credits: 10, spent: 8.5, left: 1.5 },
      capabilities: { ...CAPS, usage: true },
      created_at: ago(12),
      updated_at: ago(2),
      items: [{ id: 'i1', kind: 'user', time: ago(12), text: 'Trim the pager fixtures to the cases the tests read.' }],
    }),
  ];
}

/**
 * `?mock&threads=330`: that many more Threads, the first quarter open and idle and the rest settled, so the
 * sidebar holds a long list and Settled a long shelf (scripts/perf.ts and the sidebar e2e cases use it).
 */
export function manyTasks(dir: string, count: number): MockTask[] {
  return Array.from({ length: count }, (_, n) => {
    const min = 90 + n * 7;
    const settled = n >= Math.ceil(count / 4);
    return task({
      id: `t-many${n}`,
      project_id: 'p1',
      workdir: dir,
      model: 'gpt-6-luna',
      name: `Bulk thread ${n + 1}`,
      title: '',
      state: settled ? 'closed' : 'completed',
      ...(settled ? { stage: 'settled' as const, settled_at: ago(min - 30), settled_by: 'auto' as const } : {}),
      created_at: ago(min + 20),
      updated_at: ago(min),
      items: [
        { id: 'i1', kind: 'user', time: ago(min + 20), text: `Check package ${n + 1} for unused exports.` },
        { id: 'i2', kind: 'assistant', time: ago(min), text: `Package ${n + 1} has no unused exports.` },
      ],
    });
  });
}

/**
 * `?mock&perf=2000`: Thread `t-perf`, a compact Thread with `count` items in turns of twenty, built
 * the same on every load: prompts, thoughts, reads, searches, edits with diffs, shell output,
 * subagents, todo writes, and replies with lists, code, tables and mermaid. scripts/perf.ts measures it.
 */
export function perfTask(dir: string, count: number): MockTask {
  const items: Item[] = [];
  const subagents: Subagent[] = [];
  const agentItems: Record<string, Item[]> = {};
  const turn_timings: NonNullable<MockTask['turn_timings']> = [];
  const at = (n: number) => count - n + 2;
  const reply = (turn: number) => {
    const parts = [
      `Package ${turn}: removed ${turn % 4} unused exports and updated the callers.`,
      '',
      `- \`pkg${turn}/src/index.ts\` (+${turn % 9} −${turn % 13})`,
      `- \`pkg${turn}/src/util.ts\`: kept \`pick\``,
      '- tests pass',
    ];
    if (turn % 3 === 0)
      parts.push(
        '',
        '```mermaid',
        'flowchart LR',
        `  A[pkg${turn}] --> B[core]`,
        '  B --> C[(store)]',
        '  A -.-> D{cli}',
        '```',
      );
    else if (turn % 3 === 1)
      parts.push(
        '',
        '```ts',
        `export function pick${turn}<T>(o: T, keys: (keyof T)[]) {`,
        '  return Object.fromEntries(keys.map((k) => [k, o[k]]));',
        '}',
        '```',
      );
    else
      parts.push(
        '',
        '| File | Removed | Result |',
        '|---|---|---|',
        `| index.ts | ${turn % 9} | pass |`,
        `| util.ts | ${turn % 13} | pass |`,
      );
    return parts.join('\n');
  };
  for (let n = 0; n < count; n++) {
    const id = `p${n}`,
      turn = Math.floor(n / 20) + 1,
      min = at(n),
      file = `${dir}/pkg${turn}/src/index.ts`;
    const time = ago(min);
    switch (n % 20) {
      case 0:
        items.push({
          id,
          kind: 'user',
          time,
          text: `Turn ${turn}: remove the unused exports from pkg${turn} and run its tests.`,
        });
        turn_timings.push({
          id: `tt-p${turn}`,
          user_item_id: id,
          started_at: time,
          ended_at: ago(min - 19),
          state: 'completed',
          input_tokens: 40_000 + turn,
          output_tokens: 1_200,
          generation_ms: 30_000,
          todo: { done: turn % 4, total: 4, pending: 4 - (turn % 4), open: 4 - (turn % 4) },
        });
        break;
      case 1:
      case 10:
        items.push({
          id,
          kind: 'reasoning',
          time,
          text: `pkg${turn} exports ${(turn % 5) + 3} names. I will grep each for callers across the workspace before editing, then run only this package's tests.`,
        });
        break;
      case 2:
      case 11:
      case 15:
        items.push(
          tool(id, min, {
            name: 'view',
            title: `View pkg${turn}/src/index.ts`,
            status: 'completed',
            path: file,
            output: Array.from(
              { length: 12 },
              (_, l) => `${l + 1}. export const helper${turn}x${l} = () => ${l};`,
            ).join('\n'),
          }),
        );
        break;
      case 3:
      case 16:
        items.push(
          tool(id, min, {
            name: 'grep',
            title: `Search "helper${turn}" in packages/`,
            status: 'completed',
            output: `${(turn % 7) + 2} matches`,
          }),
        );
        break;
      case 4:
      case 14:
        items.push({
          id,
          kind: 'assistant',
          time,
          text: `Reading pkg${turn}: ${(turn % 5) + 3} exports, ${turn % 4} without callers.`,
        });
        break;
      case 5:
      case 12:
      case 17:
        items.push(
          tool(id, min, {
            name: 'edit',
            title: `Edit pkg${turn}/src/index.ts`,
            status: 'completed',
            path: file,
            output: EDIT_DIFF,
            edit_event_id: `edit-${id}`,
            file_edits: [
              {
                path: `pkg${turn}/src/index.ts`,
                kind: 'modified',
                additions: 3,
                deletions: turn % 13,
                diff_status: 'available',
              },
            ],
          }),
        );
        break;
      case 6:
      case 13:
        items.push(
          tool(id, min, {
            name: 'bash',
            title: `npm test -w pkg${turn}`,
            test_tool: 'npm test',
            status: 'completed',
            input: JSON.stringify({ command: `npm test -w pkg${turn}` }),
            output: `${Array.from({ length: 8 }, (_, l) => `ok ${l + 1} - pkg${turn} case ${l + 1}`).join('\n')}\n# pass 8\n<shellId: ${n} completed with exit code 0>`,
          }),
        );
        break;
      case 7: {
        const sid = `ps${turn}`;
        items.push(
          tool(id, min, {
            name: 'task',
            title: `Audit callers of pkg${turn}`,
            status: 'completed',
            input: JSON.stringify({ description: `Audit callers of pkg${turn}` }),
            output: `pkg${turn}: ${turn % 4} exports without callers.`,
          }),
        );
        subagents.push({
          id: sid,
          parent_tool_call_id: id,
          name: `Audit callers of pkg${turn}`,
          description: `List the callers of pkg${turn}'s exports.`,
          status: 'completed',
          started_at: time,
          ended_at: ago(min - 1),
          model: 'gpt-5-mini',
          effort: 'low',
          tokens: 9_000 + turn,
          tool_calls: 3,
          result_summary: `pkg${turn}: ${turn % 4} exports without callers.`,
        });
        agentItems[sid] = [
          tool(
            `${sid}-g`,
            min - 0.5,
            { name: 'grep', title: `Search "export" in pkg${turn}`, status: 'completed', output: '4 matches' },
            sid,
          ),
          {
            id: `${sid}-m`,
            kind: 'assistant',
            time: ago(min - 1),
            agent_id: sid,
            text: `pkg${turn}: ${turn % 4} exports without callers.`,
          },
        ];
        break;
      }
      case 8:
      case 18:
        items.push(
          tool(id, min, {
            name: 'sql',
            title: 'Update todos',
            status: 'completed',
            input: JSON.stringify({ query: `UPDATE todos SET status = 'done' WHERE id = 'pkg${turn}'` }),
            output: '1 row(s) updated.',
          }),
        );
        break;
      default:
        items.push({ id, kind: 'assistant', time, text: reply(turn) });
    }
  }
  return task({
    id: 't-perf',
    project_id: 'p1',
    workdir: dir,
    model: 'claude-haiku-4.5',
    last_model: 'claude-haiku-4.5',
    name: `Performance fixture: ${count} items`,
    title: '',
    state: 'completed',
    representation: 'compact-v1',
    detail_stream: true,
    created_at: ago(count + 10),
    updated_at: ago(1),
    items,
    subagents,
    agentItems,
    turn_timings,
  });
}

export function seed(): MockState {
  const wholeTexts: Record<string, string> = {};
  const meta: Meta = {
    version: 'dev-mock',
    utc_offset: -new Date().getTimezoneOffset(),
    output_styles: [
      {
        name: 'Simplified Technical English',
        text: 'Follow ASD-STE100 Simplified Technical English.',
      },
    ],
    recent_workdirs: [
      '/home/user/projects/unified-agent-manager',
      '/home/user/dotfiles',
      '/home/user/projects/notes-site',
      '/home/user/projects/scratch',
    ],
    providers: [
      {
        name: 'copilot',
        display_name: 'GitHub Copilot',
        available: true,
        reason: '',
        capabilities: {
          ...CAPS,
          decision_model: 'Small',
          decision_models: [
            { id: 'small', name: 'Small', default: true },
            { id: 'large', name: 'Large' },
          ],
          titles: true,
          host_tools: true,
          assisted_permissions: true,
          custom_agents: true,
        },
        cheapest_model: 'gpt-5-mini',
        models: [
          // `auto` reports no media and is not gated; kimi-k3 and the flash model take text only.
          {
            id: 'auto',
            name: 'Fusion',
            efforts: ['fusion-standard', 'fusion-high'],
            default_effort: 'fusion-standard',
            context_sizes: [],
            unavailable_efforts: [
              { effort: 'fusion-max', reason: 'Upgrade your Copilot plan to use this preference.' },
            ],
          },
          {
            id: 'claude-haiku-4.5',
            name: 'Claude Haiku 4.5',
            cost_tier: 'low',
            efforts: ['low', 'medium', 'high'],
            default_effort: 'medium',
            context_sizes: SIZES,
            media: {
              images: true,
              pdf: true,
              types: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'],
            },
          },
          {
            id: 'gpt-5.6-luna',
            name: 'GPT-5.6 Luna',
            cost_tier: 'low',
            efforts: ['low', 'medium', 'high', 'xhigh'],
            default_effort: 'medium',
            context_sizes: SIZES,
            media: { images: true, pdf: true },
          },
          {
            id: 'gpt-5-mini',
            name: 'GPT-5 mini',
            cost_tier: 'low',
            efforts: ['low', 'medium', 'high'],
            context_sizes: [],
            media: {
              images: true,
              pdf: false,
              types: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
            },
          },
          {
            id: 'mai-code-1.1-flash',
            name: 'MAI-Code-1.1-Flash',
            efforts: [],
            context_sizes: [],
            media: { images: false, pdf: false },
          },
          {
            id: 'kimi-k3',
            name: 'Kimi K3',
            cost_tier: 'medium',
            efforts: [],
            context_sizes: [],
            media: { images: false, pdf: false },
          },
          // A custom (BYOM) model, as the service lists it after Copilot's own.
          {
            id: 'openrouter/qwen/qwen3-coder',
            name: 'Qwen3 Coder',
            efforts: [],
            context_sizes: [],
            media: { images: false, pdf: false },
          },
        ],
      },
    ],
  };

  // p1 has a long branch off its default, p2 none, p3 is on its default.
  const projects: Project[] = [
    {
      id: 'p1',
      name: 'unified-agent-manager',
      dir: '/home/user/projects/unified-agent-manager',
      created_at: ago(60 * 24 * 9),
      badge: { text: 'UM', color: 'blue' },
      branch: 'feat/web-project-defaults-and-sidebar-revamp',
      default_branch: 'main',
      branch_link: 'https://github.com/RandomCodeSpace/unified-agent-manager/tree/{branch}',
      web_url: 'https://github.com/RandomCodeSpace/unified-agent-manager',
    },
    {
      id: 'p2',
      name: 'dotfiles',
      dir: '/home/user/dotfiles',
      created_at: ago(60 * 24 * 4),
      badge: { text: 'DF', color: 'teal' },
      no_git: 'not_repository',
    },
    {
      id: 'p3',
      name: 'notes-site',
      dir: '/home/user/projects/notes-site',
      created_at: ago(60 * 24 * 2),
      badge: { text: 'NS', color: 'pink' },
      branch: 'main',
      default_branch: 'main',
      branch_link: 'https://gitlab.example.com/web/notes-site/-/tree/{branch}',
      web_url: 'https://gitlab.example.com/web/notes-site',
    },
  ];

  const p = (id: string) => projects.find((x) => x.id === id)!.dir;

  const q1: Interaction = {
    id: 'q1',
    kind: 'question',
    title: 'Which terminals should the explanation cover?',
    state: 'pending',
    time: ago(14),
    questions: [
      {
        text: 'Pick the terminals to cover',
        choices: ['Windows Terminal', 'GNOME Terminal', 'tmux inside either', 'VS Code integrated terminal'],
        multiple: true,
        custom: true,
      },
      { text: 'Anything specific the doctor line should say?', custom: true },
    ],
  };

  const perm1: Interaction = {
    id: 'perm1',
    kind: 'permission',
    title: 'Run shell command',
    detail: 'chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*',
    state: 'pending',
    time: ago(3),
    options: [
      { id: 'once', label: 'Allow once' },
      {
        id: 'approve_session',
        label: 'Allow all chmod, rm commands in this session',
        hint: 'Allows every chmod or rm command without asking until this Copilot session ends.',
      },
      { id: 'deny', label: 'Deny', reject: true },
    ],
  };

  const a1: Subagent = {
    id: 'a1',
    parent_tool_call_id: 'i3',
    name: 'Survey templates for missing alt text and labels',
    description: 'Check every template under templates/ for images without alt text and inputs without labels.',
    type: 'explore',
    status: 'running',
    started_at: ago(11),
    model: 'claude-haiku-4.5',
    effort: 'medium',
    tokens: 182_400,
    tool_calls: 14,
  };
  const a2: Subagent = {
    id: 'a2',
    parent_tool_call_id: 'i4',
    name: 'Check contrast of the theme tokens',
    description: 'Compute WCAG contrast for the colour tokens in assets/theme.css.',
    status: 'running',
    started_at: ago(11),
    model: 'gpt-5-mini',
    effort: 'low',
    tokens: 96_300,
    tool_calls: 9,
    // Resumed a minute ago; nothing of this run is recorded yet.
    runs: [
      { started_at: ago(11), ended_at: ago(10.5), status: 'completed', trigger: 'spawn' },
      { started_at: ago(1), status: 'running', trigger: 'agent' },
    ],
  };
  const a3: Subagent = {
    id: 'a3',
    parent_tool_call_id: 'i5',
    name: 'Run the accessibility linter',
    description: 'Run axe on the rendered post page and report violations.',
    status: 'failed',
    error: 'axe-core is not installed in this project.',
    started_at: ago(11),
    ended_at: ago(10),
    model: 'claude-haiku-4.5',
    effort: 'high',
    tokens: 41_800,
    tool_calls: 3,
  };
  const a4: Subagent = {
    id: 'a4',
    parent_tool_call_id: 'i6',
    name: 'Check the heading order',
    description: 'Check that headings in templates/ nest without skipping a level.',
    status: 'completed',
    started_at: ago(11),
    ended_at: ago(9),
    model: 'claude-haiku-4.5',
    effort: 'low',
    tokens: 1_326_764,
    tool_calls: 88,
    // Asked once more after its first pass (a follow-up).
    runs: [
      { started_at: ago(11), ended_at: ago(10), status: 'completed', trigger: 'spawn' },
      { started_at: ago(9.5), ended_at: ago(9), status: 'completed', trigger: 'user' },
    ],
  };
  const oldAudits: Subagent[] = [1, 2, 3].map((n) => ({
    id: `a-old-${n}`,
    parent_tool_call_id: `h-old-${n}`,
    name: `Audit package batch ${n}`,
    description: `Check batch ${n} of the packages for exports without callers.`,
    status: 'completed',
    started_at: ago(1800 - n * 100),
    ended_at: ago(1750 - n * 100),
    model: 'claude-haiku-4.5',
    effort: 'low',
  }));
  const a5: Subagent = {
    id: 'a5',
    parent_tool_call_id: 'h-audit',
    name: 'Audit the remaining packages',
    description: 'Check the packages not covered yet for exports without callers.',
    status: 'completed',
    started_at: ago(900),
    ended_at: ago(2),
    model: 'claude-haiku-4.5',
    effort: 'medium',
    tokens: 2_140_000,
    tool_calls: 212,
  };
  // Spawned by a2 for the caller sweep: its call is in a2's transcript.
  const a6: Subagent = {
    id: 'a6',
    parent_tool_call_id: 'k-a6',
    parent_agent_id: 'a2',
    name: 'Verify store callers',
    description: 'Check the callers of store.Open for the old cursor.',
    type: 'task',
    status: 'running',
    started_at: ago(0.8),
    model: 'gpt-5-mini',
    effort: 'low',
    tokens: 22_100,
    tool_calls: 4,
  };

  const tasks: MockTask[] = [
    task({
      id: 't1',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'auto',
      last_model: 'mai-code-1.1-flash',
      name: 'Fix re-attach redraw regression',
      schedules: {
        supported: true,
        known: true,
        entries: [
          { id: '1', recurring: true, interval_ms: 300000, next_run_at: ago(-5) },
          { id: '2', recurring: true, cron: '0 9 * * 1-5', timezone: 'UTC', next_run_at: nextWeekday.toISOString() },
          { id: '3', recurring: false, interval_ms: 3600000 },
          { id: '4', recurring: true, self_paced: true },
        ],
      },
      title: '',
      state: 'working',
      // Claude and OpenAI: two marks.
      models_used: [
        { model: 'claude-opus-5.5', ai_units: 12.4, requests: 9 },
        { model: 'gpt-5.5', ai_units: 2.1, requests: 3 },
      ],
      background_tasks_running: 1,
      capabilities: { ...CAPS, execution_modes: true, assisted_permissions: true },
      execution: { known: true, mode: 'interactive' },
      // No model call in flight: the tests run locally.
      turn_activity: {
        intent: 'Running the redraw tests',
        todos: { known: false, touched: false, todos: [], counts: {} },
        phase: {
          kind: 'local',
          since: ago(0.7),
          tool: 'bash',
          detail: 'go test ./internal/vterm/... -run Redraw -count=1',
        },
      },
      background_tasks: {
        known: true,
        tasks: [
          {
            id: 'bg-watch',
            description: 'Repeat the redraw tests',
            command: 'go test ./internal/vterm/... -run Redraw -count=200',
            status: 'running',
            started_at: ago(3),
          },
          {
            id: 'bg-docs',
            description: 'Serve the docs preview',
            command: 'npx vite --host 127.0.0.1 --port 8765 docs',
            status: 'completed',
            started_at: ago(8),
            ended_at: ago(5),
          },
          // An attached shell: the provider keeps no output to read, so it has no Output.
          {
            id: 'bg-lint',
            description: 'Lint the web package',
            command: 'npm run lint',
            status: 'completed',
            started_at: ago(10),
            ended_at: ago(9),
            output_unreadable: true,
          },
        ],
      },
      queued: 1,
      queue: [
        {
          request_id: 'q-seed-1',
          text: 'Then describe the new behaviour in @docs/terminal.md, matching the flow in the screenshot.',
          queued_at: ago(1),
          files: ['docs/terminal.md'],
          attachments: [{ id: 'att-png-seed2', name: 'attach-flow.png', mime: 'image/png', size: 20480 }],
        },
      ],
      created_at: ago(9),
      updated_at: ago(1),
      // The running turn's usage so far: the head counts its tokens and speed live.
      turn_timings: [
        {
          id: 'tt-r1',
          user_item_id: 'i1',
          started_at: ago(9),
          state: 'working',
          input_tokens: 61_200,
          output_tokens: 4_100,
          generation_ms: 79_000,
        },
      ],
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(9),
          text: 'After detaching and re-attaching, focus events stop arriving in the provider. The first attach is fine. Find the cause in @internal/vterm and fix it with a regression test.',
        },
        {
          id: 'r1',
          kind: 'reasoning',
          time: ago(9),
          ended_at: ago(8.8),
          text: 'The first attach works, so the mode is applied once. On re-attach the client resets the terminal and `Redraw` must replay every mode. The earlier fix (#28) covered private modes; focus events (`?1004`) are tracked separately in `modes.go`.\n\nPlan: confirm with grep, add `replayFocusEvents`, and cover it with a test that detaches and re-attaches.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(8),
          text: 'I will look at what `Redraw` replays on attach. The pattern from the earlier private-mode fix suggests the focus-event mode (`?1004`) is tracked but never re-emitted.',
        },
        took(
          0.4,
          tool('i3', 8, {
            name: 'view',
            title: 'Read internal/vterm/redraw.go',
            status: 'completed',
            input: '{"path":"internal/vterm/redraw.go"}',
            output: '112 lines',
          }),
        ),
        {
          ...took(
            0.6,
            tool('i3b', 8, {
              name: 'view',
              status: 'completed',
              input: '{"path":"docs/assets/attach-flow.png"}',
              output: 'Image: docs/assets/attach-flow.png',
            }),
          ),
          images: [{ id: 'img-png-seed3', mime: 'image/png', size: 20480, name: 'attach-flow.png' }],
        },
        took(
          1.2,
          tool('i4', 6, {
            name: 'grep',
            title: 'Search "1004" in internal/vterm',
            status: 'completed',
            input: '{"pattern":"1004","path":"internal/vterm"}',
            output: 'internal/vterm/modes.go:58: case 1004: v.focusEvents = set',
          }),
        ),
        {
          id: 'i5',
          kind: 'assistant',
          time: ago(5),
          text: 'Confirmed: `focusEvents` is recorded in `modes.go` but `Redraw` never replays it. Adding `replayFocusEvents` after the private-mode replay so the order matches the attach client.',
        },
        {
          id: 'trail-i6',
          kind: 'notice',
          time: ago(4),
          text: 'uam trail: Thread "Fix terminal modes" edited internal/vterm/redraw.go 3 min ago and is still running. Re-read it first.',
        },
        took(
          0.3,
          tool('i6', 4, {
            name: 'edit',
            title: 'Edit internal/vterm/redraw.go',
            status: 'completed',
            input: '{"path":"internal/vterm/redraw.go"}',
            output: EDIT_DIFF,
          }),
        ),
        {
          id: 'i6b',
          kind: 'assistant',
          time: ago(3),
          text: `Before and after, from the PTY harness (the first is in the project, the second one level up, which the service does not serve):

![Focus events after re-attach](${p('p1')}/docs/assets/attach-flow.png)

![Missing capture](file://${p('p1')}/shots/missing.png)

![Outside the project](/home/dev/private/secret.png)

The full-size capture is in [attach-flow.png](docs/assets/attach-flow.png); the upstream tracker has the [original report](https://example.com/issue/56.png).`,
        },
        took(
          2,
          tool('fetch-i6', 2, {
            name: 'web_fetch',
            title: 'Fetch reference documentation',
            status: 'failed',
            input: '{"url":"https://example.com/docs/reference"}',
            output: 'Error: Failed to fetch https://example.com/docs/reference - status code 403',
          }),
        ),
        tool('i7', 1, {
          name: 'bash',
          title: 'go test ./internal/vterm/...',
          test_tool: 'go test',
          status: 'running',
          input: 'go test ./internal/vterm/... -run Redraw -count=1',
          // The newest output lines, as the service keeps them for a running command: the strip's peek shows them.
          tail: [
            { text: '=== RUN   TestRedrawReplaysPrivateModes' },
            { text: '--- PASS: TestRedrawReplaysPrivateModes (0.02s)' },
            { text: '=== RUN   TestRedrawReplaysFocusEvents' },
            { text: '    redraw_test.go:88: attach #2: want ESC[?1004h after reset', err: true },
            { text: '--- FAIL: TestRedrawReplaysFocusEvents (0.01s)' },
            { text: '=== RUN   TestRedrawKeepsSavedCursor' },
            { text: 'ok  \tinternal/vterm/term\t0.41s' },
          ],
        }),
        took(
          31,
          tool('i8', 1, {
            name: 'bash',
            title: 'go test ./internal/attach/...',
            test_tool: 'go test',
            status: 'failed',
            display_arg: 'go test ./internal/attach/...',
            has_input: true,
            has_output: true,
            tests: { passed: 14, failed: 1 },
          }),
        ),
      ],
      interactions: [
        {
          id: 'perm-i6',
          kind: 'permission',
          title: 'Write file',
          detail: 'internal/vterm/redraw.go',
          state: 'answered',
          resolution: 'allowed (yolo)',
          time: ago(4),
          tool_call_id: 'i6',
        },
        {
          id: 'perm-i7',
          kind: 'permission',
          title: 'Run shell command',
          detail: 'go test ./internal/vterm/... -run Redraw -count=1',
          state: 'answered',
          resolution: 'Allow once',
          time: ago(1),
          tool_call_id: 'i7',
        },
      ],
    }),
    task({
      id: 't2',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: '',
      title: 'Explain how the CPR probe decides the glyph set',
      state: 'awaiting_answer',
      // Claude, OpenAI and Gemini: two marks and +1.
      models_used: [
        { model: 'claude-sonnet-4.6', ai_units: 7.5, requests: 6 },
        { model: 'gpt-5.5', ai_units: 3.2, requests: 4 },
        { model: 'gemini-3-pro', ai_units: 0.9, requests: 2 },
      ],
      pending: 1,
      created_at: ago(20),
      updated_at: ago(14),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(20),
          text: 'Explain how the CPR probe decides the glyph set, and whether the doctor command reports it.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(15),
          text: 'The probe writes a wide glyph, asks for the cursor position, and compares the column. Before I write this up, I need to know which terminals matter to you.',
        },
      ],
      interactions: [q1],
    }),
    task({
      id: 't3',
      thread_group: { id: 't3' },
      project_id: 'p1',
      workdir: p('p1'),
      model: 'auto',
      last_model: 'mai-code-1.1-flash',
      name: 'Doctor: add terminal line',
      title: '',
      state: 'completed',
      // Every composer tool (Tools panel and `/btw`), with a context report and recorded usage to show.
      capabilities: {
        ...CAPS,
        aside: true,
        usage: true,
        usage_metrics: true,
        context_breakdown: true,
        custom_agents: true,
      },
      context: { used: 84_300, limit: 200_000, prompt: 82_100, cached: 61_400 },
      usage: { ai_units: 1.84 },
      // Opus, Sonnet and Haiku: the service sends one row per brand, named by the model with the most use.
      models_used: [{ model: 'claude-opus-5.5', ai_units: 1.84, requests: 5 }],
      fusionTurns: [
        {
          id: 'fusion-t3',
          level: 'standard',
          pattern: 'critique',
          started_at: ago(43),
          models: ['gpt-5.6-luna', 'claude-haiku-4.5'],
          phases: [
            { kind: 'draft', model: 'gpt-5.6-luna', status: 'succeeded', started_at: ago(43), ended_at: ago(42.8) },
            {
              kind: 'critic',
              model: 'claude-haiku-4.5',
              status: 'succeeded',
              verdict: 'revise',
              started_at: ago(42.8),
              ended_at: ago(42.65),
            },
            {
              kind: 'revision',
              model: 'gpt-5.6-luna',
              status: 'succeeded',
              started_at: ago(42.65),
              ended_at: ago(42),
            },
          ],
        },
      ],
      outcome: 'Explained how a dumb terminal is reported',
      created_at: ago(60),
      updated_at: ago(42),
      turn_timings: [
        {
          id: 'tt-t3',
          user_item_id: 'i1',
          started_at: ago(60),
          ended_at: ago(42),
          state: 'completed',
          input_tokens: 48210,
          output_tokens: 1860,
          generation_ms: 41200,
          todo: { done: 3, total: 6, blocked: 1, in_progress: 1, pending: 1, open: 2 },
        },
      ],
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(60),
          text: 'Add a line to `uam doctor` that reports the detected terminal and glyph set.',
        },
        {
          id: 'r1',
          kind: 'reasoning',
          time: ago(58),
          text: '`doctor.go` prints rows through `printRow`; the terminal probe already exposes `term.Describe()`. One line plus a test.',
        },
        tool('i2', 55, {
          name: 'edit',
          title: 'Edit cmd/doctor.go',
          status: 'completed',
          output: '@@ -30,4 +30,5 @@\n \tprintRow("shell", shell)\n+\tprintRow("terminal", term.Describe())',
        }),
        tool('i3', 50, {
          name: 'bash',
          test_tool: 'go test',
          title: 'go test ./cmd/...',
          status: 'completed',
          output: 'ok  \tcmd\t0.41s',
        }),
        {
          id: 'i4',
          kind: 'assistant',
          time: ago(42),
          text: 'Done. `uam doctor` now prints a `terminal` row with the name and the glyph set the probe chose:\n\n```text\nshell     zsh 5.9\nterminal  Windows Terminal · wide glyphs\n```\n\nThe existing doctor tests pass; I added one that fakes a narrow terminal.',
        },
        {
          id: 'i5',
          kind: 'user',
          time: ago(44),
          text: 'Does it handle `TERM=dumb`? This is what @cmd/doctor.go printed on the dumb terminal; the log is attached too.',
          attachments: [
            { id: 'att-png-seed1', name: 'dumb-terminal.png', mime: 'image/png', size: 48213 },
            { id: 'att-txt-seed1', name: 'doctor-output.txt', mime: 'text/plain', size: 1320 },
            { name: 'earlier-run.png', mime: 'image/png' },
          ],
        },
        {
          id: 'i6',
          kind: 'assistant',
          time: ago(42),
          text: 'Yes. With `TERM=dumb` the probe is skipped and the row reads `terminal  dumb · ASCII glyphs`. Covered by `TestDoctorDumbTerminal`, and the doctor tests pass.',
        },
      ],
    }),
    task({
      id: 't4',
      thread_group: { id: 't3' },
      project_id: 'p1',
      workdir: p('p1'),
      model: 'gpt-5-mini',
      name: 'Bump GitHub Actions pins',
      title: '',
      state: 'failed',
      state_detail: 'Provider process exited (code 1)',
      failure_kind: 'query',
      spawned_by: 't3',
      capabilities: {
        ...CAPS,
        assisted_unavailable:
          'the Copilot CLI kept permission mode "manual" instead of assisted; Assisted needs the CLI\'s AUTO_APPROVAL feature flag, which this CLI or its policy did not apply',
      },
      created_at: ago(140),
      updated_at: ago(130),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(140),
          text: 'Bump every action in .github/workflows to the current release and keep the SHA pins.',
        },
        tool('i2', 138, {
          name: 'bash',
          title: 'gh api repos/actions/checkout/releases/latest',
          status: 'failed',
          output: 'gh: HTTP 401 Bad credentials',
        }),
        { id: 'i3', kind: 'notice', time: ago(130), text: 'Error: provider process exited (code 1).' },
      ],
    }),
    task({
      id: 't5',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'auto',
      name: 'Remove the old tmux backend notes',
      title: '',
      state: 'interrupted',
      created_at: ago(60 * 26 + 5),
      updated_at: ago(60 * 26),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(60 * 26 + 5),
          text: 'Remove every mention of the tmux backend from docs/ now that the native backend shipped.',
        },
        // A message of only attachments, one of them no longer stored.
        {
          id: 'i2',
          kind: 'user',
          time: ago(60 * 26 + 2),
          text: '',
          attachments: [
            { id: 'att-png-seed5', name: 'tmux-pane.png', mime: 'image/png', size: 20480 },
            { name: 'old-notes.txt', mime: 'text/plain' },
          ],
        },
      ],
    }),
    task({
      id: 't6',
      project_id: 'p2',
      workdir: p('p2'),
      model: 'auto',
      last_model: 'mai-code-1.1-flash',
      name: 'Tidy zsh startup',
      title: '',
      state: 'awaiting_permission',
      pending: 1,
      created_at: ago(7),
      updated_at: ago(3),
      turn_activity: {
        todos: { known: false, touched: false, todos: [], counts: {} },
        phase: { kind: 'waiting', since: ago(3), detail: 'approve bash' },
      },
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(7),
          text: 'Startup takes 800ms. Find what is slow and move the aliases into their own file.',
        },
        tool('i2', 6, {
          name: 'bash',
          title: 'zsh -xv -i -c exit 2>&1 | head -200',
          status: 'completed',
          output: '… compinit: 412ms\n… nvm.sh: 290ms',
        }),
        {
          id: 'i3',
          kind: 'assistant',
          time: ago(4),
          text: 'Two culprits: `compinit` runs without a cache and `nvm.sh` loads eagerly. I moved the aliases into `~/.config/zsh/aliases.zsh`. To make the new file readable I need to run a command outside the project directory.',
        },
      ],
      interactions: [perm1],
    }),
    task({
      id: 't7',
      project_id: 'p2',
      workdir: p('p2'),
      model: 'auto',
      // Near the point where the conversation compacts (the ring's mark).
      context: { used: 141_000, limit: 200_000 },
      name: '',
      title: '',
      state: 'working',
      // The provider compacts the conversation while the turn runs; an earlier compaction left its notice.
      compacting: true,
      // Compaction is a model call of the Thread's own, with the Thread's model.
      turn_activity: {
        todos: { known: false, touched: false, todos: [], counts: {} },
        phase: { kind: 'model', by: 'compaction', since: ago(0.3), model: 'claude-haiku-4.5', calls: 1 },
      },
      // t20's message waits here.
      queued: 1,
      queue: [
        {
          request_id: 'uam-peer-m9',
          text: 'Which terminals does the CPR probe treat as wide? I am writing the glyph section now.',
          queued_at: ago(0.5),
          from: {
            message: 'm9',
            from: 't20',
            from_name: 'Replay focus events on re-attach',
            from_project: 'unified-agent-manager',
          },
        },
      ],
      created_at: ago(0),
      updated_at: ago(0),
      items: [
        { id: 'n0', kind: 'notice', time: ago(0), text: 'Compacted the conversation · freed 41,210 tokens.' },
        {
          id: 'i1',
          kind: 'user',
          time: ago(0),
          text: 'Which of these aliases are never used? Check the zsh history file.\n\n```sh\nalias gs="git status"\nalias gl="git log --oneline"\nalias dcu="docker compose up"\nalias serve="python -m http.server"\n```',
        },
      ],
    }),
    task({
      id: 't8',
      project_id: 'p3',
      workdir: p('p3'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: 'Accessibility pass on the post template',
      title: '',
      state: 'working',
      // Four brands: two marks and +2.
      models_used: [
        { model: 'gpt-5-mini', ai_units: 6, requests: 11 },
        { model: 'claude-haiku-4.5', ai_units: 3, requests: 8 },
        { model: 'gemini-3-pro', ai_units: 1.8, requests: 3 },
        { model: 'deepseek-v3.2', ai_units: 0.4, requests: 2 },
      ],
      subagents_running: 3,
      // Three earlier turns changed the list (their records are in `turnTodos`); the fourth runs.
      turn_timings: [
        {
          id: 'tt-t8-1',
          user_item_id: 'h1',
          started_at: ago(45),
          ended_at: ago(40),
          state: 'completed',
          todo: { done: 1, total: 3, pending: 2, open: 2 },
        },
        {
          id: 'tt-t8-2',
          user_item_id: 'h2',
          started_at: ago(35),
          ended_at: ago(28),
          state: 'completed',
          todo: { done: 2, total: 6, blocked: 1, in_progress: 1, pending: 2, open: 3 },
        },
        {
          id: 'tt-t8-3',
          user_item_id: 'h3',
          started_at: ago(22),
          ended_at: ago(16),
          state: 'completed',
          todo: { total: 4, blocked: 1, in_progress: 2, pending: 1, open: 3 },
        },
        { id: 'tt-t8-4', user_item_id: 'i1', started_at: ago(12), state: 'working' },
      ],
      // The agents' todo list in all four stages: two subagents' rows in progress, one blocked, two to do. Its
      // rows wait on others: contrast and tokens on each other (a loop, contrast reopened twice), the linter on
      // axe-core and the survey. The main agent and one subagent wait on the model.
      turn_activity: {
        phase: { kind: 'model', since: ago(0.25), model: 'claude-haiku-4.5', calls: 2, subagents: 1 },
        todos: {
          known: true,
          touched: true,
          todos: [
            { id: 'plan', title: 'Split the audit into markup and contrast', status: 'done', changed_at: ago(11) },
            {
              id: 'alt',
              title: 'Survey templates for missing alt text and labels',
              status: 'in_progress',
              agent_id: 'a1',
              changed_at: ago(10),
              depends_on: ['plan'],
            },
            {
              id: 'headings',
              title: 'Fix the heading order',
              status: 'done',
              agent_id: 'a4',
              changed_at: ago(9),
              depends_on: ['plan'],
            },
            {
              id: 'contrast',
              title: 'Check contrast of the theme tokens',
              status: 'in_progress',
              agent_id: 'a2',
              changed_at: ago(1),
              depends_on: ['plan', 'tokens'],
              reopened: 2,
            },
            {
              id: 'tokens',
              title: 'Fix low-contrast tokens',
              status: 'done',
              changed_at: ago(2),
              depends_on: ['contrast'],
            },
            {
              id: 'install',
              title: 'Install axe-core',
              status: 'pending',
              note: 'Add axe-core as a dev dependency so the linter can run in this project.',
              created_at: ago(11.5),
            },
            {
              id: 'lint',
              title: 'Run the accessibility linter',
              status: 'blocked',
              note: 'axe-core is not installed in this project.',
              agent_id: 'a3',
              changed_at: ago(10),
              depends_on: ['install', 'alt'],
            },
            {
              id: 'summary',
              title: 'Summarise the fixes in the reply',
              status: 'pending',
              note: 'List each fix with its file, then what is still open.',
              created_at: ago(41),
              depends_on: ['alt', 'headings', 'contrast', 'lint'],
            },
          ],
          counts: { done: 3, total: 8, blocked: 1, in_progress: 2, pending: 2, open: 4 },
          now: 'contrast',
        },
      },
      created_at: ago(12),
      updated_at: ago(2),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(12),
          text: 'Audit templates/post.html for accessibility problems and fix what is safe to fix. Check contrast of the theme tokens too.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(11),
          text: 'Splitting this into two independent surveys so they can run in parallel: markup and contrast.\n\n1. **Split the audit into markup and contrast.** One subagent per survey.\n2. **Survey templates for missing alt text and labels.** The markup pass.\n3. **Check contrast of the theme tokens.** Against WCAG AA.\n4. **Run the accessibility linter.** Once axe-core is in.\n\n> [!QUESTION]\n> axe-core is not installed. How should I get it?\n>\n> - Add it as a dev dependency\n> - Run it with npx, no install\n> - Skip the linter\n\n> [!WARNING]\n> The contrast fixes change two theme tokens; check the dark theme after.',
        },
        tool('i3', 11, {
          name: 'task',
          title: 'Survey templates for missing alt text and labels',
          status: 'running',
          input: '{"description":"Survey templates for missing alt text and labels"}',
        }),
        tool('i4', 11, {
          name: 'task',
          title: 'Check contrast of the theme tokens',
          status: 'running',
          input: '{"description":"Check contrast of the theme tokens"}',
        }),
        tool('i5', 11, {
          name: 'task',
          title: 'Run the accessibility linter',
          status: 'failed',
          input: '{"description":"Run the accessibility linter"}',
          output: 'axe-core is not installed in this project.',
        }),
        tool('i6', 11, {
          name: 'task',
          title: 'Check the heading order',
          status: 'completed',
          input: '{"description":"Check the heading order"}',
          output:
            '## Heading order\n\n**The byline skips a level** in `templates/post.html`: it jumps from `h1` to `h3`. Demoted it to `h2`; [list.html](templates/list.html) nests correctly.\n\n- `templates/post.html`: 1 change\n- `templates/list.html`: no change',
        }),
      ],
      subagents: [a1, a2, a3, a4, a6],
      agentItems: {
        a4: [
          tool(
            'w1',
            11,
            {
              name: 'grep',
              title: 'Search "<h[1-6]" in templates',
              status: 'completed',
              output: 'templates/post.html:9\ntemplates/post.html:14\ntemplates/list.html:7',
            },
            'a4',
          ),
          tool(
            'w2',
            10,
            {
              name: 'edit',
              title: 'Edit templates/post.html',
              status: 'completed',
              output: '@@ -14,1 +14,1 @@\n-<h3 class="byline">\n+<h2 class="byline">',
            },
            'a4',
          ),
          {
            id: 'w3',
            kind: 'assistant',
            time: ago(9),
            agent_id: 'a4',
            text: 'The byline was an `h3` under an `h1`; it is an `h2` now. `list.html` nests correctly.',
          },
        ],
        a3: [
          tool(
            'v1',
            11,
            {
              name: 'bash',
              title: 'npx axe http://localhost:4000/post',
              status: 'failed',
              output: 'npm ERR! could not determine executable to run',
            },
            'a3',
          ),
          {
            id: 'v2',
            kind: 'assistant',
            time: ago(10),
            agent_id: 'a3',
            text: '`axe-core` is not installed and I was told not to add dependencies. Stopping here.',
          },
        ],
        a1: [
          {
            id: 's00',
            kind: 'user',
            time: ago(11),
            agent_id: 'a1',
            text: 'Check every template under `templates/` for images without alt text and form inputs without labels. Fix what is safe to fix, and list anything you are not sure about instead of changing it.',
          },
          {
            id: 's0',
            kind: 'reasoning',
            time: ago(10),
            agent_id: 'a1',
            text: 'Grep for `<img` first, then read each hit for a missing `alt`.',
          },
          tool(
            's1',
            10,
            {
              name: 'grep',
              title: 'Search "<img" in templates',
              status: 'completed',
              output: 'templates/post.html:13\ntemplates/list.html:22',
            },
            'a1',
          ),
          tool(
            's2',
            9,
            { name: 'view', title: 'Read templates/post.html', status: 'completed', output: '64 lines' },
            'a1',
          ),
          {
            id: 's3',
            kind: 'assistant',
            time: ago(8),
            agent_id: 'a1',
            text: 'The cover image has no `alt`. The list template uses a decorative image with an empty alt, which is fine. Fixing the cover.',
          },
          tool(
            's4',
            7,
            { name: 'edit', title: 'Edit templates/post.html', status: 'completed', output: TEMPLATE_DIFF },
            'a1',
          ),
          tool('s5', 2, { name: 'bash', title: 'npx html-validate templates/', status: 'running' }, 'a1'),
        ],
        a2: [
          tool(
            'u1',
            10,
            { name: 'view', title: 'Read assets/theme.css', status: 'completed', output: '41 lines' },
            'a2',
          ),
          {
            id: 'u2',
            kind: 'assistant',
            time: ago(6),
            agent_id: 'a2',
            text: '`--muted: #999` on white is 2.85:1, below AA for body text. Trying a warmer, darker value.',
          },
          tool('u3', 3, { name: 'bash', title: 'node scripts/contrast.mjs', status: 'running' }, 'a2'),
        ],
      },
    }),
    task({
      id: 't-chart',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'gpt-6-luna',
      name: "Chart this month's commits",
      title: '',
      state: 'completed',
      outcome: 'September had 113 commits, about 3.8 a day. The busiest days were the 20th (9) and the 13th (8).',
      artifacts: 2,
      created_at: ago(14),
      updated_at: ago(11),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(14),
          text: 'Chart commits per day this month, and lines of code per file type.',
        },
        tool('call-chart-1', 13, {
          name: 'uam_chart',
          title: 'Chart: Commits per day, September',
          status: 'completed',
          input: JSON.stringify({
            title: 'Commits per day, September',
            kind: 'line',
            x: 'day',
            y: ['commits'],
            format: 'csv',
            command: 'git log … | uniq -c',
          }),
          output: 'Charted "Commits per day, September" (line) for the owner from 30 rows.',
        }),
        tool('call-chart-2', 12, {
          name: 'uam_chart',
          title: 'Chart: Lines of code per file type',
          status: 'completed',
          input: JSON.stringify({
            title: 'Lines of code per file type',
            kind: 'bar',
            x: 'type',
            y: ['lines'],
            format: 'csv',
            command: 'git ls-files | …',
          }),
          output: 'Charted "Lines of code per file type" (bar) for the owner from 6 rows.',
        }),
        tool('call-chart-3', 12, {
          name: 'uam_chart',
          title: 'Chart: Changes per week, by area',
          status: 'completed',
          input: JSON.stringify({
            title: 'Changes per week, by area',
            kind: 'line',
            x: 'week',
            y: ['web', 'go', 'docs', 'tests'],
            format: 'csv',
          }),
          output: 'Charted "Changes per week, by area" (line) for the owner from 10 rows.',
        }),
        tool('call-chart-4', 12, {
          name: 'uam_chart',
          title: 'Chart: CI runs per week, with failures and retries',
          status: 'completed',
          input: JSON.stringify({
            title: 'CI runs per week, with failures and retries',
            kind: 'bar',
            x: 'week',
            y: ['runs', 'failed', 'retried'],
            format: 'csv',
          }),
          output: 'Charted "CI runs per week, with failures and retries" (bar) for the owner from 8 rows.',
        }),
        {
          id: 'i4',
          kind: 'assistant',
          time: ago(11),
          text: 'September had **113 commits**, about 3.8 a day. The busiest days were the 20th (9) and the 13th (8); weekends are mostly empty.\n\nGo is most of the code at 41k lines across 212 files; the web UI adds 28k in TSX and TS.',
        },
        // Diagrams: two flowcharts, a gantt and a state diagram.
        {
          id: 'd1',
          kind: 'user',
          time: ago(10),
          text: 'Now draw how a request reaches the model, and the release timeline.',
        },
        {
          id: 'd2',
          kind: 'assistant',
          time: ago(9),
          text: 'The request path, browser to model:\n\n```mermaid\nflowchart LR\n  A[Browser] -->|HTTPS| B[Sign-in proxy] --> C[uam web]\n  C --> D[(Session state)]\n  C -.-> E{Copilot CLI}\n```',
        },
        {
          id: 'd3',
          kind: 'assistant',
          time: ago(9),
          text: 'And the release timeline:\n\n```mermaid\ngantt\n  title Release\n  dateFormat YYYY-MM-DD\n  section Build\n  Web bundle :a1, 2026-10-01, 3d\n  Go binary :a2, after a1, 2d\n```',
        },
        {
          id: 'd3s',
          kind: 'assistant',
          time: ago(9),
          text: "A Thread's states:\n\n```mermaid\nstateDiagram-v2\n  [*] --> Working\n  Working --> NeedsAnswer: asks\n  NeedsAnswer --> Working: answered\n  Working --> Finished\n  Finished --> [*]\n```",
        },
        {
          id: 'd3e',
          kind: 'assistant',
          time: ago(9),
          text: 'What a Thread keeps:\n\n```mermaid\nerDiagram\n  PROJECT ||--o{ THREAD : holds\n  THREAD ||--o{ ITEM : records\n  THREAD {\n    string id PK\n    string project_id FK\n    string state\n  }\n```',
        },
        {
          id: 'd4',
          kind: 'assistant',
          time: ago(8),
          text: 'Here is the request flow with the state store.\n\n```mermaid\nflowchart LR\n  browser[Browser] -->|HTTPS| proxy[Sign-in proxy] --> web[uam web Go]\n  web -->|SDK stdio| cli[Copilot CLI] --> model[Model API]\n  web -->|reads| disk[Session state]\n  cli -->|writes| disk\n```',
        },
      ],
    }),
    task({
      id: 't9',
      project_id: 'p3',
      workdir: p('p3'),
      model: 'kimi-k3',
      name: 'Draft release notes',
      title: '',
      state: 'cancelled',
      stop_reason: 'credit_limit',
      execution: {
        known: true,
        mode: 'autopilot',
        objective: {
          id: 1,
          objective: 'Draft release notes for the last 12 commits.',
          status: 'paused',
          turn_count: 6,
          credits_used: 300,
          credit_limit: 300,
        },
      },
      created_at: ago(60 * 5 + 3),
      updated_at: ago(60 * 5),
      items: [
        { id: 'i1', kind: 'user', time: ago(60 * 5 + 3), text: 'Draft release notes for the last 12 commits.' },
        { id: 'i2', kind: 'assistant', time: ago(60 * 5 + 1), text: 'Reading the log…' },
        { id: 'i3', kind: 'notice', time: ago(60 * 5), text: 'Turn stopped.' },
      ],
    }),
    task({
      id: 't10',
      project_id: 'p3',
      workdir: p('p3'),
      model: 'gpt-5-mini',
      name: 'Bump dependencies',
      title: '',
      state: 'closed',
      created_at: ago(60 * 31),
      updated_at: ago(60 * 30),
      items: [
        { id: 'i1', kind: 'user', time: ago(60 * 31), text: 'Bump the dev dependencies and run the build.' },
        { id: 'i2', kind: 'assistant', time: ago(60 * 30), text: 'Bumped 6 packages; build passes.' },
      ],
    }),
    task({
      id: 't11',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: '',
      title: 'Explain the attach status bar design',
      state: 'closed',
      stage: 'settled',
      settled_at: ago(60 * 47),
      settled_by: 'auto',
      // Its Tools stay live while settled (DESIGN.md Composer).
      capabilities: { ...CAPS, usage: true },
      context: { used: 31_000, limit: 200_000 },
      created_at: ago(60 * 50),
      updated_at: ago(60 * 47),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(60 * 50),
          text: 'Explain why the attach status bar sits on a reserved row and never on codex.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(60 * 48),
          text: 'The bar takes one reserved terminal row so it never overwrites provider output. Codex and omp draw their own bottom line in cooked mode, so the bar is disabled for them; alt-screen providers keep it.',
        },
      ],
    }),
    task({
      id: 't12',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'auto',
      last_model: 'mai-code-1.1-flash',
      name: 'Pin GitHub Actions to Node 24',
      title: '',
      state: 'closed',
      stage: 'archived',
      settled_at: ago(60 * 24 * 2),
      archived_at: ago(60 * 24),
      created_at: ago(60 * 24 * 3),
      updated_at: ago(60 * 24),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(60 * 24 * 3),
          text: 'Move every workflow to the Node 24 action releases and keep the SHA pins.',
        },
        tool('i2', 60 * 24 * 3 - 5, {
          name: 'edit',
          title: 'Edit .github/workflows/ci.yml',
          status: 'completed',
          output: '@@ -30,2 +30,2 @@\n-        uses: actions/setup-node@v4\n+        uses: actions/setup-node@v5',
        }),
        {
          id: 'i3',
          kind: 'assistant',
          time: ago(60 * 24 * 3 - 20),
          text: 'Done. Seven workflows now pin the Node 24 releases; CI is green on the branch.',
        },
      ],
    }),
    task({
      id: 't13',
      project_id: 'p3',
      workdir: p('p3'),
      model: 'gpt-5-mini',
      name: '',
      title: 'Migrate the RSS template to Atom',
      state: 'closed',
      stage: 'archived',
      archived_at: ago(60 * 24 * 5),
      created_at: ago(60 * 24 * 6),
      updated_at: ago(60 * 24 * 5),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(60 * 24 * 6),
          text: 'Replace the RSS 2.0 feed template with Atom and keep the same URL.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(60 * 24 * 6 - 30),
          text: 'Switched `templates/feed.xml` to Atom 1.0. The URL is unchanged and the validator passes.',
        },
      ],
    }),
    // t14: long runs of thinking and tool calls between short messages, with a running tool,
    // a failed one, two answered questions and a permission still waiting; the activity rows fold these.
    task({
      id: 't14',
      project_id: 'p3',
      workdir: p('p3'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: '',
      title: 'Launch Sky Dodge and capture the page',
      state: 'awaiting_permission',
      pending: 1,
      created_at: ago(24),
      updated_at: ago(1),
      turn_timings: [
        {
          id: 'tt-1',
          user_item_id: 'i1',
          started_at: ago(24),
          ended_at: ago(15),
          state: 'completed',
          model: 'gpt-6-luna',
          input_tokens: 23400,
          output_tokens: 940,
          cache_read_tokens: 18000,
          calls: 2,
          nano_aiu: 29243500,
          premium_cost: 2,
          generation_ms: 18800,
        },
        {
          id: 'tt-2',
          user_item_id: 'u2',
          started_at: ago(14),
          ended_at: ago(13.5),
          state: 'completed',
          model: 'ollama/deepseek-v4.1-flash',
          input_tokens: 1600,
          output_tokens: 80,
          cache_read_tokens: 800,
          calls: 1,
          generation_ms: 2400,
        },
        {
          id: 'tt-3',
          user_item_id: 'u3',
          started_at: ago(12),
          state: 'working',
          input_tokens: 31200,
          output_tokens: 610,
          generation_ms: 9400,
        },
      ],
      items: (() => {
        let min = 24;
        const step = (m: number) => (min -= m);
        // Each item sits `gap` minutes after the one before it, so a thought lasts the next item's gap.
        const bash = (id: string, cmd: string, extra: Partial<ToolCall> = {}, gap = 0.2) =>
          tool(id, step(gap), {
            name: 'bash',
            title: cmd,
            status: 'completed',
            input: JSON.stringify({ command: cmd }),
            output: 'ok',
            ...extra,
          });
        const read = (id: string, path: string, gap = 0.05) =>
          tool(id, step(gap), {
            name: 'view',
            title: `Read ${path}`,
            status: 'completed',
            input: JSON.stringify({ path }),
            output: '40 lines',
          });
        const think = (id: string, text: string, gap = 0.01) => ({
          id,
          kind: 'reasoning' as const,
          time: ago(step(gap)),
          text,
        });
        const say = (id: string, text: string, gap = 0.1) => ({
          id,
          kind: 'assistant' as const,
          time: ago(step(gap)),
          text,
        });
        const ask = (id: string, question: string, choices: string[], output: string, gap = 0.1) =>
          tool(id, step(gap), {
            name: 'ask_user',
            title: 'Ask user',
            status: 'completed',
            input: JSON.stringify({ question, choices }),
            output,
          });
        return [
          {
            id: 'i1',
            kind: 'user' as const,
            time: ago(min),
            text: 'Launch Sky Dodge in the browser and save a screenshot of the game.',
          },
          think('r1', 'Find the game, start a static server, open it headless and capture the page.'),
          bash('c1', 'ls ~/projects/sky-dodge'),
          ask('q-port', 'Which port should the local server use?', ['8000', '8080'], 'User selected: 8000'),
          bash('c2', 'python3 -m http.server 8000 --directory ~/projects/sky-dodge &', {}, 0.01),
          ask(
            'q-shot',
            'Capture the whole page or only the viewport?',
            ['Whole page', 'Viewport only'],
            'User responded: Only the viewport, at 1280 by 800, so the game fills the frame',
          ),
          tool('c3', step(0.1), {
            name: 'web_fetch',
            title: 'Fetch http://localhost:8000',
            status: 'completed',
            input: '{"url":"http://localhost:8000"}',
            output: '<!doctype html>…',
          }),
          think('r2', 'The page came back; try a headless capture.'),
          say(
            'm1',
            'The browser needs `--no-sandbox` in this environment, and the earlier local server is no longer accepting connections. I will restart the server and capture the page.',
          ),
          bash('c4', 'pkill -f http.server; python3 -m http.server 8000 &'),
          bash('c5', 'chromium --headless --no-sandbox --screenshot=shot.png http://localhost:8000', {
            status: 'failed',
            output: 'chromium: cannot open display; ERR_CONNECTION_REFUSED',
          }),
          think('r3', 'Connection refused: the server was bound to another root. Check what it serves.'),
          bash('c6', 'curl -s http://localhost:8000 | head -20'),
          bash('c7', 'ss -ltnp | grep 8000'),
          read('c8', 'index.html'),
          read('c9', 'game.js'),
          // Two edits: the turn's "Changed 2 files" line; the first was allowed by yolo mode (its mark sits on the row).
          tool('c9b', step(0.05), {
            name: 'edit',
            title: 'Edit notes/sky-dodge.md',
            status: 'completed',
            input: '{"path":"notes/sky-dodge.md"}',
            output:
              '@@ -1,2 +1,4 @@\n # Sky Dodge\n+\n+The server root now serves Machine Monitor; open /sky-dodge/ directly.',
          }),
          tool('c9c', step(0.05), {
            name: 'write',
            title: 'Write notes/capture.sh',
            status: 'completed',
            input:
              '{"path":"notes/capture.sh","content":"chromium --headless --no-sandbox --screenshot=sky-dodge.png http://localhost:8000/sky-dodge/"}',
            output: 'Wrote 1 line',
          }),
          think('r4', 'The root is now a different app.'),
          think('r5', 'Open the Sky Dodge assets directly instead.'),
          think('r6', 'The screenshot path stays the same.'),
          say(
            'm2',
            'The server\'s root page is now a different app ("Machine Monitor"), so the first capture was not the game. I will open the existing Sky Dodge assets directly without changing the project\'s current `index.html`, then replace the screenshot with the right page.',
          ),
          tool('c10', step(0.05), {
            name: 'web_fetch',
            title: 'Fetch http://localhost:8000/sky-dodge/',
            status: 'completed',
            input: '{"url":"http://localhost:8000/sky-dodge/"}',
            output: '<!doctype html>…',
          }),
          think('r7', 'The assets load from the subfolder; capture that URL.'),
          bash(
            'c11',
            'chromium --headless --no-sandbox --screenshot=sky-dodge.png http://localhost:8000/sky-dodge/',
            {},
            0.05,
          ),
          // The capture, read back: a tool image, which stands in the answer while its call folds.
          {
            ...read('c12', 'sky-dodge.png'),
            images: [{ id: 'img-sky-dodge', mime: 'image/png', size: 20480, name: 'sky-dodge.png' }],
          },
          // The captured page declaration folds into activity and can hint inline file references.
          tool('c12b', step(0.05), {
            name: 'uam_show_file',
            title: 'Show sky-dodge/index.html',
            status: 'completed',
            input: JSON.stringify({
              path: `${p('p3')}/sky-dodge/index.html`,
              title: 'The captured page',
              type_hint: 'html',
            }),
            output: 'Declared the file for display.',
            declaration: {
              artifact_id: 'artifact-sky-dodge',
              path: `${p('p3')}/sky-dodge/index.html`,
              title: 'The captured page',
              type_hint: 'html',
            },
          }),
          say(
            'm3',
            "Launched Sky Dodge in the browser and saved a screenshot to `sky-dodge.png`.\n\nThe server's root page had changed to a different app, so I loaded Sky Dodge directly without altering the current `index.html`.",
          ),
          { id: 'u2', kind: 'user' as const, time: ago(step(1)), text: 'can you share inline image' },
          think(
            'r8',
            'Provide the markdown inline image path for the user, `![Sky Dodge](sky-dodge.png)`; no tools needed.',
          ),
          say('m4', 'Here it is: `![Sky Dodge screenshot](sky-dodge.png)`.', 0.4),
          { id: 'u3', kind: 'user' as const, time: ago(step(1.5)), text: 'I something stuck?' },
          think('r9', 'Nothing is stuck; the image may not render inline in this client.'),
          say(
            'm5',
            'No, nothing is stuck. The image may not have rendered inline in your client; try opening the screenshot. I will keep the game server up while you look.',
          ),
          think('r10', 'Keep the server running in the background and make the screenshot readable.'),
          bash('c13', 'python3 -m http.server 8000 --directory ~/projects/sky-dodge', {
            status: 'running',
            output: undefined,
          }),
          say(
            'm6',
            'The server is up. To make the screenshot readable from your home directory I need to run a command outside the project.',
          ),
          bash('c14', 'chmod 0644 ~/sky-dodge.png', { status: 'pending', output: undefined }),
        ];
      })(),
      interactions: [
        {
          id: 'perm-c9b',
          kind: 'permission',
          title: 'Write file',
          detail: 'notes/sky-dodge.md',
          state: 'answered',
          resolution: 'allowed (yolo)',
          time: ago(20),
          tool_call_id: 'c9b',
        },
        {
          id: 'perm-c14',
          kind: 'permission',
          title: 'Run shell command',
          detail: 'chmod 0644 ~/sky-dodge.png',
          state: 'pending',
          time: ago(1),
          tool_call_id: 'c14',
          options: [
            { id: 'once', label: 'Allow once' },
            {
              id: 'approve_session',
              label: 'Allow all chmod commands in this session',
              hint: 'Allows every chmod command without asking until this Copilot session ends.',
            },
            { id: 'deny', label: 'Deny', reject: true },
          ],
        },
      ],
    }),
    // t15: a compact Task with a long history. The mock service holds only its newest items; older
    // pages, and all of its subagent's, come "from Copilot's record" as archive pages (install.ts).
    task({
      id: 't15',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: 'Remove unused exports across packages',
      title: '',
      state: 'completed',
      // A model no brand matches counts in +N under its ID.
      models_used: [
        { model: 'claude-haiku-4.5', ai_units: 0.6, requests: 3 },
        { model: 'ollama/local-coder', requests: 12 },
      ],
      // Runs in its own worktree, with work saved nowhere else (the composer's strip).
      branch: 'uam/remove-unused-exports',
      worktree: {
        path: '/home/user/.uam/worktrees/unified-agent-manager/uam-remove-unused-exports',
        branch: 'uam/remove-unused-exports',
        base: 'main',
      },
      git_pending: { uncommitted: 2, unpushed: 3 },
      representation: 'compact-v1',
      detail_stream: true,
      created_at: ago(1900),
      updated_at: ago(1),
      items: [
        ...longHistory('h', 600),
        tool('h-audit', 2, {
          name: 'task',
          title: 'Audit the remaining packages',
          status: 'completed',
          input: '{"description":"Audit the remaining packages"}',
          output: 'Checked the remaining 75 packages; nothing else is unused.',
        }),
        {
          id: 'h-done',
          kind: 'assistant',
          time: ago(1),
          text: 'Every package is checked: 200 unused exports removed, the build and tests pass.\n\nChecks:\n\n- ✅ Build\n- ❌ `web` lint: 2 rules\n- ⚠️ Not checked on Windows\n- ✅ Unit tests\n\nFiles changed:\n\n- `packages/web/src/index.ts` (+0 −42)\n- `packages/core/src/util.ts` (+3 −88): kept `pick`\n- `package.json` (+1 −1)\n\nWhat moved:\n\n- **Bundle:** 412 KB → 371 KB\n- **Exports:** 1,204 → 1,004\n- **Node:** v22 → v24\n\nFindings:\n\n- **Low:** one test name still says `legacy`\n- **High:** `core` re-exports a removed type\n- **Medium:** two packages lost their README link\n\n| Package | Removed | Result |\n|---|---|---|\n| core | 88 | pass |\n| web | 42 | fail |\n| cli | 70 | pass |\n\n```sh\n$ pnpm -r build\n$ pnpm -r test\nTests: 1,982 passed\n$ pnpm -r lint\n```',
        },
        // Held shortened: "Show full message" reads the whole text from the item route.
        clipped(
          { id: 'h-paste', kind: 'user', time: ago(0.8), text: '' },
          `List every export you removed. The build log, for reference:\n\n${Array.from({ length: 1500 }, (_, n) => `build: pkg${(n % 150) + 1} compiled in ${(n % 9) + 1}ms`).join('\n\n')}`,
          600,
          wholeTexts,
        ),
        clipped({ id: 'h-list', kind: 'assistant', time: ago(0.5), text: '' }, removedExports(), 6000, wholeTexts),
      ],
      subagents: [a5],
      recordSubagents: oldAudits,
      agentItems: {
        a5: longHistory('g', 300, 'a5'),
        ...Object.fromEntries(oldAudits.map((s) => [s.id, longHistory(`o${s.id}`, 20, s.id)])),
      },
    }),
    // Questions with one question, answered from the composer: options, options with a recommended one, free text only.
    task({
      id: 't16',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: '',
      title: 'Retry the flaky redraw test',
      state: 'awaiting_answer',
      pending: 1,
      created_at: ago(30),
      updated_at: ago(3),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(30),
          text: 'The redraw test fails once in about twenty runs on CI. Add a retry so the suite stays green while I look for the cause.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(4),
          text: 'The failure is a timing race in `TestRedrawReplaysFocusEvents`. A retry hides it; how far should it go?',
        },
      ],
      interactions: [
        {
          id: 'q16',
          kind: 'question',
          title: 'How should the retry be bounded?',
          state: 'pending',
          time: ago(3),
          questions: [
            {
              text: 'Pick a bound for the retry, or describe one',
              choices: ['Retry once', 'Retry up to 3 times', 'Retry until the test deadline'],
              custom: true,
            },
          ],
        },
      ],
    }),
    task({
      id: 't17',
      project_id: 'p3',
      workdir: p('p3'),
      model: 'gpt-5-mini',
      last_model: 'gpt-5-mini',
      name: '',
      title: 'Set up the dependency lockfile',
      state: 'awaiting_answer',
      pending: 1,
      created_at: ago(12),
      updated_at: ago(2),
      items: [
        { id: 'i1', kind: 'user', time: ago(12), text: 'Add a lockfile and a CI step that installs from it.' },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(3),
          text: 'There is no lockfile and no package manager is pinned in `package.json`. I will use the one you name.',
        },
      ],
      interactions: [
        {
          id: 'q17',
          kind: 'question',
          title: 'Which package manager does this project use?',
          state: 'pending',
          time: ago(2),
          questions: [
            {
              text: 'Which package manager should the lockfile and CI use?',
              choices: ['pnpm (Recommended)', 'npm', 'yarn'],
              custom: true,
            },
          ],
        },
      ],
    }),
    task({
      id: 't18',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: '',
      title: 'Draft the release note for v0.12',
      state: 'awaiting_answer',
      pending: 1,
      created_at: ago(9),
      updated_at: ago(1),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(9),
          text: 'Draft the release note for v0.12 from the merged pull requests.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(2),
          text: 'Twelve pull requests merged since v0.11. Before I write the note I need the headline.',
        },
      ],
      interactions: [
        {
          id: 'q18',
          kind: 'question',
          title: 'What should the release note lead with?',
          state: 'pending',
          time: ago(1),
          questions: [{ text: 'Name the headline change for v0.12 in a sentence', custom: true }],
        },
      ],
    }),
    // A long question with many options: the composer's extension scrolls inside its cap.
    task({
      id: 't19',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: '',
      title: 'Cross-compile the release binaries',
      state: 'awaiting_answer',
      pending: 1,
      created_at: ago(40),
      updated_at: ago(2),
      items: [
        {
          id: 'i1',
          kind: 'user',
          time: ago(40),
          text: 'Build release binaries for every platform we support and attach them to the GitHub release.',
        },
        {
          id: 'i2',
          kind: 'assistant',
          time: ago(3),
          text: 'The release workflow builds `linux/amd64` only. Before I widen the matrix I need the platform list, since each one adds a CI job.',
        },
      ],
      interactions: [
        {
          id: 'q19',
          kind: 'question',
          title: 'Which platforms should the release build?',
          state: 'pending',
          time: ago(2),
          questions: [
            {
              header: 'Release matrix',
              text: 'Pick every platform the release should ship. Each one is a CI job of about four minutes, and a `darwin` target needs the signing step, which is **not** set up yet.\n\nNotes on the choices:\n\n- `linux/*` builds are static and need no runtime\n- `windows/arm64` has no tester on the team\n- `freebsd` and `openbsd` are best effort',
              choices: [
                'linux/amd64',
                'linux/arm64',
                'linux/armv7',
                'linux/riscv64',
                'darwin/amd64',
                'darwin/arm64',
                'windows/amd64',
                'windows/arm64',
                'freebsd/amd64',
                'freebsd/arm64',
                'openbsd/amd64',
                'netbsd/amd64',
              ],
              multiple: true,
              custom: true,
            },
          ],
        },
      ],
    }),
    // A finished turn with evidence: a passing test run, a piped vet run and claims the runs and edits do not all back (the finish card).
    task({
      id: 't20',
      project_id: 'p1',
      workdir: p('p1'),
      // On a branch of its own: it can ship.
      branch: 'uam/replay',
      ship_base: 'main',
      git_pending: { uncommitted: 1, unpushed: 2 },
      model: 'gpt-5-mini',
      last_model: 'gpt-5-mini',
      name: 'Replay focus events on re-attach',
      title: '',
      state: 'completed',
      unread: true,
      outcome: 'Replayed focus events after a re-attach; 3 files changed; tests pass',
      merge_request: { iid: 128, state: 'opened' },
      created_at: ago(70),
      updated_at: ago(42),
      // The turn's native change capture, as the service keeps it when the turn ends.
      turn_timings: [
        {
          id: 'tt-f1',
          user_item_id: 'f1',
          started_at: ago(70),
          ended_at: ago(42),
          state: 'completed',
          input_tokens: 48210,
          output_tokens: 1860,
          generation_ms: 41200,
          changes: { status: 'available', event_id: 'native-f1', files: 2, additions: 52, deletions: 3 },
        },
      ],
      items: [
        {
          id: 'f1',
          kind: 'user',
          time: ago(70),
          text: 'Focus events stop after a re-attach. Fix it, add a regression test, and document the replay order in docs/terminal.md.',
        },
        {
          id: 'f2',
          kind: 'reasoning',
          time: ago(69),
          ended_at: ago(68),
          text: '`Redraw` replays the private modes but not `?1004`. Add the replay after them and a test that re-attaches.',
        },
        tool('fq', 65, {
          name: 'ask_user',
          title: 'Ask user',
          status: 'completed',
          input: JSON.stringify({
            question: 'Where should the replay order be documented?',
            choices: ['docs/terminal.md', 'A comment in redraw.go'],
          }),
          output: 'User selected: docs/terminal.md',
        }),
        {
          ...tool('f3', 60, {
            name: 'edit',
            title: 'Edit internal/vterm/redraw.go',
            status: 'completed',
            path: `${p('p1')}/internal/vterm/redraw.go`,
            output: '+\tif err := v.replayFocusEvents(w); err != nil {',
            edit_event_id: 'edit-f3',
            file_edits: [
              {
                path: 'internal/vterm/redraw.go',
                kind: 'modified',
                additions: 12,
                deletions: 3,
                diff_status: 'available',
              },
            ],
          }),
          ended_at: ago(60),
        },
        {
          ...tool('f4', 55, {
            name: 'edit',
            title: 'Edit internal/vterm/redraw_test.go',
            status: 'completed',
            path: `${p('p1')}/internal/vterm/redraw_test.go`,
            output: '+func TestRedrawReplaysFocusEvents(t *testing.T) {',
            edit_event_id: 'edit-f4',
            file_edits: [
              {
                path: 'internal/vterm/redraw_test.go',
                kind: 'modified',
                additions: 40,
                deletions: 0,
                diff_status: 'available',
              },
            ],
          }),
          ended_at: ago(55),
        },
        {
          ...tool('f5', 50, {
            name: 'bash',
            status: 'completed',
            test_tool: 'go test',
            input: JSON.stringify({ command: 'go test ./internal/vterm/... -run Redraw' }),
            output:
              '=== RUN   TestRedrawReplaysModes\n--- PASS: TestRedrawReplaysModes (0.00s)\n=== RUN   TestRedrawReplaysFocusEvents\n--- PASS: TestRedrawReplaysFocusEvents (0.01s)\nok  \tgithub.com/example/uam/internal/vterm\t1.204s\n<shellId: 0 completed with exit code 0>',
          }),
          ended_at: new Date(Date.parse(ago(50)) + 1400).toISOString(),
        },
        {
          ...tool('f6', 46, {
            name: 'bash',
            status: 'completed',
            input: JSON.stringify({ command: 'go vet ./internal/vterm/... 2>&1 | tail -5' }),
            output: '\n<shellId: 1 completed with exit code 0>',
          }),
          ended_at: ago(46),
        },
        {
          ...tool('f8', 44, {
            name: 'bash',
            status: 'completed',
            input: JSON.stringify({ command: 'git push origin fix/replay-focus' }),
            output:
              'remote: View merge request for fix/replay-focus:\nremote:   https://gitlab.example.com/group/repo/-/merge_requests/42\n   1111111..2222222  fix/replay-focus -> fix/replay-focus\n<shellId: 2 completed with exit code 0>',
          }),
          ended_at: ago(43.8),
        },
        {
          ...tool('f9', 43, {
            name: 'bash',
            status: 'completed',
            input: JSON.stringify({ command: 'glab issue close 17' }),
            output: 'Closed issue #17\n<shellId: 3 completed with exit code 0>',
          }),
          ended_at: ago(42.9),
        },
        {
          id: 'f7',
          kind: 'assistant',
          time: ago(42.05),
          text: 'Fixed: `Redraw` now replays focus events after the private-mode replay, so a re-attached client gets them again.\n\n- `TestRedrawReplaysFocusEvents` covers it, and the vterm tests pass.\n- go vet is clean.\n- docs/terminal.md describes the new replay order.',
        },
      ],
    }),
  ];

  // A Task that called an MCP server's tracker_* tools: they show as ordinary tool rows.
  tasks.push(
    task({
      id: 't21',
      project_id: 'p1',
      workdir: p('p1'),
      model: 'claude-haiku-4.5',
      last_model: 'claude-haiku-4.5',
      name: 'Sign the release archives',
      title: '',
      state: 'completed',
      outcome: 'The release job signs every archive now. Next: upload the .sig files, then document the key.',
      created_at: ago(25),
      updated_at: ago(8),
      items: [
        {
          id: 'w1',
          kind: 'user',
          time: ago(25),
          text: 'Work on #25: sign the release archives in the release job and upload the signatures.',
        },
        tool('w2', 24, {
          name: 'tracker_get',
          title: 'Read card #25',
          status: 'completed',
          input: '{"card":"#25"}',
          output: '#25 Sign archives and publish signatures (doing)',
        }),
        {
          id: 'w3',
          kind: 'assistant',
          time: ago(23),
          text: 'Signing belongs to the *Sign release binaries* story, which waits for the release matrix: the archives it signs come from there. I will sign whatever the job builds today and pick up the new targets when they land.',
        },
        tool('w4', 22, {
          name: 'tracker_get',
          title: 'Read card #18',
          status: 'completed',
          input: '{"card":"#18"}',
          output: '#18 Release automation (doing)',
        }),
        tool('w5', 18, {
          name: 'edit',
          title: 'Edit .github/workflows/release.yml',
          status: 'completed',
          input: '{"path":".github/workflows/release.yml"}',
          output: '+      - run: cosign sign-blob --yes dist/*.tar.gz',
        }),
        tool('w6', 12, {
          name: 'tracker_checklist',
          title: 'Tick "Sign in the release job"',
          status: 'completed',
          input: '{"card":"#25","item":0,"done":true}',
          output: 'ticked',
        }),
        tool('w8', 9, {
          name: 'tracker_get',
          title: 'Read card #26',
          status: 'completed',
          input: '{"card":"#26"}',
          output: '#26 Verify signatures in the install script (planned)',
        }),
        {
          id: 'w7',
          kind: 'assistant',
          time: ago(8),
          text: 'The release job signs every archive now. Next: upload the `.sig` files, then document the key. #26 (verifying signatures in the install script) waits on the checksums in #31.',
        },
      ],
    }),
  );

  // t22: subagents at scale. Three replies spawned 12, 22 and 7 audits (one per package); the first
  // reply's first audit runs again in the third, and four run while the turn has ended.
  tasks.push(
    (() => {
      const items: Item[] = [];
      const subagents: Subagent[] = [];
      const agentItems: Record<string, Item[]> = {};
      const audit = (
        n: number,
        min: number,
        pkg: string,
        status: Subagent['status'],
        extra: Partial<Subagent> = {},
      ) => {
        const id = `sa${n}`,
          call = `sc${n}`;
        items.push(
          tool(call, min, {
            name: 'task',
            title: `Audit package ${pkg}`,
            status: status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'completed',
            input: JSON.stringify({ description: `Audit package ${pkg}` }),
            output:
              status === 'failed'
                ? extra.error
                : status === 'running'
                  ? undefined
                  : `${pkg}: ${n % 4} exports without callers.`,
          }),
        );
        subagents.push({
          id,
          parent_tool_call_id: call,
          name: `Audit package ${pkg}`,
          description: `List the exported symbols of ${pkg} that nothing calls.`,
          status,
          started_at: ago(min),
          ...(status === 'running' ? {} : { ended_at: ago(min - 1 - (n % 3)) }),
          model: n % 2 ? 'gpt-5-mini' : 'claude-haiku-4.5',
          effort: 'low',
          tokens: 8_000 + ((n * 37_919) % 400_000),
          tool_calls: 3 + (n % 17),
          ...(status === 'completed' || status === 'idle'
            ? { result_summary: `${pkg}: ${n % 4} exports without callers.` }
            : {}),
          ...extra,
        });
        agentItems[id] = [
          tool(
            `${id}-g`,
            min - 0.5,
            { name: 'grep', title: `Search "export" in ${pkg}`, status: 'completed', output: `${(n % 5) + 2} matches` },
            id,
          ),
          {
            id: `${id}-m`,
            kind: 'assistant',
            time: ago(min - 1),
            agent_id: id,
            text: status === 'running' ? `Reading ${pkg} for callers…` : `${pkg}: ${n % 4} exports without callers.`,
          },
        ];
      };
      const say = (id: string, min: number, text: string, kind: Item['kind'] = 'assistant') =>
        items.push({ id, kind, time: ago(min), text });
      const internal = [
        'store',
        'web',
        'web/items',
        'web/archive',
        'adapter',
        'adapter/copilot',
        'vterm',
        'config',
        'ids',
        'logging',
        'routines',
        'charts',
      ];
      say(
        'd1',
        60,
        'Audit every Go and TS package for exported symbols with no callers. One subagent per package.',
        'user',
      );
      say('d2', 59.5, 'Pilot on internal/ first: 12 packages, one audit each.');
      internal.forEach((pkg, i) => audit(i + 1, 59, `internal/${pkg}`, 'completed'));
      say('d3', 50, 'Pilot on internal/: 12 packages, 19 dead exports. Want me to run the rest?');
      say('d4', 40, 'Yes, run the rest.', 'user');
      for (let i = 0; i < 22; i++) {
        const n = 13 + i;
        if (i === 4 || i === 15)
          audit(n, 39, `cmd/tool${i}`, 'failed', {
            error: i === 4 ? 'go vet: undefined: pageCursor' : 'context deadline exceeded',
          });
        else audit(n, 39, `cmd/tool${i}`, i === 9 ? 'idle' : 'completed');
      }
      say('d5', 30, '20 packages audited, 2 failed on build errors. Listed them below.');
      say('d6', 10, 'Retry the failed ones and do web/ too.', 'user');
      say('d7', 9.5, 'Retrying the two failed audits and starting web/.');
      audit(35, 9, 'cmd/tool4', 'running', { preview: 'go vet ./cmd/tool4 · step 3' });
      audit(36, 9, 'cmd/tool15', 'failed', { error: 'context deadline exceeded again' });
      audit(37, 9, 'web/src/lib', 'running', { preview: 'Reading transcript.ts · step 4' });
      audit(38, 9, 'web/src/components', 'running', { preview: 'grep -rn "trimSubagents" · step 9' });
      audit(39, 9, 'web/src/mock', 'completed');
      audit(40, 9, 'web/src/hooks', 'completed');
      audit(41, 9, 'web/tests', 'cancelled');
      // The first pilot audit, asked again: it keeps its first call and runs now, its third run
      // (a follow-up from the person during the second reply, then the agent resuming it).
      subagents[0] = {
        ...subagents[0],
        status: 'running',
        started_at: ago(5),
        ended_at: undefined,
        result_summary: undefined,
        preview: 'Re-checking internal/store after the fix',
        runs: [
          { started_at: ago(59), ended_at: ago(57), status: 'completed', trigger: 'spawn' },
          { started_at: ago(35), ended_at: ago(33), status: 'completed', trigger: 'user' },
          { started_at: ago(5), status: 'running', trigger: 'agent' },
        ],
      };
      agentItems.sa1.push(
        {
          id: 'sa1-u2',
          kind: 'user',
          time: ago(35),
          agent_id: 'sa1',
          text: 'Also check the test helpers in internal/store.',
        },
        {
          id: 'sa1-m2',
          kind: 'assistant',
          time: ago(33),
          agent_id: 'sa1',
          text: 'internal/store test helpers: 1 export without callers.',
        },
        tool(
          'sa1-g3',
          4.5,
          {
            name: 'grep',
            title: 'Search "export" in internal/store',
            input: JSON.stringify({ pattern: 'export', path: 'internal/store' }),
            status: 'completed',
            output: '3 matches',
          },
          'sa1',
        ),
      );
      return task({
        id: 't22',
        project_id: 'p1',
        workdir: p('p1'),
        model: 'claude-haiku-4.5',
        last_model: 'claude-haiku-4.5',
        name: 'Audit every package for dead exports',
        title: '',
        state: 'completed',
        subagents_running: 4,
        // The turn has ended; three of the audits still running wait on the model.
        turn_activity: {
          todos: { known: false, touched: false, todos: [], counts: {} },
          phase: {
            kind: 'model',
            by: 'subagent',
            since: ago(0.4),
            model: 'gpt-5-mini',
            detail: 'List the exported symbols of web/src/lib that nothing calls.',
            calls: 3,
            subagents: 3,
          },
        },
        created_at: ago(60),
        updated_at: ago(5),
        items,
        subagents,
        agentItems,
        turn_timings: [
          {
            id: 'tt-d1',
            user_item_id: 'd1',
            started_at: ago(60),
            ended_at: ago(50),
            state: 'completed',
            input_tokens: 52_000,
            output_tokens: 2_400,
            generation_ms: 48_000,
          },
          {
            id: 'tt-d4',
            user_item_id: 'd4',
            started_at: ago(40),
            ended_at: ago(30),
            state: 'completed',
            input_tokens: 61_000,
            output_tokens: 2_900,
            generation_ms: 52_000,
          },
          {
            id: 'tt-d6',
            user_item_id: 'd6',
            started_at: ago(10),
            ended_at: ago(8),
            state: 'completed',
            input_tokens: 64_000,
            output_tokens: 1_100,
            generation_ms: 21_000,
          },
        ],
      });
    })(),
  );

  const changes: Record<string, MockChange[]> = {
    p1: [
      {
        path: 'internal/vterm/redraw.go',
        status: 'modified',
        additions: 3,
        deletions: 0,
        patch: EDIT_DIFF,
        by: ['t1', 't20'],
        turn: ['t20'],
      },
      {
        path: '.github/workflows/ci.yml',
        status: 'modified',
        additions: 2,
        deletions: 1,
        by: ['t1'],
        turn: ['t1'],
        committed: 'partly',
        patch: `--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -14,4 +14,5 @@ jobs:
       - uses: actions/setup-go@v5
         with:
-          go-version: '1.26'
+          go-version: '1.26.6'
+      - run: go test -race ./internal/vterm/...
       - run: make test`,
      },
      {
        path: 'internal/vterm/redraw_test.go',
        status: 'modified',
        additions: 12,
        deletions: 0,
        by: ['t1', 't20'],
        turn: ['t1', 't20'],
        committed: 'committed',
        patch: `--- a/internal/vterm/redraw_test.go
+++ b/internal/vterm/redraw_test.go
@@ -88,2 +88,14 @@ func TestRedrawReplaysPrivateModes(t *testing.T) {
 	}
 }
+
+func TestRedrawReplaysFocusEvents(t *testing.T) {
+	v := New(80, 24)
+	v.Write([]byte("\\x1b[?1004h"))
+	var out bytes.Buffer
+	if err := v.Redraw(&out); err != nil {
+		t.Fatal(err)
+	}
+	if !bytes.Contains(out.Bytes(), []byte("\\x1b[?1004h")) {
+		t.Fatalf("focus events not replayed: %q", out.String())
+	}
+}`,
      },
      {
        path: 'docs/terminal.md',
        status: 'added',
        additions: 3,
        deletions: 0,
        patch: `--- /dev/null
+++ b/docs/terminal.md
@@ -0,0 +1,3 @@
+# Terminal adaptation
+
+Redraw replays every reset the attach client sends on detach.`,
      },
    ],
    p2: [
      {
        path: '.zshrc',
        status: 'modified',
        additions: 1,
        deletions: 3,
        patch: `--- a/.zshrc
+++ b/.zshrc
@@ -20,3 +20,1 @@
-alias gs='git status'
-alias gd='git diff'
-alias gl='git log --oneline'
+source ~/.config/zsh/aliases.zsh`,
      },
    ],
    p3: [
      { path: 'templates/post.html', status: 'modified', additions: 1, deletions: 1, patch: TEMPLATE_DIFF, by: ['t8'] },
      {
        path: 'assets/theme.css',
        status: 'modified',
        additions: 1,
        deletions: 1,
        by: ['t8'],
        turn: ['t8'],
        patch: `--- a/assets/theme.css
+++ b/assets/theme.css
@@ -3,3 +3,3 @@
 :root {
-  --muted: #999;
+  --muted: #6b6560;
 }`,
      },
    ],
  };

  const commands: Command[] = [
    { name: 'init', description: 'Create a copilot-instructions.md for this project', kind: 'command', input_hint: '' },
    {
      name: 'review',
      description: 'Review the uncommitted changes and report problems',
      kind: 'command',
      input_hint: '',
    },
    {
      name: 'autopilot',
      description: 'Keep working between turns until the thread is done',
      kind: 'command',
      input_hint: '[on|off]',
      aliases: ['goal'],
      allow_during_turn: true,
    },
    {
      name: 'allow-all',
      description: 'Allow eligible permission requests without asking',
      kind: 'command',
      input_hint: '[on|off]',
      aliases: ['yolo'],
      allow_during_turn: true,
    },
    { name: 'context', description: 'Show context window token usage', kind: 'command', input_hint: '' },
    {
      name: 'compact',
      description: 'Summarize conversation history to reduce context',
      kind: 'command',
      input_hint: '',
    },
    {
      name: 'share',
      description: 'Share the session to a file or gist',
      kind: 'command',
      input_hint: '',
      disabled_reason: 'Publishing and remote sessions are not supported by the web client',
    },
    {
      name: 'commit',
      description: 'Write a conventional commit for the staged changes',
      kind: 'skill',
      input_hint: '[scope]',
    },
    {
      name: 'release-notes',
      description: 'Draft release notes from recent commits',
      kind: 'skill',
      input_hint: '<range>',
    },
    {
      name: 'diagnosing-bugs',
      description: 'Reproduce, isolate and fix a bug from its symptom',
      kind: 'skill',
      input_hint: '<symptom>',
    },
    { name: 'tdd', description: 'Build the next change test-first', kind: 'skill', input_hint: '' },
  ];

  // p2 (dotfiles) has no entry: it is not a Git tree, so `@` explains itself there.
  const files: Record<string, string[]> = {
    p1: [
      '.github/workflows/ci.yml',
      'Makefile',
      'go.mod',
      'cmd/uam/main.go',
      'cmd/doctor.go',
      'internal/vterm/redraw.go',
      'internal/vterm/redraw_test.go',
      'internal/vterm/modes.go',
      'internal/web/server.go',
      'docs/web.md',
      'docs/terminal.md',
      'docs/adr/0004-web-interface.md',
      'web/src/App.tsx',
      'web/src/components/Composer.tsx',
    ],
    p3: [
      'templates/post.html',
      'templates/list.html',
      'templates/feed.xml',
      'assets/theme.css',
      'content/posts/hello.md',
      'scripts/contrast.mjs',
    ],
  };

  const prev = (conversation_id: string, title: string, min: number, in_use = false): PreviousSession => ({
    provider: 'copilot',
    conversation_id,
    title,
    created_at: ago(min + 20),
    updated_at: ago(min),
    in_use,
  });
  const previous: Record<string, PreviousSession[]> = {
    p1: [
      prev('conv-t3', 'Doctor: add terminal line', 42),
      prev('cli-p1-1', 'Explain the vterm replay order', 60 * 3),
      prev('cli-p1-2', 'Why does golangci-lint ignore the build tag?', 60 * 9),
      prev('cli-p1-3', 'Rename the tmux package', 60 * 30, true),
      // `-broken`: the mock refuses to import it, so a failure in "Import all" can be seen.
      prev('cli-p1-broken', 'Sketch the web attach flow', 60 * 50),
      prev('cli-p1-5', 'Doctor: colour probe timing', 60 * 70),
      prev('cli-p1-6', 'Split the attach status bar', 60 * 90),
    ],
    p2: [prev('cli-p2-1', 'Trim the zsh prompt', 60 * 24 * 3)],
    p3: [prev('cli-p3-1', 'Feed validator errors', 60 * 24), prev('cli-p3-2', 'Dark cover images', 60 * 26)],
  };

  // Each Task's own changes, totalled as the service sends them (SessionSummary.diff).
  for (const t of tasks) {
    const mine = (changes[t.project_id] ?? []).filter((f) => f.by?.includes(t.id));
    if (mine.length)
      t.diff = {
        files: mine.length,
        additions: mine.reduce((n, f) => n + f.additions, 0),
        deletions: mine.reduce((n, f) => n + f.deletions, 0),
      };
  }
  // The repository's unsaved git work, shared by its Tasks (SessionSummary.git_pending): p1's changed files and the commit mock/git.ts has it ahead by.
  for (const t of tasks)
    if (t.project_id === 'p1' && !t.worktree && !t.git_pending)
      t.git_pending = { uncommitted: changes.p1.length, unpushed: 1 };

  return {
    meta,
    projects,
    previous,
    secrets: [
      { id: 'saved-1', name: 'npm @acme', project_id: 'p1', until: ago(-21 * 60), quiet_until: ago(-40) },
      {
        id: 'saved-2',
        name: "git: Password for 'https://dev@git.example.org'",
        project_id: 'p2',
        until: ago(-3 * 60),
      },
    ],
    settings: {
      send_default: 'steer',
      allow_all_launch: true,
      // On here, unlike the service, so the Task header shows Terminal.
      // On here, unlike the service, so a Thread's menu shows its execution modes.
      autopilot: true,
      // The setting names a model with effort and a long context, so the Settings section and a draft show them resolved.
      task_defaults: {
        provider: 'copilot',
        model: 'claude-haiku-4.5',
        effort: 'high',
        context_size: 'long_context',
        mode: 'safe',
      },
      custom_models: [
        {
          name: 'openrouter',
          display_name: 'Qwen3 Coder',
          base_url: 'https://openrouter.ai/api/v1',
          model_id: 'qwen/qwen3-coder',
          api_key_env: 'UAM_BYOM_OPENROUTER',
          key_present: false,
        },
      ],
    },
    tasks,
    changes,
    commands,
    files,
    wholeTexts,
    // t3's turn, in all four stages: one row blocked, one cut short in progress, one left for later, a subagent's row done.
    turnTodos: {
      'tt-t3': {
        timing_id: 'tt-t3',
        ended_at: ago(42),
        counts: { done: 3, total: 6, blocked: 1, in_progress: 1, pending: 1, open: 2 },
        todos: [
          {
            id: 'win',
            title: 'Check the line on Windows Terminal',
            status: 'blocked',
            note: 'No Windows machine is reachable from this session.',
            changed_at: ago(43),
          },
          { id: 'mac', title: 'Check the line in macOS Terminal', status: 'in_progress', changed_at: ago(44) },
          { id: 'docs', title: 'Mention the line in docs/doctor.md', status: 'pending' },
          { id: 'test', title: 'Test the new doctor line', status: 'done', changed_at: ago(50) },
          { id: 'edit', title: 'Print the terminal and glyph set in uam doctor', status: 'done', changed_at: ago(55) },
          {
            id: 'probe',
            title: 'Find where the terminal probe is exposed',
            status: 'done',
            agent_id: 'a1',
            agent: 'explore',
            changed_at: ago(57),
          },
        ],
      },
      // t8's three turns: the first wrote the list, the second blocked one row, finished two (one the agents later removed) and started one, the third started another.
      'tt-t8-1': {
        timing_id: 'tt-t8-1',
        prompt: 'Plan the accessibility pass',
        ended_at: ago(40),
        intent: 'Planning the audit',
        counts: { done: 1, total: 3, pending: 2, open: 2 },
        todos: [
          {
            id: 'alt',
            title: 'Survey templates for missing alt text and labels',
            status: 'pending',
            changed_at: ago(42),
          },
          { id: 'summary', title: 'Summarise the fixes in the reply', status: 'pending', changed_at: ago(42) },
          { id: 'plan', title: 'Split the audit into markup and contrast', status: 'done', changed_at: ago(41) },
        ],
      },
      'tt-t8-2': {
        timing_id: 'tt-t8-2',
        prompt: 'Go on with the contrast of the theme tokens',
        ended_at: ago(28),
        intent: 'Fixing the markup',
        counts: { done: 2, total: 6, blocked: 1, in_progress: 1, pending: 2, open: 3 },
        todos: [
          {
            id: 'lint',
            title: 'Run the accessibility linter',
            status: 'blocked',
            note: 'axe-core is not installed in this project.',
            agent_id: 'a3',
            agent: 'Run the accessibility linter',
            changed_at: ago(30),
          },
          {
            id: 'alt',
            title: 'Survey templates for missing alt text and labels',
            status: 'in_progress',
            agent_id: 'a1',
            agent: 'Survey templates for missing alt text and labels',
            changed_at: ago(31),
          },
          { id: 'contrast', title: 'Check contrast of the theme tokens', status: 'pending', changed_at: ago(32) },
          { id: 'summary', title: 'Summarise the fixes in the reply', status: 'pending', changed_at: ago(42) },
          {
            id: 'headings',
            title: 'Fix the heading order',
            status: 'done',
            agent_id: 'a4',
            agent: 'Check the heading order',
            changed_at: ago(29),
          },
          { id: 'rerun', title: 'Re-run the linter once axe-core is installed', status: 'done', changed_at: ago(30) },
        ],
      },
      'tt-t8-3': {
        timing_id: 'tt-t8-3',
        prompt: 'Check the headings, then run the linter',
        ended_at: ago(16),
        intent: 'Checking the contrast',
        counts: { total: 4, blocked: 1, in_progress: 2, pending: 1, open: 3 },
        todos: [
          {
            id: 'lint',
            title: 'Run the accessibility linter',
            status: 'blocked',
            note: 'axe-core is not installed in this project.',
            agent_id: 'a3',
            agent: 'Run the accessibility linter',
            changed_at: ago(30),
          },
          {
            id: 'alt',
            title: 'Survey templates for missing alt text and labels',
            status: 'in_progress',
            agent_id: 'a1',
            agent: 'Survey templates for missing alt text and labels',
            changed_at: ago(31),
          },
          {
            id: 'contrast',
            title: 'Check contrast of the theme tokens',
            status: 'in_progress',
            agent_id: 'a2',
            agent: 'Check contrast of the theme tokens',
            changed_at: ago(17),
          },
          { id: 'summary', title: 'Summarise the fixes in the reply', status: 'pending', changed_at: ago(42) },
        ],
      },
    },
  };
}
