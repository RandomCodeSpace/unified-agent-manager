import assert from 'node:assert/strict';
import test from 'node:test';
import {
  firstLine,
  stepsText,
  tallyWords,
  todoCue,
  todoDetail,
  todoLedger,
  todoOrigins,
  todoTally,
  todoTurns,
  todoWord,
  turnSections,
} from '../src/lib/todos.ts';

const row = (id, status, extra = {}) => ({ id, title: `Row ${id}`, status, ...extra });
const view = (todos, extra = {}) => {
  const count = (s) => todos.filter((t) => t.status === s).length;
  return {
    known: true,
    touched: true,
    todos,
    counts: {
      total: todos.length,
      done: count('done'),
      blocked: count('blocked'),
      in_progress: count('in_progress'),
      pending: count('pending'),
      open: count('pending') + count('in_progress'),
    },
    ...extra,
  };
};

test('counts from before the split: what they say, never a guess at in progress or to do', () => {
  // A service that counts only `open`: the open rows stay one count.
  assert.deepEqual(todoTally({ done: 5, total: 7, blocked: 1, open: 1 }), {
    done: 5,
    total: 7,
    stages: [{ status: 'blocked', n: 1 }],
    open: 1,
  });
  assert.equal(tallyWords(todoTally({ done: 5, total: 7, blocked: 1, open: 1 })), '5 of 7 done, 1 blocked, 1 open');
  assert.equal(tallyWords(todoTally({ done: 1, total: 3, open: 2 })), '1 of 3 done, 2 open');
  // Stages with no rows are left out.
  assert.equal(tallyWords(todoTally({ done: 1, total: 1 })), '1 of 1 done');
  // Split counts carry `open` too: nothing is left over.
  assert.equal(todoTally({ done: 1, total: 4, in_progress: 1, pending: 2, open: 3 }).open, 0);
});

test("the cue is the turn's latest row done or blocked; a blocked one wins a tie; older changes are not news", () => {
  const since = '2026-10-08T12:00:00Z';
  const at = (s) => `2026-10-08T12:00:${String(s).padStart(2, '0')}Z`;
  const done = [
    row('a', 'done', { changed_at: at(10) }),
    row('b', 'done', { changed_at: at(20) }),
    row('c', 'pending'),
  ];
  // A row done says how far the list got, every open stage included.
  assert.deepEqual(todoCue(view(done), since), { key: 'done 2', words: '2 of 3 done, 1 to do' });
  const blocked = [...done, row('d', 'blocked', { changed_at: at(20), title: 'Sign in' })];
  assert.deepEqual(todoCue(view(blocked), since), { key: 'blocked d', words: 'Blocked: Sign in' });
  // Changes from before the turn and rows without a time say nothing.
  assert.equal(
    todoCue(view([row('a', 'done', { changed_at: '2026-10-08T11:59:00Z' }), row('b', 'blocked')]), since),
    undefined,
  );
});

test('the word of each state', () => {
  assert.deepEqual(['in_progress', 'blocked', 'pending', 'done'].map(todoWord), [
    'In progress',
    'Blocked',
    'To do',
    'Done',
  ]);
});

test('the ledger merges every row the turns kept by id: the latest state wins, the stamp is the turn that changed its status, the live list is newest, and its missing rows read as removed', () => {
  const at = (m) => `2026-10-22T13:${String(m).padStart(2, '0')}:00Z`;
  const timings = [{ id: 'tt1' }, { id: 'tt2' }, { id: 'tt3' }];
  const rec = (timing_id, ended_at, todos) => ({ timing_id, ended_at, todos, counts: {} });
  const turns = [
    // A row without a time stamps the turn's end.
    rec('tt1', at(41), [row('a', 'pending', { changed_at: at(40) }), row('b', 'done')]),
    rec('tt2', at(58), [
      row('a', 'in_progress', { title: 'Row a, renamed', changed_at: at(52) }),
      row('c', 'blocked', { note: 'no token', changed_at: at(53) }),
      row('d', 'done', { changed_at: at(57) }),
    ]),
  ];
  // The live list confirms a, b and c (their stamps stay), lacks d (removed) and adds e (the running turn's, no turn yet).
  const live = view([
    row('a', 'in_progress', { title: 'Row a, renamed', changed_at: at(52) }),
    row('b', 'done'),
    row('c', 'blocked', { note: 'no token' }),
    row('e', 'in_progress', { changed_at: at(63) }),
  ]);
  const flat = (rows) => rows.map((r) => [r.todo.id, r.todo.status, r.todo.title, r.at, r.turn, r.removed]);
  assert.deepEqual(flat(todoLedger({ live, turns }, timings)), [
    ['a', 'in_progress', 'Row a, renamed', at(52), 2, false],
    ['b', 'done', 'Row b', at(41), 1, false],
    ['c', 'blocked', 'Row c', at(53), 2, false],
    // In the live list's order, then the rows it no longer has.
    ['e', 'in_progress', 'Row e', at(63), undefined, false],
    ['d', 'done', 'Row d', at(57), 2, true],
  ]);
  assert.equal(todoLedger({ live, turns }, timings)[2].todo.note, 'no token');
  // The live list changing a kept row's status stamps its time without a turn.
  const moved = view([row('b', 'in_progress', { changed_at: at(64) })]);
  assert.deepEqual(
    flat(todoLedger({ live: moved, turns }, timings)).find((r) => r[0] === 'b'),
    ['b', 'in_progress', 'Row b', at(64), undefined, false],
  );
  // No live list, or one not known or cut short: no row reads as removed.
  for (const live of [null, { ...view([]), known: false }, { ...view([row('a', 'in_progress')]), omitted: 3 }]) {
    assert.ok(
      todoLedger({ live, turns }, timings).every((r) => !r.removed),
      JSON.stringify(live),
    );
  }
  // A record of a turn the Thread no longer holds stamps no turn; the held turns count from one.
  assert.deepEqual(
    todoLedger({ live: null, turns }, [{ id: 'tt2' }]).map((r) => r.turn),
    [1, undefined, 1, 1],
  );
  assert.deepEqual(todoLedger({ live: null, turns: [] }), []);
});

test('the ledger counts a row seen done in one turn and open in a later one as reopened, unless uam counted more', () => {
  const rec = (id, todos) => ({ timing_id: id, ended_at: '2026-10-27T10:00:00Z', todos, counts: {} });
  const history = {
    live: {
      known: true,
      touched: false,
      todos: [row('a', 'in_progress'), row('b', 'done', { reopened: 3 })],
      counts: {},
    },
    turns: [
      rec('t1', [row('a', 'done'), row('b', 'done')]),
      rec('t2', [row('a', 'in_progress'), row('b', 'in_progress')]),
      rec('t3', [row('a', 'done'), row('b', 'done')]),
    ],
  };
  const ledger = new Map(todoLedger(history).map((r) => [r.todo.id, r.todo.reopened]));
  assert.equal(ledger.get('a'), 2);
  assert.equal(ledger.get('b'), 3);
  assert.equal(todoLedger({ live: null, turns: [rec('t1', [row('c', 'done')])] })[0].todo.reopened, undefined);
});

test("a row's turn of origin is the first record holding it; a row no record holds is the latest turn's", () => {
  const timings = [
    { id: 't1', started_at: '2026-01-01T10:00:00Z' },
    { id: 't2', started_at: '2026-01-01T11:00:00Z' },
    { id: 't3', started_at: '2026-01-01T12:00:00Z' },
  ];
  const history = {
    live: null,
    turns: [
      { timing_id: 't1', ended_at: '2026-01-01T10:30:00Z', todos: [row('a', 'done'), row('b', 'pending')], counts: {} },
      {
        timing_id: 't2',
        ended_at: '2026-01-01T11:30:00Z',
        todos: [row('b', 'in_progress'), row('c', 'blocked')],
        counts: {},
      },
    ],
  };
  const origin = todoOrigins(history, timings);
  assert.deepEqual(
    ['a', 'b', 'c', 'new'].map((id) => [origin(id).key, origin(id).turn]),
    [
      ['t1', 1],
      ['t1', 1],
      ['t2', 2],
      ['t3', 3],
    ],
  );
  assert.equal(origin('c').record, history.turns[1]);
  // Grouped newest turn first, the rows' order kept.
  const kept = (...ids) => ids.map((id) => ({ todo: row(id, 'done'), removed: false }));
  assert.deepEqual(
    turnSections(kept('b', 'c', 'new', 'a'), origin).map((s) => [s.key, s.rows.map((r) => r.todo.id)]),
    [
      ['t3', ['new']],
      ['t2', ['c']],
      ['t1', ['b', 'a']],
    ],
  );
  // No timings: the rows a record holds sort after the latest, which has no number.
  const bare = todoOrigins(history, []);
  assert.deepEqual(
    turnSections(kept('a', 'new'), bare).map((s) => [s.key, s.turn]),
    [
      ['', undefined],
      ['t1', undefined],
    ],
  );
});

test("the turns that changed the list: one the provider began on its own is its prompt's, whose list is then the last kept", () => {
  const timings = [
    { id: 't1', user_item_id: 'u1', todo: { total: 2 } },
    { id: 't2', user_item_id: 'u2' },
    { id: 't2b', todo: { total: 1 } },
    { id: 't2c', todo: { total: 3 } },
    // It changed nothing: the list before it stands.
    { id: 't2d', todo: {} },
    // A wake is a turn of its own, before its prompt lands too.
    { id: 't3', woke: [{ thread: 't', name: 'n', end: 'finished' }], todo: { total: 1 } },
    { id: 't4', user_item_id: 'u4' },
  ];
  assert.deepEqual(
    todoTurns(timings).map((t) => [t.timing.id, t.kept.id]),
    [
      ['t1', 't1'],
      ['t2', 't2c'],
      ['t3', 't3'],
    ],
  );
  assert.deepEqual(todoTurns(), []);
  // The oldest turn held can be one whose prompt's turn is gone.
  assert.deepEqual(
    todoTurns([{ id: 'b', todo: { total: 1 } }]).map((t) => t.timing.id),
    ['b'],
  );
});

test("a row's detail: the rows it waits on and unblocks, and its history from the records then the live list", () => {
  const rows = [
    row('a', 'done'),
    row('b', 'blocked', { depends_on: ['a', 'gone', 'b'] }),
    row('c', 'pending', { depends_on: ['b'] }),
  ];
  const history = {
    live: { known: true, touched: true, todos: [{ ...rows[1], changed_at: 'T4' }], counts: {} },
    turns: [
      { timing_id: 't1', ended_at: 'T1', todos: [row('b', 'pending')], counts: {} },
      { timing_id: 't2', ended_at: 'T2', todos: [row('b', 'done', { changed_at: 'T1b' })], counts: {} },
      { timing_id: 't3', ended_at: 'T3', todos: [row('b', 'pending')], counts: {} },
    ],
  };
  const detail = todoDetail(rows[1], rows, history);
  assert.deepEqual(
    detail.waits.map((t) => t.id),
    ['a'],
  );
  assert.deepEqual(
    detail.unblocks.map((t) => t.id),
    ['c'],
  );
  assert.deepEqual(detail.history, [
    { word: 'added', at: 'T1' },
    { word: 'done', at: 'T1b' },
    { word: 'opened again', at: 'T3' },
    { word: 'waits', at: 'T4' },
  ]);
  const at = (time) => `at ${time}`;
  assert.equal(stepsText(detail.history, at), 'Added at T1, done at T1b, opened again at T3, waits since at T4');
  assert.equal(stepsText([{ word: 'in progress' }], at), 'In progress');
  assert.equal(stepsText([], at), '');
  // Without records, the row's own state.
  assert.deepEqual(todoDetail(rows[2], rows).history, [{ word: 'added', at: undefined }]);
  // "added" is when the agent added the row, when the provider says, over when uam first saw it.
  const born = { ...rows[1], created_at: 'T0' };
  assert.deepEqual(
    todoDetail(born, rows, history).history.map((s) => s.at),
    ['T0', 'T1b', 'T3', 'T4'],
  );
  assert.deepEqual(todoDetail({ ...rows[2], created_at: 'T0', changed_at: 'T9' }, rows).history, [
    { word: 'added', at: 'T0' },
  ]);
  assert.equal(firstLine('  Review the edge cases\nwith two reviewers'), 'Review the edge cases');
  assert.equal(firstLine(' \n'), undefined);
});
