// The launch card every uam_create_task call shows the owner, and the refusal a subagent gets from it.
import { conversation, expect, startThread, test, threadState, toolResult } from './harness';
import type { Page } from '@playwright/test';
import path from 'node:path';
import { script, subagentAsked } from './activity-helpers';

const spawn = (id: string, projectId: string, prompt: string, name: string) => [{ id, name: 'uam_create_task', arguments: { project: projectId, prompt, name, worktree: false } }];
/** The sidebar row of the Thread named `name` in the test's own Project. */
const row = (page: Page, projectName: string, name: string) => page.getByRole('navigation', { name: 'Threads' }).getByRole('button', { name: new RegExp(`^${projectName} .*${name}`) });

test('starting a Thread waits on the launch card, naming the Project and its folder, mode, model and prompt; Start thread starts it', async ({ page, project, model }) => {
  script(model, { userMessage: 'start a helper thread' }, [spawn('call_launch', project.id, 'helper thread task', 'Launched helper'), 'Helper started.']);
  model.reply('helper thread task', 'Helper reply.');
  await startThread(page, project, 'start a helper thread');
  const conv = conversation(page);
  const card = page.getByRole('group', { name: /^Start a new thread in project / });
  await expect(card).toBeVisible();
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  await expect(card).toHaveAccessibleName(`Start a new thread in project "${project.name}" (~/projects/${path.basename(project.dir)}), in Safe mode, on Mock? Its first message: helper thread task`);
  await expect(row(page, project.name, 'Launched helper')).toHaveCount(0);
  // Use subagents instead comes first and is staged; Start thread is second.
  await expect(card.getByRole('radio').first()).toHaveAccessibleName(/^Use subagents instead/);
  await expect(card.getByRole('radio', { name: 'Use subagents instead' })).toBeChecked();
  await expect(card.getByRole('radio').nth(1)).toHaveAccessibleName(/^Start thread/);

  await card.getByRole('radio', { name: 'Start thread' }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conv.getByText('Helper started.')).toBeVisible();
  expect(toolResult(model, 'call_launch')).toMatch(/^Started thread [0-9a-f-]{36} "Launched helper"/);
  await expect(row(page, project.name, 'Launched helper')).toBeVisible();
});

test('Use subagents instead, staged on the launch card, starts nothing and sends the agent to the task tool', async ({ page, project, model }) => {
  script(model, { userMessage: 'start another helper' }, [spawn('call_decline', project.id, 'declined helper task', 'Declined helper'), 'Working here instead.']);
  await startThread(page, project, 'start another helper');
  const conv = conversation(page);
  const card = page.getByRole('group', { name: /^Start a new thread in project / });
  await expect(card.getByRole('radio', { name: 'Use subagents instead' })).toBeChecked();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conv.getByText('Working here instead.')).toBeVisible();
  expect(toolResult(model, 'call_decline')).toContain('the owner did not start a new thread: do this work in this thread, with subagents (the task tool)');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(row(page, project.name, 'Declined helper')).toHaveCount(0);
});

test('a subagent calling uam_create_task is refused before it runs, with no launch card', async ({ page, project, model }) => {
  script(model, { userMessage: 'delegate the helper' }, [
    [{ id: 'call_task', name: 'task', arguments: { name: 'spawner', description: 'Try to spawn', prompt: 'Start the helper thread', agent_type: 'general-purpose' } }],
    'Subagent reported back.',
  ], {}, 'main');
  script(model, subagentAsked('Start the helper thread'), [spawn('call_sub_spawn', project.id, 'subagent helper task', 'Subagent helper'), 'Could not start it.'], {}, 'subagent');
  await startThread(page, project, 'delegate the helper');
  await expect(conversation(page).getByText('Subagent reported back.')).toBeVisible();
  expect(toolResult(model, 'call_sub_spawn')).toContain('uam: a subagent cannot start or message threads; do the work yourself');
  await expect(page.getByRole('group', { name: /^Start a new thread in project / })).toHaveCount(0);
  await expect(row(page, project.name, 'Subagent helper')).toHaveCount(0);
});
