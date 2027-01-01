// What the composer holds before it is sent: drafts and attached files.
/* global ClipboardEvent, DataTransfer -- page.evaluate callbacks run in the browser */
import type { Route } from '@playwright/test';
import { attach, uploadsDone, PNG, sidebarRow as row, useVisionMock } from './composer-helpers';
import { conversation, expect, lastUserText, newThread, send, startThread, test, threadState } from './harness';

test("a Thread's unsent draft and its attached file survive a switch to another Thread and a reload", async ({
  page,
  project,
  model,
}) => {
  model.reply('draft thread A', 'Reply in A.').title('draft thread A', 'Draft A');
  model.reply('draft thread B', 'Reply in B.').title('draft thread B', 'Draft B');
  await startThread(page, project, 'draft thread A');
  await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
  const a = page.url();
  await newThread(page, project);
  await send(page, 'draft thread B');
  await expect(conversation(page).getByText('Reply in B.')).toBeVisible();
  await expect(row(page, 'Draft A')).toBeVisible();

  await row(page, 'Draft A').click();
  await expect(page).toHaveURL(a);
  // Thread A must be open before typing: until it is, the box still belongs to Thread B.
  await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('half a thought');
  await attach(page, [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('some notes\n') }]);
  const chip = page.getByRole('button', { name: 'Remove notes.txt' });
  await expect(chip).toBeVisible();
  // The draft is written shortly after the last change; wait until it holds the finished upload.
  const id = a.split('#task=')[1];
  await expect
    .poll(() => page.evaluate((k) => localStorage.getItem(k) ?? '', `uam.draft.${id}`))
    .toMatch(/half a thought.*notes\.txt|notes\.txt.*half a thought/);

  await row(page, 'Draft B').click();
  await expect(conversation(page).getByText('Reply in B.')).toBeVisible();
  await expect(box).toHaveValue('');
  await expect(chip).toHaveCount(0);
  await row(page, 'Draft A').click();
  await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
  await expect(box).toHaveValue('half a thought');
  await expect(chip).toBeVisible();

  await page.reload();
  await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
  await expect(box).toHaveValue('half a thought');
  await expect(chip).toBeVisible();
  expect(
    model
      .served()
      .map((s) => s.fixture)
      .filter((f) => f.startsWith('reply')),
  ).toEqual(['reply draft thread A', 'reply draft thread B']);
});

test('a file that is not uploaded yet stays through a switch to another Thread, and its upload goes on', async ({
  page,
  project,
  model,
}) => {
  model.reply('open the first', 'First is open.').title('open the first', 'Slow upload');
  model.reply('read the notes', 'Notes read.');
  model.reply('read the paste', 'Paste read.');
  await startThread(page, project, 'open the first');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(row(page, 'Slow upload')).toBeVisible();

  // The service gets the file only when the case lets it.
  const uploads: Route[] = [];
  await page.route(/\/api\/sessions\/[^/]+\/attachments\?/, (route) => void uploads.push(route));
  await attach(page, [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('some notes\n') }]);
  const box = page.getByRole('textbox', { name: 'Message' });
  const uploading = page.getByText(/^Uploading…/);
  await box.fill('read the notes');
  await expect(uploading).toBeVisible();
  await expect.poll(() => uploads.length).toBe(1);

  // A long paste in a new Thread becomes a file, which only the page has until the first message goes.
  await newThread(page, project);
  await box.fill('read the paste');
  await box.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, 'a pasted line\n'.repeat(1000));
  const pasted = page.getByRole('button', { name: 'Remove pasted-text.txt' });
  await expect(pasted).toBeVisible();

  await row(page, 'Slow upload').click();
  await expect(box).toHaveValue('read the notes');
  await expect(uploading).toBeVisible();
  // Its draft came where the pointer pressed last, and takes no click for a moment while that one rests (lib/pressGuard).
  await page.mouse.move(0, 0);
  await row(page, 'read the paste').click();
  await expect(box).toHaveValue('read the paste');
  await expect(pasted).toBeVisible();
  // The upload ends while its Thread is not on screen.
  const stored = page.waitForResponse(/\/attachments\?/);
  await uploads[0].continue();
  expect((await stored).ok()).toBe(true);
  await page.unroute(/\/api\/sessions\/[^/]+\/attachments\?/);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation(page).getByText('Paste read.')).toBeVisible();

  await row(page, 'Slow upload').click();
  await expect(box).toHaveValue('read the notes');
  await expect(page.getByRole('button', { name: 'Remove notes.txt' })).toBeVisible();
  await uploadsDone(page);
  await box.press('Enter');
  await expect(conversation(page).getByText('Notes read.')).toBeVisible();
  const said = (fixture: string) => JSON.stringify(model.served().find((s) => s.fixture === fixture)!.request.messages);
  expect(said('reply read the paste')).toContain('pasted-text.txt');
  expect(said('reply read the notes')).toContain('notes.txt');
});

test('attached files go with the message; the transcript shows the image and the file, also after a reload', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await useVisionMock(uam);
  try {
    model.reply('first look', 'Ready.');
    model.reply('see attached', 'Got them.');
    await startThread(page, project, 'first look');
    await expect(threadState(page, 'Finished')).toBeVisible();

    await attach(page, [
      { name: 'shot.png', mimeType: 'image/png', buffer: PNG },
      { name: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('log line alpha\nlog line beta\n') },
    ]);
    await expect(page.getByRole('button', { name: 'Remove shot.png' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove log.txt' })).toBeVisible();
    const box = page.getByRole('textbox', { name: 'Message' });
    await box.fill('see attached');
    await uploadsDone(page);
    await box.press('Enter');
    await expect(conversation(page).getByText('Got them.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove shot.png' })).toHaveCount(0);

    const req = model.served().find((s) => s.fixture === 'reply see attached')!.request;
    const user = [...req.messages].reverse().find((m) => m.role === 'user')!;
    expect(JSON.stringify(user.content)).toContain('image_url');
    expect(JSON.stringify(req.messages)).toContain('log.txt');
    expect(lastUserText(req)).toContain('see attached');

    const conv = conversation(page);
    const thumb = conv.getByRole('img', { name: 'shot.png' });
    await expect(thumb).toBeVisible();
    await expect(conv.getByText('log.txt')).toBeVisible();
    await conv.getByRole('button', { name: 'shot.png' }).click();
    const viewer = page.getByRole('dialog');
    await expect(viewer.getByRole('group', { name: 'shot.png' }).locator('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();

    await page.reload();
    await expect(thumb).toBeVisible();
    await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2);
    await expect(conv.getByText('log.txt')).toBeVisible();
  } finally {
    await restore();
  }
});

test('Discard takes the draft of a new thread out of the list, and Undo brings it back', async ({ page, project }) => {
  await page.goto('/');
  await newThread(page, project);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('write the notes of the release');
  await page.getByRole('button', { name: 'Home', exact: true }).first().click();
  const draft = row(page, 'write the notes of the release');
  await expect(draft).toBeVisible();
  await draft.hover();
  await page.getByRole('button', { name: /^Discard draft/ }).click();
  await page.getByRole('button', { name: /^Undo/ }).click();
  await draft.click();
  await expect(box).toHaveValue('write the notes of the release');
});
