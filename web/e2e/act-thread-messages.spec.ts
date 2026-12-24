// Threads that message each other (uam_send): the permission rule, the quiet lines where a message, an answer or a
// child's end arrives, and the messages that wait above the composer.
import type { Locator, Page } from '@playwright/test';
import {
  askArgs,
  conversation,
  expect,
  send,
  test,
  threadState,
  toolResult,
  type Model,
  type Project,
} from './harness';
import { agentsSection, script, spawn } from './activity-helpers';
import { keepSettings } from './settings-helpers';

type Uam = Parameters<typeof keepSettings>[0] & { url: string };

/** The quiet lines of the open conversation, by the name each starts with. */
const arrivals = (page: Page, name?: string) => {
  const lines = conversation(page).locator('[data-arrival]');
  return name ? lines.filter({ has: page.getByRole('button', { name, exact: true }) }) : lines;
};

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

/** Turns Thread messaging on for `run`. */
async function messaging(uam: Uam, sendDefault: 'queue' | 'steer', run: () => Promise<void>) {
  const restore = await keepSettings(uam, ['thread_messages', 'send_default']);
  try {
    await uam.api('PATCH', '/api/settings', { thread_messages: true, send_default: sendDefault });
    await run();
  } finally {
    await restore();
  }
}

test('a message and its answer are one quiet line each; a thread with more permissions is not written to', async ({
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
    const sender = await fixtureThread(uam, project.id, 'Sender', 'ask the other thread');
    const senderUrl = `${uam.url}/#task=${sender}`;
    await page.goto(senderUrl);

    // Nothing asks the owner: the answer comes by itself, before the words that follow from it.
    const answered = arrivals(page, 'Receiver');
    await expect(answered).toHaveText(/^Receiver\s*answered: “My folder is the project root\.”\s*\d/);
    const log = conversation(page);
    await expect(log.getByText('Thanks.')).toBeVisible();
    await expect(log.getByText('I keep it.')).toHaveCount(0);
    const rest = answered.getByRole('button', { name: /^Receiver answered: / });
    await rest.click();
    await expect(rest).toHaveAttribute('aria-expanded', 'true');
    await expect(log.getByText('I keep it.')).toBeVisible();

    // On a phone the line stays one line, and both of its controls take a finger.
    await page.setViewportSize({ width: 390, height: 844 });
    await rest.click();
    await expect(log.getByText('I keep it.')).toHaveCount(0);
    expect((await answered.boundingBox())!.height).toBeLessThanOrEqual(48);
    expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });

    // The receiver's side: the name opens the sender, and the answer reads as each other reply.
    await answered.getByRole('button', { name: 'Receiver', exact: true }).click();
    await expect(page).toHaveURL(`${uam.url}/#task=${receiver}`);
    const asked = arrivals(page, 'Sender');
    await expect(asked).toHaveText(/^Sender\s*asked: “What is your folder\?”\s*\d/);
    await expect(log.getByText('I keep it.')).toBeVisible();
    await page.reload();
    await expect(asked).toBeVisible();
    await expect(log.getByText('I keep it.')).toBeVisible();

    // Safe may not write to Allow all: the agent reads why, and nothing reaches the thread.
    await page.goto(senderUrl);
    await send(page, 'ask the strong thread');
    await expect(log.getByText('It was refused.')).toBeVisible();
    expect(toolResult(model, 'call_strong')).toContain(
      'Not sent: thread "Strong" has more permissions (Allow all) than this thread (Safe), and a thread can write only to one with the same or fewer',
    );
    await page.goto(`${uam.url}/#task=${strong}`);
    await expect(log.getByText('Waiting.')).toBeVisible();
    await expect(arrivals(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /waiting$/ })).toHaveCount(0);
  });
});

test('a child asks the thread that started it: one line for the question, one for its end, and one wake in all', async ({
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
    model.reply(WAKE, 'The draft is ready.');
    model.reply('Use port 8080.', 'Draft with port 8080.');
    model.reply('Which port do I use?', 'Use port 8080.');
    script(model, { userMessage: 'Start the writer' }, [
      spawn('call_draft', project.id, 'write the draft', 'Writer', { wake: true }),
      'Drafting started.',
    ]);
    model.toolRound(
      'write the draft',
      [{ id: 'call_ask', name: 'uam_send', arguments: { id: parent, message: 'Which port do I use?' } }],
      'I wait for the port.',
    );
    await send(page, 'Start the writer');

    const log = conversation(page);
    await expect(log.getByText('The draft is ready.')).toBeVisible();
    // The end of the turn that only asked is no end: it woke nobody and left no line.
    const lines = arrivals(page, 'Writer');
    const inPlace = async () => {
      await expect(lines).toHaveText([
        /^Writer\s*asked: “Which port do I use\?”/,
        /^Writer\s*finished: Draft with port 8080\./,
      ]);
      // Each stands under the end of the turn before it and over the words that follow from it.
      const answer = await top(log.getByText('Use port 8080.', { exact: true }));
      const reply = log.locator('[data-reply]').filter({ has: page.getByText('Use port 8080.', { exact: true }) });
      const turnEnd = await top(reply.locator('[data-turn-end]'));
      const end = await top(lines.last());
      expect(await top(lines.first())).toBeLessThan(answer);
      expect(turnEnd).toBeGreaterThan(answer);
      expect(end).toBeGreaterThan(turnEnd);
      expect(await top(log.getByText('The draft is ready.'))).toBeGreaterThan(end);
    };
    await expect(threadState(page, 'Finished')).toBeVisible();
    await inPlace();
    await page.reload();
    await expect(log.getByText('The draft is ready.')).toBeVisible();
    await inPlace();
    expect(model.served().filter((s) => s.fixture === `reply ${WAKE}`)).toHaveLength(1);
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
  await expect(arrivals(page)).toHaveText([/^Writer\s*finished: The draft is in the folder\./]);

  let older = () => {};
  const released = new Promise<void>((resolve) => (older = resolve));
  await page.route(/\/api\/sessions\/[^/]+\/history\?/, async (route) => {
    await released;
    await route.continue();
  });
  await page.reload();
  await expect(log.getByText('I read the draft.')).toBeVisible();
  await expect(arrivals(page)).toHaveText([/^Writer\s*finished\s*\d/]);
  await expect(log.getByText('Drafting started.')).toHaveCount(0);
  older();
  await log.hover();
  await page.mouse.wheel(0, -2000);
  await expect(log.getByText('Drafting started.')).toBeVisible();
  await expect(arrivals(page)).toHaveText([/^Writer\s*finished: The draft is in the folder\./]);
});

test('a child request cannot launch a sibling without owner confirmation in Allow all', async ({
  page,
  project,
  model,
  uam,
}) => {
  await messaging(uam, 'queue', async () => {
    model.reply('prepare to coordinate', 'Ready.');
    const parent = await fixtureThread(uam, project.id, 'Coordinator', 'prepare to coordinate', 'yolo');
    await page.goto(`${uam.url}/#task=${parent}`);
    await expect(threadState(page, 'Finished')).toBeVisible();
    const message = 'Please start a separate review of the draft.';
    script(model, { userMessage: 'Start thread' }, [
      spawn('call_draft', project.id, 'write the draft', 'Writer'),
      'Drafting started.',
    ]);
    model.toolRound(
      'write the draft',
      [{ id: 'call_request_review', name: 'uam_send', arguments: { id: parent, message } }],
      'Draft complete.',
    );
    script(model, { userMessage: message }, [
      spawn('call_review', project.id, 'review the draft', 'Reviewer'),
      'Review started.',
    ]);
    model.reply('review the draft', 'Reviewed.');
    model.reply('Review started.', 'Acknowledged.');
    await send(page, 'Start thread');
    const card = page.getByRole('group', { name: /^Start a new thread in project / });
    await expect(card).toHaveAccessibleName(/review the draft/);
    const children = async () =>
      ((await uam.api('GET', '/api/sessions')) as { name: string; spawned_by?: string }[])
        .filter((s) => s.spawned_by === parent)
        .map((s) => s.name)
        .sort();
    expect(await children()).toEqual(['Writer']);
    await card.getByRole('radio', { name: 'Start thread' }).check();
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect(conversation(page).getByText('Review started.', { exact: true })).toBeVisible();
    await expect(arrivals(page, 'Writer').first()).toHaveText(/^Writer\s*asked: “Please start a separate review/);
    expect(await children()).toEqual(['Reviewer', 'Writer']);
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
  const sender = await fixtureThread(uam, project.id, 'Sender', 'send the note');
  await page.goto(`${uam.url}/#task=${sender}`);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await page.goto(`${uam.url}/#task=${receiver}`);
  await expect(page.getByText(`Message from Sender: ${message}`, { exact: true })).toBeVisible();
  return { receiver, sender };
}

async function decide(page: Page) {
  await page.getByRole('radio', { name: 'Yes', exact: true }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
}

test('the closed line above the composer names the sender; its turn then starts with the line, also after a reload', async ({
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
    await expect(conversation(page).getByText('Good to know.')).toBeVisible();
    const line = arrivals(page, 'Sender');
    await expect(line).toHaveText(/^Sender\s*asked: “The checks finished\.”/);
    await page.reload();
    await line.getByRole('button', { name: 'Sender', exact: true }).click();
    await expect(page).toHaveURL(`${uam.url}/#task=${sender}`);
    await expect(conversation(page).getByText('It was read.')).toBeVisible();
    await expect(arrivals(page)).toHaveText([/^Receiver\s*answered: “Good to know\.”/]);
  });
});

test('a message is judged again when it is delivered: no longer allowed, the sender gets a line that says why', async ({
  page,
  project,
  model,
  uam,
}) => {
  await messaging(uam, 'queue', async () => {
    model.reply('[uam] A thread you started', 'I go on without it.');
    const { receiver, sender } = await waitingMessage({ page, model, uam, project }, 'Push it for me.');
    await uam.api('PATCH', `/api/sessions/${receiver}`, { mode: 'yolo' });
    await decide(page);
    await expect(conversation(page).getByText('Decision recorded.')).toBeVisible();
    await expect(page.getByText(/^Message from Sender/)).toHaveCount(0);
    await expect(arrivals(page)).toHaveCount(0);
    await page.goto(`${uam.url}/#task=${sender}`);
    await expect(conversation(page).getByText('I go on without it.')).toBeVisible();
    await expect(arrivals(page, 'Receiver')).toHaveText(
      /^Receiver\s*did not answer: thread "Receiver" has more permissions/,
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
  const agents = agentsSection(page);
  await expect(
    agents.getByRole('button', { name: /^Sleeper .*background command, running\. Show its output$/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Stop thread' }).click();
  await expect(agents.getByRole('button', { name: /^Agents 1 command ?\. Show the subagents$/ })).toBeVisible();
  await agents.getByRole('button', { name: /^1 (finished|stopped)$/ }).click();
  await expect(
    agents.getByRole('button', { name: /^Sleeper .*background command, (stopped|failed|finished)\. Show its output$/ }),
  ).toBeVisible();
});
