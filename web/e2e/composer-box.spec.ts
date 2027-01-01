// The message box itself: its size, focus, the new Thread draft, prompt history, the Enter setting and a settled Thread's row.
import fs from 'node:fs';
import path from 'node:path';
import { attach, sidebarRow, modelButton } from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  newThreadPage,
  projectRow,
  send,
  startThread,
  test,
  threadState,
  type Project,
} from './harness';

test('a long message grows the box to its cap, then scrolls inside it; Send and the toolbar stay in view', async ({
  page,
  project,
  model,
}) => {
  model.reply('size check', 'Sized.');
  await startThread(page, project, 'size check');
  await expect(threadState(page, 'Finished')).toBeVisible();

  const box = page.getByRole('textbox', { name: 'Message' });
  // The box grows with its words inside the part of the composer that scrolls them.
  const field = () =>
    box.evaluate((el) => {
      let part = el.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(part).overflowY)) part = part.parentElement!;
      return {
        height: part.getBoundingClientRect().height,
        scrolls: part.scrollHeight > part.clientHeight,
        top: part.scrollTop,
      };
    });
  const height = async () => (await field()).height;
  const empty = await height();
  await box.fill(Array.from({ length: 6 }, (_, i) => `line ${i + 1}`).join('\n'));
  const six = await height();
  expect(six).toBeGreaterThan(empty);
  // Six lines fit: nothing to scroll yet.
  expect((await field()).scrolls).toBe(false);

  await box.fill(Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n'));
  const cap = (page.viewportSize()!.height * 40) / 100;
  await expect.poll(height).toBeGreaterThan(six);
  expect(await height()).toBeLessThanOrEqual(cap + 1);
  expect(await height()).toBeGreaterThan(cap - 2);
  expect((await field()).scrolls).toBe(true);
  // The caret's line is the one in view: the box scrolled inside itself, the page did not.
  expect((await field()).top).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  for (const name of ['Send', /^Attach files/])
    await expect(page.getByRole('button', { name, exact: typeof name === 'string' })).toBeInViewport({ ratio: 1 });
  await expect(modelButton(page)).toBeInViewport({ ratio: 1 });
});

test('typing with focus outside the box focuses it and keeps the first character', async ({ page, project, model }) => {
  model.reply('focus check', 'Focused.');
  await startThread(page, project, 'focus check');
  await expect(threadState(page, 'Finished')).toBeVisible();

  const box = page.getByRole('textbox', { name: 'Message' });
  await conversation(page).getByText('Focused.').click();
  await expect(box).not.toBeFocused();
  await page.keyboard.type('hello there');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('hello there');
});

test('a New thread pane keeps its typed text and files as a draft in the list, and across another Project; after a reload the file is to be attached again', async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('seed thread', 'Seeded.').title('seed thread', 'Seed row');
  const dir = path.join(uam.home, 'projects', `other-${path.basename(project.dir)}`);
  fs.mkdirSync(dir, { recursive: true });
  const other = (await uam.api('POST', '/api/projects', { dir })) as Project;
  await startThread(page, project, 'seed thread');
  await expect(conversation(page).getByText('Seeded.')).toBeVisible();

  await newThread(page, project);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('kept for later');
  await attach(page, [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('some notes\n') }]);
  const chip = page.getByRole('button', { name: 'Remove notes.txt' });
  await expect(chip).toBeVisible();
  // The draft is written shortly after the last change.
  await expect
    .poll(() => page.evaluate((k) => localStorage.getItem(k) ?? '', `uam.draft.new.${project.id}`))
    .toContain('kept for later');

  await sidebarRow(page, 'Seed row').click();
  await expect(conversation(page).getByText('Seeded.')).toBeVisible();
  await expect(box).toHaveValue('');
  // It is a draft in the list now: a new thread starts empty beside it, and a press on its row goes on with it.
  const draft = sidebarRow(page, 'kept for later');
  await expect(draft).toContainText(project.name);
  await newThread(page, project);
  await expect(box).toHaveValue('');
  await draft.click();
  await expect(box).toHaveValue('kept for later');
  await expect(chip).toBeVisible();
  await expect(draft).toHaveCount(0);

  // The text and the files go along to another Project, and back.
  await (await projectRow(page, other)).click();
  await expect(newThreadPage(page, other)).toBeVisible();
  await expect(box).toHaveValue('kept for later');
  await expect(chip).toBeVisible();
  await (await projectRow(page, project)).click();
  await expect(newThreadPage(page, project)).toBeVisible();
  await expect(box).toHaveValue('kept for later');
  await expect(chip).toBeVisible();

  await page.reload();
  await expect(
    page
      .getByRole('navigation', { name: 'Threads' })
      .or(page.getByRole('navigation', { name: 'Sidebar' }))
      .first(),
  ).toBeVisible();
  await expect(box).toHaveValue('kept for later');
  await expect(page.getByText('Not kept: attach the file again')).toBeVisible();
  await chip.click();
  await expect(chip).toHaveCount(0);
  expect(
    model
      .served()
      .map((s) => s.fixture)
      .filter((f) => f.startsWith('reply')),
  ).toEqual(['reply seed thread']);
});

test('Up recalls earlier prompts newest first; Down past the newest and Esc bring the draft back', async ({
  page,
  project,
  model,
}) => {
  model.reply('first prompt', 'First answer.');
  model.reply('second prompt', 'Second answer.');
  await startThread(page, project, 'first prompt');
  await expect(conversation(page).getByText('First answer.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'second prompt');
  await expect(conversation(page).getByText('Second answer.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('my draft');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('second prompt');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('first prompt');
  // Nothing older: Up stays on the oldest.
  await box.press('ArrowUp');
  await expect(box).toHaveValue('first prompt');
  await box.press('ArrowDown');
  await expect(box).toHaveValue('second prompt');
  await box.press('ArrowDown');
  await expect(box).toHaveValue('my draft');

  await box.press('ArrowUp');
  await expect(box).toHaveValue('second prompt');
  await box.press('Escape');
  await expect(box).toHaveValue('my draft');
  expect(model.served()).toHaveLength(2);
});

test('with the send default After this turn, Enter queues and Ctrl+Enter sends now', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  await uam.api('PATCH', '/api/settings', { send_default: 'queue' });
  try {
    // The turn waits on a permission request while both messages are sent.
    model.on(
      { userMessage: 'hold job' },
      {
        toolCalls: [
          {
            id: 'call_swap',
            name: 'create',
            arguments: JSON.stringify({ path: path.join(workdir, 'swap.txt'), file_text: 'swap\n' }),
          },
        ],
      },
      {},
      'tools for hold job',
    );
    model.reply('steer this in', 'Steered in.');
    model.reply('queued by enter', 'Queued one ran.');
    await startThread(page, project, 'hold job');
    const allow = page.getByRole('button', { name: 'Allow once' });
    await expect(allow).toBeVisible();

    const box = page.getByRole('textbox', { name: 'Message' });
    // One Send for the setting's default, which Enter does; Send's menu names the other way and its key.
    await box.fill('queued by enter');
    await expect(page.getByRole('button', { name: 'After this turn', exact: true })).toHaveAttribute(
      'aria-keyshortcuts',
      'Enter',
    );
    await box.press('Enter');
    await expect(box).toHaveValue('');
    await expect(page.getByText('1 waiting', { exact: true })).toBeVisible();
    await expect(conversation(page).getByText('queued by enter')).toHaveCount(0);

    await box.fill('steer this in');
    await page.getByRole('button', { name: 'More send options' }).click();
    await expect(page.getByRole('menuitem', { name: /^Send now/ })).toContainText(/(Ctrl|⌘)\+Enter$/);
    await page.keyboard.press('Escape');
    await box.press('Control+Enter');
    await expect(box).toHaveValue('');
    await expect(conversation(page).getByText('steer this in')).toBeVisible();
    await expect(page.getByText('1 waiting', { exact: true })).toBeVisible();

    await allow.click();
    await expect(conversation(page).getByText('Queued one ran.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    // The steer joined the running turn (its request carries the tool result); the queued message ran as the next turn.
    expect(model.served().map((s) => s.fixture)).toEqual([
      'tools for hold job',
      'reply steer this in',
      'reply queued by enter',
    ]);
    expect(model.served()[1].request.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'call_swap')).toBe(
      true,
    );
  } finally {
    await uam.api('PATCH', '/api/settings', { send_default: 'steer' });
  }
});

test("a settled Thread's box takes a draft without reopening it; Send reopens it with the message, and Reopen focuses the box", async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('settle me', 'Ready to settle.');
  model.reply('back again', 'Here I am.');
  const url = await startThread(page, project, 'settle me');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Message' });
  const form = page.locator('form').filter({
    has: modelButton(page),
  });
  await uam.api('POST', `/api/sessions/${url.split('#task=')[1]}/settle`);
  const reopen = form.getByRole('button', { name: 'Reopen', exact: true });
  await expect(reopen).toBeVisible();
  await expect(form.getByText('Settled', { exact: true })).toBeVisible();
  await expect(box).toHaveAttribute('placeholder', 'Write to reopen this thread');

  await reopen.click();
  await expect(box).toBeFocused();
  await expect(reopen).toHaveCount(0);
  await uam.api('POST', `/api/sessions/${url.split('#task=')[1]}/settle`);
  await expect(reopen).toBeVisible();

  // Typing, and a reload with the draft, leave it settled.
  await box.fill('back again');
  const id = url.split('#task=')[1];
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), `uam.draft.${id}`)).toContain('back again');
  await page.reload();
  await expect(box).toHaveValue('back again');
  await expect(reopen).toBeVisible();
  await box.press('Enter');
  await expect(conversation(page).getByText('Here I am.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(box).toHaveValue('');
  await expect(reopen).toHaveCount(0);
});
