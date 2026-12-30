// The launch card uam_create_task shows in Safe, and the refusal a subagent gets from it.
import { conversation, expect, send, startThread, test, threadState, toolResult, type Project } from './harness';
import fs from 'node:fs';
import path from 'node:path';
import { delegate, pickMode, row, script, spawn, subagentAsked } from './activity-helpers';

test('starting a Thread waits on the launch card, naming the Project and its folder, mode, model and prompt; Start thread starts it', async ({
  page,
  project,
  model,
}) => {
  script(model, { userMessage: 'start a helper thread' }, [
    spawn('call_launch', project.id, 'helper thread task', 'Launched helper'),
    'Helper started.',
  ]);
  model.reply('helper thread task', 'Helper reply.');
  await startThread(page, project, 'start a helper thread');
  const conv = conversation(page);
  const card = page.getByRole('radiogroup', { name: /^Start a new thread in project / });
  await expect(card).toBeVisible();
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  await expect(card).toHaveAccessibleName(
    `Start a new thread in project "${project.name}" (~/projects/${path.basename(project.dir)}), in the shared Project folder, in Safe mode, on Mock? It runs on this thread's model and effort. Its first message: helper thread task`,
  );
  await expect(row(page, project.name, 'Launched helper')).toHaveCount(0);
  // Use subagents instead comes first and Start thread second; neither is staged.
  await expect(card.getByRole('radio').first()).toHaveAccessibleName(/^Use subagents instead/);
  await expect(card.getByRole('radio', { name: 'Use subagents instead' })).not.toBeChecked();
  await expect(card.getByRole('radio').nth(1)).toHaveAccessibleName(/^Start thread/);

  await card.getByRole('radio', { name: 'Start thread' }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conv.getByText('Helper started.')).toBeVisible();
  expect(toolResult(model, 'call_launch')).toMatch(/^Started thread [0-9a-f-]{36} "Launched helper"/);
  await expect(row(page, project.name, 'Launched helper')).toBeVisible();
});

test('Use subagents instead, picked on the launch card, starts nothing and sends the agent to the task tool', async ({
  page,
  project,
  model,
}) => {
  script(model, { userMessage: 'start another helper' }, [
    spawn('call_decline', project.id, 'declined helper task', 'Declined helper'),
    'Working here instead.',
  ]);
  await startThread(page, project, 'start another helper');
  const conv = conversation(page);
  const card = page.getByRole('radiogroup', { name: /^Start a new thread in project / });
  await card.getByRole('radio', { name: 'Use subagents instead' }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conv.getByText('Working here instead.')).toBeVisible();
  expect(toolResult(model, 'call_decline')).toContain(
    'the owner did not start a new thread: do this work in this thread, with subagents (the task tool)',
  );
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(row(page, project.name, 'Declined helper')).toHaveCount(0);
});

test('a subagent calling uam_create_task is refused before it runs, with no launch card', async ({
  page,
  project,
  model,
}) => {
  delegate(
    model,
    { userMessage: 'delegate the helper' },
    [
      [
        {
          id: 'call_task',
          name: 'task',
          arguments: {
            name: 'spawner',
            description: 'Try to spawn',
            prompt: 'Start the helper thread',
            agent_type: 'general-purpose',
          },
        },
      ],
      'Spawner is at work.',
    ],
    'spawner',
    'Subagent reported back.',
  );
  script(
    model,
    subagentAsked('Start the helper thread'),
    [spawn('call_sub_spawn', project.id, 'subagent helper task', 'Subagent helper'), 'Could not start it.'],
    {},
    'subagent',
  );
  await startThread(page, project, 'delegate the helper');
  await expect(conversation(page).getByText('Subagent reported back.')).toBeVisible();
  expect(toolResult(model, 'call_sub_spawn')).toContain(
    'uam: a subagent cannot add projects, start or message threads',
  );
  await expect(page.getByRole('radiogroup', { name: /^Start a new thread in project / })).toHaveCount(0);
  await expect(row(page, project.name, 'Subagent helper')).toHaveCount(0);
});

test("a Thread with a budget starts a Thread only as the owner's exception: the launch card says it starts without a limit, outside the budget", async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('get ready', 'Ready.');
  const id = (await startThread(page, project, 'get ready')).split('#task=')[1];
  await expect(conversation(page).getByText('Ready.')).toBeVisible();
  await uam.api('PATCH', `/api/sessions/${id}`, { budget: { credits: 50, quota_percent: 0 } });
  script(model, { userMessage: 'start a capped helper' }, [
    spawn('call_capped', project.id, 'capped helper task', 'Capped helper'),
    'Staying in this thread.',
  ]);
  await send(page, 'start a capped helper');
  const card = page.getByRole('radiogroup', { name: /^Start a new thread in project / });
  await expect(card).toHaveAccessibleName(
    /, on Mock\? This thread has a budget; the new thread starts without a limit, outside it\. It runs on this thread's model and effort\. Its first message: capped helper task$/,
  );
  // Use subagents instead is still first; the second choice names the exception, and plain Start thread is not offered.
  await expect(card.getByRole('radio')).toHaveCount(2);
  await expect(card.getByRole('radio').first()).toHaveAccessibleName(/^Use subagents instead/);
  await expect(card.getByRole('radio').nth(1)).toHaveAccessibleName(/^Start thread outside this thread's budget/);
  await card.getByRole('radio', { name: 'Use subagents instead' }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Staying in this thread.')).toBeVisible();
  expect(toolResult(model, 'call_capped')).toContain(
    'the owner did not start a new thread: do this work in this thread, with subagents (the task tool)',
  );
  await expect(row(page, project.name, 'Capped helper')).toHaveCount(0);

  // The exception starts this one Thread, with no budget of its own.
  script(model, { userMessage: 'start it outside the budget' }, [
    spawn('call_outside', project.id, 'outside helper task', 'Outside helper'),
    'Outside helper started.',
  ]);
  model.reply('outside helper task', 'Outside reply.');
  await send(page, 'start it outside the budget');
  await card.getByRole('radio', { name: "Start thread outside this thread's budget" }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Outside helper started.')).toBeVisible();
  expect(toolResult(model, 'call_outside')).toMatch(/^Started thread [0-9a-f-]{36} "Outside helper"/);
  await expect(row(page, project.name, 'Outside helper')).toBeVisible();
  const threads = (await uam.api('GET', '/api/sessions')) as {
    id: string;
    name: string;
    project_id: string;
    budget?: { credits?: number };
  }[];
  expect(threads.find((s) => s.project_id === project.id && s.name === 'Outside helper')!.budget).toBeUndefined();
  expect(threads.find((s) => s.id === id)!.budget).toMatchObject({ credits: 50 });
});

test('Allow all registers and edits a project outside home without starting a thread', async ({
  page,
  project,
  model,
  uam,
}) => {
  model.reply('ready for a project', 'Ready.');
  await startThread(page, project, 'ready for a project');
  await expect(conversation(page).getByText('Ready.')).toBeVisible();
  await pickMode(page, 'Allow all');
  const dir = path.join(path.dirname(uam.home), 'external', project.name);
  const file = path.join(dir, 'README.md');
  const before = (await uam.api('GET', '/api/sessions')) as unknown[];
  script(model, { userMessage: 'add a project and write its readme' }, [
    [{ id: 'call_add', name: 'uam_add_project', arguments: { path: dir, name: 'External' } }],
    [{ id: 'call_write', name: 'create', arguments: { path: file, file_text: 'Project notes\n' } }],
    'Project ready.',
  ]);
  await send(page, 'add a project and write its readme');
  await expect(conversation(page).getByText('Project ready.')).toBeVisible();
  const { projects } = (await uam.api('GET', '/api/projects')) as { projects: Project[] };
  const added = projects.find((p) => p.dir === dir);
  expect(added?.name).toBe('External');
  expect(toolResult(model, 'call_add')).toContain(added!.id);
  expect(fs.readFileSync(file, 'utf8')).toContain('Project notes');
  expect(await uam.api('GET', '/api/sessions')).toHaveLength(before.length);
});

test('in Allow all one request starts several Threads, and none waits on a card', async ({ page, project, model }) => {
  model.reply('get started', 'Ready.');
  await startThread(page, project, 'get started');
  await expect(conversation(page).getByText('Ready.')).toBeVisible();
  await pickMode(page, 'Allow all');
  const parts = ['First part', 'Second part', 'Third part'];
  script(model, { userMessage: 'make a Thread for each of these three' }, [
    ...parts.map((name, i) => spawn(`call_part_${i}`, project.id, `${name} task`, name)),
    'All three started.',
  ]);
  for (const name of parts) model.reply(`${name} task`, `${name} done.`);
  await send(page, 'make a Thread for each of these three');
  await expect(conversation(page).getByText('All three started.')).toBeVisible();
  for (const [i, name] of parts.entries()) {
    expect(toolResult(model, `call_part_${i}`)).toMatch(/^Started thread /);
    await expect(row(page, project.name, name)).toBeVisible();
  }
  await expect(page.getByRole('radiogroup', { name: /^Start a new thread in project / })).toHaveCount(0);
});

test('setting a Thread to Safe takes the Thread it started in Allow all along; one the owner set keeps its mode', async ({
  page,
  uam,
  project,
  model,
}) => {
  const modeOf = async (name: string) =>
    ((await uam.api('GET', '/api/sessions')) as { name: string; project_id: string; mode: string }[]).find(
      (s) => s.project_id === project.id && s.name === name,
    )?.mode;
  model.reply('get set', 'Set.');
  await startThread(page, project, 'get set');
  await expect(conversation(page).getByText('Set.')).toBeVisible();
  await pickMode(page, 'Allow all');
  script(model, { userMessage: 'Start thread' }, [
    spawn('call_follow', project.id, 'following helper task', 'Following helper'),
    'First started.',
  ]);
  script(model, { userMessage: 'Create a new thread' }, [
    spawn('call_own', project.id, 'owned helper task', 'Owned helper'),
    'Both started.',
  ]);
  model.reply('following helper task', 'Following reply.');
  model.reply('owned helper task', 'Owned reply.');
  await send(page, 'Start thread');
  await expect(conversation(page).getByText('First started.')).toBeVisible();
  await send(page, 'Create a new thread');
  for (const helper of ['Following helper', 'Owned helper']) {
    await expect(row(page, project.name, helper)).toBeVisible();
  }
  await expect(conversation(page).getByText('Both started.')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: /^Start a new thread in project / })).toHaveCount(0);
  expect(await modeOf('Following helper')).toBe('yolo');
  // The owner sets one helper's mode themselves: Safe, then Allow all again.
  const owned = ((await uam.api('GET', '/api/sessions')) as { id: string; name: string; project_id: string }[]).find(
    (s) => s.project_id === project.id && s.name === 'Owned helper',
  )!;
  await uam.api('PATCH', `/api/sessions/${owned.id}`, { mode: 'safe' });
  await uam.api('PATCH', `/api/sessions/${owned.id}`, { mode: 'yolo' });

  await pickMode(page, 'Safe');
  await expect.poll(() => modeOf('Following helper')).toBe('safe');
  expect(await modeOf('Owned helper')).toBe('yolo');
});
