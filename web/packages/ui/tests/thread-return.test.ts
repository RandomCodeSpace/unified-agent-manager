// A thread that was on screen before comes back: what the page had of it stays, with what is new since.
import assert from 'node:assert/strict';
import test from 'node:test';
import { itemCursor } from '../src/lib/historyWindow.ts';
import { RecentTasks } from '../src/lib/recentTasks.ts';
import { initialState, reducer, type Action, type State } from '../src/state.ts';
import { createPageStore, pageOfThread } from '../src/state/pageStore.ts';

const item = (id: number, text = `message ${id}`, more = {}) => ({ id: String(id), kind: 'assistant', text, ...more });
const items = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => item(from + i));
const thread = (id: string, list: ReturnType<typeof item>[], more = {}) => ({
  id,
  project_id: 'p',
  name: id,
  state: 'completed',
  representation: 'compact-v1',
  epoch: 'epoch',
  detail_stream: true,
  items: list,
  outline: list.map((one) => ({ id: one.id })),
  interactions: [],
  subagents: [],
  history_before: '',
  ...more,
});
type Detail = ReturnType<typeof thread>;

/** The page: it remembers the thread that it leaves (lib/useThreadMemory.ts). */
function page(first: Detail) {
  const memory = new RecentTasks();
  const store = createPageStore(
    { ...initialState, loaded: true, snapshotSeq: 1, connection: 'connected', selectedId: first.id } as State,
    { append: () => {}, set: () => {}, delete: () => {} },
  );
  const act = (action: unknown) => store.dispatch(action as Action);
  let seq = 1;
  const comes = (session: Detail) => act({ type: 'thread', data: { seq: ++seq, session } });
  comes(first);
  return {
    store,
    act,
    comes,
    state: () => store.shown(),
    choose(id: string) {
      const { detail, detailGeneration: generation, agentSteps } = store.now();
      if (detail) memory.remember(detail, { generation, agentSteps });
      act({ type: 'select', id, cached: memory.get(id) });
    },
  };
}
const other = thread('other', items(0, 3));

test('nothing new since: the page has the same record, and nothing is there to draw', () => {
  const { state, choose, comes } = page(thread('t', items(0, 5)));
  const was = state();
  choose('other');
  comes(other);
  assert.notEqual(state().detailGeneration, was.detailGeneration);
  choose('t');
  assert.equal(state().previous, was.detail);
  assert.equal(state().detail, null);
  assert.equal(state().detailGeneration, was.detailGeneration);
  comes(thread('t', items(0, 5)));
  for (const key of ['detail', 'detailGeneration', 'bodyVersions', 'agents', 'agentSteps'] as const)
    assert.equal(state()[key], was[key], key);
});

test('what is new since comes to what was read before, and all other messages are the same objects', () => {
  const { state, act, choose, comes } = page(thread('t', items(10, 20), { history_before: itemCursor('10') }));
  act({ type: 'history_loading', sessionId: 't', before: itemCursor('10') });
  const older = { seq: 3, epoch: 'epoch', items: items(0, 10), before: '', after: '' };
  act({ type: 'history_loaded', sessionId: 't', before: itemCursor('10'), page: older });
  const was = state().detail!;
  assert.equal(was.items.length, 20);
  choose('other');
  comes(other);
  choose('t');
  const now = [...items(12, 19), item(19, 'message 19, longer', { compact: true }), item(20)];
  comes(
    thread('t', now, { history_before: itemCursor('12'), outline: [...was.outline!, { id: '20' }], state: 'running' }),
  );
  const { detail, bodyVersions, detailGeneration } = state();
  assert.deepEqual(
    detail!.items.map((one) => one.id),
    Array.from({ length: 21 }, (_, i) => String(i)),
  );
  assert.equal(detail!.history_before, '');
  assert.equal(detail!.state, 'running');
  detail!.items.slice(0, 19).forEach((one, i) => assert.equal(one, was.items[i]));
  // An opened text that changed is read again; the record is the same one.
  assert.deepEqual(bodyVersions, { '["","19"]': state().detailSeq });
  assert.equal(detailGeneration, 1);
});

for (const [name, now] of [
  ['another run of the service', thread('t', items(0, 5), { epoch: 'new' })],
  ['a conversation that went back', thread('t', items(0, 3))],
  ['one that went on past what the page had', thread('t', items(40, 60), { history_before: itemCursor('40') })],
] as const)
  test(`${name} is a new record`, () => {
    const { state, choose, comes } = page(thread('t', items(0, 5)));
    const was = state();
    choose('other');
    comes(other);
    choose('t');
    comes(now);
    assert.deepEqual(
      state().detail!.items.map((one) => one.id),
      now.items.map((one) => one.id),
    );
    assert.ok(state().detailGeneration > was.detailGeneration);
  });

test('a reader at an older place gets the newest messages as a new record', () => {
  const state = {
    ...initialState,
    loaded: true,
    snapshotSeq: 1,
    selectedId: null,
  } as State;
  const old = { ...thread('t', items(0, 5)), history_after: itemCursor('4') };
  const chosen = reducer(state, {
    type: 'select',
    id: 't',
    cached: { detail: old, generation: 1 },
  } as unknown as Action);
  const now = thread('t', items(0, 9));
  const back = reducer(chosen, { type: 'thread', data: { seq: 2, session: now } } as unknown as Action);
  assert.equal(back.detail!.items.length, 9);
  assert.ok(!back.detail!.history_after);
  assert.notEqual(back.detailGeneration, 1);
});

test('a thread that stays ready sees the page only while its own record is there', () => {
  const { store, choose, comes, act } = page(thread('t', items(0, 5)));
  const own = pageOfThread(store, 't');
  const last = store.shown();
  assert.equal(own.shown(), last);
  choose('other');
  assert.equal(own.shown(), last);
  comes(other);
  act({ type: 'connection', status: 'offline' });
  assert.equal(own.shown(), last);
  act({ type: 'connection', status: 'connected' });
  choose('t');
  assert.equal(own.shown(), last);
  comes(thread('t', items(0, 6)));
  assert.equal(own.shown(), store.shown());
  assert.equal(own.now, store.now);
});
