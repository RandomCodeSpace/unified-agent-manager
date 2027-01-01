// What the rail beside the conversation gets: the user's own messages, also those whose page is not loaded, and the one
// whose reply runs on above what is drawn. The rail itself is Nodaic's, with its own tests.
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Item, SessionDetail } from '../../src/api';
import { useOwnMessagesRail } from '../../src/components/task/OwnMessagesRail';
import { Talk } from './talk';

const start = new Date();
start.setDate(start.getDate() - 1);
start.setHours(16, 42, 0, 0);
const at = (minute: number) => new Date(start.getTime() + minute * 60_000).toISOString();
const message = (n: number): Item => ({ id: `m${n}`, kind: 'user', time: at(n * 2), text: `Message ${n}` });

/** `count` messages of the user, the last `loaded` of them on the page. */
function thread(count: number, loaded = 1): SessionDetail {
  const all = Array.from({ length: count }, (_, i) => message(i + 1));
  const items = all.slice(count - loaded);
  return {
    items,
    history_index: items,
    outline: all.map(({ text, ...item }) => ({ ...item, text: `${text}, the first line` })),
  } as unknown as SessionDetail;
}
const went = vi.fn<(id: string) => Promise<boolean>>().mockResolvedValue(true);
const useRail = (session: SessionDetail) => useOwnMessagesRail(session, (id) => went(id));

function Pane({ session, away }: Readonly<{ session: SessionDetail; away?: boolean }>) {
  const rail = useRail(session);
  return (
    <Talk
      sessionId="s"
      workdir="/w"
      items={session.items}
      subagents={[]}
      interactions={[]}
      rail={rail}
      newer={away ? { state: 'more', onLoad: () => {} } : undefined}
    />
  );
}
const mark = async () => screen.findByRole('slider', { name: 'Your messages' });

test('it has each message of the user with its start and its time, and goes to one by its id', () => {
  const { result } = renderHook(useRail, { initialProps: thread(3) });
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(at(2)));
  expect(result.current.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  expect(result.current.messages[0]).toEqual({
    id: 'm1',
    text: 'Message 1, the first line',
    time: `yesterday ${clock}`,
  });
  void result.current.onGo!('m2', { signal: new AbortController().signal });
  expect(went).toHaveBeenCalledExactlyOnceWith('m2');
});

test('a reply that starts above the first loaded message belongs to its own message', async () => {
  const session = thread(12, 2);
  // The page starts within the reply to the tenth message, which only the outline has.
  const items = [{ id: 's', kind: 'tool', time: at(21) } as Item, ...session.items];
  render(<Pane session={{ ...session, items, history_index: items }} away />);
  const rail = await mark();
  await waitFor(() =>
    expect(rail.getAttribute('aria-valuetext')).toMatch(/^10 of 12, .*: Message 10, the first line$/),
  );
});

test('its card gets the start of the reply as it is now, without a new drawing for each word', async () => {
  const session = thread(12, 3);
  const { rerender } = render(<Pane session={session} />);
  const rail = await mark();
  const choose = (key: string) => fireEvent.keyDown(rail, { key });
  const description = () => rail.getAttribute('aria-valuetext');
  choose('End');
  await waitFor(() => expect(description()).toMatch(/: Message 12$/));
  const reply = { id: 'r', kind: 'assistant', time: at(30), text: 'It is **done**' } as Item;
  rerender(<Pane session={{ ...session, items: [...session.items, reply] }} />);
  choose('Home');
  await waitFor(() => expect(description()).toMatch(/: Message 1, the first line$/));
  choose('End');
  await waitFor(() => expect(description()).toMatch(/: Message 12. Answer: It is done$/));
});

test('steps of a turn and streamed words draw nothing of it; a new message does, with its own text', () => {
  const session = thread(12, 3);
  const { rerender, result } = renderHook(useRail, { initialProps: session });
  const before = result.current;
  for (let n = 1; n <= 20; n++) {
    const items = [
      ...session.items,
      ...Array.from({ length: n }, (_, i) => ({ id: `t${i}`, kind: 'tool', time: at(30) })),
    ];
    const turn_timings = [{ id: 'turn', user_item_id: 'm12', state: 'working', tools: n }];
    rerender({ ...session, items, history_index: [...items], turn_timings } as unknown as SessionDetail);
  }
  expect(result.current).toBe(before);
  // One sent since the page opened is in no outline yet, and the index has no text.
  const sent = [...session.items, { ...message(13), text: 'Just **sent**' }];
  rerender({ ...session, items: sent, history_index: sent.map((item) => ({ ...item, text: undefined })) });
  expect(result.current.messages.at(-1)).toMatchObject({ id: 'm13', text: 'Just sent' });
  // A rewind takes messages away.
  rerender(thread(9, 3));
  expect(result.current.messages).toHaveLength(9);
});
