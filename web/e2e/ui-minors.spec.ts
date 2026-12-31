import { askArgs, expect, openHome, startThread, tally, test, threadList, threadState, rowName } from './harness';
import { settingsPages } from './settings-helpers';

const MOCK_MODEL_ID = 'mock/mock-1';

test('Home has the whole question of a thread in its row, without the marks of Markdown, and Answer opens it', async ({
  page,
  project,
  model,
}) => {
  model.title('ask with markdown', 'Release matrix').toolRound(
    'ask with markdown',
    [
      {
        id: 'call_md_ask',
        name: 'ask_user',
        arguments: askArgs('Pick `darwin` if signing is **not** __ready__ — see [the docs](https://example.com).', [
          'linux/amd64',
          'darwin/arm64',
        ]),
      },
    ],
    'Noted.',
  );
  await startThread(page, project, 'ask with markdown');
  await expect(threadState(page, 'Needs answer')).toBeVisible();

  await openHome(page);
  await tally(page, 'need you').click();
  // Other cases of the worker may have left Threads that wait: only this Thread's row is this case's.
  const row = threadList(page).getByRole('button', { name: /^(Release matrix|ask with markdown)/ });
  await expect(row).toContainText('Pick darwin if signing is not ready — see the docs.');
  await expect(row).not.toContainText(/\*\*|__|`|\]\(/);
  await threadList(page)
    .getByRole('button', { name: /^Answer: (Release matrix|ask with markdown)$/ })
    .click();
  await expect(page.getByRole('radio', { name: 'linux/amd64' })).toBeVisible();
  await expect(threadState(page, 'Needs answer')).toBeVisible();
});

test('Settings stands beside the threads: the list stays in use, and the way back is the selected Thread', async ({
  page,
  uam,
  project,
}) => {
  const id = (
    (await uam.api('POST', '/api/sessions', {
      project_id: project.id,
      provider: 'copilot',
      model: MOCK_MODEL_ID,
      name: 'Sidebar highlight check',
    })) as { id: string }
  ).id;
  await page.goto(`/#task=${id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Sidebar highlight check' })).toBeVisible();

  const nav = page.getByRole('navigation', { name: 'Threads' });
  const row = nav.getByRole('button', { name: rowName({ title: 'Sidebar highlight check' }) });
  await expect(row).toHaveAttribute('aria-current', 'true');

  await nav.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(settingsPages(page)).toBeVisible();
  // The focus goes to the open page in the list.
  await expect(settingsPages(page).locator('[aria-current="page"]')).toBeFocused();
  await expect(nav).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Sidebar highlight check' })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Sidebar highlight check' })).toBeVisible();
  await expect(row).toHaveAttribute('aria-current', 'true');

  // A press on the thread goes back to it too.
  await nav.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(settingsPages(page)).toBeVisible();
  await row.click();
  await expect(settingsPages(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Sidebar highlight check' })).toBeVisible();
});
