// The browser regression pack's harness (docs/testing/overview.md, "Browser regression pack").
// Each Playwright worker runs its own aimock (the model) and its own uam service
// on free loopback ports with a fresh home; each test gets a fresh Project
// directory and a script for the model scoped to that directory.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LLMock,
  type ChatCompletionRequest,
  type Fixture,
  type FixtureMatch,
  type FixtureOpts,
  type FixtureResponse,
} from '@copilotkit/aimock';
import { test as base, expect, type Locator, type Page } from '@playwright/test';

export { expect };

/** The custom model every Thread runs on unless a case picks another. */
export const MOCK_MODEL = { name: 'mock', displayName: 'Mock', modelId: 'mock-1' };

/** What aimock answers to every request no script matched, such as uam's background titles. No case asserts it. */
export const BACKGROUND_REPLY = 'aimock background reply';

/**
 * What it answers to a background call that asks for one JSON object (subagent names, suggested replies, memory): a
 * refused request. Four answers that break their contract make uam stop that purpose for the day, for every later case
 * of the worker; a request that failed does not count as an answer.
 */
const BACKGROUND_REFUSAL = { status: 400, error: { message: 'aimock: no script', type: 'invalid_request_error' } };
const wantsJSON = (req: ChatCompletionRequest) =>
  !req.tools?.length &&
  req.messages.some((m) => m.role === 'system' && textOf(m.content).includes('Return exactly one JSON object'));

/** A model request aimock served, as the case's journal records it. */
type Answer = FixtureResponse | (() => Promise<FixtureResponse>);
export type ServedRequest = { fixture: string; request: ChatCompletionRequest };

type Service = {
  url: string;
  token: string;
  home: string;
  templateRepo: string;
  log: string;
  mock: LLMock;
  /** Calls the service's HTTP API signed in. */
  api: (method: string, route: string, body?: unknown) => Promise<unknown>;
  /** The scripts of the running test and the requests it was served. */
  scripts: Fixture[];
  served: ServedRequest[];
  /** Main-agent requests in the test's directory that no script answered. */
  unscripted: ChatCompletionRequest[];
  dir: string;
  apply: () => void;
};

export type Project = { id: string; name: string; dir: string; branch_link?: string };

type ToolCall = { id: string; name: string; arguments: Record<string, unknown> };

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
      : '';

/** The main agent's requests carry its tools and the session's directory in the system prompt; uam's background calls do neither. */
const isAgentIn = (req: ChatCompletionRequest, dir: string) =>
  (req.tools?.length ?? 0) > 0 && req.messages.some((m) => m.role === 'system' && textOf(m.content).includes(dir));

/**
 * The CLI ends each request with a user message naming the tools it keeps
 * behind tool search (uam routes MCP tools through it); the prompt, or the
 * tool result, is the message before that reminder.
 */
const isReminder = (m: ChatCompletionRequest['messages'][number]) =>
  m.role === 'user' && textOf(m.content).startsWith('<system_reminder>');
const withoutReminders = (req: ChatCompletionRequest) => req.messages.filter((m) => !isReminder(m));

/** The last user message, which carries the prompt and what is attached to it. */
export const lastUserMessage = (req: ChatCompletionRequest) =>
  withoutReminders(req)
    .reverse()
    .find((m) => m.role === 'user');

/** The text of the last user message. */
export const lastUserText = (req: ChatCompletionRequest) => textOf(lastUserMessage(req)?.content);

/** The reminder that ends a request, naming the tools the model can search for; "" without one. */
export const searchableTools = (req: ChatCompletionRequest) => {
  const last = req.messages.at(-1);
  return last && isReminder(last) ? textOf(last.content) : '';
};

/**
 * Scripts the model for one test. Every reply answers only the main agent of a
 * Thread in this test's Project directory, so neither another test nor a
 * background call can take it. Register in the order a turn needs them:
 * aimock serves the first script that matches.
 */
export class Model {
  constructor(private readonly svc: Service) {}

  /** Answers a request matching `match` (plus this test's directory) with `response`; one that is a function can wait for what the test does first. */
  on(match: FixtureMatch, response: Answer, opts: FixtureOpts = {}, label = JSON.stringify(match)): this {
    const dir = this.svc.dir;
    // The prompt and the tool result are matched here, not by aimock: it reads the last message, which is the reminder.
    const { userMessage, toolCallId, predicate: own, ...rest } = match;
    const prompt = (req: ChatCompletionRequest) =>
      userMessage === undefined ||
      (typeof userMessage === 'string' ? lastUserText(req).includes(userMessage) : userMessage.test(lastUserText(req)));
    const result = (req: ChatCompletionRequest) => {
      const last = withoutReminders(req).at(-1);
      return toolCallId === undefined || (last?.role === 'tool' && last.tool_call_id === toolCallId);
    };
    return this.add(
      { ...rest, predicate: (req) => isAgentIn(req, dir) && prompt(req) && result(req) && (!own || own(req)) },
      response,
      opts,
      label,
    );
  }

  /**
   * Answers uam's background title request for the Thread whose first message
   * contains `prompt` (a background call: no tools, no directory).
   */
  title(prompt: string, title: string): this {
    const isTitle = (req: ChatCompletionRequest) =>
      !req.tools?.length && req.messages.some((m) => m.role === 'system' && textOf(m.content).includes('title'));
    return this.add({ userMessage: prompt, predicate: isTitle }, { content: title }, {}, `title ${prompt}`);
  }

  private add(match: FixtureMatch, response: Answer, opts: FixtureOpts, label: string): this {
    const svc = this.svc;
    svc.scripts.push({
      ...opts,
      match,
      response: (req) => {
        svc.served.push({ fixture: label, request: req });
        return typeof response === 'function' ? response() : response;
      },
    });
    svc.apply();
    return this;
  }

  /** Answers the prompt containing `prompt` with `text`. opts slow it down (latency per chunk in ms, chunkSize in characters). */
  reply(prompt: string, text: string, opts: FixtureOpts = {}): this {
    return this.on({ userMessage: prompt }, { content: text }, opts, `reply ${prompt}`);
  }

  /**
   * Answers `prompt` with tool calls, then the result of the last call with
   * `final`. The result's script is registered first: the prompt is still the
   * last user message when the results come back, and would match again.
   */
  toolRound(prompt: string, calls: ToolCall[], final: string, opts: FixtureOpts = {}): this {
    const last = calls[calls.length - 1].id;
    this.on({ toolCallId: last }, { content: final }, {}, `result of ${last}`);
    return this.on(
      { userMessage: prompt },
      {
        toolCalls: calls.map((c) => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) })),
      },
      opts,
      `tools for ${prompt}`,
    );
  }

  /** Answers `prompt` with an upstream error; the CLI retries it before the turn fails. */
  fail(prompt: string, status: number, message: string): this {
    return this.on(
      { userMessage: prompt },
      { status, error: { message, type: status === 429 ? 'rate_limit_error' : 'server_error' } },
      {},
      `fail ${prompt}`,
    );
  }

  /** Every request of this test that a script answered, oldest first. */
  served(): ServedRequest[] {
    return [...this.svc.served];
  }
}

// Keep E2E worker homes under os.tmpdir() (/tmp) rather than /dev/shm: Copilot CLI treats
// paths outside /tmp differently when expanding ~/ and adds an extra workspace-access gate.
/** A new folder for a test, by its real path: on a Mac the temporary folder is a link, and uam and Copilot name real paths. */
export const tempRoot = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `uam-e2e-${name}-`)));
const workerRoot = (index: number) => tempRoot(`w${index}`);

export function binary(): string {
  const bin = process.env.UAM_E2E_BIN;
  if (!bin)
    throw new Error('UAM_E2E_BIN must name a built uam binary (make build writes bin/uam; make test-ui sets it)');
  if (!path.isAbsolute(bin)) throw new Error(`UAM_E2E_BIN must be an absolute path, got ${bin}`);
  try {
    fs.accessSync(bin, fs.constants.X_OK);
  } catch {
    throw new Error(`UAM_E2E_BIN ${bin} is not an executable file: run make build`);
  }
  const onPath = (process.env.PATH ?? '')
    .split(path.delimiter)
    .some((d) => d && fs.existsSync(path.join(d, 'copilot')));
  if (!onPath) throw new Error('the Copilot CLI (copilot) must be on PATH: npm install -g @github/copilot');
  return bin;
}

/**
 * Starts `uam __web`, the service process `uam web` spawns, so the harness owns its PID, its process group and its readiness report.
 * `extraEnv` adds variables to its environment (a case's own test hooks).
 */
export async function startService(
  bin: string,
  root: string,
  listen = '127.0.0.1:0',
  extraEnv: Record<string, string> = {},
): Promise<{ proc: ChildProcess; url: string }> {
  const dirs = {
    home: path.join(root, 'home'),
    config: path.join(root, 'config'),
    run: path.join(root, 'run'),
    cache: path.join(root, 'cache'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  // Keeps uam from installing a systemd unit for this service.
  fs.writeFileSync(path.join(dirs.config, 'boot-service-removed'), '');
  const out = fs.openSync(path.join(root, 'stdout.log'), 'a');
  // No GH_*, GITHUB_*, COPILOT_* or XDG_* variable: the CLI stays signed out and touches nothing of the developer's.
  const env = {
    // A test's own stand-in for a program is found before the developer's.
    PATH: `${path.join(dirs.home, '.local/bin')}:${process.env.PATH ?? ''}`,
    HOME: dirs.home,
    LANG: 'C.UTF-8',
    UAM_CONFIG_DIR: dirs.config,
    UAM_SESSION_DIR: dirs.run,
    UAM_CACHE_DIR: dirs.cache,
    UAM_WEB_READY_FD: '3',
    ...extraEnv,
  };
  const proc = spawn(bin, ['__web', '--listen', listen], {
    cwd: dirs.home,
    env,
    stdio: ['ignore', out, out, 'pipe'],
    detached: true,
  });
  fs.closeSync(out);
  const ready = proc.stdio[3] as NodeJS.ReadableStream;
  let report = '';
  ready.setEncoding('utf8');
  ready.on('data', (chunk: string) => {
    report += chunk;
  });
  // It reports, or it ends. How long that takes on a busy machine is the service's own matter; the test's time ends a hang.
  await Promise.race([once(ready, 'end'), once(proc, 'exit')]);
  // "working" comes before it, once a second, while uam imports the files of an older one.
  if (report.replace(/^(working\n)*/, '').trim() !== 'ok') {
    throw new Error(
      `uam did not start: ${report.trim() || 'exited'}\n${fs.readFileSync(path.join(root, 'stdout.log'), 'utf8')}`,
    );
  }
  const state = JSON.parse(fs.readFileSync(path.join(dirs.run, 'web.json'), 'utf8')) as { listen: string };
  return { proc, url: `http://${state.listen}` };
}

/** SIGTERM lets uam stop its CLIs; whatever of its process group is left then gets SIGKILL. */
export async function stopService(proc: ChildProcess) {
  if (proc.exitCode === null && proc.signalCode === null) {
    const exited = once(proc, 'exit');
    proc.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 20_000))]);
  }
  try {
    process.kill(-proc.pid!, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
}

/** Whether uam still waits for the first answer of the Copilot CLI (GET /api/meta). */
export const copilotStarting = (meta: unknown) =>
  (meta as { providers: { starting?: boolean }[] }).providers.some((p) => p.starting);

let projects = 0;

export const test = base.extend<{ workdir: string; project: Project; model: Model; journal: void }, { uam: Service }>({
  uam: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern.
    async ({}, use, workerInfo) => {
      const bin = binary();
      const root = workerRoot(workerInfo.workerIndex);
      const mock = new LLMock({ host: '127.0.0.1', port: 0, logLevel: 'silent' });
      await mock.start();
      const { proc, url } = await startService(bin, root);
      const token = fs.readFileSync(path.join(root, 'config', 'web-token'), 'utf8').trim();
      const login = await fetch(`${url}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (login.status !== 204) throw new Error(`login answered ${login.status}`);
      const cookie = login.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');
      const api = async (method: string, route: string, body?: unknown) => {
        const res = await fetch(url + route, {
          method,
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${await res.text()}`);
        return res.status === 204 ? null : res.json();
      };
      const templateRepo = path.join(root, 'template-repo');
      fs.mkdirSync(templateRepo, { recursive: true });
      fs.writeFileSync(path.join(templateRepo, 'README.md'), '# Fixture\n');
      const initGit = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=uam e2e', '-c', 'user.email=e2e@example.invalid', ...args], {
          cwd: templateRepo,
          stdio: 'pipe',
        });
      initGit('init', '-q', '-b', 'main');
      initGit('add', 'README.md');
      initGit('commit', '-q', '-m', 'init');
      const svc: Service = {
        url,
        token,
        mock,
        api,
        home: path.join(root, 'home'),
        templateRepo,
        log: path.join(root, 'cache', 'uam.log'),
        scripts: [],
        served: [],
        unscripted: [],
        dir: '',
        apply: () => {
          mock.clearFixtures();
          mock.addFixtures([...svc.scripts, catchAll]);
        },
      };
      const catchAll: Fixture = {
        match: {},
        response: (req) => {
          if (svc.dir && isAgentIn(req, svc.dir)) svc.unscripted.push(req);
          return wantsJSON(req) ? BACKGROUND_REFUSAL : { content: BACKGROUND_REPLY };
        },
      };
      svc.apply();
      await api('PATCH', '/api/settings', {
        custom_models: [
          {
            name: MOCK_MODEL.name,
            display_name: MOCK_MODEL.displayName,
            base_url: `${mock.url}/v1`,
            model_id: MOCK_MODEL.modelId,
            api_key: 'mock-key',
            api_key_env: '',
          },
        ],
      });
      try {
        // On a busy machine Copilot can answer later than uam waits at its start; uam then asks it again by itself.
        await expect.poll(async () => copilotStarting(await api('GET', '/api/meta')), { timeout: 60_000 }).toBe(false);
        if (process.env.UAM_E2E_OTHERS) await others(svc);
        await use(svc);
      } finally {
        await stopService(proc);
        await mock.stop();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      }
    },
    { scope: 'worker', timeout: 90_000 },
  ],

  baseURL: async ({ uam }, use) => use(uam.url),

  // Every page starts signed in; the sign-in case opens its own context.
  context: async ({ context, uam }, use) => {
    const res = await context.request.post(`${uam.url}/api/login`, { data: { token: uam.token } });
    expect(res.status()).toBe(204);
    await use(context);
  },

  // A route handler that fetches can still wait for the service when its case ends. That its answer is gone with the page
  // is no fault of the case.
  page: async ({ page }, use) => {
    await use(page);
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
  },

  workdir: async ({ uam }, use) => {
    const dir = path.join(uam.home, 'projects', `p${++projects}-${Math.random().toString(36).slice(2, 8)}`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.cpSync(uam.templateRepo, dir, { recursive: true });
    uam.dir = dir;
    await use(dir);
  },

  project: async ({ uam, workdir }, use) => {
    const p = (await uam.api('POST', '/api/projects', { dir: workdir })) as Project;
    await use(p);
  },

  model: async ({ uam, workdir: _ }, use) => {
    await use(new Model(uam));
  },

  // Runs around every test: resets the scripts, attaches the journal and the
  // service log when the test failed, and fails a test whose agent made a
  // model call no script answered.
  journal: [
    async ({ uam }, use, testInfo) => {
      const logStart = fs.existsSync(uam.log) ? fs.statSync(uam.log).size : 0;
      uam.scripts = [];
      uam.served = [];
      uam.unscripted = [];
      uam.apply();
      await use();
      if (testInfo.status !== testInfo.expectedStatus) {
        const compact = (r: ChatCompletionRequest) => ({
          model: r.model,
          tools: r.tools?.map((t) => t.function.name),
          messages: r.messages,
        });
        await testInfo.attach('aimock-journal.json', {
          contentType: 'application/json',
          body: JSON.stringify(
            {
              served: uam.served.map((s) => ({ fixture: s.fixture, ...compact(s.request) })),
              unscripted: uam.unscripted.map(compact),
              http: uam.mock.getRequests(),
            },
            null,
            1,
          ),
        });
        const log = fs.existsSync(uam.log) ? fs.readFileSync(uam.log).subarray(logStart).toString('utf8') : '';
        await testInfo.attach('uam.log', { contentType: 'text/plain', body: log });
      }
      const unscripted = uam.unscripted.map(lastUserText);
      uam.dir = '';
      uam.scripts = [];
      uam.apply();
      expect(unscripted, 'agent model calls no script answered').toEqual([]);
    },
    { auto: true },
  ],
});

/** The list of threads, beside a view or on Home, or the collapsed rail. */
export const sidebar = (page: Page) =>
  page.getByRole('navigation', { name: 'Threads' }).or(page.getByRole('navigation', { name: 'Sidebar' }));

/** The expanded sidebar and the collapsed rail offer the same actions. */
const sidebarButton = (page: Page, name: string | RegExp) => sidebar(page).getByRole('button', { name, exact: true });

/** The one over the list: Home has it a second time, in words beside its title. The narrow list waits behind Home, unseen. */
const newThreadButton = (page: Page) => sidebarButton(page, 'New thread').filter({ visible: true }).first();

/**
 * Makes the open page a phone's. Its styles follow the window at once, but the sidebar leaves its column, and a press
 * opens a sheet in place of a menu, only once a script has seen the new size: until then a measure is of neither.
 */
export async function toPhone(page: Page, size = { width: 390, height: 844 }) {
  await page.setViewportSize(size);
  await expect(homeButton(page).or(threadList(page))).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toHaveCount(0);
}

/** On a phone, the way from a view to the list of threads: the logo with the number of the ones that need you. */
export const homeButton = (page: Page) => page.locator('#home');

/** The list of threads in the full width: Home, and a search over another view. Behind a thread it stays in the page. */
export const threadList = (page: Page) =>
  page.locator('[data-view] > nav[aria-label="Threads"]').filter({ visible: true });

/** Opens the page of a new Thread, in the Project last in use, and returns its list of Projects. */
export async function openNewThread(page: Page) {
  // While a page loads or closes, the button of the narrow list can be the one that is seen for a moment.
  await expect(() => newThreadButton(page).click({ timeout: 2_000 })).toPass();
  const projects = page.getByRole('region', { name: 'Project', exact: true });
  await expect(projects).toBeVisible();
  return projects;
}

/** The page of a new Thread in `project`. */
export const newThreadPage = (page: Page, project: Pick<Project, 'name'>) =>
  page
    .locator('header')
    .filter({ has: page.getByRole('heading', { level: 1, name: 'New thread', exact: true }) })
    .getByText(project.name, { exact: true });

/** The row of a Project on that page, which lists the last eight of many: the field there finds the others. */
export async function projectRow(page: Page, project: Pick<Project, 'name'>) {
  const projects = page.getByRole('region', { name: 'Project', exact: true });
  const find = projects.getByRole('searchbox', { name: 'Find a project' });
  if (await find.isVisible()) await find.fill(project.name);
  return projects.getByRole('button', { name: new RegExp(`^${project.name}( |$)`) });
}

/** The control that says where a new Thread, or each run of a routine, works. */
export const placeButton = (page: Page) => page.getByRole('button', { name: /^Place: / });

/** Opens the list of the places, with the branches read. */
export async function openPlaces(page: Page) {
  await placeButton(page).click();
  const menu = page.getByRole('dialog', { name: /^Where (the thread runs|each run works)$/ });
  await expect(menu.getByRole('option').first()).toBeVisible();
  await expect(menu.getByText('Reading branches…')).toHaveCount(0);
  return menu;
}

/** Chooses the place whose row starts with `name`: its kind, then its branch. */
export async function pickPlace(page: Page, name: RegExp) {
  const menu = await openPlaces(page);
  await menu.getByRole('option', { name }).click();
  await expect(menu).toBeHidden();
}

/** Opens the page that adds a Project: from the page of a new Thread, or at once where no Project is yet. */
export async function openAddProject(page: Page) {
  const add = page.getByRole('region', { name: 'Add a project', exact: true });
  const row = page.getByRole('button', { name: /^Add a project/ });
  await newThreadButton(page).click();
  await expect(add.or(row)).toBeVisible();
  if (await row.isVisible()) await row.click();
  await expect(add).toBeVisible();
  return add;
}

/** The list of every Project's routines, from Home; with `project`, that Project's from the search, over the open Thread. */
export async function openRoutines(page: Page, project?: Pick<Project, 'name'>) {
  if (project) {
    const { search } = await openSearch(page);
    await search.fill(project.name);
    await threadList(page)
      .getByRole('button', { name: `Routines: ${project.name}`, exact: true })
      .click();
    return;
  }
  await openHome(page);
  await page.getByRole('button', { name: 'All routines', exact: true }).click();
}

/** Opens the search: the list in the full width, with the focus in its field. */
export async function openSearch(page: Page) {
  const list = threadList(page);
  const search = list.getByRole('searchbox', { name: 'Search threads' });
  if (await list.isVisible()) await search.click();
  else await sidebarButton(page, /^Search threads( in .+)?$/).click();
  await expect(search).toBeFocused();
  return { list, search };
}

/** The rows below one heading of a search's result, for example "In conversations", the last ones of it. */
export const foundIn = (page: Page, part: string) =>
  threadList(page).locator('.nd-items-head').filter({ hasText: part }).locator('xpath=following-sibling::li');

/** Whether the browser draws a line below words that the search looked for. No element of its own shows it. */
export const markedWords = (page: Page) =>
  page.evaluate(() => Array.from(CSS.highlights.get('nd-items-found') ?? [], (range) => range.toString()));

/** Opens the menu of the projects on Home: to filter the list by one, and for its routines, its page and its settings. */
export async function openProjects(page: Page) {
  const list = threadList(page);
  if (!(await list.isVisible())) await homeButton(page).or(sidebarButton(page, /^Home/)).click();
  await list.getByRole('button', { name: /^Projects: / }).click();
  const projects = page.getByRole('dialog', { name: 'Projects' });
  await expect(projects).toBeVisible();
  return projects;
}

/** Filters the list by the project `name`, or with 'All projects' by none. */
export async function filterProject(page: Page, name: string) {
  const projects = await openProjects(page);
  await projects.getByRole('button', { name: new RegExp(`^${name}($| )`) }).click();
  await expect(projects).toBeHidden();
}

/** Opens the page of the Project `name` over the view that is open, from the search. */
export async function editProject(page: Page, name: string) {
  const { list, search } = await openSearch(page);
  await search.fill(name);
  await list.getByRole('button', { name: `Settings: ${name}`, exact: true }).click();
  const edit = page.getByRole('region', { name: 'Edit project', exact: true });
  await expect(edit).toBeVisible();
  return edit;
}

/** Opens a new Thread draft in `project`. */
export async function newThread(page: Page, project: Project) {
  await openNewThread(page);
  const here = newThreadPage(page, project);
  if (!(await here.isVisible())) await (await projectRow(page, project)).click();
  await expect(here).toBeVisible();
}

/** Types `text` into the composer and sends it. */
export async function send(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message' });
  // A switched-to Thread shows its cached copy ("Refreshing thread…") until its detail arrives; typing there is dropped.
  await expect
    .poll(() => box.evaluate((el) => !el.closest('[inert], [data-behind], [data-below], [data-stale]')))
    .toBe(true);
  await box.fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/**
 * Opens the app on Home. The bare address comes back to the view this browser
 * showed last (`uam.lastView`, shared by every tab), so it is forgotten first, on
 * a page of the service where the app does not run to write it back. Home shows
 * once the first snapshot has loaded; until then the sidebar is open even when
 * it will fold to the rail (no Threads yet).
 */
export async function openHome(page: Page) {
  await page.goto('/favicon.svg');
  await page.evaluate(() => {
    try {
      localStorage.removeItem('uam.lastView');
    } catch {
      // Storage refused: no view is kept to come back to.
    }
  });
  await page.goto('/');
  await expect(threadList(page)).toBeVisible();
  // Before the threads and the projects are here, a press on New thread does nothing.
  await expect(page.locator('[data-view][aria-busy]')).toHaveCount(0);
}

/** The counts above the list of Threads, "2 need you" and "1 working": a press shows only these Threads. */
export const tally = (page: Page, which: 'need you' | 'working') =>
  page
    .getByRole('group', { name: 'Show only' })
    .getByRole('button', { name: which === 'working' ? /^\d+ working$/ : /^\d+ needs? you$/ });

/** Opens the app, starts a Thread in `project` with `prompt` and returns its URL. */
export async function startThread(page: Page, project: Project, prompt: string) {
  await openHome(page);
  await newThread(page, project);
  await send(page, prompt);
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  return page.url();
}

/** The form of the request that waits, on the message field, by words of its head: "Run a shell command", or "Permission". */
export const request = (page: Page, words: string | RegExp) => page.getByRole('form', { name: words });

/** The menu in the foot of the form on the message field. */
export const formMenu = (page: Page) => page.getByRole('form').getByRole('button', { name: 'More actions' });

/** The model menu with what the agent may do, from the menu of a request that waits. */
export async function openPermissions(page: Page) {
  await formMenu(page).click();
  await page.getByRole('menuitem', { name: 'Model and permissions' }).click();
  await expect(page.getByRole('dialog', { name: 'Model and permissions' })).toBeVisible();
}

/** The tool result the model received for call `id` in the requests a script answered. */
export function toolResult(model: Model, id: string): string | undefined {
  for (const { request } of model.served()) {
    const m = request.messages.find((x) => x.role === 'tool' && x.tool_call_id === id);
    if (m) return textOf(m.content);
  }
  return undefined;
}

/**
 * ask_user's arguments as UAM's Copilot sessions take them (the elicitation variant): the
 * question's last sentence is the one field's title and what comes before it the message, as a
 * model writes them. "(Choose any that apply)" at the end makes the field a multi-select.
 */
export function askArgs(question: string, choices: string[] = []) {
  const marker = /\s*\(Choose any that apply\)\s*$/;
  const multiple = marker.test(question);
  const text = question.replace(marker, '').trim();
  const last = text.match(/[^.!?]*\?$/)?.[0].trim() || text;
  const message = text.slice(0, text.length - last.length).trim();
  const options = choices.map((c) => ({ const: c, title: c }));
  const field = !choices.length
    ? { type: 'string', title: last }
    : multiple
      ? { type: 'array', title: last, items: { anyOf: options } }
      : { type: 'string', title: last, oneOf: options };
  return { message, requestedSchema: { properties: { answer: field } } };
}

/**
 * A Thread row's accessible name: its title, its second line with the state and the Project, its marks and models, and
 * the time; on Home the rest of its row follows. What is left out matches anything. `child`: it is in the card of the
 * Thread that started it.
 */
export const rowName = ({ title = '.+', project = '[^,]+', state = '[^,]+', child = false } = {}) => {
  // What asks for a look starts its line with the state, and else the Project does. A card tells of its children first.
  // A Thread under the one that started it does not name the Project again. Quiet words follow it: "uam, can settle".
  const quiet = state.charAt(0).toLowerCase() + state.slice(1);
  const line = child
    ? `${state}(?:, .+)?`
    : `(?:${state}(?:, .+)?, ${project}|${project}(?:, .+)? ${state}|${project}, ${quiet}(?:: .+)?|.+ ${project}, ${state})`;
  return new RegExp(`^${title} ${line}(?: .+)? (?:now|\\d+[mhd])`);
};

/** The Settle of a Thread's row (`row`, its button): only the row under the pointer or with the focus has small buttons. */
export async function settleOf(row: Locator) {
  await row.hover();
  return row.locator('..').getByRole('button', { name: /^Settle…?$/ });
}

/** A row of a list of todos, as a screen reader names it: "Running Read code". */
export const todoRow = (todos: Locator, title: string, state: 'Running' | 'Waiting' | 'Not started' | 'Done') =>
  todos.getByRole('button', { name: new RegExp(`^${state} ${title}\\b`) });

/** The page Todos of the work column, and one of its rows by title. */
export const todosPage = (page: Page) =>
  page.getByRole('region', { name: 'Todos', exact: true }).and(page.locator('.nd-pane-page'));
export const pageTodo = (page: Page, title: string) =>
  todosPage(page)
    .getByRole('button', { name: new RegExp(`^(?:Running|Waiting|Not started|Done) ${title}\\b`) })
    .and(page.locator('[aria-expanded]'));

/** The open Thread's state, as its header group names it ("State: Finished"). */
export const threadState = (page: Page, state: string) => page.getByRole('group', { name: `State: ${state}` });

/**
 * Enter on a request that waits: one that just came ignores it for a moment (lib/arrivalGuard.ts), so it is pressed
 * until `done` holds, which gets the time one press has to show.
 */
export const enterOnRequest = (page: Page, done: (timeout: number) => Promise<void>) =>
  expect(async () => {
    await page.keyboard.press('Enter');
    await done(500);
  }).toPass();

/**
 * A popup in its place: open, and past the frame it starts in and the movement that follows. Before that it can stand
 * elsewhere and take no press, so its measures say nothing.
 */
export async function opened(popup: Locator) {
  await expect(popup).toBeVisible();
  await expect(popup).not.toHaveAttribute('data-starting-style');
  await popup.evaluate((el) =>
    Promise.allSettled(
      el
        .getAnimations({ subtree: true })
        .filter((a) => a.timeline === document.timeline && a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished),
    ),
  );
}

/**
 * The key that opens the menu of the focused element. Chromium on a Mac has none, so there the element gets the event
 * that the key sends elsewhere.
 */
export async function pressMenuKey(page: Page) {
  if (process.platform !== 'darwin') return page.keyboard.press('Shift+F10');
  await page.evaluate(() => {
    const el = document.activeElement!;
    const { left, bottom } = el.getBoundingClientRect();
    el.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left, clientY: bottom }),
    );
  });
}

/** The open Thread's conversation. */
export const conversation = (page: Page) => page.getByRole('region', { name: 'Conversation' });

/** What the turn does now: the line directly over the message field, of the Thread or of the subagent that is open. */
export const liveLine = (page: Page) => page.getByRole('main').locator('.nd-live');
/** The live line as the button that opens the steps so far, on the sheet of the message field. */
export const stepsSoFar = (page: Page) => liveLine(page).locator('.nd-live-line');

/** The panel at the right of the thread while its tab `tab` shows: beside the conversation, or over the page of a narrow window. */
export const panel = (page: Page, tab: 'Work' | 'Changes' | 'Files' | 'Terminal') =>
  page.getByRole('complementary', { name: tab, exact: true }).or(page.getByRole('dialog', { name: tab, exact: true }));
/** The panel while its tab `tab` shows what is called `name` in the line at its top: an open file or page, or an output. */
export const panelShows = (page: Page, tab: 'Files' | 'Terminal', name: string | RegExp) =>
  panel(page, tab).filter({ has: page.getByRole('heading', { level: 2, name }) });
/** A tab of the panel, which has all four of them beside the conversation, and none over the page. */
export const panelTab = (page: Page, tab: 'Work' | 'Changes' | 'Files' | 'Terminal') =>
  page.getByRole('tab', { name: new RegExp(`^${tab}( |$)`) });
/** Beside the conversation the button closes the panel; over the page it names what shows. */
export const closePanel = (page: Page) =>
  page.getByRole('button', { name: /^Close (the panel|work|changes|files|terminal)$/ }).click();

/**
 * The pointer leaves and comes back, so the next click is one of its own. A second click on the same place right after a
 * first one does nothing when another control came there (lib/pressGuard.ts).
 */
export const freshPointer = (page: Page) => page.mouse.move(2, 2);
/** The same for a finger, which does not rest anywhere: only the time counts. */
export const freshTap = () => pause(750);
/** For what is about time itself: anything else waits for a state. */
export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The end line of the open Thread's newest finished turn: it opens the turn's details. */
export const turnDetails = (page: Page) => conversation(page).locator('.nd-talk-turn > .nd-talk-open').last();

/** The links of a file in a text, by the path that their tip names, with the lines when it has some: `src/app.go:12`. */
export const fileLink = (scope: Page | Locator, file: string) =>
  scope.locator(`.nd-file-link[title="${file.replaceAll('\n', '\\a ')}"]`);

/** The end line of the newest finished turn: how it ended, its time, and what happened in it. */
export const turnLine = (page: Page) => conversation(page).locator('.nd-talk-turn').last();
/** The head over the open steps of a turn: how many they are and how many of them failed. */
export const countsOf = (page: Page) => conversation(page).locator('.nd-lane-text').last();

/** A turn with actions has a menu on its line by touch, or a toolbar when the pointer is over it. */
export const turnsWithActions = (page: Page) => conversation(page).locator('.nd-talk-turn[data-nd-area]');
export async function openTurnMenu(line: Locator) {
  const menu = line.getByRole('button', { name: 'Actions for this turn' });
  if (await menu.count()) return menu.click();
  await line.hover();
  await line.getByRole('button', { name: 'More actions' }).click();
}

/** The steps in the open details of the turns, and in the list over the message field. */
export const stepsIn = (page: Page) => page.getByRole('main').locator('.nd-talk-step');
/** The step whose line says what was done, and with what. */
export const stepCalled = (page: Page, title: RegExp) =>
  stepsIn(page).filter({ has: page.locator('.nd-talk-title', { hasText: title }) });
/** The steps that say what came from another Thread or from a subagent, by the name that each starts with. */
export const arrivals = (page: Page, name = '') =>
  stepCalled(page, new RegExp(`^${name}.*\\b(asked|answered|finished|stopped|did not answer)\\b`));
/** The questions of the open Thread that have their answer: one line each. */
export const askedLines = (page: Page) => conversation(page).locator('.nd-talk-step[data-id^="asked:"]');
/** What an open step holds. */
export const contentOf = async (step: Locator) =>
  step
    .page()
    .getByRole('main')
    .locator(`.nd-talk-detail[data-id="${await step.getAttribute('data-id')}"]`);
/** The button of a step, or of the end line of a turn, that opens it. */
export const openerOf = (step: Locator) => step.locator('.nd-talk-open').or(step.locator('.nd-talk-title')).first();

export const openStep = (step: Locator) => openerOf(step).click();
/** Takes an action from the menu of a message, a step or a turn: it comes with the pointer. */
export async function fromMenu(entry: Locator, action: string | RegExp) {
  await entry.hover();
  await conversation(entry.page()).getByRole('button', { name: 'More actions' }).click();
  await entry.page().getByRole('menuitem', { name: action }).click();
}

/** The details and the changed files are separate buttons. */
export const toggleDetails = (line: Locator) => line.click();

/** The note of a compaction is a step in the details of the turn before it, and no line of the conversation. */
export async function expectCompacted(page: Page, turn = turnDetails(page)) {
  const note = conversation(page).getByText(/^Compacted the conversation(?: · freed [\d,]+ tokens)?\.$/);
  await expect(note).toHaveCount(0);
  await toggleDetails(turn);
  await expect(note).toBeVisible({ timeout: 60_000 });
  await toggleDetails(turn);
  await expect(note).toHaveCount(0);
}

/** A label around a switch extends its hit area across the input. Beside an info mark the input stands alone. Use the input for its name, focus and checked state. */
export const switchTarget = (toggle: Locator) => toggle.locator('xpath=(parent::label | self::*[not(parent::label)])');

/** With UAM_E2E_OTHERS set, the service starts with what other cases can leave on it: Threads that wait, work, ended and are settled. */
async function others(svc: Service) {
  const dir = path.join(svc.home, 'projects', 'others');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.cpSync(svc.templateRepo, dir, { recursive: true });
  svc.dir = dir;
  const m = new Model(svc);
  const ask = (id: string) => [{ id, name: 'ask_user', arguments: askArgs('There are two. Which one?', ['A', 'B']) }];
  m.toolRound('other asks one', ask('call_o1'), 'ok');
  m.toolRound('other asks two', ask('call_o2'), 'ok');
  m.toolRound(
    'other permission',
    [{ id: 'call_o3', name: 'bash', arguments: { command: 'printf hi > hi.txt', description: 'Say hi' } }],
    'ok',
  );
  m.reply('other works', 'Working'.padEnd(4000, '.'), { latency: 3000, chunkSize: 2 });
  m.reply('other finished', 'Finished work.');
  m.reply('other settled', 'Settled work.');
  const p = (await svc.api('POST', '/api/projects', { dir })) as Project;
  for (const [prompt, state] of [
    ['other asks one', 'awaiting_answer'],
    ['other asks two', 'awaiting_answer'],
    ['other permission', 'awaiting_permission'],
    ['other works', 'working'],
    ['other finished', 'completed'],
    ['other settled', 'completed'],
  ]) {
    const { id } = (await svc.api('POST', '/api/sessions', {
      project_id: p.id,
      provider: 'copilot',
      model: 'mock/mock-1',
      name: prompt,
      prompt,
    })) as { id: string };
    await expect
      .poll(
        async () =>
          ((await svc.api('GET', '/api/sessions')) as { id: string; state: string }[]).find((s) => s.id === id)?.state,
        { timeout: 60_000 },
      )
      .toBe(state);
    if (prompt === 'other settled') await svc.api('POST', `/api/sessions/${id}/settle`, {});
  }
  svc.dir = '';
  svc.scripts = [];
  svc.served = [];
  svc.unscripted = [];
  svc.apply();
}

/** Presses the info mark "About <label>" in `scope`, or its only one for '', gives the text that it shows, and closes it again. */
export async function explained(page: Page, label: string, scope: Page | Locator = page) {
  const mark = scope.getByRole('button', label ? { name: `About ${label}`, exact: true } : { name: /^About / });
  await mark.click();
  const text = await page.getByRole('tooltip').innerText();
  await mark.click();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  return text;
}

/** What in a window scrolls that must not: the window itself, or any part of it to the side. */
export const wrongScrolls = (window: Locator) =>
  window.evaluate((root) =>
    [root, ...root.querySelectorAll('*')].flatMap((el) => {
      const { overflowX, overflowY } = getComputedStyle(el);
      const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll';
      const side = scrolls(overflowX) && el.scrollWidth > el.clientWidth + 1;
      const whole = el === root && scrolls(overflowY) && el.scrollHeight > el.clientHeight + 1;
      return side || whole ? [`${side ? 'sideways' : 'whole'}: ${el.tagName} ${el.className}`] : [];
    }),
  );
