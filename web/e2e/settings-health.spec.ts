// Settings → Server → Health: the owner sees what is wrong and the next step, and sends a report without a shell.
import fs from 'node:fs';
import { expect, test } from './harness';
import { openSettings } from './settings-helpers';

test('Health says what needs a look and opens the page for it; Check again reads it anew; the report is shown, then saved as shown', async ({
  page,
  uam,
  project,
}) => {
  await openSettings(page, 'Health');
  const checks = page.getByRole('list', { name: 'Checks' });
  const row = (name: string) => checks.getByRole('listitem').filter({ hasText: name });
  // The pack's CLI is signed out and its Threads run on a custom model.
  await expect(row('GitHub Copilot sign-in')).toContainText('Look at this Signed out. Only custom models can run.', {
    timeout: 20_000,
  });
  await expect(row('GitHub Copilot CLI')).toContainText(
    /OK \d+\.\d+\.\d+ is installed\. UAM needs \d+\.\d+\.\d+ or newer\./,
  );
  await expect(row('GitHub Copilot runtime')).toContainText('Running.');
  await expect(row('Disk (settings and worktrees)')).toContainText(/ GB of \d+ GB free\./);

  // A Project on GitLab without a sign-in there is a line of its own on the next run.
  await expect(row('GitLab')).toHaveCount(0);
  fs.appendFileSync(
    `${project.dir}/.git/config`,
    '[remote "origin"]\n\turl = https://gitlab.pack.invalid/group/secret-repo.git\n',
  );
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(row('GitLab')).toContainText('gitlab.pack.invalid', { timeout: 20_000 });

  await page.getByRole('button', { name: 'Download a report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Report' });
  const text = (await dialog.getByRole('region', { name: 'Report text' }).textContent())!;
  expect(text).toContain('[look at this] GitHub Copilot sign-in: Signed out. Only custom models can run.');
  expect(text).toMatch(/\n {2}autopilot: (true|false)\n/);
  expect(text).toMatch(/\n {2}Projects: \d+\n/);
  // The report ends with the newest log lines: one that this test caused, its Project left out, not one from the start.
  expect(text).toContain(' INFO web project added\n');
  for (const secret of [
    uam.token,
    uam.home,
    project.dir,
    project.name,
    'gitlab.pack.invalid',
    'mock-key',
    uam.mock.url,
  ])
    expect(text).not.toContain(secret);
  const saved = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(/^uam-report-\d{4}-\d{2}-\d{2}\.txt$/);
  expect(fs.readFileSync(await file.path(), 'utf8')).toBe(text);
  await expect(dialog).toBeHidden();

  await row('GitHub Copilot sign-in').getByRole('button', { name: 'Open GitHub Copilot' }).click();
  await expect(page.getByRole('group', { name: 'Copilot CLI' })).toBeVisible();
});
