import { savedStats } from './state';
// Settings about the server itself: the Copilot CLI, the UAM version and session stats.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  binary,
  conversation,
  expect,
  startService,
  startThread,
  stopService,
  tempRoot,
  test,
  threadState,
} from './harness';
import { closeSettings, openSettings, quietBackground, settingsPage, threadId } from './settings-helpers';

type Api = { api: (method: string, route: string, body?: unknown) => Promise<unknown> };

test('the Copilot CLI row shows the installed version, then a newer release with its update, or why the check failed', async ({
  page,
  uam,
}) => {
  // A server that has just started may not know the version yet.
  let real = { installed: '' };
  await expect
    .poll(async () => {
      real = (await uam.api('GET', '/api/providers/copilot/cli')) as { installed: string };
      return real.installed;
    })
    .toMatch(/^\d+\.\d+\.\d+/);
  await openSettings(page, 'Accounts');
  const card = page.locator('[data-setting="copilot-cli"]');
  const again = page.getByRole('region', { name: 'Accounts' }).getByRole('button', { name: 'Check again' });
  await expect(card.getByText(`Copilot CLI ${real.installed}`)).toBeVisible();
  await expect(again).toBeEnabled();

  // What the release check answers depends on the network: the next two reads are answered here.
  const checked_at = new Date().toISOString();
  let cli: Record<string, unknown> = {
    installed: real.installed,
    latest: '9.9.9',
    update_available: true,
    state: 'idle',
    checked_at,
  };
  await page.route(/\/api\/providers\/copilot\/cli(\?|$)/, (route) => route.fulfill({ json: cli }));
  await again.click();
  await expect(card.getByRole('status').first()).toHaveText(/^9\.9\.9 available, checked /);
  await expect(card.getByText(`Copilot CLI ${real.installed}`)).toBeVisible();
  await expect(card.getByRole('button', { name: 'Update to 9.9.9' })).toBeVisible();

  cli = {
    installed: real.installed,
    latest: real.installed,
    update_available: false,
    state: 'idle',
    checked_at,
    check_error: 'the registry answered 503 Service Unavailable',
  };
  await again.click();
  await expect(
    card.getByText('Could not check for a newer release: the registry answered 503 Service Unavailable', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: /^Update to/ })).toHaveCount(0);
  await expect(card.getByRole('alert')).toHaveCount(0);
});

test('UAM shows the running version; an installed binary that cannot be read gives the reason and no Restart; another version installed there is named, and Restart runs it in place', async ({
  browser,
}) => {
  // A service of the test's own, started from a copy of the binary so the copy can be replaced, on a port it gets
  // again after its restart.
  const root = tempRoot('bin');
  const bin = path.join(root, 'uam');
  fs.copyFileSync(binary(), bin);
  fs.chmodSync(bin, 0o755);
  const running = execFileSync(bin, ['version'], { encoding: 'utf8' }).trim();
  // Installs a program at the binary's path the way an installer does: a new file renamed over it.
  const install = (script: string) => {
    fs.writeFileSync(`${bin}.new`, script, { mode: 0o755 });
    fs.renameSync(`${bin}.new`, bin);
  };
  const port = await new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
  const { proc, url } = await startService(bin, root, `127.0.0.1:${port}`);
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 } });
  try {
    const token = fs.readFileSync(path.join(root, 'config', 'web-token'), 'utf8').trim();
    expect((await context.request.post(`${url}/api/login`, { data: { token } })).status()).toBe(204);
    const page = await context.newPage();
    const row = settingsPage(page, 'Health');
    // The open sidebar, or its rail while there is no Thread.
    const gear = page
      .getByRole('region', { name: 'Threads' })
      .or(page.getByRole('navigation', { name: 'Sidebar' }))
      .getByRole('button', { name: 'Settings', exact: true });
    // The service looks at the file when Settings reads the status, at most every 5 s, and runs its `version`.
    const status = async () =>
      (await context.request.get(`${url}/api/service`)).json() as Promise<{
        installed: string;
        restart: string;
        error?: string;
      }>;

    await openSettings(page, 'Health');
    const card = page.getByRole('list', { name: 'UAM' });
    const runs = card.getByRole('heading', { name: `UAM ${running} is running` });
    await expect(runs).toBeVisible();
    await expect(card.getByRole('button', { name: 'Restart UAM' })).toBeVisible();
    await expect(card.getByText(/is installed/)).toHaveCount(0);
    await expect(row).not.toHaveAccessibleName(/Restart/);

    install('#!/bin/sh\nexit 3\n');
    await expect.poll(async () => (await status()).error).toBeTruthy();
    await page.reload();
    await openSettings(page, 'Health');
    await expect(card.getByText(/^Could not read the installed UAM: /)).toBeVisible();
    await expect(card.getByRole('button', { name: /Restart/ })).toHaveCount(0);
    await expect(card.getByText(/is installed/)).toHaveCount(0);
    await expect(runs).toBeVisible();

    // The other version: it reports its own version and is otherwise the same program.
    fs.copyFileSync(binary(), `${bin}.next`);
    fs.chmodSync(`${bin}.next`, 0o755);
    install(`#!/bin/sh\nif [ "$1" = version ]; then echo v9.9.9-pack; exit 0; fi\nexec "${bin}.next" "$@"\n`);
    await expect.poll(async () => (await status()).installed).toBe('v9.9.9-pack');
    await page.reload();
    await openSettings(page, 'Health');
    await expect(card.getByText('UAM v9.9.9-pack is installed. A restart runs it.')).toBeVisible();
    await expect(runs).toBeVisible();
    await closeSettings(page);
    await expect(gear).toHaveAccessibleDescription(/UAM v9\.9\.9-pack installed; restart to run it/);
    await openSettings(page, 'Health');
    expect(await status()).toMatchObject({ running, installed: 'v9.9.9-pack', restart: 'available' });

    // No Thread works or waits, so Restart runs the installed file at once, in the same process.
    await card.getByRole('button', { name: 'Restart onto v9.9.9-pack' }).click();
    const log = () => fs.readFileSync(path.join(root, 'cache', 'uam.log'), 'utf8');
    await expect.poll(log).toContain('uam web restarting');
    await expect
      .poll(async () => (await context.request.get(`${url}/api/service`).catch(() => null))?.status() ?? 0, {
        timeout: 30_000,
      })
      .toBe(200);
    expect(proc.exitCode).toBeNull();
    // The page is still signed in and reads the restarted service: it runs what is installed, with Restart UAM ready.
    await page.reload();
    await openSettings(page, 'Health');
    await expect(runs).toBeVisible();
    await expect(card.getByRole('button', { name: 'Restart UAM' })).toBeVisible();
    await expect(card.getByText(/is installed/)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Sign in to UAM' })).toBeHidden();
    expect((await status()).restart).toBe('none');
  } finally {
    await context.close();
    await stopService(proc);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test.describe('session stats', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  // The prompt count of a scan asked for now: the page itself is served the last scan for an hour.
  const prompts = async (uam: Api) => {
    type Stats = { stats: { key: string; value: string }[]; scanning: boolean };
    let stats = (await uam.api('GET', '/api/session-stats?scan=1')) as Stats;
    while (stats.scanning) {
      await new Promise((r) => setTimeout(r, 100));
      stats = (await uam.api('GET', '/api/session-stats')) as Stats;
    }
    return Number(stats.stats.find((s) => s.key === 'work.prompts')!.value);
  };

  test('Session stats counts the journals by group, writes the counts to its file, counts again on Scan again and copies the lines', async ({
    page,
    uam,
    project,
    model,
  }) => {
    const quiet = await quietBackground(uam);
    try {
      model.reply('first counted prompt', 'Counted once.');
      model.reply('second counted prompt', 'Counted twice.');
      const before = await prompts(uam);
      await startThread(page, project, 'first counted prompt');
      await expect(conversation(page).getByText('Counted once.')).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
      const thread = threadId(page);
      await expect.poll(() => prompts(uam)).toBe(before + 1);

      await openSettings(page, 'Session stats');
      const section = page.getByRole('region', { name: 'Session stats', exact: true });
      const config = path.join(uam.home, '..', 'config');
      await expect(section.getByText(path.resolve(config, 'uam.db'))).toBeVisible();
      await section.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'Every counter' }).click();
      // One section per key prefix; a count is the value beside its name.
      for (const group of [
        'sessions',
        'work',
        'friction',
        'approvals',
        'turns',
        'tokens',
        'prefix',
        'actions',
        'config',
      ])
        await expect(section.getByRole('region', { name: group, exact: true })).toBeAttached();
      // The groups stand in columns of the page, which scrolls only down.
      expect(
        await section
          .getByRole('region', { name: 'sessions', exact: true })
          .locator('xpath=..')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && Number(getComputedStyle(el).columnCount) !== 1),
      ).toBe(true);
      const counted = section
        .getByRole('region', { name: 'work', exact: true })
        .getByText('prompts', { exact: true })
        .locator('xpath=following-sibling::*[1]');
      await expect(counted).toHaveText(String(before + 1));
      expect(savedStats(config)).toContain(`\nwork.prompts=${before + 1}\n`);

      // Another prompt is counted, and the stored scan moves on, but the page shows it only once it scans again.
      await uam.api('POST', `/api/sessions/${thread}/prompt`, {
        text: 'second counted prompt',
        request_id: crypto.randomUUID(),
      });
      await expect.poll(() => prompts(uam)).toBe(before + 2);
      await expect(counted).toHaveText(String(before + 1));
      await section.getByRole('button', { name: 'Scan again' }).click();
      await expect(counted).toHaveText(String(before + 2));
      expect(savedStats(config)).toContain(`\nwork.prompts=${before + 2}\n`);

      await section.getByRole('button', { name: 'Copy', exact: true }).click();
      await expect(section.getByRole('button', { name: 'Copied' })).toBeVisible();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toMatch(/^scan\.at=\d{4}-\d{2}-\d{2}T/);
      expect(copied).toContain(`\nwork.prompts=${before + 2}\n`);
      expect(copied).toContain('\nsessions.total=');
    } finally {
      await quiet();
    }
  });
});
