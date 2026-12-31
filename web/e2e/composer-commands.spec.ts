// What the composer offers beyond plain text: the CLI's slash commands and the suggested reply.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  aside,
  isSuggestion,
  SECOND_MODEL,
  sidebarRow,
  suggest,
  useMockUtility,
  useSecondModel,
} from './composer-helpers';
import {
  conversation,
  expect,
  lastUserText,
  newThread,
  newThreadPage,
  openHome,
  send,
  startThread,
  test,
  threadState,
  toggleDetails,
  turnDetails,
  closePanel,
  panel,
  panelShows,
} from './harness';

/** The message box: a combobox while one of its lists is open. */
const messageBox = (page: Page) =>
  page.getByRole('textbox', { name: 'Message' }).or(page.getByRole('combobox', { name: 'Message' }));

/** Types `command` whole and runs it with its Run button, which names the command (`name`, when `command` uses an alias). */
async function runCommand(page: Page, command: string, name = command.split(' ')[0]) {
  await messageBox(page).fill(command);
  await page.getByRole('button', { name: `Run ${name}`, exact: true }).click();
  await expect(messageBox(page)).toHaveValue('');
}

test('/ lists the real CLI catalogue; unsupported commands are dimmed with the reason; /context and /env open their output', async ({
  page,
  project,
  model,
}) => {
  model.reply('before commands', 'Ready for commands.');
  await startThread(page, project, 'before commands');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  await expect(conv.getByRole('article', { name: 'Your message' })).toHaveCount(1);

  const box = page.getByRole('textbox', { name: 'Message' }).or(page.getByRole('combobox', { name: 'Message' }));
  await box.click();
  await page.keyboard.type('/');
  const list = page.getByRole('listbox', { name: 'Commands' });
  const options = list.getByRole('option');
  await expect(options.first()).toHaveAccessibleName(/^\/btw\. /);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  const share = list.getByRole('option', { name: /^\/share\. / });
  await expect(share).toHaveAccessibleName(/\. Publishing and remote sessions are not supported by the web client$/);
  await expect(share).toHaveAttribute('aria-disabled', 'true');
  await expect(list.getByRole('option', { name: /^\/env\. / })).not.toHaveAttribute('aria-disabled', 'true');

  await page.keyboard.type('re');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(box).toHaveValue('/re');

  await box.fill('');
  // The first Enter picks the highlighted command, the second runs it. Each
  // key waits for what the one before it did, or a slow page runs neither.
  const run = async (command: string) => {
    await page.keyboard.type(command);
    await expect(options.first()).toHaveAccessibleName(new RegExp(`^${command}\\. `));
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: `Run ${command}` })).toBeVisible();
    await page.keyboard.press('Enter');
  };
  await run('/context');
  const terminal = panel(page, 'Terminal');
  const context = terminal.getByRole('group', { name: 'Output of /context' });
  await expect(context).toContainText('mock/mock-1');
  await expect(box).toHaveValue('');

  await run('/env');
  const env = terminal.getByRole('region', { name: 'Output of /env' });
  await expect(env.getByText('Custom Instructions', { exact: true })).toBeVisible();
  await expect(env.getByRole('listitem').first()).toBeVisible();
  // The name at the top has the other outputs, and the owner's terminal.
  const pick = async (from: string, to: string) => {
    await panelShows(page, 'Terminal', from)
      .getByRole('button', { name: /, choose another output$/ })
      .click();
    await page.getByRole('menuitemradio', { name: to }).click();
  };
  await pick('/env', '/context');
  await expect(context).toContainText('mock/mock-1');
  await expect(env).toBeHidden();
  await pick('/context', 'Your terminal');
  await expect(terminal.getByRole('textbox', { name: 'Command' })).toBeVisible();
  await closePanel(page);
  await expect(terminal).toBeHidden();

  // Commands add nothing to the conversation and ask the model nothing.
  await expect(conv.getByRole('article', { name: 'Your message' })).toHaveCount(1);
  expect(model.served().map((s) => s.fixture)).toEqual(['reply before commands']);
});

test('a suggested reply shows as ghost text after a turn; Right Arrow takes it without sending; a reload asks for no other', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await useMockUtility(uam);
  try {
    model.reply('should I run the tests?', 'Yes, they cover the change. Shall I run them now?');
    suggest(uam, 'should I run the tests?', 'Run the tests now');
    model.reply('keep going', 'Going'.padEnd(400, '.'), { latency: 250, chunkSize: 4 });
    // The suggestion waits for its turn among the background calls, and for its own model call.
    const answered = page.waitForResponse((r) => r.url().endsWith('/suggestions') && r.ok(), { timeout: 0 });
    await startThread(page, project, 'should I run the tests?');
    await expect(threadState(page, 'Finished')).toBeVisible();
    await answered;

    const box = page.getByRole('textbox', { name: 'Message' });
    const ghost = 'Suggestion: Run the tests now Press the right arrow key to take it.';
    await expect(box).toHaveAccessibleDescription(ghost);
    await expect(box).toHaveValue('');
    await box.press('ArrowRight');
    await expect(box).toHaveValue('Run the tests now');
    expect(await box.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe('Run the tests now'.length);
    await expect(box).not.toHaveAccessibleDescription(/Suggestion/);

    await box.fill('');
    await expect(box).toHaveAccessibleDescription(ghost);
    await box.pressSequentially('x');
    await expect(box).not.toHaveAccessibleDescription(/Suggestion/);
    await box.press('Backspace');
    await expect(box).toHaveAccessibleDescription(ghost);
    await page.getByRole('button', { name: 'Take the suggestion' }).click();
    await expect(box).toHaveValue('Run the tests now');
    await box.fill('');
    // The draft is written shortly after the last change; reload once it no longer holds the suggestion.
    const id = page.url().split('#task=')[1];
    await expect
      .poll(() => page.evaluate((k) => localStorage.getItem(k) ?? '', `uam.draft.${id}`))
      .not.toContain('Run the tests now');

    await page.reload();
    await expect(box).toHaveAccessibleDescription(ghost);
    expect(model.served().filter((s) => isSuggestion(s.request))).toHaveLength(1);
    expect(model.served().map((s) => s.fixture)).toEqual([
      'reply should I run the tests?',
      'suggest should I run the tests?',
    ]);

    // None while a turn runs.
    await box.fill('keep going');
    await box.press('Enter');
    await expect(threadState(page, 'Working')).toBeVisible();
    await expect(box).toHaveValue('');
    await expect(box).not.toHaveAccessibleDescription(/Suggestion/);
    await page.getByRole('button', { name: 'Stop turn' }).click();
    await expect(threadState(page, 'Stopped')).toBeVisible();
  } finally {
    await restore();
  }
});

test('no suggested reply when the agent asks nothing, and no suggestion call', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await useMockUtility(uam);
  try {
    model.reply('report the build', 'The build passed in 42 s.');
    // Shows if the call is made: the turn must not ask.
    suggest(uam, 'report the build', 'Yes, do it');
    const answered = page.waitForResponse((r) => r.url().endsWith('/suggestions') && r.ok(), { timeout: 0 });
    await startThread(page, project, 'report the build');
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(await (await answered).json()).toMatchObject({ replies: [] });
    await expect(page.getByRole('textbox', { name: 'Message' })).not.toHaveAccessibleDescription(/Suggestion/);
    expect(model.served().map((s) => s.fixture)).toEqual(['reply report the build']);
  } finally {
    await restore();
  }
});

test("@ lists the repository's files and directories, untracked included and ignored left out, matched by letters in order; picking inserts the path", async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'src/deep'), { recursive: true });
  fs.writeFileSync(path.join(workdir, 'src/deep/widget.ts'), 'export {};\n');
  fs.writeFileSync(path.join(workdir, 'untracked-note.md'), 'not added\n');
  fs.writeFileSync(path.join(workdir, '.gitignore'), 'secret-ignored.log\n');
  fs.writeFileSync(path.join(workdir, 'secret-ignored.log'), 'ignored\n');
  model.reply('before files', 'Ready for files.');
  model.reply('please read', 'Read it.');
  await startThread(page, project, 'before files');
  await expect(threadState(page, 'Finished')).toBeVisible();

  const box = messageBox(page);
  const list = page.getByRole('listbox', { name: 'Files' });
  const options = list.getByRole('option');
  await box.click();
  await page.keyboard.type('please read @');
  await expect(list.getByRole('option', { name: /README\.md$/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /untracked-note\.md$/ })).toBeVisible();
  // Letters in order, not a substring: "wdgt" finds widget.ts.
  await page.keyboard.type('wdgt');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAccessibleName('File src/deep/widget.ts');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('secret');
  await expect(list.getByRole('option', { name: /secret-ignored/ })).toHaveCount(0);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('deep');
  await expect(list.getByRole('option', { name: /^(Directory|Folder) src\/deep\/?$/ })).toBeVisible();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');

  await page.keyboard.type('widg');
  await expect(options.first()).toHaveAccessibleName('File src/deep/widget.ts');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await expect(box).toHaveValue('please read @src/deep/widget.ts ');
  const chip = page.getByRole('button', { name: 'Remove src/deep/widget.ts' });
  await expect(chip).toBeVisible();

  await page.keyboard.press('Enter');
  await expect(conversation(page).getByText('Read it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(chip).toHaveCount(0);
  const sent = model.served().find((s) => s.fixture === 'reply please read')!.request;
  expect(lastUserText(sent)).toContain('src/deep/widget.ts');
});

test("$ lists skills only, the Project's among them; Esc closes the list", async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, '.github/skills/tidy-up'), { recursive: true });
  fs.writeFileSync(
    path.join(workdir, '.github/skills/tidy-up/SKILL.md'),
    '---\nname: tidy-up\ndescription: Tidies the fixture.\n---\nTidy.\n',
  );
  model.reply('before skills', 'Ready for skills.');
  await startThread(page, project, 'before skills');
  await expect(threadState(page, 'Finished')).toBeVisible();

  const box = messageBox(page);
  await box.click();
  await page.keyboard.type('$');
  const skills = page.getByRole('listbox', { name: 'Skills' });
  await expect(skills.getByRole('option', { name: /^\/tidy-up\. .*Tidies the fixture\.$/ })).toBeVisible();
  await expect(skills.getByRole('option', { name: /^\/uam\. / })).toBeVisible();
  const names = await skills
    .getByRole('option')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? el.textContent ?? ''));
  await page.keyboard.press('Escape');
  await expect(skills).toBeHidden();
  await expect(box).toHaveValue('$');

  // The same Thread's / list has the commands too; none of them was in the $ list.
  await box.fill('');
  await page.keyboard.type('/');
  const commands = page.getByRole('listbox', { name: 'Commands' });
  await expect(commands.getByRole('option', { name: /^\/compact\. / })).toBeVisible();
  await expect(commands.getByRole('option', { name: /^\/tidy-up\. .*Tidies the fixture\.$/ })).toBeVisible();
  expect(await commands.getByRole('option').count()).toBeGreaterThan(names.length);
  for (const command of ['btw', 'compact', 'context', 'rename', 'model'])
    expect(
      names.filter((n) => n.startsWith(`/${command}`)),
      names.join(),
    ).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(commands).toBeHidden();
  expect(model.served()).toHaveLength(1);
});

test('/rename, /model and /yolo change the Thread; the changes are saved', async ({ page, uam, project, model }) => {
  const restore = await useSecondModel(uam);
  try {
    model.reply('before control', 'Ready for control.').title('before control', 'Control row');
    const id = (await startThread(page, project, 'before control')).split('#task=')[1];
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(sidebarRow(page, 'Control row')).toBeVisible();

    await runCommand(page, '/rename Renamed by command');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed by command');
    await expect(sidebarRow(page, 'Renamed by command')).toBeVisible();

    await runCommand(page, `/model mock/${SECOND_MODEL.modelId}`);
    await expect(page.getByRole('button', { name: `Model: ${SECOND_MODEL.displayName}` })).toBeVisible();

    const mode = page.getByRole('button', { name: /^Permissions: / });
    await runCommand(page, '/yolo on', '/allow-all');
    await expect(mode).toHaveAccessibleName(/^Permissions: (.+ · )?Allow all$/);
    expect(await uam.api('GET', `/api/sessions/${id}`)).toMatchObject({
      name: 'Renamed by command',
      model: `mock/${SECOND_MODEL.modelId}`,
      mode: 'yolo',
    });
    await runCommand(page, '/yolo off', '/allow-all');
    await expect(mode).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);

    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed by command');
    await expect(page.getByRole('button', { name: `Model: ${SECOND_MODEL.displayName}` })).toBeVisible();
    await expect(mode).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);
    // No command asked the model anything.
    expect(
      model
        .served()
        .map((s) => s.fixture)
        .filter((f) => !f.startsWith('title')),
    ).toEqual(['reply before control']);
  } finally {
    await restore();
  }
});

test("/plan as a new Thread's first message starts the Thread in Plan with its task; another command waits for the Thread", async ({
  page,
  project,
  model,
}) => {
  model.reply('My request: add a draft script', 'Planning the draft script.');
  await openHome(page);
  await newThread(page, project);
  const box = messageBox(page);
  const mode = page.getByRole('button', { name: /^Permissions: / });
  await expect(mode).toHaveAccessibleName(/^Permissions: (.+ · )?Safe/);

  // Another command the draft cannot run is refused with the reason and kept; nothing starts and the mode stays.
  await box.fill('/allow-all on');
  const reason = '/allow-all runs once the thread has started. Send a message first.';
  await expect(page.getByRole('status').filter({ hasText: reason })).toBeVisible();
  const refused = page.getByRole('button', { name: `Send. ${reason}`, exact: true });
  await expect(refused).toHaveAttribute('aria-disabled', 'true');
  await refused.click({ force: true });
  await box.press('Enter');
  await expect(box).toHaveValue('/allow-all on');
  await expect(newThreadPage(page, project)).toBeVisible();
  await expect(mode).toHaveAccessibleName(/^Permissions: (.+ · )?Safe/);

  await box.fill('/plan add a draft script');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  await expect(conversation(page).getByText('Planning the draft script.')).toBeVisible();
  await expect(mode).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · Plan$/);
  expect(
    model
      .served()
      .map((s) => s.fixture)
      .filter((f) => !f.startsWith('title')),
  ).toEqual(['reply My request: add a draft script']);
});

test('/btw asks an aside: tagged as not sent to the agent, answered in a reader over the composer, nothing added to the conversation', async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('main topic', 'The main answer.');
  aside(uam, 'what was the topic?', 'The topic was the main one.');
  await startThread(page, project, 'main topic');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  await expect(conv.getByRole('article', { name: 'Your message' })).toHaveCount(1);

  const box = messageBox(page);
  const tag = page.getByText('Aside · not sent to the agent', { exact: true });
  await expect(tag).toHaveCount(0);
  const composer = (await page.locator('form').filter({ has: box }).boundingBox())!;
  await box.fill('/btw what was the topic?');
  await expect(tag).toBeVisible();
  await page.getByRole('button', { name: 'Ask aside', exact: true }).click();

  const reader = page.getByRole('dialog', { name: 'Asides in this thread' });
  await expect(reader.getByText('The topic was the main one.')).toBeVisible();
  await expect(reader.getByText('what was the topic?')).toBeVisible();
  await expect(reader.getByText('after the turn ended')).toBeVisible();
  await expect(reader).toContainText('Never sent to the agent.');
  // The reader stays in the composer's column and close to its top edge.
  const r = (await reader.boundingBox())!;
  const view = page.viewportSize()!;
  expect(r.x).toBeGreaterThanOrEqual(composer.x - 1);
  expect(r.x + r.width).toBeLessThanOrEqual(composer.x + composer.width + 1);
  expect(r.y + r.height).toBeLessThanOrEqual(composer.y + composer.height);
  expect(r.y + r.height).toBeGreaterThan(composer.y - 120);
  expect(r.x).toBeGreaterThanOrEqual(0);
  expect(r.x + r.width).toBeLessThanOrEqual(view.width);
  expect(r.y + r.height).toBeLessThanOrEqual(view.height);
  await page.keyboard.press('Escape');
  await expect(reader).toBeHidden();
  await expect(box).toHaveValue('');
  await expect(tag).toHaveCount(0);

  // The turn's details carry a chip; the conversation has no new message and the agent was asked nothing.
  await toggleDetails(turnDetails(page));
  await expect(conv.getByRole('button', { name: '1 aside in this turn' })).toBeVisible();
  await expect(conv.getByRole('article', { name: 'Your message' })).toHaveCount(1);
  await expect(conv.getByText('what was the topic?')).toHaveCount(0);
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(model.served().map((s) => s.fixture)).toEqual(['reply main topic', 'aside what was the topic?']);
  expect(model.served()[1].request.tools ?? []).toHaveLength(0);

  // Kept with the Thread: a bare /btw lists it after a reload, and the next turn's model request has none of it.
  await page.reload();
  await expect(conv.getByText('The main answer.')).toBeVisible();
  await box.fill('/btw');
  await page.getByRole('button', { name: 'Show asides', exact: true }).click();
  await expect(reader.getByText('The topic was the main one.')).toBeVisible();
  await page.keyboard.press('Escape');
  model.reply('next question', 'The next answer.');
  await send(page, 'next question');
  await expect(conv.getByText('The next answer.')).toBeVisible();
  expect(JSON.stringify(model.served().at(-1)!.request.messages)).not.toContain('The topic was the main one.');
});

/**
 * Shows the page every Thread with a 50-credit budget as at that budget. The pack cannot reach one for real: its model
 * spends no AI credits and its CLI reads no account quota. So the summaries are rewritten on their way to the page, in
 * the answers to its requests and in the event stream alike; the service still holds the budget as unspent.
 */
async function showBudgetReached(page: Page) {
  const reached = (text: string) =>
    text.replaceAll(
      '"budget":{"credits":50,"spent":0,"left":50',
      '"budget":{"credits":50,"spent":50,"left":0,"reached":true',
    );
  await page.route('**/api/sessions**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: reached(await response.text()) });
  });
  // The stream's bytes, one byte a character (latin1), so a frame is rewritten without decoding it.
  await page.routeWebSocket(/\/api\/events\/socket/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => ws.send(typeof m === 'string' ? m : Buffer.from(reached(m.toString('latin1')), 'latin1')));
    ws.onMessage((m) => server.send(m));
  });
}

test('at a reached budget /btw with a question is blocked with the reason and the draft kept; a bare /btw still shows the kept asides', async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('main topic', 'The main answer.');
  aside(uam, 'asked under the budget', 'Answered under the budget.');
  const id = (await startThread(page, project, 'main topic')).split('#task=')[1];
  await expect(threadState(page, 'Finished')).toBeVisible();
  await uam.api('PATCH', `/api/sessions/${id}`, { budget: { credits: 50, quota_percent: 0 } });
  // With room in the budget an aside is asked, and kept with the Thread.
  const box = messageBox(page);
  await box.fill('/btw asked under the budget');
  await page.getByRole('button', { name: 'Ask aside', exact: true }).click();
  const reader = page.getByRole('dialog', { name: 'Asides in this thread' });
  await expect(reader.getByText('Answered under the budget.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(reader).toBeHidden();

  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/aside')) asked.push(r.postData() ?? '');
  });
  await showBudgetReached(page);
  await page.reload();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'Budget reached. Your draft is kept; raise or remove the budget to send it.' }),
  ).toBeVisible();
  // The header and the tab say the Thread is held at its budget, not that a reply is welcome.
  await expect(threadState(page, 'Budget reached')).toBeVisible();
  await expect(threadState(page, 'Budget reached')).not.toContainText('You can reply');
  await expect(page).toHaveTitle(/· Budget reached$/);
  await box.fill('/btw what is left?');
  const ask = page.getByRole('button', { name: 'Ask aside. The budget is reached', exact: true });
  await expect(ask).toHaveAttribute('aria-disabled', 'true');
  await ask.click({ force: true });
  await box.press('Enter');
  await expect(box).toHaveValue('/btw what is left?');
  await expect(reader).toBeHidden();
  expect(asked).toEqual([]);

  // A bare /btw asks nothing: it lists the asides kept so far.
  await box.fill('/btw');
  await page.getByRole('button', { name: 'Show asides', exact: true }).click();
  await expect(reader.getByText('Answered under the budget.')).toBeVisible();
  expect(asked).toEqual([]);
  expect(model.served().map((s) => s.fixture)).toEqual(['reply main topic', 'aside asked under the budget']);
});

test('a command list that fails to load holds slash input and offers Retry commands', async ({
  page,
  project,
  model,
}) => {
  model.reply('before the outage', 'Ready.');
  await startThread(page, project, 'before the outage');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);

  let fail = true;
  await page.route('**/api/sessions/*/commands', (route) =>
    fail ? route.fulfill({ status: 500, json: { error: 'the catalogue is away' } }) : route.continue(),
  );
  const box = messageBox(page);
  await box.click();
  await page.keyboard.type('/compact');
  const retry = page.getByRole('button', { name: 'Retry commands' });
  await expect(retry).toBeVisible();
  await expect(page.getByRole('alert').filter({ has: retry })).toContainText(/the catalogue is away/i);
  // Held: neither Enter nor Send hands the text to the model as a prompt.
  await expect(
    page.getByRole('button', { name: 'Send. Commands could not be loaded. Retry the command list.' }),
  ).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(box).toHaveValue('/compact');
  await expect(conv.getByRole('article', { name: 'Your message' })).toHaveCount(1);

  fail = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect(
    page.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: /^\/compact\. / }),
  ).toBeVisible();
  await expect(box).toHaveValue('/compact');
  await expect(conv.getByRole('article', { name: 'Your message' })).toHaveCount(1);
  expect(model.served()).toHaveLength(1);
});
