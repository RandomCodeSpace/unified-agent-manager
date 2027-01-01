// Presses that could stop an agent or lose what the owner wrote (the review of 2026-12-31): each case does what a hand
// does, a second click on the same place, a key in the wrong field, a click beside a control.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  askArgs,
  conversation,
  expect,
  openHome,
  rowName,
  settleOf,
  startThread,
  test,
  threadState,
  toolResult,
  pause,
  request,
} from './harness';
import { attach, ownForm, uploadsDone } from './composer-helpers';
import { chain, changedFile, changesPanel, commitFixtures, openChanges, startYoloThread } from './workspace-helpers';

/** The middle of a control, for a click that does not follow it when the page changes. */
async function middle(control: Locator) {
  const box = (await control.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
}

/** Clicks a control, and then the same place again after each pause: a hand that clicks two or more times. */
async function clicks(page: Page, control: Locator, pauses: number[]) {
  const place = await middle(control);
  await page.mouse.click(...place);
  const first = Date.now();
  for (const wait of pauses) {
    await pause(wait);
    // On a busy computer the pauses are longer: a click after the guarded time is a new one.
    if (Date.now() - first > 650) break;
    await page.mouse.click(...place);
  }
}

/** The time between two clicks of a hand, or until the guard of a new question is over: time itself is what these cases try. */

const field = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const own = (page: Page) => page.getByRole('textbox', { name: 'Your answer' });
const answer = (page: Page) => page.getByRole('button', { name: 'Answer', exact: true });

for (const size of [
  { width: 1280, height: 600 },
  { width: 1920, height: 1080 },
])
  test.describe(`at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test('a second click after Answer and after Send does not stop the turn', async ({ page, project, model }) => {
      model.on(
        { toolCallId: 'call_port' },
        { content: `Port noted. ${'The work goes on. '.repeat(120)}` },
        { latency: 40, chunkSize: 8 },
        'long reply',
      );
      model.on(
        { userMessage: 'pick a port' },
        {
          toolCalls: [
            {
              id: 'call_port',
              name: 'ask_user',
              arguments: JSON.stringify(askArgs('Both are free. Which port?', ['8080', '9090'])),
            },
          ],
        },
      );
      model.reply('and write it down', 'Written down.');
      await startThread(page, project, 'pick a port');
      await page.getByRole('radio', { name: '9090' }).click();
      // The guard of a new question is over.
      await pause(700);
      await clicks(page, answer(page), [120, 180, 250]);
      await expect(threadState(page, 'Working')).toBeVisible();
      await expect(conversation(page).getByText(/The work goes on/)).toBeVisible();

      await field(page).fill('and write it down');
      await clicks(page, page.getByRole('button', { name: 'Send now' }), [120, 180, 250]);
      await expect(conversation(page).getByText('Written down.')).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
      await expect(conversation(page).getByText(/You stopped/)).toHaveCount(0);
      expect(toolResult(model, 'call_port')).toContain('9090');
    });

    test('more clicks on the same place after "Allow once" allow no other request', async ({
      page,
      project,
      model,
      workdir,
    }) => {
      const names = ['one.txt', 'two.txt', 'three.txt'];
      model.toolRound(
        'write three files',
        names.map((name, i) => ({
          id: `call_${i}`,
          name: 'create',
          arguments: { path: path.join(workdir, name), file_text: `${name}\n` },
        })),
        'Wrote them.',
      );
      await startThread(page, project, 'write three files');
      const field = request(page, 'Write a file');
      const allow = field.getByRole('button', { name: 'Allow once' });
      await expect(field.getByText('1 of 3')).toBeVisible();
      await pause(700);
      // The next request comes to the same place.
      await clicks(page, allow, [150, 200, 250]);
      await expect(field.getByText('1 of 2')).toBeVisible();
      // A request that was allowed runs at once.
      await pause(500);
      await expect(field.getByText('1 of 2')).toBeVisible();
      expect(names.filter((name) => fs.existsSync(path.join(workdir, name)))).toHaveLength(1);
    });

    test('a long command that waits for "Allow once" shows its start, and its title and buttons with it', async ({
      page,
      project,
      model,
    }) => {
      const lines = Array.from({ length: 60 }, (_, i) => `echo step-${i + 1}-of-the-long-command`);
      model.toolRound(
        'run the long command',
        [{ id: 'call_long', name: 'bash', arguments: { command: lines.join('\n'), description: 'Say sixty lines' } }],
        'Said them.',
      );
      await startThread(page, project, 'run the long command');
      const card = request(page, 'Run a shell command');
      await expect(card.getByRole('button', { name: 'Allow once' })).toBeInViewport({ ratio: 1 });
      await expect(card.getByText('Run a shell command', { exact: true })).toBeInViewport({ ratio: 1 });
      await expect(card.getByText('echo step-1-of-the-long-command')).toBeInViewport();
      // The keyboard reaches the end of it.
      // The view of the lines takes the place of the plain text; its file is a group of its own.
      await expect(card.getByRole('group', { name: 'command', exact: true })).toBeVisible();
      const code = card.getByRole('group', { name: 'Command', exact: true });
      await code.focus();
      await page.keyboard.press('End');
      await expect(card.getByText('echo step-60-of-the-long-command')).toBeInViewport();
      await expect(card.getByRole('button', { name: 'Allow once' })).toBeInViewport({ ratio: 1 });
    });
  });

test('more clicks on the same place after Revert revert no other part, and the next one is a click away', async ({
  page,
  project,
  model,
  workdir,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const file = path.join(workdir, 'file.txt');
  commitFixtures(workdir, { 'file.txt': Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n' });
  const places = [2, 20, 40, 58];
  chain(
    model,
    'edit four places',
    places.map((n) => [
      { id: `call_${n}`, name: 'edit', arguments: { path: file, old_str: `line ${n}\n`, new_str: `LINE ${n}\n` } },
    ]),
    'Edited four places.',
  );
  await startYoloThread(page, project, 'edit four places');
  await expect(conversation(page).getByText('Edited four places.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openChanges(page);
  const reverts = (await changedFile(await changesPanel(page), 'file.txt')).getByRole('button', {
    name: 'Revert',
    exact: true,
  });
  await expect(reverts).toHaveCount(4);
  await clicks(page, reverts.first(), [200, 300, 100]);
  await expect(reverts).toHaveCount(3);
  await pause(700);
  await expect(reverts).toHaveCount(3);
  await reverts.first().click();
  await expect(reverts).toHaveCount(2);
});

test('more clicks on the same place after Settle settle no other thread', async ({ page, project, model, uam }) => {
  for (const name of ['first', 'second', 'third']) {
    model.reply(`the ${name} task`, `The ${name} is done.`);
    await startThread(page, project, `the ${name} task`);
    await expect(threadState(page, 'Finished')).toBeVisible();
  }
  await openHome(page);
  // The pointer stays in its place, so the row that comes under it has the button there.
  const settles = page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: 'Settle', exact: true });
  await settleOf(
    page
      .getByRole('list', { name: 'Unsettled threads' })
      .getByRole('button', { name: rowName({}) })
      .first(),
  );
  const settled = async () =>
    ((await uam.api('GET', '/api/sessions')) as { project_id: string; stage: string }[]).filter(
      (s) => s.project_id === project.id && s.stage === 'settled',
    ).length;
  const box = (await settles.first().boundingBox())!;
  // The tick shows under the pointer.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await clicks(page, settles.first(), [300, 300]);
  await expect.poll(settled).toBe(1);
  await pause(500);
  expect(await settled()).toBe(1);
});

test('a question that comes while you write waits beside the message, and takes the field when you go to it', async ({
  page,
  project,
  model,
}) => {
  let ask = () => {};
  const asked = new Promise<void>((done) => (ask = done));
  model.on({ toolCallId: 'call_wait' }, { content: 'The port is noted.' }, {}, 'after the answer');
  model.on(
    { userMessage: 'look for a port' },
    async () => {
      await asked;
      return {
        toolCalls: [
          {
            id: 'call_wait',
            name: 'ask_user',
            arguments: JSON.stringify(
              askArgs('Two ports are free. Which port may I take?', ['8080 (Recommended)', '9090']),
            ),
          },
        ],
      };
    },
    {},
    'asks for a port',
  );
  await startThread(page, project, 'look for a port');
  await expect(threadState(page, 'Working')).toBeVisible();
  await field(page).pressSequentially('When you are done, run');
  ask();
  const waits = page.getByRole('main').getByText('Which port may I take?', { exact: true });
  await expect(waits).toBeVisible();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(' the tests too');
  await expect(field(page)).toHaveValue('When you are done, run the tests too');
  await expect(page.getByRole('radio')).toHaveCount(0);

  await page.getByRole('button', { name: 'Answer it' }).click();
  await expect(page.getByRole('radio', { name: /8080/ })).toBeChecked();
  await expect(own(page)).toBeFocused();
  await expect(own(page)).toHaveValue('');
  await expect(page.getByText('Draft kept: When you are done, run the tests too')).toBeVisible();
  await pause(700);
  await answer(page).click();
  await expect(conversation(page).getByText('The port is noted.')).toBeVisible();
  // The message that you wrote is back.
  await expect(field(page)).toHaveValue('When you are done, run the tests too');
});

test('Escape leaves the edit of a sent message, and its changed text is there when you open it again', async ({
  page,
  project,
  model,
}) => {
  model.reply('count the files', 'Twelve files.');
  await startThread(page, project, 'count the files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const message = conversation(page).getByRole('article', { name: 'Your message' });
  const edit = async () => {
    await message.hover();
    await message.getByRole('button', { name: 'Edit message' }).click();
  };
  await edit();
  await expect(field(page)).toHaveValue('count the files');
  await field(page).fill('count the files and the folders');
  await field(page).press('Escape');
  await expect(field(page)).toHaveValue('');
  await edit();
  await expect(field(page)).toHaveValue('count the files and the folders');
  await expect(page.getByText('Your changes from before are here again.')).toBeVisible();
  // An edit without a change starts from the message.
  await field(page).fill('count the files');
  await field(page).press('Escape');
  await edit();
  await expect(field(page)).toHaveValue('count the files');
  await expect(page.getByText('Your changes from before are here again.')).toHaveCount(0);
});

test('a draft with a file is there again after Rewind, Branch and Ask aside, also after another thread and a reload', async ({
  page,
  project,
  model,
}) => {
  model.reply('count the files', 'Twelve files.');
  model.reply('another thread', 'Yes.');
  const other = await startThread(page, project, 'another thread');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const url = await startThread(page, project, 'count the files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await attach(page, [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') }]);
  await uploadsDone(page);
  await field(page).fill('Then the folders.');
  const kept = async () => {
    await expect(field(page)).toHaveValue('Then the folders.');
    await expect(page.locator('#composer-form')).toContainText('notes.txt');
  };
  const ask = async (item: string, kind: 'Rewind' | 'Branch') => {
    await conversation(page).getByRole('button', { name: 'Actions for this turn' }).click();
    await page.getByRole('menuitem', { name: item }).click();
    await expect(ownForm(page, kind)).toBeVisible();
  };
  for (const [item, kind] of [
    ['Rewind to before this prompt…', 'Rewind'],
    ['Branch from here', 'Branch'],
  ] as const) {
    await ask(item, kind);
    await page.keyboard.press('Escape');
    await kept();
    // Left without an answer, it is not open again.
    await ask(item, kind);
    await page.goto(other);
    await expect(conversation(page).getByText('Yes.')).toBeVisible();
    await page.goto(url);
    await kept();
    await ask(item, kind);
    await page.reload();
    await kept();
  }

  // Beside a question aside the draft waits, and a question that was left can come back.
  await conversation(page).getByText('Twelve files.', { exact: true }).click({ clickCount: 3 });
  const bar = page.getByRole('toolbar', { name: 'Actions for the selected text' });
  await bar.getByRole('button', { name: 'Ask aside' }).click();
  await page.keyboard.type('Which?');
  await expect(ownForm(page, 'Ask aside')).toBeVisible();
  await page.reload();
  await kept();
  await page.getByRole('button', { name: 'Put it back' }).click();
  await expect(field(page)).toHaveValue(/^\/btw > Twelve files\.\n\nWhich\?$/);
  await field(page).press('Escape');
  await kept();
});

test('in an answer ArrowUp brings no old message, and a choice and a typed text do not delete each other', async ({
  page,
  project,
  model,
}) => {
  model.toolRound(
    'name the port',
    [{ id: 'call_own', name: 'ask_user', arguments: askArgs('Both are free. Which port?', ['8080', '9090']) }],
    'Noted.',
  );
  await startThread(page, project, 'name the port');
  await expect(own(page)).toBeVisible();
  await own(page).press('ArrowUp');
  await expect(own(page)).toHaveValue('');
  await pause(700);
  await own(page).fill('7070, because 8080 is taken at night');
  await page.getByRole('radio', { name: '9090' }).click();
  await expect(own(page)).toHaveValue('7070, because 8080 is taken at night');
  await expect(page.getByText('Your text stays here. The choice above is sent, not the text.')).toBeVisible();
  // The text again, by typing in it.
  await own(page).press('End');
  await own(page).press('!');
  await expect(page.getByRole('radio', { name: '9090' })).not.toBeChecked();
  await answer(page).click();
  await expect(conversation(page).getByText('Noted.')).toBeVisible();
  expect(toolResult(model, 'call_own')).toContain('7070, because 8080 is taken at night!');
});

test('a click beside the text of the conversation closes no panel', async ({ page, project, model, workdir }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  model.toolRound(
    'write a file',
    [
      {
        id: 'call_file',
        name: 'create',
        arguments: { path: path.join(workdir, 'notes.md'), file_text: 'One line.\n' },
      },
    ],
    'Wrote it.',
  );
  await startYoloThread(page, project, 'write a file');
  await expect(conversation(page).getByText('Wrote it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openChanges(page);
  const panel = await changesPanel(page);
  const box = (await conversation(page).boundingBox())!;
  await page.mouse.click(box.x + 12, box.y + box.height / 2);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 12);
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('One line.');
});
