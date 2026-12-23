// A Copilot CLI that answers too late, as on a busy machine: UAM starts, says what it waits for, and goes on by itself.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  binary,
  conversation,
  expect,
  MOCK_MODEL,
  newThread,
  openHome,
  startService,
  stopService,
  test,
  threadState,
  type Project,
} from './harness';

test('while Copilot is slow to start the page says so and keeps a typed message, and then turns good by itself', async ({
  browser,
  uam,
  model,
  workdir,
}) => {
  // Its own service, whose PATH starts with a copilot that does not answer while the file is there.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uam-e2e-slow-'));
  const bin = path.join(root, 'bin');
  const slow = path.join(root, 'slow');
  fs.mkdirSync(bin);
  fs.writeFileSync(slow, '');
  const real = execFileSync('sh', ['-c', 'command -v copilot'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(
    path.join(bin, 'copilot'),
    `#!/bin/sh\nif [ -e '${slow}' ]; then exec sleep 60; fi\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  model.reply('typed while it was slow', 'Answered at last.');
  const { proc, url } = await startService(binary(), root, '127.0.0.1:0', {
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  });
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 } });
  try {
    const token = fs.readFileSync(path.join(root, 'config', 'web-token'), 'utf8').trim();
    expect((await context.request.post('/api/login', { data: { token } })).status()).toBe(204);
    const custom = {
      name: MOCK_MODEL.name,
      display_name: MOCK_MODEL.displayName,
      base_url: `${uam.mock.url}/v1`,
      model_id: MOCK_MODEL.modelId,
      api_key: 'mock-key',
      api_key_env: '',
    };
    expect((await context.request.patch('/api/settings', { data: { custom_models: [custom] } })).ok()).toBe(true);
    const added = await context.request.post('/api/projects', { data: { dir: workdir } });
    const project = (await added.json()) as Project;

    const page = await context.newPage();
    await openHome(page);
    const waits = page.getByRole('status').filter({ hasText: 'Copilot is slow to start. UAM tries again.' });
    await expect(waits).toBeVisible();
    await newThread(page, project);
    const box = page.getByRole('textbox', { name: 'Message' });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await box.fill('typed while it was slow');
    await send.click();
    await expect(page.getByRole('alert')).toContainText(
      'Copilot is slow to start. UAM tries again. Your message stays',
    );
    await expect(box).toHaveValue('typed while it was slow');

    fs.rmSync(slow);
    // No reload: the page follows the service.
    await expect(waits).toHaveCount(0, { timeout: 90_000 });
    await expect(page.getByRole('button', { name: `Model: ${MOCK_MODEL.displayName}` })).toBeVisible();
    await expect(box).toHaveValue('typed while it was slow');
    await send.click();
    await expect(conversation(page).getByText('Answered at last.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
  } finally {
    await context.close();
    await stopService(proc);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
