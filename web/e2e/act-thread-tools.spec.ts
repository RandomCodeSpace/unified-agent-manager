// What a Thread keeps beside its conversation: todo dependencies, compaction, its custom agent, and uam's Background AI log.
import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  expect,
  newThread,
  openHome,
  pageTodo,
  rowName,
  send,
  startThread,
  test,
  threadState,
  todosPage,
} from './harness';
import { agentsHead, agentsPage, delegate, script, subagentAsked } from './activity-helpers';
import { closePage, openSetup, systemText, useMockUtility, pickMode } from './composer-helpers';

test('a todo of the page Todos says what it waits for and what then comes, each a way to that todo, and its description', async ({
  page,
  project,
  model,
  uam,
}) => {
  const sql = (id: string, query: string) => [{ id, name: 'sql', arguments: { description: 'Update todos', query } }];
  script(model, { userMessage: 'plan with dependencies' }, [
    sql(
      'call_add',
      "INSERT INTO todos (id, title, description, status) VALUES ('a','Read code','Find the failing path','done'),('b','Write fix','Patch the parser','in_progress'),('c','Test fix','Run the parser tests','pending'),('d','Ship fix','Tag and publish','pending'),('e','Write notes','Summarise what changed','pending');",
    ),
    sql('call_deps', "INSERT INTO todo_deps (todo_id, depends_on) VALUES ('b','a'),('c','b'),('d','c'),('e','a');"),
    'Planned with dependencies.',
  ]);
  const started = Date.now();
  const url = await startThread(page, project, 'plan with dependencies');
  const conv = conversation(page);
  await expect(conv.getByText('Planned with dependencies.')).toBeVisible();
  // The work column keeps the list once the turn ended: the open rows, and the done one under its fold.
  const todos = page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name: 'Todos' });
  await expect(todos.getByRole('heading', { name: 'Todos 1 of 5' })).toBeVisible();
  const kept = (title: string) =>
    todos.getByRole('button', { name: new RegExp(`^(?:Done|Not started|Waiting) ${title}\\b`) });
  await todos.getByRole('button', { name: '1 done' }).click();
  for (const title of ['Read code', 'Write fix', 'Test fix', 'Ship fix', 'Write notes']) {
    await expect(kept(title)).toBeVisible();
  }
  // The head opens the page, where a press opens a todo in its row: what it waits for, and what then comes.
  await todos.getByRole('button', { name: /^Todos 1 of 5/ }).click();
  const names = (title: string, label: string) =>
    todosPage(page)
      .getByRole('listitem')
      .filter({
        has: page.getByRole('button', { name: new RegExp(`^${title}\\b.*, (?:to do|done|waits|in progress)$`) }),
      })
      .getByRole('list', { name: label })
      .getByRole('button');
  await pageTodo(page, 'Test fix').click();
  await expect(names('Test fix', 'Waits for')).toHaveText(['Write fix, to do']);
  await expect(names('Test fix', 'Then comes')).toHaveText(['Ship fix, to do']);
  // A name leads to that todo.
  await names('Test fix', 'Then comes').click();
  await expect(pageTodo(page, 'Ship fix')).toHaveAttribute('aria-expanded', 'true');
  await expect(names('Ship fix', 'Waits for')).toHaveText(['Test fix, to do']);
  // Ready: the one row that it depends on is done, so it waits for nothing. Its description is in its row only.
  await expect(todosPage(page).getByText('Summarise what changed')).toHaveCount(0);
  await pageTodo(page, 'Write notes').click();
  await expect(names('Write notes', 'Waits for')).toHaveCount(0);
  await expect(todosPage(page).getByText('Summarise what changed')).toBeVisible();
  await expect(todosPage(page).getByText(/^Added /)).toBeVisible();
  // The service sends when the agent added each row, read from the session's own clock.
  const history = (await uam.api('GET', `/api/sessions/${url.split('#task=')[1]}/todos/history`)) as {
    live: { todos: { id: string; note?: string; created_at?: string }[] };
  };
  const notes = history.live.todos.find((t) => t.id === 'e')!;
  expect(notes.note).toBe('Summarise what changed');
  const created = Date.parse(notes.created_at!);
  expect(created).toBeGreaterThan(started - 60_000);
  expect(created).toBeLessThan(Date.now() + 60_000);
});

test('the page Todos has each todo once, below the message that added it, with counts that filter', async ({
  page,
  project,
  model,
}) => {
  const sql = (id: string, query: string) => [{ id, name: 'sql', arguments: { description: 'Update todos', query } }];
  script(
    model,
    { userMessage: 'plan two rows' },
    [
      sql(
        'call_plan',
        "INSERT INTO todos (id, title, status) VALUES ('a','Read code','pending'),('b','Write fix','pending');",
      ),
      'Planned two rows.',
    ],
    {},
    'plan',
  );
  script(
    model,
    { userMessage: 'finish the reading' },
    [sql('call_finish', "UPDATE todos SET status = 'done' WHERE id = 'a';"), 'Read it.'],
    {},
    'finish',
  );
  await startThread(page, project, 'plan two rows');
  const conv = conversation(page);
  await expect(conv.getByText('Planned two rows.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'finish the reading');
  await expect(conv.getByText('Read it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The head opens every todo by the message that added it.
  await page
    .getByRole('region', { name: 'Todos' })
    .getByRole('button', { name: /^Todos 1 of 2/ })
    .click();
  const todos = todosPage(page);
  const counts = todos.getByRole('group', { name: 'Show only' }).getByRole('button');
  await expect(counts).toHaveText(['1 to do', '1 done']);
  await expect(todos.getByRole('region', { name: '“plan two rows”' }).getByRole('listitem')).toHaveCount(2);
  await expect(todos.getByRole('region', { name: '“finish the reading”' })).toHaveCount(0);
  await expect(todos.getByText(/^As the last turn left it, /)).toBeVisible();
  await counts.first().click();
  await expect(pageTodo(page, 'Write fix')).toBeVisible();
  await expect(pageTodo(page, 'Read code')).toHaveCount(0);
});

test('/compact reads Compacting the conversation on the status line of a working Thread, then leaves a quiet note', async ({
  page,
  project,
  model,
}) => {
  model.reply('warm the compaction', 'Warm.');
  // The CLI asks the main model for the summary; it takes 3 s here.
  model.reply(
    'Please create a detailed summary of the conversation so far',
    '<overview>Warmed up.</overview><checkpoint_title>Warm up</checkpoint_title>',
    { chaos: { latencyMs: 3000 } },
  );
  model.reply('after the compaction', 'Still here.');
  await startThread(page, project, 'warm the compaction');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('/compact');
  await page.getByRole('button', { name: 'Run /compact' }).click();
  // Compacting is work: the Thread sits under Working, and its status line and its row say what the work is.
  await expect(
    page
      .getByRole('main')
      .getByRole('status')
      .filter({ hasText: /^Compacting the conversation/ }),
  ).toBeVisible();
  await expect(threadState(page, 'Working')).toBeVisible();
  const row = page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: rowName({ project: project.name }) });
  await expect(row).toHaveAccessibleName(rowName({ project: project.name, state: 'Working' }));

  await expect(conversation(page).getByText(/^Compacted the conversation/)).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(page.getByRole('main').getByText(/^Compacting the conversation/)).toHaveCount(0);
  await expect(row).toHaveAccessibleName(rowName({ project: project.name, state: 'Finished' }));
  await send(page, 'after the compaction');
  await expect(conversation(page).getByText('Still here.')).toBeVisible();
});

test('automatic compaction beside a turn is a quiet note on the line above the composer, and does not hold the turn', async ({
  page,
  project,
  model,
  uam,
}) => {
  // Half the context is the earliest Copilot compacts at, and one large reply passes it. The setting is the worker's: put back below.
  await uam.api('PATCH', '/api/settings', { compact_threshold: 50 });
  try {
    const big = Array.from(
      { length: 3200 },
      (_, i) => `filler paragraph ${i} ${'lorem ipsum dolor sit amet '.repeat(3)}`,
    ).join('\n\n');
    model.reply('fill the context', big, { chunkSize: 1_000_000 });
    // The summary takes 9 s; the turn beside it about 3.
    model.reply(
      'Please create a detailed summary of the conversation so far',
      '<overview>Filled.</overview><checkpoint_title>Fill</checkpoint_title>',
      { chaos: { latencyMs: 9000 } },
    );
    script(model, { userMessage: 'work beside it' }, [
      [{ id: 'call_beside', name: 'bash', arguments: { command: 'sleep 3', description: 'Work' } }],
      'Worked beside it.',
    ]);
    await openHome(page);
    await newThread(page, project);
    await pickMode(page, 'Allow all');
    await send(page, 'fill the context');
    await expect(threadState(page, 'Finished')).toBeVisible({ timeout: 60_000 });

    await send(page, 'work beside it');
    // Drawn on the count line (its words also go to screen readers apart).
    await expect(
      page.locator('[data-count-line] [aria-hidden="true"]').getByText('Compacting in background', { exact: true }),
    ).toBeVisible();
    await expect(threadState(page, 'Working')).toBeVisible();
    const conv = conversation(page);
    await expect(conv.getByText('Worked beside it.')).toBeVisible();
    // The turn ended first: the compaction neither held it nor has reported yet.
    await expect(conv.getByText(/^Compacted the conversation/)).toHaveCount(0);
    await expect(conv.getByText(/^Compacted the conversation · freed [\d,]+ tokens\.$/)).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
  } finally {
    await uam.api('PATCH', '/api/settings', { compact_threshold: 80 });
  }
});

test("the Agent tab lists the Project's custom agents, holds the choice during a turn, and the picked agent runs the next turn", async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, '.github/agents'), { recursive: true });
  fs.writeFileSync(
    path.join(workdir, '.github/agents/reviewer.agent.md'),
    '---\nname: reviewer\ndescription: Reviews code carefully\n---\nYou review code with the E2E-REVIEWER-MARK rule.\n',
  );
  model.reply('slow turn first', Array.from({ length: 40 }, (_, i) => `agent line ${i + 1}`).join('\n\n'), {
    latency: 250,
    chunkSize: 4,
  });
  model.reply('review this please', 'Reviewed.');
  await startThread(page, project, 'slow turn first');
  await expect(conversation(page).getByText('agent line 1', { exact: true })).toBeVisible();
  const agents = (await openSetup(page)).getByRole('radiogroup', { name: 'Agent' });
  await expect(agents.getByRole('radio', { name: 'Default' })).toBeChecked();
  const reviewer = agents.getByRole('radio', { name: 'reviewer Reviews code carefully' });
  // While the turn runs the choice cannot change.
  await expect(reviewer).toBeDisabled();
  await closePage(page);
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();

  await openSetup(page);
  await expect(reviewer).toBeEnabled();
  await reviewer.click();
  await expect(reviewer).toBeChecked();
  await closePage(page);
  await send(page, 'review this please');
  await expect(conversation(page).getByText('Reviewed.')).toBeVisible();
  const served = model.served();
  expect(systemText(served.find((s) => s.fixture === 'reply review this please')!.request)).toContain(
    'E2E-REVIEWER-MARK',
  );
  expect(systemText(served.find((s) => s.fixture === 'reply slow turn first')!.request)).not.toContain(
    'E2E-REVIEWER-MARK',
  );
});

test("Settings, Background AI logs uam's Utility calls, and a subagent's name costs none", async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await useMockUtility(uam);
  try {
    delegate(
      model,
      { userMessage: 'delegate the tally for the log' },
      [
        [
          {
            id: 'call_task',
            name: 'task',
            arguments: {
              name: 'counter',
              description: 'Count files',
              prompt: 'Tally for the log',
              agent_type: 'general-purpose',
            },
          },
        ],
        'Counter is at work.',
      ],
      'counter',
      'Tally back.',
    );
    script(
      model,
      subagentAsked('Tally for the log'),
      [
        [{ id: 'call_sub_tally', name: 'bash', arguments: { command: 'echo 3', description: 'Count' } }],
        'There are 3 files.',
      ],
      {},
      'subagent',
    );
    model.title('delegate the tally for the log', 'Tally thread');
    await openHome(page);
    await newThread(page, project);
    await pickMode(page, 'Allow all');
    await send(page, 'delegate the tally for the log');
    await expect(conversation(page).getByText('Tally back.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    // What the agent said it does names it.
    await agentsHead(page, '1').click();
    await agentsPage(page).getByRole('button', { name: '1 finished', expanded: false }).click();
    await agentsPage(page)
      .getByRole('button', { name: /^Count files / })
      .click();
    await expect(agentsPage(page).getByText('There are 3 files.')).toBeVisible();
    const id = page.url().split('#task=')[1];

    await page.goto('/#settings');
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Background AI' })
      .click();
    const section = page.getByRole('region', { name: 'Background AI' });
    await section.getByRole('button', { name: 'Show log' }).click();
    await expect(section.getByText('Thread title', { exact: true }).first()).toBeVisible();
    // The log's own record: only the title asked a model.
    const log = (await uam.api('GET', '/api/utility')) as { calls: { purpose: string; task_id?: string }[] };
    expect(log.calls.filter((c) => c.task_id === id).map((c) => c.purpose)).not.toContain('subagent-label');
  } finally {
    await restore();
  }
});
