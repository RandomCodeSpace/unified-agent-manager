// What the agent organises: subagents, the todo list, plan review and autopilot.
import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  expect,
  lastUserText,
  newThread,
  openHome,
  send,
  startThread,
  test,
  threadState,
} from './harness';
import type { ChatCompletionRequest } from '@copilotkit/aimock';
import { delegate, pickMode, script, subagentAsked } from './activity-helpers';
import { systemText, useMockUtility } from './composer-helpers';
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

test('a subagent shows inline while it works, opens its own transcript, and its work stays out of the Thread', async ({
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

  const atWork = page.getByRole('region', { name: 'Subagents at work' });
  const row = atWork.getByRole('button', { name: 'counter in the background, running: Running: bash sleep 4; echo 3' });
  await expect(row).toBeVisible();
  await expect(atWork.getByRole('button', { name: /^1 subagent · .* · 1 running$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Subagents: 1, 1 running. Show the subagents' })).toBeVisible();
  await row.click();

  await expect(page).toHaveURL(/&agent=/);
  const transcript = page.getByRole('region', { name: /^Transcript of / });
  await expect(transcript.getByText('Count the files')).toBeVisible();
  await expect(transcript.getByRole('button', { name: /^(bash|Ran) sleep 4; echo 3/ })).toBeVisible();
  await expect(transcript.getByText('There are 3 files.')).toBeVisible();
  const subUrl = page.url();

  await page.goBack();
  await expect(page).toHaveURL(threadUrl);
  const conv = conversation(page);
  await expect(conv.getByText('Subagent said 3.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText('There are 3 files.')).toHaveCount(0);
  await expect(conv.getByRole('button', { name: /sleep 4; echo 3/ })).toHaveCount(0);
  await expect(conv.getByRole('button', { name: /^1 subagent · .* · 1 done$/ })).toBeVisible();

  await page.goto(subUrl);
  await expect(page.getByRole('region', { name: /^Transcript of / }).getByText('There are 3 files.')).toBeVisible();
});

test('a subagent whose Utility name says what its own name says shows the name once', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await useMockUtility(uam);
  try {
    uam.scripts.push({
      match: { predicate: (req) => systemText(req).includes("You name a coding agent's subagent") },
      response: () => ({ content: JSON.stringify({ name: 'Counter' }) }),
    });
    uam.apply();
    delegate(
      model,
      { userMessage: 'delegate the tally' },
      [
        [
          {
            id: 'call_task',
            name: 'task',
            arguments: {
              name: 'counter',
              description: 'Count files',
              prompt: 'Tally the files',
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

    const atWork = page.getByRole('region', { name: 'Subagents at work' });
    await expect(atWork.getByRole('button', { name: /^Counter in the background, running/ })).toBeVisible();
    await expect(atWork.getByText('counter', { exact: true })).toHaveCount(0);
  } finally {
    await restore();
  }
});

test('the todo list counts each stage live on the status line, and the turn keeps its end state', async ({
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
  const turn = conv.getByRole('region', { name: 'Todo for this turn' });
  const sessionTodos = page.getByRole('button', { name: /^Todo 0 of 3 done, 1 in progress, 2 to do/ });
  await expect(sessionTodos).toBeVisible();
  await expect(turn).toContainText('Read code');
  await sessionTodos.click();
  const reader = page.getByRole('dialog', { name: 'Todo', exact: true });
  await expect(reader).toContainText('Write fix');
  await page.keyboard.press('Escape');
  await expect(reader).toBeHidden();
  // The strip above the composer says the counts in one sentence, not glyph counts; rows to do are the rest of the total.
  // innerText: the strip's compact copies (by its own width) are in the DOM, hidden.
  await expect(page.getByRole('button', { name: /^Todo 1 of 3 done, 1 in progress, 1 to do/ })).toContainText(
    '1 of 3 done · 1 in progress',
    { useInnerText: true },
  );
  await expect(turn.getByRole('group', { name: /^Todo, live: 1 of 3 done/ })).toBeVisible();
  await expect(conv.getByText('Paused on the test.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const card = conv.getByRole('region', { name: 'Todo at the end of this turn' });
  const kept = card.getByRole('button', {
    name: 'Todo: 1 of 3 done, 1 in progress, 1 blocked',
  });
  // Open by itself once the turn ended, with every row the turn left.
  await expect(kept).toHaveAttribute('aria-expanded', 'true');
  await expect(card.getByRole('listitem').filter({ hasText: 'Write fix' })).toContainText('In progress');
  await expect(card.getByRole('listitem').filter({ hasText: 'Test' })).toContainText('Blocked');
  await expect(card.getByRole('listitem').filter({ hasText: 'Read code' })).toContainText('Done');
});

test('the status strip compacts by its own width: Changes open at 1366 and a phone keep the live line whole', async ({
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
  // What the todo button shows; its name is the whole sentence at every width.
  const todo = page.getByRole('button', { name: /^Todo 0 of 3 done/ }).locator(':scope > [aria-hidden="true"]');
  const live = page.locator('[data-live-progress]');
  await expect(live).toContainText('Running sleep 40');
  // Wide, the strip says the whole sentence.
  await expect(todo).toHaveText('0 of 3 done · 1 in progress · 1 blocked', { useInnerText: true });
  // At 1366 the strip already leaves space for Changes. Opening it keeps the same counts.
  await page.setViewportSize({ width: 1366, height: 768 });
  await expect(todo).toHaveText('0/3 · 1 blocked', { useInnerText: true });
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Open changes/ })
    .click();
  await expect(page.getByRole('complementary', { name: 'Changes' })).toBeVisible();
  await expect(todo).toHaveText('0/3 · 1 blocked', { useInnerText: true });
  await expect(live).toContainText('Running sleep 40', { useInnerText: true });
  // Below 1280px Changes is a sheet over the pane: closed, a phone shows the strip.
  await page.getByRole('button', { name: 'Close changes' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(todo).toHaveText(/^0\/3\s*1$/, { useInnerText: true });
  // A phone keeps the elapsed time.
  // A phone wraps the live line to two lines rather than cut it; the elapsed time stays.
  await expect(live).toHaveText(/Running sleep.*\b\d+s$/s, { useInnerText: true });
});

test("a later turn's live todo card counts only the rows it changes, as its kept card does", async ({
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
  await startYoloThread(page, project, 'start the list');
  const conv = conversation(page);
  await expect(conv.getByText('Two left open.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'add the docs step');
  // The rows the first turn left open are not this turn's, live or kept.
  const live = conv.getByRole('region', { name: 'Todo for this turn' });
  await expect(live.getByRole('group', { name: /^Todo, live: 0 of 1 done, 1 in progress/ })).toBeVisible();
  await expect(live).not.toContainText('Write fix');
  await expect(conv.getByText('Docs written.')).toBeVisible();
  await expect(conv.getByRole('button', { name: 'Todo: 1 of 1 done' })).toBeVisible();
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
  await page.keyboard.press('Enter');
  await expect(conversation(page).getByText('Plan revision requested · - Add hello.sh also add a test')).toBeVisible();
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
  await expect(page.getByRole('button', { name: 'Permissions and execution: Safe · Interactive' })).toBeVisible();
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
  await expect(page.getByRole('button', { name: 'Permissions and execution: Safe · Autopilot' })).toBeVisible();
  await send(page, 'two steps please');
  const log = conversation(page);
  await expect(log.getByText('Both steps done.', { exact: true })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // A fast continuation can finish before the browser sees the first step on its own.
  const progress = log.getByText('Step one done.', { exact: true });
  await expect(progress).toBeHidden();
  await log
    .getByRole('button', { name: /Show the activity of this turn/ })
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
  await expect(page.getByRole('button', { name: 'Permissions and execution: Safe · Autopilot' })).toBeVisible();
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
    await log.getByText('Summary', { exact: true }).click();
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
  await expect(page.getByRole('button', { name: 'Permissions and execution: Safe · Autopilot' })).toBeVisible();
  await send(page, 'loop forever');
  await expect.poll(continuations).toBeGreaterThanOrEqual(1);
  await page.getByRole('button', { name: 'Stop autopilot' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Permissions and execution: Safe · Interactive' })).toBeVisible();

  const stoppedAt = continuations();
  await send(page, 'after the loop');
  await expect(conversation(page).getByText('Back to one turn.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(continuations()).toBe(stoppedAt);
});
