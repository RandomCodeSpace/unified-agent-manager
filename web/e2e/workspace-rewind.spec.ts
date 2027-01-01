// Rewind to before a prompt, with the files (docs/guide/conversation.md, "Rewind to before this prompt").
import fs from 'node:fs';
import path from 'node:path';
import { ownForm, pressForm, rewindResult } from './composer-helpers';
import {
  turnsWithActions,
  openTurnMenu,
  askArgs,
  conversation,
  expect,
  send,
  startThread,
  test,
  threadState,
  liveLine,
} from './harness';
import { allowEach, capturedTurn, startYoloThread } from './workspace-helpers';

test('rewinding the last turn with its files restores the disk and shortens the conversation', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const readme = path.join(workdir, 'README.md');
  const created = path.join(workdir, 'new.txt');
  model.reply('first rewind prompt', 'First turn kept.');
  model.toolRound(
    'second rewind prompt',
    [
      {
        id: 'call_edit',
        name: 'edit',
        arguments: { path: readme, old_str: '# Fixture', new_str: '# Changed fixture' },
      },
      { id: 'call_create', name: 'create', arguments: { path: created, file_text: 'x\ny\n' } },
    ],
    'Second turn edited.',
  );
  model.reply('third rewind prompt', 'Third turn after the rewind.');
  await startThread(page, project, 'first rewind prompt');
  const conv = conversation(page);
  await expect(conv.getByText('First turn kept.')).toBeVisible();
  await send(page, 'second rewind prompt');
  await allowEach(page, 2);
  await expect(conv.getByText('Second turn edited.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Changed fixture\n');
  await capturedTurn(page, 0);

  await openTurnMenu(turnsWithActions(page).nth(1));
  await page.getByRole('menuitem', { name: 'Rewind to before this prompt…' }).click();
  // No window: the field asks, and the conversation itself shows what goes away, below a line.
  const form = ownForm(page, 'Rewind');
  await expect(form).toHaveAccessibleName('Rewind: to before “second rewind prompt”');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(conv.getByText('This message and its answer go away')).toBeVisible();
  const files = form.getByRole('list', { name: '2 files' });
  await expect(files.getByRole('listitem').filter({ hasText: 'new.txt' })).toContainText('is new and goes away');
  await expect(files.getByRole('listitem').filter({ hasText: 'README.md' })).toContainText('goes back');
  await expect(form.getByRole('radio', { name: 'Conversation and files' })).toBeChecked();
  await pressForm(form, 'Rewind 1 message and 2 files');

  await expect(rewindResult(page)).toBeVisible();
  const done = page.getByRole('list', { name: 'Files', exact: true });
  await expect(done.getByRole('listitem').filter({ hasText: 'README.md' })).toContainText('restored');
  await expect(done.getByRole('listitem').filter({ hasText: 'new.txt' })).toContainText('restored');
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Fixture\n');
  expect(fs.existsSync(created)).toBe(false);
  await page.getByRole('button', { name: 'Dismiss the result' }).click();
  await expect(rewindResult(page)).toHaveCount(0);

  await expect(conv.getByText('Second turn edited.')).toHaveCount(0);
  await expect(conv.getByText('second rewind prompt')).toHaveCount(0);
  await expect(conv.getByText('first rewind prompt')).toBeVisible();
  await expect(conv.getByText('First turn kept.')).toBeVisible();
  // Nothing is changed any more, so the work column goes, and the message field has its width.
  await expect(page.locator('[data-work-column]').getByText('README.md')).toHaveCount(0);
  await send(page, 'third rewind prompt');
  await expect(conv.getByText('Third turn after the rewind.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
});

test('a file edited outside after the rewind preview is kept, never overwritten', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const readme = path.join(workdir, 'README.md');
  const created = path.join(workdir, 'new.txt');
  model.toolRound(
    'first stale prompt',
    [{ id: 'call_edit', name: 'edit', arguments: { path: readme, old_str: '# Fixture', new_str: '# Version one' } }],
    'First turn edited.',
  );
  model.toolRound(
    'second stale prompt',
    [{ id: 'call_create', name: 'create', arguments: { path: created, file_text: 'later\n' } }],
    'Second turn created.',
  );
  await startThread(page, project, 'first stale prompt');
  const conv = conversation(page);
  await allowEach(page, 1);
  await expect(conv.getByText('First turn edited.')).toBeVisible();
  await capturedTurn(page, 0);
  await send(page, 'second stale prompt');
  await allowEach(page, 1);
  await expect(conv.getByText('Second turn created.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await capturedTurn(page, 1);

  await openTurnMenu(turnsWithActions(page).first());
  await page.getByRole('menuitem', { name: 'Rewind to before this prompt…' }).click();
  const form = ownForm(page, 'Rewind');
  await expect(form.getByRole('list', { name: '2 files' })).toBeVisible();
  // Written after the preview was read: the rewind must leave it alone.
  fs.writeFileSync(readme, 'user\n');
  await pressForm(form, /^Rewind 2 messages/);

  // A stale preview is refused and read again, then needs a second press.
  await expect(rewindResult(page).or(form.getByRole('alert'))).toBeVisible();
  if (await form.getByRole('alert').isVisible()) await pressForm(form, /^Rewind 2 messages/);
  const done = page.getByRole('list', { name: 'Files', exact: true });
  await expect(done.getByRole('listitem').filter({ hasText: 'README.md' })).toContainText('kept');
  await expect(done.getByRole('listitem').filter({ hasText: 'new.txt' })).toContainText('restored');
  expect(fs.readFileSync(readme, 'utf8')).toBe('user\n');
  expect(fs.existsSync(created)).toBe(false);
  await expect(conv.getByText('first stale prompt')).toHaveCount(0);
  await expect(conv.getByText('second stale prompt')).toHaveCount(0);
});

test('Conversation only shortens the conversation and leaves every file as it is', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const readme = path.join(workdir, 'README.md');
  const created = path.join(workdir, 'kept.txt');
  model.toolRound(
    'first keep prompt',
    [{ id: 'call_edit', name: 'edit', arguments: { path: readme, old_str: '# Fixture', new_str: '# Kept edit' } }],
    'First edit made.',
  );
  model.toolRound(
    'second keep prompt',
    [{ id: 'call_create', name: 'create', arguments: { path: created, file_text: 'kept\n' } }],
    'Second file made.',
  );
  await startYoloThread(page, project, 'first keep prompt');
  const conv = conversation(page);
  await expect(conv.getByText('First edit made.')).toBeVisible();
  await capturedTurn(page, 0);
  await send(page, 'second keep prompt');
  await expect(conv.getByText('Second file made.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await capturedTurn(page, 1);

  // Both turns' menus are back once the Thread is idle again.
  await expect(turnsWithActions(page)).toHaveCount(2);
  await openTurnMenu(turnsWithActions(page).first());
  await page.getByRole('menuitem', { name: 'Rewind to before this prompt…' }).click();
  const form = ownForm(page, 'Rewind');
  const files = form.getByRole('list', { name: '2 files' });
  await expect(files.getByRole('listitem').filter({ hasText: 'kept.txt' })).toContainText('is new and goes away');
  await pressForm(form, 'Conversation only', 'radio');
  await expect(form.getByRole('radio', { name: 'Conversation only' })).toBeChecked();
  await expect(files.getByRole('listitem').filter({ hasText: 'kept.txt' })).toContainText('stays as it is');
  await pressForm(form, 'Rewind 2 messages');
  await expect(rewindResult(page)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Files', exact: true })).toHaveCount(0);

  await expect(conv.getByText('first keep prompt')).toHaveCount(0);
  await expect(conv.getByText('Second file made.')).toHaveCount(0);
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Kept edit\n');
  expect(fs.readFileSync(created, 'utf8')).toBe('kept\n');
});

test('Rewind is offered only while the Thread is idle: not while it works, waits for an answer or runs a background command', async ({
  page,
  project,
  model,
}) => {
  model.reply('idle gate one', 'Gate one done.');
  model.toolRound(
    'idle gate slow',
    [{ id: 'call_slow', name: 'bash', arguments: { command: 'sleep 120', description: 'Long sleep' } }],
    'Slept.',
  );
  model.toolRound(
    'idle gate ask',
    [
      {
        id: 'call_ask',
        name: 'ask_user',
        arguments: askArgs('The first step is done. Go on?', ['Yes', 'No']),
      },
    ],
    'Answered.',
  );
  model.toolRound(
    'idle gate background',
    [
      {
        id: 'call_bg',
        name: 'bash',
        arguments: { command: 'sleep 300', description: 'Sleeper', mode: 'async', detach: true },
      },
    ],
    'Sleeper started.',
  );
  await startYoloThread(page, project, 'idle gate one');
  const conv = conversation(page);
  await expect(conv.getByText('Gate one done.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const first = turnsWithActions(page).first();
  const rewind = page.getByRole('menuitem', { name: 'Rewind to before this prompt…' });
  /**
   * No turn offers it. `replies`: how many turns have a reply, so a menu to look in. One that was stopped has a menu only
   * until the record of its changes is read: it changed nothing.
   */
  const withheld = async (replies: number) => {
    let seen = 0;
    await expect.poll(() => turnsWithActions(page).count()).toBeGreaterThanOrEqual(replies);
    for (const line of await turnsWithActions(page).all()) {
      await line.hover();
      const menu = line.getByRole('button', { name: /^(Actions for this turn|More actions)$/ });
      // The buttons of a line come with the pointer.
      const has = await menu.waitFor({ timeout: 2000 }).then(
        () => true,
        () => false,
      );
      if (!has) continue;
      if (await line.getByRole('button', { name: 'Copy message' }).count()) seen += 1;
      await openTurnMenu(line);
      await expect(page.getByRole('menu')).toBeVisible();
      await expect(rewind).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toBeHidden();
    }
    expect(seen).toBe(replies);
  };
  const offered = async () => {
    await openTurnMenu(first);
    await expect(rewind).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
  };
  await offered();

  await send(page, 'idle gate slow');
  await expect(liveLine(page)).toContainText('sleep 120');
  await expect(threadState(page, 'Working')).toBeVisible();
  await withheld(1);
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();

  await send(page, 'idle gate ask');
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  await withheld(1);
  await page.getByRole('textbox', { name: 'Your answer' }).fill('Yes');
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conv.getByText('Answered.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await send(page, 'idle gate background');
  await expect(conv.getByText('Sleeper started.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const commands = page.getByRole('region', { name: 'Commands' });
  await expect(commands.getByRole('button', { name: /^Sleeper .*background command, running/ })).toBeVisible();
  await withheld(3);
  // Stop is in the open row.
  await commands.getByRole('button', { name: /^Sleeper .*background command, running/ }).click();
  await commands.getByRole('button', { name: 'Stop background command: Sleeper' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop command' }).click();
  await expect(commands.getByRole('button', { name: /^Sleeper .*background command, stopped/ })).toBeVisible();
  await offered();
});

test('Edit and resend rewinds to before the prompt and sends the edited text once', async ({
  page,
  project,
  model,
}) => {
  model.reply('resend original prompt', 'Original reply.');
  model.reply('a later prompt', 'Later reply.');
  model.reply('resend edited prompt', 'Edited reply.');
  await startYoloThread(page, project, 'resend original prompt');
  const conv = conversation(page);
  await expect(conv.getByText('Original reply.')).toBeVisible();
  await send(page, 'a later prompt');
  await expect(conv.getByText('Later reply.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const original = conv.getByRole('article', { name: 'Your message' }).filter({ hasText: 'resend original prompt' });
  await original.hover();
  await original.getByRole('button', { name: 'Edit message' }).click();
  const composer = page.getByRole('textbox', { name: 'Message' });
  await expect(composer).toHaveValue('resend original prompt');
  const form = ownForm(page, 'Edit');
  await expect(form.getByRole('button', { name: 'Rewind 2 messages, then send' })).toBeVisible();
  // Nothing changes until the send.
  await expect(conv.getByText('Later reply.')).toBeVisible();
  await composer.fill('resend edited prompt');
  await pressForm(form, 'Rewind 2 messages, then send');

  await expect(conv.getByText('Edited reply.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(form).toHaveCount(0);
  await expect(conv.getByText('resend edited prompt')).toBeVisible();
  await expect(conv.getByText('resend original prompt')).toHaveCount(0);
  await expect(conv.getByText('Original reply.')).toHaveCount(0);
  await expect(conv.getByText('Later reply.')).toHaveCount(0);
  const edited = model.served().filter((s) => s.fixture === 'reply resend edited prompt');
  expect(edited).toHaveLength(1);
  // The model saw the edit alone, without the rewound prompts.
  const said = JSON.stringify(edited[0].request.messages);
  expect(said).not.toContain('resend original prompt');
  expect(said).not.toContain('a later prompt');
});
