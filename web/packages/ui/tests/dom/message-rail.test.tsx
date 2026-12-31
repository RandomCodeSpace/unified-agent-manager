// What the rail beside the conversation gets: the user's own messages, also those whose page is not loaded, and the one
// whose reply runs on above what is drawn. The rail itself is Nodaic's, with its own tests.
import { render, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { MessageRailProps } from '@nodaic/chat';
import type { Item, SessionDetail } from '../../src/api';
import type { TaskHistory } from '../../src/components/task/useTaskHistory';

const drawn = vi.hoisted(() => ({ n: 0, props: undefined as unknown }));
vi.mock('@nodaic/chat', async (original) => ({
  ...(await original<typeof import('@nodaic/chat')>()),
  MessageRail: (props: MessageRailProps) => {
    drawn.n++;
    drawn.props = props;
    return null;
  },
}));
const { OwnMessagesRail } = await import('../../src/components/task/OwnMessagesRail');
const rail = () => drawn.props as MessageRailProps;
beforeEach(() => {
  drawn.n = 0;
  inView = undefined;
});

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
/** The item that the reader is at. */
let inView: string | undefined;
const history = {
  conversation: { current: { message: () => inView } },
  jump: true,
  jumpToMessage: (id: string) => went(id),
} as unknown as TaskHistory;
const view = { current: document.createElement('section') };
const pane = (session: SessionDetail) => <OwnMessagesRail session={session} view={view} history={history} />;

test('it has each message of the user with its start and its time, and goes to one by its id', () => {
  render(pane(thread(3)));
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(at(2)));
  expect(rail().messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  expect(rail().messages[0]).toEqual({
    id: 'm1',
    text: 'Message 1, the first line',
    time: `yesterday ${clock}`,
  });
  void rail().onGo!('m2', { signal: new AbortController().signal });
  expect(went).toHaveBeenCalledExactlyOnceWith('m2');
});

test('a reply that starts above the first loaded message belongs to its own message', async () => {
  const session = thread(12, 2);
  // The page starts within the reply to the tenth message, which only the outline has.
  const items = [{ id: 's', kind: 'tool', time: at(21) } as Item, ...session.items];
  inView = 's';
  render(pane({ ...session, items, history_index: items }));
  await waitFor(() => expect(rail().present).toBe('m10'));
});

test('its card gets the start of the reply as it is now, without a new drawing for each word', () => {
  const session = thread(12, 3);
  const { rerender } = render(pane(session));
  const { preview } = rail();
  expect(preview!('m12')).toEqual({ text: 'Message 12', reply: undefined });
  const reply = { id: 'r', kind: 'assistant', time: at(30), text: 'It is **done**' } as Item;
  rerender(pane({ ...session, items: [...session.items, reply] }));
  expect(preview!('m12')).toEqual({ text: 'Message 12', reply: 'It is done' });
  // Nothing of a message whose page is not loaded: its card has the outline's line.
  expect(preview!('m1')).toEqual({});
});

test('steps of a turn and streamed words draw nothing of it; a new message does, with its own text', () => {
  const session = thread(12, 3);
  const { rerender } = render(pane(session));
  const before = drawn.n;
  for (let n = 1; n <= 20; n++) {
    const items = [
      ...session.items,
      ...Array.from({ length: n }, (_, i) => ({ id: `t${i}`, kind: 'tool', time: at(30) })),
    ];
    const turn_timings = [{ id: 'turn', user_item_id: 'm12', state: 'working', tools: n }];
    rerender(pane({ ...session, items, history_index: [...items], turn_timings } as unknown as SessionDetail));
  }
  expect(drawn.n).toBe(before);
  // One sent since the page opened is in no outline yet, and the index has no text.
  const sent = [...session.items, { ...message(13), text: 'Just **sent**' }];
  rerender(pane({ ...session, items: sent, history_index: sent.map((item) => ({ ...item, text: undefined })) }));
  expect(rail().messages.at(-1)).toMatchObject({ id: 'm13', text: 'Just sent' });
  // A rewind takes messages away.
  rerender(pane(thread(9, 3)));
  expect(rail().messages).toHaveLength(9);
});
