// The line above the message field while a disk UAM writes to is nearly full (lib/usePageLines.ts, internal/web/disk_low.go).
import type { Page } from '@playwright/test';
import { expect, newThread, openHome, test } from './harness';
import { settingsPage } from './settings-helpers';

type DiskLow = { of: string; state: 'look' | 'broken'; free_bytes: number };

/**
 * The host's disk has space: the page's stream passes, and `say` adds the frame the service sends when the space
 * changed. The snapshot after a reload has what was said last.
 */
async function disk(page: Page) {
  let last: DiskLow | undefined;
  let send = (_text: string) => {};
  const frame = (seq: number) => `event: disk_status\ndata: ${JSON.stringify({ seq, disk_low: last })}\n\n`;
  let seq = 0;
  await page.routeWebSocket(/\/api\/events\/socket/, (ws) => {
    const server = ws.connectToServer();
    send = (text) => ws.send(text);
    server.onMessage((m) => {
      // In the snapshot itself, as the service does: in a frame after it, a page that draws in between sees space.
      const text = String(m);
      ws.send(last ? text.replace(/(event: snapshot\ndata: \{)/, `$1"disk_low":${JSON.stringify(last)},`) : m);
      const found = /"seq":(\d+)/.exec(text);
      if (found) seq = Math.max(seq, Number(found[1]));
    });
    ws.onMessage((m) => server.send(m));
  });
  const say = (low?: DiskLow) => {
    last = low;
    send(frame(seq + 1));
  };
  /** Waits until the page has taken every frame so far: it shows a save error sent after them, and drops it again. */
  const taken = async () => {
    const strip = page.getByText('Threads could not be saved: probe');
    const saved = (error?: string) =>
      send(`event: save_status\ndata: ${JSON.stringify({ seq: seq + 1, save_error: error })}\n\n`);
    // Again when the first came before the page's snapshot, which replaces it.
    await expect(async () => {
      saved('probe');
      await expect(strip).toBeVisible({ timeout: 1000 });
    }).toPass();
    saved();
    await expect(strip).toHaveCount(0);
  };
  return { say, taken, line: page.getByRole('group', { name: /^Disk (space low|almost full):$/ }) };
}

const GB = 1024 ** 3;

test('a nearly full disk is one line above the message field with the way to the worktrees, and one in the head of Home: closed it stays closed until it gets worse, and it goes when there is space', async ({
  page,
  project,
}) => {
  const { say, taken, line } = await disk(page);
  await openHome(page);
  await newThread(page, project);
  await expect(line).toHaveCount(0);
  say({ of: 'worktrees', state: 'look', free_bytes: 1.8 * GB });
  await expect(line).toHaveText(/^Disk space low:\s*1\.8\sGB free\. New worktrees need space\./);
  // One line, between the conversation and the message field.
  const box = (await line.boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(36);
  const field = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(field.y);
  const colour = () => line.evaluate((el) => getComputedStyle(el).backgroundColor);
  const warning = await colour();

  await line.getByRole('button', { name: 'Remove old worktrees' }).click();
  await expect(settingsPage(page, 'Projects and worktrees')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Folder for new worktrees')).toBeVisible();
  await page.keyboard.press('Escape');

  await line.getByRole('button', { name: 'Close' }).click();
  await expect(line).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: /^Connected$/ })).toBeAttached();
  await taken();
  await expect(line).toHaveCount(0);
  say({ of: 'worktrees', state: 'look', free_bytes: 1.1 * GB });
  await taken();
  await expect(line).toHaveCount(0);
  say({ of: 'worktrees', state: 'broken', free_bytes: 90 * 1024 ** 2 });
  await expect(line).toHaveText(/^Disk almost full:\s*90\sMB free\. New worktrees need space\./);
  expect(await colour()).not.toBe(warning);

  say();
  await expect(line).toHaveCount(0);
  say({ of: 'settings', state: 'look', free_bytes: 3 * GB });
  await expect(line.getByRole('button', { name: 'Open Health' })).toBeVisible();
  await openHome(page);
  const home = page.getByRole('region', { name: 'Home' });
  await expect(home.getByRole('status').filter({ hasText: /Disk space low: 3(\.0)?\sGB free\./ })).toBeVisible();
  await expect(home.getByRole('button', { name: 'Open Health' })).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the line fits, and a finger reaches its button and its close', async ({ page, project }) => {
    const { say, line } = await disk(page);
    await openHome(page);
    await page.getByRole('button', { name: 'Show sidebar' }).click();
    await newThread(page, project);
    say({ of: 'settings and worktrees', state: 'broken', free_bytes: 90 * 1024 ** 2 });
    await expect(line).toHaveText(/^Disk almost full:\s*90\sMB free\. New worktrees need space\./);
    // Two lines of text, and the button under them.
    expect((await line.boundingBox())!.height).toBeLessThanOrEqual(96);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const name of ['Remove old worktrees', 'Close']) {
      const button = line.getByRole('button', { name });
      const box = (await button.boundingBox())!;
      const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      // 44 px high for a finger, the button itself being lower: a touch 21 px over or under its middle is still its own.
      for (const dy of [-21, 21])
        expect(
          await button.evaluate((el, at) => el.contains(document.elementFromPoint(at.x, at.y)), {
            x: middle.x,
            y: middle.y + dy,
          }),
          `${name} ${dy}`,
        ).toBe(true);
    }
    await line.getByRole('button', { name: 'Remove old worktrees' }).tap();
    await expect(page.getByRole('heading', { name: 'Projects and worktrees' })).toBeVisible();
  });
});
