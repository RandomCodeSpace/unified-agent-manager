// A command that needs a token: the owner types it on the composer, the command gets it, the model does not
// (internal/web/secret_run.go). Git's own prompt is covered by TestAimockGitPasswordPrompt.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, send, startThread, test, threadState, toolResult } from './harness';
import { keepSettings } from './settings-helpers';

const VALUE = 'Fake-Token-31x';

test('the owner reads the command and types its token on the composer; the command gets it, the model sees a mask, and a decline runs nothing', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  const restore = await keepSettings(uam, ['secret_input']);
  try {
    await uam.api('PATCH', '/api/settings', { secret_input: true });
    const command = 'printf "token=%s" "$NPM_TOKEN" | tee published.txt';
    const call = (id: string, cmd: string) => ({
      id,
      name: 'uam_run_with_secret',
      arguments: { command: cmd, name: 'NPM_TOKEN', reason: 'A publish token for the demo package.' },
    });
    model.toolRound('publish it', [call('call_publish', command)], 'Published.');
    model.toolRound('publish again', [call('call_again', 'touch again.txt')], 'You declined.');
    await startThread(page, project, 'publish it');

    const value = page.getByLabel('NPM_TOKEN', { exact: true });
    await expect(value).toHaveAttribute('type', 'password');
    const form = page.locator('form').filter({ has: value });
    await expect(form.getByText(command)).toBeVisible();
    await expect(form.getByText('A publish token for the demo package.')).toBeVisible();
    // No message box to type the value into by mistake, and nothing ran yet.
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
    expect(fs.existsSync(path.join(workdir, 'published.txt'))).toBe(false);
    await value.fill(VALUE);
    await form.getByRole('button', { name: 'Run with secret' }).click();

    await expect(conversation(page).getByText('Published.', { exact: true })).toBeVisible();
    expect(fs.readFileSync(path.join(workdir, 'published.txt'), 'utf8')).toBe(`token=${VALUE}`);
    expect(toolResult(model, 'call_publish')).toContain('token=******');
    expect(JSON.stringify(model.served())).not.toContain(VALUE);
    expect(await page.content()).not.toContain(VALUE);
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');

    await send(page, 'publish again');
    await page.getByRole('button', { name: 'Decline' }).click();
    await expect(conversation(page).getByText('You declined.', { exact: true })).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(toolResult(model, 'call_again')).toContain('the owner declined to give this secret');
    expect(fs.existsSync(path.join(workdir, 'again.txt'))).toBe(false);
  } finally {
    await restore();
  }
});
