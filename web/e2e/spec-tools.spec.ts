// Spec Kit in a Thread, against the built service: a Project folder set up with
// Spec Kit 1.x is offered on a new Thread, Use Spec Kit sends the first step as
// the tool's own skill command with the owner's words, the transcript shows the
// step as its badge, and the Settings switch turns the offer off. No specify CLI
// runs: the folder holds the files Spec Kit 1.5.1 writes.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, lastUserText, newThread, openHome, send, test, threadState } from './harness';
import { openSettings, threadId } from './settings-helpers';

/** The files of a Spec Kit 1.5.1 project set up for Copilot, with its constitution filled in. */
function specKitFolder(dir: string) {
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write(
    '.specify/integrations/copilot.manifest.json',
    JSON.stringify({ integration: 'copilot', version: '1.5.1', files: {} }, null, 2),
  );
  write(
    '.github/skills/speckit-specify/SKILL.md',
    '---\nname: speckit-specify\ndescription: Create or update the feature specification from a description.\n---\n\nWrite specs/<feature>/spec.md from the description the user gives.\n',
  );
  write(
    '.specify/memory/constitution.md',
    '# Fixture Constitution\n\n## Core Principles\n\n### I. Small changes\n\nEvery change is small and tested.\n\n**Version**: 1.0.0 | **Ratified**: 2026-12-17\n',
  );
}

test('a Spec Kit Project offers its steps on a new Thread; the first step shows as its badge; the switch turns it off', async ({
  page,
  uam,
  workdir,
  project,
  model,
}) => {
  specKitFolder(workdir);
  const words = 'Add CSV export to the monthly report';
  model.reply(words, 'Spec written for the CSV export.');

  try {
    await openHome(page);
    await newThread(page, project);
    const offer = page.getByRole('group', { name: 'Spec tools' });
    await expect(offer.getByText('This Project uses Spec Kit.')).toBeVisible();
    await offer.getByRole('button', { name: 'Use Spec Kit', exact: true }).click();
    await expect(
      page.getByRole('group', { name: 'Spec steps' }).getByRole('button', { name: 'Run Specify' }),
    ).toBeVisible();

    await send(page, words);
    await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
    await expect(conversation(page).getByText('Spec written for the CSV export.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    // The bubble shows the step's badge, then the owner's words; the command stays in the badge's hover only.
    const badge = conversation(page).getByTitle('/speckit-specify', { exact: true });
    await expect(badge).toHaveText('Spec Kit·, Specify');
    await expect(conversation(page).getByText(words, { exact: true })).toBeVisible();
    await expect(conversation(page).getByText(/\/speckit-specify/)).toHaveCount(0);
    // The turn was the skill command and the words, and the Thread keeps the answer to the offer.
    const sent = model.served().map((s) => lastUserText(s.request));
    expect(sent.some((t) => t.includes(words))).toBe(true);
    const state = (await uam.api('GET', `/api/sessions/${threadId(page)}/spec`)) as {
      thread?: { mode: string; tool: string };
    };
    expect(state.thread).toMatchObject({ mode: 'accepted', tool: 'speckit' });

    await openSettings(page, 'Projects & worktrees');
    const toggle = page.getByRole('switch', { name: 'Spec Kit and OpenSpec' });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect
      .poll(async () => (await uam.api('GET', '/api/settings')) as { spec_tools?: boolean })
      .toMatchObject({
        spec_tools: false,
      });
    await openHome(page);
    await newThread(page, project);
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await expect(page.getByRole('group', { name: /^Spec (tools|steps)$/ })).toHaveCount(0);
  } finally {
    await uam.api('PATCH', '/api/settings', { spec_tools: true });
  }
});
