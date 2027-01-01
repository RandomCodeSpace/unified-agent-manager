import fs from 'node:fs';
import path from 'node:path';
import {
  askArgs,
  conversation,
  expect,
  rowName,
  send,
  startThread,
  test,
  threadState,
  toolResult,
  liveLine,
  request,
  homeButton,
} from './harness';
import { pressForm } from './composer-helpers';
import { settingsPages } from './settings-helpers';

test('Allow once runs the shell command and shows its output', async ({ page, project, model, workdir }) => {
  model.toolRound(
    'run the marker',
    [
      {
        id: 'call_allow',
        name: 'bash',
        arguments: { command: 'printf ran > ran.txt && echo wrote-marker', description: 'Write the marker file' },
      },
    ],
    'Marker written.',
  );
  await startThread(page, project, 'run the marker');
  const card = request(page, 'Run a shell command');
  await expect(card).toContainText('printf ran > ran.txt && echo wrote-marker');
  await expect(card).toContainText('Write the marker file');
  await expect(threadState(page, 'Needs permission')).toBeVisible();

  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Marker written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(card).toBeHidden();
  expect(fs.readFileSync(path.join(workdir, 'ran.txt'), 'utf8')).toBe('ran');
  expect(toolResult(model, 'call_allow')).toContain('wrote-marker');

  await conversation(page)
    .getByRole('button', { name: /this turn's details$/ })
    .click();
  // The step opens onto the output.
  const step = conversation(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /\bRan printf ran/ }) });
  await step.getByRole('button', { name: /\bRan printf ran/ }).click();
  await expect(step.getByText(/^wrote-marker\b/)).toBeVisible();
});

test('Deny refuses the shell command and the turn ends cleanly', async ({ page, project, model, workdir }) => {
  // The CLI ends the turn on a denial without asking the model again.
  model.on(
    { userMessage: 'run the denied' },
    {
      toolCalls: [
        {
          id: 'call_deny',
          name: 'bash',
          arguments: JSON.stringify({ command: 'printf no > denied.txt', description: 'Write the denied file' }),
        },
      ],
    },
  );
  await startThread(page, project, 'run the denied');
  const card = request(page, 'Run a shell command');
  await card.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Stopped').getByText('Stopped by you')).toBeVisible();
  await expect(card).toBeHidden();
  expect(fs.existsSync(path.join(workdir, 'denied.txt'))).toBe(false);
  expect(model.served()).toHaveLength(1);
});

test('a question is answered from the composer and the turn continues', async ({ page, project, model }) => {
  model.toolRound(
    'ask me a colour',
    [
      {
        id: 'call_ask',
        name: 'ask_user',
        arguments: askArgs('The theme needs a colour. Which colour?', ['Blue (Recommended)', 'Red']),
      },
    ],
    'Green it is.',
  );
  await startThread(page, project, 'ask me a colour');
  const choices = page.getByRole('radiogroup', { name: 'Which colour?' });
  // The recommended option arrives staged; typed text replaces it.
  await expect(choices.getByRole('radio', { name: 'Blue Recommended' })).toBeChecked();
  await expect(threadState(page, 'Needs answer')).toBeVisible();

  await page.getByRole('textbox', { name: 'Your answer' }).fill('Green');
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Green it is.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(toolResult(model, 'call_ask')).toContain('Green');
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
});

test('the live line under an answered question keeps its words and its gap', async ({
  page,
  project,
  model,
  workdir,
}) => {
  // Hold the reply back for 3s to check the live strip while the question is settled.
  model.on({ toolCallId: 'call_ask_gap' }, { content: 'Spaces then.' }, { latency: 3000 });
  model.on(
    { userMessage: 'read then ask' },
    {
      toolCalls: [
        { id: 'call_view', name: 'view', arguments: JSON.stringify({ path: workdir }) },
        {
          id: 'call_ask_gap',
          name: 'ask_user',
          arguments: JSON.stringify(
            askArgs('The project has no formatter config. Tabs or spaces?', ['Spaces (Recommended)', 'Tabs']),
          ),
        },
      ],
    },
  );
  await startThread(page, project, 'read then ask');
  // The two calls run together: when the question comes first, the permission waits below it.
  const allow = page.getByRole('button', { name: 'Allow once' });
  const waits = page.getByRole('button', { name: /^Read a file outside the project/ });
  const form = page.locator('#composer-form');
  await expect(allow.or(waits)).toBeVisible();
  if (await waits.isVisible()) await pressForm(form, /^Read a file outside the project/);
  await pressForm(form, 'Allow once');
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  // While the question waits on the owner, its head stands in the place of the live line.
  const counts = liveLine(page);
  await expect(counts).toHaveText(/^Question/);

  await page.getByRole('radio', { name: 'Spaces Recommended' }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  const question = conversation(page).getByRole('region', { name: 'Question' });
  // The settled question is one quiet line: the question, then the answer.
  await expect(question).toContainText('Spaces (Recommended)');
  // The turn goes on: it ends in its live line again, one row, its words never cut to an ellipsis.
  await expect(counts).toBeVisible();
  await expect(counts).not.toHaveText(/^Question/);
  await expect(conversation(page).getByText(/^Working/)).toHaveCount(0);
  await expect(conversation(page).getByText('Spaces then.')).toBeHidden();
  expect(await counts.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  // The live line stays below the question.
  const card = (await question.boundingBox())!;
  const line = (await counts.boundingBox())!;
  expect(line.y - (card.y + card.height)).toBeGreaterThanOrEqual(10);
  await expect(conversation(page).getByText('Spaces then.')).toBeVisible();
});

test('Stop ends a slow turn and the next prompt completes', async ({ page, project, model }) => {
  // Streamed in full, the reply would take about a minute.
  model.reply('slow answer', Array.from({ length: 60 }, (_, i) => `slow line ${i + 1}`).join('\n\n'), {
    latency: 250,
    chunkSize: 4,
  });
  model.reply('quick answer', 'Quick reply after the stop.');
  await startThread(page, project, 'slow answer');
  await expect(threadState(page, 'Working')).toBeVisible();
  await expect(conversation(page).getByText('slow line 1', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();

  await send(page, 'quick answer');
  await expect(conversation(page).getByText('Quick reply after the stop.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
});

test('the live mark pauses while Settings covers the working Thread and runs again after', async ({
  page,
  project,
  model,
}) => {
  model.reply('slow under settings', Array.from({ length: 60 }, (_, i) => `slow line ${i + 1}`).join('\n\n'), {
    latency: 250,
    chunkSize: 4,
  });
  // Also on a machine that asks for less movement.
  await page.addInitScript(() => localStorage.setItem('uam.motion', 'on'));
  await startThread(page, project, 'slow under settings');
  await expect(threadState(page, 'Working')).toBeVisible();
  // The mark of the live line: Settings makes the Thread pane inert, and the mark under it stands still.
  const mark = page.locator('.nd-live .nd-spinner');
  await expect(mark).toHaveCount(1);
  /** How often the mark changes in two seconds. */
  const steps = () =>
    mark.evaluate(
      (el) =>
        new Promise<number>((resolve) => {
          let count = 0;
          const seen = new MutationObserver((changes) => (count += changes.length));
          seen.observe(el, { attributeFilter: ['data-dim'] });
          setTimeout(() => {
            seen.disconnect();
            resolve(count);
          }, 2000);
        }),
    );
  await expect.poll(steps).toBeGreaterThan(1);
  await page
    .getByRole('navigation', { name: 'Threads' })
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  await expect(settingsPages(page)).toBeVisible();
  await expect.poll(steps).toBe(0);
  await page.keyboard.press('Escape');
  await expect(settingsPages(page)).toBeHidden();
  await expect.poll(steps).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
});

test('a rate limit ends the turn, says when UAM tries again, and the next prompt takes over', async ({
  page,
  project,
  model,
}) => {
  // A 429 is the fastest failure: the CLI gives up after five quick retries.
  model.fail('break please', 429, 'mock rate limit');
  model.reply('recover please', 'Recovered after the failure.');
  await startThread(page, project, 'break please');
  // UAM goes on by itself, so nothing reads as an error: not the head, the row, the turn's line or the composer.
  await expect(threadState(page, 'Retrying')).toBeVisible({ timeout: 45_000 });
  const cause = conversation(page).getByText('Rate limit reached.', { exact: true }).locator('..');
  await expect(cause).toHaveText(/^Rate limit reached\. Retrying in \d+s \(1 of 3\)\.$/);
  await expect(conversation(page).getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Resend last prompt' })).toHaveCount(0);
  const row = page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: rowName({ project: project.name, state: 'Retrying' }) });
  await expect(row).toBeVisible();
  await expect(conversation(page).getByText(/429 mock rate limit/)).toBeHidden();
  // A phone shows the whole cause, on more than one line where it has to.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(threadState(page, 'Retrying')).toBeVisible();
  await homeButton(page).click();
  await expect(row).toBeVisible();
  await row.click();
  await expect(cause).toBeVisible();
  await page.setViewportSize({ width: 240, height: 640 });
  await expect
    .poll(() => cause.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]))
    .toEqual([0, 0]);
  expect((await cause.boundingBox())!.height).toBeGreaterThan(30);
  await page.setViewportSize(desktop);
  // The full text is in the turn's details.
  await conversation(page)
    .getByRole('button', { name: /this turn's details$/ })
    .last()
    .click();
  await expect(
    conversation(page)
      .getByText(/429 mock rate limit/)
      .first(),
  ).toBeVisible();

  await send(page, 'recover please');
  await expect(conversation(page).getByText('Recovered after the failure.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
});
