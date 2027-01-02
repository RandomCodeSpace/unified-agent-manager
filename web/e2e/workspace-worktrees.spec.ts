// Threads in their own git worktree (docs/guide/git-and-gitlab.md, "Branches and worktrees"; docs/guide/threads.md, "Settle, archive, and delete").
import fs from 'node:fs';
import path from 'node:path';
import { type Page } from '@playwright/test';
import {
  turnsWithActions,
  openTurnMenu,
  conversation,
  expect,
  freshPointer,
  newThread,
  openHome,
  send,
  test,
  threadState,
  openPlaces,
  placeButton,
} from './harness';
import { ownForm, pressForm, useMockUtility } from './composer-helpers';
import { keepSettings, openSettings } from './settings-helpers';
import {
  allowEach,
  bash,
  capturedTurn,
  changeList,
  changesPanel,
  commit,
  git,
  startWorktreeThread,
  worktrees,
} from './workspace-helpers';

/** Settles the open Thread from its header menu. */
async function settle(page: Page) {
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Settle/ }).click();
}

/** Settles a Thread with nothing unsaved. The menu says "Settle…" until the page knows of the last commit. */
async function settleClean(page: Page) {
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Settle\b/ }).click();
}

test("a Thread in a new worktree works on its own uam/ branch, and the Project folder's branch is untouched", async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.toolRound(
    'work in a worktree',
    [bash('call_where', 'pwd > where.txt && echo w > b.txt')],
    'Worked in the worktree.',
  );
  const tree = await startWorktreeThread(page, project, 'work in a worktree');
  await allowEach(page, 1);
  await expect(conversation(page).getByText('Worked in the worktree.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  // The branch and its folder share the name made from the first message's key words.
  expect(tree).toEqual({ path: `${workdir}/.worktrees/uam-work-worktree`, branch: 'uam/work-worktree' });
  expect(fs.readFileSync(path.join(tree.path, 'where.txt'), 'utf8').trim()).toBe(tree.path);
  expect(fs.readFileSync(path.join(tree.path, 'b.txt'), 'utf8')).toBe('w\n');
  expect(fs.existsSync(path.join(workdir, 'b.txt'))).toBe(false);
  expect(fs.existsSync(path.join(workdir, 'where.txt'))).toBe(false);
  expect(git(workdir, 'branch', '--show-current')).toBe('main');

  // The chip shows the Thread's own branch; the branch it started from is in its name and tip.
  const chip = page.getByRole('button', { name: `Worktree from main, branch ${tree.branch}`, exact: true });
  await expect(chip).toBeVisible();
  await expect(chip).toHaveText(tree.branch);
  await page.getByRole('button', { name: /^Changes 2 files\b.*Show them$/ }).click();
  const files = (await changeList(await changesPanel(page))).getByRole('button', { name: /\.txt/ });
  await expect(files).toHaveCount(2);
  await expect(files.nth(0)).toHaveAccessibleName(/^b\.txt/);
  await expect(files.nth(1)).toHaveAccessibleName(/^where\.txt/);
});

test('a long first message names the branch and its folder by its key words; one in another alphabet gets the name the Utility model writes', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  // The naming call is a background one: no tools, and a system prompt that asks for a branch name.
  uam.scripts.push({
    match: {
      userMessage: 'ночная сборка',
      predicate: (req) =>
        !req.tools?.length &&
        req.messages.some((m) => m.role === 'system' && JSON.stringify(m.content).includes('name a git branch')),
    },
    response: { content: 'fix-arm64-nightly-build' },
  });
  model.reply('ночная сборка', 'On it.');
  model.reply('nightly build', 'On it.');
  const restore = await useMockUtility(uam);
  try {
    const long = await startWorktreeThread(
      page,
      project,
      'can you look at why the nightly build is failing on arm64 and fix it',
    );
    expect(long.branch).toBe('uam/nightly-build-failing-arm64');
    const calls = async () =>
      (
        (await uam.api('GET', '/api/utility')) as { calls: { purpose: string; outcome: string; valid?: boolean }[] }
      ).calls.filter((c) => c.purpose === 'branch-name');
    expect(await calls()).toEqual([]);
    const tree = await startWorktreeThread(page, project, 'посмотри, почему ночная сборка падает на arm64');
    expect(tree).toEqual({
      path: `${workdir}/.worktrees/uam-fix-arm64-nightly-build`,
      branch: 'uam/fix-arm64-nightly-build',
    });
    await expect(threadState(page, 'Finished')).toBeVisible();
    // Counted as any other Utility call.
    expect(await calls()).toMatchObject([{ outcome: 'ok', valid: true }]);
  } finally {
    await restore();
  }
});

test('a new worktree takes its branch prefix from Settings, and its folder keeps the uam- name', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['branch_prefix']);
  try {
    await uam.api('PATCH', '/api/settings', { branch_prefix: 'feat' });
    model.reply('work on a prefixed branch', 'Done on the prefixed branch.');
    const tree = await startWorktreeThread(page, project, 'work on a prefixed branch');
    await expect(conversation(page).getByText('Done on the prefixed branch.')).toBeVisible();
    expect(tree.branch).toMatch(/^feat\/[a-z0-9-]+$/);
    expect(path.basename(tree.path)).toBe(`uam-${tree.branch.replaceAll('/', '-')}`);
  } finally {
    await restore();
  }
});

test('New worktree on an existing branch checks that branch out: its commits land there, no uam/ branch is made, and settling keeps it', async ({
  page,
  project,
  model,
  workdir,
}) => {
  git(workdir, 'branch', 'feature/x');
  model.toolRound(
    'work on feature x',
    [bash('call_fx', `echo x > x.txt && ${commit('feat: x', 'x.txt')}`)],
    'Committed on feature x.',
  );
  await openHome(page);
  await newThread(page, project);
  // The branches for a worktree of their own show once a name is searched, or a worktree is chosen.
  const menu = await openPlaces(page);
  await menu.getByRole('combobox', { name: 'Find a branch' }).fill('feature/x');
  await menu.getByRole('option', { name: /^New worktree on a branch that exists feature\/x/ }).click();
  await expect(menu).toBeHidden();
  await expect(placeButton(page)).toHaveAccessibleName('Place: New worktree on feature/x');
  await send(page, 'work on feature x');
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  await allowEach(page, 1);
  await expect(conversation(page).getByText('Committed on feature x.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  expect(worktrees(workdir)).toEqual([{ path: `${workdir}/.worktrees/feature-x`, branch: 'feature/x' }]);
  expect(git(workdir, 'log', '-1', '--format=%s', 'feature/x')).toBe('feat: x');
  expect(git(workdir, 'branch', '--list', 'uam/*')).toBe('');
  expect(git(workdir, 'branch', '--show-current')).toBe('main');
  await expect(page.getByRole('button', { name: 'Worktree on feature/x', exact: true })).toBeVisible();

  await settleClean(page);
  await expect(threadState(page, 'Settled')).toBeVisible();
  await expect.poll(() => worktrees(workdir)).toEqual([]);
  expect(git(workdir, 'log', '-1', '--format=%s', 'feature/x')).toBe('feat: x');
});

test('settling a worktree Thread asks over uncommitted work; once committed it settles, removes the worktree, keeps the branch, and Reopen brings it back', async ({
  page,
  project,
  model,
}) => {
  model.toolRound('leave dirty work', [bash('call_dirty', 'echo dirty >> README.md')], 'Left a dirty file.');
  model.toolRound('commit the work', [bash('call_commit', commit('feat: d', 'README.md'))], 'Committed the work.');
  model.toolRound(
    'where am I now',
    [bash('call_back', 'git branch --show-current > br.txt && pwd >> br.txt')],
    'Back in the worktree.',
  );
  const tree = await startWorktreeThread(page, project, 'leave dirty work');
  const conv = conversation(page);
  await allowEach(page, 1);
  await expect(conv.getByText('Left a dirty file.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await settle(page);
  const guard = page.getByRole('alertdialog', { name: 'Settle with unsaved work?' });
  await expect(guard.getByRole('list', { name: 'Not committed' })).toHaveText('README.md');
  await expect(guard.getByRole('button', { name: 'Open Changes' })).toBeVisible();
  await expect(guard.getByRole('button', { name: 'Settle anyway' })).toBeVisible();
  await guard.getByRole('button', { name: 'Cancel' }).click();
  await expect(guard).toBeHidden();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await send(page, 'commit the work');
  await allowEach(page, 1);
  await expect(conv.getByText('Committed the work.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(git(tree.path, 'status', '--porcelain')).toBe('');

  // Clean, and no remote to push to: it settles at once.
  await settleClean(page);
  await expect(threadState(page, 'Settled')).toBeVisible();
  await expect(guard).toHaveCount(0);
  await expect.poll(() => worktrees(project.dir)).toEqual([]);
  expect(fs.existsSync(tree.path)).toBe(false);
  expect(git(project.dir, 'log', '-1', '--format=%s', tree.branch)).toBe('feat: d');

  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: 'Reopen' }).click();
  await send(page, 'where am I now');
  await allowEach(page, 1);
  await expect(conv.getByText('Back in the worktree.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(worktrees(project.dir)).toEqual([tree]);
  expect(fs.readFileSync(path.join(tree.path, 'br.txt'), 'utf8')).toBe(`${tree.branch}\n${tree.path}\n`);
  expect(fs.readFileSync(path.join(tree.path, 'README.md'), 'utf8')).toBe('# Fixture\ndirty\n');
  expect(git(project.dir, 'branch', '--list', 'uam/*').split('\n')).toHaveLength(1);
  await expect(
    page.getByRole('button', { name: `Worktree from main, branch ${tree.branch}`, exact: true }),
  ).toBeVisible();
});

test('Settle anyway on a worktree with uncommitted work keeps its folder', async ({ page, project, model }) => {
  model.toolRound(
    'leave work behind',
    [bash('call_left', 'echo left >> README.md && echo new > new.txt')],
    'Left work behind.',
  );
  const tree = await startWorktreeThread(page, project, 'leave work behind');
  await allowEach(page, 1);
  await expect(conversation(page).getByText('Left work behind.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await settle(page);
  const guard = page.getByRole('alertdialog', { name: 'Settle with unsaved work?' });
  await expect(guard.getByRole('list', { name: 'Not committed' })).toHaveText('README.md');
  await guard.getByRole('button', { name: 'Settle anyway' }).click();
  await expect(guard).toBeHidden();
  await expect(threadState(page, 'Settled')).toBeVisible();
  expect(worktrees(project.dir)).toEqual([tree]);
  expect(fs.readFileSync(path.join(tree.path, 'README.md'), 'utf8')).toBe('# Fixture\nleft\n');
  expect(fs.readFileSync(path.join(tree.path, 'new.txt'), 'utf8')).toBe('new\n');
});

test('settling keeps a worktree that holds an ignored file, and Settings counts the file as not committed', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(path.join(workdir, '.gitignore'), 'out/\nnode_modules/\n');
  git(workdir, 'add', '.gitignore');
  git(workdir, 'commit', '-q', '-m', 'ignore out');
  model.toolRound(
    'write a report',
    [bash('call_report', 'mkdir -p out node_modules && echo r > out/report.csv && echo x > node_modules/x')],
    'Wrote the report.',
  );
  const tree = await startWorktreeThread(page, project, 'write a report');
  await allowEach(page, 1);
  await expect(conversation(page).getByText('Wrote the report.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(git(tree.path, 'status', '--porcelain')).toBe('');

  // Nothing git tracks is pending, so it settles without asking.
  await settleClean(page);
  await expect(threadState(page, 'Settled')).toBeVisible();

  await openSettings(page, 'Projects and worktrees');
  const row = page
    .getByRole('list', { name: 'Worktrees', exact: true })
    .getByRole('listitem')
    .filter({ hasText: tree.branch });
  // out/ counts; node_modules/ is made again by an install and does not.
  await expect(row).toContainText('1 file not committed');
  expect(fs.readFileSync(path.join(tree.path, 'out/report.csv'), 'utf8')).toBe('r\n');
  expect(worktrees(project.dir)).toEqual([tree]);

  await row.getByRole('button', { name: `Remove worktree ${tree.branch}` }).click();
  // The question in the row names what git ignores as a whole: here the folder with the file.
  const confirm = row.getByRole('group', { name: '1 file is not committed. It will be lost:' });
  await expect(confirm).toContainText('out/ ignored');
  // The safe button takes the place of the one that was pressed.
  await freshPointer(page);
  await row.getByRole('button', { name: /^Cancel/ }).click();
  expect(fs.existsSync(path.join(tree.path, 'out/report.csv'))).toBe(true);
});

test("a new worktree starts where the repository's worktreeBaseRef says and goes where the user's worktreePathTemplate says", async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  // origin's default branch is main; the Project folder works on topic, a commit ahead.
  const origin = `${workdir}-origin.git`;
  git(path.dirname(workdir), 'clone', '-q', '--bare', workdir, origin);
  git(workdir, 'remote', 'add', 'origin', origin);
  git(workdir, 'fetch', '-q', 'origin');
  git(workdir, 'remote', 'set-head', 'origin', 'main');
  git(workdir, 'switch', '-q', '-c', 'topic');
  fs.mkdirSync(path.join(workdir, '.github', 'copilot'), { recursive: true });
  // A repository cannot choose where it is checked out: its template is not used.
  fs.writeFileSync(
    path.join(workdir, '.github', 'copilot', 'settings.json'),
    JSON.stringify({ worktreeBaseRef: 'defaultBranch', worktreePathTemplate: `${workdir}-repo-says/{branchSlug}` }),
  );
  fs.writeFileSync(path.join(workdir, 'topic.txt'), 'topic\n');
  git(workdir, 'add', '.github/copilot/settings.json', 'topic.txt');
  git(workdir, 'commit', '-q', '-m', 'topic');
  const main = git(workdir, 'rev-parse', 'origin/main');

  const user = path.join(uam.home, '.copilot', 'settings.json');
  const before = fs.existsSync(user) ? fs.readFileSync(user, 'utf8') : null;
  const template = `${uam.home}/trees/{repo}/{branchSlug}`;
  fs.mkdirSync(path.dirname(user), { recursive: true });
  fs.writeFileSync(user, JSON.stringify({ ...(before ? JSON.parse(before) : {}), worktreePathTemplate: template }));
  try {
    model.reply('start from the default branch', 'Started from the default branch.');
    const tree = await startWorktreeThread(page, project, 'start from the default branch');
    await expect(conversation(page).getByText('Started from the default branch.')).toBeVisible();
    expect(tree.path).toBe(`${uam.home}/trees/${path.basename(workdir)}/${tree.branch.replaceAll('/', '-')}`);
    expect(fs.existsSync(`${workdir}-repo-says`)).toBe(false);
    expect(git(tree.path, 'rev-parse', 'HEAD')).toBe(main);
    expect(fs.existsSync(path.join(tree.path, 'topic.txt'))).toBe(false);
    const system = JSON.stringify(model.served()[0].request.messages.filter((m) => m.role === 'system'));
    expect(system).toContain(`on the branch ${tree.branch}, started from main`);
    expect(git(workdir, 'branch', '--show-current')).toBe('topic');
  } finally {
    if (before === null) fs.rmSync(user, { force: true });
    else fs.writeFileSync(user, before);
  }
});

test('Branch from here on a worktree Thread makes a new worktree on a new branch at its commit, with its uncommitted files', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(path.join(workdir, '.gitignore'), '*.log\n');
  git(workdir, 'add', '.gitignore');
  git(workdir, 'commit', '-q', '-m', 'ignore logs');
  model.toolRound(
    'work to branch from',
    [
      bash(
        'call_work',
        `echo c > c.txt && ${commit('feat: c', 'c.txt')} && echo dirty >> README.md && echo u > u.txt && echo ignored > x.log`,
      ),
    ],
    'Work to branch from.',
  );
  const source = await startWorktreeThread(page, project, 'work to branch from', true);
  const conv = conversation(page);
  await expect(conv.getByText('Work to branch from.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const head = git(source.path, 'rev-parse', 'HEAD');
  const status = git(source.path, 'status', '--porcelain');
  const url = page.url();
  // Branching while uam still reads the finished turn is refused ("the thread changed while reading its record").
  await capturedTurn(page, 0);

  await openTurnMenu(turnsWithActions(page).first());
  await page.getByRole('menuitem', { name: 'Branch from here' }).click();
  await pressForm(ownForm(page, 'Branch'), 'Branch thread');
  await expect(page).not.toHaveURL(url);
  await expect.poll(() => worktrees(project.dir).length).toBe(2);
  const branched = worktrees(project.dir).find((w) => w.path !== source.path)!;

  expect(branched.branch).toMatch(/^uam\//);
  expect(branched.branch).not.toBe(source.branch);
  expect(git(branched.path, 'rev-parse', 'HEAD')).toBe(head);
  expect(fs.readFileSync(path.join(branched.path, 'README.md'), 'utf8')).toBe('# Fixture\ndirty\n');
  expect(fs.readFileSync(path.join(branched.path, 'u.txt'), 'utf8')).toBe('u\n');
  expect(fs.existsSync(path.join(branched.path, 'x.log'))).toBe(false);
  await expect(
    page.getByRole('button', { name: `Worktree from main, branch ${branched.branch}`, exact: true }),
  ).toBeVisible();
  // The source is as it was.
  expect(git(source.path, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(source.path, 'status', '--porcelain')).toBe(status);
  expect(fs.readFileSync(path.join(source.path, 'x.log'), 'utf8')).toBe('ignored\n');
});

test('Settings lists the worktrees biggest first, with each Thread, its stage and what is not saved', async ({
  page,
  project,
  model,
}) => {
  model.title('make a big tree', 'Big tree');
  model.title('make a small tree', 'Small tree');
  model.toolRound('make a big tree', [bash('call_big', 'head -c 3000000 /dev/zero > big.bin')], 'Big tree made.');
  model.toolRound('make a small tree', [bash('call_small', 'echo s >> README.md')], 'Small tree made.');
  const big = await startWorktreeThread(page, project, 'make a big tree', true);
  await expect(conversation(page).getByText('Big tree made.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const small = await startWorktreeThread(page, project, 'make a small tree', true);
  await expect(conversation(page).getByText('Small tree made.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await settle(page);
  await page
    .getByRole('alertdialog', { name: 'Settle with unsaved work?' })
    .getByRole('button', { name: 'Settle anyway' })
    .click();
  await expect(threadState(page, 'Settled')).toBeVisible();

  await openSettings(page, 'Projects and worktrees');
  const rows = page.getByRole('list', { name: 'Worktrees', exact: true }).getByRole('listitem');
  const bigRow = rows.filter({ hasText: big.branch });
  const smallRow = rows.filter({ hasText: small.branch });
  await expect(bigRow).toContainText('Big tree');
  await expect(bigRow).toContainText('1 file not committed');
  await expect(bigRow).toContainText('3 MB');
  await expect(bigRow).not.toContainText('settled');
  await expect(smallRow).toContainText('Small tree');
  await expect(smallRow).toContainText('settled');
  await expect(smallRow).toContainText('1 file not committed');
  // Other tests of this worker may have left worktrees; these two keep their order among them.
  const order = await rows.evaluateAll(
    (items, branches) => branches.map((b) => items.findIndex((li) => li.textContent?.includes(b))),
    [big.branch, small.branch],
  );
  expect(order[0]).toBeGreaterThanOrEqual(0);
  expect(order[0]).toBeLessThan(order[1]);
});

/** Gives the repository at `workdir` an origin whose default branch is main, and returns its folder. */
function withOrigin(workdir: string) {
  const origin = `${workdir}-origin.git`;
  git(path.dirname(workdir), 'clone', '-q', '--bare', workdir, origin);
  git(workdir, 'remote', 'add', 'origin', origin);
  git(workdir, 'fetch', '-q', 'origin');
  git(workdir, 'remote', 'set-head', 'origin', 'main');
  return origin;
}

test('a new Thread starts in a new worktree from the newest commit on the remote; a setting starts it in the Project folder', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  // Somebody pushed to main, which nothing here knows yet, and the Project folder works on another branch.
  const origin = withOrigin(workdir);
  const old = git(workdir, 'rev-parse', 'main');
  fs.writeFileSync(path.join(workdir, 'pushed.txt'), 'pushed\n');
  git(workdir, 'add', 'pushed.txt');
  git(workdir, 'commit', '-q', '-m', 'pushed by somebody');
  git(workdir, 'push', '-q', 'origin', 'main');
  git(workdir, 'reset', '-q', '--hard', old);
  git(workdir, 'update-ref', 'refs/remotes/origin/main', old);
  git(workdir, 'switch', '-q', '-c', 'topic');

  // The Project's frame is read again at most every two seconds: wait for the one that knows the default branch.
  await expect
    .poll(async () => {
      const list = (await uam.api('GET', '/api/projects')) as { projects: { id: string; default_branch?: string }[] };
      return list.projects.find((p) => p.id === project.id)?.default_branch;
    })
    .toBe('main');
  model.reply('start without a choice', 'Started without a choice.');
  await openHome(page);
  await newThread(page, project);
  await expect(placeButton(page)).toHaveAccessibleName('Place: New worktree from origin/main');
  await send(page, 'start without a choice');
  await expect(conversation(page).getByText('Started without a choice.')).toBeVisible();
  const [tree] = worktrees(workdir);
  expect(fs.existsSync(path.join(tree.path, 'pushed.txt'))).toBe(true);
  expect(git(tree.path, 'rev-parse', 'HEAD')).toBe(git(origin, 'rev-parse', 'main'));
  expect(git(workdir, 'branch', '--show-current')).toBe('topic');

  const restore = await keepSettings(uam, ['threads_in_folder']);
  try {
    await openSettings(page, 'Projects and worktrees');
    await page
      .getByRole('radiogroup', { name: 'New threads in' })
      .getByRole('radio', { name: 'Project folder' })
      .click();
    await expect
      .poll(async () => ((await uam.api('GET', '/api/settings')) as { threads_in_folder?: boolean }).threads_in_folder)
      .toBe(true);
    await openHome(page);
    await newThread(page, project);
    await expect(placeButton(page)).toHaveAccessibleName('Place: Project folder on topic');
  } finally {
    await restore();
  }
});

test('Settings says why a branch stays, deletes one only after it named what is lost, and Clean up merged takes what is merged', async ({
  page,
  project,
  model,
  workdir,
}) => {
  withOrigin(workdir);
  model.toolRound(
    'add a page',
    [bash('call_page', `echo p > page.txt && ${commit('feat: page', 'page.txt')}`)],
    'Added the page.',
  );
  const tree = await startWorktreeThread(page, project, 'add a page', true);
  await expect(conversation(page).getByText('Added the page.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await settle(page);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Settle anyway' }).click();
  await expect(threadState(page, 'Settled')).toBeVisible();
  await expect.poll(() => worktrees(workdir)).toEqual([]);
  // A branch of a thread that is deleted long ago.
  const left = `uam/left-${path.basename(workdir).toLowerCase()}`;
  git(workdir, 'switch', '-q', '-c', left);
  fs.writeFileSync(path.join(workdir, 'left.txt'), 'left\n');
  git(workdir, 'add', 'left.txt');
  git(workdir, 'commit', '-q', '-m', 'left behind');
  git(workdir, 'switch', '-q', 'main');
  const branches = () => git(workdir, 'branch', '--format=%(refname:short)').split('\n').sort();
  expect(branches()).toEqual(['main', tree.branch, left].sort());

  await openSettings(page, 'Projects and worktrees');
  await page.getByRole('tab', { name: /^Branches/ }).click();
  const rows = page.getByRole('list', { name: 'Branches without a worktree' }).getByRole('listitem');
  const row = rows.filter({ hasText: tree.branch });
  await expect(row).toContainText('Not merged');
  await expect(row).toContainText('1 commit only here');
  await expect(row).toContainText('settled');

  // Nothing is merged yet: the clean-up leaves both.
  const clean = page.getByRole('button', { name: 'Clean up merged…' });
  const cleanUp = page.getByRole('group', { name: 'Branches without a worktree' });
  await clean.click();
  await expect(cleanUp.getByText('UAM knows of nothing that is merged now.')).toBeVisible();
  await cleanUp.getByRole('button', { name: 'Look and clean up' }).click();
  await expect(page.getByRole('status').filter({ hasText: / stays?\.$/ })).toBeVisible();
  expect(branches()).toEqual(['main', tree.branch, left].sort());

  await rows.getByRole('button', { name: `Delete branch ${left}` }).click();
  const confirm = rows.getByRole('group', { name: '1 commit is on no other branch. It will be lost.' });
  await expect(confirm).toBeVisible();
  await freshPointer(page);
  await rows.getByRole('button', { name: /^Cancel/ }).click();
  await expect(confirm).toBeHidden();
  expect(branches()).toContain(left);
  await freshPointer(page);
  await rows.getByRole('button', { name: `Delete branch ${left}` }).click();
  await expect(confirm).toBeVisible();
  await freshPointer(page);
  await confirm.getByRole('button', { name: 'Delete branch' }).click();
  // The row stays at its place and says what became of it.
  await expect(rows.filter({ hasText: left })).toContainText('Deleted.');
  expect(branches()).toEqual(['main', tree.branch].sort());

  git(workdir, 'push', '-q', 'origin', `${tree.branch}:main`);
  await clean.click();
  await cleanUp.getByRole('button', { name: /^(Look and clean up|Delete \d)/ }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Removed .*branch/ })).toBeVisible();
  await expect(row).toContainText('Merged and deleted');
  expect(branches()).toEqual(['main']);
});
