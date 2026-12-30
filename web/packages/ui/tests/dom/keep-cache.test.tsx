// UAM keeps the prompt cache of a thread active while its subagents work: the service sends one note for each time
// (`kept_cache`). The notes are one line in the details, and the page is as if they were not there (`?mock&keepcache`,
// src/mock/data.ts keepCacheTask).
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type Item } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import * as data from '../../src/mock/data';
import { openDetails, shownText, titleOf } from './details';
import { composer, renderApp, checked } from './render';

afterEach(() => vi.restoreAllMocks());

const without = (items: Item[]) => items.filter((i) => !i.kept_cache);

/** Opens the thread, its items `change`d before the page reads them. */
async function open(change: (items: Item[]) => Item[] = (items) => items) {
  vi.restoreAllMocks();
  const task = data.keepCacheTask('/home/user/projects/uam');
  task.items = change(task.items);
  vi.spyOn(data, 'keepCacheTask').mockReturnValue(task);
  const rendered = renderApp('?keepcache#task=t-cache');
  await screen.findByText('One more subagent looks at the test helpers.');
  // The reply suggested for the agent's last answer.
  await screen.findByText(/^Suggestion: /);
  return { ...rendered, task };
}
/** The steps of the notes, wherever they are. */
const lines = (el: HTMLElement = document.body) =>
  [...el.querySelectorAll<HTMLElement>('.nd-work')].filter((step) => /kept the cache/.test(titleOf(step)));
/** The words on the screen in `el`, without the running clocks. */
const words = (el: HTMLElement = screen.getByRole('main')) =>
  shownText(el).replace(/(?<=subagent)\s*\d+m \d{1,2}s/g, '');

test('the notes are one line with their number, and the page around them is as if there were none', async () => {
  const plain = await open(without);
  const expected = words();
  expect(expected).toContain('2 subagents');
  plain.unmount();

  await open();
  expect(words()).toBe(expected);
  expect(lines()).toHaveLength(0);
  openDetails();
  expect(lines().map(titleOf)).toEqual([
    expect.stringMatching(/^UAM kept the cache active, 2 times · last \d{1,2}:\d\d [AP]M$/),
    // A subagent ended before the third, so its time is not told above that.
    'UAM kept the cache active',
    'UAM kept the cache active',
  ]);
  // Each is a step of its turn, at its time: also of the one that still waits.
  const [first, , second] = lines();
  expect(first.closest('[data-reply]')?.textContent).toContain('Both are back');
  expect(second.closest('[data-reply]')?.textContent).toContain('One more subagent looks at the test helpers.');
  expect(second.closest('li')?.textContent).toMatch(/^\d{1,2}:\d\d/);
  expect(second.compareDocumentPosition(document.querySelector('[data-live-line]')!)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

test('a note that arrives is no news: the last reply stays the one with a suggested answer, and nothing is announced', async () => {
  const { mock, task } = await open((items) => items.slice(0, -1));
  const before = words();
  const said: string[] = [];
  const regions = [...document.querySelectorAll('[role="status"], [aria-live="polite"], [role="alert"]')];
  const heard = new MutationObserver(() => said.push(...regions.map((r) => r.textContent).filter(Boolean)));
  for (const region of regions) heard.observe(region, { childList: true, subtree: true, characterData: true });
  const fetched = vi.spyOn(window, 'fetch');
  for (const n of [4, 5]) {
    const item: Item = {
      id: `kept${n}`,
      kind: 'notice',
      time: new Date().toISOString(),
      text: 'UAM kept the cache active',
      kept_cache: true,
    };
    act(() => mock.broadcast('item', { session_id: task.id, item, append: true }));
  }
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(words()).toBe(before);
  openDetails();
  expect(lines()).toHaveLength(3);
  expect(titleOf(lines()[2])).toMatch(/^UAM kept the cache active, 2 times · last /);
  const described = composer().getAttribute('aria-describedby')!.split(' ');
  expect(described.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('Suggestion: ');
  expect(fetched.mock.calls.filter(([url]) => String(url).includes('/suggestions'))).toHaveLength(0);
  expect(said).toEqual([]);
  heard.disconnect();
});

const at = (s: number) => new Date(Date.UTC(2026, 11, 13, 15, 41, 0) + s * 1000).toISOString();
const item = (kind: Item['kind'], id: string, s: number, rest: Partial<Item> = {}): Item => ({
  id,
  kind,
  time: at(s),
  text: id,
  ...rest,
});
const kept = (s: number) => item('notice', `kept${s}`, s, { kept_cache: true });
const show = (items: Item[], working = false) => {
  vi.spyOn(api, 'receipts').mockResolvedValue({});
  return render(
    <Transcript
      sessionId="s"
      items={items}
      turnTimings={[{ id: 't', user_item_id: 'u', started_at: at(0), ended_at: at(5), state: 'completed' }]}
      interactions={[]}
      subagents={[]}
      live={working}
      working={working}
      liveCard
      provider="copilot"
      workdir="/w"
    />,
  );
};
const turn = [item('user', 'u', 0), item('assistant', 'a', 4)];
const end = (id: string, s: number) => item('notice', id, s, { subagent_end: { id, name: id } });

test("a reply, a tool call, the owner's message and the end of a subagent each begin a new line, and so does a note between two ends", () => {
  const call = item('tool', 'c', 40, { tool: { name: 'bash', status: 'completed', input: '{"command":"ls"}' } });
  const { container } = show([
    ...turn,
    end('one', 9),
    kept(10),
    end('two', 15),
    kept(20),
    kept(25),
    item('assistant', 'b', 30),
    kept(35),
    call,
    kept(45),
    item('user', 'u2', 50),
    kept(55),
  ]);
  openDetails();
  expect(lines(container).map((line) => titleOf(line).replace(/ · .*/, ''))).toEqual([
    'UAM kept the cache active',
    'UAM kept the cache active, 2 times',
    'UAM kept the cache active',
    'UAM kept the cache active',
    'UAM kept the cache active',
  ]);
  expect(container.querySelectorAll('[data-arrival]')).toHaveLength(2);
});

test('the line does not make the turn before it look at work while the next one starts', () => {
  const plain = show(turn, true);
  const expected = words(plain.container);
  plain.unmount();
  const { container } = show([...turn, kept(10)], true);
  expect(words(container)).toBe(expected);
  openDetails();
  expect(lines(container)).toHaveLength(1);
});

test('Keep the cache while subagents work is off by default, saves on, and is found by a search', async () => {
  const { user } = renderApp('#settings');
  await user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
  const toggle = await screen.findByRole('switch', { name: 'Keep the cache while subagents work' });
  expect(checked(toggle)).toBe('false');
  expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
    /^Before the prompt cache expires, sends a waiting thread a very small message/,
  );
  const fetch = vi.spyOn(window, 'fetch');
  await user.click(toggle);
  await waitFor(() => expect(checked(toggle)).toBe('true'));
  const saves = fetch.mock.calls.filter(([url, init]) => url === '/api/settings' && init?.method === 'PATCH');
  expect(saves.map(([, init]) => init!.body)).toEqual(['{"keep_cache":true}']);
  await user.type(screen.getByRole('searchbox', { name: 'Find a setting' }), 'prompt cache');
  expect(await screen.findByRole('option', { name: /Keep the cache while subagents work/ })).toBeTruthy();
});

test('a text the agent repeats shows once, also with a line between', () => {
  const call = item('tool', 'c', 20, { tool: { name: 'bash', status: 'completed', input: '{"command":"ls"}' } });
  const says = (id: string, s: number) => item('assistant', id, s, { text: 'I wait for the subagents.' });
  for (const notes of [[], [kept(10)]]) {
    const { unmount } = show([turn[0], says('a', 4), ...notes, call, says('b', 30)]);
    expect(screen.getAllByText('I wait for the subagents.')).toHaveLength(1);
    unmount();
  }
});
