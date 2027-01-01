import { expect, newThread, openHome, send, startThread, test, threadState, type Project, rowName } from './harness';
import type { Locator } from '@playwright/test';

/** The row of the Thread titled `title` in `list`: its name is "<project> [changes] <state> <title> <branch> <time>". */
const row = (list: Locator, project: Project, title: string) =>
  list.getByRole('button', { name: rowName({ title, project: project.name }) });

test('Pin from the row menu puts the Thread in the Pinned section on top; Unpin and Settle take it out', async ({
  page,
  uam,
  project,
  model,
}) => {
  // The section is there while anything is pinned, also by a case before this one.
  for (const s of (await uam.api('GET', '/api/sessions')) as { id: string; pinned?: boolean }[])
    if (s.pinned) await uam.api('POST', `/api/sessions/${s.id}/unpin`);
  model.title('write the pinned note', 'Pinned note');
  model.reply('write the pinned note', 'The pinned note is written.');
  model.title('write the other note', 'Other note');
  model.reply('write the other note', 'The other note is written.');
  await startThread(page, project, 'write the pinned note');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await newThread(page, project);
  await send(page, 'write the other note');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const pinned = page.getByRole('list', { name: 'Pinned', exact: true });
  const unsettled = page.getByRole('list', { name: 'Unsettled threads' });
  // The tray stands in that list: a row that is only in the list is one outside the tray.
  const unpinned = (title: string) =>
    row(unsettled, project, title).and(page.locator('button:not([aria-label="Pinned"] *)'));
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
  await expect(unpinned('Pinned note')).toHaveCount(0);
  await expect(page.getByText('Pinned', { exact: true })).toBeVisible();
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
  await page.getByRole('menuitem', { name: /^Settle\b/ }).click();
  // Its row says Undo for some seconds, and as long as the pointer is on it.
  await page.mouse.move(900, 400);
  await expect(pinned).toHaveCount(0);
  await expect(unpinned('Pinned note')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Settled \d+/ })).toBeVisible();
});

test('Pin in a list that is scrolled goes to the top, where the Thread is now', async ({ page, uam, project }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  const made: string[] = [];
  for (let i = 1; i <= 14; i++) {
    const s = (await uam.api('POST', '/api/sessions', {
      project_id: project.id,
      provider: 'copilot',
      model: 'mock/mock-1',
      name: `Scrolled ${i}`,
    })) as { id: string };
    made.push(s.id);
  }
  await openHome(page);
  const oldest = page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: /^Scrolled 1 / })
    .first();
  await oldest.scrollIntoViewIfNeeded();
  await oldest.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  const pinned = page.getByRole('list', { name: 'Pinned', exact: true }).getByRole('button', { name: /^Scrolled 1 / });
  await expect(pinned).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('Pinned', { exact: true })).toBeInViewport();
  // Nothing puts the old place back a moment later.
  const places = await pinned.evaluate(async (element) => {
    const seen = new Set<number>();
    const end = performance.now() + 600;
    while (performance.now() < end) {
      seen.add(Math.round(element.getBoundingClientRect().top));
      await new Promise(requestAnimationFrame);
    }
    return seen.size;
  });
  expect(places).toBe(1);
  for (const id of made) {
    await uam.api('POST', `/api/sessions/${id}/archive`);
    await uam.api('DELETE', `/api/sessions/${id}`);
  }
});
