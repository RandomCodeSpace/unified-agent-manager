import assert from 'node:assert/strict';
import test from 'node:test';
import type { Item, SessionDetail, UpdateData } from '../src/api';
import { createPageStore, textId } from '../src/state/pageStore.ts';
import { initialState, type State } from '../src/state.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  kind: 'assistant',
  time: '2026-01-01T00:00:00Z',
  ...over,
});

/** The store with thread `t1` on screen, what its texts were told, and how often React heard of a change. */
function opened(items: Item[], over: Partial<State> = {}) {
  const texts = new Map<string, string>();
  const calls: string[] = [];
  const detail = { id: 't1', items, subagents: [], pending: [] } as unknown as SessionDetail;
  const store = createPageStore(
    { ...initialState, ...over },
    {
      append: (id, part) => {
        calls.push('append');
        texts.set(id, (texts.get(id) ?? '') + part);
      },
      set: (id, text) => {
        calls.push('set');
        texts.set(id, text);
      },
      delete: (id) => void texts.delete(id),
    },
  );
  let draws = 0;
  store.dispatch({ type: 'select', id: 't1' });
  store.dispatch({ type: 'detail_loaded', detail: { ...detail, seq: 1 } });
  store.subscribe(() => draws++);
  draws = 0;
  let seq = 10;
  const frame = (name: string, data: object) => ({ name, session_id: 't1', seq: ++seq, ...data }) as UpdateData;
  const send = (...frames: UpdateData[]) => store.dispatch({ type: 'updates', data: frames });
  const words = (id: string, text: string, kind = 'assistant') => frame('delta', { item_id: id, kind, text });
  const textOf = (state: State, id: string) => state.detail?.items.find((i) => i.id === id)?.text;
  return { store, texts, calls, frame, send, words, textOf, draws: () => draws };
}

test('the words of a growing answer go to its text and not to React', () => {
  const { store, texts, calls, send, words, textOf, draws } = opened([
    item('u1', { kind: 'user', text: 'Hello' }),
    item('a1', { text: 'One', partial: true }),
  ]);
  assert.equal(texts.get('a1'), 'One');
  calls.length = 0;
  send(words('a1', ' two'), words('a1', ' three'));
  send(words('a1', ' four'));
  assert.equal(draws(), 0);
  assert.equal(texts.get('a1'), 'One two three four');
  assert.ok(
    calls.every((call) => call === 'append'),
    'the text is never copied as a whole',
  );
  assert.equal(textOf(store.shown(), 'a1'), 'One');
  assert.equal(textOf(store.now(), 'a1'), 'One two three four');
});

test('the first words of an item, its end and a frame of another kind draw the page with every word so far', () => {
  const { store, texts, send, words, frame, textOf, draws } = opened([item('a1', { partial: true })]);
  send(words('a1', 'One'));
  assert.equal(draws(), 1, 'the item gets its place on the page');
  assert.equal(textOf(store.shown(), 'a1'), 'One');
  send(words('a1', ' two'));
  assert.equal(draws(), 1);
  store.dispatch({ type: 'connection', status: 'reconnecting' });
  assert.equal(textOf(store.shown(), 'a1'), 'One two');
  assert.equal(texts.get('a1'), 'One two');
  const before = draws();
  send(words('a1', ' three'), frame('item', { item: item('a1', { text: 'One two three.' }) }));
  assert.equal(draws(), before + 1);
  assert.equal(textOf(store.shown(), 'a1'), 'One two three.');
  assert.equal(texts.has('a1'), false, 'the item has its whole text itself now');
});

test('a new item draws the page, and so does text of an item that does not grow', () => {
  const { store, send, words, frame, textOf, draws } = opened([item('a1', { text: 'Done' })]);
  send(words('a1', ' later'));
  assert.equal(draws(), 1);
  assert.equal(textOf(store.shown(), 'a1'), 'Done later');
  send(frame('item', { append: true, item: item('a2', { text: 'New', partial: true }) }));
  assert.equal(draws(), 2);
});

test('the page hears of an answer that grows past what it draws of a long one', () => {
  const { store, send, words, textOf, draws } = opened([
    item('a1', { text: 'x'.repeat((64 << 10) - 2), partial: true }),
  ]);
  send(words('a1', 'yy'));
  assert.equal(draws(), 0);
  send(words('a1', 'z'));
  assert.equal(draws(), 1);
  assert.equal(textOf(store.shown(), 'a1')?.length, (64 << 10) + 1);
  send(words('a1', 'more'));
  assert.equal(draws(), 1);
});

test('a text that came new, for example after a new connection, replaces the old one', () => {
  const { store, texts, frame, send } = opened([item('a1', { text: 'One two', partial: true })]);
  send(frame('item', { item: item('a1', { text: 'Another', partial: true }) }));
  assert.equal(texts.get('a1'), 'Another');
  store.dispatch({ type: 'select', id: null });
  assert.equal(texts.size, 0, 'nothing of a thread that was left stays');
});

test('an item of a subagent has a name of its own', () => {
  assert.equal(textId('m1'), 'm1');
  assert.equal(textId('m1', 'a1'), 'a1/m1');
});
