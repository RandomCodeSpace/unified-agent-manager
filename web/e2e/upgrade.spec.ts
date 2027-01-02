// The state of a released uam in the uam built here, and the way back to that release: UAM_E2E_OLDER lists the older binaries,
// as the nightly run does; without it the case is skipped. The tests of internal/store say what this version's code
// makes of a state file. Only the older binary can say what it makes of one that this version wrote.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MOCK_MODEL, binary, copilotStarting, expect, startService, stopService, tempRoot, test } from './harness';

const MODEL = `${MOCK_MODEL.name}/${MOCK_MODEL.modelId}`;

/** Settings of earlier releases that this version removed on purpose: only these may go. */
const REMOVED = [
  'handoff_evidence',
  'keep_cache',
  'openspec_enabled',
  'provider_icons',
  'sdd_openspec_first_existing',
  'sdd_openspec_first_new',
  'sdd_speckit_first_existing',
  'sdd_speckit_first_new',
  'secret_input',
  'server_browser',
  'spec_auto_run',
  'spec_tools',
  'speckit_enabled',
  'terminal',
  'token_warning',
];

/** The settings that a move to this version leaves. */
const left = (settings: object) =>
  Object.fromEntries(Object.entries(settings).filter(([name]) => !REMOVED.includes(name)));

type Api = <T = unknown>(method: string, route: string, body?: unknown) => Promise<T>;
type Thread = Record<string, unknown> & { id: string; name: string; state: string };
type Detail = { state: string; history?: string; items: { kind: string; text?: string }[] };

/** Runs `bin` on the state in `root`, signed in, while `use` does its work. */
async function service(bin: string, root: string, use: (api: Api) => Promise<void>) {
  const { proc, url } = await startService(bin, root);
  try {
    const token = fs.readFileSync(path.join(root, 'config', 'web-token'), 'utf8').trim();
    const login = await fetch(`${url}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(login.status).toBe(204);
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]);
    const api: Api = async (method, route, body) => {
      const file = typeof body === 'string'; // an upload
      const res = await fetch(url + route, {
        method,
        headers: { 'Content-Type': `application/${file ? 'octet-stream' : 'json'}`, Cookie: cookie.join('; ') },
        body: file ? body : JSON.stringify(body),
      });
      expect(res.ok, `${method} ${route}: ${res.status} ${res.ok ? '' : await res.text()}`).toBe(true);
      return res.status === 204 ? null : await res.json();
    };
    await expect.poll(async () => copilotStarting(await api('GET', '/api/meta')), { timeout: 60_000 }).toBe(false);
    await use(api);
  } finally {
    await stopService(proc);
  }
}

const threads = async (api: Api) =>
  (await api<Thread[]>('GET', '/api/sessions')).sort((a, b) => a.id.localeCompare(b.id));

/** What the owner would miss: the settings, the projects, the routines and the threads with their conversations. */
async function kept(api: Api) {
  const list = await threads(api);
  const text = async (id: string) => {
    let items: Detail['items'] = [];
    // A thread that is not open is read from Copilot's record first.
    await expect
      .poll(async () => {
        const detail = await api<Detail>('GET', `/api/sessions/${id}`);
        items = detail.items;
        return detail.history;
      })
      .not.toBe('loading');
    return items.filter((i) => i.kind === 'user' || i.kind === 'assistant').map((i) => `${i.kind}: ${i.text}`);
  };
  const said: Record<string, string[]> = {};
  for (const t of list) said[t.name] = await text(t.id);
  return {
    settings: await api<Record<string, unknown>>('GET', '/api/settings'),
    projects: (await api<{ projects: Thread[] }>('GET', '/api/projects')).projects.map(({ id, name, dir }) => ({
      id,
      name,
      dir,
    })),
    routines: (await api<{ routines: Thread[] }>('GET', '/api/routines')).routines,
    threads: list.map(({ id, project_id, name, conversation_id, workdir, created_at, model, mode, state, stage }) => ({
      id,
      project_id,
      name,
      conversation_id,
      workdir,
      created_at,
      model,
      mode,
      state,
      stage,
    })),
    said,
  };
}

/** Starts a thread, or goes on in the one with `id`, and waits for its reply. */
async function turn(api: Api, prompt: string, to: { id: string } | { project_id: unknown; place?: unknown }) {
  const { id } =
    'id' in to
      ? (await api('POST', `/api/sessions/${to.id}/prompt`, { text: prompt, request_id: randomUUID() }), to)
      : await api<Thread>('POST', '/api/sessions', {
          ...to,
          provider: 'copilot',
          model: MODEL,
          name: prompt,
          prompt,
        });
  const done = async () => {
    const { state, items } = await api<Detail>('GET', `/api/sessions/${id}`);
    const asked = items.findLastIndex((i) => i.kind === 'user' && i.text === prompt);
    return asked >= 0 && items.slice(asked).some((i) => i.kind === 'assistant') ? state : `${state}, no reply yet`;
  };
  await expect.poll(done, { message: `the reply to "${prompt}"`, timeout: 60_000 }).toBe('completed');
  return id;
}

/**
 * An upgrade from `old`, a release from before uam.db, that stops while it moves the old files, here at a folder that
 * cannot be changed. `old` then refuses the state: it would find no threads and delete the files of all of them.
 */
async function stoppedMove(old: string, root: string) {
  const attachments = path.join(root, 'config', 'web-attachments');
  const files = () => fs.readdirSync(attachments, { recursive: true }).sort();
  const had = files();
  const locked = fs.readdirSync(attachments).map((id) => path.join(attachments, id));
  for (const dir of locked) fs.chmodSync(dir, 0o500);
  try {
    await expect(service(binary(), root, async () => {})).rejects.toThrow('permission denied');
    await expect(service(old, root, async () => {})).rejects.toThrow('sessions.json: is a directory');
    expect(files()).toEqual(had);
  } finally {
    for (const dir of locked) fs.chmodSync(dir, 0o700);
  }
}

/**
 * The way back to `old`, a release from before uam.db (docs/guide/running-the-service.md, "A version from before uam.db"):
 * it refuses this state and changes nothing of it, and has its own state again in a copy with the original files.
 */
async function backInACopy(old: string, root: string, originals: string, before: Awaited<ReturnType<typeof kept>>) {
  const config = path.join(root, 'config');
  const files = () => fs.readdirSync(path.join(config, 'web-attachments'), { recursive: true }).sort();
  const had = files();
  await expect(service(old, root, async () => {})).rejects.toThrow('sessions.json: is a directory');
  expect(files()).toEqual(had);

  const copy = tempRoot('upgrade-back');
  try {
    for (const dir of ['home', 'config'])
      fs.cpSync(path.join(root, dir), path.join(copy, dir), { recursive: true, verbatimSymlinks: true });
    const to = path.join(copy, 'config');
    for (const name of ['uam.db', 'uam.db-wal', 'uam.db-shm', 'sessions.json'])
      fs.rmSync(path.join(to, name), { recursive: true, force: true });
    fs.cpSync(path.join(to, originals), to, { recursive: true });
    await service(old, copy, async (api) => {
      // The folder of "No Project" is in the config folder, so its path is the copy's.
      const back = JSON.parse(JSON.stringify(await kept(api)).replaceAll(copy, root)) as typeof before;
      expect(back.settings).toMatchObject(before.settings);
      expect(back.projects).toEqual(before.projects);
      expect(back.routines).toEqual(before.routines);
      expect(back.threads).toEqual(before.threads);
      expect(back.said['prompt one'].slice(0, 2)).toEqual(before.said['prompt one']);
    });
  } finally {
    fs.rmSync(copy, { recursive: true, force: true, maxRetries: 3 });
  }
}

const older = (process.env.UAM_E2E_OLDER ?? '').split(path.delimiter).filter(Boolean);

for (const old of older.length ? older : ['an older release']) {
  test(`the state of ${path.basename(old)} is all there in this uam, and there is a way back to it`, async ({
    uam,
    workdir,
    model,
  }) => {
    test.skip(!older.length, 'UAM_E2E_OLDER lists no older binary');
    test.setTimeout(300_000);
    for (const n of ['one', 'two', 'three', 'four', 'five', 'six']) model.reply(`prompt ${n}`, `Reply ${n}.`);
    const root = tempRoot('upgrade');
    try {
      let before!: Awaited<ReturnType<typeof kept>>;
      let project!: { id: string };
      let first = '';
      await service(old, root, async (api) => {
        // A switch that later releases do not have, in one that has it.
        const had = await api<Record<string, unknown>>('GET', '/api/settings');
        if ('terminal' in had) await api('PATCH', '/api/settings', { terminal: true });
        // One value of each kind that is not the default.
        await api('PATCH', '/api/settings', {
          custom_models: [
            {
              name: MOCK_MODEL.name,
              display_name: MOCK_MODEL.displayName,
              base_url: `${uam.mock.url}/v1`,
              model_id: MOCK_MODEL.modelId,
              api_key: 'mock-key',
              api_key_env: '',
            },
          ],
          send_default: 'queue',
          suggest_replies: false,
          compact_threshold: 70,
          utility_daily_limit: 7,
          commit_prompt: 'Write short subjects.',
          branch_prefix: 'mine/',
          output_styles: [{ name: 'Brief', text: 'Answer in one sentence.' }],
          output_style: 'Brief',
          hidden_models: { copilot: ['gpt-hidden'] },
          routine_events: true,
        });
        project = await api('POST', '/api/projects', { dir: workdir });
        await api('POST', `/api/projects/${project.id}/routines`, {
          name: 'Look at the dependencies',
          prompt: 'Are there updates?',
          model: MODEL,
          schedule: { kind: 'weekly', time: '03:10', weekday: 1 },
          enabled: false,
          mode: 'safe',
          autopilot: false,
          max_runs_per_day: 2,
          max_minutes: 20,
        });
        first = await turn(api, 'prompt one', { project_id: project.id });
        const settled = await turn(api, 'prompt two', { project_id: project.id });
        await api('POST', `/api/sessions/${settled}/settle`, {});
        // Its worktree is where that release puts them.
        await turn(api, 'prompt six', { project_id: project.id, place: { mode: 'worktree' } });
        await api('POST', `/api/sessions/${first}/attachments?name=notes.txt`, 'a file of the owner');
        before = await kept(api);
      });
      expect(before.said['prompt one']).toEqual(['user: prompt one', 'assistant: Reply one.']);
      expect(before.said['prompt six']).toEqual(['user: prompt six', 'assistant: Reply six.']);

      // It is a folder where the older release has uam.db already.
      if (fs.statSync(path.join(root, 'config', 'sessions.json')).isFile()) await stoppedMove(old, root);

      let after!: Awaited<ReturnType<typeof kept>>;
      await service(binary(), root, async (api) => {
        // This version may add settings; none of the older ones may change or go, but for those it removed.
        expect(await kept(api)).toMatchObject({ ...before, settings: left(before.settings) });
        await turn(api, 'prompt three', { id: first });
        await turn(api, 'prompt four', { project_id: project.id });
        await api('PATCH', '/api/settings', { thread_limit: 3, resume_turns: 'always', ship: true });
        // A switch of a routine that v0.24.40-beta.40 does not know, which would let its runs do more when it was lost.
        // The other one is not in v0.24.40-beta.43: the owner would have to turn it on again.
        await api('PATCH', `/api/routines/${before.routines[0].id}`, { subagents: false, my_computer: true });
        after = await kept(api);
        expect(after.settings).toMatchObject({ thread_limit: 3, resume_turns: 'always', ship: true });
      });

      // There are originals only if the older release kept its state in files.
      const originals = fs.readdirSync(path.join(root, 'config')).find((n) => n.startsWith('before-sqlite-'));
      if (originals) await backInACopy(old, root, originals, before);
      else
        await service(old, root, async (api) => {
          const back = await kept(api);
          expect(back.settings).toMatchObject(left(before.settings));
          expect({ ...back, settings: 0, routines: 0 }).toEqual({ ...after, settings: 0, routines: 0 });
          // This version may have added fields to a routine; what the older one says of it is the same.
          expect(after.routines).toMatchObject(back.routines);
          // It writes its state, as an owner who stays with it does.
          await turn(api, 'prompt five', { id: first });
          await api('PATCH', `/api/routines/${back.routines[0].id}`, { max_minutes: 30 });
        });

      await service(binary(), root, async (api) => {
        const again = await kept(api);
        expect(again.settings, 'settings that the older uam does not know').toEqual(after.settings);
        expect(again.threads).toEqual(after.threads);
        const changed = originals ? {} : { max_minutes: 30 };
        expect(again.routines, 'a switch that the older uam does not know').toEqual([
          { ...after.routines[0], ...changed },
        ]);
        if (originals) expect(again.said).toEqual(after.said);
        else expect(again.said['prompt one'].slice(-2)).toEqual(['user: prompt five', 'assistant: Reply five.']);
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
