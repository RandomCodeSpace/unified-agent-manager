// Development-only: the Spec Kit / OpenSpec routes of the in-browser mock service (see install.ts). No Thread or
// Project has a spec tool unless `?mock&spec=<scenario>` gives every one the scenario, or a test sets one with
// `set`. Every other request to these routes answers 404, as an older service does.

import type {
  Item,
  SessionDetail,
  SpecFeature,
  SpecProblem,
  SpecSetup,
  SpecState,
  SpecStep,
  SpecThread,
  SpecTool,
  SpecToolStatus,
} from '../api';

export const SPEC_SCENARIOS = [
  'offer',
  'offer-openspec',
  'cli_missing',
  'cli_outside_path',
  'not_for_copilot',
  'skills_hidden',
  'store_elsewhere',
  'setup',
  'setup-both',
  'setup-fail',
  'constitution',
  'specify',
  'specify-running',
  'clarify',
  'analyze',
  'implement',
  'done',
  'openspec-apply',
  'disabled',
] as const;
export type SpecScenario = (typeof SPEC_SCENARIOS)[number];

const LABEL: Record<SpecTool, string> = { speckit: 'Spec Kit', openspec: 'OpenSpec' };
const FEATURE = 'specs/004-csv-export';
const CHANGE = 'openspec/changes/add-csv-export';

const SPECKIT_SETUP_NEW: SpecSetup = {
  kind: 'new',
  command: 'specify init --here --force --non-interactive --integration copilot --script sh',
  adds: ['.specify/ (scripts, templates, constitution)', '.github/skills/ (9 skills)'],
  first_step: 'constitution',
};
const SPECKIT_SETUP_EXISTING: SpecSetup = { ...SPECKIT_SETUP_NEW, kind: 'existing' };
const OPENSPEC_SETUP: SpecSetup = {
  kind: 'existing',
  command: 'openspec init --tools github-copilot --scope project --no-copilot-cloud --no-animation',
  adds: ['openspec/ (config, specs, changes)', '.agents/skills/ (7 skills)'],
  first_step: 'explore',
};
const ADD_COPILOT: SpecSetup = {
  kind: 'existing',
  command: 'specify integration install copilot --force',
  adds: ['.github/skills/ (9 skills)'],
  first_step: 'constitution',
};

function tool(
  t: SpecTool,
  over: Partial<Omit<SpecToolStatus, 'tool' | 'label'>> = {},
  problem: SpecProblem = '',
): SpecToolStatus {
  return {
    tool: t,
    label: LABEL[t],
    configured: true,
    cli: { found: true, path: t === 'speckit' ? '/usr/local/bin/specify' : '/usr/local/bin/openspec' },
    copilot_skills: true,
    problem,
    can_setup: false,
    ...over,
  };
}

const SK_STEPS: [string, string, boolean][] = [
  ['constitution', 'Constitution', false],
  ['specify', 'Specify', false],
  ['clarify', 'Clarify', true],
  ['plan', 'Plan', false],
  ['tasks', 'Tasks', false],
  ['analyze', 'Analyze', true],
  ['implement', 'Implement', false],
  ['converge', 'Converge', false],
];
const OPEN_QUESTIONS = ['Which date format does the file use?', 'Are archived reports included?'];
const SK_GROUPS = [
  { title: 'Setup', done: 3, total: 3 },
  { title: 'Foundational', done: 4, total: 4 },
  { title: 'US1 Export a month', done: 7, total: 11 },
  { title: 'US2 Date range', done: 0, total: 8 },
  { title: 'US3 Column picker', done: 0, total: 6 },
];

/** A Spec Kit feature at `current`: the steps before it done, the ones after pending. */
function speckitFeature(current: string, running: boolean): SpecFeature {
  const at = SK_STEPS.findIndex(([id]) => id === current);
  const complete = current === 'done';
  const steps: SpecStep[] = SK_STEPS.map(([id, label, optional], i) => {
    const done = complete || i < at;
    const step: SpecStep = {
      id,
      label,
      optional,
      state: done ? 'done' : i === at ? (running ? 'running' : 'current') : 'pending',
    };
    if (id === 'constitution' && done) {
      step.summary = 'v1.0.0';
      step.files = ['.specify/memory/constitution.md'];
    }
    if (id === 'specify' && done) {
      step.summary = '3 stories · 9 requirements';
      step.files = [`${FEATURE}/spec.md`];
    }
    if (id === 'clarify') {
      if (done) step.summary = '2 answered';
      else if (i === at) {
        step.summary = '2 open in spec.md';
        step.files = [`${FEATURE}/spec.md`];
        step.open = OPEN_QUESTIONS;
      }
    }
    if (id === 'plan') {
      step.summary = done ? '2 contracts' : 'plan.md, research.md, data-model.md';
      if (done) step.files = [`${FEATURE}/plan.md`, `${FEATURE}/research.md`, `${FEATURE}/data-model.md`];
    }
    if (id === 'tasks' && done) {
      step.summary = '32 tasks · 5 phases · 9 can run in parallel';
      step.files = [`${FEATURE}/tasks.md`];
    }
    if (id === 'analyze' && done) step.summary = '1 high finding fixed';
    if (id === 'implement' && (done || i === at)) step.summary = complete ? '32 of 32 tasks' : '14 of 32 tasks';
    return step;
  });
  const next = SK_STEPS[at];
  const after = SK_STEPS[at + 1];
  return {
    id: '004-csv-export',
    dir: FEATURE,
    current: complete ? 'converge' : current,
    running,
    steps,
    next:
      complete || !next
        ? null
        : {
            step: next[0],
            command: `/speckit-${next[0]}`,
            label: `Run ${next[1]}`,
            ...(next[2] && after && { skip_to: after[0] }),
          },
    blockers: current === 'clarify' ? [{ kind: 'clarifications', count: 2 }] : [],
    tasks:
      current === 'implement' || complete
        ? complete
          ? { done: 32, total: 32, groups: SK_GROUPS.map((g) => ({ ...g, done: g.total })) }
          : { done: 14, total: 32, groups: SK_GROUPS }
        : null,
    complete,
  };
}

function openspecApply(running: boolean): SpecFeature {
  const done = (id: string, label: string, summary: string, files?: string[]): SpecStep => ({
    id,
    label,
    state: 'done',
    ...(summary && { summary }),
    ...(files && { files }),
  });
  return {
    id: 'add-csv-export',
    dir: CHANGE,
    current: 'apply',
    running,
    steps: [
      done('proposal', 'Proposal', '', [`${CHANGE}/proposal.md`]),
      done('specs', 'Specs', '', [`${CHANGE}/specs/reports/spec.md`]),
      done('design', 'Design', '', [`${CHANGE}/design.md`]),
      done('tasks', 'Tasks', '9 tasks in 3 groups', [`${CHANGE}/tasks.md`]),
      { id: 'apply', label: 'Apply', state: running ? 'running' : 'current', summary: '5 of 9 tasks' },
      { id: 'archive', label: 'Archive', state: 'pending', summary: 'Merges the deltas into openspec/specs/reports' },
    ],
    next: { step: 'archive', command: '/openspec-archive-change', label: 'Run Archive' },
    blockers: [],
    tasks: {
      done: 5,
      total: 9,
      groups: [
        { title: '1. Export endpoint', done: 4, total: 4 },
        { title: '2. Report page', done: 1, total: 3 },
        { title: '3. Docs', done: 0, total: 2 },
      ],
    },
    deltas: [{ capability: 'reports', added: 1, modified: 1, removed: 0, renamed: 0 }],
    complete: false,
  };
}

/** The spec steps the Thread's messages ran: each owner message that starts with a tool's skill command. */
function ranSteps(items: Item[]): string[] {
  return items.flatMap((i) => {
    const m = i.kind === 'user' ? /^\/(?:speckit|openspec)-([a-z-]+)/.exec(i.text ?? '') : null;
    return m ? [m[1]] : [];
  });
}

interface Context {
  thread: SpecThread | null;
  ran: string[];
  live: boolean;
  /** The tool set up in the Project through the setup route. */
  setUp?: SpecTool;
  dismissed: boolean;
}

function scenarioState(scenario: SpecScenario, c: Context): SpecState {
  if (scenario === 'disabled') return { enabled: false };
  const accepted = (t: SpecTool): SpecThread => ({ mode: 'accepted', tool: t, ran: c.ran });
  const offered = (t: SpecTool): SpecThread => c.thread ?? { mode: 'offered', tool: t };
  const sk = (problem: SpecProblem = '', over: Partial<SpecToolStatus> = {}) => tool('speckit', over, problem);
  const os = (problem: SpecProblem = '', over: Partial<SpecToolStatus> = {}) => tool('openspec', over, problem);
  const with_ = (
    t: SpecTool,
    tools: SpecToolStatus[],
    thread: SpecThread | null,
    feature: SpecFeature | null = null,
  ) => ({
    enabled: true,
    tool: t,
    tools,
    setup_dismissed: c.dismissed,
    thread,
    feature,
  });
  if (c.setUp) {
    const thread = c.thread ?? accepted(c.setUp);
    const feature =
      c.setUp === 'speckit' && thread.mode === 'accepted'
        ? speckitFeature(c.ran.includes('constitution') ? 'specify' : 'constitution', c.live)
        : null;
    return with_(c.setUp, [c.setUp === 'speckit' ? sk() : os()], thread, feature);
  }
  switch (scenario) {
    case 'offer':
    case 'offer-openspec': {
      const t: SpecTool = scenario === 'offer' ? 'speckit' : 'openspec';
      const thread = offered(t);
      // Accepted, the Thread starts on Specify (Propose); once it ran, Spec Kit moves on to Clarify.
      const feature =
        t === 'speckit' && thread.mode === 'accepted' && c.ran.includes('specify')
          ? speckitFeature('clarify', c.live)
          : null;
      return with_(t, [t === 'speckit' ? sk() : os()], thread, feature);
    }
    case 'cli_missing':
      return with_('openspec', [os('cli_missing', { cli: { found: false } })], offered('openspec'));
    case 'cli_outside_path':
      return with_(
        'openspec',
        [os('cli_outside_path', { cli: { found: false, path: '~/.local/share/pnpm/openspec' } })],
        offered('openspec'),
      );
    case 'not_for_copilot':
      return with_(
        'speckit',
        [sk('not_for_copilot', { copilot_skills: false, setup: ADD_COPILOT })],
        offered('speckit'),
      );
    case 'skills_hidden':
      return with_('speckit', [sk('skills_hidden')], offered('speckit'));
    case 'store_elsewhere':
      return with_('openspec', [os('store_elsewhere')], offered('openspec'));
    case 'setup':
    case 'setup-fail':
      return {
        enabled: true,
        tool: '',
        tools: [
          sk('', { configured: false, copilot_skills: false, can_setup: !c.dismissed, setup: SPECKIT_SETUP_NEW }),
        ],
        setup_dismissed: c.dismissed,
        thread: c.thread,
        feature: null,
      };
    case 'setup-both':
      return {
        enabled: true,
        tool: '',
        tools: [
          sk('', { configured: false, copilot_skills: false, can_setup: !c.dismissed, setup: SPECKIT_SETUP_EXISTING }),
          os('', { configured: false, copilot_skills: false, can_setup: !c.dismissed, setup: OPENSPEC_SETUP }),
        ],
        setup_dismissed: c.dismissed,
        thread: c.thread,
        feature: null,
      };
    case 'openspec-apply':
      return with_('openspec', [os()], { ...accepted('openspec'), change: 'add-csv-export' }, openspecApply(true));
    case 'specify-running':
      return with_('speckit', [sk()], accepted('speckit'), speckitFeature('specify', true));
    default:
      return with_('speckit', [sk()], accepted('speckit'), speckitFeature(scenario, c.live));
  }
}

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export function specMock({
  task,
  live,
  enabled,
  scenario,
}: {
  task: (id: string) => SessionDetail | undefined;
  live: (t: SessionDetail) => boolean;
  enabled: () => boolean;
  /** `?mock&spec=<scenario>`: every Thread and Project has it. */
  scenario: string | null;
}) {
  const all = SPEC_SCENARIOS.find((s) => s === scenario);
  const byThread = new Map<string, SpecScenario>();
  const byProject = new Map<string, SpecScenario>();
  const threads = new Map<string, SpecThread>();
  const dismissed = new Set<string>();
  const setUp = new Map<string, SpecTool>();
  const forThread = (t: SessionDetail) => byThread.get(t.id) ?? byProject.get(t.project_id) ?? all;
  const state = (s: SpecScenario, c: Context): SpecState => (enabled() ? scenarioState(s, c) : { enabled: false });
  const threadState = (t: SessionDetail, s: SpecScenario) =>
    state(s, {
      thread: threads.get(t.id) ?? null,
      ran: ranSteps(t.items),
      live: live(t),
      setUp: setUp.get(t.project_id),
      dismissed: dismissed.has(t.project_id),
    });
  return {
    /** Gives one Thread (or, with `project`, every Thread of a Project and its drafts) a scenario. */
    set(id: string, s: SpecScenario, project = false) {
      (project ? byProject : byThread).set(id, s);
    },
    route(method: string, path: string, body: Record<string, unknown>): Response | null {
      let m = /^\/api\/sessions\/([^/]+)\/spec(\/check)?$/.exec(path);
      if (m) {
        const t = task(decodeURIComponent(m[1]));
        const s = t && forThread(t);
        if (!t || !s) return json(404, { error: 'mock: no spec route' });
        if (method === 'GET' || (m[2] && method === 'POST')) return json(200, threadState(t, s));
        if (method !== 'POST') return null;
        const action = String(body.action ?? '');
        const current = threadState(t, s);
        const chosen = (current.tool || 'speckit') as SpecTool;
        if (action === 'accept' || action === 'decline')
          threads.set(t.id, { mode: action === 'accept' ? 'accepted' : 'declined', tool: chosen });
        else if (action === 'skip') {
          const prior = threads.get(t.id) ?? { mode: 'accepted' as const, tool: chosen };
          threads.set(t.id, { ...prior, skipped: [...(prior.skipped ?? []), String(body.step ?? '')] });
        } else return json(400, { error: `unknown action ${JSON.stringify(action)}` });
        return json(200, threadState(t, s));
      }
      m = /^\/api\/projects\/([^/]+)\/spec(\/setup)?$/.exec(path);
      if (!m) return null;
      const id = decodeURIComponent(m[1]);
      const s = byProject.get(id) ?? all;
      if (!s) return json(404, { error: 'mock: no spec route' });
      const projectState = () =>
        state(s, { thread: null, ran: [], live: false, setUp: setUp.get(id), dismissed: dismissed.has(id) });
      if (m[2]) {
        if (method !== 'POST') return null;
        const chosen = body.tool === 'openspec' ? 'openspec' : 'speckit';
        if (s === 'setup-fail')
          return json(200, {
            ok: false,
            exit_code: 1,
            stderr_tail: 'Error: the folder is not writable',
            state: projectState(),
          });
        setUp.set(id, chosen);
        return json(200, { ok: true, exit_code: 0, stderr_tail: '', state: projectState() });
      }
      if (method === 'GET') {
        const st = projectState();
        return json(200, { ...st, thread: undefined, feature: undefined });
      }
      if (method === 'POST' && body.action === 'dismiss_setup') {
        dismissed.add(id);
        return json(204);
      }
      return null;
    },
  };
}
