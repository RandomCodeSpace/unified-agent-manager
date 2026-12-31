// Settings → Health: the owner sees what is wrong and the next step, and sends a report without a shell.
import fs from 'node:fs';
import { expect, test } from './harness';
import { openSettings } from './settings-helpers';

test('Health says what needs a look and opens the page for it; Check again reads it anew; the report is shown, then saved as shown', async ({
  page,
  uam,
  project,
}) => {
  await openSettings(page, 'Health');
  const health = page.getByRole('region', { name: 'Health' });
  /** A check that passed. */
  const row = (name: string) =>
    page.getByRole('list', { name: 'Checks that passed' }).getByRole('listitem').filter({ hasText: name });
  // The pack's CLI is signed out and its Threads run on a custom model.
  await expect(health.getByText('Look at this. Signed out. Only custom models can run.')).toBeVisible({
    timeout: 20_000,
  });
  await expect(row('GitHub Copilot CLI')).toContainText(
    /\d+\.\d+\.\d+ is installed\. UAM needs \d+\.\d+\.\d+ or newer\./,
  );
  await expect(row('GitHub Copilot runtime')).toContainText('Running.');
  // A computer with little room left has it above, as something to look at.
  await expect(health.getByText(/ GB of \d+ GB free\./)).toBeVisible();

  // A Project on GitLab without a sign-in there is a line of its own on the next run.
  const gitlab = health.getByText('gitlab.pack.invalid');
  await expect(gitlab).toHaveCount(0);
  fs.appendFileSync(
    `${project.dir}/.git/config`,
    '[remote "origin"]\n\turl = https://gitlab.pack.invalid/group/secret-repo.git\n',
  );
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(gitlab).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Download a report' }).click();
  const report = health.getByRole('group', { name: 'Report', exact: true });
  const text = (await report.getByRole('region', { name: 'Report text' }).textContent())!;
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
  await report.getByRole('button', { name: 'Download' }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(/^uam-report-\d{4}-\d{2}-\d{2}\.txt$/);
  expect(fs.readFileSync(await file.path(), 'utf8')).toBe(text);
  await expect(report).toBeHidden();

  await health.getByRole('button', { name: 'Open Accounts' }).first().click();
  await expect(page.getByRole('region', { name: 'Accounts' }).getByText(/^Copilot CLI \d/)).toBeVisible();
});
