// What a subagent is called and what it does: its own name stays readable in its view, and its step has one wording everywhere.
import { pickMode } from './composer-helpers';
import { expect, newThread, openHome, send, test, liveLine } from './harness';
import { agentRow, agentsHead, agentsPage, delegate, openAgent, script, subagentAsked } from './activity-helpers';

test("a subagent's view keeps its own name readable, and its step reads the same in the work column, the Agents list and its live line", async ({
  page,
  project,
  model,
  uam,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const title = 'Look through every template of the site for text that says one thing two times';
  const name = 'survey-the-settings-pages-for-double-labels';
  delegate(
    model,
    { userMessage: 'survey the templates' },
    [
      [
        {
          id: 'call_task',
          name: 'task',
          arguments: {
            name,
            // Too long to name it, so its own name stays.
            description: 'Survey every page of the settings for labels said twice',
            prompt: 'Survey the pages',
            agent_type: 'general-purpose',
          },
        },
      ],
      'The survey runs.',
    ],
    name,
    'Survey done.',
  );
  script(
    model,
    subagentAsked('Survey the pages'),
    [
      [{ id: 'call_sub', name: 'bash', arguments: { command: 'sleep 12; echo pages', description: 'Wait' } }],
      'All read.',
    ],
    {},
    'subagent',
  );
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'survey the templates');
  const row = agentRow(page, name, 'running');
  const step = 'Running sleep 12; echo pages';
  await expect(row).toContainText(step);
  await uam.api('PATCH', `/api/sessions/${page.url().split('#task=')[1]}`, { name: title });
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  await agentsHead(page).click();
  await expect(agentsPage(page).getByText(step, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(agentsPage(page)).toHaveCount(0);

  await openAgent(page, name, 'running');
  await expect(page.getByRole('region', { name: /^Transcript of / })).toBeVisible();
  await expect(liveLine(page)).toHaveText(/^Running\s*sleep 12; echo pages/);
  // The name of the subagent shows whole: where there is no room for it, what is above goes into the menu of "…".
  const trail = page.getByRole('navigation', { name: 'Trail' });
  const own = trail.locator('[aria-current="page"] .truncate');
  await expect(own).toHaveText(name);
  expect(await own.evaluate((el) => el.scrollWidth - el.clientWidth), 'px of the name cut').toBe(0);
  await trail.getByRole('button', { name: 'Show the levels above' }).click();
  await expect(page.getByRole('menuitem', { name: project.name })).toBeVisible();
  await page.getByRole('menuitem', { name: title }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
});
