import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FileCache,
  FileReferences,
  FILE_CACHE_BYTES,
  FILE_CACHE_ENTRIES,
  fitsFileBatch,
  taskFileCache,
} from '../src/lib/fileReferences.ts';
import { hintPath } from '../src/lib/filePaths.ts';

const tool = (name, file_paths, status = 'completed') => ({
  id: 'tool',
  kind: 'tool',
  time: '',
  tool: { name, file_paths, status },
});

test('file-like inline names are looked up; extensionless and bare dotfile names need an exact local hint; paths remain literal', () => {
  const owner = new FileReferences('/repo', async (paths) => answer(paths));
  for (const name of ['package.json', '.env.local', 'config/.env', 'main.go:3'])
    assert.equal(owner.eligible(name, name.replace(/:\d+$/, '')), true, name);
  assert.equal(owner.eligible('Makefile', 'Makefile'), false);
  // "`.env` files" names a kind of file: a bare dotfile links only once a tool of the Thread named it.
  assert.equal(owner.eligible('.env', '.env'), false);
  owner.setItems('main', [tool('view', ['.env'])]);
  assert.equal(owner.eligible('.env', '.env'), true);
  owner.setItems('main', [tool('view', ['Makefile'])]);
  assert.equal(owner.eligible('Makefile', 'Makefile'), true);
  owner.setItems('main', [tool('create', ['/repo/Makefile'])]);
  assert.equal(owner.eligible('Makefile', 'Makefile'), true);
  for (const name of ['github-mcp-server-get_file_contents', 'glob', 'grep', 'rg', 'read', 'write']) {
    owner.setItems('main', [tool(name, ['Makefile'])]);
    assert.equal(owner.eligible('Makefile', 'Makefile'), false);
  }
  assert.equal(owner.eligible('./package.json', 'package.json'), true);
  assert.equal(hintPath('/repo/./文%23#?.txt', '/repo'), '文%23#?.txt');
  assert.equal(hintPath('/elsewhere/package.json', '/repo'), undefined);
});

test('a completed declaration hints only its exact workdir path without asserting existence', () => {
  const owner = new FileReferences('/repo', async (paths) => answer(paths));
  const declaration = { artifact_id: 'artifact-1', path: '/repo/README', title: 'Untrusted display' };
  const item = {
    id: 'call-1',
    kind: 'tool',
    tool: { name: 'uam_show_file', status: 'completed', declaration, file_paths: ['/repo/README', '/repo/other'] },
  };
  owner.setItems('main', [item]);
  assert.equal(owner.eligible('README', 'README'), true);
  assert.equal(owner.eligible('other', 'other'), false);
  assert.equal(owner.cache.get('README'), undefined);
  owner.setItems('main', [{ ...item, tool: { ...item.tool, status: 'failed' } }]);
  assert.equal(owner.eligible('README', 'README'), false);
  owner.setItems('main', [{ ...item, tool: { ...item.tool, declaration: undefined } }]);
  assert.equal(owner.eligible('README', 'README'), false);
  owner.setItems('main', [{ ...item, tool: { ...item.tool, file_paths: ['/tmp/README'] } }]);
  assert.equal(owner.eligible('README', 'README'), false);
  for (const bad of [
    { ...declaration, artifact_id: '' },
    { ...declaration, artifact_id: undefined },
    { ...declaration, path: 'README' },
    { ...declaration, path: '' },
  ]) {
    owner.setItems('main', [{ ...item, tool: { ...item.tool, declaration: bad, file_paths: [bad.path] } }]);
    assert.equal(owner.eligible('README', 'README'), false);
  }
});

test('positive/negative TTLs and both LRU caps are enforced', () => {
  const cache = new FileCache();
  cache.set('yes', true, 0);
  cache.set('no', false, 0);
  assert.equal(cache.get('no', 4999), false);
  assert.equal(cache.get('no', 5000), undefined);
  assert.equal(cache.get('yes', 29999), true);
  assert.equal(cache.fresh('yes', 29999), true);
  // An expired positive answer stays shown until a fresh answer replaces it.
  assert.equal(cache.get('yes', 30000), true);
  assert.equal(cache.fresh('yes', 30000), false);
  for (let i = 0; i < FILE_CACHE_ENTRIES; i++) cache.set(`p${i}`, true, 0);
  cache.get('p0', 1);
  cache.set('next', true, 1);
  assert.equal(cache.size, FILE_CACHE_ENTRIES);
  assert.equal(cache.get('p1', 1), undefined);
  assert.equal(cache.get('p0', 1), true);
  cache.clear();
  for (let i = 0; i < 256; i++) cache.set(`${i}/${'x'.repeat(4090)}`, true, 0);
  assert.ok(cache.bytes <= FILE_CACHE_BYTES);
  assert.ok(cache.size < 256);
});

test('once a link, always a link: a later missing answer or an edit does not take it back, another file replaces it', () => {
  const cache = new FileCache();
  cache.set('gen.py', true, 0, { kind: 'file', target: 'tools/gen.py' });
  cache.set('gen.py', false, 40_000);
  assert.equal(cache.get('gen.py', 40_001), true);
  assert.equal(cache.answer('gen.py')?.target, 'tools/gen.py');
  assert.equal(cache.fresh('gen.py', 40_001), true, 'a link that is kept is not asked for at once again');
  cache.recheck('tools/gen.py');
  assert.equal(cache.get('gen.py', 40_002), true);
  assert.equal(cache.fresh('gen.py', 40_002), false);
  cache.set('gen.py', true, 40_003, { kind: 'file', target: 'lib/gen.py' });
  assert.equal(cache.answer('gen.py')?.target, 'lib/gen.py');
  // A missing name is asked for again once a tool made a file that it can mean.
  cache.set('new.py', false, 0);
  cache.set('other.py', false, 0);
  cache.recheck('tools/new.py');
  assert.equal(cache.get('new.py', 1), undefined);
  assert.equal(cache.get('other.py', 1), false);
});

test('batch count, escaped serialized bytes, UTF-8 size, and invalid paths are bounded', () => {
  assert.equal(fitsFileBatch(Array(64).fill('x'), 'next'), false);
  assert.equal(fitsFileBatch([], '文'.repeat(1366)), false);
  assert.equal(fitsFileBatch([], 'bad\0path'), false);
  assert.equal(fitsFileBatch(Array(30).fill('\u0001'.repeat(4096)), 'next'), false);
  assert.equal(fitsFileBatch([], '文%#.txt'), true);
});

function dom(t, count) {
  const beforeWindow = globalThis.window,
    beforeObserver = globalThis.IntersectionObserver;
  const beforeFrame = globalThis.requestAnimationFrame,
    beforeCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  globalThis.window = { innerHeight: 1000 };
  globalThis.IntersectionObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target) {
      this.callback([{ target, isIntersecting: true }]);
    }
    unobserve() {}
    disconnect() {}
  };
  t.after(() => {
    globalThis.window = beforeWindow;
    globalThis.IntersectionObserver = beforeObserver;
    globalThis.requestAnimationFrame = beforeFrame;
    globalThis.cancelAnimationFrame = beforeCancel;
  });
  const candidates = Array.from({ length: count }, (_, i) => ({
    dataset: { fileReference: `src/${i}.ts` },
    getBoundingClientRect: () => ({ top: 10, bottom: 20 }),
    getClientRects: () => [1],
  }));
  return { querySelectorAll: () => candidates };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const answer = (paths) => ({ files: paths.map((path) => ({ path, exists: true, kind: 'file' })) });

test('visible overflow drains once without starvation or eviction retry loops', async (t) => {
  const root = dom(t, 300),
    batches = [];
  const owner = new FileReferences('/repo', async (paths) => {
    batches.push(paths);
    return answer(paths);
  });
  t.after(() => owner.stop());
  owner.observe(root);
  owner.start();
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(
    batches.map((paths) => paths.length),
    [64, 64, 64, 64, 44],
  );
  assert.equal(new Set(batches.flat()).size, 300);
  assert.equal(owner.cache.size, 300);
});

/** A page root with one mention for each of `paths`; `place.top` moves them all out of view or back. */
function mentions(t, paths) {
  dom(t, 0);
  const place = { top: 10 };
  const candidates = paths.map((path) => ({
    dataset: { fileReference: path },
    getBoundingClientRect: () => ({ top: place.top, bottom: place.top + 10 }),
    getClientRects: () => [1],
  }));
  return { place, root: { querySelectorAll: () => candidates } };
}

test('exact paths do not wait for the search of a name, which is asked for once and outlives a scroll', async (t) => {
  const { place, root } = mentions(t, ['src/a.ts', 'gen.py']);
  const asked = [];
  let found;
  const owner = new FileReferences('/repo', (paths, signal, search) => {
    asked.push([search, ...paths]);
    if (search)
      return new Promise((resolve, reject) => {
        found = () => resolve({ files: [{ path: 'gen.py', exists: false, kind: 'file', target: 'tools/gen.py' }] });
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    return Promise.resolve({
      files: paths.map((path) =>
        path === 'gen.py'
          ? { path, exists: false, kind: 'unavailable', search: true }
          : { path, exists: true, kind: 'file' },
      ),
    });
  });
  t.after(() => owner.stop());
  owner.observe(root);
  owner.start();
  await tick();
  await tick();
  assert.equal(owner.cache.get('src/a.ts'), true);
  assert.equal(owner.cache.get('gen.py'), undefined);
  place.top = 5000;
  owner.scrolled();
  await new Promise((resolve) => setTimeout(resolve, 130));
  owner.focus();
  await tick();
  found();
  await tick();
  assert.equal(owner.cache.answer('gen.py')?.target, 'tools/gen.py');
  assert.deepEqual(asked, [
    [false, 'src/a.ts', 'gen.py'],
    [true, 'gen.py'],
  ]);
});

test('a path in plain text links only the exact file, and no search is made for it', async (t) => {
  const { root } = mentions(t, ['lib/gen.py', 'lib/both.py', 'lib/both.py']);
  const [plain, both] = root.querySelectorAll();
  plain.dataset.exact = both.dataset.exact = '';
  const asked = [];
  const owner = new FileReferences('/repo', async (paths, _signal, search) => {
    asked.push([search, ...paths]);
    return {
      files: paths.map((path) =>
        search
          ? { path, exists: false, kind: 'file', target: `tools/${path}` }
          : { path, exists: false, kind: 'unavailable', search: true },
      ),
    };
  });
  t.after(() => owner.stop());
  owner.observe(root);
  owner.start();
  for (let i = 0; i < 4; i++) await tick();
  // The other mention of lib/both.py is code, which a search may answer.
  assert.deepEqual(asked, [
    [false, 'lib/gen.py', 'lib/both.py'],
    [true, 'lib/both.py'],
  ]);
  assert.equal(owner.cache.exact('lib/gen.py'), null);
  assert.equal(owner.cache.exact('lib/both.py'), null);
  assert.equal(owner.cache.answer('lib/both.py')?.target, 'tools/lib/both.py');
  assert.equal(owner.cache.exact('lib/gen.py', Date.now() + 5_001), undefined, 'a new mention is asked for again');
  owner.cache.recheck('lib/gen.py');
  assert.equal(owner.cache.exact('lib/gen.py'), undefined);
  owner.cache.set('src/a.ts', true);
  assert.equal(owner.cache.exact('src/a.ts')?.kind, 'file');
  owner.cache.set('/shop/a.ts', true, undefined, { kind: 'file', target: 'a.ts', project: { id: 'p', name: 'Shop' } });
  assert.equal(owner.cache.exact('/shop/a.ts')?.project?.id, 'p');
  owner.cache.set('src/none.ts', false);
  assert.equal(owner.cache.exact('src/none.ts'), null);
});

for (const [said, file] of [
  ['missing', { exists: false, kind: 'unavailable' }],
  ['another file', { exists: false, kind: 'file', target: 'old/gen.py' }],
])
  test(`a search from before a tool changed a file does not say that a name is ${said}: it is made again`, async (t) => {
    const { root } = mentions(t, ['gen.py']);
    const answers = [];
    const owner = new FileReferences('/repo', (paths, _signal, search) =>
      search
        ? new Promise((resolve) => answers.push(resolve))
        : Promise.resolve({ files: paths.map((path) => ({ path, exists: false, kind: 'unavailable', search: true })) }),
    );
    t.after(() => owner.stop());
    owner.observe(root);
    owner.start();
    await tick();
    await tick();
    assert.equal(answers.length, 1);
    owner.setItems('main', [tool('create', ['/repo/tools/gen.py'])]);
    await tick();
    answers[0]({ files: [{ path: 'gen.py', ...file }] });
    await tick();
    assert.equal(owner.cache.get('gen.py'), undefined, 'the answer is from before the edit');
    assert.equal(answers.length, 2);
    answers[1]({ files: [{ path: 'gen.py', exists: false, kind: 'file', target: 'tools/gen.py' }] });
    await tick();
    assert.equal(owner.cache.answer('gen.py')?.target, 'tools/gen.py');
  });

for (const failing of ['exact paths', 'the search'])
  test(`${failing}: a failure is tried again by its timer, and a refusal is an answer`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { root } = mentions(t, ['gen.py']);
    let fail = new Error('transport');
    let calls = 0;
    const owner = new FileReferences('/repo', async (paths, _signal, search) => {
      if (search !== (failing === 'the search'))
        return { files: paths.map((path) => ({ path, exists: false, kind: 'unavailable', search: true })) };
      calls++;
      if (fail) throw fail;
      return { files: paths.map((path) => ({ path, exists: false, kind: 'file', target: `tools/${path}` })) };
    });
    const settle = async (ms = 0) => {
      t.mock.timers.tick(ms);
      for (let i = 0; i < 12; i++) {
        t.mock.timers.tick(0);
        await Promise.resolve();
      }
    };
    t.after(() => owner.stop());
    owner.observe(root);
    owner.start();
    await settle();
    assert.equal(calls, 1);
    assert.equal(owner.cache.get('gen.py'), undefined);
    await settle(1_999);
    assert.equal(calls, 1);
    fail = null;
    await settle(1);
    assert.equal(calls, 2);
    assert.equal(owner.cache.answer('gen.py')?.target, 'tools/gen.py');

    // An instance without the route: the mention is code, not one that waits for ever.
    owner.cache.clear();
    fail = Object.assign(new Error('not found'), { status: 404 });
    owner.focus();
    await settle();
    assert.equal(calls, 3);
    assert.equal(owner.cache.get('gen.py'), false);
    assert.equal(owner.cache.exact('gen.py'), null);
    await settle(60_000);
    assert.equal(calls, 3);
  });

test('what tools named stays known through a disconnect, also of a subagent that was closed', (t) => {
  dom(t, 0);
  const client = {};
  const lookup = async (paths) => answer(paths);
  const first = new FileReferences('/repo', lookup, taskFileCache(client, 'task', '/repo'));
  first.setItems('main', [tool('view', ['Makefile'])]);
  first.setItems('agent', [tool('view', ['.env'])]);
  first.removeItems('agent');
  first.stop();
  const second = new FileReferences('/repo', lookup, taskFileCache(client, 'task', '/repo'));
  // The page has no items until the connection is back.
  second.setItems('main', []);
  assert.equal(second.eligible('Makefile', 'Makefile'), true);
  assert.equal(second.eligible('.env', '.env'), true);
  second.setItems('main', [tool('view', ['README.md'])]);
  assert.equal(second.eligible('Makefile', 'Makefile'), false);
  assert.equal(second.eligible('.env', '.env'), true);
  // A lost sign-in forgets them.
  second.cache.clear();
  assert.equal(second.eligible('.env', '.env'), false);
});

for (const exists of [true, false])
  test(`an expired ${exists ? 'available' : 'missing'} reference resolves again without leaving the conversation`, async (t) => {
    const root = dom(t, 1);
    let calls = 0;
    const owner = new FileReferences('/repo', async (paths) => {
      calls++;
      return calls === 1 && !exists
        ? { files: paths.map((path) => ({ path, exists: false, kind: 'unavailable' })) }
        : answer(paths);
    });
    t.after(() => owner.stop());
    owner.observe(root);
    owner.start();
    await tick();
    await tick();
    assert.equal(owner.cache.get('src/0.ts'), exists);
    // A later React snapshot reads the same path after its positive or negative TTL: a link
    // stays a link while it is rechecked; a missing answer reads as unknown.
    assert.equal(owner.cache.get('src/0.ts', Date.now() + (exists ? 30_001 : 5_001)), exists ? true : undefined);
    if (exists) owner.cache.set('src/0.ts', true, Date.now() - 30_001);
    owner.demand();
    await tick();
    await tick();
    assert.equal(calls, 2);
    assert.equal(owner.cache.get('src/0.ts'), true);
  });

test('errors remain unknown and retry with backoff or on new demand; disposal rejects a late response', async (t) => {
  const root = dom(t, 1);
  let calls = 0,
    finish,
    signal;
  const owner = new FileReferences('/repo', async (paths, controllerSignal) => {
    calls++;
    signal = controllerSignal;
    if (calls === 1) throw new Error('transport');
    return new Promise((resolve) => {
      finish = () => resolve(answer(paths));
    });
  });
  t.after(() => owner.stop());
  owner.observe(root);
  owner.start();
  await tick();
  await tick();
  assert.equal(calls, 1);
  assert.equal(owner.cache.get('src/0.ts'), undefined);
  owner.scrolled();
  await tick();
  await tick();
  assert.equal(calls, 1, 'scrolling with the same visible candidate must not retry errors at once');
  owner.focus();
  await tick();
  assert.equal(calls, 2);
  owner.stop();
  assert.equal(signal.aborted, true);
  finish();
  await tick();
  assert.equal(owner.cache.size, 0);
});

test('a failed lookup retries its visible candidates after a delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = dom(t, 1);
  let calls = 0;
  const owner = new FileReferences('/repo', async (paths) => {
    calls++;
    if (calls === 1) throw new Error('remote unavailable');
    return answer(paths);
  });
  t.after(() => owner.stop());
  owner.observe(root);
  owner.start();
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(0);
    await Promise.resolve();
  }
  assert.equal(calls, 1);
  t.mock.timers.tick(2_000);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(0);
    await Promise.resolve();
  }
  assert.equal(calls, 2);
  assert.equal(owner.cache.get('src/0.ts'), true);
});

test('answers outlive one lookup lifetime of the same client and Task folder', () => {
  const client = {};
  const cache = taskFileCache(client, 'task', '/repo');
  const first = new FileReferences('/repo', async (paths) => answer(paths), cache);
  first.cache.set('a.ts', true);
  first.stop();
  assert.equal(
    new FileReferences('/repo', async (paths) => answer(paths), taskFileCache(client, 'task', '/repo')).cache.get(
      'a.ts',
    ),
    true,
  );
  assert.equal(taskFileCache(client, 'other', '/repo').get('a.ts'), undefined);
  assert.equal(taskFileCache({}, 'task', '/repo').get('a.ts'), undefined);
});

test('completed local edits have their paths asked for again, including a delete, without asserting missing', async (t) => {
  dom(t, 0);
  const owner = new FileReferences('/repo', async (paths) => answer(paths));
  owner.setItems('main', [tool('apply_patch', ['old.ts', 'new.ts'], 'running')]);
  owner.cache.set('old.ts', true);
  owner.cache.set('new.ts', false);
  owner.setItems('main', [tool('apply_patch', ['old.ts', 'new.ts'])]);
  assert.equal(owner.cache.fresh('old.ts'), false);
  assert.equal(owner.cache.get('old.ts'), true, 'a link stays one: the click says that the file is gone');
  assert.equal(owner.cache.get('new.ts'), undefined);
  owner.setItems('agent', [tool('view', ['Makefile'])]);
  assert.equal(owner.eligible('Makefile', 'Makefile'), true);
  // Closing a subagent's panel keeps its hints, so links that rely on them stay links.
  owner.removeItems('agent');
  assert.equal(owner.eligible('Makefile', 'Makefile'), true);
});
