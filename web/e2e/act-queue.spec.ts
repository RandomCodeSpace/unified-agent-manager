// Messages sent while a turn runs: Send now (steer), After this turn (queue) and the paused queue.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { script, subagentAsked, subagentEnded } from './activity-helpers';
import { pressForm, sendBy } from './composer-helpers';
import { conversation, expect, send, startThread, test, threadState, type Model, request } from './harness';

/**
 * A turn that waits on the permission card of a file write: it stays open for as long as the case
 * needs, with no stream to race (and a write, unlike a shell command, is not moved to the
 * background by a steer). `then` answers the request after the write.
 */
function heldTurn(model: Model, workdir: string, prompt: string, id: string, then: Parameters<Model['on']>[1]) {
  model.on({ toolCallId: id }, then, {}, `after ${id}`);
  model.on(
    { userMessage: prompt },
    {
      toolCalls: [
        {
          id,
          name: 'create',
          arguments: JSON.stringify({ path: path.join(workdir, `${id}.txt`), file_text: 'held\n' }),
        },
      ],
    },
    {},
    `holds ${prompt}`,
  );
}

const allow = (page: Page) => request(page, 'Write a file').getByRole('button', { name: 'Allow once' });

/** Sends `text` for after this turn from Send's menu, which names both ways. */
async function sendAfterThisTurn(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await sendBy(page, 'After this turn');
}

test('Send now: the steer has a dashed outline until delivery, then a solid fill, and the agent takes it in; stopped first, it reads Not delivered', async ({
  page,
  project,
  model,
  workdir,
}) => {
  heldTurn(model, workdir, 'start the held turn', 'call_hold1', { content: 'File written.' });
  model.reply('use tabs instead', 'Tabs it is.');
  heldTurn(model, workdir, 'start another turn', 'call_hold2', { content: 'Never reached.' });
  await startThread(page, project, 'start the held turn');
  const conv = conversation(page);
  await expect(allow(page)).toBeVisible();

  await page.getByRole('textbox', { name: 'Message' }).fill('use tabs instead');
  await pressForm(page.locator('#composer-form'), 'Send now');
  const steer = conv.getByRole('article').filter({ has: page.getByText('use tabs instead', { exact: true }) });
  const bubble = steer.locator(':scope > div').filter({ hasText: 'use tabs instead' });
  const accepted = 'Accepted: sent to the agent, delivery not confirmed yet';
  await expect(steer).toHaveAttribute('data-state', 'sending');
  await expect(steer.getByText(accepted, { exact: true })).toBeVisible();
  expect(await steer.ariaSnapshot()).toContain(accepted);
  await expect(bubble).toHaveCSS('border-style', 'dashed');
  await expect(bubble).not.toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
  await expect(bubble).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await allow(page).click();
  await expect(conv.getByText('Tabs it is.')).toBeVisible();
  await expect(conv.getByText('Accepted: sent to the agent, delivery not confirmed yet')).toHaveCount(0);
  await expect(threadState(page, 'Finished')).toBeVisible();

  await expect(steer).not.toHaveAttribute('data-state');
  await expect(bubble).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
  await expect(bubble).toHaveCSS('background-color', /^rgb\(\d+, \d+, \d+\)$/);
  await expect(bubble).toHaveCSS('font-style', 'normal');
  await send(page, 'start another turn');
  await expect(allow(page)).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('never taken in');
  await pressForm(page.locator('#composer-form'), 'Send now');
  await expect(conv.getByText('never taken in', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await expect(conv.getByText('Not delivered', { exact: true })).toBeVisible();
  await expect(conv.getByText(/^Steer not delivered: /)).toBeVisible();
  expect(model.served().some((s) => JSON.stringify(s.request.messages).includes('never taken in'))).toBe(false);
});

test('After this turn: a queued message is sent when the turn ends; a stop or a failure pauses the queue, Resume sends it and Clear drops it', async ({
  page,
  project,
  model,
  workdir,
}) => {
  heldTurn(model, workdir, 'run the first turn', 'call_first', { content: 'First turn done.' });
  // The second turn takes a second, so that the header has the time to show it.
  model.reply('queued follow-up', 'Follow-up answered.', { latency: 1000, chunkSize: 100 });
  heldTurn(model, workdir, 'run the second turn', 'call_second', { content: 'Never reached.' });
  model.reply('queued behind a stop', 'Resumed and answered.');
  // After its write the third turn's model call fails: a 401 ends the turn, and UAM does not retry it by itself.
  heldTurn(model, workdir, 'run the third turn', 'call_third', {
    status: 401,
    error: { message: 'mock refusal', type: 'authentication_error' },
  });
  model.reply('queued then cleared', 'Never sent.');
  const sent = (prompt: string) => model.served().some((s) => s.fixture === `reply ${prompt}`);
  await startThread(page, project, 'run the first turn');
  const conv = conversation(page);
  await expect(allow(page)).toBeVisible();

  await sendAfterThisTurn(page, 'queued follow-up');
  await expect(page.getByText('1 waiting')).toBeVisible();
  // One line above the text: the first waiting message and the count.
  await expect(page.getByTitle('queued follow-up')).toBeVisible();
  // It is held until the turn completes.
  expect(sent('queued follow-up')).toBe(false);
  // Each state the header shows from here on, with whether the follow-up is answered by then.
  await page.evaluate(() => {
    const seen = ((window as unknown as { seen: string[] }).seen = []) as string[];
    new MutationObserver(() => {
      const state = document.querySelector('[role="group"][aria-label^="State: "]')?.getAttribute('aria-label') ?? '';
      const answered = document.body.textContent.includes('Follow-up answered.');
      if (state) seen.push(`${state}${answered ? ', answered' : ''}`);
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributeFilter: ['aria-label'] });
  });
  await allow(page).click();
  await expect(conv.getByText('First turn done.')).toBeVisible();
  await expect(conv.getByText('Follow-up answered.')).toBeVisible();
  await expect(page.getByText('1 waiting')).toHaveCount(0);
  await expect(threadState(page, 'Finished')).toBeVisible();
  // Between the two turns the Thread never read as finished.
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen).toContain('State: Working');
  expect(seen).toContain('State: Finished, answered');
  expect(seen).not.toContain('State: Finished');

  await send(page, 'run the second turn');
  await expect(allow(page)).toBeVisible();
  await sendAfterThisTurn(page, 'queued behind a stop');
  await expect(page.getByText('1 waiting')).toBeVisible();
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  expect(sent('queued behind a stop')).toBe(false);
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(conv.getByText('Resumed and answered.')).toBeVisible();
  await expect(page.getByText('1 waiting')).toHaveCount(0);
  await expect(threadState(page, 'Finished')).toBeVisible();

  await send(page, 'run the third turn');
  await expect(allow(page)).toBeVisible();
  await sendAfterThisTurn(page, 'queued then cleared');
  await expect(page.getByText('1 waiting')).toBeVisible();
  await allow(page).click();
  await expect(threadState(page, 'Error')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button').last().click();
  await expect(page.getByText('1 waiting')).toHaveCount(0);
  await expect(threadState(page, 'Error')).toBeVisible();
  expect(sent('queued then cleared')).toBe(false);
});

test('a Deny that ends the turn pauses the queue as Stop does; Resume sends the waiting message', async ({
  page,
  project,
  model,
  workdir,
}) => {
  heldTurn(model, workdir, 'run the denied turn', 'call_denied', { content: 'Never reached.' });
  model.reply('queued behind a deny', 'Went on after Resume.');
  const sent = () => model.served().some((s) => s.fixture === 'reply queued behind a deny');
  await startThread(page, project, 'run the denied turn');
  const conv = conversation(page);
  await expect(allow(page)).toBeVisible();
  await sendAfterThisTurn(page, 'queued behind a deny');
  await expect(page.getByText('1 waiting')).toBeVisible();

  await request(page, 'Write a file').getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Stopped').getByText('Stopped by you')).toBeVisible();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await expect(page.getByText('1 waiting')).toBeVisible();
  expect(sent()).toBe(false);
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(conv.getByText('Went on after Resume.')).toBeVisible();
  await expect(page.getByText('1 waiting')).toHaveCount(0);
  await expect(threadState(page, 'Finished')).toBeVisible();
});

test('Send now takes a waiting message into the running turn, whose background subagent and its command go on', async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.on(subagentEnded('sleeper'), { content: 'The sleeper is back.' }, {}, 'sleeper back');
  model.reply('use tabs instead', 'Tabs it is.');
  model.reply('then the changelog', 'Changelog done.');
  script(
    model,
    { userMessage: 'delegate and write' },
    [
      [
        {
          id: 'call_sleeper',
          name: 'task',
          arguments: {
            name: 'sleeper',
            description: 'Run sleeper',
            prompt: 'Sleep a while',
            agent_type: 'general-purpose',
          },
        },
        {
          id: 'call_hold',
          name: 'create',
          arguments: { path: path.join(workdir, 'held.txt'), file_text: 'held\n' },
        },
      ],
      'Written.',
    ],
    {},
    'main',
  );
  script(
    model,
    subagentAsked('Sleep a while'),
    [
      [
        {
          id: 'call_sleep',
          name: 'bash',
          // It ends when the test says so: the steps before that take as long as the machine needs.
          arguments: {
            command: 'until [ -f wake.txt ]; do sleep 0.2; done; printf slept > slept.txt',
            description: 'Sleep',
          },
        },
      ],
      'Slept well.',
    ],
    {},
    'sleeper',
  );
  await startThread(page, project, 'delegate and write');
  const conv = conversation(page);
  // The two requests come at the same time: the command can be the one that waits in a line of the other.
  const command = request(page, 'Run a shell command');
  const waits = page.getByRole('button', { name: /^Run a shell command.*waits$/ });
  await expect(command.or(waits)).toBeVisible();
  if (await waits.isVisible()) await pressForm(page.locator('#composer-form'), /^Run a shell command.*waits$/);
  await pressForm(command, 'Allow once');
  await expect(request(page, 'Write a file')).toBeVisible();
  await sendAfterThisTurn(page, 'then the changelog');
  await sendAfterThisTurn(page, 'use tabs instead');
  await page.getByRole('button', { name: '2 waiting' }).click();
  await page.getByRole('button', { name: 'Send now: use tabs instead' }).click();
  await expect(page.getByRole('button', { name: '1 waiting' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(conv.getByText('Accepted: sent to the agent, delivery not confirmed yet')).toBeVisible();
  await allow(page).click();
  await expect(conv.getByText('Tabs it is.')).toBeVisible();
  // The rest of the queue follows the turn, and the subagent ends as if nothing had come between.
  await expect(conv.getByText('Changelog done.')).toBeVisible();
  fs.writeFileSync(path.join(workdir, 'wake.txt'), '');
  await expect(conv.getByText('The sleeper is back.')).toBeVisible();
  await expect.poll(() => fs.existsSync(path.join(workdir, 'slept.txt'))).toBe(true);
  expect(fs.readFileSync(path.join(workdir, 'slept.txt'), 'utf8')).toBe('slept');
  const heard = model.served().filter((s) => s.fixture === 'reply use tabs instead');
  expect(heard).toHaveLength(1);
});
