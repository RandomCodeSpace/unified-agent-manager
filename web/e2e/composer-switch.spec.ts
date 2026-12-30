// What the owner types right after a switch, before the Thread they chose has arrived (docs/guide/conversation.md,
// "Composer layout"). Each case holds the service's frames back, so the wait is as long as the case needs.
import type { Page } from '@playwright/test';
import { attach, uploadsDone } from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  send,
  startThread,
  test,
  threadState,
  type Model,
  type Project,
} from './harness';
import { keepSettings } from './settings-helpers';

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const row = (page: Page, id: string) => page.locator(`button[data-task-row="${id}"]`);
const threadId = (page: Page) => page.url().split('#task=')[1];
const typed = (page: Page) => page.evaluate(() => document.activeElement?.id);

/** The frames of the page's event streams: they pass, or wait in order until let go. */
async function frames(page: Page) {
  let held: (() => void)[] | null = null;
  await page.routeWebSocket(/\/api\/events\/socket/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => (held ? held.push(() => ws.send(m)) : ws.send(m)));
    ws.onMessage((m) => server.send(m));
  });
  return {
    hold: () => (held = []),
    letGo: () => {
      const waiting = held ?? [];
      held = null;
      for (const go of waiting) go();
    },
  };
}

/** Two finished Threads, the second on screen. `fresh`: the page has no copy of the first, as after a reload. */
async function twoThreads(page: Page, project: Project, model: Model, fresh: boolean) {
  model.reply('open thread A', 'Reply in A.');
  model.reply('open thread B', 'Reply in B.');
  await startThread(page, project, 'open thread A');
  await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const a = threadId(page);
  await newThread(page, project);
  await send(page, 'open thread B');
  await expect(conversation(page).getByText('Reply in B.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const b = threadId(page);
  if (fresh) await page.reload();
  await expect(conversation(page).getByText('Reply in B.')).toBeVisible();
  await expect(page.locator('main [data-stale]')).toHaveCount(0);
  return { a, b };
}

for (const fresh of [false, true]) {
  const what = fresh ? 'a Thread that is not on screen yet' : 'the copy of a Thread that is on screen while it loads';

  test(`text typed for ${what} is kept, after the draft it had, and none of it reaches the Thread left`, async ({
    page,
    project,
    model,
  }) => {
    const stream = await frames(page);
    const { a, b } = await twoThreads(page, project, model, fresh);
    // Both Threads have a draft, and the chosen one a file.
    await box(page).fill('For B.');
    await row(page, a).click();
    await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
    await expect(page.locator('main [data-stale]')).toHaveCount(0);
    await box(page).fill('Kept.');
    await attach(page, [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('some notes\n') }]);
    await uploadsDone(page);
    await row(page, b).click();
    await expect(box(page)).toHaveValue('For B.');
    if (fresh) await page.reload();
    await expect(conversation(page).getByText('Reply in B.')).toBeVisible();
    await expect(page.locator('main [data-stale]')).toHaveCount(0);

    stream.hold();
    await row(page, a).click();
    // No wait: the first key comes as soon as the press is over. Backspace and spaces are text too.
    await page.keyboard.type(' Typed earlyy');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(' on.');
    // Enter sends nothing while the Thread is on its way: what is true of it now is not known.
    await page.keyboard.press('Enter');
    stream.letGo();
    await expect(page.locator('main [data-stale]')).toHaveCount(0);
    await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
    await expect(box(page)).toHaveValue('Kept. Typed early on.');
    await expect(page.getByRole('button', { name: 'Remove notes.txt' })).toBeVisible();
    // The caret is after the text, so typing goes on where it was.
    expect(await typed(page)).toBe('composer-text');
    await page.keyboard.type(' And on.');
    await expect(box(page)).toHaveValue('Kept. Typed early on. And on.');

    await row(page, b).click();
    await expect(box(page)).toHaveValue('For B.');
    await page.reload();
    await row(page, a).click();
    await expect(box(page)).toHaveValue('Kept. Typed early on. And on.');
    expect(
      model.served().filter((s) => s.fixture.startsWith('reply')),
      'nothing was sent',
    ).toHaveLength(2);
  });

  test(`a switch away and back while neither Thread has arrived keeps each its own text (${what})`, async ({
    page,
    project,
    model,
  }) => {
    const stream = await frames(page);
    const { a, b } = await twoThreads(page, project, model, fresh);
    await box(page).fill('B one');
    stream.hold();
    await row(page, a).click();
    await page.keyboard.type('A one');
    await row(page, b).click();
    await page.keyboard.type(', B two');
    await row(page, a).click();
    await page.keyboard.type(', A two');
    stream.letGo();
    await expect(page.locator('main [data-stale]')).toHaveCount(0);
    await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
    await expect(box(page)).toHaveValue('A one, A two');
    await row(page, b).click();
    await expect(conversation(page).getByText('Reply in B.')).toBeVisible();
    await expect(box(page)).toHaveValue('B one, B two');
  });
}

test('text is kept for a Thread whose load outlasts the one left on screen', async ({ page, project, model }) => {
  const stream = await frames(page);
  const { a } = await twoThreads(page, project, model, true);
  stream.hold();
  await row(page, a).click();
  await page.keyboard.type('Before the skeleton');
  await expect(page.getByLabel('Loading conversation')).toBeVisible();
  await page.keyboard.type(' and after it.');
  stream.letGo();
  await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
  await expect(box(page)).toHaveValue('Before the skeleton and after it.');
  await expect(box(page)).toBeFocused();
});

test('the copy of a Thread takes text while it loads, and nothing else on it acts', async ({
  page,
  project,
  model,
}) => {
  const stream = await frames(page);
  const { a } = await twoThreads(page, project, model, false);
  stream.hold();
  await row(page, a).click();
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('Half a thought');
  await expect(box(page)).toHaveValue('Half a thought');
  // A press beside the box is dropped, and the box keeps its focus and its text.
  const button = page.getByRole('button', { name: 'Thread actions' });
  const at = (await button.boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.type(', and the rest');
  await expect(box(page)).toHaveValue('Half a thought, and the rest');
  stream.letGo();
  await expect(page.locator('main [data-stale]')).toHaveCount(0);
  await expect(box(page)).toHaveValue('Half a thought, and the rest');
  await button.click();
  await expect(page.getByRole('menu', { name: 'Thread actions' })).toBeVisible();
});

for (const went of [true, false])
  test(`a switch while a message is on its way: ${went ? 'it went, and leaves' : 'it did not go, and comes back before'} what was typed since`, async ({
    page,
    project,
    model,
  }) => {
    const stream = await frames(page);
    const { a, b } = await twoThreads(page, project, model, false);
    model.reply('sent on a slow line', 'It arrived.');
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(`**/api/sessions/${b}/prompt`, async (route) => {
      const response = went ? await route.fetch() : undefined;
      await answered;
      await (response
        ? route.fulfill({ response })
        : route.fulfill({ status: 503, json: { error: 'the service is restarting' } }));
    });
    await box(page).fill('sent on a slow line');
    await page.keyboard.press('Enter');
    stream.hold();
    await row(page, a).click();
    await page.keyboard.type('For A.');
    await row(page, b).click();
    await expect(box(page)).toHaveValue('');
    await page.keyboard.type('Next for B.');
    answer();
    stream.letGo();
    await expect(page.locator('main [data-stale]')).toHaveCount(0);
    const left = went ? 'Next for B.' : 'sent on a slow line\n\nNext for B.';
    if (went) await expect(conversation(page).getByText('It arrived.')).toBeVisible();
    else await expect(page.getByText('Your last message was not sent: the service is restarting')).toBeVisible();
    await expect(box(page)).toHaveValue(left);
    await row(page, a).click();
    await expect(box(page)).toHaveValue('For A.');
    await row(page, b).click();
    await expect(box(page)).toHaveValue(left);
    expect(model.served().filter((s) => s.fixture === 'reply sent on a slow line')).toHaveLength(went ? 1 : 0);
  });

for (const fresh of [false, true])
  test(`what is typed for a Thread that asks for a password is not kept before the question shows (${fresh ? 'nothing' : 'an older copy'} on screen)`, async ({
    page,
    project,
    model,
    uam,
  }) => {
    const restore = await keepSettings(uam, ['secret_input']);
    try {
      await uam.api('PATCH', '/api/settings', { secret_input: true });
      const stream = await frames(page);
      const { a, b } = await twoThreads(page, project, model, false);
      const secret = { command: 'true', name: 'NPM_TOKEN', reason: 'A publish token.' };
      // The question comes after the owner has left the Thread.
      model.toolRound('publish it', [{ id: 'ask', name: 'uam_run_with_secret', arguments: secret }], 'Published.', {
        latency: 1500,
      });
      await send(page, 'publish it');
      await expect(threadState(page, 'Working')).toBeVisible();
      await row(page, a).click();
      await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
      await expect(row(page, b)).toContainText('Needs answer');
      if (fresh) await page.reload();
      await expect(conversation(page).getByText('Reply in A.')).toBeVisible();
      await expect(page.locator('main [data-stale]')).toHaveCount(0);

      stream.hold();
      await row(page, b).click();
      await page.keyboard.type('Fake-Token-31x');
      stream.letGo();
      await expect(page.getByLabel('NPM_TOKEN', { exact: true })).toBeVisible();
      const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
      expect(kept).not.toContain('Fake-Token');
      await page.getByRole('button', { name: 'Decline' }).click();
      await expect(box(page)).toHaveValue('');
    } finally {
      await restore();
    }
  });
