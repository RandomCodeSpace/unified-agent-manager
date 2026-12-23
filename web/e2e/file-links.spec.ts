// The file links in a reply: when they come, that they stay, and that nothing moves when they do.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, send, startThread, test, threadState } from './harness';
import { yolo } from './transcript-helpers';

test('an exact path links while the search of a name still runs; the name links in its place, also after a scroll', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'src', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(workdir, 'src', 'app.go'), 'package app\n');
  fs.writeFileSync(path.join(workdir, 'src', 'deep', 'needle.go'), 'package deep\n');
  const more = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of the report.`).join('\n\n');
  model.reply('name files', `Read \`src/app.go\` first, then \`needle.go\` last of all.\n\n${more}`);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const searches: string[] = [];
  await page.route('**/files/resolve', async (route) => {
    const body = route.request().postData() ?? '';
    if (body.includes('"search":true')) {
      searches.push(body);
      await held;
    }
    await route.continue();
  });
  await startThread(page, project, 'name files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const line = conv.locator('p', { hasText: 'last of all' });
  await line.scrollIntoViewIfNeeded();
  await expect(line.getByRole('link', { name: 'Open src/app.go' })).toBeVisible();
  await expect.poll(() => searches.length).toBe(1);
  await expect(line.getByRole('link')).toHaveCount(1);

  // Where each word of the line stands, by its own box.
  const places = () =>
    line.evaluate((el) => {
      const range = document.createRange();
      const boxes: number[] = [el.getBoundingClientRect().height];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        boxes.push(Math.round((box.left - el.getBoundingClientRect().left) * 10) / 10, Math.round(box.width * 10) / 10);
      }
      return boxes;
    });
  const before = await places();
  await conv.getByText('Paragraph 60 of the report.').scrollIntoViewIfNeeded();
  await expect(line).not.toBeInViewport();
  release();
  await expect(line.getByRole('link', { name: 'Open src/deep/needle.go' })).toHaveText('needle.go');
  await line.scrollIntoViewIfNeeded();
  expect(await places()).toEqual(before);
  expect(searches).toHaveLength(1);
});

test('a link stays a link after its file is gone, and the panel says so', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  const notes = path.join(workdir, 'docs', 'notes.txt');
  fs.mkdirSync(path.dirname(notes));
  model.toolRound(
    'write notes',
    [{ id: 'call_notes', name: 'create', arguments: { path: notes, file_text: 'one\n' } }],
    'Wrote `docs/notes.txt`.',
  );
  model.toolRound(
    'edit notes',
    [{ id: 'call_edit', name: 'edit', arguments: { path: notes, old_str: 'one', new_str: 'two' } }],
    'Edited the notes.',
  );
  await page.clock.install();
  await startThread(page, project, 'write notes');
  await yolo(page, uam.api);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const link = conv.getByRole('link', { name: 'Open docs/notes.txt' });
  await expect(link).toBeVisible();
  // Each time the mention stops being a link counts, however short.
  await conv.evaluate((el) => {
    const count = () => el.querySelectorAll('a[aria-label="Open docs/notes.txt"]').length;
    const seen = window as never as { fewestLinks: number };
    seen.fewestLinks = count();
    new MutationObserver(() => (seen.fewestLinks = Math.min(seen.fewestLinks, count()))).observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  });
  await send(page, 'edit notes');
  await expect(conv.getByText('Edited the notes.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  fs.rmSync(notes);
  // Past the time for which the page takes an answer as fresh, it asks again.
  await page.clock.fastForward('00:31');
  const asked = page.waitForResponse('**/files/resolve');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(((await (await asked).json()) as { files: { exists: boolean }[] }).files.map((f) => f.exists)).toEqual([
    false,
  ]);
  expect(await page.evaluate(() => (window as never as { fewestLinks: number }).fewestLinks)).toBe(1);
  await link.click();
  const panel = page.getByRole('complementary', { name: 'Preview notes.txt' });
  await expect(panel.getByText('This file is no longer available.')).toBeVisible();
  await expect(panel.getByRole('link')).toHaveCount(0);
});
