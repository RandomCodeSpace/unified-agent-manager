// What the agent organises: subagents, the todo list, plan review and autopilot.
import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  enterOnRequest,
  expect,
  lastUserText,
  newThread,
  openHome,
  send,
  startThread,
  test,
  threadState,
  toggleDetails,
  turnDetails,
} from './harness';
import type { ChatCompletionRequest } from '@copilotkit/aimock';
import { agentRow, agentsSection, delegate, pickMode, script, subagentAsked } from './activity-helpers';
import { autopilotOn } from './settings-helpers';
import { startYoloThread } from './workspace-helpers';

// The Autopilot cases here need Settings → Autopilot on; the worker's service is shared, so each case puts it back.
let restoreAutopilot: (() => Promise<void>) | undefined;
test.beforeEach(async ({ uam }) => {
  restoreAutopilot = await autopilotOn(uam);
});
test.afterEach(async () => {
  await restoreAutopilot?.();
});

/** What the CLI sends the model between autopilot turns. */
const CONTINUE = 'You have not yet marked the task as complete';

test('a subagent shows in the Agents section while it works, opens its own transcript, and its work stays out of the thread', async ({
  page,
  project,
  model,
}) => {
  delegate(
    model,
    { userMessage: 'delegate the count' },
    [
      [
        {
          id: 'call_task',
          name: 'task',
          arguments: {
            name: 'counter',
            description: 'Count files',
            prompt: 'Count the files',
            agent_type: 'general-purpose',
          },
        },
      ],
      'Counter is at work.',
    ],
    'counter',
    'Subagent said 3.',
  );
  script(
    model,
    subagentAsked('Count the files'),
    [
      [{ id: 'call_sub_count', name: 'bash', arguments: { command: 'sleep 4; echo 3', description: 'Count' } }],
      'There are 3 files.',
    ],
    {},
    'subagent',
  );
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate the count');
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  const threadUrl = page.url();

  // Its row says what it runs now.
  const row = agentRow(page, 'Count files', 'running');
  await expect(row).toHaveAccessibleName(/ Running sleep 4; echo 3/);
  await expect(
    agentsSection(page).getByRole('button', { name: /^Agents 1 running ?\. Show the subagents$/ }),
  ).toBeVisible();
  await row.click();

  await expect(page).toHaveURL(/&agent=/);
  const transcript = page.getByRole('region', { name: /^Transcript of / });
  await expect(transcript.getByText('Count the files')).toBeVisible();
  // The reply itself: while it streams, the live line says its words too.
  await expect(transcript.getByRole('paragraph').filter({ hasText: 'There are 3 files.' })).toBeVisible();
  // Its own turn's details hold its command.
  await transcript.getByRole('button', { name: /this turn's details$/ }).click();
  await expect(transcript.getByRole('button', { name: /\bRan sleep 4; echo 3 Done ok/ })).toBeVisible();
  const subUrl = page.url();

  await page.goBack();
  await expect(page).toHaveURL(threadUrl);
  const conv = conversation(page);
  await expect(conv.getByText('Subagent said 3.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // Its end is one step of the details, before the words that follow from it; its reply opens there, and nothing else of
  // it shows.
  const line = conv.locator('[data-arrival]');
  await expect(line).toHaveCount(0);
  await expect(turnDetails(page)).toHaveAccessibleName(/· 1 subagent\b/);
  await toggleDetails(turnDetails(page));
  await expect(line).toHaveText(/\bCount files\s*finished: There are 3 files\.\s*Done\s*\d/);
  await expect(conv.getByRole('paragraph').filter({ hasText: 'There are 3 files.' })).toHaveCount(0);
  await line.getByRole('button', { name: /\bCount files finished: / }).click();
  await expect(line.getByRole('paragraph')).toHaveText('There are 3 files.');
  await line.getByRole('button', { name: /\bCount files finished: / }).click();
  await expect(conv.getByRole('button', { name: /sleep 4; echo 3/ })).toHaveCount(0);
  await expect(agentsSection(page).getByRole('button', { name: /^Agents 1 ?\. Show the subagents$/ })).toBeVisible();
  await agentsSection(page).getByRole('button', { name: '1 finished' }).click();
  // A background subagent that finished its work waits idle.
  await expect(agentRow(page, 'Count files', /^(finished|idle)$/)).toBeVisible();

  // The action beside the name opens the subagent's view.
  await line.hover();
  await line.getByRole('button', { name: 'Open Count files', exact: true }).click();
  await expect(page).toHaveURL(subUrl);
  await page.goto(subUrl);
  await expect(page.getByRole('region', { name: /^Transcript of / }).getByText('There are 3 files.')).toBeVisible();
});

test('uam keeps a todo item for each subagent, and shows a name its own name repeats once', async ({
  page,
  project,
  model,
}) => {
  delegate(
    model,
    { userMessage: 'delegate the tally' },
    [
      [
        {
          id: 'call_task',
          name: 'task',
          arguments: {
            name: 'count-files',
            description: 'Count files',
            prompt: 'Tally the files',
            agent_type: 'explore',
          },
        },
      ],
      'The count is at work.',
    ],
    'count-files',
    'Subagent said 3.',
  );
  script(
    model,
    subagentAsked('Tally the files'),
    [
      [{ id: 'call_sub_tally', name: 'bash', arguments: { command: 'sleep 8; echo 3', description: 'Count' } }],
      'There are 3 files.',
    ],
    {},
    'subagent',
  );
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate the tally');

  await expect(agentRow(page, 'Count files', 'running')).toBeVisible();
  await expect(agentsSection(page).getByText('count-files', { exact: true })).toHaveCount(0);
  // No agent wrote this item: the model only started the subagent.
  const todos = page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name: 'Todos' });
  await expect(
    todos.getByRole('button', { name: /^Count files ?, (now|in progress)\. Show its detail$/ }),
  ).toBeVisible();
  await expect(conversation(page).getByText('Subagent said 3.')).toBeVisible();
  await expect(todos.getByRole('heading')).toHaveText('Todos 1 of 1');
  expect(
    model.served().filter((s) => JSON.stringify(s.request.messages).includes('Keep your own row in the session')),
  ).toEqual([]);
});

test('the todo list counts each stage live in the work column, and keeps the end state of the turn', async ({
  page,
  project,
  model,
}) => {
  const sql = (id: string, query: string) => [{ id, name: 'sql', arguments: { description: 'Update todos', query } }];
  const wait = (id: string) => [{ id, name: 'bash', arguments: { command: 'sleep 3', description: 'Work' } }];
  script(model, { userMessage: 'plan the steps' }, [
    sql(
      'call_add',
      "INSERT INTO todos (id, title, status) VALUES ('a','Read code','in_progress'),('b','Write fix','pending'),('c','Test','pending');",
    ),
    wait('call_wait1'),
    sql(
      'call_next',
      "UPDATE todos SET status='done' WHERE id='a'; UPDATE todos SET status='in_progress' WHERE id='b';",
    ),
    wait('call_wait2'),
    sql('call_block', "UPDATE todos SET status='blocked', description='needs input' WHERE id='c';"),
    'Paused on the test.',
  ]);
  // Leave room for the full status sentence beside the reserved details area.
  await page.setViewportSize({ width: 1600, height: 900 });
  await startYoloThread(page, project, 'plan the steps');
  const conv = conversation(page);
  // The work column counts the current list, done of all its rows, and names the row the work is at.
  const todos = page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name: 'Todos' });
  const todo = (title: string, state: string) =>
    // A blocked row's name also holds why it is blocked.
    todos.getByRole('button', { name: new RegExp(`^${title}(?: [^,]*)?, ${state}\\. Show its detail$`) });
  await expect(todos.getByRole('heading')).toHaveText('Todos 0 of 3');
  await expect(todo('Read code', 'now')).toBeVisible();
  await todo('Write fix', 'to do').click();
  const reader = page.getByRole('dialog', { name: 'Todos', exact: true });
  await expect(reader).toContainText('Write fix');
  await page.keyboard.press('Escape');
  await expect(reader).toBeHidden();
  await expect(todos.getByRole('heading')).toHaveText('Todos 1 of 3');
  await expect(todo('Write fix', 'now')).toBeVisible();
  await expect(conv.getByText('Paused on the test.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  // Once the turn ended, the list keeps every row as the turn left it.
  await expect(todos.getByRole('heading')).toHaveText('Todos 1 of 3');
  await expect(todo('Write fix', 'in progress')).toBeVisible();
  await expect(todo('Test', 'blocked')).toBeVisible();
  await expect(todos.getByText('needs input')).toBeVisible();
  await todos.getByRole('button', { name: '1 done' }).click();
  await expect(todo('Read code', 'done')).toBeVisible();
});

test('the work column holds the counts beside the conversation; a panel or a phone leaves them to the count line', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const sql = (id: string, query: string) => [{ id, name: 'sql', arguments: { description: 'Update todos', query } }];
  script(model, { userMessage: 'narrow strip' }, [
    sql(
      'call_add',
      "INSERT INTO todos (id, title, status) VALUES ('a','Read code','in_progress'),('b','Write fix','pending'),('c','Test','blocked');",
    ),
    [{ id: 'call_file', name: 'create', arguments: { path: path.join(workdir, 'strip.txt'), file_text: 'one\n' } }],
    [{ id: 'call_wait', name: 'bash', arguments: { command: 'sleep 40', description: 'Wait' } }],
    'Done waiting.',
  ]);
  await page.setViewportSize({ width: 1600, height: 900 });
  await startYoloThread(page, project, 'narrow strip');
  const column = page.getByRole('complementary', { name: 'Work' });
  const count = page.getByRole('button', { name: /^Todos, 0 of 3 done\. Show them$/ });
  // Wide, the column counts the list and the count line repeats nothing.
  await expect(column.getByRole('region', { name: 'Todos' }).getByRole('heading')).toHaveText('Todos 0 of 3');
  await expect(count).toHaveCount(0);
  // Changes takes the column's place: the count line keeps the counts.
  await page.setViewportSize({ width: 1366, height: 768 });
  await column.getByRole('button', { name: /^Changes .*Show them$/ }).click();
  await expect(page.getByRole('complementary', { name: 'Changes' })).toBeVisible();
  await expect(count).toHaveText('Todos 0 of 3');
  await page.getByRole('button', { name: 'Close changes' }).click();
  await expect(count).toHaveCount(0);
  // A phone has no room for the column: the count line opens it as a sheet at the section.
  await page.setViewportSize({ width: 390, height: 844 });
  await count.click();
  await expect(page.getByRole('dialog', { name: 'Work' }).getByRole('region', { name: 'Todos' })).toBeVisible();
});

test("a later turn's todo count holds only the rows it changes, as Earlier turns keeps it", async ({
  page,
  project,
  model,
}) => {
  const sql = (id: string, query: string) => [{ id, name: 'sql', arguments: { description: 'Update todos', query } }];
  script(model, { userMessage: 'start the list' }, [
    sql(
      'call_first',
      "INSERT INTO todos (id, title, status) VALUES ('a','Read code','done'),('b','Write fix','pending'),('c','Test','pending');",
    ),
    'Two left open.',
  ]);
  script(model, { userMessage: 'add the docs step' }, [
    sql('call_docs', "INSERT INTO todos (id, title, status) VALUES ('d','Write docs','in_progress');"),
    [{ id: 'call_wait', name: 'bash', arguments: { command: 'sleep 4', description: 'Work' } }],
    sql('call_docs_done', "UPDATE todos SET status='done' WHERE id='d';"),
    'Docs written.',
  ]);
  script(model, { userMessage: 'close the fix' }, [
    sql('call_fix_done', "UPDATE todos SET status='done' WHERE id='b';"),
    'Fix closed.',
  ]);
  await startYoloThread(page, project, 'start the list');
  const conv = conversation(page);
  await expect(conv.getByText('Two left open.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'add the docs step');
  // The current list holds every row: the open ones the first turn left, and the one this turn added.
  const todos = page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name: 'Todos' });
  await expect(todos.getByRole('heading')).toHaveText('Todos 1 of 4');
  await expect(todos.getByRole('button', { name: /^Write docs ?, now\. Show its detail$/ })).toBeVisible();
  await expect(conv.getByText('Docs written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'close the fix');
  await expect(conv.getByText('Fix closed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // Each turn keeps its own count: the docs turn counts only the row it changed, not the rows left open.
  await todos.getByRole('button', { name: /^Earlier turns/ }).click();
  await expect(todos.getByRole('button', { name: /^Turn at .*, “add the docs step”: 1 of 1 done$/ })).toBeVisible();
  await expect(
    todos.getByRole('button', { name: /^Turn at .*, “start the list”: 1 of 3 done, 2 to do$/ }),
  ).toBeVisible();
});

test('plan review: Plan ready asks for an answer, feedback revises the plan, and Approve plan implements it', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  model.reply('warm the plan', 'Ready to plan.');
  const url = await startThread(page, project, 'warm the plan');
  await expect(threadState(page, 'Finished')).toBeVisible();
  // Plan mode asks the agent to keep the plan in its session folder, named by the Thread's session ID.
  const planFile = path.join(uam.home, '.copilot', 'session-state', url.split('#task=')[1], 'plan.md');
  const review = (id: string, summary: string) => [
    { id, name: 'exit_plan_mode', arguments: { summary, recommendedAction: 'interactive' } },
  ];
  script(model, { userMessage: 'My request: add a hello script' }, [
    [{ id: 'call_write1', name: 'create', arguments: { path: planFile, file_text: '# Plan\n\n- Add hello.sh\n' } }],
    review('call_plan1', '- Add hello.sh'),
    [
      {
        id: 'call_write2',
        name: 'edit',
        arguments: { path: planFile, old_str: '- Add hello.sh', new_str: '- Add hello.sh\n- Add a test for it' },
      },
    ],
    review('call_plan2', '- Add hello.sh and a test'),
    [
      {
        id: 'call_hello',
        name: 'create',
        arguments: { path: path.join(workdir, 'hello.sh'), file_text: 'echo hello\n' },
      },
    ],
    'Hello script added.',
  ]);
  await page.getByRole('textbox', { name: 'Message' }).fill('/plan add a hello script');
  await page.getByRole('button', { name: 'Run /plan' }).click();

  // The composer holds Plan ready; the conversation keeps a Read plan on each decision's receipt.
  const composer = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Your answer' }) });
  await expect(composer.getByText('Plan ready')).toBeVisible();
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  await composer.getByRole('button', { name: 'Read plan' }).click();
  const reader = page.getByRole('dialog', { name: 'Plan' });
  await expect(reader).toContainText('Add hello.sh');
  // Escape can land before the reader takes focus; its own button cannot.
  await reader.getByRole('button', { name: 'Close' }).click();
  await expect(reader).toBeHidden();

  await page.getByRole('textbox', { name: 'Your answer' }).fill('also add a test');
  const revised = conversation(page).getByText('Plan revision requested · - Add hello.sh also add a test');
  await enterOnRequest(page, (timeout) => expect(revised).toBeVisible({ timeout }));
  await expect(composer.getByText('- Add hello.sh and a test')).toBeVisible();
  await composer.getByRole('button', { name: 'Read plan' }).click();
  await expect(reader.getByText('Revision 2')).toBeVisible();
  await reader.getByRole('button', { name: 'Show changes' }).click();
  await expect(reader).toContainText('+ - Add a test for it');
  await reader.getByRole('button', { name: 'Close' }).click();
  await expect(reader).toBeHidden();

  await page.getByRole('button', { name: 'Approve plan' }).click();
  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Hello script added.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conversation(page).getByText(/^Plan approved/)).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'hello.sh'), 'utf8')).toBe('echo hello\n');
});

test('Leave planning ends plan mode without implementing it', async ({ page, project, model, uam, workdir }) => {
  model.reply('warm the exit', 'Ready to plan.');
  const url = await startThread(page, project, 'warm the exit');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const planFile = path.join(uam.home, '.copilot', 'session-state', url.split('#task=')[1], 'plan.md');
  script(model, { userMessage: 'My request: add a bye script' }, [
    [{ id: 'call_write', name: 'create', arguments: { path: planFile, file_text: '# Plan\n\n- Add bye.sh\n' } }],
    [
      {
        id: 'call_plan',
        name: 'exit_plan_mode',
        arguments: { summary: '- Add bye.sh', recommendedAction: 'interactive' },
      },
    ],
    'Left without changes.',
  ]);
  await page.getByRole('textbox', { name: 'Message' }).fill('/plan add a bye script');
  await page.getByRole('button', { name: 'Run /plan' }).click();
  const composer = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Your answer' }) });
  await expect(composer.getByText('Plan ready')).toBeVisible();
  await composer.getByRole('radio', { name: 'Leave planning' }).click();
  await composer.getByRole('button', { name: 'Leave planning' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conversation(page).getByText(/^Left planning/)).toBeVisible();
  await expect(conversation(page).getByText(/Plan not implemented/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Permissions: (.+ · )?Safe$/ })).toBeVisible();
  expect(fs.existsSync(path.join(workdir, 'bye.sh'))).toBe(false);
});

test('autopilot keeps working without a new message until the agent marks the task complete', async ({
  page,
  project,
  model,
}) => {
  model.reply('warm the pilot', 'Ready.');
  model.reply('two steps please', 'Step one done.');
  const continued = (req: ChatCompletionRequest) => lastUserText(req).includes(CONTINUE);
  script(
    model,
    { predicate: continued },
    [[{ id: 'call_done', name: 'task_complete', arguments: { summary: 'Both steps done.' } }], 'Step two done.'],
    {},
    'continue',
  );
  await startThread(page, project, 'warm the pilot');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await pickMode(page, 'Autopilot');
  await expect(page.getByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ })).toBeVisible();
  await send(page, 'two steps please');
  const log = conversation(page);
  await expect(log.getByText('Both steps done.', { exact: true })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // A fast continuation can finish before the browser sees the first step on its own.
  const progress = log.getByText('Step one done.', { exact: true });
  await expect(progress).toBeHidden();
  await log
    .getByRole('button', { name: /this turn's details$/ })
    .last()
    .click();
  await expect(progress).toBeVisible();
  // One continuation ran without a message from the user, and completing the task ended the run.
  expect(model.served().filter((s) => s.fixture === 'continue step 0')).toHaveLength(1);
});

test("autopilot's nudge reads as a note, and a completion summary shows whole under its line", async ({
  page,
  project,
  model,
}) => {
  // The reply is longer than the summary, so the summary stays with the receipt instead of becoming the reply.
  const reply = `Both parts are written. ${'The draft covers every field in order. '.repeat(40)}`.trim();
  const summary = [
    '## What changed',
    '',
    '> [!WARNING]',
    '> The example is a design draft.',
    '',
    ...Array.from({ length: 30 }, (_, i) => `- step ${i + 1} of the work is finished`),
    '',
    'The last words of the summary.',
  ].join('\n');
  model.reply('warm the nudge', 'Ready.');
  model.reply('write both parts', reply);
  const continued = (req: ChatCompletionRequest) => lastUserText(req).includes(CONTINUE);
  script(
    model,
    { predicate: continued },
    [[{ id: 'call_done', name: 'task_complete', arguments: { summary } }], 'All done.'],
    {},
    'continue',
  );
  await startThread(page, project, 'warm the nudge');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await pickMode(page, 'Autopilot');
  await expect(page.getByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ })).toBeVisible();
  await send(page, 'write both parts');
  await expect(
    conversation(page).getByText('Autopilot stopped: the agent said it is done', { exact: true }),
  ).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  // As it arrived, then as the record reads after a reload.
  for (const reloaded of [false, true]) {
    if (reloaded) await page.reload();
    const log = conversation(page);
    // The CLI's nudge has no text of its own: no bubble of the owner saying "No text".
    await expect(log.getByText('Autopilot continued.')).toBeVisible();
    await expect(log.getByText('No text')).toHaveCount(0);
    await expect(log.getByText('Autopilot stopped: the agent said it is done', { exact: true })).toBeVisible();
    const heading = log.getByRole('heading', { name: 'What changed' });
    await expect(heading).toBeHidden();
    const summaryButton = log.getByRole('button', { name: /Autopilot stopped: the agent said it is done/ });
    await expect(summaryButton).toHaveAttribute('aria-expanded', 'false');
    await summaryButton.click();
    await expect(summaryButton).toHaveAttribute('aria-expanded', 'true');
    await expect(heading).toBeVisible();
    await expect(log.getByText('step 30 of the work is finished')).toBeVisible();
    await expect(log.getByText('The last words of the summary.')).toBeVisible();
  }
});

test('Stop between autopilot turns ends the run and turns continuation off', async ({ page, project, model }) => {
  model.reply('warm the loop', 'Ready.');
  model.reply('loop forever', 'Loop started.');
  model.reply('after the loop', 'Back to one turn.');
  // The continuation never completes the task; at 1.5 s each, autopilot's own cap of 5 continuations is far off when Stop lands.
  const continued = (req: ChatCompletionRequest) => lastUserText(req).includes(CONTINUE);
  model.on({ predicate: continued }, { content: 'Still going.' }, { latency: 1500, chunkSize: 100_000 }, 'continue');
  const continuations = () => model.served().filter((s) => s.fixture === 'continue').length;
  await startThread(page, project, 'warm the loop');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await pickMode(page, 'Autopilot');
  // The label follows the runtime: a message sent before the CLI reports autopilot runs as an interactive turn.
  await expect(page.getByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ })).toBeVisible();
  await send(page, 'loop forever');
  await expect.poll(continuations).toBeGreaterThanOrEqual(1);
  await page.getByRole('button', { name: 'Stop autopilot' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Permissions: (.+ · )?Safe$/ })).toBeVisible();

  const stoppedAt = continuations();
  await send(page, 'after the loop');
  await expect(conversation(page).getByText('Back to one turn.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(continuations()).toBe(stoppedAt);
});
