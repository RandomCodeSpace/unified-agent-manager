// Threads that message each other (uam_send): the strip's linked threads badge and its reader.
import { askArgs, expect, send, startThread, test, threadState } from './harness';
import { agentsSection, script, spawn } from './activity-helpers';
import { keepSettings } from './settings-helpers';

test('a held message shows on the strip badge; its reader allows it, then keeps its history after unlink', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['thread_messages']);
  try {
    await uam.api('PATCH', '/api/settings', { thread_messages: true });
    // Allowed, the message starts a turn in the receiver, whose reply starts one here. Both quote the sending Thread's
    // title, which is its first prompt until the background title comes, so their scripts are registered before the prompts'.
    model.reply('My folder is the project root.', 'Thanks.');
    model.reply('what is your folder?', 'My folder is the project root.');
    model.reply('wait for a message', 'Waiting.');
    const receiver = (await startThread(page, project, 'wait for a message')).split('#task=')[1];
    await expect(threadState(page, 'Finished')).toBeVisible();

    model.toolRound(
      'ask the other thread',
      [{ id: 'call_send', name: 'uam_send', arguments: { id: receiver, message: 'what is your folder?' } }],
      'Asked.',
    );
    await startThread(page, project, 'ask the other thread');
    await expect(threadState(page, 'Finished')).toBeVisible();

    // The first message between two threads waits for the owner: one badge on the strip, nothing in the conversation.
    const badge = page.getByRole('button', { name: 'Linked threads, 1, 1 waiting' });
    await expect(badge).toBeVisible();
    await expect(page.getByRole('log').getByText('Message waiting')).toHaveCount(0);
    await badge.click();
    const reader = page.getByRole('dialog', { name: 'Linked threads' });
    await expect(reader.getByText('what is your folder?')).toBeVisible();
    await reader.getByRole('group', { name: 'Deliveries to allow' }).getByRole('button', { name: 'More' }).click();
    const allow = page.waitForRequest(
      (r) => r.method() === 'POST' && /\/api\/message-pairs\/[^/]+\/allow$/.test(r.url()),
    );
    await reader.getByRole('button', { name: 'Allow 8' }).click();
    expect((await allow).postDataJSON()).toEqual({ link: false, limit: 8, message_id: expect.any(String) });

    // Allowed: the pair is a row with its deliveries, and the badge no longer says one waits.
    await expect(reader.getByText('Message waiting')).toHaveCount(0);
    await expect(reader.getByRole('group', { name: 'Deliveries allowed' })).toBeVisible();
    await reader.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: 'Linked threads, 1' })).toBeVisible();
    await expect(page.getByRole('log').getByText('Thanks.')).toBeVisible();
    await page.getByRole('button', { name: 'Linked threads, 1' }).click();
    await reader.getByRole('button', { name: 'Unlink', exact: true }).click();
    await reader.getByText('Ended', { exact: true }).click();
    await expect(reader.getByText('replied', { exact: true })).toBeVisible();
    await reader.getByRole('button', { name: 'Close' }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Linked threads, 0' }).click();
    await reader.getByText('Ended', { exact: true }).click();
    await expect(reader.getByText('replied', { exact: true })).toBeVisible();
    await reader.getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByRole('button', { name: /^Linked threads,/ })).toHaveCount(0);
    await expect(page.getByRole('log').getByText('Thanks.')).toBeVisible();
  } finally {
    await restore();
  }
});

// Create on the fixture's explicit custom model so this works signed out.
async function fixtureThread(
  api: (method: string, route: string, body?: unknown) => Promise<unknown>,
  project: string,
  name: string,
  prompt: string,
  mode = 'safe',
) {
  const thread = await api('POST', '/api/sessions', {
    project_id: project,
    provider: 'copilot',
    model: 'mock/mock-1',
    name,
    prompt,
    mode,
  });
  return (thread as { id: string }).id;
}

test('a child request stays folded and cannot launch a sibling without owner confirmation in Allow all', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['thread_messages', 'send_default']);
  try {
    await uam.api('PATCH', '/api/settings', { thread_messages: true, send_default: 'queue' });
    model.reply('prepare to coordinate', 'Ready.');
    const parent = await fixtureThread(uam.api, project.id, 'Coordinator', 'prepare to coordinate', 'yolo');
    await page.goto(uam.url + '/#task=' + parent);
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
    const log = page.getByRole('log');
    const card = page.getByRole('group', { name: /^Start a new thread in project / });
    await expect(card).toHaveAccessibleName(/review the draft/);
    const before = (await uam.api('GET', '/api/sessions')) as { name: string; spawned_by?: string }[];
    expect(before.filter((s) => s.spawned_by === parent).map((s) => s.name)).toEqual(['Writer']);
    await card.getByRole('radio', { name: 'Start thread' }).check();
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    const reply = log.getByText('Reply to Writer', { exact: true });
    await expect(reply).toBeVisible();
    await expect(log.getByText('Review started.', { exact: true })).toBeHidden();
    await reply.click();
    await expect(log.getByText('Review started.', { exact: true })).toBeVisible();
    const sessions = (await uam.api('GET', '/api/sessions')) as { name: string; spawned_by?: string }[];
    expect(
      sessions
        .filter((s) => s.spawned_by === parent)
        .map((s) => s.name)
        .sort(),
    ).toEqual(['Reviewer', 'Writer']);
    const activity = log.getByRole('button', { name: 'Message from Writer', exact: true });
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await expect(log.getByText(message, { exact: true })).toBeHidden();
    await activity.click();
    await expect(log.getByText(message, { exact: true })).toBeVisible();
  } finally {
    await restore();
  }
});

test('Send now identifies the sending Thread in the receiver transcript after reload', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['thread_messages', 'send_default']);
  try {
    await uam.api('PATCH', '/api/settings', { thread_messages: true, send_default: 'queue' });
    model.toolRound(
      'hold for a decision',
      [
        {
          id: 'call_hold',
          name: 'ask_user',
          arguments: askArgs('The next step changes files. Proceed?', ['Yes', 'No']),
        },
      ],
      'Decision recorded.',
    );
    const receiver = await fixtureThread(uam.api, project.id, 'Receiver', 'hold for a decision');
    const receiverUrl = uam.url + '/#task=' + receiver;
    await page.goto(receiverUrl);
    await expect(threadState(page, 'Needs answer')).toBeVisible();
    model.toolRound(
      'send the status note',
      [{ id: 'call_note', name: 'uam_send', arguments: { id: receiver, message: 'The checks finished.' } }],
      'Note sent.',
    );
    const sender = await fixtureThread(uam.api, project.id, 'Sender', 'send the status note');
    const senderUrl = uam.url + '/#task=' + sender;
    await page.goto(senderUrl);
    await expect(threadState(page, 'Finished')).toBeVisible();
    await page.goto(receiverUrl);
    // The sender has the same button: press it only once the receiver shows.
    await expect(threadState(page, 'Needs answer')).toBeVisible();
    await page.getByRole('button', { name: 'Linked threads, 1, 1 waiting' }).click();
    const reader = page.getByRole('dialog', { name: 'Linked threads' });
    await reader.getByRole('button', { name: /^Allow \d+/ }).click();
    await reader.getByRole('button', { name: 'Send now' }).click();
    await reader.getByRole('button', { name: 'Close' }).click();
    const log = page.getByRole('log');
    const activity = log.getByRole('button', { name: 'Message from Sender', exact: true });
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await expect(log.getByText('The checks finished.', { exact: true })).toBeHidden();
    await activity.click();
    await expect(log.getByText('The checks finished.', { exact: true })).toBeVisible();
    const caption = log.getByRole('button', { name: 'Sender', exact: true });
    await expect(caption).toBeVisible();
    await page.reload();
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await expect(caption).toBeVisible();
    await caption.click();
    await expect(page).toHaveURL(senderUrl);
  } finally {
    await restore();
  }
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
  const id = await fixtureThread(uam.api, project.id, 'Background worker', 'start a background sleeper', 'yolo');
  await page.goto(uam.url + '/#task=' + id);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const agents = agentsSection(page);
  await expect(
    agents.getByRole('button', { name: 'Background command Sleeper, running: show its output' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Stop thread' }).click();
  await expect(agents.getByRole('button', { name: 'Agents, 1 agent. Show the subagents' })).toBeVisible();
  await agents.getByRole('button', { name: /^1 (finished|stopped)$/ }).click();
  await expect(
    agents.getByRole('button', { name: /^Background command Sleeper, (stopped|failed|finished): show its output$/ }),
  ).toBeVisible();
});

test("cancelling another Thread's waiting message shows the message, not uam's lead paragraph", async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['thread_messages', 'send_default']);
  try {
    await uam.api('PATCH', '/api/settings', { thread_messages: true, send_default: 'queue' });
    model.toolRound(
      'hold for a late note',
      [
        {
          id: 'call_hold',
          name: 'ask_user',
          arguments: askArgs('The next step changes files. Proceed?', ['Yes', 'No']),
        },
      ],
      'Decision recorded.',
    );
    const receiver = await fixtureThread(uam.api, project.id, 'Receiver', 'hold for a late note');
    const receiverUrl = uam.url + '/#task=' + receiver;
    await page.goto(receiverUrl);
    await expect(threadState(page, 'Needs answer')).toBeVisible();
    model.toolRound(
      'send the late note',
      [{ id: 'call_late', name: 'uam_send', arguments: { id: receiver, message: 'Reply with the word late.' } }],
      'Note sent.',
    );
    const sender = await fixtureThread(uam.api, project.id, 'Sender', 'send the late note');
    await page.goto(uam.url + '/#task=' + sender);
    await expect(threadState(page, 'Finished')).toBeVisible();
    await page.goto(receiverUrl);
    await page.getByRole('button', { name: 'Linked threads, 1, 1 waiting' }).click();
    const reader = page.getByRole('dialog', { name: 'Linked threads' });
    await reader.getByRole('button', { name: /^Allow \d+/ }).click();
    await reader.getByRole('button', { name: 'Close' }).click();
    // The composer's queue line counts the message; its list opens from the count.
    await page.getByRole('button', { name: '1 waiting' }).click();
    const queue = page.getByRole('dialog', { name: 'Queued messages' }).getByRole('list', { name: 'Queued messages' });
    const message = queue.getByText('Reply with the word late.', { exact: true });
    await expect(message).toBeHidden();
    await queue.getByText('Message from Sender', { exact: true }).click();
    await expect(message).toBeVisible();
    // The button and the question name the message as its queue row shows it.
    await page.getByRole('button', { name: 'Cancel waiting message: Reply with the word late.', exact: true }).click();
    const ask = page.getByRole('alertdialog', { name: 'Cancel this waiting message?' });
    await expect(ask).toContainText('Reply with the word late.');
    await expect(ask).not.toContainText('[uam]');
  } finally {
    await restore();
  }
});
