// The bar at text selected in a reply (components/QuoteBar.tsx): Quote, Ask aside, Copy. Where it stands is in
// web/e2e/transcript-quote.spec.ts.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type Submission } from '../../src/api';
import { forgetAsides } from '../../src/lib/asides';
import { composer, openTask, renderApp, sidebar, type User } from './render';

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
  forgetAsides();
});

const replies = () => [
  ...document.querySelectorAll<HTMLElement>('section[aria-label="Conversation"] [data-reply-text]'),
];
const bar = () => screen.queryByRole('toolbar', { name: 'Selected text' });
const textIn = (el: Element) => {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent!.trim().length > 8) return n;
  throw new Error('no text');
};
/** Selects as a mouse does: a press, the selection, the release. */
function select(from: Node, start: number, to: Node, end: number) {
  fireEvent.pointerDown(document.body, { button: 0 });
  act(() => document.getSelection()!.setBaseAndExtent(from, start, to, end));
  fireEvent.pointerUp(document.body, { button: 0 });
}
async function selectReply(n = 0, length = 8) {
  const node = textIn(replies()[n]);
  select(node, 0, node, length);
  await waitFor(() => expect(bar()).not.toBeNull());
  return node.textContent!.slice(0, length).trimEnd();
}
/** Long enough for a bar that would come. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));

test('Quote puts the text after the draft and goes to the message box', async () => {
  const { user } = await openTask('t3');
  await user.type(composer(), 'Look at this:');
  const text = await selectReply();
  expect(
    within(bar()!)
      .getAllByRole('button')
      .map((b) => b.textContent),
  ).toEqual(['Quote', 'Ask aside', 'Copy']);
  // It takes no focus by itself.
  expect(bar()!.contains(document.activeElement)).toBe(false);
  await user.click(within(bar()!).getByRole('button', { name: 'Quote' }));
  await waitFor(() => expect(composer().value).toBe(`Look at this:\n\n> ${text}\n\n`));
  expect(document.activeElement).toBe(composer());
  expect(composer().selectionStart).toBe(composer().value.length);
  expect(bar()).toBeNull();
  // A second one goes after it.
  const more = await selectReply(1);
  await user.click(within(bar()!).getByRole('button', { name: 'Quote' }));
  await waitFor(() => expect(composer().value).toBe(`Look at this:\n\n> ${text}\n\n> ${more}\n\n`));
});

test('Ask aside starts a side question, and the draft waits for it', async () => {
  const ask = vi.spyOn(api, 'askAside');
  const { user } = await openTask('t3');
  await user.type(composer(), 'My draft');
  const text = await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Ask aside' }));
  await waitFor(() => expect(composer().value).toBe(`/btw > ${text}\n\n`));
  expect(document.activeElement).toBe(composer());
  expect(screen.getByText('Your draft is kept. It comes back after the question.')).toBeTruthy();
  // What the storage keeps is the draft.
  await settled();
  expect(JSON.parse(localStorage.getItem('uam.draft.t3')!).text).toBe('My draft');
  await user.type(composer(), 'Why?');
  await screen.findByRole('button', { name: 'Ask aside' });
  await user.keyboard('{Enter}');
  await waitFor(() => expect(ask).toHaveBeenCalled());
  expect(ask.mock.calls[0][2]).toBe(`> ${text}\n\nWhy?`);
  await waitFor(() => expect(composer().value).toBe('My draft'));
  expect(screen.queryByText(/^Your draft is kept/)).toBeNull();
});

test('a side question taken out gives the draft back; without a draft the box is just used', async () => {
  const { user } = await openTask('t3');
  await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Ask aside' }));
  await waitFor(() => expect(composer().value).toMatch(/^\/btw > /));
  expect(screen.queryByText(/^Your draft is kept/)).toBeNull();
  await user.clear(composer());
  await user.type(composer(), 'My draft');
  await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Ask aside' }));
  await waitFor(() => expect(composer().value).toMatch(/^\/btw > /));
  await user.clear(composer());
  await waitFor(() => expect(composer().value).toBe('My draft'));
});

/** Leaves `draft` waiting for a side question, and puts a message in the question's place. */
async function messageInstead(user: User, draft: string, message: string) {
  await user.type(composer(), draft);
  await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Ask aside' }));
  await waitFor(() => expect(composer().value).toMatch(/^\/btw > /));
  await settled();
  fireEvent.change(composer(), { target: { value: message } });
}
const storedText = () => JSON.parse(localStorage.getItem('uam.draft.t3') ?? '{}').text;

describe('a message sent in place of the side question', () => {
  /** What the service says about it, once the test does. */
  let answer: { resolve: (s: Submission) => void; reject: (e: unknown) => void };
  async function sent() {
    const prompt = vi
      .spyOn(api, 'prompt')
      .mockImplementation(() => new Promise((resolve, reject) => (answer = { resolve, reject })));
    const { user } = await openTask('t3');
    await messageInstead(user, 'My draft', 'Run the tests');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(prompt.mock.calls.map(([, text]) => text)).toEqual(['Run the tests']));
    return user;
  }
  const open = async (user: User, id: string) => {
    await sidebar();
    await user.click(document.querySelector(`nav [data-task-row="${id}"] button`)!);
    await waitFor(() => expect(location.hash).toBe(`#task=${id}`));
    await waitFor(() => expect(composer().value).not.toBe('Run the tests'));
  };
  const accepted: Submission = { request_id: 'sub-1', status: 'accepted', time: '' };

  test('leaves the draft that waits', async () => {
    await sent();
    await act(async () => answer.resolve(accepted));
    // At once: a reload now must find it.
    expect(storedText()).toBe('My draft');
    await waitFor(() => expect(composer().value).toBe('My draft'));
  });

  test('leaves it also when the thread was left before the answer', async () => {
    const user = await sent();
    await open(user, 't10');
    await act(async () => answer.resolve(accepted));
    expect(storedText()).toBe('My draft');
    await open(user, 't3');
    await waitFor(() => expect(composer().value).toBe('My draft'));
  });

  test('comes back itself, before that draft, when it did not go', async () => {
    const user = await sent();
    await open(user, 't10');
    await act(async () => answer.reject(new ApiError(503, 'UAM is stopping')));
    await open(user, 't3');
    await waitFor(() => expect(composer().value).toBe('Run the tests\n\nMy draft'));
  });
});

test('a file added beside the side question goes to the draft, which comes back', async () => {
  const ask = vi.spyOn(api, 'askAside');
  const { user } = await openTask('t3');
  await user.type(composer(), 'My draft');
  await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Ask aside' }));
  await waitFor(() => expect(composer().value).toMatch(/^\/btw > /));
  await user.upload(
    document.querySelector<HTMLInputElement>('form input[type="file"]')!,
    new File(['a log'], 'build.log', { type: 'text/plain' }),
  );
  await user.type(composer(), 'Why?');
  await screen.findByRole('button', { name: 'Ask aside' });
  await user.keyboard('{Enter}');
  await waitFor(() => expect(ask).toHaveBeenCalled());
  await waitFor(() => expect(composer().value).toBe('My draft'));
  expect(within(composer().closest('form')!).getByTitle('build.log')).toBeTruthy();
});

test('a question that comes meanwhile leaves both: first the side question comes back, then the draft', async () => {
  const { user, mock } = await openTask('t3');
  await user.type(composer(), 'My draft');
  await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Ask aside' }));
  await waitFor(() => expect(composer().value).toMatch(/^\/btw > /));
  await user.type(composer(), 'Why?');
  const aside = composer().value;
  const interaction = {
    id: 'q-9',
    kind: 'question',
    title: 'Which one?',
    state: 'pending',
    time: new Date().toISOString(),
    questions: [{ text: 'Which one?', custom: true }],
  };
  act(() => mock.broadcast('interaction', { session_id: 't3', interaction }));
  await screen.findByText('Draft kept: My draft');
  expect(composer().value).toBe('');
  // A quote is an answer too; a side question waits until this one is answered.
  const text = await selectReply();
  expect(within(bar()!).queryByRole('button', { name: 'Ask aside' })).toBeNull();
  await user.click(within(bar()!).getByRole('button', { name: 'Quote' }));
  await waitFor(() => expect(composer().value).toBe(`> ${text}\n\n`));
  act(() => mock.broadcast('interaction', { session_id: 't3', interaction: { ...interaction, state: 'expired' } }));
  await waitFor(() => expect(composer().value).toBe(aside));
  await user.clear(composer());
  await waitFor(() => expect(composer().value).toBe('My draft'));
});

test('Copy copies the text and says so', async () => {
  const { user } = await openTask('t3');
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  const text = await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Copy' }));
  expect(write).toHaveBeenCalledWith(text);
  await waitFor(() => expect(within(bar()!).getByRole('button', { name: 'Copied' })).toBeTruthy());
  expect(composer().value).toBe('');
});

test('a Copy that fails leaves the bar as it works: it still follows the selection', async () => {
  const { user } = await openTask('t3');
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
  await selectReply();
  await user.click(within(bar()!).getByRole('button', { name: 'Copy' }));
  // The selection of the press itself does not count.
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 600)));
  expect(within(bar()!).getByRole('button', { name: 'Copy' })).toBeTruthy();
  act(() => document.getSelection()!.removeAllRanges());
  await waitFor(() => expect(bar()).toBeNull());
});

test('Tab goes from the selection to the bar, and Escape there gives the focus back to the conversation', async () => {
  const { user } = await openTask('t3');
  await selectReply();
  act(() => (document.activeElement as HTMLElement).blur());
  await user.keyboard('{Tab}');
  expect(document.activeElement).toBe(within(bar()!).getByRole('button', { name: 'Quote' }));
  await user.keyboard('{Tab}');
  expect(document.activeElement).toBe(within(bar()!).getByRole('button', { name: 'Ask aside' }));
  await user.keyboard('{Escape}');
  expect(bar()).toBeNull();
  expect(document.activeElement).toBe(document.querySelector('section[aria-label="Conversation"]'));
  // From another place Tab goes where it always does.
  await selectReply();
  act(() => composer().focus());
  await user.keyboard('{Tab}');
  expect(bar()!.contains(document.activeElement)).toBe(false);
});

/** Where the bar stands in a conversation of `height`, for text selected at `top`. */
async function placeIn(height: number, width: number, pointer: { pointerType: string }) {
  await openTask('t3');
  const box = (top: number, h: number, w: number) =>
    ({ top, left: 0, bottom: top + h, right: w, width: w, height: h }) as DOMRect;
  vi.spyOn(document.querySelector('section[aria-label="Conversation"]')!, 'getBoundingClientRect').mockReturnValue(
    box(0, height, width),
  );
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(box(height / 2, 20, 100));
  const node = textIn(replies()[0]);
  fireEvent.pointerDown(document.body, { button: 0, ...pointer });
  act(() => document.getSelection()!.setBaseAndExtent(node, 0, node, 8));
  fireEvent.pointerUp(document.body, { button: 0, ...pointer });
  await waitFor(() => expect(bar()).not.toBeNull());
  return { top: parseFloat(bar()!.style.top), left: parseFloat(bar()!.style.left) };
}

test.each([
  ['above the 44px row at the foot', 600, 390, { top: 600 - 44 - 8 - 52, left: 195 }],
  ['in a very low window never above the conversation', 80, 390, { top: 8, left: 195 }],
  ['in the middle of a narrow one', 600, 240, { top: 600 - 44 - 8 - 52, left: 120 }],
])('for a finger it stands %s', async (_where, height, width, want) => {
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === '(pointer: coarse)'
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : media(query),
  );
  expect(await placeIn(height, width, { pointerType: 'touch' })).toEqual(want);
});

test('only text of one reply gets the bar', async () => {
  await openTask('t3');
  const [first, second] = [textIn(replies()[0]), textIn(replies()[1])];
  select(first, 0, second, 4);
  await settled();
  expect(bar()).toBeNull();
  const own = textIn(document.querySelector('[role="log"] [class*="max-w-[min(88%,720px)]"]')!);
  select(own, 0, own, 6);
  await settled();
  expect(bar()).toBeNull();
  // A triple click ends at the start of what follows the reply.
  const after = document.createElement('p');
  after.textContent = 'next block';
  replies()[0].parentElement!.append(after);
  select(first, 0, after, 0);
  await waitFor(() => expect(bar()).not.toBeNull());
  after.remove();
});

test('an archived thread has no box for it, so no bar', async () => {
  renderApp('#task=t12');
  await waitFor(() => expect(replies().length).toBeGreaterThan(0));
  const node = textIn(replies()[0]);
  select(node, 0, node, 8);
  await settled();
  expect(bar()).toBeNull();
});

test('Escape, a press elsewhere and a scroll close it', async () => {
  const { user } = await openTask('t3');
  await selectReply();
  const escape = vi.fn();
  document.addEventListener('keydown', escape);
  await user.keyboard('{Escape}');
  document.removeEventListener('keydown', escape);
  expect(bar()).toBeNull();
  // It was for the bar only.
  expect(escape).not.toHaveBeenCalled();
  await selectReply();
  fireEvent.pointerDown(document.body);
  expect(bar()).toBeNull();
  fireEvent.pointerUp(document.body);
  await selectReply();
  fireEvent.scroll(document.querySelector('section[aria-label="Conversation"]')!);
  expect(bar()).toBeNull();
});
