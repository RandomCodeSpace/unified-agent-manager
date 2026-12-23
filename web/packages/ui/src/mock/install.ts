// Development-only in-browser fake of the `uam web` service, loaded by main.tsx
// when the page is opened with `?mock` under `vite dev`. It replaces window.fetch
// for `/api/*` and window.EventSource, and plays scripted continuations so the
// workspace feels alive. Not part of the production bundle.

import {
  PICKED_BADGE_COLORS,
  DEFAULT_BRANCH_PREFIX,
  DEFAULT_COMMIT_PROMPT,
  DEFAULT_MR_PROMPT,
  DEFAULT_SDD_FIRST,
  LIVE,
  type Aside,
  type Ask,
  type Attachment,
  type CustomModel,
  type GitLabAuthSource,
  type GitLabHostPatch,
  type Badge,
  type Interaction,
  type Item,
  type ModelCalls,
  type Project,
  type QueuedPrompt,
  type SddFirstField,
  type SessionDetail,
  type SessionSummary,
  type Settings,
  type Subagent,
  type SubagentStatus,
  type Submission,
  type TaskDefaults,
} from '../api';
import { itemCursor } from '../lib/historyWindow';
import { gitMock } from './git';
import { worktreesMock } from './worktrees';
import {
  MOCK_PROJECT_STEP_AGENTS,
  MOCK_STEP_AGENTS,
  agentsScenarioMessage,
  mockStepTurn,
  orgSettings,
  specMock,
} from './spec';
import { extensionsMock } from './spec-extensions';
import { specsRepoMock } from './specs-repo';
import { FIRST_KEY, specToolEnabled } from '../lib/spec';
import { chartMock } from './charts';
import { surfaceMock } from './surfaces';
import { routinesMock } from './routines';
import { accountMock } from './account';
import { cliMock } from './cli';
import { serviceMock } from './service';
import { backupsMock } from './backups';
import { mockHealth, mockReport } from './health';
import { mcpMock } from './mcp';
import { terminalMock } from './terminal';
import { assistMock } from './assist';
import {
  budgetTasks,
  secretTask,
  manyTasks,
  perfTask,
  seed,
  specAutoTasks,
  type MockState,
  type MockTask,
} from './data';
import { seedAsides } from './asides';
import { seedUtility, utilityLog } from './utility';
import { cleanPath } from '../lib/folders';
import { tokenPriceFixture, tokenUsageFixture } from './token-usage';

/** The SDD first-step texts' Settings keys. */
const FIRST_KEYS = Object.values(FIRST_KEY);

/** The Project agents every mock Project offers a Task. */
const MOCK_AGENTS = [
  {
    id: 'reviewer',
    name: 'reviewer',
    display_name: 'Reviewer',
    description: 'Reviews a change before it is committed',
    source: 'project',
  },
  { id: 'docs-writer', name: 'docs-writer', display_name: 'Docs writer', source: 'user' },
];

const MOCK_SKILLS = [
  { name: 'code-review', description: 'Review a diff for bugs and missed cases.' },
  { name: 'research', description: 'Answer a question from primary sources.' },
  { name: 'tdd', description: 'Build features test first.' },
];

type Json = Record<string, unknown>;

/** The service's history page size, and how many of its newest items a compact Task's main transcript keeps in memory; subagents keep none (read on open). */
const PAGE = 50;
const BRANCH_PREFIX_RULE =
  "branch_prefix must be at most 40 characters of letters, digits, '.', '_', '-' and '/', with no segment starting with '.' or '-' or ending in .lock, and no ..";

/** The server's branch prefix check (cleanBranchPrefix): the prefix trimmed, with a `/` added unless it ends in `/` or `-`; null when refused. */
function cleanBranchPrefix(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const prefix = /[/-]$/.test(trimmed) ? trimmed : `${trimmed}/`;
  const segments = prefix.split('/');
  const ok = segments.every(
    (seg, i) =>
      (i === segments.length - 1 && seg === '') ||
      (/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(seg) && (i === segments.length - 1 || !seg.endsWith('.lock'))),
  );
  return ok && prefix.length <= 40 && !prefix.includes('..') ? prefix : null;
}

const MAX_TRUSTED_DOMAINS = 50;
const TRUSTED_SCHEMES = new Set(['http', 'https', 'ws', 'wss', 'ftp', 'file', 'data', 'blob', 'javascript', 'mailto']);

function safeMockErrorEntry(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    const isCtrl = code < 0x20 || code === 0x7f;
    if (isCtrl) {
      if (ch === '\t' || ch === '\n' || ch === '\r') out += ' ';
      continue;
    }
    if (out.length >= 120) return `${out}...`;
    out += ch;
  }
  return out || s;
}

function hasNonSpaceControl(s: string): boolean {
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code < 0x20 || code === 0x7f) && !/\s/.test(ch)) return true;
  }
  return false;
}

function cleanMockTrustedDomain(raw: string): { value?: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: 'Enter a host name, for example x.com.' };
  const shown = safeMockErrorEntry(trimmed);
  const s = trimmed.toLowerCase();
  if (hasNonSpaceControl(s))
    return { error: `"${shown}" is not a valid host name. Enter a host name or IPv4 address, for example x.com.` };
  const colonIdx = s.indexOf(':');
  const hasScheme =
    s.includes('://') ||
    /[/?#]/.test(s) ||
    (colonIdx > 0 && !/^\d+$/.test(s.slice(colonIdx + 1)) && TRUSTED_SCHEMES.has(s.slice(0, colonIdx)));
  if (hasScheme)
    return {
      error: `"${shown}" is not a host name. Enter the host name only, for example x.com. Leave out https:// and the path.`,
    };
  if (/\s/.test(s)) return { error: `"${shown}" contains whitespace. Enter one host name, for example x.com.` };
  const wildcard = s.startsWith('*.');
  const rest = wildcard ? s.slice(2) : s;
  if (!rest || rest.includes('*'))
    return {
      error: `"${shown}" is not a valid host name. Use * only as a leading *. prefix, for example *.example.com.`,
    };
  let host = rest;
  const portColon = rest.indexOf(':');
  if (portColon !== -1) {
    const after = rest.slice(portColon + 1);
    if (rest.startsWith('[') || after.includes(':') || portColon === 0)
      return { error: `"${shown}" is not a valid host name. Enter a host name or IPv4 address, for example x.com.` };
    const port = /^[1-9]\d{0,4}$/.test(after) ? Number(after) : 0;
    if (port < 1 || port > 65535)
      return { error: `"${shown}" has an invalid port. Use a port number from 1 to 65535.` };
    host = rest.slice(0, portColon);
  }
  if (!host || host.length > 253)
    return { error: `"${shown}" is not a valid host name. Enter a host name or IPv4 address, for example x.com.` };
  const labels = host.split('.');
  if (/^\d+$/.test(labels[labels.length - 1] ?? '')) {
    const validIPv4 =
      labels.length === 4 && labels.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
    if (!validIPv4)
      return { error: `"${shown}" is not a valid host name. Enter a host name or IPv4 address, for example x.com.` };
    if (wildcard) return { error: `"${shown}" is not valid. Wildcards apply to host names, not IP addresses.` };
    return { value: s };
  }
  if (!labels.every((l) => l.length >= 1 && l.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l)))
    return { error: `"${shown}" is not a valid host name. Enter a host name or IPv4 address, for example x.com.` };
  return { value: s };
}

/** The server's trusted_domains check (store.CleanTrustedDomains). */
function cleanMockTrustedDomains(domains: string[]): { value: string[]; error?: string } {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of domains) {
    const res = cleanMockTrustedDomain(raw);
    if (res.error || !res.value) return { value: [], error: res.error };
    if (seen.has(res.value)) continue;
    seen.add(res.value);
    out.push(res.value);
    if (out.length > MAX_TRUSTED_DOMAINS)
      return { value: [], error: `At most ${MAX_TRUSTED_DOMAINS} trusted domains can be saved.` };
  }
  return { value: out };
}
const HELD = 200;
/** Archive cursors are `a.` and the item cursor, as on the service. */
const ARCHIVE_CURSOR = 'a.';

function decodeCursor(cursor: string): string {
  const raw = cursor.startsWith(ARCHIVE_CURSOR) ? cursor.slice(ARCHIVE_CURSOR.length) : cursor;
  return new TextDecoder().decode(
    Uint8Array.from(atob(raw.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)),
  );
}

const THINKING =
  'The user wants a small, safe change. I should check the existing tests first, then edit the one function involved and run the package tests rather than the whole suite.';

const LONG_THINKING = `The history file is at ~/.zsh_history and uses the extended format, so each line starts with a timestamp.

I need the alias names from .zshrc, then count how often each appears as the first word of a command. Aliases that never appear are the unused ones.

A plain grep per alias would be quadratic on a large history; better to build one awk pass that tallies first words, then join against the alias list.`;

const ALIAS_ANSWER = `Three aliases never appear in the last 10,000 history entries:

| Alias | Expands to |
|---|---|
| \`gl\` | \`git log --oneline\` |
| \`dcu\` | \`docker compose up\` |
| \`serve\` | \`python -m http.server\` |

I counted first words with one pass over \`~/.zsh_history\`:

\`\`\`sh
awk -F';' '{ split($2, w, " "); n[w[1]]++ } END { for (k in n) print n[k], k }' ~/.zsh_history | sort -rn
\`\`\`

Want me to remove them from \`.zshrc\`?`;

const now = () => new Date().toISOString();
let counter = 1000;
const nextId = (prefix: string) => `${prefix}${++counter}`;

function json(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fail = (status: number, error: string, extra: Json = {}) => json(status, { error, ...extra });

/**
 * Under Vitest the mock answers without the fixed latencies that make the browser demo feel real; a test that
 * needs a slow reply asks for it with `?slow=`, which still applies.
 */
const FAST = Boolean(
  (import.meta as { env?: { VITEST?: unknown; MODE?: string } }).env?.VITEST ||
  (import.meta as { env?: { MODE?: string } }).env?.MODE === 'test' ||
  (globalThis as { process?: { env?: { VITEST?: string } } }).process?.env?.VITEST,
);
const delay = (ms: number) => (FAST ? 0 : ms);
const fastMs = (ms: number, floor = 5) => (FAST ? floor : ms);
let generation = 0;
const screenshots = new Map<string, Uint8Array>();

/** A png the size of a small window, labelled with its path, drawn once per path. */
function screenshotPng(label: string): Uint8Array {
  let bytes = screenshots.get(label);
  if (bytes) return bytes;
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 540;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#1f2430';
  c.fillRect(0, 0, 960, 540);
  c.fillStyle = '#7aa2f7';
  for (let i = 0; i < 12; i++) c.fillRect(40 + i * 76, 420 - (i % 5) * 60, 48, 120 + (i % 5) * 60);
  c.fillStyle = '#e6e6e6';
  c.font = '28px sans-serif';
  c.fillText(label, 40, 60);
  const b64 = canvas.toDataURL('image/png').split(',')[1] ?? '';
  bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  screenshots.set(label, bytes);
  return bytes;
}

/**
 * `window.setTimeout` for the mock's scripted waits, doing nothing once `window` is gone: a test environment
 * removes it after its last test while a reply may still be under way, and the reply's next step would throw.
 */
function later(fn: () => void, ms: number) {
  window.setTimeout(() => {
    if (typeof window !== 'undefined') fn();
  }, ms);
}

let streams = 0;

class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  /** The Thread the stream follows: the one it opened on, until a watch moves it. */
  session: string | null;
  /** The stream's name for watches (`watch=1`), and the newest watch's order. */
  readonly stream: string | null;
  order = 0;
  /** The query of a detail stream (`/api/events/detail`), null on the main stream. */
  readonly detail: URLSearchParams | null;
  private detach: () => void = () => {};

  constructor(url: string, hooks: { attach: (src: FakeEventSource) => () => void }) {
    super();
    const parsed = new URL(url, window.location.origin);
    this.session = parsed.searchParams.get('session');
    this.stream = parsed.searchParams.get('watch') === '1' ? `stream-${++streams}` : null;
    this.detail = parsed.pathname === '/api/events/detail' ? parsed.searchParams : null;
    later(() => {
      if (this.readyState === 2) return;
      this.readyState = 1;
      // As in a browser, dispatching reaches `onopen` and the listeners alike.
      this.dispatchEvent(new Event('open'));
      this.detach = hooks.attach(this);
    }, delay(30));
  }

  emit(name: string, data: unknown) {
    if (this.readyState !== 1) return;
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }

  close() {
    this.readyState = 2;
    this.detach();
  }
}

/** A request the prompt or the interaction route took, in order, so a test can check what went and when. */
export interface Received {
  route: 'prompt' | 'answer';
  session: string;
  body: Json;
}

export function install(): {
  received: Received[];
  broadcast: (name: string, payload: Json) => void;
  spec: ReturnType<typeof specMock>;
} {
  const gen = ++generation;
  const current = () => gen === generation;
  const st: MockState = seed();
  // `?mock&spec=setup-org…`: both spec CLIs found, and the org files' defaults set in Settings → SDD.
  st.settings = { ...st.settings, ...orgSettings(new URLSearchParams(window.location.search).get('spec')) };
  // `?mock&spec=extensions-suggestions` starts with extension suggestions on.
  if (new URLSearchParams(window.location.search).get('spec') === 'extensions-suggestions')
    st.settings = { ...st.settings, sdd_suggest_extensions: true };
  // `?mock&spec=agents-…`: the first Project sets two step agents apart from Settings, and each Thread's last message
  // ran the scenario's step with its agent lines.
  const agentsScenario = new URLSearchParams(window.location.search).get('spec')?.startsWith('agents');
  if (agentsScenario && st.projects[0])
    st.projects[0].step_agents = { 'speckit.analyze': 'reviewer', 'speckit.implement.parallel': 'implementer' };
  const agentsMessage = agentsScenarioMessage(new URLSearchParams(window.location.search).get('spec'));
  if (agentsMessage)
    for (const t of st.tasks)
      t.items.push({ id: `u-agents-${t.id}`, kind: 'user', text: agentsMessage, time: new Date().toISOString() });
  // `?mock&specsrepo=1` turns Allow a specs repo on and gives the first Project one (mock/specs-repo.ts).
  const specsRepo = specsRepoMock({
    projects: () => st.projects,
    settings: () => st.settings,
    changed: (p) => {
      st.projects = st.projects.map((x) => (x.id === p.id ? p : x));
      broadcast('project', { project: p });
    },
  });
  specsRepo.seed(st);
  // `?mock&issues=1` starts with Start specs from GitLab issues on, glab signed in.
  if (new URLSearchParams(window.location.search).get('issues') === '1')
    st.settings = { ...st.settings, sdd_gitlab_issues: true };
  const received: Received[] = [];
  // Each Task's kept asides, oldest first; a new one is kept and sent as the service does.
  const asides = seedAsides();
  // `?mock&slow=1500` holds every reply and the first snapshot that long, to look at the loading states.
  const slow = Math.max(0, Number(new URLSearchParams(window.location.search).get('slow')) || 0);
  // `?mock&manychanges` adds 40 uncommitted files from no Task, to check Changes and Commit with a long list.
  if (new URLSearchParams(window.location.search).has('manychanges')) {
    for (let i = 1; i <= 40; i++)
      st.changes.p1.push({
        path: `web/src/generated/module-${i}.ts`,
        status: 'M',
        additions: i,
        deletions: 1,
        patch: '',
      });
  }
  if (new URLSearchParams(window.location.search).has('budget'))
    st.tasks.push(...budgetTasks(st.projects.find((p) => p.id === 'p1')!.dir));
  // `?mock&secret=token` (or `git`, `host`) adds Thread t-secret, whose command waits for a value from the owner.
  const secret = new URLSearchParams(window.location.search).get('secret');
  if (secret !== null) st.tasks.push(secretTask(st.projects.find((p) => p.id === 'p1')!.dir, secret));
  // `?mock&perf=2000` adds Thread t-perf with that many items; a prompt there streams for about a minute (scripts/perf.ts).
  const perf = Number(new URLSearchParams(window.location.search).get('perf')) || 0;
  if (perf > 0) st.tasks.push(perfTask(st.projects.find((p) => p.id === 'p1')!.dir, perf));
  // `?mock&specauto`: the Spec Kit Threads whose next step starts by itself (mock D), with the switch on.
  const specAuto = new URLSearchParams(window.location.search).has('specauto');
  if (specAuto) {
    st.tasks.push(...specAutoTasks(st.projects.find((p) => p.id === 'p1')!.dir));
    st.settings = { ...st.settings, spec_auto_run: true, sdd_found: { speckit: true, openspec: false } };
  }
  const many = Number(new URLSearchParams(window.location.search).get('threads')) || 0;
  if (many > 0) st.tasks.push(...manyTasks(st.projects.find((p) => p.id === 'p1')!.dir, many));
  // Background AI: today's limit (40 here) is reached, so Settings shows the paused notice.
  st.settings.utility_daily_limit = 40;
  const utility = seedUtility(40);
  const createdBy = new Map<string, string>();
  const sources = new Set<FakeEventSource>();
  let seq = 1;
  // A reload is a service restart: a new instance, while archive cursors stay valid.
  const epoch = `mock-${Date.now().toString(36)}`;

  // The branch link as the server fills it: a worktree's branch is not pushed yet, so it opens main.
  const branchLink = (t: MockTask) => {
    const project = st.projects.find((p) => p.id === t.project_id);
    const opens = t.worktree ? 'main' : (t.branch ?? project?.branch);
    return project?.branch_link && opens
      ? {
          branch_link_url: project.branch_link.replace('{branch}', opens.split('/').map(encodeURIComponent).join('/')),
          branch_link_branch: opens,
        }
      : {};
  };
  const summary = (t: MockTask): SessionSummary => {
    const {
      items: _i,
      interactions: _n,
      subagents: _s,
      history_truncated: _h,
      last_submission: _l,
      agentItems: _a,
      representation: _r,
      detail_stream: _d,
      ...rest
    } = t;
    return { ...rest, ...branchLink(t), ask: askOf(t.interactions) };
  };
  // A compact Task's detail carries its newest page and a cursor for the rest.
  const detail = (t: MockTask): SessionDetail => {
    const { agentItems: _a, ...rest } = t;
    const whole = { ...rest, ...branchLink(t) };
    if (t.representation !== 'compact-v1') return whole;
    const start = Math.max(0, t.items.length - PAGE);
    const older =
      t.recordSubagents?.length && t.subagents.length ? { subagents_before: `a.${itemCursor(t.subagents[0].id)}` } : {};
    return {
      ...whole,
      ...older,
      epoch,
      items: t.items.slice(start),
      history_before: start > 0 ? itemCursor(t.items[start].id) : '',
    };
  };
  // The service's counts across the Threads and the Threads behind them, from their phases as the service derives
  // them; one Background AI call runs. `?aiidle` shows a service with nothing in flight.
  const aiIdle = new URLSearchParams(window.location.search).has('aiidle');
  const modelCalls = (): ModelCalls =>
    aiIdle
      ? {
          threads: 0,
          subagents: 0,
          background: 0,
          local: 0,
          busy: 0,
          model_threads: [],
          subagent_threads: [],
          local_threads: [],
        }
      : st.tasks.reduce<Required<ModelCalls>>(
          (c, t) => {
            const p = t.turn_activity?.phase;
            if (!p) return c;
            const calls = p.calls ?? 0,
              subagents = p.subagents ?? 0;
            return {
              ...c,
              threads: c.threads + (calls > subagents ? 1 : 0),
              subagents: c.subagents + subagents,
              local: c.local + (p.kind === 'local' ? 1 : 0),
              busy: c.busy + (calls || p.kind === 'local' ? 1 : 0),
              model_threads: calls > subagents ? [...c.model_threads, t.id] : c.model_threads,
              subagent_threads: subagents ? [...c.subagent_threads, t.id] : c.subagent_threads,
              local_threads: p.kind === 'local' ? [...c.local_threads, t.id] : c.local_threads,
            };
          },
          {
            threads: 0,
            subagents: 0,
            background: 1,
            local: 0,
            busy: 0,
            model_threads: [],
            subagent_threads: [],
            local_threads: [],
          },
        );
  /**
   * One history page the way the service pages: the `held` newest items come from memory; older
   * ones from Copilot's record, as pages marked `archive` whose cursors survive a restart. Neither
   * kind of page crosses into the other, and every page carries the current seq and epoch.
   */
  const historyPage = (items: Item[], held: number, url: URL): Response => {
    const before = url.searchParams.get('before');
    const cursor = before ?? url.searchParams.get('after') ?? '';
    let at: number;
    try {
      const id = decodeCursor(cursor);
      at = items.findIndex((i) => i.id === id);
    } catch {
      return fail(400, 'invalid history cursor');
    }
    if (at < 0) return fail(409, 'history changed; reload the thread');
    const boundary = Math.max(0, items.length - held);
    const start = before !== null ? Math.max(at - PAGE, at > boundary ? boundary : 0) : at + 1;
    const end = before !== null ? at : Math.min(start + PAGE, start < boundary ? boundary : items.length);
    const mark = (i: number) => (i <= boundary ? ARCHIVE_CURSOR : '') + itemCursor(items[i].id);
    return json(200, {
      seq,
      epoch,
      representation: 'compact-v1',
      items: items.slice(start, end),
      before: start > 0 ? mark(start) : '',
      after: start < end && end < items.length ? itemCursor(items[end - 1].id) : '',
      ...(end <= boundary ? { archive: true } : {}),
    });
  };
  const find = (id: string) => st.tasks.find((t) => t.id === id);
  /** Whether a model ID is one of the custom models, which run without the Copilot sign-in. */
  const customModel = (id: unknown) => !!st.settings.custom_models?.some((c) => `${c.name}/${c.model_id}` === id);
  const busy = (t: MockTask) => LIVE.includes(t.state);
  const routines = routinesMock((id) => st.projects.some((p) => p.id === id));
  const account = accountMock(st.meta);
  const cli = cliMock(st.meta);
  const service = serviceMock(st.meta);
  // Backups: `?mock&backups=<scenario>` turns the switch on (mock/backups.ts); off by default.
  if (new URLSearchParams(window.location.search).has('backups')) st.settings = { ...st.settings, backups: true };
  const backups = backupsMock({
    enabled: () => !!st.settings.backups,
    broadcast: (payload) => broadcast('backups', { ...payload }),
    restarted: service.restarted,
    tick: fastMs(400, 20),
  });
  // A worktree Thread's commands start in its folder, any other in the Project's.
  const terminal = terminalMock(
    () => !!st.settings.terminal,
    (projectId, taskId) =>
      st.tasks.find((t) => t.id === taskId && t.project_id === projectId)?.worktree?.path ??
      st.projects.find((p) => p.id === projectId)?.dir,
  );
  const mcp = mcpMock(() => !!st.settings.github_mcp);
  const charts = chartMock(st.projects, (project) => broadcast('project', { project }));
  const surfaces = surfaceMock((name, payload, sessionId) => broadcast(name, payload, sessionId));
  const assist = assistMock({
    broadcast: (name, payload) => broadcast(name, payload),
    settings: () => st.settings,
    task: find,
    create: (body) => route('POST', new URL('/api/sessions', window.location.origin), body),
    newest: () => st.tasks.at(-1),
    summary: (t) => summary(t),
  });
  const worktrees = worktreesMock(() => st.settings.worktrees_dir);
  // Spec Kit / OpenSpec: `?mock&spec=<scenario>` gives every Thread and Project one (mock/spec.ts); none by default.
  // `?mock&spec=extensions` adds the Spec Kit extensions list (mock/spec-extensions.ts).
  const extensions = extensionsMock({
    projects: () => st.projects,
    enabled: () => specToolEnabled(st.settings, 'speckit'),
    suggest: () => !!st.settings.sdd_suggest_extensions,
    state: (id) => spec.projectState(id),
    scenario: new URLSearchParams(window.location.search).get('spec'),
  });
  const spec = specMock({
    task: find,
    live: (t) => LIVE.includes(t.state),
    enabled: () => st.settings.spec_tools !== false,
    settings: () => st.settings,
    scenario: new URLSearchParams(window.location.search).get('spec'),
    extensions,
    decorate: (s, projectId) => specsRepo.decorate(s, projectId),
  });
  if (specAuto) {
    spec.set('t-spec-yolo', 'auto-run');
    spec.set('t-spec-assisted', 'auto-run');
    spec.set('t-spec-question', 'auto-question');
    spec.set('t-spec-safe', 'auto-question');
    spec.set('t-spec-blocker', 'auto-blocker');
  }
  // The commit panel's routes; a Task's files are the ones its edit tools name.
  const git = gitMock({
    projects: () => st.projects,
    tasks: () => st.tasks.map(summary),
    task: (id) => {
      const t = find(id);
      return t && summary(t);
    },
    changes: () => st.changes,
    touched: (id) => {
      const t = find(id);
      const items = t ? [...t.items, ...Object.values(t.agentItems).flat()] : [];
      return items.flatMap((i) =>
        i.tool && ['edit', 'create'].includes(i.tool.name) ? [(i.tool.title ?? '').replace(/^(Edit|Create) /, '')] : [],
      );
    },
    projectChanged: (p) => {
      st.projects = st.projects.map((x) => (x.id === p.id ? p : x));
      broadcast('project', { project: p });
    },
  });
  /** Stored uploads by id: the bytes and the record the routes hand out. */
  const uploads = new Map<string, Attachment & { id: string; task: string; bytes: Uint8Array }>();
  /** The service's badge rule, roughly: first letter or digit plus one from the rest, unique text, an unused tone. */
  const newBadge = (name: string): Badge => {
    const chars = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const taken = new Set(st.projects.map((p) => p.badge.text));
    let text = '';
    for (const second of [...chars.slice(1), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
      text = `${chars[0] ?? 'P'}${second}`;
      if (!taken.has(text)) break;
    }
    const used = new Set(st.projects.map((p) => p.badge.color));
    return {
      text,
      color:
        PICKED_BADGE_COLORS.find((c) => !used.has(c)) ??
        PICKED_BADGE_COLORS[st.projects.length % PICKED_BADGE_COLORS.length],
    };
  };
  const modelMedia = (t: MockTask) =>
    st.meta.providers.find((p) => p.name === t.provider)?.models.find((m) => m.id === t.model)?.media;
  const modelLabel = (t: MockTask) =>
    st.meta.providers.find((p) => p.name === t.provider)?.models.find((m) => m.id === t.model)?.name ?? t.model;
  const isDir = (projectId: string, path: string) => (st.files[projectId] ?? []).some((f) => f.startsWith(`${path}/`));
  /** The service's checks on a prompt's files and attachments; a Response is the refusal. */
  const checkExtras = (
    t: MockTask,
    body: Json,
  ): { files: string[]; attachments: (Attachment & { id: string })[] } | Response => {
    const files = Array.isArray(body.files) ? body.files.map(String) : [];
    if (files.length > 20) return fail(400, 'a prompt can reference at most 20 files');
    const tree = st.files[t.project_id] ?? [];
    for (const f of files) {
      if (f.startsWith('/') || f.split('/').includes('..'))
        return fail(400, `file ${JSON.stringify(f)} must be a relative path inside the project`);
      if (!tree.includes(f) && !isDir(t.project_id, f)) return fail(400, `file ${JSON.stringify(f)} does not exist`);
    }
    const ids = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
    if (ids.length > 5) return fail(400, 'a prompt can carry at most 5 attachments');
    const attachments: (Attachment & { id: string })[] = [];
    for (const id of ids) {
      const u = uploads.get(id);
      if (!u || u.task !== t.id) return fail(400, `attachment ${JSON.stringify(id)} is not an upload of this thread`);
      attachments.push({ id: u.id, name: u.name, mime: u.mime, size: u.size });
    }
    const media = modelMedia(t);
    const images = attachments.filter((a) => a.mime.startsWith('image/')).length;
    if (media?.max_images && images > media.max_images)
      return fail(400, `${modelLabel(t)} accepts at most ${media.max_images} images per prompt`);
    return { files, attachments };
  };
  /** The service's selection checks, for the Task defaults setting and a new Task alike: a string is the 400 message. */
  const checkSelection = (raw: unknown): TaskDefaults | string => {
    const d = (raw && typeof raw === 'object' ? raw : {}) as Json;
    const prov = st.meta.providers.find((p) => p.name === d.provider);
    if (!prov) return `unknown provider ${JSON.stringify(d.provider ?? '')}`;
    const model = String(d.model ?? '');
    const mo = prov.models.find((x) => x.id === model);
    if (model && !mo) return `model ${model} is not in the catalog`;
    const effort = String(d.effort ?? '');
    if (effort && !mo?.efforts?.includes(effort))
      return `effort ${effort} is not offered by ${model || 'the default model'}`;
    const size = String(d.context_size || 'default');
    if (size !== 'default' && !(prov.capabilities.context_size && mo?.context_sizes?.some((s) => s.id === size)))
      return `context size ${size} is not offered by ${model || 'the default model'}`;
    const mode = d.mode ?? 'safe';
    if (mode !== 'safe' && mode !== 'yolo' && mode !== 'assisted') return 'mode must be safe, yolo or assisted';
    return { provider: prov.name, model, effort, context_size: size, mode };
  };

  function broadcast(name: string, payload: Json, sessionId?: string) {
    seq++;
    for (const src of sources) {
      if (sessionId && src.session && src.session !== sessionId) continue;
      if (sessionId && !src.session && name !== 'session' && name !== 'session_removed') continue;
      src.emit(name, { seq, ...payload });
    }
  }
  /** The Task the visible page shows, as it last reported. */
  let viewing = '';
  const markRead = (ids: string[]) => {
    for (const t of st.tasks) {
      if (!t.unread || !ids.includes(t.id)) continue;
      delete t.unread;
      broadcast('session', { session: summary(t) });
    }
  };
  const touch = (t: MockTask, patch: Partial<MockTask> = {}) => {
    Object.assign(t, patch, { updated_at: now() });
    if (patch.state === 'completed' && t.id !== viewing) t.unread = true;
    broadcast('session', { session: summary(t) });
  };
  const pushItem = (t: MockTask, item: Item) => {
    const list = item.agent_id ? (t.agentItems[item.agent_id] ??= []) : t.items;
    const i = list.findIndex((x) => x.id === item.id);
    if (i < 0) list.push(item);
    else list[i] = item;
    // A new item is appended, as the service marks it: a compact Thread's window takes only those at its tail.
    broadcast(
      'item',
      {
        session_id: t.id,
        item,
        ...(item.agent_id ? { agent_id: item.agent_id } : {}),
        ...(i < 0 ? { append: true } : {}),
      },
      t.id,
    );
  };
  const delta = (
    t: MockTask,
    itemId: string,
    text: string,
    kind: 'assistant' | 'reasoning' = 'assistant',
    agentId?: string,
  ) => {
    const list = agentId ? (t.agentItems[agentId] ??= []) : t.items;
    const it = list.find((x) => x.id === itemId);
    if (it) it.text = (it.text ?? '') + text;
    else {
      // As the service does, the first delta of an item creates it: an appended item frame, not a delta a compact
      // Thread would drop for an item it does not hold.
      pushItem(t, { id: itemId, kind, text, time: now(), ...(agentId ? { agent_id: agentId } : {}) });
      return;
    }
    broadcast(
      'delta',
      { session_id: t.id, item_id: itemId, kind, text, ...(agentId ? { agent_id: agentId } : {}) },
      t.id,
    );
  };
  /** Streams `text` as deltas onto a new item, a word at a time, while `alive` holds (by default: the task is busy). */
  const stream = async (
    t: MockTask,
    text: string,
    kind: 'assistant' | 'reasoning',
    msPerWord: number,
    agentId?: string,
    alive = () => busy(t) && current(),
  ) => {
    const id = nextId(kind === 'reasoning' ? 'r' : 'm');
    for (const word of text.split(' ')) {
      if (!alive()) return false;
      delta(t, id, `${word} `, kind, agentId);
      await wait(msPerWord);
    }
    return true;
  };
  /** Running may end any way; idle may go running (a follow-up) or completed (conversation closed). The rest are final. */
  const setSubagent = (t: MockTask, id: string, status: SubagentStatus, error?: string) => {
    const s = t.subagents.find((x) => x.id === id);
    if (!s || !(s.status === 'running' || (s.status === 'idle' && (status === 'running' || status === 'completed'))))
      return;
    const { ended_at: _e, ...rest } = s;
    const next: Subagent =
      status === 'running' ? { ...rest, status } : { ...s, status, ended_at: now(), ...(error ? { error } : {}) };
    t.subagents = t.subagents.map((x) => (x.id === id ? next : x));
    broadcast('subagent', { session_id: t.id, subagent: next }, t.id);
    const parent = t.items.find((i) => i.id === s.parent_tool_call_id);
    const done = status === 'completed' || status === 'idle';
    if (parent?.tool && s.status === 'running')
      pushItem(t, {
        ...parent,
        tool: {
          ...parent.tool,
          status: done ? 'completed' : 'failed',
          output: done ? 'Finished. One file changed.' : error,
        },
      });
    touch(t, { subagents_running: t.subagents.filter((x) => x.status === 'running').length });
  };
  const wait = (ms: number) => new Promise<void>((r) => later(r, ms));

  /** Streams reasoning, then an assistant reply, then a tool call, then a closing line, and completes the turn. */
  async function reply(t: MockTask, text: string, model = 'mai-code-1.1-flash') {
    await wait(fastMs(600, 15));
    if (!current()) return;
    if (!t.name && !t.title)
      touch(t, { title: (t.items.find((i) => i.kind === 'user')?.text ?? 'New thread').slice(0, 60) });
    if (!(await stream(t, THINKING, 'reasoning', fastMs(70, 2)))) return;
    await wait(fastMs(200, 10));
    if (!(await stream(t, text, 'assistant', fastMs(45, 2)))) return;
    await wait(fastMs(300, 15));
    if (!busy(t) || !current()) return;
    const tid = nextId('c');
    const started = now();
    pushItem(t, {
      id: tid,
      kind: 'tool',
      time: started,
      tool: { name: 'bash', title: 'go test ./...', status: 'running', input: 'go test ./... -count=1' },
    });
    // The output streams while the call runs: the whole output so far each time, its newest lines as the tail.
    let output = '';
    const lines: string[] = [];
    for (const pkg of ['internal/agentapi', 'internal/adapter/copilot', 'internal/web', 'internal/vterm']) {
      await wait(fastMs(700, 50));
      if (!busy(t) || !current()) return;
      lines.push(`ok  \t${pkg}\t0.${pkg.length}s`);
      output += `${lines.at(-1)}\n`;
      pushItem(t, {
        id: tid,
        kind: 'tool',
        time: started,
        tool: {
          name: 'bash',
          title: 'go test ./...',
          status: 'running',
          input: 'go test ./... -count=1',
          output,
          tail: lines.slice(-10).map((text) => ({ text })),
        },
      });
    }
    await wait(fastMs(700, 50));
    if (!busy(t) || !current()) return;
    pushItem(t, {
      id: tid,
      kind: 'tool',
      time: started,
      ended_at: now(),
      tool: { name: 'bash', title: 'go test ./...', status: 'completed', input: 'go test ./... -count=1', output },
    });
    await wait(fastMs(400, 15));
    if (!busy(t) || !current()) return;
    pushItem(t, { id: nextId('m'), kind: 'assistant', time: now(), text: 'Tests pass. Anything else?' });
    touch(t, { state: 'completed', last_model: model });
    drain(t);
  }

  /**
   * A Spec Kit step's turn with Settings → SDD's extension steps on: the step's skill, the automatic git commit hook
   * before it (its block, its skill and its commands), the work, and a reply that ends with the optional hook after it.
   */
  async function specKitTurn(t: MockTask, step: string, model = 'mai-code-1.1-flash') {
    const word = step.charAt(0).toUpperCase() + step.slice(1);
    const call = async (name: string, input: object, title: string, output = '') => {
      await wait(fastMs(300, 10));
      if (!busy(t) || !current()) return false;
      const started = now();
      pushItem(t, {
        id: nextId('c'),
        kind: 'tool',
        time: started,
        ended_at: now(),
        tool: { name, title, status: 'completed', input: JSON.stringify(input), output },
      });
      return true;
    };
    const say = async (text: string) => {
      await wait(fastMs(300, 10));
      if (!busy(t) || !current()) return false;
      pushItem(t, { id: nextId('m'), kind: 'assistant', time: now(), text });
      return true;
    };
    const steps = [
      () => call('skill', { skill: `speckit-${step}` }, `skill speckit-${step}`),
      () =>
        say(
          `## Extension Hooks\n\n**Automatic Pre-Hook**: git\nExecuting: \`/speckit.git.commit\`\nEXECUTE_COMMAND: speckit.git.commit\n\nWait for the result of the hook command before proceeding to the Outline.`,
        ),
      () => call('skill', { skill: 'speckit-git-commit' }, 'skill speckit-git-commit'),
      () =>
        call(
          'bash',
          { command: `git commit -am "Spec Kit: before ${step}"` },
          'git commit',
          '[004-csv-export 3f2a1c9] Spec Kit: before implement',
        ),
      () => call('view', { path: 'specs/004-csv-export/tasks.md' }, 'view tasks.md'),
      () => call('view', { path: 'specs/004-csv-export/plan.md' }, 'view plan.md'),
      () => call('edit', { path: 'src/export/csv.ts' }, 'edit csv.ts'),
      () => call('bash', { command: 'npm test' }, 'npm test', '38 passed'),
      () =>
        say(
          `${word} is done. All 14 tasks in \`tasks.md\` are ticked, and \`npm test\` passes: 38 tests.\n\n## Extension Hooks\n\n**Optional Hook**: git\nCommand: \`/speckit.git.commit\`\nDescription: Auto-commit after ${step === 'implement' ? 'implementation' : step}\n\nPrompt: Commit ${step === 'implement' ? 'implementation' : step} changes?\nTo execute: \`/speckit.git.commit\``,
        ),
    ];
    for (const next of steps) if (!(await next())) return;
    touch(t, { state: 'completed', last_model: model });
    drain(t);
  }

  /** Sends the oldest queued prompt when no turn is running and the queue is not paused. */
  function drain(t: MockTask) {
    if (busy(t) || t.queue_paused || !t.queue?.length) return;
    const [next, ...rest] = t.queue;
    t.queue = rest;
    broadcast('queue', { session_id: t.id, queue: rest, paused: false }, t.id);
    pushItem(t, {
      id: nextId('u'),
      kind: 'user',
      text: next.text,
      time: now(),
      ...(next.attachments?.length ? { attachments: next.attachments } : {}),
    });
    touch(t, { state: 'working', state_detail: undefined, open: true, queued: rest.length });
    void reply(t, `Picking up the queued message about "${next.text.slice(0, 40)}". Done; nothing else changed.`);
  }

  /** Keeps t8's two subagents alive: each thinks and adds a step every few seconds, then finishes. */
  async function runSubagents(t: MockTask) {
    const alive = () => busy(t) && current() && sources.size > 0;
    void stream(
      t,
      'The list template is fine; the cover image on post.html is the only one without alt text, so I will patch that and run the validator.',
      'reasoning',
      fastMs(180, 100),
      'a1',
      alive,
    );
    for (let step = 1; step <= 3; step++) {
      await wait(fastMs(2500, 1000));
      if (!alive()) return;
      for (const a of t.subagents.filter((x) => x.status === 'running')) {
        pushItem(t, {
          id: nextId(`${a.id}-x`),
          kind: 'tool',
          time: now(),
          agent_id: a.id,
          tool: { name: 'view', title: `Read file ${step} of 3`, status: 'completed', output: `${20 + step} lines` },
        });
      }
    }
    await wait(fastMs(2000, 1000));
    if (!alive()) return;
    await stream(
      t,
      'Cover images now carry `alt` text. Two templates changed:\n\n- `templates/post.html`\n- `templates/list.html`',
      'assistant',
      fastMs(60, 20),
      'a1',
      alive,
    );
    setSubagent(t, 'a1', 'idle');
    await wait(fastMs(2500, 1000));
    if (!alive()) return;
    pushItem(t, {
      id: nextId('a2-x'),
      kind: 'assistant',
      time: now(),
      agent_id: 'a2',
      text: '`--muted: #6b6560` measures 5.0:1 on white.',
    });
    setSubagent(t, 'a2', 'completed');
    await wait(fastMs(1200, 500));
    if (!alive()) return;
    pushItem(t, {
      id: nextId('m'),
      kind: 'assistant',
      time: now(),
      text: 'Both surveys are in. Cover images now carry alt text, and the muted token is 5.0:1 on white. Two files changed.',
    });
    touch(t, { state: 'completed' });
  }
  /** t7 is mid-turn from the start: a long think, then a markdown answer, streamed slowly enough to watch. */
  async function runThinking(t: MockTask) {
    const alive = () => busy(t) && current() && sources.size > 0;
    await wait(fastMs(400, 100));
    if (!(await stream(t, LONG_THINKING, 'reasoning', fastMs(220, 40), undefined, alive))) return;
    await wait(fastMs(400, 100));
    if (!alive()) return;
    touch(t, { title: 'Which of these aliases are never used?' });
    if (!(await stream(t, ALIAS_ANSWER, 'assistant', fastMs(60, 20), undefined, alive))) return;
    touch(t, { state: 'completed', last_model: 'mai-code-1.1-flash' });
  }
  /** A follow-up turn on one idle subagent: the reply streams into its transcript, then it is idle again. The task's own state never moves. */
  async function followUp(t: MockTask, agentId: string) {
    const alive = () => current() && t.subagents.find((x) => x.id === agentId)?.status === 'running';
    await wait(fastMs(500, 15));
    const reply =
      "Looked again with that in mind. The `alt` text now comes from the post's `cover_alt` front-matter field and falls back to the title, so no template needs an empty `alt`. One file changed: `templates/post.html`.";
    if (!(await stream(t, reply, 'assistant', fastMs(60, 2), agentId, alive))) return;
    setSubagent(t, agentId, 'idle');
  }
  /** Outcome per request_id for subagent follow-ups; a repeat returns it without sending again. */
  const followUps = new Map<string, Submission>();
  const started = new Set<string>();

  const hooks = {
    attach(src: FakeEventSource) {
      sources.add(src);
      const t = src.session ? find(src.session) : undefined;
      if (src.session && !t) {
        src.onerror?.(new Event('error'));
        return () => sources.delete(src);
      }
      // A detail stream: an open subagent's first window. The mock's items carry their bodies, so no
      // body interest needs an answer. A subagent is read from Copilot's record on open, hence the wait.
      if (src.detail) {
        const agent = src.detail.get('agent');
        const items = t && agent ? t.agentItems[agent] : undefined;
        if (t && agent && items) {
          later(
            () => {
              const start = Math.max(0, items.length - PAGE);
              src.emit('detail_snapshot', {
                seq,
                epoch,
                session_id: t.id,
                agent_id: agent,
                items: items.slice(start),
                before: start > 0 ? ARCHIVE_CURSOR + itemCursor(items[start].id) : '',
                archive: true,
              });
              src.emit('detail_ready', { seq, epoch, session_id: t.id });
            },
            fastMs(600, 20) + slow,
          );
        }
        return () => sources.delete(src);
      }
      // A Thread's stream is compact, as the service sends it: the representation, epoch and detail stream flag let the page keep recent Threads.
      const emitSnapshot = () =>
        src.emit('snapshot', {
          seq,
          ...(src.session || src.stream ? { representation: 'compact-v1', epoch, detail_stream: true } : {}),
          ...(src.stream ? { stream: src.stream } : {}),
          projects: st.projects,
          settings: st.settings,
          usage: {
            quotas: [
              {
                provider: 'copilot',
                type: 'ai_credits',
                used: 280,
                entitlement: 7000,
                remaining_percent: 96,
                unlimited: false,
                overage: 0,
              },
            ],
            stale: false,
          },
          model_calls: modelCalls(),
          message_pairs: st.messagePairs,
          sessions: st.tasks.map(summary),
          session: t ? detail(t) : null,
        });
      if (slow) later(emitSnapshot, slow);
      else emitSnapshot();
      run(t);
      return () => sources.delete(src);
    },
  };
  /** The scripted Threads start once one is opened. */
  function run(t: MockTask | undefined) {
    if (t && !started.has(t.id)) {
      if (t.id === 't8') {
        started.add(t.id);
        void runSubagents(t);
      } else if (t.id === 't7') {
        started.add(t.id);
        void runThinking(t);
      }
    }
  }

  window.EventSource = class extends FakeEventSource {
    constructor(url: string) {
      super(url, hooks);
    }
  } as unknown as typeof EventSource;

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      window.location.origin,
    );
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body: Json = typeof init?.body === 'string' ? (JSON.parse(init.body) as Json) : {};
    // The auth check gates the whole page and is not what the loading states are for.
    await wait(url.pathname === '/api/auth' ? delay(60) : delay(60) + slow);
    // An import reads history on the host: slow enough here to watch "Import all" progress.
    if (/\/previous\/[^/]+\/import$/.test(url.pathname)) await wait(fastMs(500, 40));
    // A clipped item's whole text is read from the record.
    if (/\/items\/[^/]+$/.test(url.pathname)) await wait(fastMs(600, 80));
    // Re-reading changes after a confirmed revert lands after the confirm dialog closes.
    if (/\/changes$/.test(url.pathname)) await wait(fastMs(60, 20));
    // A spec tool's setup runs its CLI's init: a moment, to watch the row say so.
    if (/\/spec\/setup$/.test(url.pathname)) await wait(fastMs(1500, 40));
    // Installing or removing an extension runs Spec Kit's command.
    if (/\/spec\/extensions$/.test(url.pathname) && method === 'POST') await wait(fastMs(1200, 40));
    // An aside takes a moment to answer.
    if (/\/aside$/.test(url.pathname)) await wait(fastMs(900, 40));
    return terminal.route(method, url.pathname, body, init?.signal) ?? route(method, url, body);
  };

  /**
   * The upload goes through XMLHttpRequest for progress events, so the mock fakes the
   * subset the client uses: `open`, `setRequestHeader`, `send`, `abort`, `upload.onprogress`,
   * `onload`, `onerror`, `onabort`, `status`, `responseText`. Progress arrives in four steps.
   */
  class FakeXHR {
    upload: { onprogress: ((e: ProgressEvent) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    status = 0;
    statusText = '';
    responseText = '';
    private method = 'GET';
    private url = '';
    private aborted = false;
    open(method: string, url: string) {
      this.method = method.toUpperCase();
      this.url = url;
    }
    setRequestHeader() {}
    async send(body?: Blob | null) {
      const url = new URL(this.url, window.location.origin);
      const bytes = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : new Uint8Array();
      const total = Math.max(1, bytes.length);
      for (let step = 1; step <= 4; step++) {
        await wait(fastMs(110, 10));
        if (this.aborted) return;
        this.upload.onprogress?.(
          new ProgressEvent('progress', { lengthComputable: true, loaded: Math.round((total * step) / 4), total }),
        );
      }
      const res = route(this.method, url, {}, bytes);
      this.status = res.status;
      this.responseText = await res.text();
      if (!this.aborted) this.onload?.();
    }
    abort() {
      this.aborted = true;
      this.onabort?.();
    }
  }
  window.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;

  // The seed's stored images (a user's uploads, a tool's results) get bytes, so their thumbnails render.
  for (const t of st.tasks) {
    for (const item of t.items) {
      for (const a of [...(item.attachments ?? []), ...(item.images ?? [])]) {
        if ('id' in a && a.id && a.mime === 'image/png')
          uploads.set(a.id, {
            id: a.id,
            name: a.name ?? a.id,
            mime: a.mime,
            size: a.size ?? 0,
            task: t.id,
            bytes: screenshotPng(a.name ?? a.id),
          });
      }
    }
  }

  /** The service's byte sniffing and size limits; a `status` means the refusal. */
  function sniff(b: Uint8Array): { mime: string } | { status: number; error: string } {
    if (!b.length) return { status: 400, error: 'the file is empty' };
    const has = (sig: number[], off = 0) => sig.every((v, i) => b[off + i] === v);
    let mime = '';
    if (has([0x89, 0x50, 0x4e, 0x47])) mime = 'image/png';
    else if (has([0xff, 0xd8, 0xff])) mime = 'image/jpeg';
    else if (has([0x47, 0x49, 0x46, 0x38])) mime = 'image/gif';
    else if (has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x45, 0x42, 0x50], 8)) mime = 'image/webp';
    else if (has([0x25, 0x50, 0x44, 0x46, 0x2d])) mime = 'application/pdf';
    if (mime.startsWith('image/'))
      return b.length > 3 << 20 ? { status: 413, error: 'images can be at most 3 MiB' } : { mime };
    if (mime) return b.length > 10 << 20 ? { status: 413, error: 'PDF files can be at most 10 MiB' } : { mime };
    if (b.length > 10 << 20) return { status: 413, error: 'attachments can be at most 10 MiB' };
    // Anything that is not text, SVG included, is a file the agent reads by path.
    const file = { mime: 'application/octet-stream' };
    if (b.includes(0)) return file;
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(b);
    } catch {
      return file;
    }
    return svgRoot(text) ? file : { mime: 'text/plain' };
  }

  // Folders for Add project → Browse: a small tree under the mock home. String checks only, no regular expressions.
  const HOME = '/home/user';
  const folders = new Set([
    '/',
    '/etc',
    '/home',
    '/root',
    '/tmp',
    HOME,
    ...st.meta.recent_workdirs,
    `${HOME}/projects`,
    `${HOME}/projects/archive`,
    `${HOME}/.config`,
    `${HOME}/.cache`,
    `${HOME}/projects/unified-agent-manager/.git`,
  ]);
  const gitFolders = new Set(st.meta.recent_workdirs);
  const parentDir = (p: string) => (p === '/' ? undefined : p.slice(0, p.lastIndexOf('/')) || '/');
  const cleanDir = (p: string) =>
    p.split('/').every((s) => s !== '.' && s !== '..') && !p.endsWith('/') && !p.includes('//');

  function listDirs(url: URL): Response {
    const p = url.searchParams.get('path') || st.settings.default_project_dir || HOME;
    if (!p.startsWith('/') || (p !== '/' && !cleanDir(p)))
      return fail(400, 'path must be an absolute path in clean form');
    if (p === '/root' || p.startsWith('/root/')) return fail(403, 'permission denied');
    if (!folders.has(p)) return fail(404, 'path does not exist');
    const hidden = url.searchParams.get('hidden') === '1';
    const filter = (url.searchParams.get('filter') ?? '').toLowerCase();
    const entries = [...folders]
      .filter((d) => d !== '/' && parentDir(d) === p)
      .map((d) => ({ name: d.slice(d.lastIndexOf('/') + 1), path: d }))
      .filter((e) => (hidden || !e.name.startsWith('.')) && e.name.toLowerCase().includes(filter))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name))
      .map((e) => ({ ...e, git: gitFolders.has(e.path), hidden: e.name.startsWith('.'), link: e.name === 'archive' }));
    return json(200, { path: p, ...(parentDir(p) ? { parent: parentDir(p) } : {}), entries, truncated: false });
  }

  function makeDir(body: Json): Response {
    const parent = String(body.parent ?? '');
    const name = String(body.name ?? '');
    if (!parent) return fail(400, 'parent is required');
    if (!name) return fail(400, 'name is required');
    if (name === '.' || name === '..' || name.includes('/') || name.trim() !== name)
      return fail(400, 'name must be one plain path element');
    if (!folders.has(parent)) return fail(404, 'parent does not exist');
    if (parent === '/root' || parent === '/etc') return fail(403, 'permission denied');
    const made = parent === '/' ? `/${name}` : `${parent}/${name}`;
    if (folders.has(made)) return fail(409, 'a file or folder with this name already exists');
    folders.add(made);
    return json(201, { path: made });
  }

  function route(method: string, url: URL, body: Json, raw?: Uint8Array): Response {
    const path = url.pathname;
    const m = (re: RegExp) => path.match(re);
    let r: RegExpMatchArray | null;

    if (path === '/api/auth') return json(200, { authenticated: true, required: false });
    if (path === '/api/logout') return json(204);
    if (path === '/api/meta') return json(200, { ...st.meta, disk: worktrees.disk });
    if (path === '/api/health') return json(200, mockHealth());
    if (path === '/api/health/report')
      return new Response(mockReport(), {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': 'attachment; filename="uam-report.txt"',
        },
      });
    if (path === '/api/session-stats' && method === 'GET')
      return json(200, {
        path: '/home/user/.config/uam/session-stats.txt',
        stats: [
          { key: 'scan.at', value: '2026-10-16T09:00:00Z' },
          { key: 'scan.skipped', value: '0' },
          { key: 'scan.journals', value: '214' },
          { key: 'scan.journals_read', value: '6' },
          { key: 'sessions.total', value: '214' },
          { key: 'sessions.with_prompts', value: '201' },
          { key: 'sessions.first', value: '2026-08-02' },
          { key: 'sessions.last', value: '2026-10-16' },
          { key: 'sessions.resumes', value: '1180' },
          { key: 'work.prompts', value: '642' },
          { key: 'work.turns', value: '1904' },
          { key: 'work.tool_calls', value: '1711' },
          { key: 'work.subagents', value: '38' },
          { key: 'work.skills', value: '27' },
          { key: 'work.compactions', value: '9' },
          { key: 'work.model_changes', value: '1302' },
          { key: 'work.mode_changes', value: '41' },
          { key: 'friction.turns_unfinished', value: '118' },
          { key: 'friction.tool_failures', value: '137' },
          { key: 'friction.tool_failure_pct', value: '8' },
          { key: 'friction.permission_prompts', value: '1033' },
          { key: 'friction.session_errors', value: '3' },
          { key: 'aborts.user_initiated', value: '22' },
          { key: 'errors.query', value: '3' },
          { key: 'permissions.approved', value: '921' },
          { key: 'permissions.denied-no-approval-rule-and-could-not-request-from-user', value: '84' },
          { key: 'permissions.cancelled', value: '14' },
          { key: 'permissions.denied-interactively-by-user', value: '6' },
          { key: 'tools.bash', value: '612' },
          { key: 'tools.view', value: '201' },
          { key: 'tools.ask_user', value: '133' },
          { key: 'tools.web_fetch', value: '118' },
          { key: 'tools.apply_patch', value: '74' },
          { key: 'tools.web_search', value: '52' },
          { key: 'tools.glob', value: '31' },
          { key: 'tools.task', value: '28' },
          { key: 'tools.edit', value: '22' },
          { key: 'tools.rg', value: '17' },
          { key: 'tool_failures.bash', value: '96' },
          { key: 'tool_failures.web_fetch', value: '29' },
          { key: 'tool_failures.view', value: '6' },
          { key: 'tool_failures.apply_patch', value: '4' },
          { key: 'tool_failures.edit', value: '2' },
          { key: 'approvals.wait_median_s', value: '0.0' },
          { key: 'approvals.wait_p90_s', value: '0.4' },
          { key: 'approvals.wait_total_s', value: '5210' },
          { key: 'turns.median_s', value: '8.4' },
          { key: 'turns.p90_s', value: '41.2' },
          { key: 'turns.tool_calls_median', value: '1' },
          { key: 'turns.per_prompt_median', value: '2' },
          ...(['total', 'user', 'subagent', 'other'] as const).flatMap((g, i) => {
            const share = [1, 0.12, 0.35, 0.53][i];
            return [
              ['calls', 1480],
              ['input', 61e6],
              ['output', 1.1e6],
              ['cache_read', 54e6],
              ['cache_write', 2.9e6],
              ['reasoning', 0.4e6],
              ['cost', 3920],
            ].map(([k, v]) => ({
              key: `tokens.${g}_${k}`,
              value: k === 'cost' ? (Number(v) * share).toFixed(2) : String(Math.round(Number(v) * share)),
            }));
          }),
          { key: 'models.ttfb_median_ms', value: '5310' },
          { key: 'models.ttfb_p90_ms', value: '16200' },
          { key: 'model_calls.gpt-5.6-luna', value: '702' },
          { key: 'model_calls.gpt-5.6-sol', value: '511' },
          { key: 'model_calls.claude-opus-5', value: '214' },
          { key: 'model_calls.Qwen3.8-27B', value: '53' },
          { key: 'model_cost.claude-opus-5', value: '2140.00' },
          { key: 'model_cost.gpt-5.6-sol', value: '1050.00' },
          { key: 'model_cost.gpt-5.6-luna', value: '730.00' },
          { key: 'model_changes.model_picker', value: '6' },
          { key: 'uam.settle', value: '12' },
          { key: 'config.threads', value: '18' },
          { key: 'config.threads_yolo', value: '18' },
        ],
        // The last 7 days: the journal counts at about a fifth of the whole.
        recent: [
          { key: 'scan.at', value: '2026-10-16T09:00:00Z' },
          ...[
            ['sessions.total', 41],
            ['work.prompts', 120],
            ['work.tool_calls', 330],
            ['friction.tool_failures', 19],
            ['friction.tool_failure_pct', 5],
            ['friction.permission_prompts', 204],
            ['permissions.approved', 198],
            ['permissions.cancelled', 6],
            ['tools.bash', 140],
            ['tools.view', 61],
            ['tools.web_fetch', 22],
            ['tool_failures.bash', 11],
            ['tool_failures.web_fetch', 8],
            ['turns.median_s', 6.9],
            ['turns.p90_s', 30.5],
            ['models.ttfb_median_ms', 3900],
            ['models.ttfb_p90_ms', 11800],
            ['tokens.total_cost', 801],
            ['tokens.user_cost', 90],
            ['tokens.subagent_cost', 300],
            ['tokens.other_cost', 411],
            ['tokens.user_calls', 40],
            ['tokens.subagent_calls', 210],
            ['tokens.other_calls', 60],
            ['tokens.user_input', 4e6],
            ['tokens.user_cache_read', 3.1e6],
            ['tokens.subagent_input', 6e6],
            ['tokens.subagent_cache_read', 5.6e6],
            ['tokens.other_input', 7e6],
            ['tokens.other_cache_read', 6.2e6],
            ['model_calls.gpt-5.6-luna', 180],
            ['model_calls.gpt-5.6-sol', 104],
            ['model_calls.claude-opus-5', 26],
            ['model_cost.claude-opus-5', 520],
            ['model_cost.gpt-5.6-sol', 171],
            ['model_cost.gpt-5.6-luna', 110],
          ].map(([key, value]) => ({ key: String(key), value: String(value) })),
        ],
      });
    const extended = extensions.route(method, url, body);
    if (extended) return extended;
    const specsRepoed = specsRepo.route(method, url, body);
    if (specsRepoed) return specsRepoed;
    const specced = spec.route(method, path, body);
    if (specced) return specced;
    const worktreed = worktrees.route(method, path, body);
    if (worktreed) return worktreed;
    if (path === '/api/glab' && method === 'GET')
      return json(200, {
        installed: true,
        checked_at: new Date().toISOString(),
        hostname: 'gitlab.example.com',
        authenticated: true,
        auth_source: 'pat',
        username: 'alex',
        name: 'Alex Morgan',
        token: { scopes: ['api', 'read_repository', 'write_repository'], expires_at: '2027-01-31' },
        ...(url.searchParams.get('project_id')
          ? { project: { path: 'platform/customer-portal', readable: true, access_level: 40 } }
          : {}),
      });
    // A turn's kept change capture: its files from its edit calls' recorded patches.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/turns\/([^/]+)\/changes$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      const timing = t?.turn_timings?.find((x) => x.id === decodeURIComponent(r![2]));
      if (!t || !timing?.changes || !timing.ended_at) return fail(404, 'no changes were kept for that turn');
      const files = t.items
        .flatMap((i) => i.tool?.file_edits ?? [])
        .map(({ path, kind, additions, deletions }) => ({ path, kind, additions, deletions }));
      return json(200, { timing_id: timing.id, ended_at: timing.ended_at, counts: timing.changes, files });
    }
    // t20 touched a merge request and an issue in a signed-in GitLab project: its reply's outcome bar links them.
    if (path === '/api/sessions/t20/gitlab' && method === 'GET')
      return json(200, {
        supported: true,
        auto_investigate: false,
        can_investigate: false,
        origin: { host: 'gitlab.example.com', path: 'group/repo' },
      });
    if (/^\/api\/sessions\/[^/]+\/gitlab(?:\/refresh)?$/.test(path) && (method === 'GET' || method === 'POST'))
      return json(200, {
        supported: false,
        auto_investigate: !!st.settings.gitlab_auto_investigate,
        can_investigate: false,
      });
    const accounted = account.route(method, path, body);
    if (accounted) return accounted;
    const versioned = cli(method, url);
    if (versioned) return versioned;
    const serviced = service(method, url, body);
    if (serviced) return serviced;
    const backedUp = backups(method, url, body, raw);
    if (backedUp) return backedUp;
    const gitted = git.route(method, url, body);
    if (gitted) return gitted;
    const charted = charts(method, url, body);
    if (charted) return charted;
    const surfaced = surfaces(method, url, body);
    if (surfaced) return surfaced;
    const routined = routines.route(method, path, body);
    if (routined) return routined;
    const mcped = mcp.route(method, path, body);
    if (mcped) return mcped;
    const assisted = assist(method, url, body);
    if (assisted) return assisted;

    if (path === '/api/settings' && method === 'GET') return json(200, st.settings);
    if (path === '/api/usage/tokens' && method === 'GET') return json(200, tokenUsageFixture(st.settings));
    if (path === '/api/usage/prices' && method === 'GET') return json(200, tokenPriceFixture(st.settings));
    if (path === '/api/utility' && method === 'GET')
      return json(
        200,
        utilityLog(
          utility,
          st.settings.utility_daily_limit ?? 400,
          Number(url.searchParams.get('before')) || 0,
          Number(url.searchParams.get('limit')) || 200,
          st.settings.utility_unlimited,
        ),
      );
    if (path === '/api/settings/custom-models/test-decision' && method === 'POST') return json(200, { ok: true });
    if (path === '/api/settings/custom-models/discover' && method === 'POST') {
      // The mock serves a fixed list, as an OpenAI-compatible /models would; keys are never set.
      if (
        !body.api_key &&
        !st.settings.custom_models?.some(
          (c) => c.name === body.name && c.base_url === body.base_url && !c.api_key_env && c.key_present,
        ) &&
        !/^UAM_BYOM_[A-Za-z0-9_]+$/.test(String(body.api_key_env ?? ''))
      )
        return fail(400, 'API key variable must be named UAM_BYOM_<NAME>');
      return json(200, {
        models: [
          'deepseek-v3.1:671b',
          'gemma3:27b',
          'gpt-oss:120b',
          'gpt-oss:20b',
          'kimi-k2:1t',
          'qwen3-coder:480b',
          'qwen3.5:397b',
        ],
        key_present: true,
      });
    }
    if (path === '/api/settings' && method === 'PATCH') {
      for (const key of Object.keys(body))
        if (
          key !== 'default_project_dir' &&
          key !== 'token_prices' &&
          key !== 'send_default' &&
          key !== 'custom_models' &&
          key !== 'decision_model' &&
          key !== 'task_defaults' &&
          key !== 'terminal' &&
          key !== 'utility_daily_limit' &&
          key !== 'utility_unlimited' &&
          key !== 'suggest_replies' &&
          key !== 'suggest_settle' &&
          key !== 'tools_on_demand' &&
          key !== 'compact_threshold' &&
          key !== 'github_mcp' &&
          key !== 'tool_programs' &&
          key !== 'check_gate' &&
          key !== 'spec_tools' &&
          key !== 'speckit_enabled' &&
          key !== 'openspec_enabled' &&
          key !== 'sdd_suggest_extensions' &&
          key !== 'sdd_step_agents' &&
          key !== 'sdd_step_agent_map' &&
          key !== 'sdd_gitlab_issues' &&
          key !== 'sdd_extension_steps' &&
          key !== 'spec_auto_run' &&
          key !== 'failure_retry' &&
          key !== 'retitle_threads' &&
          key !== 'auto_mode_recovery' &&
          key !== 'resume_interrupted' &&
          key !== 'repo_tool' &&
          key !== 'secret_input' &&
          key !== 'check_digest' &&
          key !== 'uam_tools_on_demand' &&
          key !== 'ci_fix_loop' &&
          key !== 'review_feedback' &&
          key !== 'merge_when_green' &&
          key !== 'routine_events' &&
          key !== 'backups' &&
          key !== 'thread_messages' &&
          key !== 'handoff_evidence' &&
          key !== 'provider_icons' &&
          key !== 'autopilot' &&
          key !== 'allow_all_launch' &&
          key !== 'gitlab_auto_investigate' &&
          key !== 'gitlab_hosts' &&
          key !== 'gitlab_mr_prompt' &&
          key !== 'commit_prompt' &&
          key !== 'output_style' &&
          key !== 'output_styles' &&
          key !== 'coauthor' &&
          key !== 'worktrees_dir' &&
          key !== 'branch_prefix' &&
          key !== 'trusted_domains' &&
          key !== 'sdd_speckit_constitution' &&
          key !== 'sdd_speckit_catalogs' &&
          key !== 'sdd_openspec_config' &&
          !FIRST_KEYS.includes(key as (typeof FIRST_KEYS)[number]) &&
          key !== 'sdd_first_reset'
        )
          return fail(400, `unknown setting "${key}"`);
      if (typeof body.decision_model === 'string') {
        st.settings = { ...st.settings, decision_model: body.decision_model };
        broadcast('settings', { settings: st.settings });
      }
      if (body.default_project_dir !== undefined) {
        if (typeof body.default_project_dir !== 'string') return fail(400, 'default_project_dir must be a string');
        const dir = cleanPath(body.default_project_dir);
        if (dir && !dir.startsWith('/')) return fail(400, 'default_project_dir must be an absolute path');
        if (dir && !folders.has(dir)) return fail(404, 'default_project_dir does not exist');
        st.settings = { ...st.settings, default_project_dir: dir };
        broadcast('settings', { settings: st.settings });
      }
      if (body.worktrees_dir !== undefined) {
        if (typeof body.worktrees_dir !== 'string') return fail(400, 'worktrees_dir must be a string');
        const dir = cleanPath(body.worktrees_dir.replace(/^~(?=\/|$)/, '/home/user'));
        if (dir && !dir.startsWith('/')) return fail(400, 'worktrees_dir must be an absolute path');
        const { worktrees_dir: _, ...rest } = st.settings;
        st.settings = dir && dir !== '/home/user/.uam/worktrees' ? { ...rest, worktrees_dir: dir } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.branch_prefix !== undefined) {
        const prefix = typeof body.branch_prefix === 'string' ? cleanBranchPrefix(body.branch_prefix) : null;
        if (prefix === null) return fail(400, BRANCH_PREFIX_RULE);
        const { branch_prefix: _, ...rest } = st.settings;
        st.settings = prefix === DEFAULT_BRANCH_PREFIX ? rest : { ...rest, branch_prefix: prefix };
        broadcast('settings', { settings: st.settings });
      }
      if (body.trusted_domains !== undefined) {
        if (!Array.isArray(body.trusted_domains) || body.trusted_domains.some((d) => typeof d !== 'string'))
          return fail(400, 'trusted_domains must be a list of domains');
        const cleaned = cleanMockTrustedDomains(body.trusted_domains);
        if (cleaned.error) return fail(400, cleaned.error);
        const { trusted_domains: _, ...rest } = st.settings;
        st.settings = cleaned.value.length ? { ...rest, trusted_domains: cleaned.value } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.token_prices !== undefined)
        st.settings = { ...st.settings, token_prices: body.token_prices as Settings['token_prices'] };
      if (typeof body.suggest_replies === 'boolean') {
        st.settings = { ...st.settings, suggest_replies: body.suggest_replies };
        broadcast('settings', { settings: st.settings });
      }
      if (typeof body.suggest_settle === 'boolean') {
        st.settings = { ...st.settings, suggest_settle: body.suggest_settle };
        broadcast('settings', { settings: st.settings });
      }
      if (body.tools_on_demand !== undefined) {
        if (typeof body.tools_on_demand !== 'boolean') return fail(400, 'tools_on_demand must be true or false');
        const { tools_on_demand: _, ...rest } = st.settings;
        st.settings = body.tools_on_demand ? rest : { ...rest, tools_on_demand: false };
        broadcast('settings', { settings: st.settings });
      }
      if (body.utility_unlimited !== undefined) {
        if (typeof body.utility_unlimited !== 'boolean') return fail(400, 'utility_unlimited must be true or false');
        const { utility_unlimited: _, ...rest } = st.settings;
        st.settings = body.utility_unlimited ? { ...rest, utility_unlimited: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.utility_daily_limit !== undefined) {
        const limit = body.utility_daily_limit;
        if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0)
          return fail(400, 'utility_daily_limit must be 0 or more');
        st.settings = { ...st.settings, utility_daily_limit: limit };
        broadcast('settings', { settings: st.settings });
      }
      if (body.compact_threshold !== undefined) {
        const t = body.compact_threshold;
        if (t !== null && (typeof t !== 'number' || !Number.isInteger(t) || t < 50 || t > 90))
          return fail(400, 'compact_threshold must be 50 to 90');
        const { compact_threshold: _, ...rest } = st.settings;
        st.settings = t === null || t === 80 ? rest : { ...rest, compact_threshold: t };
        broadcast('settings', { settings: st.settings });
      }
      if (body.terminal !== undefined) {
        if (typeof body.terminal !== 'boolean') return fail(400, 'terminal must be true or false');
        st.settings = { ...st.settings, terminal: body.terminal };
        broadcast('settings', { settings: st.settings });
      }
      if (body.thread_messages !== undefined) {
        if (typeof body.thread_messages !== 'boolean') return fail(400, 'thread_messages must be true or false');
        st.settings = { ...st.settings, thread_messages: body.thread_messages };
      }
      if (body.handoff_evidence !== undefined) {
        if (typeof body.handoff_evidence !== 'boolean') return fail(400, 'handoff_evidence must be true or false');
        const { handoff_evidence: _, ...rest } = st.settings;
        st.settings = body.handoff_evidence ? { ...rest, handoff_evidence: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.provider_icons !== undefined) {
        if (typeof body.provider_icons !== 'boolean') return fail(400, 'provider_icons must be true or false');
        const { provider_icons: _, ...rest } = st.settings;
        st.settings = body.provider_icons ? { ...rest, provider_icons: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.autopilot !== undefined) {
        if (typeof body.autopilot !== 'boolean') return fail(400, 'autopilot must be true or false');
        st.settings = { ...st.settings, autopilot: body.autopilot };
      }
      if (body.allow_all_launch !== undefined) {
        if (typeof body.allow_all_launch !== 'boolean') return fail(400, 'allow_all_launch must be true or false');
        st.settings = { ...st.settings, allow_all_launch: body.allow_all_launch };
      }
      if (body.github_mcp !== undefined) {
        if (typeof body.github_mcp !== 'boolean') return fail(400, 'github_mcp must be true or false');
        st.settings = { ...st.settings, github_mcp: body.github_mcp };
        broadcast('settings', { settings: st.settings });
      }
      if (body.check_gate !== undefined) {
        if (typeof body.check_gate !== 'boolean') return fail(400, 'check_gate must be true or false');
        const { check_gate: _, ...rest } = st.settings;
        st.settings = body.check_gate ? { ...rest, check_gate: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      for (const key of ['sdd_speckit_constitution', 'sdd_speckit_catalogs', 'sdd_openspec_config'] as const) {
        if (body[key] === undefined) continue;
        const value = typeof body[key] === 'string' ? body[key].trim() : null;
        // As the service: '' clears; else an absolute or ~/ path, or an https address with a host.
        if (value === null || (value && !/^(\/|~\/|https:\/\/[^/\s])/.test(value)) || value.length > 2048)
          return fail(400, `${key} must be an absolute path, a path starting ~/ or an https:// address`);
        const { [key]: _, ...rest } = st.settings;
        st.settings = value ? { ...rest, [key]: value } : rest;
        broadcast('settings', { settings: st.settings });
      }
      // As the service: a first-step text set and reset in one request is refused, before anything is saved.
      const resetting = Array.isArray(body.sdd_first_reset) ? (body.sdd_first_reset as SddFirstField[]) : [];
      const both = resetting.find((n) => n in FIRST_KEY && body[FIRST_KEY[n]] !== undefined);
      if (both) return fail(400, `${FIRST_KEY[both]} cannot be set and reset at once`);
      for (const key of FIRST_KEYS) {
        const value = body[key];
        if (value === undefined) continue;
        // As the service: valid UTF-8 of at most 4000 bytes, no control characters but newline and tab; '' is none.
        if (
          typeof value !== 'string' ||
          new TextEncoder().encode(value).length > 4000 ||
          [...value].some((ch) => {
            const c = ch.charCodeAt(0);
            return (c < 32 && c !== 9 && c !== 10) || c === 127;
          })
        )
          return fail(400, `${key} must be text of at most 4000 bytes without control characters`);
        st.settings = { ...st.settings, [key]: value };
        broadcast('settings', { settings: st.settings });
      }
      if (body.sdd_first_reset !== undefined) {
        const names = body.sdd_first_reset;
        if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || !(n in DEFAULT_SDD_FIRST)))
          return fail(400, 'sdd_first_reset names unknown fields');
        for (const n of names as SddFirstField[])
          st.settings = { ...st.settings, [FIRST_KEY[n]]: DEFAULT_SDD_FIRST[n] };
        broadcast('settings', { settings: st.settings });
      }
      if (body.spec_tools !== undefined || body.speckit_enabled !== undefined || body.openspec_enabled !== undefined) {
        const next = { ...st.settings };
        for (const key of ['spec_tools', 'speckit_enabled', 'openspec_enabled'] as const) {
          if (body[key] === undefined) continue;
          if (typeof body[key] !== 'boolean') return fail(400, `${key} must be true or false`);
          next[key] = body[key];
        }
        if (next.spec_tools && next.speckit_enabled === false && next.openspec_enabled === false)
          return fail(400, 'Choose at least one workflow.');
        st.settings = next;
        broadcast('settings', { settings: st.settings });
      }
      if (body.sdd_extension_steps !== undefined) {
        if (typeof body.sdd_extension_steps !== 'boolean')
          return fail(400, 'sdd_extension_steps must be true or false');
        const { sdd_extension_steps: _, ...rest } = st.settings;
        st.settings = body.sdd_extension_steps ? { ...rest, sdd_extension_steps: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.spec_auto_run !== undefined) {
        if (typeof body.spec_auto_run !== 'boolean') return fail(400, 'spec_auto_run must be true or false');
        st.settings = { ...st.settings, spec_auto_run: body.spec_auto_run };
        broadcast('settings', { settings: st.settings });
      }
      if (body.resume_interrupted !== undefined) {
        if (typeof body.resume_interrupted !== 'boolean') return fail(400, 'resume_interrupted must be true or false');
        const { resume_interrupted: _, ...rest } = st.settings;
        st.settings = body.resume_interrupted ? { ...rest, resume_interrupted: true } : rest;
      }
      if (body.sdd_step_agents !== undefined) {
        if (typeof body.sdd_step_agents !== 'boolean') return fail(400, 'sdd_step_agents must be true or false');
        const { sdd_step_agents: _, ...rest } = st.settings;
        st.settings = body.sdd_step_agents ? { ...rest, sdd_step_agents: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.sdd_step_agent_map !== undefined) {
        const map = Object.fromEntries(
          Object.entries((body.sdd_step_agent_map ?? {}) as Record<string, string>).filter(([, v]) => v),
        );
        st.settings = { ...st.settings, sdd_step_agent_map: map };
        broadcast('settings', { settings: st.settings });
      }
      if (body.sdd_suggest_extensions !== undefined) {
        if (typeof body.sdd_suggest_extensions !== 'boolean')
          return fail(400, 'sdd_suggest_extensions must be true or false');
        const { sdd_suggest_extensions: _, ...rest } = st.settings;
        st.settings = body.sdd_suggest_extensions ? { ...rest, sdd_suggest_extensions: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.sdd_gitlab_issues !== undefined) {
        if (typeof body.sdd_gitlab_issues !== 'boolean') return fail(400, 'sdd_gitlab_issues must be true or false');
        const { sdd_gitlab_issues: _, ...rest } = st.settings;
        st.settings = body.sdd_gitlab_issues ? { ...rest, sdd_gitlab_issues: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.retitle_threads !== undefined) {
        if (typeof body.retitle_threads !== 'boolean') return fail(400, 'retitle_threads must be true or false');
        const { retitle_threads: _, ...rest } = st.settings;
        st.settings = body.retitle_threads ? { ...rest, retitle_threads: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.failure_retry !== undefined) {
        if (typeof body.failure_retry !== 'boolean') return fail(400, 'failure_retry must be true or false');
        const { failure_retry: _, ...rest } = st.settings;
        st.settings = body.failure_retry ? { ...rest, failure_retry: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.auto_mode_recovery !== undefined) {
        if (typeof body.auto_mode_recovery !== 'boolean') return fail(400, 'auto_mode_recovery must be true or false');
        const { auto_mode_recovery: _, ...rest } = st.settings;
        st.settings = body.auto_mode_recovery ? { ...rest, auto_mode_recovery: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      for (const key of ['review_feedback', 'merge_when_green'] as const) {
        if (body[key] === undefined) continue;
        if (typeof body[key] !== 'boolean') return fail(400, `${key} must be true or false`);
        const { [key]: _, ...rest } = st.settings;
        st.settings = body[key] ? { ...rest, [key]: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.ci_fix_loop !== undefined) {
        if (typeof body.ci_fix_loop !== 'boolean') return fail(400, 'ci_fix_loop must be true or false');
        const { ci_fix_loop: _, ...rest } = st.settings;
        st.settings = body.ci_fix_loop ? { ...rest, ci_fix_loop: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.backups !== undefined) {
        if (typeof body.backups !== 'boolean') return fail(400, 'backups must be true or false');
        const { backups: _, ...rest } = st.settings;
        st.settings = body.backups ? { ...rest, backups: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.routine_events !== undefined) {
        if (typeof body.routine_events !== 'boolean') return fail(400, 'routine_events must be true or false');
        const { routine_events: _, ...rest } = st.settings;
        st.settings = body.routine_events ? { ...rest, routine_events: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.tool_programs !== undefined) {
        if (typeof body.tool_programs !== 'boolean') return fail(400, 'tool_programs must be true or false');
        const { tool_programs: _, ...rest } = st.settings;
        st.settings = body.tool_programs ? { ...rest, tool_programs: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.secret_input !== undefined) {
        if (typeof body.secret_input !== 'boolean') return fail(400, 'secret_input must be true or false');
        const { secret_input: _, ...rest } = st.settings;
        st.settings = body.secret_input ? { ...rest, secret_input: true } : rest;
      }
      if (body.repo_tool !== undefined) {
        if (typeof body.repo_tool !== 'boolean') return fail(400, 'repo_tool must be true or false');
        const { repo_tool: _, ...rest } = st.settings;
        st.settings = body.repo_tool ? { ...rest, repo_tool: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.check_digest !== undefined) {
        if (typeof body.check_digest !== 'boolean') return fail(400, 'check_digest must be true or false');
        const { check_digest: _, ...rest } = st.settings;
        st.settings = body.check_digest ? { ...rest, check_digest: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.uam_tools_on_demand !== undefined) {
        if (typeof body.uam_tools_on_demand !== 'boolean')
          return fail(400, 'uam_tools_on_demand must be true or false');
        const { uam_tools_on_demand: _, ...rest } = st.settings;
        st.settings = body.uam_tools_on_demand ? { ...rest, uam_tools_on_demand: true } : rest;
        broadcast('settings', { settings: st.settings });
      }
      if (body.gitlab_auto_investigate !== undefined) {
        if (typeof body.gitlab_auto_investigate !== 'boolean')
          return fail(400, 'gitlab_auto_investigate must be true or false');
        st.settings = { ...st.settings, gitlab_auto_investigate: body.gitlab_auto_investigate };
        broadcast('settings', { settings: st.settings });
      }
      if (Array.isArray(body.gitlab_hosts)) {
        // Like the service: a host keeps its saved token unless a new one comes or it is cleared; the token never goes back.
        const hosts = body.gitlab_hosts as GitLabHostPatch[];
        if (hosts.some((h) => !h.host?.trim()) || new Set(hosts.map((h) => h.host.trim())).size < hosts.length)
          return fail(400, 'every GitLab host must be named once');
        const had = (host: string) => !!st.settings.gitlab_hosts?.some((h) => h.host === host && h.token_present);
        const saved = hosts.map((h) => ({
          host: h.host.trim(),
          auth_source: (h.auth_source || 'auto') as GitLabAuthSource,
          token_present: !h.clear_token && (!!h.token || had(h.host.trim())),
        }));
        st.settings = { ...st.settings, gitlab_hosts: saved.length ? saved : undefined };
        broadcast('settings', { settings: st.settings });
      }
      if (body.gitlab_mr_prompt !== undefined) {
        if (typeof body.gitlab_mr_prompt !== 'string') return fail(400, 'gitlab_mr_prompt must be a string');
        const prompt = body.gitlab_mr_prompt.trim();
        if ([...prompt].length > 4000) return fail(400, 'gitlab_mr_prompt must be at most 4000 characters');
        st.settings = { ...st.settings, gitlab_mr_prompt: prompt && prompt !== DEFAULT_MR_PROMPT ? prompt : undefined };
        broadcast('settings', { settings: st.settings });
      }
      if (body.output_styles !== undefined) {
        if (!Array.isArray(body.output_styles)) return fail(400, 'output_styles must be a list of {name, text}');
        const lib = (body.output_styles as { name?: unknown; text?: unknown }[]).map((s) => ({
          name: String(s.name ?? '').trim(),
          text: String(s.text ?? '').trim(),
        }));
        if (
          lib.some(
            (s, n) =>
              !s.name ||
              !s.text ||
              [...s.text].length > 2000 ||
              s.name.toLowerCase() === 'copilot' ||
              !!st.meta.output_styles?.some((b) => b.name.toLowerCase() === s.name.toLowerCase()) ||
              lib.findIndex((o) => o.name.toLowerCase() === s.name.toLowerCase()) !== n,
          )
        )
          return fail(400, 'each output style needs a unique name and 1 to 2000 characters of text');
        const keep = [...(st.meta.output_styles ?? []), ...lib].some((s) => s.name === st.settings.output_style);
        st.settings = {
          ...st.settings,
          output_styles: lib.length ? lib : undefined,
          ...(keep ? {} : { output_style: undefined }),
        };
      }
      if (body.output_style !== undefined) {
        const name = String(body.output_style).trim();
        if (
          name &&
          ![...(st.meta.output_styles ?? []), ...(st.settings.output_styles ?? [])].some((s) => s.name === name)
        )
          return fail(400, `output style "${name}" is not in the library`);
        st.settings = { ...st.settings, output_style: name || undefined };
      }
      if (body.commit_prompt !== undefined) {
        if (typeof body.commit_prompt !== 'string') return fail(400, 'commit_prompt must be a string');
        const prompt = body.commit_prompt.trim();
        if ([...prompt].length > 4000) return fail(400, 'commit_prompt must be at most 4000 characters');
        st.settings = {
          ...st.settings,
          commit_prompt: prompt && prompt !== DEFAULT_COMMIT_PROMPT ? prompt : undefined,
        };
        broadcast('settings', { settings: st.settings });
      }
      if (body.coauthor !== undefined) {
        const coauthor = body.coauthor as { enabled?: unknown; name?: unknown } | null;
        if (typeof coauthor !== 'object' || coauthor === null || typeof (coauthor.name ?? '') !== 'string')
          return fail(400, 'coauthor must be an object with enabled and name');
        const name = String(coauthor.name ?? '').trim();
        if ([...name].length > 200 || /\p{Cc}/u.test(name))
          return fail(400, 'coauthor name must be one line of at most 200 characters');
        st.settings = {
          ...st.settings,
          coauthor: coauthor.enabled || name ? { enabled: !!coauthor.enabled, ...(name && { name }) } : undefined,
        };
        broadcast('settings', { settings: st.settings });
      }
      if (body.task_defaults !== undefined) {
        const defaults = checkSelection(body.task_defaults);
        if (typeof defaults === 'string') return fail(400, defaults);
        st.settings = { ...st.settings, task_defaults: defaults };
        broadcast('settings', { settings: st.settings });
      }
      if (Array.isArray(body.custom_models)) {
        // The mock sets no key variables; the service lists the models after Copilot's own.
        const custom = (body.custom_models as CustomModel[]).map(({ api_key, ...c }) => ({
          ...c,
          key_present:
            !c.api_key_env &&
            (!!api_key ||
              !!st.settings.custom_models?.some(
                (old) => old.name === c.name && old.base_url === c.base_url && !old.api_key_env && old.key_present,
              )),
        }));
        const copilot = st.meta.providers[0];
        copilot.models = [
          ...copilot.models.filter((mo) => !mo.id.includes('/')),
          ...custom
            .filter((c) => c.role !== 'decision')
            .map((c) => ({
              id: `${c.name}/${c.model_id}`,
              name: c.display_name || `${c.name}/${c.model_id}`,
              efforts: c.efforts ?? [],
              context_sizes: [],
              media: { images: !!c.vision, pdf: false },
            })),
        ];
        const decision = st.settings.decision_model;
        const removed =
          decision?.startsWith('custom:') &&
          !custom.some((c) => c.role && decision === `custom:${c.name}/${c.model_id}`);
        st.settings = {
          ...st.settings,
          custom_models: custom.length ? custom : undefined,
          ...(removed && { decision_model: undefined }),
        };
        broadcast('settings', { settings: st.settings });
      }
      if (body.send_default !== undefined) {
        if (body.send_default !== 'steer' && body.send_default !== 'queue')
          return fail(400, 'send_default must be steer or queue');
        st.settings = { ...st.settings, send_default: body.send_default };
        broadcast('settings', { settings: st.settings });
      }
      return json(200, st.settings);
    }
    if (path === '/api/fs/dirs') return method === 'POST' ? makeDir(body) : listDirs(url);
    // Which Task this tab shows: it is read, as the service marks it; the mock pushes nothing.
    if (path === '/api/viewing' && method === 'POST') {
      viewing = body.task as string;
      markRead([viewing]);
      return json(204);
    }
    if (path === '/api/read' && method === 'POST') {
      markRead(body.tasks as string[]);
      return json(204);
    }
    // The stream named `stream` follows another Thread: its detail goes out as a thread frame, as the service sends it.
    if (path === '/api/events/watch' && method === 'POST') {
      const src = [...sources].find((s) => s.stream !== null && s.stream === body.stream);
      if (!src) return fail(410, 'event stream ended');
      const id = String(body.session ?? '');
      const t = id ? find(id) : undefined;
      if (id && !t) return fail(404, 'session not found');
      const order = Number(body.order);
      if (order <= src.order) return json(204);
      src.order = order;
      src.session = id || null;
      src.emit('thread', {
        seq,
        representation: 'compact-v1',
        epoch,
        detail_stream: true,
        session: t ? detail(t) : null,
      });
      run(t);
      return json(204);
    }
    // Search in conversations: every word in a Thread's prompts or replies, the last also as a prefix (the service
    // asks the Copilot CLI's index); one hit per Thread, its first matching message as the snippet.
    if (path === '/api/search' && method === 'GET') {
      const words = (url.searchParams.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const hits =
        words.length === 0
          ? []
          : st.tasks.flatMap((t) => {
              const text = t.items.find(
                (i) =>
                  (i.kind === 'user' || i.kind === 'assistant') &&
                  words.every((w) => i.text?.toLowerCase().includes(w)),
              )?.text;
              if (!text) return [];
              const at = text.toLowerCase().indexOf(words[0]);
              const start = Math.max(0, at - 40);
              return [
                {
                  thread_id: t.id,
                  snippet: [
                    { text: (start ? '…' : '') + text.slice(start, at) },
                    { text: text.slice(at, at + words[0].length), match: true },
                    { text: text.slice(at + words[0].length, at + 120) },
                  ],
                },
              ];
            });
      return json(200, { available: true, hits: hits.slice(0, 30) });
    }

    if (path === '/api/projects' && method === 'GET') return json(200, { projects: st.projects });
    // The mock has no files to read: its first Project has a Makefile test target, its second a pnpm test script.
    if (path === '/api/check-commands' && method === 'GET')
      return json(
        200,
        Object.fromEntries(
          st.projects
            .filter((p) => !p.scratch)
            .slice(0, 2)
            .map((p, i) => [
              p.id,
              i === 0
                ? { command: 'make test', found_in: 'Makefile' }
                : { command: 'pnpm test', found_in: 'package.json' },
            ]),
        ),
      );
    if (path === '/api/projects' && method === 'POST') {
      const dir = String(body.dir ?? '').trim();
      if (!dir.startsWith('/')) return fail(400, 'dir must be an absolute path to a directory');
      const existing = st.projects.find((p) => p.dir === dir.replace(/\/+$/, ''));
      if (existing) return fail(409, 'that directory already has a project', { project_id: existing.id });
      const name = String(body.name ?? '').trim() || dir.split('/').filter(Boolean).pop() || dir;
      const p: Project = { id: nextId('p'), name, dir, created_at: now(), badge: newBadge(name) };
      st.projects.push(p);
      st.changes[p.id] = [];
      broadcast('project', { project: p });
      return json(201, p);
    }
    if ((r = m(/^\/api\/projects\/([^/]+)\/icon$/)) && method === 'POST') {
      const p = st.projects.find((x) => x.id === decodeURIComponent(r![1]));
      if (!p) return fail(404, 'project not found');
      if (p.badge.image) return json(200, { icon: p.badge.icon ?? '', image: p.badge.image, local: true });
      const icon = body.exclude === '🚀' ? '📦' : '🚀';
      if (body.assign && !p.badge.icon) {
        p.badge = { ...p.badge, icon };
        broadcast('project', { project: p });
      }
      return json(200, { icon: body.assign ? p.badge.icon : icon, local: false });
    }
    if ((r = m(/^\/api\/projects\/([^/]+)\/branch-link\/detect$/)) && method === 'POST') {
      const p = st.projects.find((x) => x.id === decodeURIComponent(r![1]));
      if (!p) return fail(404, 'project not found');
      if (p.no_git) return fail(422, 'git has no origin remote here that uam can read');
      return json(200, { branch_link: `https://github.com/example/${p.name}/tree/{branch}`, source: 'remote' });
    }
    const unknownStyle = (style: unknown) =>
      typeof style === 'string' &&
      style !== '' &&
      style !== 'Copilot' &&
      ![...(st.meta.output_styles ?? []), ...(st.settings.output_styles ?? [])].some((o) => o.name === style);
    if ((r = m(/^\/api\/projects\/([^/]+)\/skills$/))) {
      const p = st.projects.find((x) => x.id === decodeURIComponent(r![1]));
      if (!p) return fail(404, 'project not found');
      return json(200, { skills: MOCK_SKILLS, ...(p.skills && { project_skills: p.skills }) });
    }
    if ((r = m(/^\/api\/projects\/([^/]+)$/))) {
      const p = st.projects.find((x) => x.id === decodeURIComponent(r![1]));
      if (!p) return fail(404, 'project not found');
      if (method === 'PATCH') {
        if (
          body.name === undefined &&
          body.branch_link === undefined &&
          body.output_style === undefined &&
          body.skills === undefined &&
          body.branch_prefix === undefined &&
          body.badge === undefined &&
          body.check_command === undefined &&
          body.setup_command === undefined &&
          body.step_agents === undefined
        )
          return fail(
            400,
            'name, branch_link, output_style, skills, branch_prefix, check_command, setup_command, step_agents or badge is required',
          );
        if (body.step_agents !== undefined) {
          // As the service: a row that picks what Settings picks follows Settings again.
          const base = st.settings.sdd_step_agent_map ?? {};
          const rows = Object.entries((body.step_agents ?? {}) as Record<string, string>).filter(
            ([k, v]) => v !== (base[k] ?? ''),
          );
          p.step_agents = rows.length ? Object.fromEntries(rows) : undefined;
        }
        for (const field of ['check_command', 'setup_command'] as const) {
          if (body[field] === undefined) continue;
          const command = String(body[field]).trim();
          if (command.includes('`') || command.includes('\n'))
            return fail(400, `${field} must be one line of at most 1024 bytes, without backticks`);
          p[field] = command || undefined;
        }
        const prefix =
          body.branch_prefix === undefined
            ? (p.branch_prefix ?? '')
            : typeof body.branch_prefix === 'string'
              ? cleanBranchPrefix(body.branch_prefix)
              : null;
        if (prefix === null) return fail(400, BRANCH_PREFIX_RULE);
        p.branch_prefix = prefix || undefined;
        if (body.skills !== undefined && body.skills !== null && !Array.isArray(body.skills))
          return fail(400, 'skills must be a list of skill names or null');
        if (body.skills !== undefined)
          p.skills = body.skills === null ? undefined : [...new Set(body.skills as string[])].sort();
        if (unknownStyle(body.output_style))
          return fail(400, `output style "${String(body.output_style)}" is not in the library`);
        if (body.output_style !== undefined) p.output_style = String(body.output_style) || undefined;
        const link = body.branch_link === undefined ? p.branch_link : String(body.branch_link).trim();
        if (link && (!link.startsWith('https://') || link.split('{branch}').length !== 2))
          return fail(400, 'the branch link must contain {branch} exactly once, where the branch name goes');
        if (body.name !== undefined)
          p.name = String(body.name).trim() || p.dir.split('/').filter(Boolean).pop() || p.dir;
        if (body.badge) p.badge = { ...p.badge, ...(body.badge as Pick<Badge, 'color' | 'icon' | 'pinned'>) };
        p.branch_link = link;
        for (const t of st.tasks) if (t.project_id === p.id) broadcast('session', { session: summary(t) });
        broadcast('project', { project: p });
        return json(200, p);
      }
      if (method === 'DELETE') {
        const tasks = st.tasks.filter((t) => t.project_id === p.id);
        if (tasks.some(busy)) return fail(409, 'a thread in this project is busy');
        st.tasks = st.tasks.filter((t) => t.project_id !== p.id);
        st.projects = st.projects.filter((x) => x.id !== p.id);
        for (const t of tasks) broadcast('session_removed', { session_id: t.id });
        broadcast('project_removed', { project_id: p.id });
        return json(204);
      }
    }

    // Recorded CLI conversations that are not Tasks yet; importing one makes it a completed Task with its history.
    const notLinked = (p: Project) =>
      (st.previous[p.id] ?? []).filter((s) => !st.tasks.some((t) => t.conversation_id === s.conversation_id));
    if (path === '/api/previous/counts')
      return json(200, Object.fromEntries(st.projects.map((p) => [p.id, notLinked(p).length])));
    if ((r = m(/^\/api\/projects\/([^/]+)\/previous$/)) && method === 'GET') {
      const p = st.projects.find((x) => x.id === decodeURIComponent(r![1]));
      return p ? json(200, notLinked(p)) : fail(404, 'project not found');
    }
    if ((r = m(/^\/api\/projects\/([^/]+)\/previous\/([^/]+)\/import$/)) && method === 'POST') {
      const p = st.projects.find((x) => x.id === decodeURIComponent(r![1]));
      const s = p && notLinked(p).find((x) => x.conversation_id === decodeURIComponent(r![2]));
      if (!p || !s) return fail(404, 'previous session not found');
      if (s.in_use) return fail(409, 'the conversation is open in another client');
      if (s.conversation_id.endsWith('-broken')) return fail(500, 'the recorded history could not be read');
      const t: MockTask = {
        id: nextId('t'),
        project_id: p.id,
        provider: s.provider,
        name: '',
        title: s.title,
        workdir: p.dir,
        conversation_id: s.conversation_id,
        model: 'auto',
        last_model: '',
        subagents_running: 0,
        state: 'completed',
        open: false,
        pending: 0,
        created_at: s.created_at,
        updated_at: s.updated_at,
        capabilities: st.meta.providers[0].capabilities,
        items: [
          { id: nextId('u'), kind: 'user', text: s.title, time: s.created_at },
          {
            id: nextId('m'),
            kind: 'assistant',
            text: 'Imported from the CLI history: the conversation ended here.',
            time: s.updated_at,
          },
        ],
        interactions: [],
        subagents: [],
        history_truncated: false,
        last_submission: null,
        agentItems: {},
      };
      st.tasks.push(t);
      broadcast('session', { session: summary(t) });
      return json(201, summary(t));
    }

    // The agents a step can go to: outside a Project, Copilot's user, plugin and remote ones; a Project adds its own.
    if (path === '/api/step-agents' && method === 'GET') return json(200, { agents: MOCK_STEP_AGENTS });
    if ((r = m(/^\/api\/projects\/([^/]+)\/step-agents$/)) && method === 'GET') {
      if (!st.projects.some((x) => x.id === decodeURIComponent(r![1]))) return fail(404, 'project not found');
      return json(200, { agents: MOCK_PROJECT_STEP_AGENTS });
    }
    // The custom agents a Task can run as: native discovery's user-invocable ones.
    if ((r = m(/^\/api\/projects\/([^/]+)\/agents$/)) && method === 'GET') {
      if (!st.projects.some((x) => x.id === decodeURIComponent(r![1]))) return fail(404, 'project not found');
      return json(200, { agents: MOCK_AGENTS });
    }
    const unknownAgent = (agent: unknown) =>
      typeof agent === 'string' && agent !== '' && !MOCK_AGENTS.some((a) => a.id === agent);

    if (path === '/api/sessions' && method === 'GET') return json(200, st.tasks.map(summary));
    if (path === '/api/sessions' && method === 'POST') {
      const signedOut = body.provider === 'copilot' && account.refusal(customModel(body.model));
      if (signedOut) return signedOut;
      // A repeated request_id answers with the Task it created, as the service does.
      const again =
        typeof body.request_id === 'string' && st.tasks.find((x) => createdBy.get(x.id) === body.request_id);
      if (again) return json(201, summary(again));
      const p = st.projects.find((x) => x.id === body.project_id);
      if (!p) return fail(400, 'unknown project_id');
      // Assisted needs the provider: checked here, not by checkSelection.
      const assisted = body.mode === 'assisted';
      if (assisted && !st.meta.providers.find((x) => x.name === body.provider)?.capabilities.assisted_permissions)
        return fail(409, 'this provider does not support assisted permissions');
      const sel = checkSelection(assisted ? { ...body, mode: 'safe' } : body);
      if (typeof sel === 'string') return fail(400, sel);
      if (unknownAgent(body.agent))
        return fail(400, `custom agent "${String(body.agent)}" is not offered for this project`);
      if (unknownStyle(body.output_style))
        return fail(400, `output style "${String(body.output_style)}" is not in the library`);
      const { provider, model, effort, context_size } = sel;
      const mode = assisted ? 'assisted' : sel.mode;
      const prompt = String(body.prompt ?? '').trim();
      // Where the Thread runs: switching the Project folder's branch is refused while another Thread works there.
      const place = (body.place ?? {}) as { mode?: string; base?: string; branch?: string; remote?: boolean };
      let where: Partial<MockTask> = {};
      if (place.base && place.mode !== 'worktree') return fail(400, 'base is only for a new worktree');
      if ((place.branch || place.remote) && place.mode !== 'switch' && place.mode !== 'worktree')
        return fail(400, "branch is only for switching the folder's branch or a new worktree");
      if (place.mode === 'branch' || place.mode === 'switch') {
        const working = st.tasks.find(
          (x) =>
            x.project_id === p.id &&
            x.workdir === p.dir &&
            LIVE.includes(x.state) &&
            (x.stage ?? 'active') === 'active',
        );
        if (working)
          return fail(
            409,
            `“${working.name || working.title || 'A Thread'}” is working in this folder. Wait for it to finish.`,
            { code: 'branch_busy', refs: [working.id] },
          );
        let branch = String(place.branch ?? '');
        if (place.mode === 'branch')
          branch = `${p.branch_prefix ?? st.settings.branch_prefix ?? DEFAULT_BRANCH_PREFIX}${(0x7f3a9c21 + st.tasks.length).toString(16)}`;
        else if (place.remote) branch = branch.replace(/^[^/]+\//, '');
        if (!branch) return fail(400, 'branch must be a branch name');
        const next = { ...p, branch };
        st.projects = st.projects.map((x) => (x.id === p.id ? next : x));
        broadcast('project', { project: next });
      } else if (place.mode === 'worktree' && place.branch) {
        // An existing branch: checked out in its own worktree; the folder's own branch is refused, as git does.
        if (place.base) return fail(400, 'branch must be a branch name, without a base');
        const branch = place.remote ? place.branch.replace(/^[^/]+\//, '') : place.branch;
        if (!place.remote && branch === p.branch)
          return fail(
            409,
            `${branch} is checked out in ${p.dir}; a worktree cannot check it out again. Pick “New branch from” instead.`,
          );
        const path = `/home/user/.uam/worktrees/${p.name}/${branch.replaceAll('/', '-')}`;
        where = { branch, worktree: { path, branch, existing: true }, workdir: path };
      } else if (place.mode === 'worktree') {
        const branch = `${p.branch_prefix ?? st.settings.branch_prefix ?? DEFAULT_BRANCH_PREFIX}${(0x7f3a9c21 + st.tasks.length).toString(16)}`;
        const path = `/home/user/.uam/worktrees/${p.name}/uam-${branch.replace(/^uam\//, '').replaceAll('/', '-')}`;
        const base = String(place.base ?? p.branch ?? '');
        where = {
          branch,
          worktree: { path, branch, ...(base ? { base: place.remote ? base.replace(/^origin\//, '') : base } : {}) },
          workdir: path,
        };
      }
      const t: MockTask = {
        id: nextId('t'),
        project_id: p.id,
        provider,
        name: String(body.name ?? '').trim(),
        title: '',
        workdir: p.dir,
        conversation_id: nextId('conv'),
        model,
        last_model: '',
        effort,
        context_size,
        ...(body.agent ? { agent: String(body.agent) } : {}),
        // Pinned at creation like the service: the Thread's pick, else its Project's, else the default.
        output_style:
          ([
            body.output_style,
            st.projects.find((p) => p.id === body.project_id)?.output_style,
            st.settings.output_style,
          ].find(
            (n) =>
              n === 'Copilot' ||
              (typeof n === 'string' &&
                [...(st.meta.output_styles ?? []), ...(st.settings.output_styles ?? [])].some((o) => o.name === n)),
          ) as string | undefined) ?? 'Copilot',
        ...(() => {
          const skills =
            (body.skills as string[] | undefined) ?? st.projects.find((p) => p.id === body.project_id)?.skills;
          return skills ? { skills: [...skills] } : {};
        })(),
        mode,
        subagents_running: 0,
        state: prompt ? 'working' : 'idle',
        open: true,
        pending: 0,
        created_at: now(),
        updated_at: now(),
        capabilities: st.meta.providers[0].capabilities,
        items: prompt ? [{ id: nextId('u'), kind: 'user', text: prompt, time: now() }] : [],
        interactions: [],
        subagents: [],
        history_truncated: false,
        last_submission: null,
        agentItems: {},
        ...where,
      };
      st.tasks.push(t);
      if (typeof body.request_id === 'string') createdBy.set(t.id, body.request_id);
      broadcast('session', { session: summary(t) });
      if (prompt)
        void reply(
          t,
          'Starting on it. I will read the relevant files first, then make the change and run the tests.',
          model === 'auto' || !model ? 'mai-code-1.1-flash' : model,
        );
      return json(201, summary(t));
    }

    if ((r = m(/^\/api\/sessions\/([^/]+)$/))) {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (method === 'GET') return json(200, detail(t));
      if (method === 'PATCH') {
        const keys = ['name', 'model', 'effort', 'context_size', 'mode', 'agent', 'budget'].filter(
          (k) => body[k] !== undefined,
        );
        if (keys.length === 0) return fail(400, 'name, model, effort, context_size, mode, agent or budget required');
        if (t.stage === 'archived' && keys.some((k) => k !== 'name'))
          return fail(409, 'an archived thread is read-only');
        if (body.budget !== undefined) {
          const { credits = 0, quota_percent = 0 } = body.budget as { credits?: number; quota_percent?: number };
          t.budget =
            credits || quota_percent
              ? {
                  credits: credits || undefined,
                  spent: 0,
                  left: credits || undefined,
                  quota_percent: quota_percent || undefined,
                }
              : undefined;
        }
        if (t.stage === 'settled' && keys.some((k) => k !== 'name'))
          return fail(409, 'a settled thread takes no changes; reopen it first');
        if (typeof body.name === 'string') t.name = body.name.trim();
        if (body.mode !== undefined) {
          if (body.mode === 'assisted' && !t.capabilities.assisted_permissions)
            return fail(409, 'this provider does not support assisted permissions');
          if (body.mode !== 'safe' && body.mode !== 'yolo' && body.mode !== 'assisted')
            return fail(400, 'mode must be safe, yolo or assisted');
          t.mode = body.mode;
        }
        if (body.agent !== undefined) {
          if (unknownAgent(body.agent))
            return fail(400, `custom agent "${String(body.agent)}" is not offered for this project`);
          if (busy(t)) return fail(409, 'the custom agent can change only between turns');
          t.agent = String(body.agent) || undefined;
        }
        const selection = keys.some((k) => k === 'model' || k === 'effort' || k === 'context_size');
        if (selection) {
          if (busy(t)) return fail(409, 'a turn is running; model, effort and context size change between turns');
          const model = body.model === undefined ? t.model : String(body.model);
          if (!model) return fail(400, 'model cannot be reset to the default');
          const checked = checkSelection({
            provider: t.provider,
            model,
            effort: body.effort ?? (body.model !== undefined ? '' : t.effort),
            context_size: body.context_size ?? (body.model !== undefined ? 'default' : t.context_size),
          });
          if (typeof checked === 'string') return fail(400, checked);
          t.model = checked.model;
          t.effort = checked.effort;
          t.context_size = checked.context_size;
        }
        touch(t);
        return json(200, summary(t));
      }
      if (method === 'DELETE') {
        if (t.stage !== 'archived') return fail(409, 'only an archived thread can be deleted');
        st.tasks = st.tasks.filter((x) => x.id !== t.id);
        broadcast('session_removed', { session_id: t.id });
        return json(204);
      }
    }

    // Regenerate title: the Utility model's new title replaces the name a moment later. Asked again, it gives none and
    // the title stays, so both outcomes show. A Thread deleted meanwhile is left alone.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/title$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (t.stage === 'archived') return fail(409, 'the thread is archived');
      if (t.title_pending) return fail(409, 'a title is already being made for this thread');
      const kept = t.title === 'Regenerated title';
      touch(t, { title_pending: true, title_job: (t.title_job ?? 0) + 1 });
      later(
        () =>
          current() &&
          st.tasks.includes(t) &&
          touch(t, {
            title_pending: false,
            title_kept: kept,
            ...(kept ? {} : { name: '', title: 'Regenerated title' }),
          }),
        fastMs(1500, 1200),
      );
      return json(200, summary(t));
    }

    // Lifecycle: archived Tasks can be restored as Finished or deleted; busy Tasks cannot be put away.
    // GET .../archive is Archive's dry run: the same refusal, else 204, and nothing moves.
    if (
      (r = m(/^\/api\/sessions\/([^/]+)\/(settle|reopen|archive|unarchive)$/)) &&
      (method === 'POST' || (method === 'GET' && r[2] === 'archive'))
    ) {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const stage = t.stage ?? 'active';
      const blocked = busy(t) || t.interactions.some((i) => i.state === 'pending') || (t.queue?.length ?? 0) > 0;
      // Settle and Archive refuse a Thread with unsaved git work unless forced, as the service does: here the folder's counts
      // stand in for a shared folder's Thread's own changes.
      const p = t.git_pending;
      if (
        (r[2] === 'settle' || r[2] === 'archive') &&
        p &&
        (p.uncommitted > 0 || p.unpushed > 0) &&
        body.force !== true &&
        stage !== 'archived' &&
        !(r[2] === 'settle' && stage !== 'active')
      ) {
        return fail(409, "This Thread's own changes are not saved anywhere else.", {
          code: 'unsaved_work',
          git_pending: { ...p },
          refs: (st.changes[t.project_id] ?? []).slice(0, 3).map((c) => c.path),
        });
      }
      if (method === 'GET') return json(204);
      switch (r[2]) {
        case 'settle':
          if (stage !== 'active') return fail(409, `a ${stage} thread cannot be settled`);
          if (blocked) return fail(409, 'stop the turn, resolve pending requests and clear queued prompts first');
          touch(t, { stage: 'settled', settled_at: now(), state: 'closed', open: false });
          return json(200, summary(t));
        case 'reopen':
          if (stage !== 'settled') return fail(409, `a ${stage} thread cannot be reopened`);
          touch(t, { stage: 'active', settled_at: undefined, settled_by: undefined });
          return json(200, summary(t));
        case 'archive':
          if (stage === 'archived') return fail(409, 'the thread is already archived');
          if (stage === 'active' && blocked)
            return fail(409, 'stop the turn, resolve pending requests and clear queued prompts first');
          touch(t, { stage: 'archived', archived_at: now(), state: 'closed', open: false });
          return json(200, summary(t));
        case 'unarchive':
          if (stage !== 'archived') return fail(409, `a ${stage} thread cannot be unarchived`);
          touch(t, {
            stage: 'active',
            state: 'completed',
            open: false,
            state_detail: '',
            stop_reason: undefined,
            archived_at: undefined,
            settled_at: undefined,
            settled_by: undefined,
          });
          return json(200, summary(t));
      }
    }

    // The settle suggestion of one Thread, on or off; not activity, so its time stays.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/settle-suggestions\/(on|off)$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if ((t.stage ?? 'active') !== 'active') return fail(409, `the thread is ${t.stage}`);
      t.no_settle_suggestion = r[2] === 'off' ? true : undefined;
      if (t.no_settle_suggestion) t.settle_suggestion = undefined;
      broadcast('session', { session: summary(t) });
      return json(200, summary(t));
    }
    // Queue control: resume, clear, cancel one.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/queue\/(resume|clear)$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (r[2] === 'clear') t.queue = [];
      t.queue_paused = false;
      broadcast('queue', { session_id: t.id, queue: t.queue ?? [], paused: false }, t.id);
      if (r[2] === 'resume') drain(t);
      return json(204);
    }
    // A queued prompt sent into the running turn now, as a steer.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/queue\/([^/]+)\/steer$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const q = t.queue?.find((x) => x.request_id === decodeURIComponent(r![2]));
      if (!q) return fail(404, 'queued prompt not found');
      if (!busy(t)) return fail(409, 'no turn is running');
      t.queue = t.queue!.filter((x) => x !== q);
      broadcast('queue', { session_id: t.id, queue: t.queue, paused: !!t.queue_paused }, t.id);
      touch(t, { queued: t.queue.length });
      pushItem(t, { id: nextId('u'), kind: 'user', delivery: 'steer', text: q.text, time: now() });
      return json(204);
    }
    // Messages between Threads: allow (with how many deliveries), deny, unlink, reset, and a new limit.
    if ((r = m(/^\/api\/message-pairs\/([^/]+)\/(allow|deny|unlink|reset|limit)$/)) && method === 'POST') {
      const p = st.messagePairs.find((x) => x.id === decodeURIComponent(r![1]));
      if (!p) return fail(404, 'message pair not found');
      const limit = Number(body.limit ?? 6);
      if (!(limit >= 2 && limit <= 40 && limit % 2 === 0))
        return fail(400, 'limit must be an even number from 2 to 40');
      if (r[2] === 'allow' && (!p.held || (body.message_id && body.message_id !== p.held.id)))
        return fail(409, 'the message waiting for approval has changed');
      if (r[2] === 'unlink') {
        if (p.state !== 'allowed' && p.state !== 'unlinked') return fail(409, 'only an allowed pair can be unlinked');
        Object.assign(p, {
          state: 'unlinked',
          ended_through: p.messages.at(-1)?.id,
          held: undefined,
          linked: false,
          used: 0,
          limit: 0,
        });
        for (const id of [p.a, p.b]) {
          const t = find(id);
          if (!t?.queue?.some((q) => q.from?.pair === p.id)) continue;
          t.queue = t.queue.filter((q) => q.from?.pair !== p.id);
          broadcast('queue', { session_id: id, queue: t.queue, paused: !!t.queue_paused }, id);
          touch(t, { queued: t.queue.length });
        }
        for (const msg of p.messages) {
          if (['held', 'queued', 'working', 'replying'].includes(msg.status)) {
            msg.detail =
              msg.status === 'held'
                ? 'threads unlinked before the owner allowed it'
                : 'threads unlinked before delivery was confirmed';
            msg.status = 'undelivered';
            msg.updated_at = now();
          }
        }
      }
      if (r[2] === 'deny' && p.state === 'unlinked') return fail(409, 'these threads are already unlinked');
      if (r[2] === 'allow')
        Object.assign(p, { state: 'allowed', held: undefined, linked: p.linked || body.link === true, used: 2, limit });
      if (r[2] === 'deny') Object.assign(p, { state: 'denied', held: undefined });
      if (r[2] === 'reset') st.messagePairs = st.messagePairs.filter((pair) => pair.id !== p.id);
      if (r[2] === 'limit') p.limit = limit;
      p.updated_at = now();
      broadcast('message_pairs', { message_pairs: st.messagePairs });
      return r[2] === 'reset' ? json(204) : json(200, p);
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/session-grants$/)) && method === 'DELETE') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (!t.open) return fail(409, 'the provider conversation is not open');
      touch(t, { grants_cleared_at: now() });
      return json(200, summary(t));
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/queue\/([^/]+)$/)) && method === 'DELETE') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      t.queue = (t.queue ?? []).filter((q) => q.request_id !== decodeURIComponent(r![2]));
      broadcast('queue', { session_id: t.id, queue: t.queue, paused: !!t.queue_paused }, t.id);
      return json(204);
    }

    if ((r = m(/^\/api\/sessions\/([^/]+)\/commands$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (!t.open) return fail(409, 'the provider conversation is not open');
      return json(200, { commands: st.commands });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/files\/raw$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const raw = url.searchParams.get('path') ?? '';
      if (!raw) return fail(400, 'path is required');
      // The service resolves the path inside the Task's directory; here a clean prefix check stands in.
      const abs = (raw.startsWith('/') ? raw : `${t.workdir}/${raw}`).replace(/\/\.\//g, '/');
      if (abs.split('/').includes('..') || !abs.startsWith(`${t.workdir}/`) || /missing/.test(abs))
        return fail(404, 'file not found');
      if (!/\.png$/i.test(abs)) return fail(415, 'only png, jpeg, gif and webp images are served');
      return new Response(screenshotPng(abs.slice(t.workdir.length + 1)).slice(), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': 'inline',
          'Cache-Control': 'private, no-cache',
        },
      });
    }
    // One folder of a Task's directory for the Files panel: folders first, then files.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/files\/tree$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const tree = st.files[t.project_id];
      if (!tree) return json(200, { files: [], reason: 'this directory is not in a Git working tree' });
      const dir = url.searchParams.get('dir') ?? '';
      if (dir && !isDir(t.project_id, dir)) return fail(404, 'folder not found');
      const prefix = dir ? `${dir}/` : '';
      const names = new Set(tree.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length).split('/')[0]));
      const files = [...names]
        .map((name) => ({ path: prefix + name, type: isDir(t.project_id, prefix + name) ? 'directory' : 'file' }))
        .sort((a, b) => (a.type === b.type ? (a.path < b.path ? -1 : 1) : a.type === 'directory' ? -1 : 1));
      return json(200, { files, reason: '' });
    }
    // The view route for a listed file: text made up from its path, enough for previews.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/files\/view\/(.+)$/)) && (method === 'GET' || method === 'HEAD')) {
      const t = find(decodeURIComponent(r[1]));
      const path = r[2].split('/').map(decodeURIComponent).join('/');
      // A file of the Project's specs repo folder (`?specs=1`): the feature's Markdown, as the specs repo holds it.
      if (t && url.searchParams.get('specs') === '1') {
        const md = new TextEncoder().encode(
          `# Feature: CSV export\n\n**Branch**: 004-csv-export\n\n## User scenarios\n\nA finance user picks a month range and\nthe columns, then downloads one CSV file.\n`,
        );
        return new Response(method === 'HEAD' ? null : md, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(md.length) },
        });
      }
      if (!t || !(st.files[t.project_id] ?? []).includes(path)) return fail(404, 'file not found');
      if (/\.png$/i.test(path))
        return new Response(method === 'HEAD' ? null : screenshotPng(path).slice(), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      // As the service types them (internal/web/files.go viewTypes): an HTML page as text/html; Markdown with headings.
      if (/\.(html?|md)$/i.test(path)) {
        const html = /\.html?$/i.test(path);
        const page = new TextEncoder().encode(
          html
            ? `<!doctype html>\n<title>${path}</title>\n<h1>${path}</h1>\n<p>A page of the mock project.</p>\n`
            : `# ${path}\n\nIntro.\n\n## Section\n\nText.\n\n### Detail\n\nMore text.\n`,
        );
        return new Response(method === 'HEAD' ? null : page, {
          status: 200,
          headers: {
            'Content-Type': html ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
            'Content-Length': String(page.length),
          },
        });
      }
      const text = `// ${path}\n${Array.from({ length: 40 }, (_, i) => `const line${i + 1} = ${JSON.stringify(`${path} `.repeat(i % 7 === 3 ? 12 : 1).trim())};`).join('\n')}\n`;
      const body = new TextEncoder().encode(text);
      return new Response(method === 'HEAD' ? null : body, {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(body.length) },
      });
    }
    // The `@` listing of a Task's directory, or of a Project's for a new Task that does not exist yet.
    if ((r = m(/^\/api\/(sessions|projects)\/([^/]+)\/files$/)) && method === 'GET') {
      const id = decodeURIComponent(r[2]);
      const projectId = r[1] === 'projects' ? st.projects.find((p) => p.id === id)?.id : find(id)?.project_id;
      if (!projectId) return fail(404, r[1] === 'projects' ? 'project not found' : 'session not found');
      const tree = st.files[projectId];
      if (!tree) return json(200, { files: [], reason: 'this directory is not in a Git working tree' });
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50));
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const candidates = new Set<string>();
      for (const f of tree) {
        candidates.add(f);
        for (let d = f.lastIndexOf('/'); d > 0; d = f.lastIndexOf('/', d - 1)) candidates.add(f.slice(0, d));
      }
      const score = (path: string) => {
        if (!q) return 0;
        const lower = path.toLowerCase();
        const base = lower.slice(lower.lastIndexOf('/') + 1);
        if (base.startsWith(q)) return 0;
        if (base.includes(q)) return 1;
        if (lower.includes(q)) return 2;
        // As the service: the letters in order, in the base name first, then across the path.
        const inOrder = (s: string) => {
          let j = 0;
          for (const ch of s) if (ch === q[j]) j++;
          return j === q.length;
        };
        return inOrder(base) ? 3 : inOrder(lower) ? 4 : -1;
      };
      const files = [...candidates]
        .map((path) => ({ path, s: score(path) }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => a.s - b.s || a.path.length - b.path.length || (a.path < b.path ? -1 : 1))
        .slice(0, limit)
        .map(({ path }) => ({ path, type: isDir(projectId, path) ? 'directory' : 'file' }));
      return json(200, { files, reason: '' });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/command$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (t.stage && t.stage !== 'active') return fail(409, `a ${t.stage} thread takes no messages`);
      const name = String(body.name ?? '');
      const offered = st.commands.find((c) => c.name === name);
      if (!offered) return fail(404, `/${name} is not one of this thread's commands`);
      if (offered.disabled_reason) return fail(409, offered.disabled_reason);
      // A read-only command answers with native text laid out for a terminal, and starts no turn.
      if (name === 'context') {
        const text =
          'Context Usage\n  ○ ○ ○ ◌ ◌ · · · · ·   gpt-6-luna · 17k/128k tokens (13%)\n  · · · · · · · · · ·   ○ System Prompt     9.5k   (7%)\n  · · · · · · · · · ·   · Free Space      104.8k  (82%)';
        const sub: Submission = {
          request_id: String(body.request_id ?? ''),
          status: 'accepted',
          time: now(),
          command_result: { kind: 'text', text },
        };
        t.last_submission = sub;
        broadcast('submission', { session_id: t.id, submission: sub }, t.id);
        return json(202, sub);
      }
      // Mode switches apply at once, mid-turn too, and add no transcript line.
      if (name === 'autopilot' || name === 'allow-all') {
        const arg = String(body.arguments ?? '')
          .trim()
          .toLowerCase();
        // As the service: while the setting is off, only leaving autopilot runs; any other word is an objective.
        if (name === 'autopilot' && !st.settings.autopilot && arg !== 'off')
          return fail(403, 'Autopilot is off. Turn it on in Settings → Features → Autopilot.');
        if (name === 'autopilot')
          touch(t, { execution: { known: true, mode: arg === 'off' ? 'interactive' : 'autopilot' } });
        else touch(t, { mode: arg === 'on' || (!arg && t.mode !== 'yolo') ? 'yolo' : 'safe' });
        const sub: Submission = { request_id: String(body.request_id ?? ''), status: 'accepted', time: now() };
        t.last_submission = sub;
        broadcast('submission', { session_id: t.id, submission: sub }, t.id);
        return json(202, sub);
      }
      if (busy(t)) return fail(409, 'the provider is still running a turn');
      // Compaction finishes before the reply and reports what it freed in a transcript notice.
      if (name === 'compact') {
        const used = t.context?.used ?? 84_300;
        const freed = Math.round(used * 0.6);
        touch(t, { context: { ...t.context, used: used - freed, limit: t.context?.limit ?? 200_000 } });
        pushItem(t, {
          id: nextId('n'),
          kind: 'notice',
          text: `Compacted the conversation · freed ${freed.toLocaleString('en-US')} tokens.`,
          time: now(),
        });
        const sub: Submission = {
          request_id: String(body.request_id ?? ''),
          status: 'accepted',
          time: now(),
          command_result: { kind: 'completed' },
        };
        t.last_submission = sub;
        broadcast('submission', { session_id: t.id, submission: sub }, t.id);
        return json(202, sub);
      }
      const extras = checkExtras(t, body);
      if (extras instanceof Response) return extras;
      const args = String(body.arguments ?? '').trim();
      const sub: Submission = { request_id: String(body.request_id ?? ''), status: 'accepted', time: now() };
      pushItem(t, {
        id: nextId('u'),
        kind: 'user',
        text: `/${name}${args ? ` ${args}` : ''}`,
        time: now(),
        ...(extras.attachments.length ? { attachments: extras.attachments } : {}),
      });
      t.last_submission = sub;
      touch(t, { state: 'working', state_detail: undefined, open: true });
      broadcast('submission', { session_id: t.id, submission: sub }, t.id);
      void reply(
        t,
        name === 'review'
          ? 'Reviewing the uncommitted changes. Two files differ from HEAD; the replay change is fine, the test could assert the order too.'
          : `Running /${name}${args ? ` with "${args}"` : ''}. On it.`,
      );
      return json(202, sub);
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/attachments$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (t.stage && t.stage !== 'active') return fail(409, `a ${t.stage} thread takes no attachments`);
      const bytes = raw ?? new Uint8Array();
      const sniffed = sniff(bytes);
      if ('status' in sniffed) return fail(sniffed.status, sniffed.error);
      const media = modelMedia(t);
      if (media && sniffed.mime.startsWith('image/') && !media.images)
        return fail(400, `${modelLabel(t)} does not accept images`);
      if (media && sniffed.mime === 'application/pdf' && !media.pdf)
        return fail(400, `${modelLabel(t)} does not accept PDF files`);
      const kind = sniffed.mime.startsWith('image/') ? 'png' : sniffed.mime === 'application/pdf' ? 'pdf' : 'txt';
      const name = (url.searchParams.get('name') ?? '').split('/').pop()?.trim().slice(0, 120) || 'file';
      const att = { id: nextId(`att-${kind}-`), name, mime: sniffed.mime, size: bytes.length };
      uploads.set(att.id, { ...att, task: t.id, bytes });
      return json(201, att);
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/attachments\/([^/]+)$/)) && method === 'GET') {
      const u = uploads.get(decodeURIComponent(r[2]));
      if (!u || u.task !== decodeURIComponent(r[1])) return fail(404, 'attachment not found');
      return new Response(u.bytes.slice(), {
        status: 200,
        headers: { 'Content-Type': u.mime, 'X-Content-Type-Options': 'nosniff' },
      });
    }

    // A background shell's output: two chunks, then nothing new; a running shell is never done. A jump
    // to the newest output answers with lines 961 to 1000, as if the log had 1000 lines.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/background-tasks\/([^/]+)\/output$/)) && method === 'GET') {
      const task = find(decodeURIComponent(r[1]))?.background_tasks?.tasks.find(
        (item) => item.id === decodeURIComponent(r![2]),
      );
      if (!task) return fail(404, 'background shell task not found');
      if (task.output_unreadable) return fail(404, "this command's output is not kept");
      if (url.searchParams.get('cursor')?.startsWith('latest:'))
        return json(200, {
          text: Array.from({ length: 40 }, (_, i) => `${task.id} output line ${961 + i}\n`).join(''),
          cursor: '2',
          more: false,
          done: task.status !== 'running',
        });
      const at = Number(url.searchParams.get('cursor') || 0);
      const text =
        at < 2 ? Array.from({ length: 40 }, (_, i) => `${task.id} output line ${at * 40 + i + 1}\n`).join('') : '';
      return json(200, {
        text,
        cursor: String(Math.min(at + 1, 2)),
        more: at < 1,
        done: at >= 1 && task.status !== 'running',
      });
    }
    // Stopping a background shell: accepted at once, reported as cancelled.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/background-tasks\/([^/]+)\/cancel$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      const id = decodeURIComponent(r[2]);
      if (!t?.background_tasks?.tasks.some((task) => task.id === id)) return fail(404, 'background task not found');
      t.background_tasks = {
        ...t.background_tasks,
        tasks: t.background_tasks.tasks.map((task) =>
          task.id === id ? { ...task, status: 'cancelled', ended_at: new Date().toISOString() } : task,
        ),
      };
      // The service sends the new list before it answers.
      broadcast('background_tasks', { session_id: t.id, background_tasks: t.background_tasks }, t.id);
      touch(t, {
        background_tasks_running: t.background_tasks.tasks.filter((task) => task.status === 'running').length,
      });
      return json(200, { accepted: true, background_tasks: t.background_tasks });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/(prompt|cancel|close)$/)) && method === 'POST') {
      const model = (body.settings as { model?: string } | undefined)?.model ?? find(decodeURIComponent(r[1]))?.model;
      const signedOut = r[2] === 'prompt' && account.refusal(customModel(model));
      if (signedOut) return signedOut;
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      switch (r[2]) {
        case 'prompt': {
          received.push({ route: 'prompt', session: t.id, body });
          if (t.stage && t.stage !== 'active') return fail(409, `a ${t.stage} thread takes no messages`);
          // As the service: blank text beside files or uploads goes as none; a step's Run gets its agent lines.
          const typed = String(body.text ?? '').trim() ? String(body.text) : '';
          const text = body.spec_step
            ? mockStepTurn(typed, st.settings, st.projects.find((p) => p.id === t.project_id)?.step_agents)
            : typed;
          const extras = checkExtras(t, body);
          if (extras instanceof Response) return extras;
          if (!text && !extras.files.length && !extras.attachments.length)
            return fail(400, 'prompt text, a file or an attachment is required');
          const withAttachments = extras.attachments.length ? { attachments: extras.attachments } : {};
          const sub = { request_id: String(body.request_id ?? ''), status: 'accepted' as const, time: now() };
          if (busy(t)) {
            if (body.mode === 'queue') {
              const queued: QueuedPrompt = {
                request_id: sub.request_id,
                text,
                queued_at: now(),
                ...(extras.files.length ? { files: extras.files } : {}),
                ...withAttachments,
              };
              t.queue = [...(t.queue ?? []), queued];
              touch(t, { queued: t.queue.length });
              broadcast('queue', { session_id: t.id, queue: t.queue, paused: !!t.queue_paused }, t.id);
              return json(202, { ...sub, status: 'queued' });
            }
            if (body.mode === 'steer') {
              // As with Copilot: a receipt until the provider records the message under the same ID.
              const steer: Item = {
                id: nextId('u'),
                kind: 'user',
                delivery: 'steer',
                text,
                time: now(),
                ...withAttachments,
              };
              pushItem(t, { ...steer, steer_status: 'accepted' });
              void wait(fastMs(2000, 200)).then(
                () => current() && pushItem(t, busy(t) ? steer : { ...steer, steer_status: 'not_delivered' }),
              );
              t.last_submission = sub;
              broadcast('submission', { session_id: t.id, submission: sub }, t.id);
              return json(202, sub);
            }
            return fail(409, 'a turn is already running in this session');
          }
          pushItem(t, { id: nextId('u'), kind: 'user', text, time: now(), ...withAttachments });
          t.last_submission = sub;
          touch(t, { state: 'working', state_detail: undefined, open: true });
          broadcast('submission', { session_id: t.id, submission: sub }, t.id);
          const specStep = st.settings.sdd_extension_steps ? /^\/speckit-([a-z]+)(?=\s|$)/.exec(text)?.[1] : undefined;
          if (specStep) {
            void specKitTurn(t, specStep);
            return json(202, sub);
          }
          void reply(
            t,
            t.id === 't-perf'
              ? Array.from(
                  { length: 26 },
                  (_, n) =>
                    `${n % 5 ? '' : `### Part ${n / 5 + 1}\n\n`}Step ${n + 1}: the \`pkg${n}\` exports are checked against every caller in the workspace, the unused ones are removed, the callers that re-export them are updated, and the package tests run again so nothing else moves while the rest of the audit continues.\n\n- \`pkg${n}/src/index.ts\` keeps \`pick\` and \`omit\`\n- the build and the tests pass`,
                ).join('\n\n')
              : `Looked into that. Here is what I found about "${text.slice(0, 40)}":\n\n- the change is small and covered by the existing tests\n- nothing else references \`replayModes\`\n\n\`\`\`go\nfunc (v *VTerm) replayFocusEvents(w io.Writer) error {\n\tif !v.focusEvents {\n\t\treturn nil\n\t}\n\t_, err := w.Write([]byte("\\x1b[?1004h"))\n\treturn err\n}\n\`\`\``,
          );
          return json(202, sub);
        }
        case 'cancel': {
          if (!busy(t)) return json(202, summary(t));
          for (const i of t.items)
            if (i.tool && (i.tool.status === 'running' || i.tool.status === 'pending'))
              pushItem(t, { ...i, tool: { ...i.tool, status: 'failed', output: 'cancelled' } });
          for (const s of t.subagents) setSubagent(t, s.id, 'cancelled');
          for (const i of t.interactions) if (i.state === 'pending') resolve(t, i, 'expired', 'Turn stopped');
          pushItem(t, { id: nextId('n'), kind: 'notice', text: 'Turn stopped.', time: now() });
          if (t.queue?.length) {
            t.queue_paused = true;
            broadcast('queue', { session_id: t.id, queue: t.queue, paused: true }, t.id);
          }
          touch(t, { state: 'cancelled', pending: 0, stop_reason: 'owner' });
          return json(202, summary(t));
        }
        case 'close':
          for (const s of t.subagents)
            setSubagent(
              t,
              s.id,
              s.status === 'idle' ? 'completed' : 'cancelled',
              s.status === 'idle' ? undefined : 'The session ended.',
            );
          touch(t, { state: 'closed', open: false, pending: 0 });
          return json(200, summary(t));
      }
    }

    if ((r = m(/^\/api\/sessions\/([^/]+)\/interactions\/([^/]+)$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      const i = t?.interactions.find((x) => x.id === decodeURIComponent(r![2]));
      if (!t || !i) return fail(404, 'interaction not found');
      received.push({ route: 'answer', session: t.id, body });
      if (i.state !== 'pending') return fail(409, 'already resolved');
      const reject =
        body.reject === true ||
        body.cancel === true ||
        (typeof body.decision === 'string' && !!i.options?.find((o) => o.id === body.decision)?.reject);
      const resolution =
        typeof body.decision === 'string'
          ? (i.options?.find((o) => o.id === body.decision)?.label ?? body.decision)
          : body.cancel === true
            ? 'cancelled'
            : i.secret && Array.isArray(body.answers)
              ? 'answered'
              : Array.isArray(body.answers)
                ? (body.answers as string[][]).flat().join(', ')
                : 'Declined';
      const next = resolve(t, i, reject ? 'rejected' : 'answered', resolution);
      touch(t, { state: 'working', pending: 0 });
      void reply(
        t,
        reject
          ? 'Understood, I will not do that. Wrapping up with what I have.'
          : 'Thanks. Applied that and finished the change.',
      );
      return json(200, next);
    }

    if ((r = m(/^\/api\/sessions\/([^/]+)\/changes$/))) {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const all = st.changes[t.project_id] ?? [];
      const mine = all.filter((f) => f.by?.includes(t.id));
      const turn = mine.filter((f) => f.turn?.includes(t.id));
      const p = st.projects.find((x) => x.id === t.project_id);
      const scope = url.searchParams.get('scope') ?? 'workspace';
      const files = scope === 'task' ? mine : scope === 'turn' ? turn : all;
      return json(200, {
        scope,
        label:
          scope === 'workspace'
            ? `Uncommitted changes in ${p?.name ?? t.workdir}, from any source, versus HEAD`
            : scope === 'turn'
              ? 'Files the agent edited in its latest turn, compared with HEAD.'
              : "Files this thread's agent edited, compared with HEAD. Changes made to them by anything else show too.",
        supported: true,
        counts: { task: mine.length, turn: turn.length, workspace: all.length },
        files: files.map(({ path: fp, status, additions, deletions, patch, committed }) => ({
          path: fp,
          status,
          additions,
          deletions,
          digest: `${patch.length}`,
          ...(scope !== 'workspace' && committed ? { committed } : {}),
        })),
        ...(scope !== 'workspace' && files.some((f) => f.committed)
          ? {
              commits: [
                { hash: '4c1d9e2', subject: 'test(vterm): replay focus events on redraw', files: 1 },
                { hash: '8a07b3f', subject: 'ci: pin Go 1.26.6 and race-test vterm', files: 1 },
              ],
            }
          : {}),
      });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/changes\/revert$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      const { path, hunk } = body as { path: string; hunk?: string };
      const list = t ? (st.changes[t.project_id] ?? []) : [];
      const f = list.find((x) => x.path === path && x.by?.includes(t!.id));
      if (!t || !f) return fail(400, 'path is not among the files this thread edited');
      // A hunk leaves the patch; the last one, or the whole file, takes the file off the list.
      const at = hunk ? f.patch.indexOf(hunk.split('\n')[0]) : -1;
      if (at >= 0) f.patch = f.patch.slice(0, at) + f.patch.slice(at + hunk!.length);
      if (!hunk || !f.patch.includes('\n@@')) st.changes[t.project_id] = list.filter((x) => x !== f);
      return json(200, { ok: true });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/changes\/file$/))) {
      const t = find(decodeURIComponent(r[1]));
      const f = t && (st.changes[t.project_id] ?? []).find((x) => x.path === url.searchParams.get('path'));
      if (!f) return fail(404, 'file not found');
      return json(200, f);
    }
    // The provider's estimate of one prompt on a credit-budget Thread (budget.go BudgetPrediction).
    if ((r = m(/^\/api\/sessions\/([^/]+)\/budget\/prediction$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      return json(200, t.budget?.credits && !t.budget.reached ? { credits: 4 } : {});
    }
    // The Tools panel's native reads and `/btw`: context categories, usage metrics and an aside answer.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/context$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const used = t.context?.used ?? 84_300;
      return json(200, {
        attribution: {
          model: 'mai-code-1.1-flash',
          model_source: 'autoResolved',
          total_tokens: used,
          limit: 200_000,
          prompt_token_limit: 168_000,
          compaction_threshold: 134_400,
          buffer_tokens: 32_000,
          compactions: 0,
          categories: {
            system_prompt: 6_200,
            custom_instructions: 3_100,
            system_tools: 14_800,
            mcp_tools: 9_600,
            messages: Math.max(0, used - 33_700),
            free_space: Math.max(0, 168_000 - used),
            buffer: 32_000,
          },
          entries: [
            { id: 'ci-agents', kind: 'Custom instructions', label: 'AGENTS.md', tokens: 2_400 },
            { id: 'ci-skill', kind: 'Custom instructions', label: 'uam skill', tokens: 700 },
            { id: 'mcp-gh', kind: 'MCP tools', label: 'github', tokens: 7_900 },
            { id: 'mcp-uam', kind: 'MCP tools', label: 'uam', tokens: 1_700 },
          ],
        },
      });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/context\/heaviest$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const used = t.context?.used ?? 84_300;
      return json(200, {
        heaviest: {
          total_tokens: used,
          messages: [
            { id: 'h1', role: 'tool', label: 'tool: view', tokens: Math.round(used * 0.18) },
            { id: 'h2', role: 'tool', label: 'tool: bash', tokens: Math.round(used * 0.11) },
            { id: 'h3', role: 'user', label: 'user', tokens: Math.round(used * 0.06) },
            { id: 'h4', role: 'assistant', label: 'assistant', tokens: Math.round(used * 0.04) },
            { id: 'h5', role: 'tool', label: 'skill: uam', tokens: Math.round(used * 0.03) },
          ],
        },
      });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/usage-metrics$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const model = {
        model: 'mai-code-1.1-flash',
        requests: 9,
        premium_request_cost: 0,
        ai_units: 1.84,
        input: 412_300,
        output: 6_420,
        cache_read: 318_000,
        cache_write: 0,
        token_details: [],
      };
      return json(200, {
        started_at: t.created_at,
        current_model: 'mai-code-1.1-flash',
        user_requests: 2,
        premium_request_cost: 0,
        api_duration_ms: 58_200,
        ai_units: 1.84,
        last_input: 82_100,
        last_output: 410,
        code_changes: { files: 2, added: 31, removed: 4 },
        token_details: [],
        models: [model],
        agents: [{ id: 'main', api_duration_ms: 58_200, ai_units: 1.84, models: [model] }],
      });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/time-split$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (!t.items.length)
        return json(200, {
          model_ms: null,
          model_calls: 0,
          local_ms: 0,
          local_runs: 0,
          waiting_ms: 0,
          waits: 0,
          tools: [],
        });
      return json(200, {
        model_ms: 252_000,
        model_calls: 47,
        local_ms: 411_000,
        local_runs: 112,
        waiting_ms: 178_000,
        waits: 3,
        tools: [
          { name: 'bash', ms: 340_000, runs: 38 },
          { name: 'edit', ms: 38_000, runs: 41 },
          { name: 'view', ms: 21_000, runs: 27 },
          { name: 'uam_receipts', ms: 12_000, runs: 6 },
          { name: 'glob', ms: 4_000, runs: 3 },
          { name: 'web_fetch', ms: 2_000, runs: 1 },
        ],
      });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/aside$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (!t.capabilities.aside) return fail(409, 'this provider does not support aside questions');
      // A follow-up carries the earlier asides; the mock answers it differently so both show.
      const question = String(body.question ?? '').trim();
      const followUp = question.startsWith('Earlier by-the-way questions');
      const text = followUp
        ? 'Yes. `TestDoctorDumbTerminal` sets `TERM=dumb` and checks the row reads `terminal  dumb · ASCII glyphs`; the probe never starts, so the test runs in a few milliseconds.'
        : 'Yes. With `TERM=dumb` the doctor never sends the CPR probe, so there is no 300 ms wait: `term.Describe()` returns `dumb · ASCII glyphs` straight from the environment.';
      const turn = [...t.items].reverse().find((i) => i.kind === 'user' && !i.delivery && !i.agent_id)?.id;
      const now = new Date().toISOString();
      const aside: Aside = {
        id: `aside-${Date.now()}`,
        question: String(body.typed ?? '').trim() || question,
        answer: text,
        asked_at: now,
        answered_at: now,
        ...(LIVE.includes(t.state) && { working: true }),
        ...(turn && { turn }),
      };
      (asides[t.id] ??= []).push(aside);
      broadcast('aside', { session_id: t.id, aside }, t.id);
      return json(200, { text, aside });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/asides$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      return json(200, { asides: asides[t.id] ?? [] });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/history$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      return historyPage(t.items, HELD, url);
    }
    // A turn's todo list as it left it, from `turnTodos`.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/turns\/([^/]+)\/todos$/)) && method === 'GET') {
      const kept = find(decodeURIComponent(r[1])) && st.turnTodos[decodeURIComponent(r[2])];
      return kept ? json(200, kept) : fail(404, 'no todo list was kept for that turn');
    }
    // Every list kept for a Task: the records of its turns in order, and the live list, which for a closed Task is the last one kept (the service's todos.json).
    if ((r = m(/^\/api\/sessions\/([^/]+)\/todos\/history$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const turns = (t.turn_timings ?? []).flatMap((tt) => st.turnTodos[tt.id] ?? []);
      const last = turns.at(-1);
      const live =
        t.turn_activity?.todos ??
        (last ? { known: true, touched: false, todos: last.todos, counts: last.counts } : null);
      return json(200, { live, turns });
    }
    // An item's body: whole, a clipped item's from `wholeTexts`.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/items\/([^/]+)$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      const agent = url.searchParams.get('agent_id') ?? '';
      const id = decodeURIComponent(r[2]);
      const found = t && (agent ? t.agentItems[agent] : t.items)?.find((i) => i.id === id);
      if (!t || !found) return fail(404, 'item is no longer retained');
      const { clipped: _c, ...item } = found;
      return json(200, {
        seq,
        epoch,
        session_id: t.id,
        agent_id: agent,
        item: id in st.wholeTexts ? { ...item, text: st.wholeTexts[id] } : item,
      });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/subagents\/([^/]+)\/history$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      const items = t?.agentItems[decodeURIComponent(r[2])];
      if (!t || !items) return fail(404, 'subagent not found');
      return historyPage(items, 0, url);
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/fusion$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      return json(200, { turns: t.fusionTurns ?? [] });
    }
    // Older subagents from "Copilot's record", one page, only when asked for.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/subagents$/)) && method === 'GET') {
      const t = find(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      if (!url.searchParams.get('before')) return fail(400, 'provide a subagents cursor');
      return json(200, { seq, epoch, representation: 'compact-v1', subagents: t.recordSubagents ?? [], before: '' });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/subagents\/([^/]+)$/))) {
      const t = find(decodeURIComponent(r[1]));
      const s = [...(t?.subagents ?? []), ...(t?.recordSubagents ?? [])].find(
        (x) => x.id === decodeURIComponent(r![2]),
      );
      if (!t || !s) return fail(404, 'subagent not found');
      return json(200, { seq, subagent: s, items: t.agentItems[s.id] ?? [] });
    }
    if ((r = m(/^\/api\/sessions\/([^/]+)\/subagents\/([^/]+)\/prompt$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      const s = t?.subagents.find((x) => x.id === decodeURIComponent(r![2]));
      if (!t || !s) return fail(404, 'subagent not found');
      const requestId = String(body.request_id ?? '');
      const recorded = followUps.get(requestId);
      if (recorded) return json(202, recorded);
      if (busy(t)) return fail(409, 'the thread is running a turn; wait for it to finish');
      if (s.status !== 'idle') return fail(409, `the subagent is ${s.status}; only an idle subagent takes a follow-up`);
      const sub: Submission = { request_id: requestId, status: 'accepted', time: now() };
      followUps.set(requestId, sub);
      setSubagent(t, s.id, 'running');
      pushItem(t, { id: nextId('u'), kind: 'user', text: String(body.text ?? ''), time: now(), agent_id: s.id });
      void followUp(t, s.id);
      return json(202, sub);
    }
    // Stopping one subagent: accepted at once, reported as cancelled.
    if ((r = m(/^\/api\/sessions\/([^/]+)\/subagents\/([^/]+)\/cancel$/)) && method === 'POST') {
      const t = find(decodeURIComponent(r[1]));
      const s = t?.subagents.find((x) => x.id === decodeURIComponent(r![2]));
      if (!t || !s) return fail(404, 'subagent not found');
      if (s.status !== 'running') return fail(409, `the subagent is ${s.status}`);
      setSubagent(t, s.id, 'cancelled', 'Stopped by you.');
      return json(
        200,
        t.subagents.find((x) => x.id === s.id),
      );
    }
    return fail(404, `mock: no route for ${method} ${path}`);
  }

  function resolve(t: MockTask, i: Interaction, state: Interaction['state'], resolution: string): Interaction {
    const next: Interaction = { ...i, state, resolution };
    t.interactions = t.interactions.map((x) => (x.id === i.id ? next : x));
    broadcast('interaction', { session_id: t.id, interaction: next }, t.id);
    return next;
  }

  return { received, broadcast, spec };
}

/** Mirrors the server's pendingAsk: the first pending permission, else the first pending question, yolo's own left out. */
function askOf(interactions: readonly Interaction[]): Ask | undefined {
  const waiting = interactions.filter((i) => i.state === 'pending' && !i.auto);
  const i = waiting.find((x) => x.kind === 'permission') ?? waiting[0];
  if (!i) return undefined;
  const line = (text = '') => text.trim().split('\n')[0] ?? '';
  if (i.kind === 'permission') return { kind: i.kind, title: i.title };
  // Copilot's own ask_user form (no source) with one field reads as a question.
  const askUser = i.elicitation?.mode === 'form' && !i.elicitation.source && i.questions?.length === 1;
  if (i.elicitation && !askUser) return { kind: i.kind, title: line(i.detail) || i.title };
  const q = i.questions?.[0];
  return { kind: i.kind, title: line(q?.text) || q?.header || i.title };
}

/** Mirrors the server's svgRoot: after a BOM, whitespace, `<?…?>`, `<!--…-->` and `<!…>`, does the text start with `<svg`? */
function svgRoot(text: string): boolean {
  let rest = text.slice(0, 64 << 10).replace(/^\ufeff/, '');
  for (;;) {
    rest = rest.replace(/^[ \t\r\n]+/, '');
    const end = rest.startsWith('<?') ? '?>' : rest.startsWith('<!--') ? '-->' : rest.startsWith('<!') ? '>' : '';
    if (!end) return rest.slice(0, 4).toLowerCase() === '<svg';
    const i = rest.indexOf(end);
    if (i < 0) return false;
    rest = rest.slice(i + end.length);
  }
}
