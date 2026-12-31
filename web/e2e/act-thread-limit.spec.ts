// The limit of working Threads: the ones over it wait in a line, start by themselves or with Start now, also after a restart.
// And a Thread that starts after another one.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { script } from './activity-helpers';
import {
  switchTarget,
  conversation,
  expect,
  newThread,
  openHome,
  rowName,
  send,
  test,
  threadState,
  toggleDetails,
  turnDetails,
} from './harness';
import { ownService, type OwnService } from './shell-helpers';

const row = (page: Page, title: string, state: string) =>
  page.getByRole('navigation', { name: 'Threads' }).getByRole('button', { name: rowName({ title, state }) });

/** A Thread whose turn works until `release` lets it end. */
async function launch(own: OwnService, prompt: string, after?: string) {
  const { page, project } = own;
  await newThread(page, project);
  if (after) {
    await page.getByRole('button', { name: 'Start: now' }).click();
    await page.getByRole('menuitemradio', { name: after }).click();
    await expect(page.getByRole('button', { name: `Start: after ${after}` })).toBeVisible();
  }
  await send(page, prompt);
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
}

test('one Thread works at a time: the next waits and says why, starts by itself, with Start now, or after a chosen Thread, and the line survives a restart', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const release = (name: string) => fs.writeFileSync(path.join(workdir, `${name}.go`), '');
  for (const name of ['alpha', 'bravo', 'charlie', 'delta']) {
    model.title(`${name} works`, `${name} works`);
    script(
      model,
      { userMessage: `${name} works` },
      [
        [
          {
            id: `call_${name}`,
            name: 'bash',
            arguments: { command: `until [ -f ${name}.go ]; do sleep 0.2; done`, description: `Hold ${name}` },
          },
        ],
        `${name} is done.`,
      ],
      {},
      name,
    );
  }
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const defaults = { provider: 'copilot', model: '', mode: 'yolo' };
    const set = await own.context.request.patch(`${own.url}/api/settings`, { data: { task_defaults: defaults } });
    expect(set.ok(), await set.text()).toBe(true);
    await openHome(page);
    await page.goto('/#settings');
    await page.getByRole('searchbox', { name: 'Find a setting' }).fill('same time');
    await page.keyboard.press('Enter');
    await switchTarget(page.getByRole('switch', { name: 'Limit the threads that work at the same time' })).click();
    const limit = page.getByRole('combobox', { name: 'Threads that work at the same time' });
    await expect(limit.locator('option:checked')).toHaveText('4');
    await limit.selectOption({ label: '1' });
    await expect(limit.locator('option:checked')).toHaveText('1');

    // The second Thread waits, says why, and starts once the first ends.
    await openHome(page);
    await launch(own, 'alpha works');
    await expect(row(page, 'alpha works', 'Working')).toBeVisible();
    await launch(own, 'bravo works');
    await expect(row(page, 'bravo works', 'Waiting to start')).toBeVisible();
    await expect(threadState(page, 'Waiting to start')).toBeVisible();
    await expect(page.getByRole('main').getByText('1 of 1 thread works')).toBeVisible();
    release('alpha');
    await expect(row(page, 'bravo works', 'Working')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start now' })).toHaveCount(0);

    // Start now goes above the limit.
    await launch(own, 'charlie works');
    await page.getByRole('button', { name: 'Start now' }).click();
    await expect(row(page, 'charlie works', 'Working')).toBeVisible();
    await expect(row(page, 'bravo works', 'Working')).toBeVisible();

    // After a chosen Thread: its end is not enough while no place is free.
    await launch(own, 'delta works', 'bravo works');
    await expect(page.getByRole('main').getByText('Starts after bravo works')).toBeVisible();
    release('bravo');
    await expect(page.getByRole('main').getByText('1 of 1 thread works')).toBeVisible();

    // A restart cuts the working Thread. The one that waits never had a turn, keeps its place and starts; the cut turn
    // goes on after it.
    await own.restart();
    await expect(row(page, 'delta works', 'Working')).toBeVisible();
    await expect(row(page, 'charlie works', 'Waiting to start')).toBeVisible();
    release('delta');
    await expect(conversation(page).getByText('delta is done.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(row(page, 'charlie works', 'Finished')).toBeVisible();
    await row(page, 'charlie works', 'Finished').click();
    await expect(conversation(page).getByText('charlie is done.')).toBeVisible();
    await toggleDetails(turnDetails(page));
    await expect(
      conversation(page).getByRole('button', {
        name: /\bUAM restarted · asked the agent to continue the unfinished work Done\b/,
      }),
    ).toBeVisible();
  } finally {
    await own.stop();
  }
});
