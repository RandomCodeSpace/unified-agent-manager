// Settings → Access: a lost device is shut out at once, without a restart and while a Thread works.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { binary, conversation, expect, startThread, test, threadState } from './harness';
import { openSettings } from './settings-helpers';
import { ownService } from './shell-helpers';

test('signing out all other browsers and a new access token end every other browser at once; this one, its file link and its working Thread go on', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const own = await ownService(browser, uam.mock.url, workdir);
  const lost = await browser.newContext({ baseURL: own.url, viewport: { width: 390, height: 844 } });
  try {
    const tokenFile = path.join(own.root, 'config', 'web-token');
    const first = fs.readFileSync(tokenFile, 'utf8').trim();
    const signIn = (token: string) => lost.request.post('/api/login', { data: { token } }).then((r) => r.status());
    const signedOut = (p: Page) => p.getByRole('heading', { name: 'Sign in to UAM' });
    const { page } = own;
    const started = async () =>
      ((await (await own.context.request.get('/api/service')).json()) as { started_at: string }).started_at;
    const before = await started();

    model.reply('count slowly', 'one two three four five six seven eight nine ten '.repeat(12), {
      latency: 120,
      chunkSize: 4,
    });
    const thread = await startThread(page, own.project, 'count slowly');
    const id = thread.split('#task=')[1];
    await expect(conversation(page).getByText('one two three')).toBeVisible();
    // The link carries its own key: it is opened without the cookie, as from the sandboxed page.
    const link = async (from: typeof lost) =>
      (await from.request.get(`/api/sessions/${id}/files/view/README.md`, { maxRedirects: 0 })).headers()['location'];
    const open = async (location: string) => (await fetch(own.url + location)).status;
    const mine = await link(own.context);

    expect(await signIn(first)).toBe(204);
    const view = await lost.newPage();
    await view.goto(`/#task=${id}`);
    await expect(conversation(view).getByText('one two three')).toBeVisible();
    const theirs = await link(lost);
    expect(await open(theirs)).toBe(200);

    const settings = await own.context.newPage();
    await openSettings(settings, 'Access');
    const others = settings.locator('[data-setting="logout-others"]');
    await others.getByRole('button', { name: 'Sign out all others…' }).click();
    await others.getByRole('button', { name: 'Sign out others' }).click();
    await expect(others.getByText('All other browsers are signed out')).toBeVisible();
    await expect(signedOut(view)).toBeVisible();
    expect(await open(theirs)).toBe(401);
    expect(await open(mine)).toBe(200);
    await expect(threadState(page, 'Working')).toBeVisible();

    // The old token still signs in, until a new one is made.
    expect(await signIn(first)).toBe(204);
    await view.reload();
    await expect(signedOut(view)).toBeHidden();
    const access = settings.locator('[data-setting="access-token"]');
    await access.getByRole('button', { name: 'Make a new token…' }).click();
    await access.getByRole('button', { name: 'Make a new token', exact: true }).click();
    await expect(settings.getByRole('button', { name: 'Copy the new access token' })).toBeVisible();
    const token = fs.readFileSync(tokenFile, 'utf8').trim();
    expect(token).not.toBe(first);
    await expect(settings.getByText(token, { exact: true })).toBeVisible();
    await expect(signedOut(view)).toBeVisible();
    expect(await signIn(first)).toBe(401);
    expect(await open(mine)).toBe(200);
    await settings.getByRole('button', { name: 'Done' }).click();
    await expect(settings.getByText(token, { exact: true })).toHaveCount(0);

    // `uam web` on the server prints the new token, and the service was never restarted.
    const printed = execFileSync(binary(), ['web'], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: path.join(own.root, 'home'),
        UAM_CONFIG_DIR: path.join(own.root, 'config'),
        UAM_SESSION_DIR: path.join(own.root, 'run'),
        UAM_CACHE_DIR: path.join(own.root, 'cache'),
      },
    });
    expect(printed).toContain('uam web is already running');
    expect(printed).toContain(token);
    expect(await started()).toBe(before);

    // The Thread worked through both, and this browser stays signed in after a restart too.
    await expect(threadState(page, 'Finished')).toBeVisible({ timeout: 60_000 });
    await own.restart();
    await page.reload();
    await expect(conversation(page).getByText('one two three')).toBeVisible();
    expect(await open(mine)).toBe(200);
    expect(await signIn(token)).toBe(204);
  } finally {
    await lost.close();
    await own.stop();
  }
});
