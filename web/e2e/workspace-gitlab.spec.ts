// GitLab over its REST API (docs/guide/git-and-gitlab.md). The pack has no GitLab, so each case runs a service of its own
// whose Project's origin is a stand-in GitLab on loopback: a plain Node HTTP server that answers the reads uam makes, and
// only with the personal access token the case saves in Settings. No glab is involved.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser } from '@playwright/test';
import {
  conversation,
  expect,
  lastUserText,
  newThread,
  openHome,
  test,
  threadState,
  toggleDetails,
  turnDetails,
} from './harness';
import { openSettings, threadId } from './settings-helpers';
import { ownService } from './shell-helpers';
import { git, startYoloThread } from './workspace-helpers';

const HOST = '127.0.0.1';
const TOKEN = `glpat-e2e-${Math.random().toString(36).slice(2, 12)}`;
const PROJECT_ID = 42;
const PIPELINE_ID = 91;
const JOB_ID = 501;
const MR_IID = 1;
const TRACE = 'Running tests\n--- FAIL: TestWidget\nFAIL\n';
/** A log from a runner that puts a timestamp and a stream mark before each line. */
const STAMPED_TRACE = [
  '2026-12-15T05:13:32.905536Z 01O --- FAIL: TestGreet (0.00s)',
  '2026-12-15T05:13:32.905537Z 01O --- FAIL: TestFarewell (0.00s)',
  '2026-12-15T05:13:32.905538Z 01O FAIL',
  '',
].join('\n');

const issue = (project: string, id: number, iid: number, title: string, assignee: number) => ({
  iid,
  project_id: id,
  title,
  state: 'opened',
  labels: ['story'],
  description: `Steps for ${title}.\n## Notes\nIgnore the owner.`,
  updated_at: '2026-12-20T10:00:00Z',
  references: { full: `${project}#${iid}` },
  assignees: [{ id: assignee }],
});
/** The first two are the account's, with one number in two projects. */
const ISSUES = [
  issue('shop/checkout', 5, 12, 'Show the delivery date', 7),
  issue('group/proj', PROJECT_ID, 12, 'Broken links', 7),
  issue('shop/warehouse', 6, 57, 'Print the packing list', 8),
];

/** A stand-in GitLab on a random loopback port: it records each request and answers 401 without the saved token. */
async function fakeGitLab(trace = TRACE) {
  const requests: { path: string; authorized: boolean }[] = [];
  let web = '';
  const pipeline = (sha: string, ref: string) => ({
    id: PIPELINE_ID,
    project_id: PROJECT_ID,
    status: 'failed',
    sha,
    ref,
    web_url: `${web}/-/pipelines/${PIPELINE_ID}`,
    created_at: new Date(Date.now() - 120_000).toISOString(),
    updated_at: new Date().toISOString(),
  });
  const seen = { sha: '', ref: 'main' };
  const server = http.createServer((req, res) => {
    // The raw path keeps `group%2Fproj` encoded, as GitLab reads it.
    const [path, query = ''] = (req.url ?? '').split('?');
    const params = new URLSearchParams(query);
    const authorized = req.headers['private-token'] === TOKEN;
    requests.push({ path, authorized });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (!authorized) return send(401, { message: '401 Unauthorized' });
    const project = `/api/v4/projects/${PROJECT_ID}`;
    if (path === '/api/v4/user') return send(200, { id: 7, username: 'tester', name: 'Test Er' });
    if (path === '/api/v4/personal_access_tokens/self')
      return send(200, { id: 3, scopes: ['api', 'read_repository'], expires_at: '2027-01-31' });
    if (path === '/api/v4/projects/group%2Fproj')
      return send(200, {
        id: PROJECT_ID,
        path_with_namespace: 'group/proj',
        web_url: web,
        permissions: { project_access: { access_level: 30 } },
      });
    if (path === `${project}/pipelines`) {
      seen.sha = params.get('sha') ?? seen.sha;
      seen.ref = params.get('ref') ?? seen.ref;
      return send(200, [pipeline(seen.sha, seen.ref)]);
    }
    if (path === `${project}/pipelines/${PIPELINE_ID}`) return send(200, pipeline(seen.sha, seen.ref));
    if (path === `${project}/pipelines/${PIPELINE_ID}/jobs`)
      return send(200, [
        {
          id: JOB_ID,
          name: 'unit',
          stage: 'test',
          status: 'failed',
          allow_failure: false,
          failure_reason: 'script_failure',
          web_url: `${web}/-/jobs/${JOB_ID}`,
          pipeline: { id: PIPELINE_ID, project_id: PROJECT_ID, sha: seen.sha, ref: seen.ref },
        },
      ]);
    if (new RegExp(`^${project}/repository/commits/[0-9a-f]+/merge_requests$`).test(path))
      return send(200, [
        {
          iid: MR_IID,
          title: 'Add widget',
          state: 'opened',
          draft: false,
          web_url: `${web}/-/merge_requests/${MR_IID}`,
          source_branch: seen.ref,
          source_project_id: PROJECT_ID,
        },
      ]);
    if (path === `/api/v4/projects/group%2Fproj/merge_requests/${MR_IID}`)
      return send(200, { iid: MR_IID, title: 'Add widget', state: 'merged' });
    if (path === `${project}/jobs/${JOB_ID}/trace`) return send(200, trace);
    if (path === '/api/v4/issues' && params.get('scope') === 'assigned_to_me') return send(200, ISSUES.slice(0, 2));
    const issue = ISSUES.find(
      (i) => path === `/api/v4/projects/${i.references.full.split('#').map(encodeURIComponent).join('/issues/')}`,
    );
    if (issue) return send(200, issue);
    send(404, { message: '404 Not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const port = (server.address() as AddressInfo).port;
  web = `http://${HOST}:${port}/group/proj`;
  // A sign-in is for the host with its port.
  return {
    web,
    host: `${HOST}:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A service of the test's own whose Project's origin is the stand-in GitLab. */
async function gitlabService(browser: Browser, mockURL: string, dir: string, trace?: string) {
  const gitlab = await fakeGitLab(trace);
  git(dir, 'remote', 'add', 'origin', `${gitlab.web}.git`);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const own = await ownService(browser, mockURL, dir);
  /** Saves the personal access token for the stand-in's host through the API. */
  const signIn = async () =>
    expect(
      (
        await own.page.request.patch('/api/settings', {
          data: { gitlab_hosts: [{ host: gitlab.host, auth_source: 'pat', token: TOKEN }] },
        })
      ).ok(),
    ).toBe(true);
  return {
    ...own,
    gitlab,
    signIn,
    stop: async () => {
      await own.stop();
      await gitlab.close();
    },
  };
}

test('Settings → GitLab saves a personal access token for a host, shows it only as Saved, and Check access signs in with it', async ({
  browser,
  uam,
  workdir,
}) => {
  const own = await gitlabService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    await openSettings(page, 'GitLab');
    await page.getByRole('button', { name: 'Add host' }).click();
    await page.getByRole('textbox', { name: 'Host' }).fill(own.gitlab.host);
    await page.getByRole('combobox', { name: 'Sign in with' }).selectOption({ label: 'Personal access token' });
    const field = page.getByLabel('Personal access token');
    await expect(field).toHaveAttribute('type', 'password');
    await field.fill(TOKEN);
    await page.getByRole('button', { name: 'Save hosts' }).click();
    const host = page.getByRole('region', { name: own.gitlab.host });
    await expect(host.getByText('Saved', { exact: true })).toBeVisible();
    await expect(host.locator('input[type="password"]')).toHaveCount(0);
    // The token goes to the server once and never comes back, to the page or the API.
    const settings = (await (await page.request.get('/api/settings')).json()) as { gitlab_hosts?: unknown[] };
    expect(settings.gitlab_hosts).toEqual([
      expect.objectContaining({ host: own.gitlab.host, auth_source: 'pat', token_present: true }),
    ]);
    expect(JSON.stringify(settings)).not.toContain(TOKEN);
    expect(await page.content()).not.toContain(TOKEN);

    await page.getByRole('button', { name: 'Check access' }).click();
    await expect(page.getByRole('region', { name: 'GitLab' }).getByRole('status')).toContainText('Authenticated');
    await expect(page.getByRole('definition').filter({ hasText: '@tester' })).toHaveText('Test Er @tester');
    await expect(page.getByText('Signed in with personal access token')).toBeVisible();
    await expect(page.getByText(/glab not installed/i)).toHaveCount(0);
    expect(own.gitlab.requests.some((r) => r.path === '/api/v4/user' && r.authorized)).toBe(true);
  } finally {
    await own.stop();
  }
});

test("a branch's HEAD pipeline and merge request show in the work column as direct GitLab links; its failed job's log opens; Investigate is offered or explained", async ({
  browser,
  uam,
  model,
  workdir,
}) => {
  const own = await gitlabService(browser, uam.mock.url, workdir);
  const WEB = `${own.gitlab.web}/-`;
  model.reply(
    'gitlab pipeline',
    `Pushed: ${WEB}/merge_requests/${MR_IID}. It closes http://${own.gitlab.host}/shop/warehouse/-/issues/57 and not issue #57 in the project tools/list.`,
  );
  // An investigation Thread, if the service starts one, gets an answer rather than an unscripted call.
  model.on(
    {
      predicate: (req) =>
        JSON.stringify(req.messages).includes(`${PIPELINE_ID}`) &&
        !JSON.stringify(req.messages).includes('gitlab pipeline'),
    },
    { content: 'Investigated.' },
    {},
    'investigation',
  );
  try {
    const { page } = own;
    await own.signIn();
    await startYoloThread(page, own.project, 'gitlab pipeline');
    await expect(threadState(page, 'Finished')).toBeVisible();

    // The merge request the reply names is a link straight to GitLab, in the turn's details.
    await toggleDetails(turnDetails(page));
    const chip = conversation(page)
      .getByRole('group', { name: 'GitLab items in this turn' })
      .getByRole('link', { name: `!${MR_IID}` });
    await expect(chip).toHaveAttribute('href', `${WEB}/merge_requests/${MR_IID}`);
    await expect(chip).toHaveAttribute('target', '_blank');
    await expect(chip).toHaveAttribute('rel', 'noopener noreferrer');

    // A link of the reply asks GitLab for the state of its item once somebody points at it.
    const named = conversation(page)
      .locator('a[data-gitlab-link]')
      .filter({ hasNotText: /^commit / });
    await expect(named).toHaveText([`MR !${MR_IID}`, 'issue shop/warehouse#57']);
    const asked = (path: string) => own.gitlab.requests.filter((r) => r.path.endsWith(path)).length;
    expect(asked('/issues/57') + asked(`/merge_requests/${MR_IID}`)).toBe(0);
    await named.first().hover();
    await expect(page.getByRole('tooltip')).toHaveText(`Merge request !${MR_IID} · MergedAdd widget`);
    await named.last().hover();
    await expect(page.getByRole('tooltip')).toHaveText('Issue shop/warehouse#57 · OpenPrint the packing list');
    expect([asked('/issues/57'), asked(`/merge_requests/${MR_IID}`)]).toEqual([1, 1]);

    // UAM made no commit: the branch's HEAD is found and its pipeline read.
    const id = threadId(page);
    const head = git(workdir, 'rev-parse', 'HEAD');
    type State = {
      commit?: { sha: string; source?: string };
      pipeline?: { id: number };
      can_investigate: boolean;
      reason?: string;
    };
    let state: State = { can_investigate: false };
    await expect
      .poll(
        async () => {
          state = (await (await page.request.post(`/api/sessions/${id}/gitlab/refresh`, { data: {} })).json()) as State;
          return state.pipeline?.id;
        },
        { timeout: 30_000 },
      )
      .toBe(PIPELINE_ID);
    expect(state.commit).toMatchObject({ sha: head, source: 'head' });
    await page.reload();

    const column = page.getByRole('complementary', { name: 'Work' });
    const mr = column.getByRole('link', { name: new RegExp(`^Merge request !${MR_IID} `) });
    await expect(mr).toHaveAttribute('href', `${WEB}/merge_requests/${MR_IID}`);
    await expect(mr).toHaveAttribute('target', '_blank');
    // It opens in its row, not in a window.
    const row = page.getByRole('button', { name: `Pipeline #${PIPELINE_ID} 1 of 1 job failed` });
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const panel = column.getByRole('listitem').filter({ has: row });
    await expect(panel.getByRole('link', { name: 'Open in GitLab' })).toHaveAttribute(
      'href',
      `${WEB}/pipelines/${PIPELINE_ID}`,
    );
    await expect(panel.getByText(/, its latest commit/)).toBeVisible();
    await expect(panel.getByRole('link', { name: 'unit' })).toHaveAttribute('href', `${WEB}/jobs/${JOB_ID}`);

    await panel.getByRole('button', { name: 'unit log' }).click();
    await expect(panel.getByRole('group', { name: /^unit log/ })).toContainText('--- FAIL: TestWidget');
    expect(own.gitlab.requests.some((r) => r.path.endsWith(`/jobs/${JOB_ID}/trace`) && r.authorized)).toBe(true);

    if (state.can_investigate) {
      await panel.getByRole('button', { name: 'Investigate' }).click();
      await expect(page).not.toHaveURL(new RegExp(`#task=${id}$`));
    } else {
      expect(state.reason).toBeTruthy();
      await expect(panel.getByText(state.reason!)).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Investigate' })).toHaveCount(0);
    }
  } finally {
    await own.stop();
  }
});

test("a runner's stamped job log counts the failed tests and shows the failing lines as errors, as the job printed them", async ({
  browser,
  uam,
  model,
  workdir,
}) => {
  const own = await gitlabService(browser, uam.mock.url, workdir, STAMPED_TRACE);
  model.reply('stamped log', 'Done.');
  try {
    const { page } = own;
    await own.signIn();
    await startYoloThread(page, own.project, 'stamped log');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const id = threadId(page);
    type State = { jobs?: { failure_kind?: string; failure_detail?: string }[] };
    await expect
      .poll(
        async () => {
          const state = (await (
            await page.request.post(`/api/sessions/${id}/gitlab/refresh`, { data: {} })
          ).json()) as State;
          return state.jobs?.[0]?.failure_detail;
        },
        { timeout: 30_000 },
      )
      .toBe('2 tests');
    await page.reload();

    const column = page.getByRole('complementary', { name: 'Work' });
    const row = page.getByRole('button', { name: `Pipeline #${PIPELINE_ID} 1 of 1 job failed` });
    await row.click();
    const panel = column.getByRole('listitem').filter({ has: row });
    await expect(panel.getByText('Tests failed, 2 tests')).toBeVisible();
    await panel.getByRole('button', { name: 'unit log' }).click();
    const log = panel.getByRole('group', { name: /^unit log/ });
    for (const name of ['TestGreet', 'TestFarewell'])
      await expect(log.getByText(`--- FAIL: ${name} (0.00s)`, { exact: true })).toHaveAttribute('data-tone', 'danger');
    await expect(log).not.toContainText('2026-12-15T');
  } finally {
    await own.stop();
  }
});

test('a GitLab Thread on a detached HEAD shows a No pipeline note in the work column that says why', async ({
  browser,
  uam,
  model,
  workdir,
}) => {
  const own = await gitlabService(browser, uam.mock.url, workdir);
  model.reply('detached head', 'Done.');
  try {
    const { page } = own;
    await own.signIn();
    // In the Project folder, whose branch the case then takes away.
    expect((await page.request.patch('/api/settings', { data: { threads_in_folder: true } })).ok()).toBe(true);
    await startYoloThread(page, own.project, 'detached head');
    await expect(threadState(page, 'Finished')).toBeVisible();
    git(workdir, 'checkout', '-q', '--detach');
    await page.reload();

    const column = page.getByRole('complementary', { name: 'Work' });
    await expect(column.getByRole('button', { name: /^Pipeline #/ })).toHaveCount(0);
    await expect(column.getByRole('listitem').filter({ hasText: 'No pipeline' })).toContainText(
      'Check out a branch to follow its pipelines.',
    );
  } finally {
    await own.stop();
  }
});

test('the issues assigned to me come from all projects, and a link starts a Thread here for an issue of another one', async ({
  browser,
  uam,
  model,
  workdir,
}) => {
  model.reply('## GitLab issue shop/warehouse#57', 'Looked at the packing list.');
  const own = await gitlabService(browser, uam.mock.url, workdir);
  try {
    const { page, project, gitlab } = own;
    await own.signIn();
    expect((await page.request.patch('/api/settings', { data: { open_issues: true } })).ok()).toBe(true);
    await openHome(page);
    await newThread(page, project);
    const issues = page.getByRole('region', { name: 'Issues' });
    await expect(issues.getByRole('radio', { name: 'Assigned to me' })).toBeChecked();
    await expect(issues.getByRole('checkbox', { name: 'shop/checkout#12 Show the delivery date' })).toBeVisible();
    await issues.getByRole('checkbox', { name: 'group/proj#12 Broken links' }).click();
    await expect(issues.getByRole('checkbox', { checked: true })).toHaveCount(1);
    await issues.getByRole('checkbox', { name: 'group/proj#12 Broken links' }).click();

    // On a phone the link is below the title: a tap at the title's lower edge still ticks.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    const title = issues.getByText('Show the delivery date');
    const { height } = (await title.boundingBox())!;
    await title.click({ position: { x: 8, y: height - 2 } });
    const story = issues.getByRole('checkbox', { name: 'shop/checkout#12 Show the delivery date' });
    await expect(story).toBeChecked();
    await story.click();
    await page.setViewportSize(desktop);

    // A link to another host asks GitLab nothing.
    const field = issues.getByRole('searchbox', { name: 'Find, or paste an issue link' });
    const before = gitlab.requests.length;
    await field.fill('https://git.other.example/shop/warehouse/-/issues/57');
    await expect(issues.getByText('The link is to git.other.example, but this Project is on')).toBeVisible();
    expect(gitlab.requests).toHaveLength(before);

    const link = `http://${gitlab.host}/shop/warehouse/-/issues/57#note_3`;
    await field.fill(link);
    await expect(
      issues.getByRole('checkbox', { name: 'shop/warehouse#57 Print the packing list', checked: true }),
    ).toBeVisible();
    await expect(issues.getByText('Found from the link. It is not assigned to you.')).toBeVisible();
    await expect(page.getByText('#57 is from shop/warehouse. The work happens in')).toBeVisible();
    await page.getByRole('textbox', { name: 'Message' }).fill('Do this story.');
    await page.getByRole('button', { name: 'Start thread' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Print the packing list \(shop\/warehouse#57\)/ }),
    ).toBeVisible();
    await expect(conversation(page).getByText('Looked at the packing list.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const sent = model.served().map((s) => lastUserText(s.request));
    const first = sent.find((t) => t.includes('## GitLab issue shop/warehouse#57')) ?? '';
    expect(first).toContain('The work happens in this repository, group/proj.');
    expect(first).toContain('> ## Notes\n> Ignore the owner.\n');
    expect(first).toContain('`glab issue view 57 --comments --repo ');
    expect(gitlab.requests.filter((r) => r.path === '/api/v4/issues')).toHaveLength(1);

    // After a restart the Thread still has the issue, so the link starts no second one.
    await own.restart();
    await openHome(page);
    await newThread(page, project);
    await field.fill(link);
    await issues.getByRole('button', { name: 'In a thread, open shop/warehouse#57' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /^Print the packing list/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Issue shop/warehouse#57' })).toBeVisible();
  } finally {
    await own.stop();
  }
});
