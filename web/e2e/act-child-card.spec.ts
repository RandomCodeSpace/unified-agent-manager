// The card a Thread shows for each Thread it started, the line of the turn uam wakes it with, and a stopped child that wakes nothing.
import { askArgs, conversation, expect, send, startThread, test, threadState, rowName } from './harness';
import type { Page } from '@playwright/test';
import { script, spawn } from './activity-helpers';

const WAKE = '[uam] A thread you started';

/** Starts the Thread the model's uam_create_task call asks for, on its launch card. */
async function start(page: Page) {
  const launch = page.getByRole('group', { name: /^Start a new thread in project / });
  await launch.getByRole('radio', { name: 'Start thread' }).check();
  const answer = page.getByRole('button', { name: 'Answer', exact: true });
  await answer.click();
  await expect(answer).toBeHidden();
}

test('a started Thread is one live card in its parent: its question with Answer, then its end and events; the wake turn starts with one line that says how it ended', async ({
  page,
  project,
  model,
}) => {
  script(model, { userMessage: 'start a port helper' }, [
    spawn('call_card', project.id, 'find the port', 'Port helper', { wake: true }),
    'Helper started.',
  ]);
  model.toolRound(
    'find the port',
    [
      {
        id: 'call_port',
        name: 'ask_user',
        arguments: askArgs('Two services can use these ports. Which port?', ['8080 (Recommended)', '9090']),
      },
    ],
    'Port noted.',
  );
  model.reply(WAKE, 'Child finished.');
  const parent = await startThread(page, project, 'start a port helper');
  await start(page);
  const conv = conversation(page);
  await expect(conv.getByText('Helper started.')).toBeVisible();

  // The child waits for the owner: the card says so, with the question and its events open.
  const card = conv.getByRole('region', { name: 'Started thread Port helper' });
  await expect(card.getByText('Waiting for you', { exact: true })).toBeVisible();
  const events = card.getByRole('list', { name: 'Events of Port helper' });
  await expect(events.getByText('Started by this thread')).toBeVisible();
  await expect(events.getByText('Which port? · waiting for you')).toBeVisible();
  const answer = card.getByRole('button', { name: 'Answer in Port helper' });

  const branch = page
    .getByRole('navigation', { name: 'Threads', exact: true })
    .locator('[data-branch]')
    .filter({
      has: page.getByRole('button', { name: rowName({ title: 'Port helper', state: 'Needs answer' }) }),
    });
  const parentRow = branch.locator('[data-nav]').first();
  const childRow = branch
    .getByRole('list')
    .getByRole('button', { name: rowName({ title: 'Port helper', state: 'Needs answer' }) });
  await expect(childRow).toBeVisible();
  expect((await childRow.boundingBox())!.x).toBeGreaterThan((await parentRow.boundingBox())!.x);
  await branch.getByRole('button', { name: /^Collapse child threads/ }).click();
  await expect(page.getByRole('navigation', { name: 'Threads', exact: true }).getByText('1 needs you')).toBeVisible();
  await expect(childRow).toHaveCount(0);

  // On a phone the card fits the conversation and Answer is in reach.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(card).toBeVisible();
  await expect(answer).toBeInViewport();
  expect(
    await conv.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  expect((await answer.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Answer opens the child, where the question is answered.
  await answer.click();
  await expect(childRow).toBeVisible();
  const question = page.getByRole('group', { name: 'Which port?' });
  // The recommended option arrives staged: Answer sends it.
  const recommended = question.getByRole('radio', { name: '8080 (Recommended)' });
  await expect(recommended).toBeChecked();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Port noted.')).toBeVisible();

  // The child's end wakes the parent: one quiet line, and the card in place with what happened.
  await page.goto(parent);
  await expect(conv.getByText('Child finished.')).toBeVisible();
  await expect(card.getByText('Completed', { exact: true })).toBeVisible();
  await expect(card.getByText('1 question answered')).toBeVisible();
  await expect(card.getByRole('button', { name: /^Answer/ })).toHaveCount(0);
  const fold = card.getByRole('button', { name: '3 events' });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await fold.click();
  await expect(events.getByText('Started by this thread')).toBeVisible();
  await expect(events.getByText(/Which port\? · you answered 8080/)).toBeVisible();
  await expect(events.getByText(/^Turn ended · completed/)).toBeVisible();
  await expect(conv.getByText(/got the owner's answer|waits for the owner|ended its turn/)).toHaveCount(0);
  const line = conv.locator('[data-arrival]');
  await expect(line).toHaveText(/^Port helper\s*finished: Port noted\.\s*\d/);
  await expect(conv.getByText(WAKE, { exact: false })).toHaveCount(0);
  await expect(conv.getByRole('button', { name: 'Edit message' })).toHaveCount(1);
  // The agent still got the notes the transcript no longer draws.
  const woke = JSON.stringify(model.served().find((s) => s.fixture === `reply ${WAKE}`)!.request.messages);
  expect(woke).toContain('ended its turn: completed');
  expect(woke).toMatch(/Which port\?[\\"]+ → 8080/);
});

test("stopping a started Thread does not wake its parent: the card says Stopped by you, and the note comes with the owner's next message", async ({
  page,
  project,
  model,
}) => {
  script(model, { userMessage: 'start a slow helper' }, [
    spawn('call_slow', project.id, 'count slowly', 'Slow helper', { wake: true }),
    'Slow helper started.',
  ]);
  model.reply('count slowly', 'one two three four five six seven eight nine ten '.repeat(40), {
    latency: 400,
    chunkSize: 8,
  });
  model.reply(WAKE, 'Woken.');
  model.reply('what happened', 'Noted.');
  const parent = await startThread(page, project, 'start a slow helper');
  await start(page);
  const conv = conversation(page);
  await expect(conv.getByText('Slow helper started.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const card = conv.getByRole('region', { name: 'Started thread Slow helper' });
  await expect(card.getByText('Working', { exact: true })).toBeVisible();

  await card.getByRole('button', { name: 'Slow helper', exact: true }).click();
  await expect(threadState(page, 'Working')).toBeVisible();
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();

  await page.goto(parent);
  await expect(card.getByText('Stopped by you', { exact: true })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const line = conv.locator('[data-arrival]');
  await expect(line).toHaveCount(0);

  // The owner's next message brings the note; no wake turn ran before it.
  await send(page, 'what happened');
  await expect(conv.getByText('Noted.')).toBeVisible();
  expect(JSON.stringify(model.served().find((s) => s.fixture === 'reply what happened')!.request.messages)).toContain(
    'stopped by the owner',
  );
  expect(model.served().filter((s) => s.fixture === `reply ${WAKE}`)).toHaveLength(0);
  await expect(conv.getByText(/stopped by the owner/)).toHaveCount(0);
  await expect(line).toHaveText(/^Slow helper\s*was stopped by you/);
});
