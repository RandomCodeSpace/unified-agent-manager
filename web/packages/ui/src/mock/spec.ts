// Development-only: the Spec Kit / OpenSpec routes of the in-browser mock service (see install.ts). No Thread or
// Project has a spec tool unless `?mock&spec=<scenario>` gives every one the scenario, or a test sets one with
// `set`. Every other request to these routes answers 404, as an older service does.

import { DEFAULT_SDD_FIRST } from '../api';
import type {
  Item,
  SessionDetail,
  Settings,
  SpecOrgFile,
  SpecOrgKind,
  SpecCommandSet,
  SpecFeature,
  SpecIssue,
  SpecIssueRef,
  SpecHook,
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
  'store_elsewhere',
  'unsupported_version',
  'unsupported_version-unknown',
  'reload_error',
  'setup',
  'setup-both',
  'setup-fail',
  'setup-conflict',
  'setup-org',
  'setup-org-kept',
  'setup-org-error',
  'constitution',
  'specify',
  'specify-running',
  'clarify',
  'tasks',
  'analyze',
  'implement',
  'done',
  'openspec-apply',
  'extensions',
  'extensions-blocked',
  'extensions-suggestions',
  'agents-analyze',
  'agents-ended',
  'agents-implement',
  'disabled',
  // `?mock&specauto` gives its Threads these (install.ts): Plan sent by itself, Assisted waiting, Analyze's blocker.
  'auto-run',
  'auto-question',
  'auto-blocker',
] as const;
export type SpecScenario = (typeof SPEC_SCENARIOS)[number];

const LABEL: Record<SpecTool, string> = { speckit: 'Spec Kit', openspec: 'OpenSpec' };
/** The versions the service's fixtures were set up with, and the ranges it reads. */
const VERSION: Record<SpecTool, string> = { speckit: '1.5.1', openspec: '2.4.1' };
const SUPPORTED: Record<SpecTool, string> = { speckit: '1.x', openspec: '2.x' };
const FEATURE = 'specs/004-csv-export';
const CHANGE = 'openspec/changes/add-csv-export';

// As the service's set-up previews (internal/spectools): an init only while the tool is not configured.
const SPECKIT_SETUP_NEW: SpecSetup = {
  mode: 'init',
  kind: 'new',
  command: 'specify init --here --force --non-interactive --integration copilot --script sh',
  adds: ['.specify/', '.github/skills/ (9 skills)'],
  first_step: 'constitution',
};
const SPECKIT_SETUP_EXISTING: SpecSetup = { ...SPECKIT_SETUP_NEW, kind: 'existing' };
const OPENSPEC_SETUP: SpecSetup = {
  mode: 'init',
  kind: 'existing',
  command: 'openspec init --tools github-copilot --scope project --no-copilot-cloud --no-animation',
  adds: ['openspec/', '.github/skills/'],
  first_step: 'explore',
};
const ADD_COPILOT: SpecSetup = {
  mode: 'add_copilot',
  kind: 'existing',
  command: 'specify integration install copilot --force',
  adds: ['.github/skills/ (9 skills)'],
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
    version: VERSION[t],
    supported: SUPPORTED[t],
    can_setup: false,
    ...over,
  };
}

/** A tool the folder does not use and whose CLI is not on PATH, as the service lists it beside the other. */
const absent = (t: SpecTool): SpecToolStatus =>
  tool(t, { configured: false, cli: { found: false }, copilot_skills: false, version: '' });

/** Both tools, Spec Kit first, as the service lists them: `one` as given, the other absent unless given too. */
function both(one: SpecToolStatus, other?: SpecToolStatus): SpecToolStatus[] {
  const sk = one.tool === 'speckit' ? one : (other ?? absent('speckit'));
  const os = one.tool === 'openspec' ? one : (other ?? absent('openspec'));
  return [sk, os];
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

/**
 * A Spec Kit feature at `current`, past the optional steps the Thread skipped: the steps before it done (or skipped),
 * the ones after pending. `id` '' is the Thread before its first feature: the service's next step is Specify.
 */
function speckitFeature(current: string, running: boolean, skipped: string[] = [], id = '004-csv-export'): SpecFeature {
  let at = SK_STEPS.findIndex(([step]) => step === current);
  while (at >= 0 && skipped.includes(SK_STEPS[at][0])) at++;
  const complete = current === 'done';
  const steps: SpecStep[] = SK_STEPS.map(([id, label, optional], i) => {
    const done = complete || i < at;
    const step: SpecStep = {
      id,
      label,
      optional,
      state: skipped.includes(id)
        ? 'skipped'
        : done
          ? 'done'
          : i === at
            ? running
              ? 'running'
              : 'current'
            : 'pending',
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
  const now = complete ? '' : (next?.[0] ?? '');
  return {
    id,
    dir: id ? FEATURE : '',
    current: now,
    running,
    steps,
    ...(!complete &&
      next && {
        next: {
          step: next[0],
          command: `/speckit-${next[0]}`,
          label: `Run ${next[1]}`,
          ...(next[2] && after && { skip_to: after[0] }),
        },
      }),
    ...(now === 'clarify' && { blockers: [{ kind: 'clarifications', count: 2 }] }),
    ...((now === 'implement' || complete) && {
      tasks: complete
        ? { done: 32, total: 32, groups: SK_GROUPS.map((g) => ({ ...g, done: g.total })) }
        : { done: 14, total: 32, groups: SK_GROUPS },
    }),
    complete,
  };
}

/** An OpenSpec Thread before its first change: the artifact steps of `spec-driven`, Proposal next. */
function openspecNone(): SpecFeature {
  const steps: SpecStep[] = [
    ['proposal', 'Proposal'],
    ['specs', 'Specs'],
    ['design', 'Design'],
    ['tasks', 'Tasks'],
    ['apply', 'Apply'],
    ['archive', 'Archive'],
  ].map(([id, label], i) => ({ id, label, state: i ? 'pending' : 'current' }));
  return {
    id: '',
    dir: '',
    current: 'proposal',
    running: false,
    steps,
    next: { step: 'proposal', command: '/openspec-propose', label: 'Run Proposal' },
    complete: false,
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
    next: { step: 'apply', command: '/openspec-apply-change add-csv-export', label: 'Run Apply' },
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

/** The first-step texts as the service reads them while the owner never set them: the defaults. */
export const FIRST_DEFAULTS = {
  sdd_speckit_first_existing: DEFAULT_SDD_FIRST.speckit_existing,
  sdd_speckit_first_new: DEFAULT_SDD_FIRST.speckit_new,
  sdd_openspec_first_existing: DEFAULT_SDD_FIRST.openspec_existing,
  sdd_openspec_first_new: DEFAULT_SDD_FIRST.openspec_new,
} satisfies Partial<Settings>;

/** The org files' Settings defaults the `setup-org` scenarios start with (`orgSettings`), as an owner behind a firewall sets them. */
export const ORG_DEFAULTS = {
  sdd_found: { speckit: true, openspec: true },
  sdd_speckit_constitution: 'https://git.corp.example/eng/standards/raw/constitution.md',
  sdd_speckit_catalogs: '~/org/extension-catalogs.yml',
  sdd_openspec_config: 'https://git.corp.example/eng/standards/raw/openspec-config.yaml',
  ...FIRST_DEFAULTS,
} satisfies Partial<Settings>;

/** The step agents the `agents-…` scenarios start with: one Plugin agent, one gone, two User ones. */
export const STEP_AGENT_SETTINGS: Partial<Settings> = {
  sdd_found: { speckit: true, openspec: true },
  sdd_step_agents: true,
  sdd_step_agent_map: {
    'speckit.clarify': 'research-kit:researcher',
    'speckit.analyze': 'spec-critic',
    'speckit.implement': 'implementer',
    'speckit.implement.test': 'tester',
    'openspec.apply': 'implementer',
  },
};

/** The agents Copilot lists outside a Project, and a Project's own, for the step agents tables. */
export const MOCK_STEP_AGENTS = [
  { id: 'implementer', name: 'implementer', source: 'user', path: '~/.copilot/agents/implementer.agent.md' },
  { id: 'tester', name: 'tester', source: 'user', path: '~/.copilot/agents/tester.agent.md' },
  { id: 'research-kit:researcher', name: 'researcher', source: 'plugin' },
];
export const MOCK_PROJECT_STEP_AGENTS = [
  ...MOCK_STEP_AGENTS,
  { id: 'reviewer', name: 'reviewer', source: 'project', path: '.github/agents/reviewer.agent.md' },
];

/** The Settings that start a scenario: the org defaults for the `setup-org` and `extensions` ones, the step agents for the `agents` ones, none for any other. */
export function orgSettings(scenario: string | null): Partial<Settings> {
  if (scenario?.startsWith('agents')) return STEP_AGENT_SETTINGS;
  return scenario?.startsWith('setup-org') || scenario?.startsWith('extensions') ? ORG_DEFAULTS : {};
}

/** A step's turn with the agent lines the service adds (SpecStepTurn): Settings' agents under the Project's own rows, a missing agent left out. */
export function mockStepTurn(text: string, settings: Settings, project?: Record<string, string>): string {
  const m = /^\/speckit-([a-z]+)(?=\s|$)/.exec(text);
  if (!m || !settings.sdd_step_agents) return text;
  const pick = (key: string) =>
    project && Object.hasOwn(project, key) ? project[key] : settings.sdd_step_agent_map?.[key];
  const name = (id?: string) => (id ? MOCK_PROJECT_STEP_AGENTS.find((a) => a.id === id)?.name : undefined);
  const key = `speckit.${m[1]}`;
  const step = name(pick(key));
  const lines = [step && `Use the \`${step}\` agent for this step.`];
  if (m[1] === 'implement') {
    const test = name(pick(`${key}.test`));
    lines.push(test && `Give test tasks to the \`${test}\` agent.`);
  }
  const out = lines.filter(Boolean);
  return out.length ? `${text.trimEnd()}\n\n${out.join('\n')}` : text;
}

/** The message each Thread of an `agents-…` scenario last sent. */
export function agentsScenarioMessage(scenario: string | null): string | null {
  if (scenario === 'agents-analyze' || scenario === 'agents-ended')
    return '/speckit-analyze\n\nUse the `reviewer` agent for this step.';
  if (scenario === 'agents-implement')
    return '/speckit-implement\n\nUse the `implementer` agent for this step.\nGive test tasks to the `tester` agent.';
  return null;
}

/** Today at a clock time, for a subagent start. */
function today(h: number, m: number, s: number): string {
  const d = new Date();
  d.setHours(h, m, s, 0);
  return d.toISOString();
}

/** As the service's table: each org file, its tool, the Settings default it takes and where it goes. */
const ORG_FILES: { kind: SpecOrgKind; tool: SpecTool; label: string; setting: keyof Settings; target: string }[] = [
  {
    kind: 'constitution',
    tool: 'speckit',
    label: 'Constitution',
    setting: 'sdd_speckit_constitution',
    target: '.specify/memory/constitution.md',
  },
  {
    kind: 'extension_catalogs',
    tool: 'speckit',
    label: 'Extension catalogs',
    setting: 'sdd_speckit_catalogs',
    target: '.specify/extension-catalogs.yml',
  },
  {
    kind: 'openspec_config',
    tool: 'openspec',
    label: 'Project config',
    setting: 'sdd_openspec_config',
    target: 'openspec/config.yaml',
  },
];

/** A setup's org files: one per default set for the tool; `kept` names the targets the Project already has. */
function orgFiles(t: SpecTool, settings: Settings, kept: SpecOrgKind[]): SpecOrgFile[] {
  return ORG_FILES.flatMap((f) => {
    const source = settings[f.setting];
    if (f.tool !== t || typeof source !== 'string' || !source) return [];
    return [
      {
        kind: f.kind,
        label: f.label,
        source,
        origin: source.startsWith('https://') ? 'address' : 'file',
        target: f.target,
        state: kept.includes(f.kind) ? 'kept' : 'add',
      },
    ];
  });
}

interface Context {
  /** The Thread's own record, once it answered the offer or skipped a step. */
  thread: SpecThread | null;
  ran: string[];
  live: boolean;
  /** The tool set up in the Project through the setup route. */
  setUp?: SpecTool;
  dismissed: boolean;
  settings: Settings;
}

/** The service's state for a Thread: its record, and the progress of the tool it uses. */
function threadState(t: SpecTool, tools: SpecToolStatus[], c: Context, thread: SpecThread, feature?: SpecFeature) {
  return {
    enabled: true,
    tool: t,
    tools,
    setup_dismissed: c.dismissed,
    thread,
    ...(feature && { feature }),
  };
}

function scenarioState(scenario: SpecScenario, c: Context): SpecState {
  if (scenario === 'disabled') return { enabled: false };
  // A Thread's record is the full one the service keeps: its mode and tool, the steps it ran and those it skipped,
  // and the GitLab issue its first step started from.
  const record = (t: SpecTool, mode: SpecThread['mode']): SpecThread => ({
    mode,
    tool: t,
    ...(c.ran.length && { ran: c.ran }),
    ...(c.thread?.skipped && { skipped: c.thread.skipped }),
    ...(c.thread?.change && { change: c.thread.change }),
    ...(c.thread?.issue && { issue: c.thread.issue }),
    ...(c.thread?.hold && { hold: true }),
  });
  const accepted = (t: SpecTool) => record(t, c.thread?.mode ?? 'accepted');
  const offered = (t: SpecTool) => record(t, c.thread?.mode ?? 'offered');
  const skipped = c.thread?.skipped ?? [];
  const sk = (problem: SpecProblem = '', over: Partial<SpecToolStatus> = {}) => tool('speckit', over, problem);
  const os = (problem: SpecProblem = '', over: Partial<SpecToolStatus> = {}) => tool('openspec', over, problem);
  // Every configured tool has progress, as the service reads it: a Thread before its first feature is at Specify.
  const first = (t: SpecTool) => (t === 'speckit' ? speckitFeature('specify', c.live, skipped, '') : openspecNone());
  const offer = (t: SpecTool, problem: SpecProblem = '', over: Partial<SpecToolStatus> = {}) =>
    threadState(t, both(tool(t, over, problem)), c, offered(t), first(t));
  if (c.setUp) {
    const t = c.setUp;
    const thread = accepted(t);
    const feature =
      t === 'speckit'
        ? speckitFeature(c.ran.includes('constitution') ? 'specify' : 'constitution', c.live, skipped)
        : openspecNone();
    return threadState(t, both(t === 'speckit' ? sk() : os()), c, thread, feature);
  }
  const unconfigured = (tools: SpecToolStatus[]): SpecState => ({
    enabled: true,
    tool: '',
    tools,
    setup_dismissed: c.dismissed,
    ...(c.thread && { thread: c.thread }),
  });
  const setup = (s: SpecSetup): Partial<SpecToolStatus> => ({
    configured: false,
    copilot_skills: false,
    can_setup: !c.dismissed,
    ...(!c.dismissed && { setup: s }),
  });
  switch (scenario) {
    case 'offer':
    case 'offer-openspec': {
      const t: SpecTool = scenario === 'offer' ? 'speckit' : 'openspec';
      const thread = offered(t);
      // Accepted, the Thread starts on Specify (Propose); once it ran, Spec Kit moves on to Clarify.
      const feature =
        t === 'speckit' && c.ran.includes('specify') ? speckitFeature('clarify', c.live, skipped) : first(t);
      return threadState(t, both(t === 'speckit' ? sk() : os()), c, thread, feature);
    }
    case 'cli_missing':
      return offer('openspec', 'cli_missing', { cli: { found: false } });
    case 'cli_outside_path':
      return offer('openspec', 'cli_outside_path', { cli: { found: false, path: '~/.local/share/pnpm/openspec' } });
    case 'not_for_copilot':
      return offer('speckit', 'not_for_copilot', { copilot_skills: false, setup: ADD_COPILOT });
    case 'unsupported_version':
    case 'unsupported_version-unknown': {
      // As the service: the steps still read from the files, with no next step to run.
      const { next: _, ...feature } = speckitFeature('clarify', c.live, skipped);
      const version = scenario === 'unsupported_version' ? '2.0.0' : '';
      return threadState('speckit', both(sk('unsupported_version', { version })), c, accepted('speckit'), feature);
    }
    case 'reload_error':
      return offer('openspec', 'cli_missing', { cli: { found: false } });
    case 'store_elsewhere':
      return offer('openspec', 'store_elsewhere');
    case 'setup':
    case 'setup-fail':
    case 'setup-conflict':
      return unconfigured(both(sk('', setup(SPECKIT_SETUP_NEW))));
    case 'setup-org':
    case 'setup-org-kept':
    case 'setup-org-error': {
      const kept: SpecOrgKind[] = scenario === 'setup-org-kept' ? ['constitution'] : [];
      const files = orgFiles('speckit', c.settings, kept);
      return unconfigured(
        both(sk('', setup({ ...SPECKIT_SETUP_EXISTING, ...(files.length && { org_files: files }) }))),
      );
    }
    case 'setup-both':
      return unconfigured(both(sk('', setup(SPECKIT_SETUP_EXISTING)), os('', setup(OPENSPEC_SETUP))));
    case 'openspec-apply':
      return threadState(
        'openspec',
        both(os()),
        c,
        { ...accepted('openspec'), change: 'add-csv-export' },
        openspecApply(true),
      );
    case 'extensions':
    case 'extensions-blocked':
    case 'extensions-suggestions':
      // A Spec Kit Project whose Thread is at Analyze; its extensions come with the state (`specMock`'s `extensions`).
      return threadState('speckit', both(sk()), c, accepted('speckit'), speckitFeature('analyze', c.live, skipped));
    case 'auto-run':
      return threadState(
        'speckit',
        both(sk()),
        c,
        { ...accepted('speckit'), auto_sent: ['plan'] },
        speckitFeature('plan', c.live, skipped),
      );
    case 'auto-question':
      return threadState(
        'speckit',
        both(sk()),
        c,
        {
          ...accepted('speckit'),
          wait: {
            kind: 'question',
            next: 'plan',
            after: 'clarify',
            reason: "Clarify's reply asks you whether archived reports are included",
          },
        },
        speckitFeature('plan', c.live, skipped),
      );
    case 'auto-blocker':
      return threadState(
        'speckit',
        both(sk()),
        c,
        {
          ...accepted('speckit'),
          critical: 2,
          wait: { kind: 'held', next: 'implement', after: 'analyze', reason: 'Analyze found 2 critical issues' },
        },
        {
          ...speckitFeature('implement', c.live, skipped),
          blockers: [{ kind: 'critical_issues', count: 2 }],
        },
      );
    case 'specify-running':
      return threadState('speckit', both(sk()), c, accepted('speckit'), speckitFeature('specify', true, skipped));
    // Send steps to agents: Analyze runs with reviewer started; Analyze ended without it; Implement runs with two.
    case 'agents-analyze':
      return {
        ...threadState('speckit', both(sk()), c, accepted('speckit'), speckitFeature('analyze', true, skipped)),
        step_agents: {
          step: 'analyze',
          agents: [{ kind: 'step', name: 'reviewer', started_at: today(11, 2, 12) }],
          ended: false,
        },
      };
    case 'agents-ended':
      return {
        ...threadState('speckit', both(sk()), c, accepted('speckit'), speckitFeature('implement', false, skipped)),
        step_agents: { step: 'analyze', agents: [{ kind: 'step', name: 'reviewer' }], ended: true },
      };
    case 'agents-implement':
      return {
        ...threadState('speckit', both(sk()), c, accepted('speckit'), speckitFeature('implement', true, skipped)),
        step_agents: {
          step: 'implement',
          agents: [
            { kind: 'step', name: 'implementer', started_at: today(11, 20, 6) },
            { kind: 'test', name: 'tester', started_at: today(11, 26, 20) },
            { kind: 'parallel', name: 'implementer', none: true },
          ],
          ended: false,
        },
      };
    default:
      return threadState('speckit', both(sk()), c, accepted('speckit'), speckitFeature(scenario, c.live, skipped));
  }
}

const hook = (
  when: SpecHook['when'],
  step: string,
  extension: string,
  name: string,
  optional: boolean,
  prompt?: string,
  description?: string,
): SpecHook => ({
  extension,
  command: `speckit.${extension}.${name}`,
  skill: `speckit-${extension}-${name}`,
  optional,
  when,
  step,
  ...(prompt && { prompt }),
  ...(description && { description }),
});

/** The hooks the git and agent-context extensions register, as `.specify/extensions.yml` lists them in the mock. */
const MOCK_HOOKS: SpecHook[] = [
  hook('before', 'constitution', 'git', 'initialize', false, undefined, 'Initialize Git repository'),
  hook('before', 'specify', 'git', 'feature', false, undefined, 'Create feature branch before specification'),
  hook('after', 'specify', 'git', 'commit', true, 'Commit specification changes?', 'Auto-commit after specification'),
  hook('after', 'specify', 'agent-context', 'update', true, undefined, 'Refresh agent context after specification'),
  hook('after', 'clarify', 'git', 'commit', true, 'Commit clarification changes?', 'Auto-commit after clarification'),
  hook('after', 'plan', 'git', 'commit', true, 'Commit plan changes?', 'Auto-commit after implementation planning'),
  hook('after', 'plan', 'agent-context', 'update', true, undefined, 'Refresh agent context after planning'),
  hook('after', 'tasks', 'git', 'commit', true, 'Commit task changes?', 'Auto-commit after task generation'),
  hook('after', 'analyze', 'git', 'commit', true, 'Commit analysis results?', 'Auto-commit after analysis'),
  hook('before', 'implement', 'git', 'commit', false, undefined, 'Auto-commit before implementation'),
  hook(
    'after',
    'implement',
    'git',
    'commit',
    true,
    'Commit implementation changes?',
    'Auto-commit after implementation',
  ),
];

const set = (id: string, name: string, newThread: boolean, commands: [string, string][]): SpecCommandSet => ({
  id,
  name,
  new_thread: newThread,
  commands: commands.map(([cmd, description]) => ({
    command: `speckit.${id}.${cmd}`,
    skill: `speckit-${id}-${cmd}`,
    description,
  })),
});

/** The command sets of the bug, github and assess extensions. */
const MOCK_SETS: SpecCommandSet[] = [
  set('bug', 'Bug Triage Workflow', true, [
    ['assess', 'Assess a bug report against the codebase'],
    ['fix', 'Apply the remediation from a bug assessment'],
    ['test', 'Validate that a fixed bug is resolved'],
  ]),
  set('github', 'GitHub Integration', false, [['taskstoissues', 'Convert tasks into GitHub issues']]),
  set('assess', 'Idea Assessment Pipeline', true, [
    ['intake', 'Capture a raw idea'],
    ['research', 'Gather evidence'],
    ['define', 'Define the problem'],
    ['shape', 'Shape a concept'],
    ['decide', 'Apply a go or kill gate'],
  ]),
];

/**
 * With Settings → SDD's extension steps on, a Spec Kit Thread's state as the service adds them: each step's hooks and
 * those that ran (the automatic ones of the steps done), the optional hooks at the boundary after the last step done,
 * and the command sets.
 */
export function withExtensionSteps(st: SpecState): SpecState {
  const f = st.feature;
  if (!st.enabled || st.tool !== 'speckit' || !f || !st.thread) return st;
  const steps = f.steps.map((s) => {
    const skills = [...new Set(MOCK_HOOKS.filter((h) => h.step === s.id).map((h) => h.skill))];
    const ran = s.state === 'done' ? MOCK_HOOKS.filter((h) => h.step === s.id && !h.optional).length : 0;
    return skills.length ? { ...s, hooks: skills.length, hooks_ran: ran } : s;
  });
  const end = f.current ? steps.findIndex((s) => s.id === f.current) : steps.length;
  const prev = steps
    .slice(0, end)
    .reverse()
    .find((s) => s.state === 'done')?.id;
  const offered = MOCK_HOOKS.filter((h) => h.optional && h.when === 'after' && h.step === prev);
  // A running Implement runs its git commit hook first.
  const hook = f.running && f.current === 'implement' ? { running_hook: 'speckit-git-commit' } : {};
  return {
    ...st,
    feature: { ...f, steps, ...(offered.length && { offered }), ...hook },
    hooks: MOCK_HOOKS,
    command_sets: MOCK_SETS,
  };
}

/** A Project's state has neither a Thread's record nor progress. */
function projectView({ thread: _, feature: __, ...st }: SpecState): SpecState {
  return st;
}

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** From issue's GitLab project, and the issues glab "reads" there (`?mock&spec=…&issues=1`). */
const ISSUE_PROJECT = 'finance/ledger-app';
const issueAddress = (iid: number) => `https://git.corp.example/${ISSUE_PROJECT}/-/issues/${iid}`;
const CSV_ISSUE: Omit<SpecIssue, 'iid' | 'url' | 'state'> = {
  title: 'Export the monthly report as CSV',
  labels: ['feature', 'reports', 'finance'],
  description:
    'Finance asks for the monthly report as a CSV file so they can reconcile in their own sheets.\n\nThey need a date range, a column picker, and ISO 8601 dates.',
  project: ISSUE_PROJECT,
};
const MOCK_ISSUES: Record<number, SpecIssue> = {
  128: { ...CSV_ISSUE, iid: 128, url: issueAddress(128), state: 'opened' },
  130: { ...CSV_ISSUE, iid: 130, url: issueAddress(130), state: 'closed' },
};

/** As the service reads a ref: `#N`, `N` or the issue's address in the Project's own GitLab project. */
function mockIssue(ref: string): { code: number; body: SpecIssue | { error: string } } {
  const r = ref.trim();
  const m =
    /^#?(\d{1,12})$/.exec(r) ??
    new RegExp(`^https://git\\.corp\\.example/${ISSUE_PROJECT}/-/issues/(\\d{1,12})/?$`, 'i').exec(r);
  if (!m) {
    if (r.includes('://'))
      return { code: 400, body: { error: `That issue is not in ${ISSUE_PROJECT}. Enter an issue of this Project.` } };
    return { code: 400, body: { error: "Enter an issue number, such as #128, or the issue's address." } };
  }
  const iid = Number(m[1]);
  if (iid === 77) return { code: 403, body: { error: 'The glab account for git.corp.example cannot see issue #77.' } };
  const issue = MOCK_ISSUES[iid];
  return issue ? { code: 200, body: issue } : { code: 404, body: { error: `No issue #${iid} in ${ISSUE_PROJECT}.` } };
}

export function specMock({
  task,
  live,
  enabled,
  settings,
  scenario,
  extensions,
  decorate = (st) => st,
}: {
  /** A Project's specs repo, read into a state as the service does (mock/specs-repo.ts). */
  decorate?: (st: SpecState, projectId: string) => SpecState;
  task: (id: string) => SessionDetail | undefined;
  live: (t: SessionDetail) => boolean;
  enabled: () => boolean;
  settings: () => Settings;
  /** `?mock&spec=<scenario>`: every Thread and Project has it. */
  scenario: string | null;
  /** The `extensions` scenarios: a Project's installed Spec Kit extensions, undefined for one without Spec Kit. */
  extensions?: { on: boolean; of: (projectId: string) => { id: string; name: string }[] | undefined };
}) {
  const scenarioAll = SPEC_SCENARIOS.find((s) => s === scenario);
  /** `?mock&issues=1`: glab is signed in for every Project's GitLab host. */
  const glab = new URLSearchParams(window.location.search).get('issues') === '1';
  /** The scenario every Project has, but none for a Project the extensions scenarios give no Spec Kit. */
  const allFor = (projectId: string) => (extensions?.on && !extensions.of(projectId) ? undefined : scenarioAll);
  /** The state with the Project's installed extensions, where the extensions scenarios give it Spec Kit. */
  const withExtensions = (st: SpecState, projectId: string): SpecState => {
    const installed = st.enabled && st.tool === 'speckit' ? extensions?.of(projectId) : undefined;
    return installed ? { ...st, extensions: installed } : st;
  };
  const byThread = new Map<string, SpecScenario>();
  const byProject = new Map<string, SpecScenario>();
  const threads = new Map<string, SpecThread>();
  const dismissed = new Set<string>();
  const setUp = new Map<string, SpecTool>();
  /** The Projects whose setup an org file stopped once (`setup-org-error`): the next try goes through. */
  const orgFailed = new Set<string>();
  const forThread = (t: SessionDetail) => byThread.get(t.id) ?? byProject.get(t.project_id) ?? allFor(t.project_id);
  const state = (s: SpecScenario, c: Context): SpecState => (enabled() ? scenarioState(s, c) : { enabled: false });
  const stateOf = (t: SessionDetail, s: SpecScenario) => {
    const st = withExtensions(
      state(s, {
        thread: threads.get(t.id) ?? null,
        ran: ranSteps(t.items),
        live: live(t),
        setUp: setUp.get(t.project_id),
        dismissed: dismissed.has(t.project_id),
        settings: settings(),
      }),
      t.project_id,
    );
    return decorate(settings().sdd_extension_steps ? withExtensionSteps(st) : st, t.project_id);
  };
  const projectStateOf = (id: string, s: SpecScenario) =>
    decorate(
      withExtensions(
        state(s, {
          thread: null,
          ran: [],
          live: false,
          setUp: setUp.get(id),
          dismissed: dismissed.has(id),
          settings: settings(),
        }),
        id,
      ),
      id,
    );
  return {
    /** A Project's spec state as its GET answers it; undefined where it has none. */
    projectState(id: string): SpecState | undefined {
      const s = byProject.get(id) ?? allFor(id);
      return s && projectView(projectStateOf(id, s));
    },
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
        if (method === 'GET') return json(200, stateOf(t, s));
        if (m[2] && method === 'POST') {
          // A busy Thread's check reads the state again but cannot reload its skills now.
          const reload = s === 'reload_error' && {
            reload_error: 'skills and agents were not reloaded: the thread is busy',
          };
          return json(200, { ...stateOf(t, s), ...reload });
        }
        if (method !== 'POST') return null;
        const action = String(body.action ?? '');
        const current = stateOf(t, s);
        if (!current.enabled) return json(200, current);
        // As the service: accept needs a configured tool, and a decline without one declines the setup offer;
        // reoffer undoes a decline; only Spec Kit's Clarify and Analyze are skipped.
        const issue = body.issue as SpecIssueRef | undefined;
        if (issue !== undefined && action !== 'accept' && action !== 'issue')
          return json(400, { error: 'only accept and issue take an issue' });
        if (issue && (!settings().sdd_gitlab_issues || !glab))
          return json(409, { error: 'starting from GitLab issues is off in Settings' });
        if (action === 'clear_issue') {
          if (current.thread?.ran?.some((r) => r === 'specify' || r === 'propose'))
            return json(409, { error: 'the issue went with the first step already' });
          const { issue: _, ...rest } = current.thread ?? { mode: 'offered' as const };
          threads.set(t.id, rest);
          return json(200, stateOf(t, s));
        }
        if (action === 'issue') {
          if (!issue) return json(400, { error: 'issue needs the issue' });
          if (current.thread?.mode !== 'accepted')
            return json(409, { error: 'the thread does not use a spec workflow' });
          threads.set(t.id, { ...current.thread, issue: { iid: issue.iid, url: issue.url } });
          return json(200, stateOf(t, s));
        }
        if (action === 'accept' || action === 'decline') {
          if (!current.tool && action === 'accept')
            return json(409, { error: 'neither Spec Kit nor OpenSpec is set up in this folder' });
          if (!current.tool && !current.tools?.some((x) => x.can_setup))
            return json(409, { error: 'neither Spec Kit nor OpenSpec is set up or can be set up in this folder' });
          const tool = current.thread?.tool ?? (current.tool || undefined);
          threads.set(t.id, {
            ...current.thread,
            mode: action === 'accept' ? 'accepted' : 'declined',
            ...(tool && { tool }),
            ...(issue && { issue: { iid: issue.iid, url: issue.url } }),
          });
        } else if (action === 'reoffer') {
          const record = threads.get(t.id);
          if (record?.mode === 'declined') {
            const history = !!(record.change || record.ran?.length || record.skipped?.length);
            if ((record.tool && record.tool === current.tool) || history)
              threads.set(t.id, { ...record, mode: 'offered' });
            else threads.delete(t.id);
          }
        } else if (action === 'skip') {
          const step = String(body.step ?? '');
          if (current.thread?.mode !== 'accepted')
            return json(409, { error: 'the thread does not use a spec workflow' });
          if (current.thread.tool !== 'speckit' || (step !== 'clarify' && step !== 'analyze'))
            return json(400, { error: "only Spec Kit's clarify and analyze steps can be skipped" });
          const skipped = current.thread.skipped ?? [];
          threads.set(t.id, { ...current.thread, skipped: skipped.includes(step) ? skipped : [...skipped, step] });
        } else if (action === 'hook') {
          // As the service: a hook sent from More steps, with its step and phase; the mock records nothing.
          if (!settings().sdd_extension_steps || current.thread?.mode !== 'accepted')
            return json(409, { error: 'the thread shows no Spec Kit extension steps' });
        } else if (action === 'hold' || action === 'resume') {
          if (current.thread?.mode !== 'accepted')
            return json(409, { error: 'the thread does not use a spec workflow' });
          threads.set(t.id, { ...current.thread, hold: action === 'hold' });
        } else
          return json(400, {
            error: 'action must be accept, decline, reoffer, skip, issue, clear_issue, hook, hold or resume',
          });
        return json(200, stateOf(t, s));
      }
      m = /^\/api\/projects\/([^/]+)\/spec\/issue$/.exec(path);
      if (m) {
        const id = decodeURIComponent(m[1]);
        if (!(byProject.get(id) ?? allFor(id))) return json(404, { error: 'mock: no spec route' });
        const on = enabled() && !!settings().sdd_gitlab_issues && glab;
        if (method === 'GET') return json(200, on ? { available: true, project: ISSUE_PROJECT } : { available: false });
        if (method !== 'POST') return null;
        if (!on) return json(409, { error: 'This Project cannot start from GitLab issues.' });
        const read = mockIssue(String(body.ref ?? ''));
        return json(read.code, read.body);
      }
      m = /^\/api\/projects\/([^/]+)\/spec(\/setup)?$/.exec(path);
      if (!m) return null;
      const id = decodeURIComponent(m[1]);
      const s = byProject.get(id) ?? allFor(id);
      if (!s) return json(404, { error: 'mock: no spec route' });
      const projectState = () => projectStateOf(id, s);
      if (m[2]) {
        if (method !== 'POST') return null;
        const chosen = body.tool === 'openspec' ? 'openspec' : 'speckit';
        // Set up elsewhere since the page read the Project: the service refuses a second init.
        if (s === 'setup-conflict') return json(409, { error: `${LABEL[chosen]} is already set up in this Project` });
        if (s === 'setup-fail')
          return json(200, {
            ok: false,
            exit_code: 1,
            stderr_tail: 'Error: the folder is not writable',
            state: projectState(),
          });
        // As the service: org files are an init's, and each kind belongs to one tool.
        const org = body.org_files;
        if (org !== undefined) {
          if (typeof org !== 'object' || org === null || Array.isArray(org) || body.mode !== 'init')
            return json(400, { error: 'org_files apply to an init only' });
          for (const kind of Object.keys(org))
            if (!ORG_FILES.some((f) => f.kind === kind && f.tool === chosen))
              return json(400, { error: `org_files: ${kind} is not a ${LABEL[chosen]} file` });
        }
        if (s === 'setup-org-error' && !orgFailed.has(id)) {
          orgFailed.add(id);
          return json(200, {
            ok: false,
            exit_code: 0,
            stderr_tail: '',
            state: projectState(),
            org_error: { kind: 'constitution', stage: 'fetch', message: 'connection refused (git.corp.example:443)' },
          });
        }
        setUp.set(id, chosen);
        // As the service: a tool set up clears the Project's Not in this Project.
        if (body.mode === 'init') dismissed.delete(id);
        return json(200, { ok: true, exit_code: 0, stderr_tail: '', state: projectState() });
      }
      if (method === 'GET') return json(200, projectView(projectState()));
      if (method === 'POST' && body.action === 'dismiss_setup') {
        if (!enabled()) return json(200, { enabled: false });
        dismissed.add(id);
        return json(204);
      }
      if (method === 'POST' && body.action === 'offer_setup') {
        if (!enabled()) return json(200, { enabled: false });
        dismissed.delete(id);
        const { thread: _, feature: __, ...st } = projectState();
        return json(200, st);
      }
      return null;
    },
  };
}
