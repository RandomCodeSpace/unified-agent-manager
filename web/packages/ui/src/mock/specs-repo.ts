// The specs repo routes in the mock: `?mock&specsrepo=1` turns Settings → SDD → Allow a specs repo on and gives the
// first Project the specs repo team-specs, shared with two other Projects; `?mock&specsrepo=off` only turns the
// setting on; `?mock&specsrepo=missing` gives a specs repo that is gone; `?mock&specsrepo=removed` gives the first
// Project the note of a choice UAM removed as invalid. A spec state of a Project with a specs repo
// reads its Spec Kit there, as the service does.

import type { Project, Settings, SpecState, SpecsRepoChoice, SpecsRepoFolder } from '../api';
import { specsLabel, storeId } from '../components/spec/SpecsRepo';

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The mock's folders next to its Projects, as the chooser lists them. */
const SRC = '/home/user/projects';
export const MOCK_SPECS_REPO = `${SRC}/team-specs`;

export function specsRepoMock({
  projects,
  settings,
  changed,
}: {
  projects: () => Project[];
  settings: () => Settings;
  changed: (p: Project) => void;
}) {
  const mode = new URLSearchParams(window.location.search).get('specsrepo');
  /** Repos made with New specs repo here. */
  const made = new Set<string>();
  const others = mode === '1' ? ['billing-api', 'ops-portal'] : [];
  const usedBy = (dir: string) =>
    [
      ...projects()
        .filter((p) => p.specs_repo?.dir === dir)
        .map((p) => p.name),
      ...(dir === MOCK_SPECS_REPO ? others : []),
    ].sort();
  const folder = (path: string, git: boolean, project?: string, problem?: string): SpecsRepoFolder => ({
    name: path.slice(path.lastIndexOf('/') + 1),
    path,
    git,
    ...(git && { branch: 'main' }),
    ...(project && { project }),
    ...(problem && { problem }),
    used_by: usedBy(path),
  });
  const list = (): SpecsRepoFolder[] => [
    folder(MOCK_SPECS_REPO, mode !== 'missing'),
    folder(`${SRC}/design-docs`, true),
    ...[...made].map((p) => folder(p, true)),
    folder('/home/user/notes', false),
    folder(
      `${SRC}/ledger-app-wt`,
      true,
      undefined,
      `${SRC}/ledger-app-wt is not a git repo: choose the top folder of a repository, not a worktree or submodule`,
    ),
    ...projects()
      .filter((p) => !p.scratch)
      .map((p) => folder(p.dir, true, p.name)),
  ];
  return {
    /** Settings and Projects as the scenario starts them. */
    seed(st: { settings: Settings; projects: Project[] }) {
      if (!mode) return;
      st.settings = { ...st.settings, sdd_specs_repo: true };
      if (mode === 'removed' && st.projects[0])
        st.projects[0].specs_repo_note = 'Specs repo setting was invalid and was removed';
      else if (mode !== 'off' && st.projects[0])
        st.projects[0].specs_repo = { dir: MOCK_SPECS_REPO, folder: st.projects[0].name };
    },
    /** A spec state as the service reads it for a Project with a specs repo: Spec Kit there, said where. */
    decorate(st: SpecState, projectId: string): SpecState {
      const p = projects().find((x) => x.id === projectId);
      if (!st.enabled || !settings().sdd_specs_repo || !p?.specs_repo) return st;
      const r: SpecsRepoChoice = p.specs_repo;
      const label = specsLabel(r);
      const missing = mode === 'missing';
      const out: SpecState = {
        ...st,
        specs_repo: { label, dir: `${r.dir}/${r.folder}`, repo: r.dir, ...(missing && { missing }) },
      };
      if (missing)
        return {
          ...out,
          tool: '',
          feature: undefined,
          tools: st.tools?.map((t) => ({ ...t, can_setup: false, setup: undefined })),
        };
      out.tools = st.tools?.map((t) => {
        if (t.tool === 'speckit')
          return {
            ...t,
            specs: label,
            ...(t.setup && { setup: { ...t.setup, adds: t.setup.adds.map((a) => `${a} in ${label}/`) } }),
          };
        if (t.configured || !t.setup) return t;
        return {
          ...t,
          specs: label,
          setup: {
            ...t.setup,
            store: storeId(r),
            adds: [`openspec/ in ${label}/`, `openspec/config.yaml with store: ${storeId(r)}`, '.agents/skills/'],
          },
        };
      });
      if (st.feature && st.tool === 'speckit') out.feature = { ...st.feature, specs: label };
      return out;
    },
    route(method: string, url: URL, body: Record<string, unknown>): Response | null {
      const path = url.pathname;
      if (!path.startsWith('/api/specs-repos') && !/^\/api\/projects\/[^/]+\/specs-repo$/.test(path)) return null;
      if (!settings().spec_tools || !settings().sdd_specs_repo)
        return json(404, { error: 'specs repos are off in Settings' });
      if (path === '/api/specs-repos' && method === 'GET') return json(200, { folders: list() });
      if (path === '/api/specs-repos/check' && method === 'GET') {
        const dir = url.searchParams.get('dir') ?? '';
        if (!dir.startsWith('/')) return json(400, { error: 'specs repo must be an absolute path' });
        return json(200, list().find((f) => f.path === dir) ?? folder(dir, false));
      }
      if (path === '/api/specs-repos' && method === 'POST') {
        const parent = String(body.parent ?? '').replace(/\/+$/, '');
        const name = String(body.name ?? '');
        if (!parent.startsWith('/')) return json(400, { error: 'parent must be an absolute path' });
        if (!name || name.startsWith('.') || name.includes('/'))
          return json(400, { error: 'name cannot start with a dot or hold / or control characters' });
        const p = `${parent}/${name}`;
        if (list().some((f) => f.path === p))
          return json(409, { error: 'a file or folder with this name already exists' });
        made.add(p);
        return json(201, folder(p, true));
      }
      const m = /^\/api\/projects\/([^/]+)\/specs-repo$/.exec(path);
      if (m && method === 'PUT') {
        const p = projects().find((x) => x.id === decodeURIComponent(m[1]));
        if (!p) return json(404, { error: 'project not found' });
        const next = body.specs_repo as SpecsRepoChoice | null | undefined;
        if (next) {
          const f = list().find((x) => x.path === next.dir);
          if (!f?.git || f.project || f.problem) return json(400, { error: `${next.dir} is not a git repo` });
          if (!next.folder || next.folder.startsWith('.') || next.folder.includes('/'))
            return json(400, { error: 'folder for this Project cannot start with a dot' });
        }
        const { specs_repo: _, specs_repo_note: _note, ...rest } = p;
        const updated: Project = next ? { ...rest, specs_repo: { dir: next.dir, folder: next.folder } } : rest;
        changed(updated);
        return json(200, updated);
      }
      return null;
    },
  };
}
