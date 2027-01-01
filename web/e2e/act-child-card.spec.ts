// The Threads a Thread started: their rows in the work column, the card and the news in the turn's details, and a stopped
// child that wakes nothing.
import {
  askArgs,
  conversation,
  expect,
  send,
  startThread,
  test,
  threadState,
  rowName,
  toggleDetails,
  turnDetails,
  arrivals,
  turnLine,
  openStep,
} from './harness';
import { reactions } from './access-helpers';
import { threadsSection, script, spawn, startLaunched } from './activity-helpers';
import { bring } from './transcript-helpers';

const WAKE = '[uam] A thread you started';

test.describe('with a touch pointer', () => {
  test.use({ hasTouch: true });
  test('a started Thread has a row with Answer in the work column and a live card in the details; its end is in the details of the one line under both answers', async ({
    page,
    project,
    model,
  }) => {
    script(model, { userMessage: 'start a port helper' }, [
      spawn('call_card', project.id, 'find the port', 'Port helper', { wake: true }),
      'Helper started.',
    ]);
    model.toolRound(
      'find the port',
      [
        {
          id: 'call_port',
          name: 'ask_user',
          arguments: askArgs('Two services can use these ports. Which port?', ['8080 (Recommended)', '9090']),
        },
      ],
      'Port noted.',
    );
    model.reply(WAKE, 'Child finished.');
    const parent = await startThread(page, project, 'start a port helper');
    await startLaunched(page);
    const conv = conversation(page);
    await expect(conv.getByText('Helper started.')).toBeVisible();

    // The child waits for the owner: the work column says so, and the conversation has only the agent's words.
    const listed = threadsSection(page).getByRole('button', { name: /^Port helper Which port\?.*Open it$/ });
    await expect(listed).toBeVisible();
    const card = conv.getByRole('region', { name: 'Started thread Port helper' });
    await expect(card).toHaveCount(0);

    // Its card is a step of the details, with the question and its events open.
    await toggleDetails(turnDetails(page));
    const started = conv.locator('.nd-talk-step[data-id^="step:thread:"]');
    await openStep(started);
    await expect(card.getByText('Waiting for you', { exact: true })).toBeVisible();
    const events = card.getByRole('list', { name: 'Events of Port helper' });
    await expect(events.getByText('Started by this thread')).toBeVisible();
    const asks = events.getByRole('listitem').filter({ hasText: 'Which port?' });
    await expect(asks).toBeVisible();
    await expect(asks).toContainText('waiting for you');
    await expect(asks).not.toContainText('Done');
    const answer = card.getByRole('button', { name: 'Answer in Port helper' });

    const threads = page.getByRole('navigation', { name: 'Threads', exact: true });
    const parentRow = threads.locator(`[data-key="${parent.split('#task=')[1]}"]`);
    const childRow = threads.getByRole('button', {
      name: rowName({ title: 'Port helper', state: 'Needs answer', child: true }),
    });
    await expect(childRow).toBeVisible();
    // The two are one card: on a ground of their own, with the parent on top and how far its child is.
    const above = (await parentRow.boundingBox())!;
    // A card header adds the progress bar below a 52 px row.
    const childTop = (await childRow.boundingBox())!.y;
    expect(childTop).toBeGreaterThan(above.y + 52);
    expect(childTop).toBeGreaterThanOrEqual(above.y + above.height);
    await expect(parentRow).toContainText('1 needs you, 0 of 1 done');
    const fold = threads.getByRole('button', { name: /^Child threads of / });
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(parentRow).toContainText('1 needs you');
    await expect(childRow).toHaveCount(0);

    // On a phone the card fits the conversation and Answer is in reach.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(card).toBeVisible();
    await expect(answer).toBeInViewport();
    expect(
      await conv.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    const target = (await reactions(card)).find(({ name }) => name.includes('Answer in Port helper'));
    expect(target?.height).toBeGreaterThanOrEqual(44);
    expect(target?.width).toBeGreaterThanOrEqual(44);
    await page.setViewportSize({ width: 1280, height: 720 });

    // Answer opens the child, where the question is answered.
    await threadsSection(page).getByRole('button', { name: 'Answer in Port helper' }).click();
    await expect(childRow).toBeVisible();
    const question = page.getByRole('radiogroup', { name: 'Which port?' });
    // The recommended option arrives staged: Answer sends it.
    const recommended = question.getByRole('radio', { name: '8080 Recommended' });
    await expect(recommended).toBeChecked();
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect(conversation(page).getByText('Port noted.')).toBeVisible();

    // The child's end wakes the parent: both answers have one line under them, and it names the child.
    await page.goto(parent);
    await expect(conv.getByText('Child finished.')).toBeVisible();
    const line = arrivals(page);
    await expect(line).toHaveCount(1);
    await expect(line).toHaveAttribute('data-id', /^part:/);
    await expect(conv.locator('.nd-talk-turn')).toHaveCount(1);
    await expect(turnLine(page)).toContainText('Port helper finished');
    // The details were open when the owner left, so they are open again.
    await expect(turnDetails(page)).toHaveAttribute('aria-expanded', 'true');
    // The first turn is now one of two, each with a line of its own. Opening it restores the open card.
    await openStep(conv.locator('.nd-talk-step[data-id^="part:"]').first());
    await expect(card.getByText('Completed', { exact: true })).toBeVisible();
    await expect(card.getByText('1 question answered')).toBeVisible();
    await expect(card.getByRole('button', { name: /^Answer/ })).toHaveCount(0);
    const events3 = card.getByRole('button', { name: '3 events' });
    await expect(events3).toHaveAttribute('aria-expanded', 'false');
    await events3.click();
    await expect(events.getByText('Started by this thread')).toBeVisible();
    await expect(events.getByText(/Which port\? · you answered 8080/)).toBeVisible();
    await expect(events.getByText(/^Turn ended · completed/)).toBeVisible();
    await expect(conv.getByText(/got the owner's answer|waits for the owner|ended its turn/)).toHaveCount(0);
    await expect(line.locator('.nd-talk-title')).toHaveText(/^Port helper\s*finished: Port noted\.$/);
    await expect(conv.getByText(WAKE, { exact: false })).toHaveCount(0);
    const own = conv.getByRole('article', { name: 'Your message' });
    // The open details can be longer than the window: only the parts near the view are in the page.
    await bring(page, own);
    await expect(own).toHaveCount(1);
    await own.getByRole('button', { name: 'Message actions' }).tap();
    await expect(page.getByRole('menuitem', { name: 'Edit message' })).toBeEnabled();
    await page.keyboard.press('Escape');
    // Closed, all of the conversation is in view, and nothing offers a way to its end.
    await bring(page, turnDetails(page));
    await toggleDetails(turnDetails(page));
    await expect(card).toHaveCount(0);
    await expect(line).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Go to the newest message' })).toHaveCount(0);
    // The agent still got the notes the transcript no longer draws.
    const woke = JSON.stringify(model.served().find((s) => s.fixture === `reply ${WAKE}`)!.request.messages);
    expect(woke).toContain('ended its turn: completed');
    expect(woke).toMatch(/Which port\?[\\"]+ → 8080/);
  });
});
test("stopping a started Thread does not wake its parent: the work column says Stopped by you, and the note comes with the owner's next message", async ({
  page,
  project,
  model,
}) => {
  script(model, { userMessage: 'start a slow helper' }, [
    spawn('call_slow', project.id, 'count slowly', 'Slow helper', { wake: true }),
    'Slow helper started.',
  ]);
  model.reply('count slowly', 'one two three four five six seven eight nine ten '.repeat(40), {
    latency: 400,
    chunkSize: 8,
  });
  model.reply(WAKE, 'Woken.');
  model.reply('what happened', 'Noted.');
  const parent = await startThread(page, project, 'start a slow helper');
  await startLaunched(page);
  const conv = conversation(page);
  await expect(conv.getByText('Slow helper started.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const listed = threadsSection(page).getByRole('button', { name: /^Slow helper .*Open it$/ });
  await expect(listed).toContainText('Working');

  await listed.click();
  await expect(threadState(page, 'Working')).toBeVisible();
  await page.getByRole('button', { name: 'Stop turn' }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();

  await page.goto(parent);
  await threadsSection(page).getByRole('button', { name: '1 stopped' }).click();
  await expect(listed).toContainText('Stopped by you');
  await expect(threadState(page, 'Finished')).toBeVisible();

  // The owner's next message brings the note; no wake turn ran before it.
  await send(page, 'what happened');
  await expect(conv.getByText('Noted.')).toBeVisible();
  expect(JSON.stringify(model.served().find((s) => s.fixture === 'reply what happened')!.request.messages)).toContain(
    'stopped by the owner',
  );
  expect(model.served().filter((s) => s.fixture === `reply ${WAKE}`)).toHaveLength(0);
  await expect(conv.getByText(/stopped by the owner/)).toHaveCount(0);
  const line = arrivals(page);
  await expect(line).toHaveCount(0);
  await toggleDetails(turnDetails(page));
  await expect(line.locator('.nd-talk-title')).toHaveText(/^Slow helper\s*was stopped by you/);
});
