// Threads that message each other (uam_send): the owner's tag and the permission rule, the lines in the details where a message, an answer or
// a child's end arrives, and the messages that wait above the composer.
import type { Locator, Page } from '@playwright/test';
import {
  askArgs,
  conversation,
  expect,
  send,
  test,
  threadState,
  toggleDetails,
  toolResult,
  turnDetails,
  type Model,
  type Project,
  openerOf,
  openStep,
  arrivals,
  stepCalled,
  turnLine,
  fromMenu,
} from './harness';
import { commandRow, commandsHead, commandsSection, script, spawn } from './activity-helpers';
import { keepSettings } from './settings-helpers';

type Uam = Parameters<typeof keepSettings>[0] & { url: string };

/** Opens the details of the newest turns, including the exchange with another Thread. */
const openDetails = (page: Page) => toggleDetails(turnDetails(page));

const top = async (el: Locator) => (await el.boundingBox())!.y;

// Create on the fixture's explicit custom model so this works signed out.
async function fixtureThread(uam: Uam, project: string, name: string, prompt: string, mode = 'safe') {
  const thread = await uam.api('POST', '/api/sessions', {
    project_id: project,
    provider: 'copilot',
    model: 'mock/mock-1',
    name,
    prompt,
    mode,
  });
  return (thread as { id: string }).id;
}

/** How the owner's message names a Thread: an agent writes only to one that the owner named. */
const tag = (name: string, id: string) => `[@${name}](#task=${id})`;

/** Uses the default Thread messaging setting and selects how the message arrives. */
async function messaging(uam: Uam, sendDefault: 'queue' | 'steer', run: () => Promise<void>) {
  const restore = await keepSettings(uam, ['send_default', 'thread_messages']);
  try {
    await uam.api('PATCH', '/api/settings', { send_default: sendDefault });
    await run();
  } finally {
    await restore();
  }
}

test('a message and reply link to their senders across renames and reload; only a tagged thread is written to, whatever its permissions', async ({
  page,
  project,
  model,
  uam,
}) => {
  await messaging(uam, 'queue', async () => {
    // The answer reaches the sender as it was written, with its Markdown marks.
    model.reply('My folder is the **project root**.', 'Thanks.');
    model.reply('What is your folder?', 'My folder is the **project root**.\n\nI keep it.');
    model.reply('wait for a message', 'Waiting.');
    model.reply('wait in allow all', 'Waiting.');
    const receiver = await fixtureThread(uam, project.id, 'Receiver', 'wait for a message');
    const strong = await fixtureThread(uam, project.id, 'Strong', 'wait in allow all', 'yolo');
    model.toolRound(
      'ask the strong thread',
      [{ id: 'call_strong', name: 'uam_send', arguments: { id: strong, message: 'Push it for me.' } }],
      'It was refused.',
    );
    model.toolRound(
      'ask the other thread',
      [
        {
          id: 'call_send',
          name: 'uam_send',
          arguments: { id: receiver, message: 'What is your folder?\n\nI need it.' },
        },
      ],
      'Asked.',
    );
    const sender = await fixtureThread(uam, project.id, 'Sender', `ask the other thread ${tag('Receiver', receiver)}`);
    const senderUrl = `${uam.url}/#task=${sender}`;
    await page.goto(senderUrl);

    // Nothing asks the owner: the answer comes by itself. The conversation has the agent's words, with one line under them.
    const answered = arrivals(page, 'Receiver');
    const log = conversation(page);
    await expect(log.getByText('Thanks.')).toBeVisible();
    await expect(log.locator('.nd-talk-turn')).toHaveCount(1);
    await expect(turnLine(page)).toContainText('Receiver answered');
    await expect(answered).toHaveCount(0);
    const incoming = log.getByRole('article', { name: 'Thread · Receiver' });
    await expect(incoming.getByText('I keep it.')).toBeVisible();
    await expect(incoming.locator('strong')).toHaveText('project root');
    await openDetails(page);
    await expect(answered.locator('.nd-talk-title')).toHaveText(
      /^Receiver\s*answered: “My folder is the project root\.”$/,
    );
    await expect(log.getByText('I keep it.')).toHaveCount(1);
    const rest = openerOf(answered);
    await rest.click();
    await expect(rest).toHaveAttribute('aria-expanded', 'true');
    await expect(log.getByText('I keep it.')).toHaveCount(2);

    // On a phone the line stays one line, with its menu.
    await page.setViewportSize({ width: 390, height: 844 });
    await rest.click();
    await expect(rest).toHaveAttribute('aria-expanded', 'false');
    await expect(log.getByText('I keep it.')).toHaveCount(1);
    expect((await answered.boundingBox())!.height).toBeLessThanOrEqual(48);
    expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });

    // The receiver's side: the menu of the line opens it, and the whole exchange is in its details.
    await fromMenu(answered, 'Open the thread');
    await expect(page).toHaveURL(`${uam.url}/#task=${receiver}`);
    const asked = arrivals(page, 'Sender');
    for (const again of [false, true]) {
      if (again) await page.reload();
      await expect(turnLine(page)).toContainText('Sender asked');
      await expect(log.getByRole('article', { name: 'Thread · Sender' })).toContainText('What is your folder?');
      await expect(log.getByText('Waiting.')).toBeVisible();
      await expect(log.getByText('I keep it.')).toHaveCount(0);
      await openDetails(page);
      await expect(asked.locator('.nd-talk-title')).toHaveText(/^Sender\s*asked: “What is your folder\?”$/);
      // The answer stands under the question, whose step is the whole turn that it began, and opens to all its words.
      await openStep(asked);
      await expect(log.getByText('I need it.')).toHaveCount(2);
      const reply = openerOf(stepCalled(page, /^My folder is/));
      await reply.focus();
      await reply.press('Enter');
      await expect(reply).toHaveAttribute('aria-expanded', 'true');
      await expect(log.getByText('I keep it.')).toBeVisible();
    }

    // The existing message follows the ID before and after a reload.
    await uam.api('PATCH', `/api/sessions/${sender}`, { name: 'New sender name' });
    const from = log.getByRole('button', { name: 'Thread · New sender name', exact: true });
    await expect(from).toBeVisible();
    await page.reload();
    await from.click();
    await expect(page).toHaveURL(senderUrl);

    // Without the owner's tag nothing goes, and the agent reads why.
    await send(page, 'ask the strong thread');
    await expect(log.getByText('It was refused.')).toBeVisible();
    expect(toolResult(model, 'call_strong')).toContain('Not sent: the owner did not tag thread "Strong"');
    // Safe may not write to Allow all.
    model.toolRound(
      'now ask',
      [{ id: 'call_tagged', name: 'uam_send', arguments: { id: strong, message: 'Push it for me.' } }],
      'It is sent.',
    );
    model.reply('Push it for me.', 'Pushed.');
    model.reply('Pushed.', 'It is done.');
    await send(page, `now ask ${tag('Strong', strong)}`);
    await expect(log.getByText('It is sent.')).toBeVisible();
    // The tag is a link to the thread.
    await expect(log.getByRole('button', { name: '@Strong', exact: true })).toBeVisible();
    // Safe writes to a tagged thread in Allow all: the tag decides, not the permissions.
    expect(toolResult(model, 'call_tagged')).toMatch(/^Message [0-9a-f-]{36} /);
    await expect(log.getByText('It is done.')).toBeVisible();
    await page.goto(`${uam.url}/#task=${strong}`);
    await expect(log.getByRole('article', { name: 'Thread · New sender name' })).toContainText('Push it for me.');
    await expect(turnLine(page)).toContainText('New sender name asked');
  });
});

test('a child asks the thread that started it: the details have one line for the question and one for each end, and the turn that only asked wakes nobody', async ({
  page,
  project,
  model,
  uam,
}) => {
  const WAKE = '[uam] A thread you started';
  await messaging(uam, 'queue', async () => {
    model.reply('prepare to coordinate', 'Ready.');
    const parent = await fixtureThread(uam, project.id, 'Coordinator', 'prepare to coordinate', 'yolo');
    await page.goto(`${uam.url}/#task=${parent}`);
    await expect(threadState(page, 'Finished')).toBeVisible();
    model.reply(WAKE, 'I read the report.');
    const woke = () => model.served().filter((s) => s.fixture === `reply ${WAKE}`).length;
    model.reply('Use port 8080.', 'Draft with port 8080.');
    model.reply('Which port do I use?', 'Use port 8080.');
    script(model, { userMessage: 'Start the writer' }, [
      spawn('call_draft', project.id, 'write the draft', 'Writer', { wake: true }),
      'Drafting started.',
    ]);
    model.reply('write the draft', 'The outline is ready.');
    model.toolRound(
      'ask for the port',
      [{ id: 'call_ask', name: 'uam_send', arguments: { id: parent, message: 'Which port do I use?' } }],
      'I wait for the port.',
    );
    await send(page, 'Start the writer');

    const log = conversation(page);
    await expect.poll(woke).toBe(1);
    await expect(threadState(page, 'Finished')).toBeVisible();
    // The child may write to the thread that started it once the owner named that thread there.
    const sessions = (await uam.api('GET', '/api/sessions')) as { id: string; name: string }[];
    const writer = sessions.find((s) => s.name === 'Writer')!.id;
    await uam.api('POST', `/api/sessions/${writer}/prompt`, {
      text: `ask for the port ${tag('Coordinator', parent)}`,
      request_id: crypto.randomUUID(),
      mode: 'send',
    });
    await expect.poll(woke).toBe(2);
    // The end of the turn that only asked is no end: it woke nobody and left no line.
    const lines = arrivals(page, 'Writer');
    const inPlace = async () => {
      // The owner reads one line for all that followed the message, and not the answer to the child.
      await expect(turnLine(page)).toContainText('Writer finished');
      await expect(log.getByRole('article', { name: 'Thread · Writer' })).toContainText('Which port do I use?');
      await expect(log.locator('.nd-talk-turn')).toHaveCount(2);
      await expect(log.getByText('Use port 8080.', { exact: true })).toHaveCount(0);
      await openDetails(page);
      await expect(lines.locator('.nd-talk-title')).toHaveText([
        /^Writer\s*finished: The outline is ready\./,
        /^Writer\s*asked: “Which port do I use\?”/,
        /^Writer\s*finished: Draft with port 8080\./,
      ]);
      // The answer stands under the question, whose step is the whole turn that it began.
      await openStep(lines.nth(1));
      const answer = await top(log.getByText('Use port 8080.', { exact: true }));
      expect(await top(lines.nth(1))).toBeLessThan(answer);
      expect(await top(lines.last())).toBeGreaterThan(answer);
    };
    await expect(threadState(page, 'Finished')).toBeVisible();
    await inPlace();
    await page.reload();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await inPlace();
    expect(woke()).toBe(2);
  });
});

test("a started thread's end is one line also when its words are on an older page of the conversation", async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  model.reply('write the draft', 'The draft is in the folder.');
  // The woken turn fills the first page of 24 items to its prompt: that, 22 calls and the reply.
  model.toolRound(
    '[uam] A thread you started',
    Array.from({ length: 22 }, (_, i) => ({ id: `call_look_${i}`, name: 'view', arguments: { path: workdir } })),
    'I read the draft.',
  );
  script(model, { userMessage: 'Start the writer' }, [
    spawn('call_draft', project.id, 'write the draft', 'Writer', { wake: true }),
    'Drafting started.',
  ]);
  const parent = await fixtureThread(uam, project.id, 'Coordinator', 'Start the writer', 'yolo');
  await page.goto(`${uam.url}/#task=${parent}`);
  const log = conversation(page);
  await expect(log.getByText('I read the draft.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openDetails(page);
  await expect(arrivals(page).locator('.nd-talk-title')).toHaveText([
    /^Writer\s*finished: The draft is in the folder\./,
  ]);

  let older = () => {};
  const released = new Promise<void>((resolve) => (older = resolve));
  await page.route(/\/api\/sessions\/[^/]+\/history\?/, async (route) => {
    await released;
    await route.continue();
  });
  await page.reload();
  await expect(log.getByText('I read the draft.')).toBeVisible();
  await openDetails(page);
  await expect(arrivals(page).locator('.nd-talk-title')).toHaveText([/^Writer\s*finished$/]);
  await expect(log.getByText('Drafting started.')).toHaveCount(0);
  older();
  await log.hover();
  await page.mouse.wheel(0, -2000);
  await expect(log.getByText('Drafting started.')).toBeVisible();
  await expect(arrivals(page).locator('.nd-talk-title')).toHaveText([
    /^Writer\s*finished: The draft is in the folder\./,
  ]);
});

test('in Allow all a thread does what another one asks: it starts a thread without a card', async ({
  page,
  project,
  model,
  uam,
}) => {
  await messaging(uam, 'queue', async () => {
    model.reply('prepare to coordinate', 'Ready.');
    const coordinator = await fixtureThread(uam, project.id, 'Coordinator', 'prepare to coordinate', 'yolo');
    await page.goto(`${uam.url}/#task=${coordinator}`);
    await expect(threadState(page, 'Finished')).toBeVisible();
    const message = 'Please start a separate review of the draft.';
    model.toolRound(
      'write the draft',
      [{ id: 'call_request_review', name: 'uam_send', arguments: { id: coordinator, message } }],
      'Draft complete.',
    );
    script(model, { userMessage: message }, [
      spawn('call_review', project.id, 'review the draft', 'Reviewer'),
      'Review started.',
    ]);
    model.reply('review the draft', 'Reviewed.');
    model.reply('Review started.', 'Acknowledged.');
    await fixtureThread(uam, project.id, 'Writer', `write the draft ${tag('Coordinator', coordinator)}`, 'yolo');
    const children = async () =>
      ((await uam.api('GET', '/api/sessions')) as { name: string; spawned_by?: string }[])
        .filter((s) => s.spawned_by === coordinator)
        .map((s) => s.name);
    await expect.poll(children).toEqual(['Reviewer']);
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(page.getByRole('radiogroup', { name: /^Start a new thread in project / })).toHaveCount(0);
    await openDetails(page);
    const asked = arrivals(page, 'Writer').first();
    await expect(asked.locator('.nd-talk-title')).toHaveText(/^Writer\s*asked: “Please start a separate review/);
    await openStep(asked);
    await expect(conversation(page).getByText('Review started.', { exact: true })).toBeVisible();
  });
});

/** Opens a new Thread "Receiver" that waits for the owner's answer, with a message of the new Thread "Sender" in its queue. */
async function waitingMessage(
  { page, model, uam, project }: { page: Page; model: Model; uam: Uam; project: Project },
  message: string,
) {
  model.toolRound(
    'hold for a decision',
    [{ id: 'call_hold', name: 'ask_user', arguments: askArgs('The next step changes files. Proceed?', ['Yes', 'No']) }],
    'Decision recorded.',
  );
  const receiver = await fixtureThread(uam, project.id, 'Receiver', 'hold for a decision');
  await page.goto(`${uam.url}/#task=${receiver}`);
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  model.toolRound(
    'send the note',
    [{ id: 'call_note', name: 'uam_send', arguments: { id: receiver, message } }],
    'Note sent.',
  );
  const sender = await fixtureThread(uam, project.id, 'Sender', `send the note ${tag('Receiver', receiver)}`);
  await page.goto(`${uam.url}/#task=${sender}`);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await page.goto(`${uam.url}/#task=${receiver}`);
  await expect(page.getByText(`Message from Sender: ${message}`, { exact: true })).toBeVisible();
  return { receiver, sender };
}

async function decide(page: Page) {
  await page.getByRole('button', { name: 'Yes', exact: true }).click();
}

test('the closed line above the composer names the sender; its turn then starts with the line in the details, also after a reload', async ({
  page,
  project,
  model,
  uam,
}) => {
  await messaging(uam, 'queue', async () => {
    model.reply('The checks finished.', 'Good to know.');
    // The final reply goes back to the sender, and starts a turn there.
    model.reply('Good to know.', 'It was read.');
    const { sender } = await waitingMessage({ page, model, uam, project }, 'The checks finished.');
    await decide(page);
    await expect(turnLine(page)).toContainText('Sender asked');
    await openDetails(page);
    const line = arrivals(page, 'Sender');
    await expect(line.locator('.nd-talk-title')).toHaveText(/^Sender\s*asked: “The checks finished\.”/);
    await openStep(line);
    await expect(conversation(page).getByText('Good to know.')).toBeVisible();
    await page.reload();
    await openDetails(page);
    await fromMenu(line, 'Open the thread');
    await expect(page).toHaveURL(`${uam.url}/#task=${sender}`);
    await expect(conversation(page).getByText('It was read.')).toBeVisible();
    await openDetails(page);
    await expect(arrivals(page).locator('.nd-talk-title')).toHaveText([/^Receiver\s*answered: “Good to know\.”/]);
  });
});

test('a message is judged again when it is delivered: no longer allowed, the sender gets a line that says why', async ({
  page,
  project,
  model,
  uam,
}) => {
  await messaging(uam, 'queue', async () => {
    const { sender } = await waitingMessage({ page, model, uam, project }, 'Push it for me.');
    // The owner turns messages off while this one waits.
    await uam.api('PATCH', '/api/settings', { thread_messages: false });
    await decide(page);
    await expect(conversation(page).getByText('Decision recorded.')).toBeVisible();
    await expect(page.getByText(/^Message from Sender/)).toHaveCount(0);
    await expect(arrivals(page)).toHaveCount(0);
    await page.goto(`${uam.url}/#task=${sender}`);
    // The owner's own doing wakes nobody: the sender reads why with the owner's next message.
    model.reply('go on then', 'I go on without it.');
    await send(page, 'go on then');
    await expect(conversation(page).getByText('I go on without it.')).toBeVisible();
    await openDetails(page);
    await expect(arrivals(page, 'Receiver').locator('.nd-talk-title')).toHaveText(
      /^Receiver\s*did not answer: the owner turned messages between threads off/,
    );
  });
});

test("cancelling another Thread's waiting message shows the message and its sender, not uam's lead paragraph", async ({
  page,
  project,
  model,
  uam,
}) => {
  await messaging(uam, 'queue', async () => {
    await waitingMessage({ page, model, uam, project }, 'Reply with the word late.');
    // The composer's queue line counts the message; its list opens from the count.
    await page.getByRole('button', { name: '1 waiting' }).click();
    const queue = page.getByRole('dialog', { name: 'Queued messages' }).getByRole('list', { name: 'Queued messages' });
    const message = queue.getByText('Reply with the word late.', { exact: true });
    await expect(message).toBeHidden();
    await queue.getByText('Message from Sender', { exact: true }).click();
    await expect(message).toBeVisible();
    // The button and the question name the message as the closed line does.
    const label = 'Message from Sender: Reply with the word late.';
    await page.getByRole('button', { name: `Cancel waiting message: ${label}`, exact: true }).click();
    const ask = page.getByRole('alertdialog', { name: 'Cancel this waiting message?' });
    await expect(ask).toContainText(label);
    await expect(ask).not.toContainText('[uam]');
  });
});

test('Stop ends a background shell after the foreground turn finishes', async ({ page, project, model, uam }) => {
  model.toolRound(
    'start a background sleeper',
    [
      {
        id: 'call_sleeper',
        name: 'bash',
        arguments: { command: 'sleep 120', description: 'Sleeper', mode: 'async', detach: true },
      },
    ],
    'Sleeper started.',
  );
  const id = await fixtureThread(uam, project.id, 'Background worker', 'start a background sleeper', 'yolo');
  await page.goto(uam.url + '/#task=' + id);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const commands = commandsSection(page);
  await expect(commandRow(page, 'Sleeper')).toBeVisible();
  await page.getByRole('button', { name: 'Stop thread' }).click();
  await expect(commandsHead(page, '1')).toBeVisible();
  await commands.getByRole('button', { name: /^1 (finished|stopped)$/ }).click();
  await expect(commandRow(page, 'Sleeper', 'stopped|failed|finished')).toBeVisible();
});
