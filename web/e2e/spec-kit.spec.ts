// Spec Kit (spec_kit.go): UAM puts it in the thread's folder, asks for the constitution, then sends one message with
// the steps. A small stand-in for `specify` writes what the real one does as far as UAM reads it.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { pickMode } from './activity-helpers';
import {
  conversation,
  expect,
  newThread,
  openHome,
  send,
  test,
  threadState,
  toggleDetails,
  type Project,
} from './harness';
import { keepSettings } from './settings-helpers';
import { bash, chain, worktrees } from './workspace-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

const SPECIFY = `#!/bin/sh
echo "$PWD $1" >> "$HOME/specify.log"
sleep 4
mkdir -p .specify/memory .specify/templates
echo '# [PROJECT_NAME] Constitution [PRINCIPLE_1_NAME]' > .specify/memory/constitution.md
echo '# Feature Specification: [FEATURE NAME]' > .specify/templates/spec-template.md
echo '# Tasks: [FEATURE NAME]' > .specify/templates/tasks-template.md
for s in constitution specify plan tasks implement; do
  mkdir -p .github/skills/speckit-$s
  printf -- '---\nname: speckit-%s\ndescription: Spec Kit %s\n---\nDo it.\n' $s $s > .github/skills/speckit-$s/SKILL.md
done
`;

const row = (page: Page) => page.getByRole('group', { name: 'Spec Kit' });

/** The calls that write a specification and three tasks, one of them done, in `dir`. */
const writes = (dir: string, folder: string, name: string) => [
  {
    id: `call_spec_${folder}`,
    name: 'create',
    arguments: { path: path.join(dir, 'specs', folder, 'spec.md'), file_text: `# Feature Specification: ${name}\n` },
  },
  {
    id: `call_tasks_${folder}`,
    name: 'create',
    arguments: {
      path: path.join(dir, 'specs', folder, 'tasks.md'),
      file_text: '- [x] T001 Set up\n- [ ] T002 Write it\n- [ ] T003 Test it\n',
    },
  },
];

async function start(page: Page, project: Project, text: string, choice: string, worktree = false) {
  await openHome(page);
  await newThread(page, project);
  if (worktree) await page.getByRole('radio', { name: 'New worktree' }).click();
  await row(page).getByRole('button', { name: 'Use' }).click();
  await row(page).getByRole('radio', { name: choice }).click();
  await pickMode(page, 'Allow all');
  await send(page, text);
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
}

test('one message builds a feature: the constitution first, a stop after the tasks, Build it with a Stop, and a second feature in a new worktree', async ({
  page,
  uam,
  project,
  workdir,
  model,
}) => {
  const specify = path.join(uam.home, '.local/bin/specify');
  fs.mkdirSync(path.dirname(specify), { recursive: true });
  fs.writeFileSync(specify, SPECIFY, { mode: 0o700 });
  const restore = await keepSettings(uam, ['spec_kit']);
  try {
    await uam.api('PATCH', '/api/settings', { spec_kit: true });
    model.reply('Read this repository', 'The constitution has five principles.');
    chain(model, 'Export the report as CSV', [writes(workdir, '001-csv', 'CSV export')], 'This is the plan.');
    chain(model, 'Go on with analyze', [[bash('call_slow', 'sleep 90')]], 'Never reached.');
    chain(
      model,
      'now finish it',
      [[bash('call_tick', "sed -i 's/\\[ \\]/[x]/' specs/001-csv/tasks.md")]],
      'It is built.',
    );

    await start(page, project, 'Export the report as CSV', 'Stop after the tasks');
    const chat = conversation(page);
    await expect(chat.locator('[data-live-line]')).toContainText('Preparing Spec Kit');
    await expect(chat.getByText('The constitution has five principles.')).toBeVisible();
    await expect(chat.getByText('This is the plan.')).toBeVisible();
    // UAM's own prompt is in the details of the turn that it began, before the owner's.
    await toggleDetails(chat.getByRole('button', { name: /Show this turn's details$/ }).first());
    await expect(chat.getByText('asked the agent for the constitution first')).toBeVisible();
    // The message shows the owner's words; what UAM added is folded.
    await expect(chat.getByText('Export the report as CSV', { exact: true })).toBeVisible();
    await expect(chat.getByText('Spec Kit: stop after the tasks')).toBeVisible();
    await expect(chat.getByText('Then stop and tell me')).toBeHidden();
    expect(fs.readFileSync(path.join(uam.home, 'specify.log'), 'utf8')).toBe(`${workdir} init\n`);

    const block = page.getByRole('region', { name: 'Spec', exact: true });
    await expect(block).toContainText('CSV export');
    await expect(block).toContainText('1 of 3 tasks');
    await expect(block.getByRole('button')).toHaveText(['spec.md', 'tasks.md']);

    await row(page).getByRole('button', { name: 'Build it' }).click();
    await expect(chat.getByText('Go on with analyze, implement and converge')).toBeVisible();
    await expect(row(page)).toHaveCount(0);
    await expect(page.getByText('sleep 90').first()).toBeVisible();
    await page.getByRole('button', { name: /^Stop/ }).click();
    await expect(threadState(page, 'Stopped')).toBeVisible();
    await expect(row(page).getByRole('button', { name: 'Build it' })).toBeVisible();

    await send(page, 'now finish it');
    await expect(chat.getByText('It is built.')).toBeVisible();
    await expect(block).toContainText('3 of 3 tasks');
    await expect(row(page)).toHaveCount(0);

    // Spec Kit is not in Git, so the new worktree gets its own; the first feature is not this thread's.
    await start(page, project, 'Show a chart of the report', 'All steps', true);
    await expect.poll(() => worktrees(workdir).length).toBe(1);
    const tree = worktrees(workdir)[0].path;
    chain(model, 'Show a chart of the report', [writes(tree, '001-chart', 'Report chart')], 'The chart is there.');
    await expect(conversation(page).getByText('The chart is there.')).toBeVisible();
    await expect(block).toContainText('Report chart');
    await expect(conversation(page).getByText('Spec Kit: all steps')).toBeVisible();
    expect(fs.readFileSync(path.join(uam.home, 'specify.log'), 'utf8')).toBe(`${workdir} init\n${tree} init\n`);
  } finally {
    await restore();
    fs.rmSync(specify, { force: true });
    fs.rmSync(path.join(uam.home, 'specify.log'), { force: true });
  }
});
