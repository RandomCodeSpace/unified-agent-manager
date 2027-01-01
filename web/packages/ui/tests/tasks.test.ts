import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  childParts,
  filteredProject,
  groupTasks,
  mostRecentProject,
  endedUnread,
  reportedAbove,
  showsFinish,
  shownState,
  tasksOf,
  threadActivity,
  visibleProjects,
} from '../src/lib/tasks.ts';

const p1 = { id: 'p1', name: 'one', dir: '/one', created_at: '2026-09-20T10:00:00Z' };
const p2 = { id: 'p2', name: 'two', dir: '/two', created_at: '2026-09-23T10:00:00Z' };
const s = (id, project_id, created_at, extra = {}) => ({
  id,
  project_id,
  created_at,
  updated_at: created_at,
  state: 'completed',
  ...extra,
});

test('a project lists its tasks newest first', () => {
  const list = [
    s('a', 'p1', '2026-09-21T00:00:00Z'),
    s('b', 'p2', '2026-09-22T00:00:00Z'),
    s('c', 'p1', '2026-09-24T00:00:00Z'),
  ];
  assert.deepEqual(
    tasksOf(list, 'p1').map((t) => t.id),
    ['c', 'a'],
  );
});

test('active tasks come first; settled and archived go to their shelves', () => {
  const list = [
    s('a', 'p1', '1'),
    s('b', 'p1', '2', { stage: 'settled' }),
    s('c', 'p1', '3', { stage: 'archived' }),
    s('d', 'p1', '4', { stage: 'active' }),
  ];
  const g = groupTasks(list);
  assert.deepEqual(
    g.active.map((t) => t.id),
    ['a', 'd'],
  );
  assert.deepEqual(
    g.settled.map((t) => t.id),
    ['b'],
  );
  assert.deepEqual(
    g.archived.map((t) => t.id),
    ['c'],
  );
});

test('Settled lists the newest settled first; records without a settled time go last', () => {
  const list = [
    s('a', 'p1', '1', { stage: 'settled' }),
    s('b', 'p1', '2', { stage: 'settled', settled_at: '2026-10-08T10:00:00Z' }),
    s('c', 'p1', '3', { stage: 'settled', settled_at: '2026-10-09T10:00:00Z' }),
  ];
  assert.deepEqual(
    groupTasks(list).settled.map((t) => t.id),
    ['c', 'b', 'a'],
  );
});

test('the project filter shows one project while it exists, else every project', () => {
  assert.deepEqual(visibleProjects([p1, p2], null), [p1, p2]);
  assert.deepEqual(visibleProjects([p1, p2], 'p2'), [p2]);
  assert.deepEqual(visibleProjects([p1, p2], 'gone'), [p1, p2]);
  assert.deepEqual(visibleProjects([], 'p1'), []);
  assert.equal(filteredProject([p1, p2], 'p1'), p1);
  assert.equal(filteredProject([p1, p2], 'gone'), null);
  assert.equal(filteredProject([p1, p2], null), null);
});

test("New task targets the open task's project, else the project with the newest activity", () => {
  const list = [s('a', 'p1', '2026-09-24T09:00:00Z')];
  assert.equal(mostRecentProject([p1, p2], list, 'a')?.id, 'p1');
  assert.equal(mostRecentProject([p1, p2], list, null)?.id, 'p1');
  assert.equal(mostRecentProject([p1, p2], [], null)?.id, 'p2');
  assert.equal(mostRecentProject([], [], null), undefined);
});

test('sidebar search combines title, project and branch words, including shelved tasks', async () => {
  const { matchesTask } = await import('../src/lib/tasks.ts');
  const project = { name: 'Unified agent manager', dir: '/repo/uam', branch: 'feat/web' };
  const task = { name: '', title: 'Review development status', stage: 'archived' };
  assert.equal(matchesTask(task, project, ' REVIEW   web '), true);
  assert.equal(matchesTask(task, project, 'uam status'), true);
  assert.equal(matchesTask(task, project, 'missing'), false);
  assert.equal(matchesTask(task, project, '  '), true);
});

test("sidebar search finds a Thread by its own worktree branch, not only the Project's", async () => {
  const { matchesTask } = await import('../src/lib/tasks.ts');
  const project = { name: 'Notes', dir: '/repo/notes', branch: 'main' };
  const task = { name: '', title: 'Add a notes line', branch: 'uam/add-notes-line', stage: 'active' };
  assert.equal(matchesTask(task, project, 'uam/add-notes-line'), true);
  assert.equal(matchesTask(task, project, 'main'), true);
  assert.equal(matchesTask({ ...task, branch: undefined }, project, 'uam/add-notes-line'), false);
});

test('flat sidebar retains every lifecycle, filters projects and searches without regrouping by project', async () => {
  const { sidebarTasks } = await import('../src/lib/tasks.ts');
  const projects = [
    { id: 'a', name: 'Alpha', dir: '/a', branch: 'main' },
    { id: 'b', name: 'Beta', dir: '/b', branch: 'topic' },
  ];
  const sessions = [
    { id: 'old', project_id: 'a', title: 'Older', created_at: '2026-01-01', updated_at: '2026-01-01', stage: 'active' },
    {
      id: 'new',
      project_id: 'b',
      title: 'Newest',
      created_at: '2026-03-01',
      updated_at: '2026-03-01',
      stage: 'settled',
    },
    {
      id: 'archived',
      project_id: 'a',
      title: 'Archive',
      created_at: '2026-02-01',
      updated_at: '2026-02-01',
      stage: 'archived',
    },
    { id: 'orphan', project_id: 'missing', title: 'Unavailable', created_at: '2026-04-01', updated_at: '2026-04-01' },
  ];
  assert.deepEqual(
    sidebarTasks(projects, sessions, null).map((t) => t.id),
    ['new', 'archived', 'old'],
  );
  assert.deepEqual(
    sidebarTasks(projects, sessions, 'a').map((t) => t.id),
    ['archived', 'old'],
  );
  assert.deepEqual(
    sidebarTasks(projects, sessions, null, 'topic newest').map((t) => t.id),
    ['new'],
  );
  assert.deepEqual(sidebarTasks(projects, sessions, 'a', 'topic'), []);
  assert.deepEqual(
    sidebarTasks(projects, sessions, 'deleted').map((t) => t.id),
    ['new', 'archived', 'old'],
  );
  assert.equal(sessions[0].id, 'old');
});

test('working threads span projects and count once per row, excluding requests, shelves and missing projects', () => {
  const { working } = threadActivity(
    [p1, p2],
    [
      s('start', 'p1', '1', { state: 'starting' }),
      s('live', 'p2', '2', { state: 'working', subagents_running: 3 }),
      s('children', 'p1', '3', { subagents_running: 4 }),
      s('compact', 'p2', '4', { compacting: true }),
      s('pending', 'p2', '5', { state: 'working', pending: 1 }),
      s('permission', 'p1', '6', { state: 'awaiting_permission', subagents_running: 2 }),
      s('done', 'p1', '7', { background_tasks_running: 1 }),
      s('settled', 'p1', '8', { state: 'working', stage: 'settled' }),
      s('archived', 'p2', '9', { state: 'working', stage: 'archived' }),
      s('gone', 'gone', '10', { state: 'working' }),
    ],
  );
  assert.deepEqual(
    working.map((thread) => thread.id),
    ['start', 'live', 'children', 'compact'],
  );
});

test('the needs-you count follows the sidebar rows: attention states and pending requests, never the shelves', async () => {
  const { needsYouCount, pageTitle } = await import('../src/lib/tasks.ts');
  const list = [
    s('a', 'p1', '1', { state: 'awaiting_permission' }),
    s('b', 'p1', '2', { state: 'awaiting_answer' }),
    s('c', 'p1', '3', { state: 'working', pending: 2 }),
    s('d', 'p1', '4', { state: 'working', pending: true }),
    s('e', 'p1', '5', { state: 'working', pending: 0 }),
    s('f', 'p1', '6', { state: 'awaiting_permission', stage: 'archived' }),
    s('g', 'p1', '7', { state: 'completed' }),
  ];
  assert.equal(needsYouCount(list), 4);
  assert.equal(needsYouCount([]), 0);
  assert.equal(pageTitle(0, null), 'UAM');
  assert.equal(pageTitle(3, null), '(3) UAM');
  assert.equal(pageTitle(0, 'Fix redraw'), 'UAM - Fix redraw');
  assert.equal(pageTitle(2, 'Fix redraw'), '(2) UAM - Fix redraw');
  assert.equal(pageTitle(1, ''), '(1) UAM - New thread');
  assert.equal(pageTitle(0, null, 1), 'UAM · 1 working');
  assert.equal(pageTitle(3, 'Fix redraw', 4), '(3) UAM · 4 working - Fix redraw');
});

test('project search matches every word in the name or directory, names first', async () => {
  const { searchProjects } = await import('../src/lib/tasks.ts');
  const projects = [
    { id: 'a', name: 'dotfiles', dir: '/home/dev/dotfiles' },
    { id: 'b', name: 'notes-site', dir: '/home/dev/projects/notes-site' },
    { id: 'c', name: 'uam', dir: '/home/dev/projects/unified-agent-manager' },
  ];
  assert.deepEqual(
    searchProjects(projects, '').map((p) => p.id),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    searchProjects(projects, 'Notes').map((p) => p.id),
    ['b'],
  );
  // A directory-only hit ranks after a name hit.
  assert.deepEqual(
    searchProjects(projects, 'projects').map((p) => p.id),
    ['b', 'c'],
  );
  assert.deepEqual(
    searchProjects(projects, 'unified manager').map((p) => p.id),
    ['c'],
  );
  assert.deepEqual(searchProjects(projects, 'missing'), []);
  // No Project's folder is UAM's own: only its name matches.
  const scratch = [...projects, { id: 'np', name: 'No Project', dir: '/home/dev/.config/uam/scratch', scratch: true }];
  assert.deepEqual(searchProjects(scratch, 'uam scratch'), []);
  assert.deepEqual(searchProjects(scratch, 'project scratch'), []);
  assert.deepEqual(
    searchProjects(scratch, 'no project').map((p) => p.id),
    ['np', 'b'],
  );
});

test('the palette starts on the filtered project, else the most recently active one', async () => {
  const { newTaskProject } = await import('../src/lib/tasks.ts');
  const sessions = [s('x', 'p1', '2026-09-24T00:00:00Z')];
  assert.equal(newTaskProject([p1, p2], sessions, 'p2', null)?.id, 'p2');
  assert.equal(newTaskProject([p1, p2], sessions, null, null)?.id, 'p1');
  // A filter naming a removed Project counts as none.
  assert.equal(newTaskProject([p1, p2], sessions, 'gone', null)?.id, 'p1');
  assert.equal(newTaskProject([p1, p2], sessions, null, 'x')?.id, 'p1');
});

test('Ready for you holds the Threads whose last turn ended unseen and that ask nothing', () => {
  const at = '2026-09-25T10:00:00Z';
  const row = (over: object) => endedUnread(s('x', 'p1', at, { unread: true, ...over }));
  assert.equal(row({ state: 'completed' }), true);
  // Stopped by a limit, or closed since it finished: ended all the same.
  assert.equal(row({ state: 'cancelled' }), true);
  assert.equal(row({ state: 'closed' }), true);
  assert.equal(row({ state: 'completed', unread: undefined }), false);
  assert.equal(row({ state: 'completed', stage: 'settled' }), false);
  // It works again, or its subagents still do.
  assert.equal(row({ state: 'working' }), false);
  assert.equal(row({ state: 'completed', subagents_running: 1 }), false);
  // UAM goes on with this one by itself.
  assert.equal(row({ state: 'failed', retry: { at, attempt: 1, of: 3 } }), false);
  // Needs you lists these.
  assert.equal(row({ state: 'failed' }), false);
  assert.equal(row({ state: 'awaiting_answer' }), false);
});

test('a Thread is reported above only while the Thread that started it works, or once that one ended a turn after it', () => {
  const child = s('c', 'p1', '2026-09-25T10:00:00Z', { state: 'completed', spawned_by: 'p' });
  const under = (at: string, over: object = {}) => reportedAbove(child, [child, s('p', 'p1', at, over)]);
  assert.equal(under('2026-09-25T09:00:00Z', { state: 'completed' }), false);
  assert.equal(under('2026-09-25T09:00:00Z', { state: 'working' }), true);
  assert.equal(under('2026-09-25T09:00:00Z', { state: 'awaiting_permission' }), true);
  // A fraction of a second later, which does not sort as text.
  assert.equal(under('2026-09-25T10:00:00.5Z', { state: 'completed' }), true);
  assert.equal(under('2026-09-25T11:00:00Z', { state: 'completed', stage: 'settled' }), false);
  assert.equal(reportedAbove(child, [child]), false);
  assert.equal(reportedAbove(s('o', 'p1', '2026-09-25T10:00:00Z', { state: 'completed' }), []), false);
});

test('a task whose turn ended shows Working while a subagent still runs', () => {
  assert.equal(shownState({ state: 'completed', subagents_running: 2 }), 'working');
  assert.equal(shownState({ state: 'idle', subagents_running: 1 }), 'working');
  assert.equal(shownState({ state: 'completed', subagents_running: 0 }), 'completed');
  // A request waiting for the user, or a failure, still says so.
  assert.equal(shownState({ state: 'awaiting_permission', subagents_running: 1 }), 'awaiting_permission');
  assert.equal(shownState({ state: 'failed', subagents_running: 1 }), 'failed');
});

test('a turn that ends with a message in the queue does not read Finished before the next one starts', async () => {
  const { isWorkingThread, taskStatus } = await import('../src/lib/tasks.ts');
  const ended = { state: 'completed', subagents_running: 0, queue_paused: false } as const;
  const label = (extra: object) => taskStatus(s('t', 'p1', '2026-10-01T12:00:00Z', { ...ended, ...extra }), true).label;
  // The events between two turns: the end of the first, then the message on its way.
  assert.equal(label({ queued: 1 }), 'Working');
  assert.equal(label({ queued: 0, sending: true }), 'Working');
  assert.equal(label({ queued: 0 }), 'Finished');
  // What holds the queue is said, or the Thread is Finished.
  const waiting = { reason: 'limit', limit: 1 };
  assert.equal(label({ queued: 1, waiting }), 'Waiting to start');
  assert.equal(isWorkingThread(s('t', 'p1', '2026-10-01T12:00:00Z', { ...ended, queued: 1, waiting })), false);
  assert.equal(label({ queued: 1, queue_paused: true }), 'Finished');
  assert.equal(label({ queued: 1, budget: { limit_usd: 1, reached: true } }), 'Finished');
  assert.equal(shownState({ ...ended, state: 'failed', queued: 1 }), 'failed');
});

test('a failed Thread that UAM tries again reads Retrying in the calm tone, and Error once UAM gave up', async () => {
  const { taskStatus } = await import('../src/lib/tasks.ts');
  const retry = { at: '2026-10-01T12:01:00Z', attempt: 1, of: 3 };
  const failed = { state: 'failed', failure_kind: 'rate_limit' } as const;
  const status = (extra: object) => taskStatus(s('t', 'p1', '2026-10-01T12:00:00Z', { ...failed, ...extra }), true);
  assert.equal(shownState({ ...failed, subagents_running: 0, retry }), 'retrying');
  assert.deepEqual(status({ retry }), {
    label: 'Retrying',
    text: 'Retrying · Rate limit reached',
    tone: 'warning',
  });
  assert.deepEqual(status({ retry, failure_kind: 'other' }), { label: 'Retrying', text: 'Retrying', tone: 'warning' });
  assert.deepEqual(status({}), { label: 'Error', text: 'Rate limit reached', tone: 'error' });
  // What works now, or waits for you, is said first.
  assert.equal(status({ retry, compacting: true }).label, 'Working');
  assert.equal(status({ retry, pending: 1 }).label, 'Needs answer');
});

test('a compacting Task shows Working, compacting in its detail', async () => {
  const { taskStatus } = await import('../src/lib/tasks.ts');
  for (const state of ['idle', 'completed', 'working', 'cancelled'])
    assert.equal(shownState({ state, subagents_running: 0, compacting: true }), 'working');
  // A request waiting for the user still wins.
  assert.equal(shownState({ state: 'awaiting_answer', subagents_running: 0, compacting: true }), 'awaiting_answer');
  assert.equal(
    taskStatus(s('t', 'p1', '2026-10-01T12:00:00Z', { state: 'completed', compacting: true }), true).text,
    'Working · compacting',
  );
  assert.equal(
    taskStatus(s('t', 'p1', '2026-10-01T12:00:00Z', { state: 'awaiting_permission', compacting: true })).text,
    'Needs permission to continue',
  );
});

test('a Task whose new worktree is set up is Starting, and its detail says why', async () => {
  const { taskStatus } = await import('../src/lib/tasks.ts');
  const text = (extra: object) =>
    taskStatus(s('t', 'p1', '2026-10-01T12:00:00Z', { state: 'starting', ...extra })).text;
  assert.equal(text({}), 'Starting');
  assert.equal(text({ setup_started_at: '2026-10-01T12:00:00Z' }), 'Starting · setting up the worktree');
});

test('the Tasks that need the user: a waiting request, or a failure until something is done about it', async () => {
  const { needsYouNow, needsYouCount } = await import('../src/lib/tasks.ts');
  const list = [
    s('ask', 'p1', '1', { state: 'awaiting_answer' }),
    s('pending', 'p1', '2', { state: 'working', pending: 1 }),
    s('failed*', 'p1', '3', { state: 'failed', unread: true }),
    // Opened, and nothing was repaired.
    s('failed-read', 'p1', '4', { state: 'failed' }),
    s('broke-read', 'p1', '4', { state: 'interrupted' }),
    // UAM goes on with this one by itself.
    s('retries*', 'p1', '8', {
      state: 'failed',
      unread: true,
      retry: { at: '2026-10-01T12:00:00Z', attempt: 1, of: 3 },
    }),
    s('broke*', 'p1', '5', { state: 'interrupted', unread: true }),
    s('done*', 'p1', '6', { state: 'completed', unread: true }),
    s('work', 'p1', '9', { state: 'working' }),
  ];
  assert.deepEqual(
    list.filter(needsYouNow).map((t) => t.id),
    ['ask', 'pending', 'failed*', 'failed-read', 'broke-read', 'broke*'],
  );
  assert.equal(needsYouCount(list), 6);
  assert.equal(needsYouCount([s('x*', 'p1', '1', { state: 'failed', stage: 'settled', unread: true })]), 0);
});

test('the Task list puts the latest activity first whatever the state, newest first on a tie', async () => {
  const { sidebarTasks } = await import('../src/lib/tasks.ts');
  const projects = [{ id: 'p1', name: 'P', dir: '/p' }];
  const list = [
    s('old-asks', 'p1', '2026-10-05T08:00:00Z', { state: 'awaiting_answer', updated_at: '2026-10-05T12:00:00Z' }),
    s('new-idle', 'p1', '2026-10-05T10:00:00Z', { state: 'completed', updated_at: '2026-10-05T10:00:00Z' }),
    s('mid-works', 'p1', '2026-10-05T09:00:00Z', { state: 'working', updated_at: '2026-10-05T11:00:00Z' }),
    s('tie', 'p1', '2026-10-05T07:00:00Z', { state: 'completed', updated_at: '2026-10-05T10:00:00Z' }),
  ];
  assert.deepEqual(
    sidebarTasks(projects, list, null).map((t) => t.id),
    ['old-asks', 'mid-works', 'new-idle', 'tie'],
  );
});

test('the Thread list follows what the owner did last, not what agents do', async () => {
  const { sidebarTasks } = await import('../src/lib/tasks.ts');
  const projects = [{ id: 'p1', name: 'P', dir: '/p' }];
  const at = (hour: number) => `2026-10-05T${String(hour).padStart(2, '0')}:00:00Z`;
  const list = [
    s('works', 'p1', at(1), { state: 'working', updated_at: at(12), owner_at: at(5) }),
    s('older-instance', 'p1', at(1), { state: 'completed', updated_at: at(7) }),
    s('answered', 'p1', at(1), { state: 'working', updated_at: at(8), owner_at: at(8) }),
    s('child', 'p1', at(6), { state: 'working', updated_at: at(11), owner_at: at(5) }),
  ];
  assert.deepEqual(
    sidebarTasks(projects, list, null).map((t) => t.id),
    ['answered', 'older-instance', 'child', 'works'],
  );
});

test('a Task row says in plain words what it needs or how it stands', async () => {
  const { taskNeed, taskStatus } = await import('../src/lib/tasks.ts');
  const now = Date.parse('2026-10-01T12:00:00Z');
  const at = (min) => new Date(now - min * 60000).toISOString();
  const status = (extra, unread = false) => taskStatus(s('t', 'p1', at(60), extra), unread, now).text;
  assert.equal(
    status({ state: 'awaiting_answer', ask: { id: 'q', kind: 'question', title: 'Which option?' } }),
    'Needs answer: Which option?',
  );
  assert.equal(
    status({
      state: 'awaiting_answer',
      ask: {
        id: 'q2',
        kind: 'question',
        title: 'A `darwin` target is **not** __ready__ — see [docs](https://example.com) for `linux/*` and `__init__`',
      },
    }),
    'Needs answer: A darwin target is not ready — see docs for linux/* and __init__',
  );
  assert.equal(
    status({ state: 'awaiting_permission', ask: { id: 'p', kind: 'permission', title: 'Run shell command' } }),
    'Needs permission to run a shell command',
  );
  assert.equal(
    status({ state: 'awaiting_permission', ask: { id: 'p', kind: 'permission', title: 'Confirm deploy' } }),
    'Needs permission to confirm deploy',
  );
  assert.equal(status({ state: 'awaiting_permission' }), 'Needs permission to continue');
  assert.equal(status({ state: 'awaiting_answer' }), 'Needs answer');
  assert.equal(
    status({ state: 'awaiting_answer', ask: { id: 'r', kind: 'plan_review', title: 'Plan ready' } }),
    'Needs answer: plan ready',
  );
  // Home groups rows by kind and shows the request alone.
  const need = (over) => taskNeed(s('t', 'p1', '2026-10-01T12:00:00Z', over));
  assert.deepEqual(
    need({ state: 'awaiting_answer', ask: { id: 'q', kind: 'question', title: 'Pick `darwin` or **linux**' } }),
    { kind: 'answer', text: 'Pick darwin or linux' },
  );
  assert.deepEqual(need({ state: 'awaiting_answer', ask: { id: 'r', kind: 'plan_review', title: 'Plan ready' } }), {
    kind: 'answer',
    text: 'plan ready',
  });
  assert.deepEqual(
    need({ state: 'awaiting_permission', ask: { id: 'p', kind: 'permission', title: 'Run shell command' } }),
    { kind: 'permission', text: 'run a shell command' },
  );
  assert.deepEqual(need({ state: 'awaiting_permission' }), { kind: 'permission', text: '' });
  // A permission row names its command or path, on one line.
  assert.deepEqual(
    need({
      state: 'awaiting_permission',
      ask: { kind: 'permission', title: 'Run shell command', detail: 'git status --short\nls -ld t2-perm' },
    }),
    { kind: 'permission', text: 'run a shell command', detail: 'git status --short' },
  );
  // A turn the owner's Deny ended is stopped by them, never Finished.
  assert.deepEqual(
    taskStatus(s('t', 'p1', '2026-10-01T12:00:00Z', { state: 'completed', denied: 'rm -rf x' }), false),
    {
      label: 'Stopped',
      text: 'Stopped by you: you denied rm -rf x',
      tone: 'muted',
    },
  );
  assert.equal(need({ state: 'failed' }), null);
  assert.equal(status({ state: 'working', updated_at: at(30), event_at: at(12) }), 'Working · quiet 12m');
  assert.equal(status({ state: 'working', updated_at: at(30), event_at: at(1) }), 'Working');
  assert.equal(status({ state: 'working', updated_at: at(90) }), 'Working · quiet 1h');
  assert.equal(status({ state: 'completed' }, true), 'Finished, unread');
  assert.equal(status({ state: 'completed' }), 'Finished');
  assert.equal(
    status({ state: 'completed', outcome: 'Fixed the test; tests pass' }),
    'Finished · Fixed the test; tests pass',
  );
  // "Answered" is how the turn ended, not a state: Home and the row tip read Finished.
  assert.equal(status({ state: 'completed', outcome: 'Answered' }), 'Finished');
  assert.equal(status({ state: 'interrupted' }), 'Interrupted');
  assert.equal(status({ state: 'completed', outcome: 'Fixed the test' }, true), 'Finished, unread · Fixed the test');
  // What the turn found is detail, never a state: failing tests and commands read in the outcome's words.
  assert.equal(
    status({ state: 'completed', outcome: 'Tests fail; 2 commands failed' }, true),
    'Finished, unread · Tests fail; 2 commands failed',
  );
  assert.equal(
    status({ state: 'completed', outcome: 'Fixed the test; tests pass; 1 command failed' }, true),
    'Finished, unread · Fixed the test; tests pass; 1 command failed',
  );
  assert.equal(
    status({ state: 'completed', outcome: 'Explained why tests fail; tests pass' }),
    'Finished · Explained why tests fail; tests pass',
  );
  assert.equal(
    taskStatus(s('t', 'p1', at(60), { state: 'completed', outcome: 'tests fail' }), false, now).label,
    'Finished',
  );
  assert.equal(
    taskStatus(s('t', 'p1', at(60), { state: 'completed', outcome: '3 commands failed' }), false, now).label,
    'Finished',
  );
  assert.equal(status({ state: 'failed' }), 'Stopped with an error');
  // The provider's category names the cause; one it does not name leaves the plain words.
  assert.equal(status({ state: 'failed', failure_kind: 'rate_limit' }), 'Rate limit reached');
  assert.equal(status({ state: 'failed', failure_kind: 'authentication' }), 'Sign-in needed');
  assert.equal(status({ state: 'failed', failure_kind: 'other' }), 'Stopped with an error');
  assert.equal(status({ state: 'failed', failure_kind: 'something_new' }), 'Stopped with an error');
  assert.equal(
    status({ state: 'failed', failure_kind: 'query', state_detail: 'HTTP 401 Bad credentials' }),
    'Sign-in needed',
  );
  assert.equal(status({ state: 'completed', failure_kind: 'rate_limit' }), 'Finished');
  // A background command that outlived the turn does not make it Working: the detail says it still runs.
  assert.equal(status({ state: 'completed', background_tasks_running: 1 }), 'Finished · 1 background command running');
  assert.equal(
    status({ state: 'completed', background_tasks_running: 2 }, true),
    'Finished, unread · 2 background commands running',
  );
  // No reason is not proof it was you: Copilot reports uam's own Stop and any other as user_initiated.
  assert.equal(status({ state: 'cancelled' }), 'Stopped');
  assert.equal(status({ state: 'cancelled', stop_reason: 'owner' }), 'You stopped it');
  // uam stopped it, not the owner: the service says what did.
  assert.equal(
    status({ state: 'cancelled', state_detail: "Stopped at the routine's time limit (5 min)" }),
    "Stopped at the routine's time limit (5 min)",
  );
  assert.equal(
    status({
      state: 'cancelled',
      stop_reason: 'time_limit',
      state_detail: "Stopped at the routine's time limit (5 min)",
    }),
    "Stopped at the routine's time limit (5 min)",
  );
  assert.equal(status({ state: 'cancelled', stop_reason: 'remote' }), 'Stopped: remote command');
  const objective = {
    id: 1,
    objective: 'Notes',
    status: 'paused',
    turn_count: 6,
    credits_used: 300,
    credit_limit: 300,
  };
  assert.equal(
    status({ state: 'cancelled', stop_reason: 'credit_limit', execution: { known: true, objective } }),
    'Autopilot stopped: credit limit reached · 300 of 300 credits used · 6 turns',
  );
  assert.equal(status({ state: 'cancelled', stop_reason: 'credit_limit' }), 'Autopilot stopped: credit limit reached');
  assert.equal(
    status({ state: 'cancelled', stop_reason: 'thread', state_detail: 'Stopped by the thread "Plan"' }),
    'Stopped by the thread "Plan"',
  );
  assert.equal(taskStatus(s('t', 'p1', at(60), { state: 'cancelled', stop_reason: 'mcp' })).label, 'Stopped');
  assert.equal(status({ state: 'completed', stage: 'settled' }), 'Settled');
});

test('compact Task labels retain request priority and distinguish working and finished states', async () => {
  const { taskStatus } = await import('../src/lib/tasks.ts');
  const label = (extra, unread = false) => taskStatus(s('t', 'p1', '2026-10-01T12:00:00Z', extra), unread).label;
  assert.equal(label({ state: 'awaiting_answer', compacting: true }), 'Needs answer');
  assert.equal(label({ state: 'awaiting_permission', compacting: true }), 'Needs permission');
  assert.equal(label({ state: 'working', pending: 1 }), 'Needs answer');
  assert.equal(label({ state: 'working', ask: { kind: 'question', title: 'Which one?' } }), 'Needs answer');
  assert.equal(label({ state: 'working', ask: { kind: 'plan_review', title: 'Plan ready' } }), 'Needs answer');
  assert.equal(label({ state: 'working', ask: { kind: 'permission', title: 'Write file' } }), 'Needs permission');
  assert.equal(label({ state: 'completed', compacting: true }, true), 'Working');
  assert.equal(label({ state: 'completed', subagents_running: 1 }, true), 'Working');
  assert.equal(label({ state: 'working', event_at: '2020-01-01T00:00:00Z' }), 'Working');
  assert.equal(label({ state: 'completed', outcome: 'A long outcome' }, true), 'Finished');
  assert.equal(label({ state: 'completed', outcome: 'A long outcome' }), 'Finished');
  for (const [state, expected] of Object.entries({
    starting: 'Starting',
    failed: 'Error',
    interrupted: 'Interrupted',
    cancelled: 'Stopped',
    closed: 'Idle',
    idle: 'Idle',
  }))
    assert.equal(label({ state }), expected);
  assert.equal(label({ state: 'completed', stage: 'settled' }), 'Settled');
  assert.equal(label({ state: 'completed', stage: 'archived' }), 'Archived');
});

test("a finished Task stays in the active list and reads Finished, even with an older service's done fields", async () => {
  const { taskStatus } = await import('../src/lib/tasks.ts');
  const old = s('t', 'p1', '2026-10-01T12:00:00Z', {
    done_at: '2026-10-01T12:05:00Z',
    done_line: 'Tests pass.',
    outcome: 'Fixed it',
  });
  assert.deepEqual(
    groupTasks([old]).active.map((t) => t.id),
    ['t'],
  );
  assert.equal('done' in groupTasks([old]), false);
  assert.deepEqual(taskStatus(old, true), { label: 'Finished', text: 'Finished, unread · Fixed it', tone: 'success' });
  assert.deepEqual(taskStatus(old, false), { label: 'Finished', text: 'Finished · Fixed it', tone: 'muted' });
});

test('a Thread held at its budget says Budget reached, not Finished', async () => {
  const { budgetHeld, taskStatus } = await import('../src/lib/tasks.ts');
  const held = s('t', 'p1', '2026-10-01T12:00:00Z', { outcome: 'Answered', budget: { spent: 0.4, reached: true } });
  assert.deepEqual(taskStatus(held, true), { label: 'Finished', text: 'Budget reached', tone: 'warning' });
  assert.equal(budgetHeld(held), true);
  // A turn still wrapping up at its budget works; a Thread under its budget is not held.
  assert.equal(budgetHeld({ ...held, state: 'working' }), false);
  assert.equal(budgetHeld({ ...held, budget: { spent: 0.1 } }), false);
});

test('Alt+J and Alt+K cycle through the Needs you Tasks and wrap', async () => {
  const { cycleTask } = await import('../src/lib/tasks.ts');
  assert.equal(cycleTask([], 'a', 1), null);
  assert.equal(cycleTask(['a', 'b', 'c'], null, 1), 'a');
  assert.equal(cycleTask(['a', 'b', 'c'], 'gone', -1), 'c');
  assert.equal(cycleTask(['a', 'b', 'c'], 'c', 1), 'a');
  assert.equal(cycleTask(['a', 'b', 'c'], 'a', -1), 'c');
  assert.equal(cycleTask(['a', 'b', 'c'], 'b', 1), 'c');
});

test('the finish card follows a completed turn, not while a subagent, the queue or compaction keeps the Task working', () => {
  const items = [
    { id: 'u', kind: 'user', time: 't' },
    { id: 'a', kind: 'assistant', time: 't', text: 'Done.' },
  ];
  const done = {
    state: 'completed',
    subagents_running: 0,
    turn_timings: [{ id: 'tt', started_at: 't', ended_at: 't', state: 'completed' }],
  };
  assert.equal(showsFinish(done, items, false), true);
  // The turn completed, but a subagent still runs or the conversation compacts: Working, no card yet.
  assert.equal(showsFinish({ ...done, subagents_running: 1 }, items, false), false);
  assert.equal(showsFinish({ ...done, compacting: true }, items, false), false);
  assert.equal(showsFinish({ ...done, queued: 1 }, items, false), false);
  assert.equal(showsFinish(done, items, true), false);
  assert.equal(showsFinish({ ...done, history_after: 'c' }, items, false), false);
  assert.equal(
    showsFinish({ ...done, turn_timings: [{ id: 'tt', started_at: 't', state: 'failed' }] }, items, false),
    false,
  );
  assert.equal(showsFinish(done, items.slice(0, 1), false), false);
});

test('unsaved git work at zero is no marker', async () => {
  const { pendingWork } = await import('../src/lib/tasks.ts');
  assert.equal(pendingWork(s('a', 'p1', '1', { git_pending: { uncommitted: 0, unpushed: 0 } })), null);
  assert.equal(pendingWork(s('a', 'p1', '1')), null);
  assert.deepEqual(pendingWork(s('a', 'p1', '1', { git_pending: { uncommitted: 1, unpushed: 0 } })), {
    uncommitted: 1,
    unpushed: 0,
  });
});

test("only a thread in its own worktree has its folder's work stop Settle", async () => {
  const { putAwayWork } = await import('../src/lib/tasks.ts');
  const pending = { git_pending: { uncommitted: 2, unpushed: 1 } };
  assert.equal(putAwayWork(s('a', 'p1', '1', pending)), null);
  assert.deepEqual(
    putAwayWork(s('a', 'p1', '1', { ...pending, worktree: { path: '/wt', branch: 'uam/x' } })),
    pending.git_pending,
  );
  assert.equal(putAwayWork(s('a', 'p1', '1', { worktree: { path: '/wt', branch: 'uam/x' } })), null);
});

test("a card's bar has a letter for each child, done first, and settled ones count as done", () => {
  const child = (state, extra = {}) =>
    s(state, 'p1', '2026-09-23T10:00:00Z', {
      stage: 'active',
      state,
      interactions: [],
      subagents_running: 0,
      ...extra,
    });
  assert.equal(
    childParts(
      [
        child('cancelled'),
        child('failed'),
        child('awaiting_answer'),
        child('working'),
        child('completed'),
        child('closed'),
        child('closed', { not_started: true }),
        child('interrupted'),
        // Finished turns with work that waits for the owner.
        child('completed', { queue_paused: true }),
        child('closed', { queue_paused: true }),
        child('completed', { budget: { reached: true } }),
      ],
      2,
    ),
    'ddddwyerrrrrr',
  );
  assert.equal(childParts([]), '');
});

test('"Input" is no Thread state label: waiting states read Needs answer or Needs permission', () => {
  // "Needs you" is only the aggregate count, never one Thread's state.
  for (const file of [
    'components/common/status.tsx',
    'components/sidebar/items.tsx',
    'lib/rowReason.ts',
    'components/StatusLine.tsx',
    'components/SubagentView.tsx',
    'lib/tasks.ts',
    'lib/routines.ts',
  ]) {
    const src = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /'Input'/, file);
    assert.doesNotMatch(src, /\bInput: \{/, file);
    assert.doesNotMatch(src, /'Needs you'/, file);
  }
});

test('a family groups forks and children across projects in owner order and retains its title when filtered', async () => {
  const { threadGroups } = await import('../src/lib/tasks.ts');
  const thread_group = { id: 'root' };
  const root = s('root', 'p1', '1', { thread_group, title: 'Messaging: coordinate the launch' });
  const fork = s('fork', 'p2', '4', { thread_group, fork_of: 'child' });
  const child = s('child', 'p1', '2', { thread_group, spawned_by: 'root' });
  const other = s('other', 'p1', '3');
  const all = [fork, other, child, root];
  assert.deepEqual(threadGroups(all).others, [
    { id: 'root', title: 'Messaging', members: [fork, child, root] },
    { members: [other] },
  ]);
  assert.deepEqual(threadGroups([fork], all).others, [{ id: 'root', title: 'Messaging', members: [fork] }]);
  const pin = { ...child, pinned: true };
  assert.deepEqual(threadGroups([fork, other, pin, root]).pinned, [
    { id: 'root', title: 'Messaging', members: [fork, pin, root] },
  ]);
});

test('the family name survives a missing original, respects the override and is independent of message senders', async () => {
  const { threadGroups, threadGroupName } = await import('../src/lib/tasks.ts');
  const thread_group = { id: 'deleted' };
  const old = s('old', 'p1', '1', { thread_group, name: 'Billing — layout' });
  const latest = s('new', 'p2', '2', { thread_group, name: 'Verify the total' });
  assert.equal(threadGroupName([latest, old]), 'Billing');
  assert.equal(threadGroupName([old, latest]), 'Billing');
  assert.equal(
    threadGroupName([{ ...old, thread_group: { id: 'deleted', name: 'Invoice checks' } }]),
    'Invoice checks',
  );
  const single = s('alone', 'p1', '3', { subagents_running: 2 });
  assert.deepEqual(
    threadGroups([single, old, latest]).others.map(({ members }) => members),
    [[single], [old, latest]],
  );
});

test('a Thread that waits to start says why, and neither needs the owner nor is ready for them', async () => {
  const { needsYouNow, startsAfter, taskStatus, waitingWhy } = await import('../src/lib/tasks.ts');
  const thread = (ended?) => waitingWhy({ reason: 'thread', thread: 'a', title: 'Fix the build', ended });
  assert.deepEqual(
    [
      waitingWhy({ reason: 'limit', limit: 4 }),
      waitingWhy({ reason: 'limit', limit: 1 }),
      waitingWhy({ reason: 'account' }),
      waitingWhy({ reason: 'restart' }),
      thread(),
      ...['failed', 'stopped', 'interrupted', 'archived', 'deleted'].map(thread),
      waitingWhy({ reason: 'thread', thread: 'a', ended: 'deleted' }),
    ],
    [
      '4 of 4 threads work',
      '1 of 1 thread works',
      'Its account is signed out',
      'Starts after the restart of UAM',
      'Starts after Fix the build',
      'Waits for Fix the build, which failed',
      'Waits for Fix the build, which was stopped',
      'Waits for Fix the build, which was interrupted',
      'Waits for Fix the build, which was archived',
      'Waits for Fix the build, which was deleted',
      'Waits for another thread, which was deleted',
    ],
  );
  const at = '2026-09-21T00:00:00Z';
  const waiting = { reason: 'limit', limit: 4 };
  const cut = s('cut', 'p1', at, { state: 'interrupted', unread: true });
  assert.deepEqual([needsYouNow(cut), needsYouNow({ ...cut, waiting })], [true, false]);
  const done = s('done', 'p1', at, { unread: true });
  assert.deepEqual([endedUnread(done), endedUnread({ ...done, waiting })], [true, false]);
  assert.equal(taskStatus({ ...cut, waiting }, true).label, 'Waiting to start');

  // What a new Thread can start after: unfinished ones of its Project, the newest activity first, and the one chosen before.
  const list = [
    s('finished', 'p1', at),
    s('works', 'p1', at, { state: 'working' }),
    s('asks', 'p1', '2026-09-22T00:00:00Z', { state: 'awaiting_answer' }),
    s('waits', 'p1', '2026-09-23T00:00:00Z', { state: 'idle', waiting }),
    s('serves', 'p1', '2026-09-20T00:00:00Z', { background_tasks_running: 1 }),
    s('elsewhere', 'p2', at, { state: 'working' }),
    s('away', 'p1', at, { stage: 'archived', queued: 1 }),
  ];
  assert.deepEqual(
    startsAfter(list, 'p1').map((t) => t.id),
    ['waits', 'asks', 'works', 'serves'],
  );
  assert.deepEqual(
    startsAfter(list, 'p1', 'finished').map((t) => t.id),
    ['waits', 'asks', 'finished', 'works', 'serves'],
  );
});
