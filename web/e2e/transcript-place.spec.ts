// The reader's place in each Thread: leaving one and coming back shows it where it was left, and at its end only if it was left there.
import type { Page } from '@playwright/test';
import { agentsSection, delegate, openAgent, script, subagentAsked } from './activity-helpers';
import { pickMode } from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  openHome,
  send,
  startThread,
  test,
  threadState,
  type Model,
  type Project,
} from './harness';
import {
  expectPinned,
  frames,
  gap,
  loadingPage,
  offsetOf,
  settledScrollTop,
  threadId,
  topItem,
} from './transcript-helpers';

const TURNS = 16;
const said = (turn: number, n: number) => `turn ${String(turn).padStart(2, '0')} line ${String(n).padStart(2, '0')}`;
const reply = (turn: number, count = 30) => Array.from({ length: count }, (_, i) => said(turn, i + 1)).join('\n\n');

/** A Thread of `turns` finished turns, thirty lines each: more items than the page a Thread opens with holds (24). */
async function longThread(page: Page, project: Project, model: Model, turns = TURNS) {
  for (let n = 1; n <= turns; n++) model.reply(`place turn ${n}.`, reply(n), { chunkSize: 8000 });
  const url = await startThread(page, project, 'place turn 1.');
  for (let n = 1; n <= turns; n++) {
    if (n > 1) await send(page, `place turn ${n}.`);
    await expect(conversation(page).getByText(said(n, 30), { exact: true })).toBeAttached();
    await expect(threadState(page, 'Finished')).toBeVisible();
  }
  return url;
}

/** Shows the Thread at `url`, as its row in the sidebar does, once its fresh copy is on screen. */
async function show(page: Page, url: string, text: string) {
  await page.evaluate((hash) => (location.hash = hash), new URL(url).hash);
  await expect(conversation(page).getByText(text, { exact: true })).toBeAttached();
  await expect(page.locator('[data-stale]')).toHaveCount(0);
}

/** Scrolls up until `turn` is in view, then settles; the paragraph at the top and its offset. */
async function readUpTo(page: Page, turn: number) {
  await conversation(page).hover({ position: { x: 8, y: 200 } });
  const shown = () => topItem(page).then((at) => Number(/^turn (\d+)/.exec(at.text)?.[1] ?? TURNS + 1));
  for (let i = 0; i < 80 && (await shown()) > turn; i++) {
    await page.mouse.wheel(0, -700);
    await settledScrollTop(page);
  }
  // Clear of the turn's edge, and any page the last wheel asked for has landed.
  await page.mouse.wheel(0, -210);
  await expect(loadingPage(conversation(page))).toHaveCount(0);
  await settledScrollTop(page);
  return topItem(page);
}

async function expectAt(page: Page, place: { text: string; offset: number }) {
  await expect(async () => {
    const offset = await offsetOf(page, place.text);
    expect(offset, `${place.text} is in the conversation`).not.toBeNull();
    expect(Math.abs(offset! - place.offset), `${place.text} is where it was`).toBeLessThanOrEqual(2);
  }).toPass({ timeout: 10_000 });
  // It stays there once the rows around it are drawn.
  for (let i = 0; i < 10; i++) await frames(page);
  expect(Math.abs((await offsetOf(page, place.text))! - place.offset)).toBeLessThanOrEqual(2);
}

test('a Thread comes back where it was left, also in its older history, and at its end when it was left there', async ({
  page,
  project,
  model,
  uam,
}) => {
  test.setTimeout(180_000);
  const url = await longThread(page, project, model);
  const id = threadId(page);
  model.reply('the other thread', reply(90));
  const other = await startThread(page, project, 'the other thread');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const jump = page.getByRole('button', { name: 'Go to the newest message' });

  // Never scrolled up: the end.
  await show(page, url, said(TURNS, 30));
  await expectPinned(page);

  // In the last turns, which the Thread's first page holds.
  const near = await readUpTo(page, TURNS - 1);
  await show(page, other, said(90, 30));
  await expectPinned(page);
  await show(page, url, near.text);
  await expectAt(page, near);
  await expect(jump.first()).toBeVisible();

  // Far up, in history the first page does not hold; a turn ran meanwhile.
  const far = await readUpTo(page, 2);
  await show(page, other, said(90, 30));
  model.reply('meanwhile', reply(91));
  await uam.api('POST', `/api/sessions/${id}/prompt`, { text: 'meanwhile', request_id: crypto.randomUUID() });
  await expect.poll(() => model.served().some((s) => s.fixture === 'reply meanwhile')).toBe(true);
  // It comes back to the line that the reader was at, or, when the page of the place loads again, to the start of the
  // message with this line.
  await show(page, url, far.text);
  const isBack = async () => {
    const line = await offsetOf(page, far.text);
    if (line !== null && Math.abs(line - far.offset) <= 2) return true;
    const start = await offsetOf(page, far.text.replace(/line \d+/, 'line 01'));
    return start !== null && start >= 0 && start < 80;
  };
  await expect.poll(isBack).toBe(true);
  expect(await gap(page)).toBeGreaterThan(1000);

  // What arrived meanwhile is one press away, and left at the end the Thread comes back at its end.
  await jump.first().click();
  await expect(conversation(page).getByText(said(91, 30), { exact: true })).toBeInViewport();
  await expectPinned(page);
  await show(page, other, said(90, 30));
  await show(page, url, said(91, 30));
  await expectPinned(page);
  await expect(jump).toHaveCount(0);
});

test("a subagent's view comes back where it was left, after the Thread and after another Thread", async ({
  page,
  project,
  model,
}) => {
  const task = { name: 'reader', description: 'Read', prompt: 'Read the log', agent_type: 'general-purpose' };
  delegate(
    model,
    { userMessage: 'delegate the log' },
    [[{ id: 'call_task', name: 'task', arguments: task }], 'Reader is at work.'],
    'reader',
    'The log is read.',
  );
  script(model, subagentAsked('Read the log'), [
    [{ id: 'call_sub', name: 'bash', arguments: { command: 'echo log', description: 'Read' } }],
    reply(7, 60),
  ]);
  model.reply('the other thread', reply(90));
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, 'delegate the log');
  await expect(conversation(page).getByText('The log is read.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const open = async () => {
    await agentsSection(page).getByRole('button', { name: '1 finished' }).click();
    await openAgent(page, 'Read', /^(finished|idle)$/);
  };
  const view = page.getByRole('region', { name: /^Transcript of / });
  const line = view.getByText(said(7, 30), { exact: true });
  const at = async () => Math.round((await line.boundingBox())!.y);

  await open();
  await expect(line).toBeAttached();
  await view.hover();
  await page.mouse.wheel(0, 900);
  await expect(line).toBeInViewport();
  // The wheel's scroll has come to rest for a moment: the list keeps its place then.
  let place = Number.NaN;
  await expect
    .poll(
      async () => {
        const was = place;
        place = await at();
        return place - was;
      },
      { intervals: [300] },
    )
    .toBe(0);
  await page.goBack();
  await expect(view).toHaveCount(0);
  await openAgent(page, 'Read', /^(finished|idle)$/);
  await expect.poll(at).toBe(place);

  const agent = new URL(page.url()).hash;
  await newThread(page, project);
  await send(page, 'the other thread');
  await expect(conversation(page).getByText(said(90, 30), { exact: true })).toBeAttached();
  await page.evaluate((hash) => (location.hash = hash), agent);
  await expect(line).toBeAttached();
  await expect.poll(at).toBe(place);
});
