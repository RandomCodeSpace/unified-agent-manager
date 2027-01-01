import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DRAFT_PREFIX,
  NO_DRAFT,
  changeSettings,
  createRequest,
  draftKey,
  draftSent,
  draftsWait,
  forgetDraft,
  draftWords,
  freePlace,
  keepDraft,
  keepOpen,
  newDrafts,
  storeDraft,
  projectOfDraft,
  newTaskKey,
  parseDraft,
  readDraft,
  sameMessage,
  sentOf,
  sentWith,
  serializeDraft,
  staleDraftKeys,
  sweepsStale,
  takeBack,
  watchDrafts,
  writeDraft,
} from '../src/lib/drafts.ts';

/** Whether the Thread has something typed that was not sent. */
const hasDraft = (id: string) => !!draftWords(id);

const full = {
  text: 'Fix @docs/web.md',
  files: ['docs/web.md'],
  attachments: [{ id: 'att-1', name: 'shot.png', size: 2048, kind: 'image' }],
};

test('a draft round-trips through storage; an empty one serializes to nothing', () => {
  assert.equal(draftKey('t1'), `${DRAFT_PREFIX}t1`);
  assert.deepEqual(parseDraft(serializeDraft(full)), full);
  assert.equal(serializeDraft({ text: '  \n', files: [], attachments: [] }), null);
  const failed = { ...full, specKit: 'plan', sentAs: 'r-1', sentWith: '[]' } as const;
  assert.deepEqual(parseDraft(serializeDraft(failed)), failed);
  assert.deepEqual(parseDraft(JSON.stringify({ ...full, sentWith: '[]' })), full);
  assert.deepEqual(parseDraft(JSON.stringify({ ...full, specKit: 'some', sentAs: 3 })), full);
  assert.ok(serializeDraft({ text: '', files: ['a.go'], attachments: [] }));
  assert.ok(serializeDraft({ text: '', files: [], attachments: full.attachments }));
});

test('a file that is not stored leaves its name, which makes the draft one', () => {
  const draft = {
    text: '',
    files: [],
    attachments: [],
    notStored: [{ name: 'a.log', size: 9, kind: 'text' }],
  } as const;
  assert.deepEqual(
    parseDraft(serializeDraft({ ...draft, files: [], attachments: [], notStored: [...draft.notStored] })),
    draft,
  );
  assert.deepEqual(parseDraft(JSON.stringify({ ...full, notStored: [{ name: 'a.log' }, null, 3] })), full);
});

test('queued draft settings survive reload with text and attachments without changing task settings', () => {
  const settings = { model: 'vision', effort: 'high', context_size: 'default' };
  assert.deepEqual(parseDraft(serializeDraft({ ...full, settings })), { ...full, settings });
  assert.deepEqual(parseDraft(serializeDraft({ text: '', files: [], attachments: [], settings })), {
    text: '',
    files: [],
    attachments: [],
    settings,
  });
  assert.deepEqual(parseDraft(JSON.stringify({ ...full, settings: { model: 3 } })), full);
});

test('malformed or empty stored values read as no draft; bad entries are dropped', () => {
  assert.equal(parseDraft(null), null);
  assert.equal(parseDraft(''), null);
  assert.equal(parseDraft('{not json'), null);
  assert.equal(parseDraft('"text"'), null);
  assert.equal(parseDraft(JSON.stringify({ text: '   ', files: [3], attachments: [{ id: 'x' }] })), null);
  assert.deepEqual(
    parseDraft(
      JSON.stringify({
        text: 'hi',
        files: ['a', 7, ''],
        attachments: [
          { id: 'a', name: 'n', kind: 'video' },
          { id: 'b', name: 'b.txt', kind: 'text' },
        ],
      }),
    ),
    {
      text: 'hi',
      files: ['a'],
      attachments: [{ id: 'b', name: 'b.txt', size: 0, kind: 'text' }],
    },
  );
});

test('the sweep names draft keys of Tasks that are gone and leaves everything else', () => {
  const keys = ['uam.viewed', `${DRAFT_PREFIX}t1`, `${DRAFT_PREFIX}gone`, 'uam.draft', 'other'];
  assert.deepEqual(staleDraftKeys(keys, ['t1', 't2'], []), [`${DRAFT_PREFIX}gone`]);
  assert.deepEqual(staleDraftKeys(keys, [], []), [`${DRAFT_PREFIX}t1`, `${DRAFT_PREFIX}gone`]);
  assert.deepEqual(staleDraftKeys([], ['t1'], []), []);
});

test('a new Task keeps its draft per Project until the Project goes', () => {
  assert.equal(newTaskKey('p1'), `${DRAFT_PREFIX}new.p1`);
  assert.notEqual(newTaskKey('p1'), draftKey('p1'));
  const keys = [newTaskKey('p1'), newTaskKey('gone'), draftKey('t1')];
  assert.deepEqual(staleDraftKeys(keys, ['t1'], ['p1']), [newTaskKey('gone')]);
  // A Task id never shields a new-Task key, nor a Project id a Task's.
  assert.deepEqual(staleDraftKeys(keys, ['p1', 'gone'], ['t1']), [
    newTaskKey('p1'),
    newTaskKey('gone'),
    draftKey('t1'),
  ]);
});

test('a new Task changes settings by the service rule and creates with them, without a prompt', () => {
  const s = { provider: 'copilot', model: 'gpt-6', effort: 'high', context_size: 'long_context', mode: 'safe' };
  const both = { efforts: ['low', 'high'], context_sizes: [{ id: 'long_context', tokens: 1 }] };
  assert.deepEqual(changeSettings(s, { model: 'luna' }, both), { ...s, model: 'luna' });
  assert.deepEqual(changeSettings(s, { model: 'auto' }, {}), {
    ...s,
    model: 'auto',
    effort: '',
    context_size: 'default',
  });
  assert.deepEqual(changeSettings(s, { model: 'auto', effort: 'low' }, {}), {
    ...s,
    model: 'auto',
    effort: 'low',
    context_size: 'default',
  });
  assert.deepEqual(changeSettings(s, { mode: 'yolo' }), { ...s, mode: 'yolo' });
  assert.deepEqual(changeSettings(s, { effort: '' }), { ...s, effort: '' });

  assert.deepEqual(createRequest('p1', s, 'r1'), {
    project_id: 'p1',
    provider: 'copilot',
    model: 'gpt-6',
    effort: 'high',
    context_size: 'long_context',
    mode: 'safe',
    request_id: 'r1',
  });
  assert.equal(createRequest('p1', { ...s, model: '' }, 'r1').model, undefined);
  assert.ok(!('prompt' in createRequest('p1', s, 'r1')));
  // A skill list goes with the create even when empty (no skills); absent inherits the Project's.
  assert.deepEqual(createRequest('p1', { ...s, skills: [] }, 'r1').skills, []);
  assert.ok(!('skills' in createRequest('p1', s, 'r1')));
  // The default agent sends no agent; a chosen one goes with the create.
  assert.ok(!('agent' in createRequest('p1', { ...s, agent: '' }, 'r1')));
  assert.equal(createRequest('p1', { ...s, agent: 'reviewer' }, 'r1').agent, 'reviewer');
});

test('a snapshot sweeps local state of missing Tasks only while the service can save', () => {
  assert.equal(sweepsStale({}), true);
  assert.equal(sweepsStale({ save_error: '' }), true);
  assert.equal(sweepsStale({ save_error: 'the saved state could not be read and was set aside' }), false);
  // The threads of a project that this version cannot read are not listed, and still there.
  assert.equal(sweepsStale({ unreadable: '1 project' }), false);
});

/** A browser's storage for the calls that read and write drafts. */
function storage(t, room = { left: Infinity }) {
  const held = new Map();
  const before = globalThis.localStorage;
  const calls = {
    getItem: (k) => held.get(k) ?? null,
    setItem: (k, v) => {
      if (v.length > room.left) throw new Error('The quota has been exceeded.');
      held.set(k, v);
    },
    removeItem: (k) => held.delete(k),
  };
  // Its keys are those of what it holds, as in a browser.
  globalThis.localStorage = new Proxy(calls, {
    ownKeys: () => [...held.keys()],
    getOwnPropertyDescriptor: (_, k) => (held.has(k) ? { configurable: true, enumerable: true } : undefined),
  });
  t.after(() => (globalThis.localStorage = before));
  return held;
}
const typed = { ...NO_DRAFT, text: 'typed since' };

test('a message on its way is no draft, and stays stored for a reload until its answer', (t) => {
  const held = storage(t);
  writeDraft('k', full);
  const ended = draftSent('k', full);
  assert.equal(readDraft('k'), null, 'a composer that opens now starts without it');
  writeDraft('k', NO_DRAFT);
  assert.deepEqual(parseDraft(held.get('k')), full, 'the empty composer does not clear it');
  ended(true, { left: NO_DRAFT });
  assert.equal(held.has('k'), false);
});

test('a message is the one that was sent while its text, files and settings are the same', () => {
  const settings = { model: 'm', effort: '', context_size: 'default' };
  const what = sentWith(['a.go'], ['att-1'], settings);
  const sent = sentOf({ ...full, sentAs: 'r-1', sentWith: what });
  assert.equal(sameMessage(sent, full.text, what), true);
  assert.equal(sameMessage(sent, `${full.text}!`, what), false);
  for (const other of [
    sentWith([], ['att-1'], settings),
    sentWith(['a.go'], [], settings),
    sentWith(['a.go'], ['att-1'], { ...settings, model: 'n' }),
    sentWith(['a.go'], ['att-1'], 'compact'),
  ])
    assert.equal(sameMessage(sent, full.text, other), false);
  assert.equal(sameMessage(sentOf({ ...full, sentAs: 'r-1' }), full.text, what), true, 'a draft of an older version');
  assert.equal(sameMessage(sentOf(full), full.text, what), false, 'one that was not sent');
});

test('a message that comes back keeps its ID while it is the same, and not once the service refused it', (t) => {
  storage(t);
  const sent = { ...full, sentAs: 'r-1', sentWith: '[]' };
  const back = (end: { why: string; refused?: boolean }, since?: object) => {
    writeDraft('k', sent);
    const ended = draftSent('k', sent);
    if (since) writeDraft('k', { ...typed, ...since });
    ended(true, end);
    return readDraft('k').sentAs;
  };
  assert.equal(back({ why: 'offline' }), 'r-1');
  assert.equal(back({ why: 'offline' }, { sentAs: 'r-2' }), undefined, 'joined with what was typed since');
  assert.equal(back({ why: 'no model', refused: true }), undefined);
});

test('the sidebar hears when a Thread starts or stops holding a draft, not of each word', (t) => {
  const held = storage(t);
  held.set('uam.draft.a', JSON.stringify(full));
  held.set('uam.draft.set', JSON.stringify({ ...NO_DRAFT, settings: { model: 'm', effort: '', context_size: '' } }));
  let calls = 0;
  const stop = watchDrafts(() => calls++);
  t.after(stop);
  assert.equal(hasDraft('a'), true, 'one kept from before');
  assert.equal(hasDraft('set'), false, 'only a chosen model is no message');
  assert.equal(hasDraft('b'), false);
  const key = draftKey('b');
  const long = 'word '.repeat(30);
  for (const text of ['typed', long, `${long} and more`, `${long} and much more`])
    writeDraft(key, { ...NO_DRAFT, text });
  assert.equal(calls, 2, 'only the first words are in a row');
  assert.ok(long.startsWith(draftWords('b')));
  writeDraft(key, { ...NO_DRAFT, text: '  ' });
  assert.equal(hasDraft('b'), false);
  writeDraft(key, full);
  const ended = draftSent(key, full);
  assert.equal(hasDraft('b'), false, 'one on its way is no draft');
  ended(true, { why: 'offline' });
  assert.equal(hasDraft('b'), true, 'and is one again when it did not go');
  draftSent(key, full)(true, { left: NO_DRAFT });
  assert.equal(hasDraft('b'), false);
  assert.equal(calls, 7);
});

test('what another tab wrote counts also when nothing watched, and when it cleared the whole storage', (t) => {
  const held = storage(t);
  const listeners = new Set<(e: { key: string | null }) => void>();
  // Node has neither: a page hears of another tab's writes on its window.
  const page = globalThis as unknown as Record<string, unknown>;
  page.addEventListener = (_: string, f: never) => listeners.add(f);
  page.removeEventListener = (_: string, f: never) => listeners.delete(f);
  t.after(() => {
    delete page.addEventListener;
    delete page.removeEventListener;
  });
  const tell = (key: string | null) => {
    for (const f of listeners) f({ key });
  };
  const key = draftKey('c');
  // Nothing watches yet, and no event tells of the other tab.
  writeDraft(key, full);
  assert.equal(hasDraft('c'), true);
  held.delete(key);
  assert.equal(hasDraft('c'), false, 'sent by another tab');
  let calls = 0;
  const stop = watchDrafts(() => calls++);
  t.after(stop);
  for (const id of ['c', 'd']) writeDraft(draftKey(id), full);
  assert.deepEqual([hasDraft('c'), hasDraft('d'), calls], [true, true, 2]);
  held.clear();
  tell(null);
  assert.deepEqual([hasDraft('c'), hasDraft('d'), calls], [false, false, 4]);
});

test('a message that went leaves what was typed since; its own composer says what is left', (t) => {
  storage(t);
  writeDraft('k', full);
  const ended = draftSent('k', full);
  writeDraft('k', typed);
  assert.deepEqual(readDraft('k'), typed);
  ended(true, { left: { ...NO_DRAFT, text: 'a prefill' } });
  assert.deepEqual(readDraft('k'), typed);
  draftSent('k', typed)(false, { left: { ...NO_DRAFT, text: 'a prefill' } });
  assert.equal(readDraft('k').text, 'a prefill');
});

test('a message that did not go comes back before what was typed since, to the open composer when there is one', (t) => {
  storage(t);
  writeDraft('k', full);
  draftSent('k', full)(true, { why: 'offline' });
  assert.deepEqual(readDraft('k'), full, 'nothing typed: the message as it was');
  let ended = draftSent('k', full);
  writeDraft('k', { ...typed, files: ['docs/web.md', 'a.go'] });
  ended(true, { why: 'offline' });
  assert.deepEqual(readDraft('k'), {
    text: `${full.text}\n\ntyped since`,
    files: ['docs/web.md', 'a.go'],
    attachments: full.attachments,
  });
  const taken = [];
  const stop = takeBack('k', (sent, why) => taken.push([sent.text, why]));
  // The composer that sent it is still open: it holds the text itself.
  draftSent('k', full)(false, { why: 'offline' });
  assert.deepEqual(taken, []);
  draftSent('k', full)(true, { why: 'offline' });
  assert.deepEqual(taken, [[full.text, 'offline']]);
  stop();
  ended = draftSent('k', full);
  ended(true, { why: 'offline' });
  assert.equal(taken.length, 1);
});

test('a draft that the storage does not take stays in the page, until it is stored, sent or taken out', (t) => {
  const room = { left: 80 };
  const held = storage(t, room);
  const long = { ...NO_DRAFT, text: 'a long message '.repeat(6).trim() };
  const both = { ...NO_DRAFT, text: `${long.text}\n\ntyped since` };
  const key = draftKey('full');
  const texts = () => [readDraft(key)?.text, parseDraft(held.get(key) ?? null)?.text, hasDraft('full'), draftsWait()];
  const older = { ...NO_DRAFT, text: 'a long' };

  // The first words fitted.
  keepDraft(key, older);
  keepDraft(key, long);
  assert.deepEqual(texts(), [long.text, older.text, true, true]);
  draftSent(key, long)(true, { left: NO_DRAFT });
  assert.deepEqual(texts(), [undefined, undefined, false, false], 'sent, nothing of it comes back');

  const refuse = () => {
    keepDraft(key, long);
    const ended = draftSent(key, long);
    assert.equal(readDraft(key), null, 'one on its way is no draft');
    keepDraft(key, typed);
    assert.deepEqual(texts(), [typed.text, typed.text, true, false]);
    ended(true, { why: 'offline' });
    assert.deepEqual(texts(), [both.text, typed.text, true, true], 'both, and only the short one is stored');
  };
  refuse();
  keepDraft(key, both);
  assert.deepEqual(texts(), [both.text, typed.text, true, true], 'shown and closed again');
  keepDraft(key, typed);
  assert.deepEqual(texts(), [typed.text, typed.text, true, false], 'the long one was taken out');
  refuse();
  room.left = Infinity;
  keepDraft(key, both);
  assert.deepEqual(texts(), [both.text, both.text, true, false], 'there is room again');
  keepDraft(key, NO_DRAFT);
  assert.deepEqual(texts(), [undefined, undefined, false, false]);

  room.left = 80;
  keepDraft(key, long);
  held.set(key, JSON.stringify(typed));
  const other = `${long.text}\n\ntyped since`;
  assert.deepEqual(texts(), [other, typed.text, true, true], 'another window stored one too');
  assert.equal(readDraft(key).text, other, 'read twice, it is the same');
  forgetDraft(key);
  assert.equal(draftsWait(), false, 'the thread is gone');
});

test('what is typed while a message is on its way stays, also beside what another window stored meanwhile', (t) => {
  const held = storage(t);
  const sent = { ...full, sentAs: 'r-1' };
  const other = { ...NO_DRAFT, text: 'from the other' };
  writeDraft('k', sent);
  const ended = draftSent('k', sent);
  assert.equal(keepDraft('k', sent), null, 'the message itself is no draft');
  assert.equal(readDraft('k'), null);
  held.set('k', JSON.stringify(other));
  assert.deepEqual(keepDraft('k', typed), other);
  ended(true, { left: NO_DRAFT });
  assert.equal(readDraft('k').text, 'from the other\n\ntyped since');
});

test('a draft that says the same as the message on its way is another one, with other files or none', (t) => {
  storage(t);
  const sent = { ...full, sentAs: 'r-1' };
  for (const since of [{ ...full, attachments: [{ ...full.attachments[0], id: 'att-2' }] }, full]) {
    writeDraft('k', sent);
    const ended = draftSent('k', sent);
    assert.equal(readDraft('k'), null);
    keepDraft('k', since);
    ended(true, { left: NO_DRAFT });
    assert.deepEqual(readDraft('k'), since);
    writeDraft('k', NO_DRAFT);
  }
});

test('what another window took back does not return with a draft that waited for room', (t) => {
  for (const closes of [false, true]) {
    const room = { left: 80 };
    const held = storage(t, room);
    const key = draftKey(`room-${closes}`);
    const long = { ...NO_DRAFT, text: 'a long message '.repeat(6).trim() };
    keepDraft(key, long);
    held.set(key, JSON.stringify(typed));
    const both = readDraft(key);
    assert.ok(both.text.includes(long.text) && both.text.includes(typed.text));
    if (closes) keepDraft(key, both);
    held.delete(key);
    room.left = Infinity;
    keepDraft(key, closes ? readDraft(key) : both);
    assert.equal(parseDraft(held.get(key)).text, long.text);
    assert.equal(draftsWait(), false);
  }
});

test('a project can have many drafts of new threads, each in a place of its own', (t) => {
  const held = storage(t);
  const say = (text: string) => ({ ...NO_DRAFT, text });
  assert.equal(freePlace('p1'), 'p1');
  writeDraft(newTaskKey('p1'), say('first'));
  assert.equal(freePlace('p1'), 'p1/2');
  writeDraft(newTaskKey('p1/2'), say('second\n  line '));
  assert.deepEqual([freePlace('p1'), freePlace('p2')], ['p1/3', 'p2']);
  assert.equal(projectOfDraft('p1/2'), 'p1');
  // An older page drops each `uam.draft.` key that it does not know.
  assert.equal(newTaskKey('p1/2').startsWith(DRAFT_PREFIX), false);
  const list = newDrafts();
  assert.deepEqual(list.map((d) => [d.place, d.words]).sort(), [
    ['p1', 'first'],
    ['p1/2', 'second line'],
  ]);
  assert.ok(list.every((d) => d.saved > 0));
  assert.deepEqual(readDraft(newTaskKey('p1/2')), say('second\n  line '), 'the time is no part of the draft');

  const keys = [...held.keys(), 'uam.start.p1/2', newTaskKey('gone/2')];
  assert.deepEqual(staleDraftKeys(keys, [], ['p1']), [newTaskKey('gone/2')]);
  assert.equal(staleDraftKeys(keys, [], ['gone']).length, 3);

  // A place is free again when its message went, and not while that is on its way.
  const ended = draftSent(newTaskKey('p1'), say('first'));
  assert.equal(freePlace('p1'), 'p1/3');
  ended(true, { left: NO_DRAFT });
  assert.equal(freePlace('p1'), 'p1');
});

test('what was just typed counts before another new thread starts, and an open message box gets nothing unseen', (t) => {
  storage(t);
  const key = newTaskKey('p1');
  readDraft(key);
  const close = keepOpen(key, () => void keepDraft(key, typed));
  t.after(close);
  assert.equal(freePlace('p1'), 'p1/2');
  const empty = keepOpen(newTaskKey('p2'), () => {});
  t.after(empty);
  assert.deepEqual([freePlace('p2'), freePlace('p2', true)], ['p2', 'p2/2']);
  storeDraft(newTaskKey('p2/2'), typed);
  assert.equal(newDrafts().length, 2);
});
