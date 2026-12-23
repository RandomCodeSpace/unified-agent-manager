// Development-only: the Spec Kit extensions routes of the in-browser mock service (see install.ts). They answer only
// under `?mock&spec=extensions` (two org catalogs, one search only), `?mock&spec=extensions-blocked` (the search-only
// catalog fails to load) or `?mock&spec=extensions-suggestions` (suggestions on, with GitHub Issues Sync built in); any
// other scenario answers 404, as an older service does. The suggestions route answers only under the last.

import type {
  Project,
  SpecExtension,
  SpecExtensionCatalog,
  SpecExtensions,
  SpecState,
  SpecSuggestion,
  SpecSuggestions,
} from '../api';

export const EXTENSION_SCENARIOS = ['extensions', 'extensions-blocked', 'extensions-suggestions'] as const;

const CATALOGS: SpecExtensionCatalog[] = [
  {
    name: 'platform',
    url: 'https://git.corp.example/eng/spec-kit/platform-catalog.json',
    install_allowed: true,
    error: '',
  },
  {
    name: 'security',
    url: 'https://git.corp.example/security/spec-kit/catalog.json',
    install_allowed: false,
    error: '',
  },
];

type Entry = Omit<SpecExtension, 'installed_in' | 'installed_version' | 'installable'>;

const entry = (
  id: string,
  name: string,
  version: string,
  author: string,
  description: string,
  category: string,
  effect: string,
  source: string,
  commands: number,
  hooks: number,
): Entry => ({
  id,
  name,
  version,
  description,
  author,
  category,
  effect,
  source,
  builtin: source === 'builtin',
  commands,
  hooks,
  license: source === 'builtin' ? 'MIT' : 'Proprietary',
  repository: source === 'builtin' ? '' : `https://git.corp.example/spec-kit/${id}`,
});

/** As the service orders them: the org catalogs by priority, then name; then the ones built into `specify` 1.5.1. */
const ENTRIES: Entry[] = [
  entry(
    'corp-api',
    'Corp API Standards',
    '3.0.0',
    'Architecture',
    'Checks plans against the API design guide before Tasks.',
    'process',
    'read-only',
    'platform',
    1,
    1,
  ),
  entry(
    'corp-jira',
    'Corp Jira Sync',
    '0.9.2',
    'Developer Experience',
    'Links each feature to its Jira epic and keeps task status in step.',
    'integration',
    'read-write',
    'platform',
    2,
    2,
  ),
  entry(
    'corp-secreview',
    'Corp Security Review',
    '2.3.0',
    'Platform Security',
    'Adds a threat-model checklist to Plan and a security gate before Implement.',
    'process',
    'read-write',
    'platform',
    2,
    1,
  ),
  entry(
    'corp-relnotes',
    'Corp Release Notes',
    '1.4.1',
    'Developer Experience',
    'Writes release notes from finished features in the house format.',
    'docs',
    'read-only',
    'security',
    1,
    0,
  ),
  entry(
    'bug',
    'Bug Triage Workflow',
    '1.0.2',
    'spec-kit-core',
    'Assess, fix and validate bug reports against the codebase, one report per bug.',
    'process',
    'read-write',
    'builtin',
    3,
    0,
  ),
  entry(
    'git',
    'Git Branching Workflow',
    '1.0.11',
    'spec-kit-core',
    'Feature branch creation, numbering, templating, validation and Git remote detection.',
    'core',
    'read-write',
    'builtin',
    2,
    3,
  ),
  entry(
    'assess',
    'Idea Assessment Pipeline',
    '1.0.3',
    'spec-kit-core',
    'Assess an idea before spec-driven development: intake, research, define, shape, decide.',
    'process',
    'read-write',
    'builtin',
    5,
    0,
  ),
];

/** Built into `specify` under `?mock&spec=extensions-suggestions` only, after Git Branching Workflow. */
const GITHUB_ISSUES = entry(
  'gh-issues',
  'GitHub Issues Sync',
  '1.2.0',
  'spec-kit-core',
  'Opens a GitHub issue per feature and ticks it off from tasks.md.',
  'integration',
  'read-write',
  'builtin',
  2,
  1,
);

type Suggested = Pick<SpecSuggestion, 'id' | 'by' | 'reason' | 'facts'>;

/** What the service suggests for each Spec Kit Project, in its order (rules' reasons say what matched). */
const SUGGESTED: Record<string, Suggested[]> = {
  p1: [
    {
      id: 'gh-issues',
      by: 'facts',
      reason: "Matches this Project's git host, CI files and issue templates.",
      facts: ['github.com remote', '.github/ISSUE_TEMPLATE', '.github/workflows'],
    },
    {
      id: 'bug',
      by: 'utility',
      reason: '9 of the last 22 threads here fixed reported bugs; this gives them one flow.',
      facts: ['.github/ISSUE_TEMPLATE', '9 of the last 22 threads fixed bugs'],
    },
    {
      id: 'corp-api',
      by: 'facts',
      reason: "Matches this Project's API files and languages.",
      facts: ['api/openapi.yaml', 'Go 41%'],
    },
    {
      id: 'assess',
      by: 'utility',
      reason: 'Several threads here started from a loose idea; this shapes one before Specify.',
      facts: ['4 of the last 22 threads worked on docs'],
    },
  ],
  p3: [
    {
      id: 'bug',
      by: 'facts',
      reason: "Matches this Project's issue templates.",
      facts: ['.gitlab/issue_templates'],
    },
  ],
};

/** The mock catalog content's hash, which a suggestion change must name. */
const MOCK_CATALOG = 'mock-catalog-1';

/** The mock Projects without Spec Kit: listed, but not to be picked. */
const NO_SPECKIT = new Set(['p2']);

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export function extensionsMock({
  projects,
  enabled,
  state,
  scenario,
  suggest = () => false,
}: {
  projects: () => Project[];
  /** The Spec Kit and OpenSpec switch in Settings. */
  enabled: () => boolean;
  /** The "Suggest extensions for each Project" switch in Settings. */
  suggest?: () => boolean;
  /** A Project's spec state, as the change's answer carries it. */
  state: (projectId: string) => SpecState | undefined;
  /** `?mock&spec=<scenario>`. */
  scenario: string | null;
}) {
  const on = EXTENSION_SCENARIOS.some((s) => s === scenario);
  const blocked = scenario === 'extensions-blocked';
  const suggesting = scenario === 'extensions-suggestions';
  /** The suggestions marked "Not useful", by Project, as `source:id`. */
  const dismissed = new Map<string, string[]>();
  /** What each Spec Kit Project has installed, by id. */
  const installed = new Map<string, string[]>([
    ['p1', ['git', 'corp-secreview', 'corp-jira']],
    ['p3', ['corp-jira']],
  ]);
  const speckit = (p: Project) => !p.scratch && !NO_SPECKIT.has(p.id);
  const catalogs = (): SpecExtensionCatalog[] =>
    CATALOGS.map((c) =>
      blocked && c.name === 'security' ? { ...c, error: 'connection refused (git.corp.example:443)' } : c,
    );
  const entries = () => {
    const failed = new Set(catalogs().flatMap((c) => (c.error ? [c.name] : [])));
    const all = suggesting ? ENTRIES.flatMap((e) => (e.id === 'git' ? [e, GITHUB_ISSUES] : [e])) : ENTRIES;
    return all.filter((e) => !failed.has(e.source));
  };
  const installable = (e: Entry) => e.builtin || !!CATALOGS.find((c) => c.name === e.source)?.install_allowed;
  /** The Project's suggestions as the service answers them: installed ones leave, dismissed ones move to `dismissed`. */
  const suggestions = (projectId: string): SpecSuggestions => {
    const out: SpecSuggestions = {
      on: true,
      catalog: MOCK_CATALOG,
      checked_at: new Date().toISOString(),
      note: '',
      catalogs: catalogs(),
      suggestions: [],
      dismissed: [],
    };
    for (const s of SUGGESTED[projectId] ?? []) {
      const e = entries().find((x) => x.id === s.id);
      if (!e || installed.get(projectId)?.includes(e.id)) continue;
      const row: SpecSuggestion = { ...e, installable: installable(e), installed_in: [], installed_version: '', ...s };
      (dismissed.get(projectId)?.includes(`${e.source}:${e.id}`) ? out.dismissed : out.suggestions).push(row);
    }
    return out;
  };
  const list = (project: string | null): SpecExtensions => ({
    found: true,
    catalogs: catalogs(),
    extensions: entries().map((e) => {
      const has = installed.get(project ?? '')?.includes(e.id);
      return {
        ...e,
        installable: installable(e),
        installed_in: [...installed].flatMap(([id, ids]) => (ids.includes(e.id) ? [id] : [])),
        installed_version: project && has ? e.version : '',
      };
    }),
    projects: projects()
      .filter((p) => !p.scratch)
      .map((p) => ({
        id: p.id,
        name: p.name,
        speckit: speckit(p),
        installed: installed.get(p.id)?.length ?? 0,
        ...(suggesting &&
          suggest() &&
          speckit(p) &&
          SUGGESTED[p.id] && { suggested: suggestions(p.id).suggestions.length }),
      })),
    note: '',
  });
  return {
    /** A Spec Kit Project's installed extensions, for its spec state; undefined outside these scenarios or without Spec Kit. */
    of(projectId: string): { id: string; name: string }[] | undefined {
      const p = projects().find((x) => x.id === projectId);
      if (!on || !p || !speckit(p)) return undefined;
      return (installed.get(projectId) ?? []).map((id) => ({
        id,
        name: entries().find((e) => e.id === id)?.name ?? id,
      }));
    },
    /** Whether these scenarios are on: a Project without Spec Kit then has no spec state. */
    on,
    route(method: string, url: URL, body: Record<string, unknown>): Response | null {
      const path = url.pathname;
      if (path === '/api/spec/extensions') {
        if (!on) return json(404, { error: 'mock: no extensions route' });
        if (method !== 'GET') return null;
        // As the service with the switch off: nothing is read, and the note says why.
        if (!enabled())
          return json(200, {
            found: false,
            catalogs: [],
            extensions: [],
            projects: [],
            note: 'Spec Kit and OpenSpec are off in Settings',
          });
        const project = url.searchParams.get('project');
        if (project && !projects().some((p) => p.id === project && !p.scratch))
          return json(404, { error: 'no such project', code: 'not_found' });
        return json(200, list(project));
      }
      const s = /^\/api\/projects\/([^/]+)\/spec\/suggestions$/.exec(path);
      if (s) {
        if (!suggesting) return json(404, { error: 'mock: no suggestions route' });
        const id = decodeURIComponent(s[1]);
        const project = projects().find((p) => p.id === id && !p.scratch);
        if (!project) return json(404, { error: 'project not found', code: 'not_found' });
        const off = !enabled() || !suggest() || !speckit(project);
        if (method === 'GET')
          return json(
            200,
            off ? { on: false, catalog: '', note: '', catalogs: [], suggestions: [], dismissed: [] } : suggestions(id),
          );
        if (method !== 'POST') return null;
        if (off) return json(409, { error: 'extension suggestions are off in Settings' });
        if (body.action !== 'dismiss' && body.action !== 'undo')
          return json(400, { error: 'action must be dismiss or undo' });
        if (body.catalog !== MOCK_CATALOG)
          return json(409, { error: 'the extension catalogs changed; read the suggestions again' });
        const key = `${String(body.source)}:${String(body.id)}`;
        const keys = (dismissed.get(id) ?? []).filter((k) => k !== key);
        dismissed.set(id, body.action === 'dismiss' ? [...keys, key] : keys);
        return new Response(null, { status: 204 });
      }
      const m = /^\/api\/projects\/([^/]+)\/spec\/extensions$/.exec(path);
      if (!m) return null;
      if (!on) return json(404, { error: 'mock: no extensions route' });
      if (method !== 'POST') return null;
      const id = decodeURIComponent(m[1]);
      const project = projects().find((p) => p.id === id);
      if (!project) return json(404, { error: 'no such project' });
      if (!speckit(project)) return json(409, { error: 'Spec Kit is not set up in this Project' });
      const ext = String(body.id ?? '');
      const has = installed.get(id) ?? [];
      const done = () => json(200, { ok: true, exit_code: 0, stderr_tail: '', state: state(id) });
      if (body.action === 'install') {
        if (has.includes(ext)) return json(409, { error: `${ext} is already installed in this Project` });
        const e = entries().find((x) => x.id === ext && x.source === body.source);
        if (!e) return json(400, { error: `no extension ${ext} in ${String(body.source)}` });
        if (!e.builtin && !CATALOGS.find((c) => c.name === e.source)?.install_allowed)
          return json(409, { error: `${e.source} allows search only` });
        if (body.version && body.version !== e.version)
          return json(409, { error: `${e.source} now lists version ${e.version} of ${e.id}` });
        // As Spec Kit 1.5.1 answers an extension that needs a newer CLI.
        if (ext === 'corp-api')
          return json(200, {
            ok: false,
            exit_code: 1,
            stderr_tail: 'Error: corp-api 3.0.0 requires Spec Kit >=1.6.0 (installed: 1.5.1)\n',
            state: state(id),
          });
        installed.set(id, [...has, ext]);
        return done();
      }
      if (body.action === 'remove') {
        if (!has.includes(ext)) return json(409, { error: `${ext} is not installed in this Project` });
        installed.set(
          id,
          has.filter((x) => x !== ext),
        );
        return done();
      }
      return json(400, { error: 'action must be install or remove' });
    },
  };
}
