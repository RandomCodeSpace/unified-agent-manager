// A question that the owner starts on one of their messages (Rewind, Branch, Edit) has the message field. What goes away
// is marked in the conversation itself, and what the owner typed before is there again after it.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type Item, type RewindPreview, type TurnTiming } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import * as data from '../../src/mock/data';
import { composer, openTask, type User } from './render';

afterEach(() => vi.restoreAllMocks());

function seed() {
  const state = data.seed();
  const thread = state.tasks.find((t) => t.id === 't3')!;
  Object.assign(thread.capabilities, { rewind: true, fork: true });
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const preview: RewindPreview = {
    user_item_id: 'i5',
    token: 'token-1',
    turns: 1,
    files_available: true,
    files: {
      status: 'available',
      files: 1,
      entries: [{ path: `${thread.workdir}/a.go`, kind: 'created', additions: 2 }],
    },
  };
  vi.spyOn(api, 'rewindPreview').mockResolvedValue(preview);
  return thread;
}
const formOf = (kind: 'Rewind' | 'Branch') => screen.findByRole('form', { name: new RegExp(`^${kind}: `) });
/** Opens it at the first or the last answer of the thread. */
async function start(user: User, kind: 'Rewind' | 'Branch', at: 0 | -1 = -1) {
  await user.click(screen.getAllByRole('button', { name: 'Turn actions' }).at(at)!);
  const item = kind === 'Rewind' ? 'Rewind to before this prompt…' : 'Branch from here';
  await user.click(await screen.findByRole('menuitem', { name: item }));
  return within(await formOf(kind));
}
const line = () => document.querySelector<HTMLElement>('[data-cut]');
/** The message right below it. */
const below = () =>
  [...document.querySelectorAll<HTMLElement>('[data-history-anchor]')].find((el) =>
    line()!.nextElementSibling!.contains(el),
  )?.dataset.historyAnchor;
const go = (task: string) => {
  history.pushState(null, '', `/#task=${task}`);
  fireEvent(window, new HashChangeEvent('hashchange'));
};

test('a red line stands before the message, and says whether more than its answer goes away', async () => {
  seed();
  const { user } = await openTask('t3');
  const last = await start(user, 'Rewind');
  expect(line()!.textContent).toBe('This message and its answer go away');
  expect(below()).toBe('i5');
  await user.click(last.getByRole('button', { name: 'Cancel' }));
  expect(line()).toBeNull();
  await start(user, 'Rewind', 0);
  expect(line()!.textContent).toBe('This message and all after it go away');
  expect(below()).toBe('i1');
});

test('a turn that an agent started has the line in the middle of the block, and what follows the block is marked too', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 25, 9, 0, 0) + s * 1000).toISOString();
  const said = (id: string, kind: 'user' | 'assistant', s: number): Item => ({
    id,
    kind,
    time: at(s),
    text: `Text ${id}.`,
  });
  const turn = (id: string, s: number, rest: Partial<TurnTiming> = {}): TurnTiming => ({
    id: `t-${id}`,
    user_item_id: id,
    started_at: at(s),
    ended_at: at(s + 10),
    state: 'completed',
    ...rest,
  });
  render(
    <Transcript
      sessionId="s"
      items={[
        said('u', 'user', 0),
        said('a1', 'assistant', 9),
        said('w', 'user', 60),
        said('a2', 'assistant', 69),
        said('v', 'user', 90),
      ]}
      turnTimings={[
        turn('u', 0),
        turn('w', 60, { woke: [{ thread: 't1', name: 'Notes', end: 'finished' }] }),
        turn('v', 90),
      ]}
      interactions={[]}
      subagents={[]}
      live={false}
      working={false}
      liveCard
      provider="copilot"
      workdir="/w"
      cut="w"
    />,
  );
  const part = (id: string) => document.querySelector(`[data-turn-part="${id}"]`)!;
  expect(document.querySelectorAll('[data-cut]')).toHaveLength(1);
  expect(line()!.previousElementSibling).toBe(part('u'));
  expect(line()!.nextElementSibling).toBe(part('w'));
  // The same rule as below the line, for the messages after the block.
  const pale = [...line()!.classList].filter((name) => name.includes('opacity'));
  const rest = part('w').closest('[data-reply]')!.nextElementSibling!;
  expect([...rest.classList]).toEqual(pale);
  expect(pale.length).toBeGreaterThan(0);
});

test.each(['Rewind', 'Branch'] as const)(
  '%s: the draft and its file wait behind the form, and are there again after Cancel, Escape and another thread',
  async (kind) => {
    seed();
    const rewind = vi.spyOn(api, 'rewind');
    const fork = vi.spyOn(api, 'fork');
    const { user, mock } = await openTask('t3');
    vi.spyOn(api, 'upload').mockReturnValue({
      done: Promise.resolve({ id: 'att-9', name: 'build.log', mime: 'text/plain', size: 17 }),
      abort: () => {},
    });
    await user.type(composer(), 'My draft');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello\n'], 'build.log', { type: 'text/plain' }));
    const isBack = async () => {
      await waitFor(() => expect(screen.queryByRole('form', { name: new RegExp(`^${kind}: `) })).toBeNull());
      expect(composer().value).toBe('My draft');
      expect(await screen.findByRole('button', { name: 'Remove build.log' })).toBeTruthy();
    };
    await isBack();
    const form = await start(user, kind);
    expect(screen.queryByRole('button', { name: 'Remove build.log' })).toBeNull();
    await user.click(form.getByRole('button', { name: 'Cancel' }));
    await isBack();
    // The form has the focus: Escape leaves it, and Enter answers nothing.
    await start(user, kind);
    expect(document.activeElement).toBe(await formOf(kind));
    await user.keyboard('{Enter}');
    await formOf(kind);
    await user.keyboard('{Escape}');
    await isBack();
    expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'Turn actions' }).at(-1));
    await start(user, kind);
    go('t4');
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Bump GitHub Actions pins'));
    go('t3');
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Doctor: add terminal line'),
    );
    await isBack();
    expect(line()).toBeNull();
    expect(mock.received).toEqual([]);
    expect(rewind).not.toHaveBeenCalled();
    expect(fork).not.toHaveBeenCalled();
  },
);
