// What the agent is doing: live tool steps, model and local phases, background shells, retries.
import { pickMode } from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  openHome,
  send,
  startThread,
  tally,
  test,
  threadState,
  liveLine,
  stepsSoFar,
  closePanel,
  panelShows,
} from './harness';
import { commandsSection, script } from './activity-helpers';
import { stopThreads } from './settings-helpers';

const COUNT = 'for i in 1 2 3 4 5 6; do echo line$i; sleep 1; done';

test('a command runs as the live line, which opens its output, then shows as a finished row; a failing command shows as failed and the turn still finishes', async ({
  page,
  project,
  model,
}) => {
  script(model, { userMessage: 'run the steps' }, [
    [{ id: 'call_count', name: 'bash', arguments: { command: COUNT, description: 'Count' } }],
    [{ id: 'call_fail', name: 'bash', arguments: { command: 'echo boom >&2; exit 3', description: 'Fail' } }],
    'Counted and failed.',
  ]);
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'run the steps');

  const conv = conversation(page);
  // The turn's one live line names the command; it opens the steps so far, the running one with its newest lines.
  const live = stepsSoFar(page);
  await expect(live).toHaveAccessibleName(/^Running for i in /);
  await expect(live).toContainText(COUNT);
  await expect(live).toHaveAttribute('aria-expanded', 'false');
  await live.click();
  await expect(live).toHaveAttribute('aria-expanded', 'true');
  // The newest output arrives while the command still runs.
  await expect(liveLine(page).getByRole('figure', { name: 'Live output, last lines' })).toContainText('line2');
  await expect(live).toBeVisible();
  // They stand over the message field, and not a second time in the conversation.
  await expect(liveLine(page).getByRole('list', { name: 'Steps' })).toBeVisible();
  await expect(conv.getByRole('list', { name: 'Steps' })).toHaveCount(0);

  await expect(conv.getByText('Counted and failed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByRole('button', { name: /\bRunning\b/ })).toHaveCount(0);
  // The command that exited 3 counts as failed, as its step reads. The end line opens them.
  const details = conv.getByRole('button', { name: /this turn's details$/ });
  if ((await details.getAttribute('aria-expanded')) !== 'true') await details.click();
  const steps = conv.getByRole('list', { name: 'Steps' });
  await expect(steps.getByRole('button', { name: `Ran ${COUNT} Done ok` })).toBeVisible();
  const failed = steps.getByRole('button', { name: /\bRan echo boom >&2; exit 3 Failed exit 3/ });
  await expect(failed).not.toHaveAccessibleName(/\bDone ok\b/);
  await failed.click();
  await expect(steps).toContainText('boom');
  await steps.getByRole('button', { name: `Ran ${COUNT} Done ok` }).click();
  await expect(steps).toContainText('line6');
});

test('the sidebar and the live line tell the model phase from a local tool, and go idle after the turn', async ({
  page,
  uam,
  project,
  model,
}) => {
  // The sidebar counts the work of the whole service.
  await stopThreads(uam);
  // The first answer takes 3 s to arrive; the command needs approval, then runs 3 s.
  model.toolRound(
    'phase check',
    [
      {
        id: 'call_phase',
        name: 'bash',
        arguments: { command: 'printf x > phase.txt && sleep 3', description: 'Write and wait' },
      },
    ],
    'Phases done.',
    { latency: 3000, chunkSize: 100_000 },
  );
  await startThread(page, project, 'phase check');
  const working = tally(page, 'working');
  // With a press on the count, the list has the Threads that work alone, and each row says what it does.
  const now = page.getByRole('list', { name: 'Unsettled threads' });
  // The model at work: the live line says Thinking (with no step yet it opens nothing, so it is no button).
  const live = liveLine(page);
  await expect(live).toContainText('Thinking');
  await expect(working).toHaveText('1 working');
  await working.click();
  await expect(working).toHaveAttribute('aria-pressed', 'true');
  await expect(now.getByRole('button')).toHaveCount(1);
  await expect(now).toContainText('Thinking');

  // A thread that waits on the owner does not work: the count goes, and the list has all Threads again.
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await expect(working).toHaveCount(0);
  await expect(now).toContainText('Allow printf x > phase.txt');
  await page.getByRole('button', { name: 'Allow once' }).click();

  await expect(live).toContainText('Running');
  await expect(live).toContainText('printf x > phase.txt && sleep 3');
  await expect(now).toContainText('Running printf x > phase.txt');
  // The sidebar's foot has room for the whole version of a release, also a long one.
  const cut = await page
    .locator('footer [data-version]')
    .filter({ visible: true })
    .evaluate((version) => {
      document.createTreeWalker(version, NodeFilter.SHOW_TEXT).nextNode()!.textContent = 'v0.24.40-beta.144';
      return version.scrollWidth - version.clientWidth;
    });
  expect(cut).toBe(0);

  await expect(conversation(page).getByText('Phases done.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(working).toHaveCount(0);
  await expect(live).toHaveCount(0);
});

test("a background shell is a row of the work column's Commands, streams into the tab Terminal, and stopping it leaves the Thread working", async ({
  page,
  project,
  model,
}) => {
  const ticker = 'for i in $(seq 1 600); do echo tick$i; sleep 0.2; done';
  model.toolRound(
    'start the ticker',
    [
      {
        id: 'call_ticker',
        name: 'bash',
        arguments: { command: ticker, description: 'Ticker', mode: 'async', detach: true },
      },
    ],
    'Ticker started.',
  );
  model.reply('still there', 'Still here.');
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'start the ticker');
  await expect(conversation(page).getByText('Ticker started.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The turn ended and the shell runs on: Commands counts it, and its row opens its output.
  const commands = commandsSection(page);
  await expect(commands.getByRole('button', { name: /^Commands 1 running ?\. Show the commands$/ })).toBeVisible();
  const live = commands.getByRole('button', { name: /^Ticker .*background command, running\. Show its output$/ });
  await expect(live).toContainText(ticker);
  await live.click();
  const panel = panelShows(page, 'Terminal', /Ticker/);
  await expect(panel).toContainText('tick1');
  // New output keeps arriving without a click.
  await expect(panel).toContainText('tick20');
  await closePanel(page);

  // Stop asks first, then the row leaves for the finished ones.
  await commands.getByRole('button', { name: 'Stop background command: Ticker' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop command' }).click();
  await expect(live).toHaveCount(0);
  await expect(commands.getByRole('button', { name: /^Commands 1 ?\. Show the commands$/ })).toBeVisible();
  await commands.getByRole('button', { name: /^1 (finished|stopped)$/ }).click();
  await expect(
    commands.getByRole('button', { name: /^Ticker .*background command, (stopped|failed)\. Show its output$/ }),
  ).toBeVisible();
  // Stopped, nothing else is at work, and the line above the composer says how it ended.
  await expect(commands.getByRole('button', { name: /^Stop background command/ })).toHaveCount(0);
  await expect(page.getByText(/^Ticker stopped/).first()).toBeVisible();

  await send(page, 'still there');
  await expect(conversation(page).getByText('Still here.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The owner's next message ends the line.
  await expect(page.getByText(/^Ticker stopped/)).toHaveCount(0);
});

test('the command an agent waits on is not a background command: Commands neither counts nor lists it', async ({
  page,
  project,
  model,
  uam,
}) => {
  script(model, { userMessage: 'start the sleeper then wait' }, [
    [
      {
        id: 'call_detached',
        name: 'bash',
        arguments: { command: 'sleep 40', description: 'Sleeper', mode: 'async', detach: true },
      },
    ],
    [{ id: 'call_waited', name: 'bash', arguments: { command: 'sleep 12', description: 'Wait here' } }],
    'Waited.',
  ]);
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'start the sleeper then wait');
  await expect(liveLine(page).getByRole('button', { name: /^Running sleep 12\b/ })).toBeVisible();
  // The provider lists both shells, the waited one marked `sync`: wait until the service says so.
  const id = new URL(page.url()).hash.replace('#task=', '');
  type Shells = { background_tasks?: { tasks: { command: string; sync?: boolean; status: string }[] } };
  await expect
    .poll(async () =>
      ((await uam.api('GET', `/api/sessions/${id}`)) as Shells).background_tasks?.tasks
        .filter((t) => t.status === 'running')
        .map((t) => `${t.command}${t.sync ? ' sync' : ''}`)
        .sort(),
    )
    .toEqual(['sleep 12 sync', 'sleep 40']);

  const commands = commandsSection(page);
  await expect(commands.getByRole('button', { name: /^Commands 1 running ?\. Show the commands$/ })).toBeVisible();
  await expect(commands.getByRole('button', { name: / background command, / })).toHaveCount(1);
  await expect(
    commands.getByRole('button', { name: /^Sleeper .*background command, running\. Show its output$/ }),
  ).toBeVisible();
  await expect(commands.getByRole('button', { name: /^Stop background command/ })).toHaveCount(1);
  await expect(conversation(page).getByText('Waited.')).toBeVisible();
});

test('a rate-limited model call shows the retry on the status line, and the turn goes through', async ({
  page,
  project,
  model,
}) => {
  // The first attempt gets a 429, every later one the reply. aimock may test a predicate more than once per request: count what it served.
  model.on(
    { userMessage: 'retry once', predicate: () => !model.served().some((s) => s.fixture === 'fail retry once') },
    { status: 429, error: { message: 'mock rate limit', type: 'rate_limit_error' } },
    {},
    'fail retry once',
  );
  model.reply('retry once', 'Through after the retry.', { latency: 2000, chunkSize: 100_000 });
  await startThread(page, project, 'retry once');
  await expect(page.getByText(/Retrying, attempt 2\b.*HTTP 429/).first()).toBeVisible();
  await expect(conversation(page).getByText('Through after the retry.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(page.getByText(/Retrying, attempt/)).toHaveCount(0);
});
