// A Thread the owner stopped stays stopped: a detached shell that outlives the stopped turn cannot
// wake it, and uam says plainly that it cannot stop that shell. A call the stop cut reads as stopped.
import { conversation, expect, send, test, threadState, liveLine } from './harness';
import { commandsSection } from './activity-helpers';
import { startYoloThread } from './workspace-helpers';

const slow = (word: string) => Array.from({ length: 60 }, (_, i) => `${word} line ${i + 1}`).join('\n\n');

test('a detached shell that ends after Stop does not restart the thread, and Stop thread says it cannot stop that shell', async ({
  page,
  project,
  model,
}) => {
  // First, so the wake script below (its notification stays in the history) does not answer the owner's later message.
  model.reply('carry on please', 'Carried on after the stop.');
  // When the detached shell ends, the CLI tells the agent and starts a turn by itself: on a stopped Thread uam stops that turn.
  model.on(
    {
      predicate: (req) =>
        req.messages.some((m) => m.role !== 'system' && JSON.stringify(m.content ?? '').includes('has completed')),
    },
    { content: 'The agent woke up by itself. '.repeat(20) },
    { latency: 250, chunkSize: 4 },
    'wake',
  );
  model.on({ toolCallId: 'call_detached' }, { content: slow('essay') }, { latency: 250, chunkSize: 4 }, 'essay');
  model.on(
    { userMessage: 'start a detached shell' },
    {
      toolCalls: [
        {
          id: 'call_detached',
          name: 'bash',
          arguments: JSON.stringify({ command: 'sleep 14', description: 'Wait detached', mode: 'async', detach: true }),
        },
      ],
    },
    {},
    'detached shell',
  );
  await startYoloThread(page, project, 'start a detached shell');
  await expect(conversation(page).getByText('essay line 1', { exact: true })).toBeVisible();
  const commands = commandsSection(page);
  const shell = commands.getByRole('button', {
    name: /^Wait detached .*background command, running\. Show its output$/,
  });
  await expect(shell).toBeVisible();

  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();

  // The shell outlived the turn, so Stop offers the rest; Copilot refuses, and uam says so and stops counting it.
  await page.getByRole('button', { name: 'Stop thread' }).click();
  await expect(
    page.getByText(
      /UAM cannot stop this shell: Copilot refused the stop and still lists it as running, so it keeps running until it ends\./,
    ),
  ).toBeVisible();
  // Its row in Commands says so, and offers no Stop.
  await expect(shell).toHaveAccessibleDescription('UAM cannot stop it. It runs until it ends.');
  await expect(commands.getByText('cannot stop it. It runs until it ends.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop thread' })).toBeHidden();
  await expect(commands.getByRole('button', { name: /^Stop background command/ })).toHaveCount(0);

  // The shell ends: the turn Copilot starts for it is stopped at once, with a notice.
  await expect(
    conversation(page)
      .getByText(
        'Copilot started a turn by itself after you stopped this thread, so UAM stopped it. Send a message to continue.',
      )
      .first(),
  ).toBeVisible({ timeout: 40_000 });
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await expect(
    conversation(page).getByText(/The agent woke up by itself\. The agent woke up by itself\./),
  ).toBeHidden();

  // The owner's next message works as usual.
  await send(page, 'carry on please');
  await expect(conversation(page).getByText('Carried on after the stop.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
});

test('a command the stop cut reads as stopped, not as a call without a result', async ({ page, project, model }) => {
  model.toolRound(
    'run a long command',
    [{ id: 'call_long', name: 'bash', arguments: { command: 'sleep 120', description: 'Wait a long time' } }],
    'Waited.',
  );
  await startYoloThread(page, project, 'run a long command');
  await expect(threadState(page, 'Working')).toBeVisible();
  // The turn's live line names the command it runs.
  await expect(liveLine(page).getByRole('button', { name: /^Running sleep 120\b/ })).toBeVisible();

  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
  // The step of the cut call says that it was stopped.
  await conversation(page)
    .getByRole('button', { name: /this turn's details$/ })
    .click();
  await expect(conversation(page).getByRole('button', { name: /^Ran sleep 120 .*\bstopped/ })).toBeVisible();
  await expect(conversation(page).getByText(/no result/i)).toHaveCount(0);
});
