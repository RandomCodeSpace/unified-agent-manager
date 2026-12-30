// Subagents that need the owner, and the subagent sheet the strip opens.
import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  expect,
  newThread,
  openHome,
  send,
  startThread,
  test,
  threadState,
  toggleDetails,
  turnDetails,
} from './harness';
import { agentRow, agentsSection, delegate, pickMode, script, subagentAsked, subagentEnded } from './activity-helpers';

const task = (id: string, name: string, prompt: string) => [
  { id, name: 'task', arguments: { name, description: `Run ${name}`, prompt, agent_type: 'general-purpose' } },
];

test('a subagent waiting on permission says so on its row and is answered from the Thread; in yolo it is not asked', async ({
  page,
  project,
  model,
  workdir,
}) => {
  delegate(
    model,
    { userMessage: 'delegate the write' },
    [task('call_task', 'writer', 'Write the sub file'), 'Writer is at work.'],
    'writer',
    'Subagent wrote it.',
  );
  script(
    model,
    subagentAsked('Write the sub file'),
    [
      [{ id: 'call_sub_write', name: 'bash', arguments: { command: 'printf sub > sub.txt', description: 'Write it' } }],
      'Sub file written.',
    ],
    {},
    'subagent',
  );
  delegate(
    model,
    { userMessage: 'delegate again' },
    [task('call_task2', 'second', 'Write the second file'), 'Second is at work.'],
    'second',
    'Second subagent wrote it.',
    'main2',
  );
  script(
    model,
    subagentAsked('Write the second file'),
    [
      [
        {
          id: 'call_sub_write2',
          name: 'bash',
          arguments: { command: 'printf second > second.txt', description: 'Write it' },
        },
      ],
      'Second file written.',
    ],
    {},
    'subagent2',
  );
  await startThread(page, project, 'delegate the write');
  const conv = conversation(page);
  await expect(agentRow(page, 'Run writer', 'running')).toHaveAccessibleName(/ Needs permission: Run shell command/);
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  expect(fs.existsSync(path.join(workdir, 'sub.txt'))).toBe(false);
  const card = conv.getByRole('group', { name: 'Run shell command' });
  await expect(card).toContainText('printf sub > sub.txt');
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conv.getByText('Subagent wrote it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'sub.txt'), 'utf8')).toBe('sub');

  await pickMode(page, 'Allow all');
  await send(page, 'delegate again');
  // Unanswered, the subagent's request would hold the turn on a card.
  await expect(conv.getByText('Second subagent wrote it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(fs.readFileSync(path.join(workdir, 'second.txt'), 'utf8')).toBe('second');
});

test('the subagent sheet groups by reply, filters by state, and reads a subagent beside the list or in its place when narrow', async ({
  page,
  project,
  model,
}) => {
  // The sleeper is started first: the quick one's end, which may come within the turn, then finds both started.
  model.on(subagentEnded('sleeper'), { content: 'Both back.' }, {}, 'sleeper back');
  model.on(subagentEnded('quick'), { content: 'Quick is back.' }, {}, 'quick back');
  script(
    model,
    { userMessage: 'delegate two jobs' },
    [task('call_slow', 'sleeper', 'Sleep a while'), task('call_quick', 'quick', 'Answer at once'), 'Both started.'],
    {},
    'main',
  );
  model.on(subagentAsked('Answer at once'), { content: 'Quick result here.' }, {}, 'quick');
  script(
    model,
    subagentAsked('Sleep a while'),
    [
      [{ id: 'call_sub_sleep', name: 'bash', arguments: { command: 'sleep 8; echo slept', description: 'Sleep' } }],
      'Slept well.',
    ],
    {},
    'sleeper',
  );
  // The sheet opens at the end of the chat column. Leave room for its reader on the left.
  await page.setViewportSize({ width: 1600, height: 900 });
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate two jobs');
  // Once the quick one is back: one runs, one is finished. The Agents head opens the sheet.
  await expect(agentRow(page, 'Run sleeper', 'running')).toBeVisible();
  await expect(agentsSection(page).getByRole('button', { name: '1 finished' })).toBeVisible();
  await agentsSection(page)
    .getByRole('button', { name: /^Agents 1 running ?\. Show the subagents$/ })
    .click();
  const sheet = page.getByRole('dialog', { name: 'Agents and commands' });
  const group = sheet.getByRole('region', { name: '“delegate two jobs”' });
  const filters = sheet.getByRole('group', { name: 'Show by status' });
  // It opens on Running while one runs; All shows both.
  await expect(filters.getByRole('button', { name: /^Running / })).toHaveAttribute('aria-pressed', 'true');
  await filters.getByRole('button', { name: 'All 2' }).click();
  await expect(group.getByRole('button', { name: /^Run quick quick in the background / })).toBeVisible();
  await expect(
    group.getByRole('button', { name: /^Run sleeper sleeper in the background .*, running$/ }),
  ).toBeVisible();

  // Running leads; All comes last.
  await expect(filters.getByRole('button')).toHaveText(['Running 1', 'Finished 1', 'All 2']);
  await filters.getByRole('button', { name: 'Running 1' }).click();
  await expect(
    group.getByRole('button', { name: /^Run sleeper sleeper in the background .*, running$/ }),
  ).toBeVisible();
  await expect(group.getByRole('button', { name: /^Run quick quick in the background / })).toHaveCount(0);
  await filters.getByRole('button', { name: 'Finished 1' }).click();
  await expect(group.getByRole('button', { name: /^Run quick quick in the background / })).toBeVisible();
  await expect(group.getByRole('button', { name: /^Run sleeper sleeper in the background / })).toHaveCount(0);
  await filters.getByRole('button', { name: 'All 2' }).click();

  // Wide: the reader stands beside the list, which stays.
  await group.getByRole('button', { name: /^Run quick quick in the background / }).click();
  const reader = page.getByRole('dialog', { name: 'Run quick' });
  await expect(reader).toContainText('Quick result here.');
  await expect(reader.getByRole('button', { name: 'Open as conversation' })).toBeVisible();
  // The reader holds the focus, so the sheet behind it is found as a hidden dialog: still drawn, and not covered.
  const behind = page.getByRole('dialog', { name: 'Agents and commands', includeHidden: true });
  // Its name has what is hidden in it, too: the row's number comes first.
  await expect(
    behind.getByRole('button', { name: /Run sleeper sleeper in the background .*, running$/, includeHidden: true }),
  ).toBeVisible();
  const [list, beside] = [(await behind.boundingBox())!, (await reader.boundingBox())!];
  expect(beside.x >= list.x + list.width || beside.x + beside.width <= list.x).toBe(true);
  await reader.getByRole('button', { name: 'Close' }).click();
  await expect(reader).toBeHidden();

  // On smaller screens Close returns from the reader to the same list and filter.
  for (const width of [1280, 600]) {
    await page.setViewportSize({ width, height: 900 });
    await group.getByRole('button', { name: /^Run quick quick in the background / }).click();
    await expect(reader).toContainText('Quick result here.');
    await expect(reader.getByRole('button', { name: 'Open as conversation' })).toBeVisible();
    await expect(group).toHaveCount(0);
    await reader.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(group.getByRole('button', { name: /^Run quick quick in the background / })).toBeVisible();
    await expect(reader).toHaveCount(0);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(conversation(page).getByText('Both back.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
});

test('stopping a subagent ends its running tool call, and the Thread is finished: nothing wakes the agent, which is told with the next message', async ({
  page,
  project,
  model,
}) => {
  script(
    model,
    { userMessage: 'delegate a long sleep' },
    [task('call_task', 'napper', 'Sleep for long'), 'Napper is at work.'],
    {},
    'main',
  );
  model.on(
    subagentAsked('Sleep for long'),
    {
      toolCalls: [
        { id: 'call_sub_nap', name: 'bash', arguments: JSON.stringify({ command: 'sleep 90', description: 'Nap' }) },
      ],
    },
    {},
    'napper',
  );
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate a long sleep');
  await agentRow(page, 'Run napper', 'running').click();
  const transcript = page.getByRole('region', { name: /^Transcript of / });
  // Its live line opens the steps so far, the running call among them; closed again, the end line opens the same list.
  // The live line names the running call too, a moment later, so the step is the button that is not the line.
  const live = transcript.getByRole('button', { name: /the steps so far$/ });
  await live.click();
  await expect(
    transcript.getByRole('list', { name: 'Steps' }).getByRole('button', { name: /Running sleep 90\b/ }),
  ).toBeVisible();
  await live.click();
  await expect(live).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Stop subagent Run napper' }).click();
  await page
    .getByRole('alertdialog', { name: 'Stop subagent “Run napper”?' })
    .getByRole('button', { name: 'Stop subagent' })
    .click();
  // The call it was in ends with it: no step is left running, long before the sleep would end.
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await expect(transcript.getByRole('region', { name: 'Result' })).toContainText('Stopped by you.');
  await transcript.getByRole('button', { name: /this turn's details$/ }).click();
  await expect(transcript.getByRole('button', { name: /sleep 90 .*no result(?: · auto-approved)?/ })).toBeVisible();
  await expect(
    transcript.getByRole('list', { name: 'Steps' }).getByRole('button', { name: /\bRunning\b/ }),
  ).toHaveCount(0);

  // The turn that started it had ended, and Copilot starts none for a subagent the owner stopped.
  await page.goBack();
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText('Napper is at work.')).toBeVisible();
  // Agents keeps it with the ended ones, stopped; nothing runs.
  await expect(agentsSection(page).getByRole('button', { name: /^Agents 1 ?\. Show the subagents$/ })).toBeVisible();
  await agentsSection(page).getByRole('button', { name: '1 stopped' }).click();
  await expect(agentRow(page, 'Run napper', 'stopped')).toBeVisible();

  // The next message tells the main agent, once, and the details of its turn show it.
  const told = 'uam subagent: the owner stopped your subagent';
  script(model, { userMessage: 'and now' }, ['Without the napper.'], {}, 'told');
  await send(page, 'and now');
  await expect(conv.getByText('Without the napper.')).toBeVisible();
  const asked = model.served().findLast((r) => r.fixture.startsWith('told'))!.request;
  expect(asked.messages.filter((m) => JSON.stringify(m.content).includes(told))).toHaveLength(1);
  await expect(conv.getByText(told)).toHaveCount(0);
  await toggleDetails(turnDetails(page));
  await expect(conv.getByText(told)).toHaveCount(1);
});

test('a subagent named in a reply wraps with the words around it and opens the subagent', async ({
  page,
  project,
  model,
}) => {
  const name = 'reviewer of every accessibility linter finding in the templates folder';
  delegate(
    model,
    { userMessage: 'delegate the review' },
    [task('call_review', name, 'Review the findings'), 'The review runs.'],
    name,
    `Done. The subagent **${name}** reported nothing worth fixing in any template.`,
  );
  model.on(subagentAsked('Review the findings'), { content: 'Nothing to fix.' }, {}, 'reviewer');
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate the review');
  await page.setViewportSize({ width: 420, height: 900 });
  // In the reply: the line above it, where the subagent's end arrived, names it too.
  const tag = conversation(page).locator('p').getByRole('button', { name, exact: true });
  await expect(tag).toBeVisible();
  // An inline box: the long name breaks across lines and starts on the line of the words before it.
  const rects = await tag.evaluate((el) => {
    const line = el.closest('p')!.getBoundingClientRect();
    const boxes = [...el.getClientRects()];
    return { count: boxes.length, startsInLine: boxes[0].left > line.left + 1 };
  });
  expect(rects.count).toBeGreaterThan(1);
  expect(rects.startsInLine).toBe(true);
  await tag.click();
  await expect(page).toHaveURL(/&agent=/);
});

test('a subagent runs in the background: the Thread reads Working after its turn, answers a message meanwhile, and is woken with the result', async ({
  page,
  project,
  model,
  uam,
}) => {
  // The model asks for no mode, which is Copilot's sync: uam starts the subagent in the background.
  delegate(
    model,
    { userMessage: 'delegate the count' },
    [task('call_task', 'counter', 'Count slowly'), 'Counter is at work.'],
    'counter',
    'Counter said 3.',
  );
  script(
    model,
    subagentAsked('Count slowly'),
    [
      [{ id: 'call_sub_count', name: 'bash', arguments: { command: 'sleep 10; echo 3', description: 'Count' } }],
      'There are 3 files.',
    ],
    {},
    'subagent',
  );
  model.reply('what runs now', 'The counter runs.');
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate the count');
  const conv = conversation(page);
  await expect(conv.getByText('Counter is at work.')).toBeVisible();
  const id = page.url().split('#task=')[1];
  type Detail = { state: string; subagents_running: number; subagents: { background?: boolean }[] };
  const detail = async () => (await uam.api('GET', `/api/sessions/${id}`)) as Detail;
  // The turn ended with the subagent at work: the Thread still reads Working.
  await expect
    .poll(async () => (({ state, subagents_running }) => [state, subagents_running])(await detail()))
    .toEqual(['completed', 1]);
  expect((await detail()).subagents[0].background).toBe(true);
  await expect(threadState(page, 'Working')).toBeVisible();
  // The conversation says so too: its last line names what runs, with a clock.
  const live = conv.locator('[data-live-line]');
  await expect(live).toHaveText(/In the background: 1 subagent\s*\d+s$/);
  await expect(agentRow(page, 'Run counter', 'running')).toBeVisible();

  // It takes a message in that time, and the subagent goes on.
  await send(page, 'what runs now');
  await expect(conv.getByText('The counter runs.')).toBeVisible();
  await expect(agentRow(page, 'Run counter', 'running')).toBeVisible();
  await expect(threadState(page, 'Working')).toBeVisible();

  // Copilot wakes the agent with the result: a reply no message started.
  await expect(conv.getByText('Counter said 3.')).toBeVisible({ timeout: 30_000 });
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(live).toHaveCount(0);
  await expect(agentRow(page, 'Run counter', 'running')).toHaveCount(0);
  await expect(agentsSection(page).getByRole('button', { name: /^Agents 1 ?\. Show the subagents$/ })).toBeVisible();
});

test('what the main agent writes to a working subagent shows in its view at once, and waits for its next step', async ({
  page,
  project,
  model,
}) => {
  delegate(
    model,
    { userMessage: 'delegate the count' },
    [task('call_task', 'counter', 'Count slowly'), 'Counter is at work.'],
    'counter',
    'Counter said 3.',
  );
  script(
    model,
    subagentAsked('Count slowly'),
    [
      [{ id: 'call_sub_count', name: 'bash', arguments: { command: 'sleep 12; echo 3', description: 'Count' } }],
      'There are 3 files.',
    ],
    {},
    'subagent',
  );
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate the count');
  await agentRow(page, 'Run counter', 'running').click();
  await expect(page).toHaveURL(/&agent=/);
  const agentUrl = page.url();
  await page.goBack();
  const message = 'Count the folders too.';
  model.toolRound(
    'tell the counter',
    [
      {
        id: 'call_write',
        name: 'write_agent',
        arguments: { agent_id: decodeURIComponent(agentUrl.split('&agent=')[1]), message },
      },
    ],
    'I told it.',
  );
  await send(page, 'tell the counter');
  await expect(conversation(page).getByText('I told it.')).toBeVisible();
  await page.goto(agentUrl);
  const view = page.getByRole('region', { name: /^Transcript of / });
  const waits = view.getByText(/ · waits for its next step$/);
  await expect(waits).toBeVisible();
  await expect(view.getByText(message)).toBeVisible();
  // Read, it is a message of the subagent's own transcript, once.
  await expect(waits).toHaveCount(0, { timeout: 30_000 });
  await expect(view.getByText(message)).toHaveCount(1);
});

test("a message to a subagent that is gone is a failed step in the turn's details", async ({
  page,
  project,
  model,
}) => {
  model.toolRound(
    'tell the lost one',
    [{ id: 'call_lost', name: 'write_agent', arguments: { agent_id: 'no-such-agent', message: 'Hello' } }],
    'I told it.',
  );
  await startThread(page, project, 'tell the lost one');
  const conv = conversation(page);
  await expect(conv.getByText('I told it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await toggleDetails(turnDetails(page));
  await expect(conv.getByText(/^1 failed/)).toBeVisible();
});

test('Stop while a background subagent waits on permission finishes the Thread without a reload', async ({
  page,
  project,
  model,
  uam,
}) => {
  delegate(
    model,
    { userMessage: 'delegate the guarded read' },
    [task('call_task', 'guard', 'Read the guarded file'), 'Guard is at work.'],
    'guard',
    'Guard read it.',
  );
  // A command no mode runs without the owner, so the subagent waits on its card after the turn ended.
  script(
    model,
    subagentAsked('Read the guarded file'),
    [
      [{ id: 'call_sub_guard', name: 'bash', arguments: { command: 'uam thread list', description: 'Read it' } }],
      'Read.',
    ],
    {},
    'subagent',
  );
  await startThread(page, project, 'delegate the guarded read');
  const conv = conversation(page);
  await expect(conv.getByText('Guard is at work.')).toBeVisible();
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await page.getByRole('button', { name: /^Stop (turn|thread)$/ }).click();
  const id = page.url().split('#task=')[1];
  type Detail = { state: string; subagents_running: number };
  await expect
    .poll(async () =>
      (({ state, subagents_running }) => [state, subagents_running])(
        (await uam.api('GET', `/api/sessions/${id}`)) as Detail,
      ),
    )
    .toEqual(['completed', 0]);
  // The page follows the service without a reload: the Stop reply, read before the subagent ended, does not hold it at Working.
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(threadState(page, 'Working')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Stop (turn|thread)$/ })).toHaveCount(0);
  await agentsSection(page).getByRole('button', { name: '1 stopped' }).click();
  await expect(agentRow(page, 'Run guard', 'stopped')).toBeVisible();
});

test('at 1280 px the bar of a subagent shows its whole name: the thread gives way first, then the type and the time', async ({
  page,
  project,
  model,
}) => {
  // The service keeps a description this long out of the name, so the name is Copilot's own.
  const name = 'survey-every-template-for-missing-alt-text';
  delegate(
    model,
    { userMessage: 'delegate the survey' },
    [
      [
        {
          id: 'call_survey',
          name: 'task',
          arguments: {
            name,
            description: 'Survey every template of the site for missing alt text and labels',
            prompt: 'Survey them',
            agent_type: 'general-purpose',
          },
        },
      ],
      'The survey runs.',
    ],
    name,
    'Survey back.',
  );
  script(
    model,
    subagentAsked('Survey them'),
    [
      [{ id: 'call_sub_wait', name: 'bash', arguments: { command: 'sleep 90', description: 'Wait' } }],
      'Nothing is missing.',
    ],
    {},
    'survey',
  );
  await page.setViewportSize({ width: 1280, height: 600 });
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate the survey');
  await agentRow(page, name, 'running').click();
  const trail = page.getByRole('navigation', { name: 'Trail' });
  const own = trail.locator('[aria-current="page"] .truncate');
  await expect(own).toHaveText(name);
  await expect(page.getByRole('button', { name: `Stop subagent ${name}` })).toBeVisible();
  // Not rounded: a fraction of a pixel too little already cuts the name.
  const cut = () =>
    own.evaluate((el) => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return text.getBoundingClientRect().width - el.getBoundingClientRect().width;
    });
  // The thread's name is the one that gives way.
  await expect(trail.getByRole('button').first()).toBeVisible();
  expect(await cut()).toBeLessThan(0.01);
  // The type and the time are back where the bar has the room.
  const bar = page.getByRole('group', { name: 'State: Running' });
  await expect(bar.getByText('general-purpose')).toBeHidden();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(bar.getByText('general-purpose')).toBeVisible();
  expect(await cut()).toBeLessThan(0.01);
});
