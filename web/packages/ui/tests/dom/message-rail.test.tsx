// The rail of the user's messages beside the conversation: one mark each, neighbours sharing one when there are too
// many, by pointer and by keyboard. The conversation itself is not drawn for it.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import type { Item, SessionDetail } from '../../src/api';

const drawn = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../src/components/task/MessageRail', async (original) => {
  const actual = await original<typeof import('../../src/components/task/MessageRail')>();
  const { MessageRail } = actual;
  return {
    ...actual,
    MessageRail: (props: Parameters<typeof MessageRail>[0]) => {
      drawn.n++;
      return <MessageRail {...props} />;
    },
  };
});
const { RailSlot } = await import('../../src/components/task/railSlot');

/** 756px: 700px for the marks, as the rail keeps 8px free above and 48px below. */
const HEIGHT = 756;
let notify: (shown: Element[], hidden?: Element[]) => void;
let fine = true;
/** The observers made so far, and where the pane is. */
let observers = 0;
let rect = new DOMRect();

beforeEach(() => {
  fine = true;
  drawn.n = 0;
  observers = 0;
  rect = new DOMRect(100, 50, 900, HEIGHT);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        observers++;
        notify = (shown, hidden = []) =>
          act(() =>
            callback(
              [
                ...shown.map((target) => ({ target, isIntersecting: true })),
                ...hidden.map((target) => ({ target, isIntersecting: false })),
              ] as IntersectionObserverEntry[],
              this as unknown as IntersectionObserver,
            ),
          );
      }
      observe() {}
      disconnect() {}
    },
  );
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query.includes('pointer: fine')
      ? ({ ...media(query), matches: fine, addEventListener() {}, removeEventListener() {} } as MediaQueryList)
      : media(query),
  );
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => rect);
  onTestFinished(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

const start = new Date();
start.setDate(start.getDate() - 1);
start.setHours(16, 42, 0, 0);
const message = (n: number): Item => ({ id: `m${n}`, kind: 'user', time: start.toISOString(), text: `Message ${n}` });

/** `count` messages of the user, the last `loaded` of them on the page. */
function thread(count: number, loaded = 1, more: Item[] = []): SessionDetail {
  const all = Array.from({ length: count }, (_, i) => message(i + 1));
  const items = [...all.slice(count - loaded), ...more];
  return {
    id: 't',
    epoch: 'e',
    representation: 'compact-v1',
    items,
    history_index: items,
    outline: all.map(({ text, ...item }) => ({ ...item, text: `${text}, the first line` })),
  } as unknown as SessionDetail;
}

const view = createRef<HTMLElement>();
const log = createRef<HTMLDivElement>();
const went = vi.fn<(id: string) => Promise<boolean>>();
const pane = (session: SessionDetail, atEnd = true) => (
  <div data-testid="pane">
    <RailSlot session={session} items={session.items} view={view} log={log} atEnd={atEnd} onGo={went} />
    <section ref={view} aria-label="Conversation">
      <div ref={log}>
        {session.items[0]?.kind !== 'user' && <p data-reply="start">Reply</p>}
        {session.items
          .filter((item) => item.kind === 'user')
          .flatMap((item) => [
            <p key={item.id} data-history-anchor={item.id}>
              {item.text}
            </p>,
            <p key={`r-${item.id}`} data-reply={item.id}>
              Reply
            </p>,
          ])}
      </div>
    </section>
  </div>
);
const rail = () => screen.findByRole('slider', { name: 'Your messages' });
const says = async () => (await rail()).getAttribute('aria-valuetext');
const marks = () => Number(document.querySelector<HTMLElement>('[data-marks]')!.dataset.marks);
const row = (id: string) => document.querySelector(`[data-history-anchor="${id}"]`)!;
const reply = (id: string) => document.querySelector(`[data-reply="${id}"]`)!;
/** The card, or null; its text without the numbers' separators changed. */
const card = () => document.querySelector('[data-message-rail] > [aria-hidden]')?.textContent ?? null;
const mouse = (type: string, x: number, y: number, extra = {}) =>
  fireEvent(
    screen.getByTestId('pane'),
    new MouseEvent(type, { bubbles: true, clientX: 100 + x, clientY: 50 + y, button: 0, ...extra }) as PointerEvent,
  );
const pointer = (type: string, x: number, y: number, extra = {}) => {
  const event = new PointerEvent(type, {
    bubbles: true,
    clientX: 100 + x,
    clientY: 50 + y,
    pointerType: 'mouse',
    button: 0,
    ...extra,
  });
  fireEvent(screen.getByTestId('pane'), event);
  return event;
};
const click = (x: number, y: number) => {
  const down = pointer('pointerdown', x, y);
  mouse('click', x, y);
  return down;
};

test('it shows from eight messages on, and only with a mouse and the gutter for it', async () => {
  const { rerender } = render(pane(thread(7)));
  await act(async () => {});
  expect(screen.queryByRole('slider')).toBeNull();
  rerender(pane(thread(8)));
  expect(await says()).toBe('8 of 8: Message 8, the first line');
  expect(marks()).toBe(8);
  cleanup();
  fine = false;
  render(pane(thread(8)));
  await act(async () => {});
  expect(screen.queryByRole('slider')).toBeNull();
});

test('neighbours share a mark when there is no room for one each, and the pointer still reaches every message', async () => {
  went.mockResolvedValue(true);
  render(pane(thread(367)));
  await rail();
  expect(marks()).toBe(175);
  // 175 marks at 4px, centred in the 700px below the first 8.
  const reached = new Set<string>();
  for (let y = 8; y < 708; y++) {
    pointer('pointermove', 10, y);
    reached.add(card()!.match(/(\d+) of 367/)![1]);
  }
  expect(reached.size).toBe(367);
  went.mockClear();
  click(10, 8);
  expect(went).toHaveBeenLastCalledWith('m1');
  click(10, 707);
  expect(went).toHaveBeenLastCalledWith('m367');
});

test('a card says the message, the start of its reply when that is loaded, and when it was sent', async () => {
  const done: Item = { id: 'a', kind: 'assistant', time: start.toISOString(), text: '## Done\n\nAll **tests** pass.' };
  render(pane(thread(20, 1, [done])));
  await rail();
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(start);
  // Twenty marks at 10px stand in the middle: from 258px to 458px.
  pointer('pointermove', 10, 262);
  expect(card()).toBe(`Message 1, the first line1 of 20 · yesterday ${clock}`);
  pointer('pointermove', 10, 453);
  expect(card()).toBe(`Message 20Done All tests pass.20 of 20 · yesterday ${clock}`);
  // Beside the gutter there is none, nor while a press that began elsewhere selects text.
  pointer('pointermove', 30, 453);
  expect(card()).toBeNull();
  pointer('pointermove', 10, 453, { buttons: 1 });
  expect(card()).toBeNull();
});

test('a press in the gutter stays the conversation’s: it can start a selection, and only a click goes to a message', async () => {
  went.mockResolvedValue(true);
  went.mockClear();
  render(pane(thread(20)));
  const slider = await rail();
  // Nothing of the rail is under the pointer, and the press keeps what a browser does with it.
  expect(slider.parentElement!.className).toContain('pointer-events-none');
  expect(pointer('pointerdown', 10, 300).defaultPrevented).toBe(false);
  mouse('click', 200, 340);
  expect(went).not.toHaveBeenCalled();
  pointer('pointerdown', 10, 300);
  mouse('click', 14, 330);
  expect(went).not.toHaveBeenCalled();
  pointer('pointerdown', 200, 300);
  mouse('click', 10, 300);
  expect(went).not.toHaveBeenCalled();
  click(10, 300);
  expect(went).toHaveBeenCalledExactlyOnceWith('m5');
});

test('the arrow keys, Home and End move, Enter goes there and Esc closes the card', async () => {
  went.mockResolvedValue(true);
  went.mockClear();
  const outside = vi.fn();
  document.addEventListener('keydown', outside);
  onTestFinished(() => document.removeEventListener('keydown', outside));
  render(pane(thread(26)));
  const slider = await rail();
  expect(slider.tabIndex).toBe(0);
  expect(document.querySelectorAll('[data-message-rail] [tabindex]')).toHaveLength(1);
  const press = (key: string) => fireEvent.keyDown(slider, { key });
  press('ArrowUp');
  expect(await says()).toBe('25 of 26: Message 25, the first line');
  press('Home');
  press('ArrowUp');
  expect(slider.getAttribute('aria-valuenow')).toBe('1');
  press('ArrowDown');
  expect(card()).toContain('2 of 26');
  press('Escape');
  expect(card()).toBeNull();
  // Closed, Esc is the page's again.
  press('Escape');
  expect(outside).toHaveBeenCalledTimes(1);
  press('End');
  press('ArrowUp');
  press('Enter');
  expect(went).toHaveBeenCalledExactlyOnceWith('m25');
  expect(card()).toBeNull();
  expect(await says()).toBe('25 of 26: Message 25, the first line');
});

test('the message in view is marked: the first in the upper part, else the one whose turn fills it, the last at the end', async () => {
  const session = thread(12, 5);
  const { rerender } = render(pane(session, false));
  await rail();
  notify([reply('m9'), row('m10'), reply('m10')]);
  expect(await says()).toContain('10 of 12');
  notify([], [reply('m9'), row('m10')]);
  expect(await says()).toContain('10 of 12');
  // Between two rows nothing is there: the mark stays.
  notify([], [reply('m10')]);
  expect(await says()).toContain('10 of 12');
  notify([reply('m8')]);
  expect(await says()).toContain('8 of 12');
  rerender(pane(session, true));
  expect(await says()).toContain('12 of 12');
});

test('the message one went to stays marked while its page loads and until the reader scrolls; a failed one does not', async () => {
  let arrive: (found: boolean) => void = () => {};
  went.mockImplementation(() => new Promise((resolve) => (arrive = resolve)));
  render(pane(thread(20), false));
  await rail();
  notify([reply('m20')]);
  click(10, 262);
  expect(await says()).toContain('1 of 20');
  // A double click asks once: a second jump would end the first.
  went.mockClear();
  click(10, 262);
  expect(went).not.toHaveBeenCalled();
  // The pages on the way move the view: that is not the reader.
  fireEvent.wheel(document.body);
  expect(await says()).toContain('1 of 20');
  await act(async () => arrive(true));
  expect(await says()).toContain('1 of 20');
  fireEvent.wheel(document.body);
  expect(await says()).toContain('20 of 20');
  click(10, 262);
  await act(async () => arrive(false));
  expect(await says()).toContain('20 of 20');
});

test('a reply that starts above the first loaded message is marked as its own message’s', async () => {
  const session = thread(12, 2);
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
  const timed = <T extends { id: string }>(item: T) => ({ ...item, time: at(Number(item.id.slice(1)) * 2) });
  // The page starts within the reply to the tenth message, which only the outline has.
  const items = [{ id: 's21', kind: 'tool', time: at(21) } as Item, ...session.items.map(timed)];
  render(pane({ ...session, items, history_index: items, outline: session.outline!.map(timed) }, false));
  await rail();
  notify([reply('start')]);
  expect(await says()).toContain('10 of 12');
  notify([row('m11')], [reply('start')]);
  expect(await says()).toContain('11 of 12');
});

test('the pointer reaches the right mark after the pane moved under it', async () => {
  render(pane(thread(20)));
  await rail();
  pointer('pointerenter', 200, 262);
  pointer('pointermove', 10, 262);
  expect(card()).toContain('1 of 20');
  // A banner above pushes the pane 40px down, the pointer still in it.
  rect = new DOMRect(100, 90, 900, HEIGHT);
  pointer('pointermove', 10, 262 + 40);
  expect(card()).toContain('1 of 20');
  // The sidebar opens: the pane starts 200px further right, and there is its gutter.
  rect = new DOMRect(300, 90, 700, HEIGHT);
  pointer('pointermove', 10, 262 + 40);
  expect(card()).toBeNull();
  pointer('pointermove', 210, 262 + 40);
  expect(card()).toContain('1 of 20');
});

test('a key pressed anywhere but on the rail ends the choice, as Enter on "Jump to bottom" does', async () => {
  went.mockResolvedValue(true);
  const session = thread(20);
  const { rerender } = render(pane(session, false));
  const slider = await rail();
  await act(async () => click(10, 262));
  fireEvent.keyDown(slider, { key: 'ArrowDown' });
  fireEvent.keyDown(slider, { key: 'Escape' });
  expect(await says()).toContain('1 of 20');
  // The button stands in the dock, outside the conversation.
  fireEvent.keyDown(document.body, { key: 'Enter' });
  rerender(pane(session, true));
  expect(await says()).toContain('20 of 20');
});

test('fifty steps of a turn draw nothing of it and make no new observer', async () => {
  const session = thread(12, 3);
  const step = (n: number): Item => ({ id: `t${n}`, kind: 'tool', time: start.toISOString() });
  /** After `n` steps, with new lists each time, as the service's events give them. */
  const after = (n: number): SessionDetail => {
    const items = [...session.items, ...Array.from({ length: n }, (_, i) => step(i))];
    const turn_timings = [{ id: 'turn', user_item_id: 'm12', state: 'working', tools: n }];
    return { ...session, items, history_index: [...items], turn_timings } as unknown as SessionDetail;
  };
  const { rerender } = render(pane(after(1)));
  await rail();
  const [made, shown] = [observers, drawn.n];
  for (let n = 2; n <= 51; n++) rerender(pane(after(n)));
  expect(observers).toBe(made);
  expect(drawn.n).toBe(shown);
  // The next message has a row of its own to look at, and so has its reply once it starts.
  const next = after(51);
  const items = [...next.items, message(13)];
  rerender(pane({ ...next, items, history_index: items }));
  await waitFor(() => expect(observers).toBe(made + 1));
  rerender(pane({ ...next, items: [...items, step(99)], history_index: [...items, step(99)] }));
  expect(observers).toBe(made + 2);
});

test('a streamed word goes through the items of the page alone, not through the index of the whole thread', async () => {
  const session = thread(12, 3);
  const index = [...session.items];
  const timings = [{ user_item_id: 'm12', woke: true }];
  const looks = [vi.spyOn(index, 'filter'), vi.spyOn(timings, 'flatMap')];
  const said = (text: string) =>
    ({
      ...session,
      items: [...session.items, { id: 'a', kind: 'assistant', time: start.toISOString(), text }],
      history_index: index,
      turn_timings: timings,
    }) as unknown as SessionDetail;
  const { rerender } = render(pane(said('One')));
  await rail();
  const before = looks.map((look) => look.mock.calls.length);
  rerender(pane(said('One two')));
  rerender(pane(said('One two three')));
  expect(looks.map((look) => look.mock.calls.length)).toEqual(before);
});

test('a streamed word draws nothing of it, and a rewind takes its messages away', async () => {
  const session = thread(12, 3);
  const { rerender } = render(pane(session));
  await rail();
  const word = (text: string): SessionDetail => ({
    ...session,
    items: [...session.items, { id: 'a', kind: 'assistant', time: start.toISOString(), text }],
  });
  // The reply's first word gives its turn a row of its own to look at.
  rerender(pane(word('One')));
  const before = drawn.n;
  rerender(pane(word('One two')));
  rerender(pane(word('One two three')));
  expect(drawn.n).toBe(before);
  // One sent since the page opened is in no outline yet: its own text says it.
  const sent = [...session.items, { ...message(13), text: 'Just **sent**' }];
  rerender(pane({ ...session, items: sent, history_index: sent.map((item) => ({ ...item, text: undefined })) }));
  await waitFor(async () => expect(await says()).toBe('13 of 13: Just sent'));
  rerender(pane(thread(9, 3)));
  await waitFor(async () => expect(await says()).toBe('9 of 9: Message 9, the first line'));
  expect(marks()).toBe(9);
});
