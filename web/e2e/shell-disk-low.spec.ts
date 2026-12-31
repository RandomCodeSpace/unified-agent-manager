// The line over every page while a disk UAM writes to is nearly full (DiskNotice.tsx, internal/web/disk_low.go).
import type { Page } from '@playwright/test';
import { expect, openHome, test, newThread, threadList } from './harness';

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
  return { say, taken, line: page.getByRole('group', { name: 'Disk space' }) };
}

const GB = 1024 ** 3;

test('a nearly full disk is one line over every page with the way to the worktrees: closed it stays closed until it gets worse, and it goes when there is space', async ({
  page,
  project,
}) => {
  const { say, taken, line } = await disk(page);
  await openHome(page);
  await expect(threadList(page).getByText(/^Disk space low/)).toHaveCount(0);
  say({ of: 'worktrees', state: 'look', free_bytes: 1.8 * GB });
  // Home has it in the line of its title, and each other page over it.
  await expect(threadList(page).getByText(/^Disk space low: 1\.8\sGB free/)).toBeVisible();
  await expect(line).toHaveCount(0);
  await newThread(page, project);
  await expect(line).toHaveText(/^The disk of the worktrees has 1\.8\sGB left\./);
  // One 28px control, 6px above and below, and the banner's 1px bottom edge.
  const height = (await line.boundingBox())!.height;
  expect(Number.isInteger(height)).toBe(true);
  expect(height).toBeLessThanOrEqual(41);
  expect((await line.getByText(/^The disk of/).boundingBox())!.height).toBeLessThan(28);
  const colour = () => line.evaluate((el) => getComputedStyle(el).color);
  const warning = await colour();

  await line.getByRole('button', { name: 'Remove old worktrees' }).click();
  await expect(page.getByRole('button', { name: 'Projects & worktrees' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Folder for new worktrees' })).toBeVisible();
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
  await expect(line).toHaveText(/^The disk of the worktrees has 90\sMB left\./);
  expect(await colour()).not.toBe(warning);

  say();
  await expect(line).toHaveCount(0);
  say({ of: 'settings', state: 'look', free_bytes: 3 * GB });
  await expect(line.getByRole('button', { name: 'Open Health' })).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the line fits, and a finger reaches its link and its close', async ({ page }) => {
    const { say, line } = await disk(page);
    await openHome(page);
    say({ of: 'settings and worktrees', state: 'broken', free_bytes: 90 * 1024 ** 2 });
    await expect(line).toHaveText(/^The disk has 90\sMB left\./);
    // One line of text beside the link and the close.
    expect((await line.boundingBox())!.height).toBeLessThanOrEqual(48);
    const textLines = await line.getByText(/^The disk has/).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(textLines).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const boxes = [];
    for (const name of ['Remove old worktrees', 'Close']) {
      const button = line.getByRole('button', { name });
      const box = (await button.boundingBox())!;
      const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      boxes.push(box);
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
    expect(boxes[1].x).toBeGreaterThanOrEqual(boxes[0].x + boxes[0].width);
    await line.getByRole('button', { name: 'Remove old worktrees' }).tap();
    await expect(page.getByRole('heading', { name: 'Projects & worktrees' })).toBeVisible();
  });
});
