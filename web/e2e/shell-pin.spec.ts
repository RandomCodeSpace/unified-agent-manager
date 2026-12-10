import { expect, newThread, send, startThread, test, threadState, type Project } from './harness';
import type { Locator } from '@playwright/test';

/** The row of the Thread titled `title` in `list`: its name is "<project> [changes] <state> <title> <branch> <time>". */
const row = (list: Locator, project: Project, title: string) =>
  list.getByRole('button', { name: new RegExp(`^${project.name} (.* )?\\S+ ${title} `) });

test('Pin from the row menu puts the Thread in the Pinned section on top; Unpin and Settle take it out', async ({
  page,
  project,
  model,
}) => {
  model.title('write the pinned note', 'Pinned note');
  model.reply('write the pinned note', 'The pinned note is written.');
  model.title('write the other note', 'Other note');
  model.reply('write the other note', 'The other note is written.');
  await startThread(page, project, 'write the pinned note');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await newThread(page, project);
  await send(page, 'write the other note');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const pinned = page.getByRole('list', { name: 'Pinned threads' });
  const unsettled = page.getByRole('list', { name: 'Unsettled threads' });
  await expect(pinned).toHaveCount(0);

  // Pin is the first item of the row menu and of the Thread header's menu (the same list).
  await page.getByRole('main').getByRole('button', { name: 'Thread actions' }).click();
  await expect(page.getByRole('menu').getByRole('menuitem').first()).toHaveText('Pin');
  await page.keyboard.press('Escape');
  await row(unsettled, project, 'Pinned note').click({ button: 'right' });
  const first = page.getByRole('menu').getByRole('menuitem').first();
  await expect(first).toHaveText('Pin');
  await first.click();

  // The older Thread now sits in the Pinned section, above the newer one.
  await expect(row(pinned, project, 'Pinned note')).toBeVisible();
  await expect(row(unsettled, project, 'Pinned note')).toHaveCount(0);
  await expect(page.getByText('Pinned 1', { exact: true })).toBeVisible();
  const top = async (list: Locator) => (await list.boundingBox())?.y ?? Number.NaN;
  expect(await top(pinned)).toBeLessThan(await top(row(unsettled, project, 'Other note')));

  // Unpin from the same menu: the section goes away.
  await row(pinned, project, 'Pinned note').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
  await expect(pinned).toHaveCount(0);
  await expect(row(unsettled, project, 'Pinned note')).toBeVisible();

  // Settling a pinned Thread unpins it.
  await row(unsettled, project, 'Pinned note').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await expect(row(pinned, project, 'Pinned note')).toBeVisible();
  await row(pinned, project, 'Pinned note').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Settle', exact: true }).click();
  await expect(pinned).toHaveCount(0);
  await expect(row(unsettled, project, 'Pinned note')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Settled \d+/ })).toBeVisible();
});
