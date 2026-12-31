import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { parse, runModule } from './oxc.ts';
const require = createRequire(import.meta.url);

// Execute the real sheet and selected-file component with a small effect runner.
// No DOM or network is required; browser interaction remains a separate check.
async function components(api, environment = {}) {
  const dir = new URL('../src/components/', import.meta.url);
  const parts = (await readdir(new URL('changes/', dir))).sort().map((name) => `changes/${name}`);
  // Changes and its parts as one module without imports (the names they bound are answered below), exporting the
  // components under test alongside what they export themselves.
  const exported = new Set(['FileView', 'FileRow', 'OpenFile', 'Counts']);
  const statements = [];
  for (const file of [...parts, 'Changes.tsx']) {
    const { program, text } = parse(file, await readFile(new URL(file, dir), 'utf8'));
    for (const node of program.body) if (node.type !== 'ImportDeclaration') statements.push(statement(node, text));
  }
  function statement(node, text) {
    if (node.type !== 'ExportNamedDeclaration' || !node.declaration) return text(node);
    const declaration = node.declaration;
    if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration')
      exported.add(declaration.id.name);
    if (declaration.type === 'VariableDeclaration')
      for (const d of declaration.declarations) if (d.id.type === 'Identifier') exported.add(d.id.name);
    return text(declaration);
  }
  const code = `${statements.join('\n')}\nexport { ${[...exported].join(', ')} };`;
  let current;
  const hooks = {
    useState(initial) {
      const owner = current,
        index = owner.cursor++;
      if (!(index in owner.slots)) owner.slots[index] = typeof initial === 'function' ? initial() : initial;
      return [
        owner.slots[index],
        (value) => {
          owner.slots[index] = typeof value === 'function' ? value(owner.slots[index]) : value;
          owner.dirty = true;
        },
      ];
    },
    useRef(initial) {
      const [value] = hooks.useState(() => ({ current: initial }));
      return value;
    },
    useEffect(effect, deps) {
      const owner = current,
        index = owner.cursor++,
        old = owner.slots[index];
      if (old && deps.length === old.deps.length && deps.every((value, i) => Object.is(value, old.deps[i]))) return;
      owner.effects.push(() => {
        old?.cleanup?.();
        owner.slots[index] = { deps, cleanup: effect() };
      });
    },
    useLayoutEffect(effect, deps) {
      return hooks.useEffect(effect, deps);
    },
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
    useId() {
      return 'glyph';
    },
    useSyncExternalStore(_subscribe, read) {
      return read();
    },
    memo(component) {
      return component;
    },
    startTransition(fn) {
      fn();
    },
    useEffectEvent(fn) {
      const [holder] = hooks.useState(() => ({ fn, event: (...args) => holder.fn(...args) }));
      holder.fn = fn;
      return holder.event;
    },
  };
  const client = api;
  // What Back does on a phone, by the last render; null when it leaves the sheet.
  let back = null;
  const inPlace = new Set(['HeadCounts', 'FileSteps', 'FilesPane', 'RevertDialog']);
  const names = [
    'ChevronDown',
    'ChevronLeft',
    'ChevronRight',
    'ChevronUp',
    'MessageSquare',
    'Copy',
    'Ellipsis',
    'Eye',
    'FileDiff',
    'MessageSquarePlus',
    'RefreshCw',
    'ShieldAlert',
    'Undo2',
    'X',
    'FileIcon',
    'LineCounts',
    'Note',
    'Skeleton',
    'PanelHeader',
    'PanelClose',
    'SidePanel',
    'ShipButton',
    'Button',
    'Checkbox',
    'Menu',
    'Textarea',
    'Tip',
    'ConfirmDialog',
    'ActionItems',
    'CodeFiles',
    'LineRemark',
    'LineRemarkField',
    'MenuCheckboxItem',
    'MenuSeparator',
    'Tag',
    'Text',
    'Row',
    'Separator',
  ];
  const lens = await import('../src/lib/lens.ts');
  const review = { ...(await import('../src/lib/review.ts')), ...(await import('../src/lib/reviewKeys.ts')) };
  const { lineCountsText } = await import('../src/lib/cost.ts');
  const storage = await import('../src/lib/storage.ts');
  const { restoreScroll } = await import('../src/lib/restoreScroll.ts');
  const memory = { top: 0 };
  const exports = await runModule(code, 'Changes.tsx', {
    jsx: { runtime: 'classic', pragma: 'jsxNode', pragmaFrag: 'Fragment' },
    context: {
      ...hooks,
      lineCountsText,
      restoreScroll,
      markPlace: Object.assign,
      placeName: () => 'place',
      TakesFocus: 'TakesFocus',
      useKeptScroll: () => () => {},
      useContext: () => true,
      api: client,
      useApi: () => client,
      AbortController,
      ...review,
      ...lens,
      ...storage,
      CSS: { escape: String },
      requestAnimationFrame: () => 0,
      useConfirm: () => {
        const [state, set] = hooks.useState({ target: null, open: false });
        return {
          target: state.target,
          ask: (t) => set({ target: t, open: true }),
          close: () => set({ target: state.target, open: false }),
          props: { open: state.open },
        };
      },
      useCopied: () => [false, () => {}],
      LIVE: ['starting', 'working'],
      readOnly: () => false,
      newRequestId: () => 'request',
      cn: (...c) => c.filter(Boolean).join(' '),
      PHONE_LINES: '',
      rowClass: '',
      useBackCloses: (open, close) => (back = open ? close : null),
      useBackButton: (open, close) => (back = open ? close : null),
      PlaceContext: 'PlaceContext',
      ...environment,
      ...Object.fromEntries(names.map((name) => [name, name])),
      Fragment: 'fragment',
      // A part of the sheet without state of its own is drawn in place, so the sheet's tree holds what it shows.
      jsxNode: (type, props, ...children) =>
        inPlace.has(type?.name)
          ? type({ ...props, children })
          : { type, key: props?.key, props: { ...props, children } },
      useLazyContextMenu: () => ({ shell: {}, menu: () => null }),
      describeError: String,
      structuredPatch: require('diff').structuredPatch,
      parsePatch: require('diff').parsePatch,
      diffArrays: require('diff').diffArrays,
      diffWordsWithSpace: require('diff').diffWordsWithSpace,
    },
  });
  function mount(Component, props) {
    const owner = { slots: [], effects: [], props, dirty: true, cursor: 0, tree: null };
    return {
      update(props) {
        owner.props = props;
        owner.dirty = true;
      },
      async flush() {
        for (let i = 0; i < 20; i++) {
          if (owner.dirty) {
            owner.dirty = false;
            owner.cursor = 0;
            current = owner;
            owner.tree = Component(owner.props);
            owner.effects.splice(0).forEach((effect) => effect());
          }
          await Promise.resolve();
        }
        return owner.tree;
      },
      close() {
        owner.slots.forEach((slot) => slot?.cleanup?.());
      },
    };
  }
  return { ...exports, ChangesSheet: (props) => exports.ChangesSheet({ memory, ...props }), mount, back: () => back };
}
function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of Array.isArray(node) ? node : (node.props?.children ?? [])) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}

function environment() {
  let now = 0,
    id = 0;
  const timers = new Map(),
    listeners = new Set();
  const document = {
    visibilityState: 'visible',
    addEventListener: (type, listener) => {
      if (type === 'visibilitychange') listeners.add(listener);
    },
    removeEventListener: (type, listener) => {
      if (type === 'visibilitychange') listeners.delete(listener);
    },
  };
  return {
    document,
    window: {
      setInterval(callback, ms) {
        const key = ++id;
        timers.set(key, { callback, ms, due: now + ms });
        return key;
      },
      clearInterval(key) {
        timers.delete(key);
      },
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.values()].filter((timer) => timer.due <= end).sort((a, b) => a.due - b.due)[0];
        if (!due) break;
        now = due.due;
        due.due += due.ms;
        due.callback();
      }
      now = end;
    },
    visibility(value) {
      document.visibilityState = value;
      listeners.forEach((listener) => listener());
    },
    timerCount: () => timers.size,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const session = { id: 'owned', state: 'idle', capabilities: { session_diff: false } };
// Every node of one component type: the list's rows (FileRow), or the open file (OpenFile).
const all = (tree, type) => {
  const out = [];
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (n.type === type) out.push(n);
    (n.props?.children ?? []).forEach?.(walk);
  })(tree);
  return out;
};
const labelled = (tree, label) => find(tree, (node) => node.props?.['aria-label'] === label);

test('the list reuses the Thread list, polls every five seconds without overlap, and stops when hidden or closed', async () => {
  const clock = environment();
  const listing = { supported: true, files: [{ path: 'sample.txt', additions: 1, deletions: 1, digest: 'a' }] };
  let hold;
  const lists = [];
  const api = {
    changes: async (id, scope, signal) => {
      lists.push({ scope, signal });
      return hold ? hold.promise : { ...listing };
    },
  };
  const { ChangesSheet, FileRow, mount } = await components(api, clock);
  let props = {
    session,
    changes: listing,
    changesError: null,
    isDefaultPending: () => false,
    active: true,
    open: true,
    onChanges: (changes) => {
      props = { ...props, changes };
      sheet.update(props);
    },
  };
  const sheet = mount(ChangesSheet, props);
  assert.equal(all(await sheet.flush(), FileRow).length, 1);
  assert.equal(lists.length, 0, 'opening reuses the accepted Thread list');
  for (let i = 0; i < 20; i++) {
    sheet.update({ ...props, session: { ...session, title: `token-${i}` } });
    await sheet.flush();
  }
  clock.advance(4999);
  assert.equal(lists.length, 0, 'unrelated renders do not read the list');
  clock.advance(1);
  await sheet.flush();
  assert.deepEqual(
    lists.map((l) => l.scope),
    ['task'],
    'only the Thread scope is read',
  );
  hold = deferred();
  clock.advance(5000);
  await sheet.flush();
  clock.advance(15000);
  await sheet.flush();
  assert.equal(lists.length, 2, 'a slow read suppresses later ticks without queuing');
  hold.resolve({ ...listing });
  hold = undefined;
  await sheet.flush();
  clock.visibility('hidden');
  clock.advance(10000);
  await sheet.flush();
  assert.equal(lists.length, 2);
  assert.equal(clock.timerCount(), 0, 'hidden panels stop their timer');
  clock.visibility('visible');
  await sheet.flush();
  assert.equal(lists.length, 3, 'visibility return refreshes immediately');
  for (const disabled of [{ open: false }, { active: false }]) {
    hold = deferred();
    clock.advance(5000);
    await sheet.flush();
    const pending = lists.at(-1);
    props = { ...props, ...disabled };
    sheet.update(props);
    await sheet.flush();
    assert.equal(pending.signal.aborted, true, 'closing or deactivating aborts the read');
    const count = lists.length;
    clock.advance(10000);
    await sheet.flush();
    assert.equal(lists.length, count);
    hold.resolve({ supported: true, files: [{ path: 'late.txt', additions: 1, deletions: 1 }] });
    hold = undefined;
    assert.doesNotMatch(JSON.stringify(await sheet.flush()), /late.txt/);
    props = { ...props, open: true, active: true };
    sheet.update(props);
    await sheet.flush();
  }
  sheet.close();
});

test('in a subfolder Project, Open strips the folder from repository paths and is absent for files outside it', async () => {
  const environmentClock = environment();
  const listing = {
    supported: true,
    prefix: 'sub/',
    files: [
      { path: 'sub/a.go', additions: 1, deletions: 0, digest: 'a' },
      { path: 'top.go', additions: 1, deletions: 0, digest: 'b' },
    ],
  };
  const opened = [];
  const { ChangesSheet, FileRow, OpenFile, mount } = await components(
    { changes: async () => listing },
    environmentClock,
  );
  const sheet = mount(ChangesSheet, {
    session,
    changes: listing,
    changesError: null,
    isDefaultPending: () => false,
    active: true,
    open: true,
    onChanges: () => {},
    onOpenFile: (path) => opened.push(path),
  });
  const file = async (path) => {
    all(await sheet.flush(), FileRow)
      .find((r) => r.props.file.path === path)
      .props.onOpen();
    const [shown] = all(await sheet.flush(), OpenFile);
    return shown;
  };
  (await file('sub/a.go')).props.onOpenFile('opener');
  assert.deepEqual(opened, ['a.go']);
  assert.equal((await file('top.go')).props.onOpenFile, undefined);
  sheet.close();
});

test('the list stays on top with one change open under it, the first file until another is chosen; Previous and Next step through the rest, and a file that leaves the list gives way to the first', async () => {
  const files = (...paths) => ({
    supported: true,
    files: paths.map((path) => ({ path, status: 'modified', additions: 1, deletions: 0, digest: path })),
  });
  const { ChangesSheet, FileRow, OpenFile, mount } = await components({ changes: async () => files() }, environment());
  const props = {
    session,
    changes: files('web/b.ts', 'README.md', 'web/a.ts'),
    changesError: null,
    isDefaultPending: () => false,
    active: true,
    open: true,
    onChanges() {},
  };
  const sheet = mount(ChangesSheet, props);
  let tree = await sheet.flush();
  assert.deepEqual(
    all(tree, FileRow).map((r) => r.props.file.path),
    ['README.md', 'web/a.ts', 'web/b.ts'],
    'by folder, then name',
  );
  assert.equal(all(tree, OpenFile)[0].props.file.path, 'README.md', 'a change is always open: the first file');
  assert.equal(all(tree, FileRow)[0].props.current, true);
  all(tree, FileRow)[1].props.onOpen();
  tree = await sheet.flush();
  assert.equal(all(tree, FileRow).length, 3, 'the list stays above the change');
  assert.equal(all(tree, OpenFile)[0].props.file.path, 'web/a.ts');
  assert.match(JSON.stringify(tree), /\[2," of ",3\]/);
  labelled(tree, 'Next file').props.onClick();
  tree = await sheet.flush();
  assert.equal(all(tree, OpenFile)[0].props.file.path, 'web/b.ts');
  assert.equal(labelled(tree, 'Next file').props['aria-disabled'], true);
  labelled(tree, 'Next file').props.onClick();
  assert.equal(all(await sheet.flush(), OpenFile)[0].props.file.path, 'web/b.ts', 'Next at the end goes nowhere');
  labelled(tree, 'Previous file').props.onClick();
  labelled(await sheet.flush(), 'Previous file').props.onClick();
  tree = await sheet.flush();
  assert.equal(all(tree, OpenFile)[0].props.file.path, 'README.md');
  assert.equal(labelled(tree, 'Previous file').props['aria-disabled'], true);
  all(tree, FileRow)[2].props.onOpen();
  await sheet.flush();
  // The open file is reverted elsewhere: the first listed opens in its place.
  sheet.update({ ...props, changes: files('README.md', 'web/a.ts') });
  tree = await sheet.flush();
  assert.equal(all(tree, OpenFile)[0].props.file.path, 'README.md');
  assert.equal(all(tree, FileRow).length, 2);
  // Changed again later, it is a row like the rest: it does not take the panel back.
  sheet.update(props);
  tree = await sheet.flush();
  assert.equal(all(tree, OpenFile)[0].props.file.path, 'README.md');
  assert.equal(all(tree, FileRow).length, 3);
  sheet.close();
});

test('on a phone Back goes from a file the reader chose to the list alone, and from there or an untouched list it leaves', async () => {
  const listing = {
    supported: true,
    files: ['a.go', 'b.go'].map((path) => ({ path, status: 'modified', additions: 1, deletions: 0, digest: path })),
  };
  const { ChangesSheet, FileRow, OpenFile, mount, back } = await components(
    { changes: async () => listing },
    environment(),
  );
  const props = {
    session,
    changes: listing,
    changesError: null,
    isDefaultPending: () => false,
    active: true,
    open: true,
    onChanges() {},
  };
  const sheet = mount(ChangesSheet, props);
  let tree = await sheet.flush();
  assert.equal(all(tree, OpenFile).length, 1);
  assert.equal(back(), null, 'the first file is open, but nobody chose it');
  all(tree, FileRow)[1].props.onOpen();
  await sheet.flush();
  back()();
  tree = await sheet.flush();
  assert.equal(all(tree, OpenFile).length, 0, 'the list alone');
  assert.equal(all(tree, FileRow).length, 2);
  assert.equal(back(), null);
  all(tree, FileRow)[0].props.onOpen();
  tree = await sheet.flush();
  assert.equal(all(tree, OpenFile)[0].props.file.path, 'a.go');
  // Beside the conversation it is no sheet: Back is the view's.
  sheet.update({ ...props, inline: true });
  await sheet.flush();
  assert.equal(back(), null);
  sheet.close();
});

test("a turn's ask opens its file with the comment box on its line, once: leaving the file ends the ask", async () => {
  const listing = {
    supported: true,
    files: ['a.go', 'b.go'].map((path) => ({ path, status: 'modified', additions: 1, deletions: 0, digest: path })),
  };
  const { ChangesSheet, FileRow, OpenFile, mount } = await components({ changes: async () => listing }, environment());
  const sheet = mount(ChangesSheet, {
    session,
    changes: listing,
    changesError: null,
    isDefaultPending: () => false,
    active: true,
    open: true,
    onChanges() {},
    turn: { files: ['/repo/b.go'], latest: true, at: 1, line: 7 },
  });
  let tree = await sheet.flush();
  assert.equal(all(tree, FileRow).length, 2);
  assert.deepEqual([all(tree, OpenFile)[0].props.file.path, all(tree, OpenFile)[0].props.draftLine], ['b.go', 7]);
  labelled(tree, 'Previous file').props.onClick();
  labelled(await sheet.flush(), 'Next file').props.onClick();
  tree = await sheet.flush();
  assert.deepEqual(
    [all(tree, OpenFile)[0].props.file.path, all(tree, OpenFile)[0].props.draftLine],
    ['b.go', undefined],
  );
  sheet.close();
});

test('an open file reads its diff once, again only when its digest moves, and keeps it through a failed reread', async () => {
  let content = 'first\n',
    fail = false;
  const reads = [];
  const api = {
    changeFile: async (id, scope, path) => {
      reads.push(scope);
      if (fail) throw new Error('diff read failed');
      return { path, before: 'base\n', after: content };
    },
  };
  const { OpenFile, FileView, mount } = await components(api);
  const file = (digest) => ({ path: 'sample.txt', status: 'modified', additions: 1, deletions: 1, digest });
  let props = {
    sessionId: 'owned',
    file: file('a'),
    viewed: 'unviewed',
    onViewed() {},
    onOpenFile() {},
    comments: [],
    onRemoveComment() {},
  };
  const card = mount(OpenFile, props);
  const shown = async () => {
    const v = find(await card.flush(), (n) => n.type === FileView);
    return v ? JSON.stringify(await mount(FileView, v.props).flush()) : '';
  };
  assert.match(await shown(), /first/);
  assert.deepEqual(reads, ['task']);
  for (let i = 0; i < 10; i++) {
    card.update({ ...props, file: { ...file('a') } });
    await card.flush();
  }
  assert.equal(reads.length, 1, 'the same digest is not read again');
  content = 'second\n';
  props = { ...props, file: file('b') };
  card.update(props);
  assert.match(await shown(), /second/);
  fail = true;
  props = { ...props, file: file('c') };
  card.update(props);
  const failed = await shown();
  assert.match(failed, /second/, 'the last diff stays on screen');
  assert.match(failed, /diff read failed/);
  card.close();
});

test('a pending Task listing suppresses timer, visibility and manual reads', async () => {
  const clock = environment();
  let pending = true,
    lists = 0;
  const api = {
    changes: async () => {
      lists++;
      return { supported: true, files: [] };
    },
  };
  const { ChangesSheet, mount } = await components(api, clock);
  const sheet = mount(ChangesSheet, {
    session,
    changes: null,
    changesError: null,
    isDefaultPending: () => pending,
    active: true,
    open: true,
    onChanges() {},
  });
  await sheet.flush();
  clock.advance(15000);
  await sheet.flush();
  clock.visibility('hidden');
  clock.visibility('visible');
  await sheet.flush();
  find(await sheet.flush(), (node) => node.props?.['aria-label'] === 'Refresh').props.onClick();
  await sheet.flush();
  assert.equal(lists, 0, 'every refresh waits for the pending Thread list');
  pending = false;
  clock.advance(5000);
  await sheet.flush();
  assert.equal(lists, 1);
  sheet.close();
});

function memoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

test('viewed marks hold on the list and clear when the file changes, and comments go out as one queued message', async () => {
  const storage = memoryStorage({
    'uam.review.owned': JSON.stringify({
      viewed: {},
      comments: [
        { id: 'c1', path: 'b.go', line: 7, side: 'new', code: 'x := 1', body: 'Name this better.' },
        { id: 'c2', path: 'a.go', line: 3, side: 'old', code: 'old()', body: 'Keep this call.' },
      ],
    }),
  });
  const sent = [];
  const listing = (digest) => ({
    supported: true,
    scope: 'task',
    files: [
      { path: 'a.go', status: 'modified', additions: 1, deletions: 1, digest },
      { path: '.github/workflows/ci.yml', status: 'modified', additions: 2, deletions: 0, digest: 'w' },
    ],
  });
  const api = {
    changes: async () => listing('one'),
    prompt: async (id, text, requestId, mode) => {
      sent.push({ id, text, requestId, mode });
      return { request_id: requestId, status: 'queued', time: '' };
    },
  };
  const { ChangesSheet, FileRow, mount } = await components(api, { ...environment(), localStorage: storage });
  const props = {
    session: { ...session, state: 'working' },
    changes: listing('one'),
    changesError: null,
    isDefaultPending: () => false,
    open: true,
    active: true,
    onChanges: () => {},
  };
  const sheet = mount(ChangesSheet, props);
  let tree = await sheet.flush();
  assert.deepEqual(
    all(tree, FileRow).map((r) => r.props.file.path),
    ['a.go', '.github/workflows/ci.yml'],
  );
  assert.deepEqual(
    all(tree, FileRow).map((r) => r.props.comments),
    [1, 0],
    "a row counts its file's comments",
  );
  all(tree, FileRow)[0].props.onViewed(true);
  tree = await sheet.flush();
  assert.equal(all(tree, FileRow)[0].props.viewed, 'viewed');
  assert.equal(JSON.parse(storage.data.get('uam.review.owned')).viewed['a.go'], 'one');
  sheet.update({ ...props, changes: listing('two') });
  tree = await sheet.flush();
  assert.equal(all(tree, FileRow)[0].props.viewed, 'changed', 'a new digest clears the mark');

  const batch = find(tree, (node) => node.type?.name === 'CommentBatch');
  assert.equal(batch.props.comments.length, 2);
  batch.props.onSend();
  await sheet.flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mode, 'queue');
  assert.match(
    sent[0].text,
    /2 comments[\s\S]*1\. a\.go, removed line 3:[\s\S]*> old\(\)[\s\S]*Keep this call\.[\s\S]*2\. b\.go, line 7:[\s\S]*Name this better\./,
  );
  assert.equal(
    JSON.parse(storage.data.get('uam.review.owned') ?? '{"comments":[]}').comments.length,
    0,
    'sent comments leave storage',
  );
  sheet.close();
});

test('Revert sends one hunk as its patch text, and Revert file asks before it reverts the whole file', async () => {
  const reverts = [];
  const api = {
    revertChange: async (id, path, hunk) => {
      reverts.push({ path, hunk });
    },
    changes: async () => ({ supported: true, files: [] }),
  };
  const { ChangesSheet, FileRow, OpenFile, FileView, mount } = await components(api, {
    ...environment(),
    setTimeout: (done) => done(),
  });
  const listing = {
    supported: true,
    files: [{ path: 'a.txt', status: 'modified', additions: 1, deletions: 1, digest: 'd' }],
  };
  const sheet = mount(ChangesSheet, {
    session,
    changes: listing,
    changesError: null,
    isDefaultPending: () => false,
    open: true,
    active: true,
    onChanges() {},
  });
  all(await sheet.flush(), FileRow)[0].props.onOpen();
  let tree = await sheet.flush();
  const card = all(tree, OpenFile)[0];
  await card.props.onRevert('a.txt', '@@ -1,1 +1,1 @@\n-a\n+b\n');
  assert.deepEqual(reverts, [{ path: 'a.txt', hunk: '@@ -1,1 +1,1 @@\n-a\n+b\n' }]);
  card.props.onRevertFile();
  tree = await sheet.flush();
  const dialog = find(tree, (node) => node.type === 'ConfirmDialog');
  assert.equal(dialog.props.open, true, 'a whole-file revert asks first');
  assert.equal(reverts.length, 1);
  dialog.props.onConfirm();
  await sheet.flush();
  assert.deepEqual(reverts.at(-1), { path: 'a.txt', hunk: undefined });
  // Each part of the diff has a Revert, which carries that part's own text.
  const { filePatch } = await components(api);
  const hunks = [];
  const file = { path: 'a.txt', before: 'one\ntwo\n', after: 'one\nTWO\n' };
  const view = mount(FileView, {
    path: 'a.txt',
    file,
    patch: filePatch(file),
    error: null,
    onRevert: async (path, hunk) => {
      hunks.push([path, hunk]);
    },
  });
  const lines = find(await view.flush(), (node) => node.type === 'CodeFiles');
  const [shown] = lines.props.files;
  const revert = lines.props.hunkActions(shown.hunks[0], shown).find((action) => action.label === 'Revert');
  assert.ok(revert, 'each hunk has a Revert');
  revert.onClick();
  assert.deepEqual(hunks, [['a.txt', '@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n']]);
  sheet.close();
  view.close();
});

test('native binary and truncated changes do not claim zero line changes or an empty text diff', async () => {
  const { FileView, Counts, filePatch, mount } = await components({ changeFile: async () => new Promise(() => {}) });
  for (const flags of [{ binary: true }, { truncated: true }]) {
    const file = { path: 'native.bin', status: 'modified', additions: 0, deletions: 0, counts_unknown: true, ...flags };
    const card = mount(Counts, { file });
    const tree = await card.flush();
    assert.equal(JSON.stringify(tree).includes('+0'), false);
    assert.match(JSON.stringify(tree), flags.binary ? /"binary"/ : /"—"/);
    const view = mount(FileView, { path: file.path, file, patch: filePatch(file), error: null });
    const shown = JSON.stringify(await view.flush());
    assert.match(shown, flags.binary ? /Binary file/ : /omitted|size limit/);
    assert.equal(shown.includes('No textual changes'), false);
    card.close();
    view.close();
  }
});
