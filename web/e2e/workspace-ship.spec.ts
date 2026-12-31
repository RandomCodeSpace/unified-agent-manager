// Ship (docs/guide/git-and-gitlab.md "Ship"): the owner's one click takes a Thread's work to a merged request. The pack
// has no GitLab, so the case runs a service of its own whose origin is a stand-in on loopback: git's own HTTP backend
// over a bare repository, and the API reads uam makes. uam runs glab from the system folders only, which the pack cannot
// stand in for, so the merge here is the one a person makes on the host's page; ship_test.go covers uam's own.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { conversation, expect, lastUserText, openHome, test, threadState, toggleDetails, turnDetails } from './harness';
import { threadId } from './settings-helpers';
import { ownService } from './shell-helpers';
import { bash, chain, commit, git, startWorktreeThread, worktrees } from './workspace-helpers';

const HOST = '127.0.0.1';
const TOKEN = `glpat-e2e-${Math.random().toString(36).slice(2, 12)}`;

/** Answers a git request with `git http-backend`, the CGI program behind git over HTTP. */
function serveGit(root: string, req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '', `http://${HOST}`);
  const cgi = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: req.method,
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      CONTENT_LENGTH: req.headers['content-length'] ?? '',
      HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
      GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      REMOTE_USER: 'agent',
      REMOTE_ADDR: HOST,
    },
  });
  req.pipe(cgi.stdin);
  const chunks: Buffer[] = [];
  cgi.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  cgi.on('close', () => {
    const out = Buffer.concat(chunks);
    const end = out.indexOf('\r\n\r\n');
    const headers = out.subarray(0, end).toString('latin1').split('\r\n');
    let status = 200;
    for (const line of headers) {
      const [name, value = ''] = line.split(/: (.*)/s);
      if (name === 'Status') status = Number.parseInt(value, 10);
      else res.setHeader(name, value);
    }
    res.writeHead(status).end(out.subarray(end + 4));
  });
}

/** A GitLab with one project: a branch pushed to it has merge request !1 at once. */
async function fakeGitLab(source: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uam-e2e-ship-'));
  const bare = path.join(root, 'group', 'proj.git');
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  git(source, 'clone', '-q', '--bare', source, bare);
  git(bare, 'config', 'http.receivepack', 'true');
  const mr = { state: 'opened', pipeline: 'running', status: 'ci_still_running', branch: '', sha: '' };
  let web = '';
  const server = http.createServer((req, res) => {
    const [route, query = ''] = (req.url ?? '').split('?');
    if (route.startsWith('/group/')) return serveGit(root, req, res);
    const send = (status: number, body: unknown) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers['private-token'] !== TOKEN) return send(401, { message: '401 Unauthorized' });
    const project = '/api/v4/projects/group%2Fproj';
    const params = new URLSearchParams(query);
    if (mr.state === 'opened') mr.sha = mr.branch && git(bare, 'rev-parse', `refs/heads/${mr.branch}`);
    const request = {
      iid: 1,
      title: 'Add a greeting',
      web_url: `${web}/-/merge_requests/1`,
      sha: mr.sha,
      state: mr.state,
      source_project_id: 42,
      target_project_id: 42,
      target_branch: 'main',
      detailed_merge_status: mr.status,
      head_pipeline: { id: 91, project_id: 42, status: mr.pipeline, sha: mr.sha, ref: mr.branch },
    };
    if (route === '/api/v4/user') return send(200, { id: 7, username: 'tester' });
    if (route === project) return send(200, { id: 42, path_with_namespace: 'group/proj', web_url: web });
    if (route === `${project}/merge_requests`) {
      const branch = params.get('source_branch') ?? '';
      if (git(bare, 'branch', '--list', branch)) mr.branch = branch;
      request.sha = mr.sha = mr.branch && (mr.sha || git(bare, 'rev-parse', `refs/heads/${mr.branch}`));
      return send(200, mr.branch === branch && params.get('state') === mr.state ? [request] : []);
    }
    if (route === `${project}/merge_requests/1`) return send(200, request);
    // No discussions, and no pipeline of the branch itself.
    if (route.startsWith(project) || route.startsWith('/api/v4/projects/42/')) return send(200, []);
    send(404, { message: '404 Not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const port = (server.address() as AddressInfo).port;
  web = `http://${HOST}:${port}/group/proj`;
  return {
    web,
    host: `${HOST}:${port}`,
    mr,
    /** A person merges on the host's page, as a squash. */
    merge: () => {
      const dir = path.join(root, 'page');
      git(root, 'clone', '-q', bare, dir);
      git(dir, 'merge', '-q', '--squash', `origin/${mr.branch}`);
      git(dir, 'commit', '-q', '-m', 'Add a greeting (!1)');
      git(dir, 'push', '-q', 'origin', 'HEAD:main');
      mr.state = 'merged';
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('one click ships a Thread: the agent pushes and opens the request, a second model reads it, its row says each state, and the merge cleans up', async ({
  browser,
  uam,
  model,
  workdir,
}) => {
  const gitlab = await fakeGitLab(workdir);
  git(workdir, 'remote', 'add', 'origin', `${gitlab.web}.git`);
  // Not a fetch: git here blocks this process, which serves it.
  git(workdir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(workdir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const saved = await page.request.patch('/api/settings', {
      data: { ship: true, ship_review: true, gitlab_hosts: [{ host: gitlab.host, auth_source: 'pat', token: TOKEN }] },
    });
    expect(saved.ok()).toBe(true);
    // The review is a background call: no tools, and a system prompt of its own. Its answer takes a while.
    const reviews: string[] = [];
    uam.scripts.push({
      match: {
        predicate: (req) =>
          !req.tools?.length &&
          req.messages.some((m) => m.role === 'system' && JSON.stringify(m.content).includes('You review a change')),
      },
      response: (req) => {
        reviews.push(lastUserText(req));
        return { content: '{"faults":[]}' };
      },
      chaos: { latencyMs: 4000 },
    });
    chain(model, 'add a greeting', [[bash('write', 'echo hello > greeting.txt')]], 'Added greeting.txt.');
    const tree = await startWorktreeThread(page, own.project, 'add a greeting', true);
    await expect(threadState(page, 'Finished')).toBeVisible();
    const id = threadId(page);
    chain(
      model,
      'Ship this work.',
      [[bash('ship', `${commit('feat: add a greeting', 'greeting.txt')} && git push -q -u origin ${tree.branch}`)]],
      'Opened !1 into main.',
    );

    await page.getByRole('button', { name: 'Thread actions' }).click();
    await page.getByRole('menuitem', { name: 'Ship…' }).click();
    const ask = page.getByRole('alertdialog', { name: 'Ship this thread?' });
    await expect(ask).toContainText('1 file');
    await expect(ask).toContainText(tree.branch);
    await expect(ask).toContainText('into main');
    await expect(ask.getByRole('checkbox', { name: 'Merge when the checks pass' })).toBeChecked();
    await ask.getByRole('button', { name: 'Ship', exact: true }).click();
    await expect(conversation(page).getByText('Opened !1 into main.')).toBeVisible();
    // The message is UAM's caption in the details, not the owner's words.
    await toggleDetails(turnDetails(page));
    await expect(
      conversation(page).getByRole('button', {
        name: /\bUAM ships this thread · asked the agent to commit, push and open the request Done\b/,
      }),
    ).toBeVisible();
    await expect(conversation(page).getByText('Ship this work.')).toBeHidden();

    // The end of the turn has the request read at once; the owner's Refresh does it again.
    const column = page.getByRole('complementary', { name: 'Work' });
    const row = (state: string) => column.getByRole('link', { name: new RegExp(`^Merge request !1 ${state}$`, 'i') });
    await expect(row('reviewing')).toHaveAttribute('href', `${gitlab.web}/-/merge_requests/1`);
    await expect(row('checks running')).toBeVisible();
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toContain('+hello');
    expect(git(tree.path, 'rev-parse', '@{upstream}')).toBe(git(tree.path, 'rev-parse', 'HEAD'));
    const refresh = () => page.request.post(`/api/sessions/${id}/gitlab/refresh`, { data: {} });
    Object.assign(gitlab.mr, { pipeline: 'success', status: 'discussions_not_resolved' });
    await refresh();
    const long = row('waiting for open discussions');
    await expect(long).toBeVisible();
    // A long state goes below the name and does not cut it.
    expect(await long.getByText('Merge request !1').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    gitlab.mr.status = 'not_approved';
    await refresh();
    await expect(row('waiting for approval')).toBeVisible();
    await page.getByRole('button', { name: 'Thread actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Stop shipping' })).toBeVisible();
    // Settle, as Archive, would end the Ship: it asks first.
    await page.getByRole('menuitem', { name: 'Settle…' }).click();
    const settle = page.getByRole('alertdialog', { name: 'Settle this thread?' });
    await expect(settle).toContainText('This ends its Ship. Reopen does not start it again.');
    await settle.getByRole('button', { name: 'Cancel' }).click();
    await expect(settle).toBeHidden();
    await expect(row('waiting for approval')).toBeVisible();

    // The approval came and a person merged it on the host, while no page shows the Thread.
    const thread = page.url();
    await openHome(page);
    gitlab.merge();
    await refresh();
    await expect.poll(() => worktrees(workdir)).toEqual([]);
    // The branch goes after its worktree.
    await expect.poll(() => git(workdir, 'branch', '--list', tree.branch)).toBe('');
    expect(git(workdir, 'show', 'origin/main:greeting.txt')).toBe('hello');
    await page.goto(thread);
    await expect(row('merged')).toBeVisible();
    await expect(threadState(page, 'Settled')).toBeVisible();
  } finally {
    await own.stop();
    await gitlab.close();
  }
});
