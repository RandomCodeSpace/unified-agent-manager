// The work column at the right of the conversation (docs/guide/conversation.md, "Work column").
import path from 'node:path';
import { conversation, expect, send, startThread, test, threadState } from './harness';
import { yolo } from './transcript-helpers';

test('the work column comes with the first change; its header button closes it for this browser, and the count line brings it back', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  model.reply('only talk', 'Nothing to change.');
  model.toolRound(
    'write the notes',
    [
      { id: 'call_a', name: 'create', arguments: { path: path.join(workdir, 'a.txt'), file_text: 'a\n' } },
      { id: 'call_b', name: 'create', arguments: { path: path.join(workdir, 'b.txt'), file_text: 'b\nb\n' } },
    ],
    'Wrote both notes.',
  );
  const column = page.getByRole('complementary', { name: 'Work' });
  const count = page.getByRole('button', { name: 'Changes, +3, 2 files. Show them' });
  const toggle = page.getByRole('button', { name: 'Work column' });
  const conv = conversation(page);
  const widthOf = async () => Math.round((await conv.boundingBox())!.width);

  // Words alone: the conversation has the whole pane, and nothing offers an empty column.
  await startThread(page, project, 'only talk');
  await yolo(page, uam.api);
  await expect(conv.getByText('Nothing to change.')).toBeVisible();
  await expect(column).toHaveCount(0);
  const whole = await widthOf();

  await send(page, 'write the notes');
  await expect(conv.getByText('Wrote both notes.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const changes = column.getByRole('region', { name: 'Changes' });
  await expect(changes.getByRole('listitem')).toHaveText(['a.txt+1', 'b.txt+2']);
  await expect(count).toHaveCount(0);
  await expect.poll(widthOf).toBeLessThan(whole);

  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(column).toBeHidden();
  await expect(count).toBeVisible();
  await expect.poll(widthOf).toBe(whole);
  // The browser keeps the choice.
  await page.reload();
  await expect(count).toBeVisible();
  await expect(column).toBeHidden();

  await count.click();
  await expect(changes).toBeVisible();
  await expect(count).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  // A file opens its change in the column's place; closing it brings the column back.
  await changes.getByRole('button', { name: /^b\.txt/ }).click();
  const panel = page.getByRole('complementary', { name: 'Changes', exact: true });
  await expect(panel.getByRole('region', { name: 'b.txt', exact: true })).toBeVisible();
  await expect(conv.getByText('Wrote both notes.')).toBeVisible();
  await page.getByRole('button', { name: 'Close changes' }).click();
  await expect(panel).toHaveCount(0);
  await expect(changes).toBeVisible();

  // On a narrow window the column is a sheet, which gives way to what a row opens.
  await page.setViewportSize({ width: 390, height: 844 });
  await count.click();
  const sheet = page.getByRole('dialog', { name: 'Work' });
  await sheet.getByRole('button', { name: /^b\.txt/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Changes', exact: true })).toBeVisible();
});
