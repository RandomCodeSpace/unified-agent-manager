// Edit on the owner's own message, and a waiting message reworded where it waits (docs/guide/conversation.md, "Edit and resend").
import fs from 'node:fs';
import path from 'node:path';
import { ownForm, pressForm, sendBy } from './composer-helpers';
import { conversation, expect, send, startThread, test, threadState, request } from './harness';
import { lines, perLine } from './transcript-helpers';
import { capturedTurn, startYoloThread } from './workspace-helpers';

test("Edit stays on the owner's message: dimmed with its reason while a request waits, a turn runs or messages wait, and a waiting message is reworded where it waits", async ({
  page,
  project,
  model,
  workdir,
}) => {
  // The first turn waits on the permission card of a file write, for as long as the case needs.
  model.on({ toolCallId: 'call_hold' }, { content: 'Held turn done.' }, {}, 'after call_hold');
  model.on(
    { userMessage: 'hold this turn open' },
    {
      toolCalls: [
        {
          id: 'call_hold',
          name: 'create',
          arguments: JSON.stringify({ path: path.join(workdir, 'held.txt'), file_text: 'held\n' }),
        },
      ],
    },
    {},
    'holds the turn',
  );
  model.reply('queued note, reworded', 'Reworded note answered.');
  model.reply('stream slowly', lines(40), perLine(250));
  await startThread(page, project, 'hold this turn open');
  const conv = conversation(page);
  const allow = request(page, 'Write a file').getByRole('button', { name: 'Allow once' });
  await expect(allow).toBeVisible();
  const original = conv.getByRole('article', { name: 'Your message' }).filter({ hasText: 'hold this turn open' });
  const edit = original.getByRole('button', { name: 'Edit message' });
  const form = ownForm(page, 'Edit');

  // A request waits: Edit is there, dimmed, and its tip says why. Pressing it starts nothing.
  await original.hover();
  await expect(edit).toHaveAccessibleDescription('Answer the waiting request first.');
  await expect(edit).toHaveAttribute('aria-disabled', 'true');
  await expect(edit).toHaveAttribute('title', /Answer the waiting request first\.$/);
  await edit.click({ force: true });
  await expect(form).toHaveCount(0);

  // A message sent for after this turn can still be reworded where it waits.
  await page.getByRole('textbox', { name: 'Message' }).fill('queued note');
  await sendBy(page, 'After this turn');
  await page.getByRole('button', { name: '1 waiting' }).click();
  await page.getByRole('button', { name: 'Edit waiting message: queued note' }).click();
  const waiting = page.getByRole('textbox', { name: 'Edit waiting message' });
  await expect(waiting).toHaveValue('queued note');
  await waiting.fill('queued note, reworded');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit waiting message: queued note, reworded' })).toBeVisible();

  // Stopped with a message still waiting: Edit names the queue.
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await original.hover();
  await expect(edit).toHaveAccessibleDescription('Edit when the waiting messages are sent, or clear them.');
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(conv.getByText('Reworded note answered.')).toBeVisible();
  await expect(conv.getByText('queued note, reworded', { exact: true })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(model.served().map((s) => s.fixture)).toContain('reply queued note, reworded');

  // A turn runs: Edit names the turn.
  await send(page, 'stream slowly');
  await expect(threadState(page, 'Working')).toBeVisible();
  await original.hover();
  await expect(edit).toHaveAccessibleDescription('Edit when this turn ends, or stop it.');
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();

  // Idle: Edit works on every message of the owner's, and opens the editing strip.
  const own = conv.getByRole('article', { name: 'Your message' });
  await expect(own).toHaveCount(3);
  for (const message of await own.all()) {
    await message.hover();
    await expect(message.getByRole('button', { name: 'Edit message', exact: true })).toBeEnabled();
  }
  await original.hover();
  await edit.click();
  await expect(form).toHaveAccessibleName(/^Edit: your message from /);
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('hold this turn open');
  await pressForm(form, 'Cancel');
  await expect(form).toHaveCount(0);
});

test('an edited message rewinds the conversation only, names the files that choosing files would restore, and leaves them as they are', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const readme = path.join(workdir, 'README.md');
  model.toolRound(
    'change the readme',
    [
      {
        id: 'call_edit',
        name: 'edit',
        arguments: { path: readme, old_str: '# Fixture', new_str: '# Changed fixture' },
      },
    ],
    'Readme changed.',
  );
  model.reply('change nothing instead', 'Nothing changed.');
  await startYoloThread(page, project, 'change the readme');
  const conv = conversation(page);
  await expect(conv.getByText('Readme changed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await capturedTurn(page, 0);

  await conv.getByRole('article', { name: 'Your message' }).hover();
  await conv.getByRole('button', { name: 'Edit message', exact: true }).click();
  const form = ownForm(page, 'Edit');
  await expect(form.getByRole('radio', { name: 'Conversation only' })).toBeChecked();
  const file = form.getByRole('list', { name: '1 file' }).getByRole('listitem').filter({ hasText: 'README.md' });
  await expect(file).toContainText('stays as it is');
  // Choosing files says so before anything is sent; the owner goes back to the default.
  await pressForm(form, 'Conversation and files', 'radio');
  await expect(file).toContainText('goes back');
  await expect(form.getByRole('button', { name: 'Rewind 1 message and 1 file, then send' })).toBeVisible();
  await form.getByRole('radio', { name: 'Conversation only' }).click();

  await page.getByRole('textbox', { name: 'Message' }).fill('change nothing instead');
  await pressForm(form, 'Rewind 1 message, then send');
  await expect(conv.getByText('Nothing changed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText('Readme changed.')).toHaveCount(0);
  // The file the rewound turn edited stays as that turn left it.
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Changed fixture\n');
});
