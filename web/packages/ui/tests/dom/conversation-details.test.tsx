// What the conversation and the composer keep in sight: a turn's own clock, the whole reason a turn failed, the second
// way to send a file, a permission's reach beside a question, and streamed text on a page that goes to the background.
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { SessionDetail } from '../../src/api';
import { liveNow } from '../../src/components/transcript/liveLine';
import * as data from '../../src/mock/data';
import { composer, log, openModels, openTask, readIt, wordsOf } from './render';

afterEach(() => vi.restoreAllMocks());

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

test("a turn whose timing has not come yet shows no clock, not the last turn's", () => {
  const ended = { id: 'x', state: 'completed', started_at: ago(1700), ended_at: ago(20) };
  const session = { state: 'working', items: [], interactions: [], subagents: [], turn_timings: [ended] };
  expect(liveNow(session as unknown as SessionDetail, false)).toEqual({
    verb: 'Thinking',
    since: undefined,
    tone: 'activity',
  });
  const running = { id: 'y', state: 'working', started_at: ago(5) };
  const next = { ...session, turn_timings: [ended, running] };
  expect(liveNow(next as unknown as SessionDetail, false)?.since).toBe(running.started_at);
});

test('an interrupted turn says its whole reason, in a line of its own that wraps', async () => {
  await openTask('t5');
  const reason = await log().findByText(/^UAM stopped while this turn was running/);
  const notice = reason.closest<HTMLElement>('.nd-notice')!;
  expect(notice.hasAttribute('data-wrap')).toBe(true);
  expect(notice.textContent.trim()).toBe(
    'Interrupted: UAM stopped while this turn was running; it was not resumed or resent.',
  );
  expect(log().getAllByText(/^UAM stopped while this turn was running/)).toHaveLength(1);
});

test('a file alone keeps both ways to send while a turn runs', async () => {
  const { user, mock } = await openTask('t1');
  const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
  await user.upload(input, new File(['a log\n'], 'build.log', { type: 'text/plain' }));
  const more = await screen.findByRole('button', { name: 'More send options' }, { timeout: 3000 });
  await user.click(more);
  await user.click(await screen.findByRole('menuitem', { name: /^After this turn/ }));
  await waitFor(() => expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(1));
  expect(mock.received.find((r) => r.route === 'prompt')!.body).toMatchObject({ text: '', mode: 'queue' });
});

test('each permission says what it lets through, in one line', async () => {
  const { user } = await openTask('t1');
  const menu = await openModels(user);
  const said: Record<string, string> = {
    Safe: 'Asks before risky actions.',
    Assisted: 'A small model approves; the rest ask you.',
    'Allow all':
      'Approves by itself, within spending limits; in threads you start, the agent can also work in other projects and start threads.',
  };
  const names = menu.getAllByRole('radio').map((radio) => wordsOf(radio));
  expect(names).toEqual(Object.keys(said));
  for (const [name, words] of Object.entries(said)) {
    await user.click(menu.getByRole('radio', { name }));
    expect(await menu.findByText(words)).toBeTruthy();
  }
});

test('beside a question a Safe Thread has no permission button, and its budget still opens', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't17')!;
  task.capabilities = { ...task.capabilities, usage: true };
  task.budget = { credits: 5, quota_percent: 0, reached: true } as SessionDetail['budget'];
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t17');
  await screen.findByRole('button', { name: /^Answer/ });
  expect(screen.queryByRole('button', { name: /^Permissions:/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Change budget' }));
  expect(await screen.findByRole('dialog', { name: 'Tools' })).toBeTruthy();
});

test('Assisted stays in sight beside a question', async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't17')!.mode = 'assisted';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t17');
  await screen.findByRole('button', { name: /^Answer/ });
  expect(screen.getByRole('button', { name: /^Permissions: .*Assisted/ })).toBeTruthy();
});

test('Decline gives the focus back to the message box', async () => {
  const { user } = await openTask('t17');
  const decline = await screen.findByRole('button', { name: 'Decline' });
  decline.focus();
  await readIt();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(composer()));
});

test('streamed text waits for its batch, and a page that goes to the background in between still gets it', async () => {
  const { mock } = await openTask('t15');
  const say = (text: string) =>
    mock.broadcast('delta', { session_id: 't15', item_id: 'streamed', kind: 'assistant', text });
  mock.broadcast('item', {
    session_id: 't15',
    append: true,
    item: { id: 'streamed', kind: 'assistant', time: new Date().toISOString(), text: 'One' },
  });
  await log().findByText('One');
  say(' two');
  await log().findByText('One two');
  // The next words come inside the batch: not on screen yet.
  say(' three');
  await wait(30);
  expect(log().queryByText('One two three')).toBeNull();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const frames = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  onTestFinished(() => {
    hidden.mockRestore();
    frames.mockRestore();
  });
  // No animation frame comes to a hidden page: the batch lands by itself.
  await wait(300);
  expect(log().getByText('One two three')).toBeTruthy();
});
