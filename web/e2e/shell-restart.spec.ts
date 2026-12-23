import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, newThread, openHome, send, test, threadState, rowName } from './harness';
import { pickMode } from './activity-helpers';
import { ownService } from './shell-helpers';

const LOST = 'Connection lost, reconnecting. Work continues on the server.';

test('a service restart reconnects the open page and resends nothing', async ({ browser, uam, workdir, model }) => {
  model.reply('ping before restart', 'pong before restart');
  model.reply('again after restart', 'ok after restart');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    await openHome(page);
    await newThread(page, own.project);
    await send(page, 'ping before restart');
    await expect(conversation(page).getByText('pong before restart')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const url = page.url();
    const served = model.served().length;

    const status = page.getByRole('status').filter({ hasText: LOST });
    const restarted = own.restart();
    await expect(status).toBeAttached();
    await restarted;
    await expect(status).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByRole('status').filter({ hasText: /^Connected$/ })).toBeAttached();

    await expect(page).toHaveURL(url);
    await expect(page.getByRole('heading', { name: 'Sign in to UAM' })).toBeHidden();
    await expect(conversation(page).getByText('ping before restart')).toBeVisible();
    await expect(conversation(page).getByText('pong before restart')).toBeVisible();
    expect(model.served()).toHaveLength(served);

    await send(page, 'again after restart');
    await expect(conversation(page).getByText('ok after restart')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
  } finally {
    await own.stop();
  }
});

test('a turn in Allow all goes on by itself after the service restarts, its message is not sent again, and the queued ones follow it', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  model.reply('slow work in allow all', Array.from({ length: 60 }, (_, i) => `slow line ${i + 1}`).join('\n\n'), {
    latency: 250,
    chunkSize: 4,
  });
  model.reply('UAM restarted during your last turn', 'Went on after the restart.');
  model.reply('queued one', 'Reply to queued one.');
  model.reply('queued two', 'Reply to queued two.');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    await openHome(page);
    await newThread(page, own.project);
    await pickMode(page, 'Allow all');
    await send(page, 'slow work in allow all');
    await expect(conversation(page).getByText('slow line 1', { exact: true })).toBeVisible();
    const box = page.getByRole('textbox', { name: 'Message' });
    for (const q of ['queued one', 'queued two']) {
      await box.fill(q);
      await box.press('Control+Enter');
      await expect(box).toHaveValue('');
    }
    await expect(page.getByRole('button', { name: '2 waiting' })).toBeVisible();

    await own.restart();
    await expect(conversation(page).getByText('Went on after the restart.')).toBeVisible({ timeout: 30_000 });
    await expect(conversation(page).getByText('Reply to queued two.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(model.served().map((s) => s.fixture)).toEqual([
      'reply slow work in allow all',
      'reply UAM restarted during your last turn',
      'reply queued one',
      'reply queued two',
    ]);
  } finally {
    await own.stop();
  }
});

test('a turn running when the service restarts reads Interrupted and is not resent', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  // Streamed in full, the reply would take about a minute.
  model.reply('slow turn cut by restart', Array.from({ length: 60 }, (_, i) => `cut line ${i + 1}`).join('\n\n'), {
    latency: 250,
    chunkSize: 4,
  });
  model.reply('continue after the interruption', 'Done after the interruption.');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    await openHome(page);
    await newThread(page, own.project);
    await send(page, 'slow turn cut by restart');
    await expect(conversation(page).getByText('cut line 1', { exact: true })).toBeVisible();
    const row = page
      .getByRole('list', { name: 'Unsettled threads' })
      .getByRole('button', { name: rowName({ project: own.project.name, state: 'Working' }) });
    await expect(row).toBeVisible();

    await own.restart();
    await expect(threadState(page, 'Interrupted')).toBeVisible({ timeout: 30_000 });
    await expect(
      page
        .getByRole('list', { name: 'Unsettled threads' })
        .getByRole('button', { name: rowName({ project: own.project.name, state: 'Interrupted' }) }),
    ).toBeVisible();
    expect(model.served().filter((s) => s.fixture === 'reply slow turn cut by restart')).toHaveLength(1);

    await send(page, 'continue after the interruption');
    await expect(conversation(page).getByText('Done after the interruption.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(model.served().filter((s) => s.fixture === 'reply slow turn cut by restart')).toHaveLength(1);
  } finally {
    await own.stop();
  }
});

test('a routine of a newer version is told once and stays saved unchanged', async ({ browser, uam, workdir }) => {
  const own = await ownService(browser, uam.mock.url, workdir);
  const file = path.join(own.root, 'config', 'sessions.json');
  const newer = (id: string) => ({
    id,
    project_id: own.project.id,
    name: 'On a new tag',
    prompt: 'Write the release notes',
    provider: 'copilot',
    model: '',
    schedule: { kind: 'tag_pushed', pattern: 'v*' },
    enabled: true,
    mode: 'safe',
    max_runs_per_day: 1,
    max_minutes: 30,
    created_at: '2026-12-01T00:00:00Z',
  });
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')) as { web_routines?: Record<string, unknown> };
  try {
    const { page } = own;
    await own.restart(() => fs.writeFileSync(file, JSON.stringify({ ...saved(), web_routines: { r9: newer('r9') } })));
    await page.goto('/');
    const notice = page.getByRole('status').filter({ hasText: 'cannot use 1 routine' });
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    // Once the first data says there are no Threads, the sidebar is closed to its rail.
    await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible();
    await expect(notice).toHaveCount(0);

    // A save of anything else writes the routine back as it was.
    const res = await own.context.request.patch(`${own.url}/api/settings`, { data: { thread_messages: true } });
    expect(res.ok()).toBe(true);
    expect(saved().web_routines).toEqual({ r9: newer('r9') });
  } finally {
    await own.stop();
  }
});
