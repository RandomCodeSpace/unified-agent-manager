import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DiagramError,
  DiagramQueue,
  KEPT_DIAGRAMS,
  diagramHeader,
  diagramTheme,
  errorReason,
  fenceClosed,
  intrinsicSize,
  parseReply,
  parseRequest,
  renderDiagram,
  svgDataUrl,
} from '../src/lib/diagram.ts';

const flow = 'flowchart LR\n  A --> B';
const theme = { primaryColor: '#f3f2ee' };

test('a diagram header is found after front matter, directives, comments and empty lines', () => {
  const chart = diagramHeader('flowchart|graph');
  for (const source of [
    flow,
    '\n  \n\tgraph TD',
    '---\ntitle: Trip\n---\nflowchart LR',
    '\n---\ntitle: Trip\n\n---  \n\n%% note\n\n  %%{init: {}}%%\n\nflowchart LR',
    '---\na: 1\n---\nb: 2\n---\ngraph TD',
    '%% note\r\n\r\nflowchart LR',
    '%%\n%%\ngraph TD',
  ])
    assert.ok(chart.test(source), JSON.stringify(source));
  for (const source of [
    '',
    'sequenceDiagram',
    'flowcharts LR',
    'my flowchart LR',
    '%% flowchart LR',
    '---\ntitle: flowchart LR',
    '---\nflowchart LR\n---\npie',
  ])
    assert.ok(!chart.test(source), JSON.stringify(source));
});

test('a source without a diagram header is refused at once, however many empty lines it has', () => {
  const chart = diagramHeader('flowchart|graph');
  for (const [limit, source] of [
    [5, '\n'.repeat(100) + 'x'],
    [100, ' \n'.repeat(20_000) + 'x'],
    [100, '%%\n\n'.repeat(10_000) + 'x'],
    [100, '---\n' + '\n---\n\n'.repeat(10_000) + 'x'],
    [100, '---\na\n---\n' + '\n'.repeat(20_000) + 'x'],
  ] as const) {
    const start = performance.now();
    assert.equal(chart.test(source), false);
    const took = performance.now() - start;
    assert.ok(took < limit, `${JSON.stringify(source.slice(0, 12))} took ${took} ms`);
  }
});

test('requests and replies are validated on both sides', () => {
  assert.deepEqual(parseRequest({ id: 'd1', source: flow, theme: { a: '#fff', b: 3 } }), {
    id: 'd1',
    source: flow,
    theme: { a: '#fff' },
  });
  assert.equal(parseRequest({ id: 'd1', source: flow }), null);
  assert.equal(parseRequest({ id: 1, source: flow, theme: {} }), null);
  assert.equal(parseRequest('d1'), null);

  assert.deepEqual(parseReply({ id: 'd1', svg: '<svg/>', width: 10, height: 5 }), {
    id: 'd1',
    svg: '<svg/>',
    width: 10,
    height: 5,
  });
  assert.deepEqual(parseReply({ id: 'd1', error: 'Parse error' }), { id: 'd1', error: 'Parse error' });
  assert.equal(parseReply({ id: 'd1', svg: '<svg/>' }), null);
  assert.equal(parseReply({ svg: '<svg/>', width: 1, height: 1 }), null);
  assert.equal(parseReply(null), null);
});

test('the root gets the viewBox size as its intrinsic size, so the image is not 300×150', () => {
  const mermaid =
    '<svg aria-roledescription="sequence" viewBox="-50 -10 720.5 380" style="max-width: 720px;" width="100%" id="d1"><g viewBox="0 0 1 1"/></svg>';
  assert.deepEqual(intrinsicSize(mermaid), {
    svg: '<svg width="721" height="380" aria-roledescription="sequence" viewBox="-50 -10 720.5 380" style="max-width: 720px;" id="d1"><g viewBox="0 0 1 1"/></svg>',
    width: 721,
    height: 380,
  });
  assert.deepEqual(intrinsicSize("<svg viewBox='0,0,300,150'></svg>"), {
    svg: '<svg width="300" height="150" viewBox=\'0,0,300,150\'></svg>',
    width: 300,
    height: 150,
  });
  // Without a viewBox (gantt) the root's own pixel size counts; percentages do not.
  assert.deepEqual(intrinsicSize('<svg width="640" height="120.4"><rect/></svg>'), {
    svg: '<svg width="640" height="121"><rect/></svg>',
    width: 640,
    height: 121,
  });
  assert.equal(intrinsicSize('<svg width="100%" height="10"></svg>'), null);
  assert.equal(intrinsicSize('<svg viewBox="0 0 0 10"></svg>'), null);
  assert.equal(intrinsicSize('no svg here'), null);
});

test('the SVG is shown as a data: image, never inlined', () => {
  const url = svgDataUrl('<svg><style>#a{fill:#fff}</style></svg>');
  assert.ok(url.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.ok(!url.includes('#') && !url.includes('<'));
});

test('a diagram renders once its fence has closed', () => {
  const closed = 'Text\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nMore';
  const start = closed.indexOf('```');
  assert.equal(fenceClosed(closed, start, closed.indexOf('```\n\nMore') + 3), true);

  const open = 'Text\n\n```mermaid\nflowchart LR\n  A --> B\n';
  assert.equal(fenceClosed(open, open.indexOf('```'), open.length), false);
  assert.equal(fenceClosed('```mermaid', 0, 10), false);

  const tildes = '~~~mermaid\nflowchart LR\n~~~';
  assert.equal(fenceClosed(tildes, 0, tildes.length), true);
  const mixed = '~~~mermaid\nflowchart LR\n```';
  assert.equal(fenceClosed(mixed, 0, mixed.length), false);
  const longer = '````mermaid\nflowchart LR\n```\nstill code';
  assert.equal(fenceClosed(longer, 0, longer.length), false);

  const listed = '- item\n\n   ```mermaid\n   flowchart LR\n   ```';
  assert.equal(fenceClosed(listed, listed.indexOf('```'), listed.length), true);
  const quoted = '> ```mermaid\n> flowchart LR\n> ```';
  assert.equal(fenceClosed(quoted, 0, quoted.length), true);
  const indented = '    flowchart LR';
  assert.equal(fenceClosed(indented, 0, indented.length), true);
});

test('the queue posts one request at a time and matches replies by id', async () => {
  const sent = [];
  const q = new DiagramQueue((req) => sent.push(req), 1000);
  const a = q.render(flow, theme);
  const b = q.render('sequenceDiagram\n  A->>B: hi', theme);
  assert.deepEqual(sent, [{ id: 'd1', source: flow, theme }]);

  assert.equal(q.receive('noise'), false);
  assert.equal(q.receive({ id: 'd9', svg: '<svg/>', width: 1, height: 1 }), false);
  assert.equal(q.receive({ id: 'd1', svg: '<svg/>', width: 300, height: 150 }), true);
  assert.deepEqual(await a, { svg: '<svg/>', width: 300, height: 150 });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].id, 'd2');

  assert.equal(q.receive({ id: 'd2', error: 'Parse error on line 2' }), true);
  await assert.rejects(
    b,
    (err) => err instanceof DiagramError && err.message === 'Parse error on line 2' && err.transient === false,
  );
});

test('a stalled render times out, reports the stall and lets the next one through', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  let stalls = 0;
  const q = new DiagramQueue(
    (req) => sent.push(req),
    500,
    () => stalls++,
  );
  const a = q.render(flow, theme);
  const b = q.render(flow + '\n  B --> C', theme);
  t.mock.timers.tick(499);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  await assert.rejects(a, (err) => err instanceof DiagramError && err.transient === true);
  assert.equal(stalls, 1);
  assert.equal(sent.length, 2);
  assert.equal(
    q.receive({ id: 'd1', svg: '<svg/>', width: 1, height: 1 }),
    false,
    'a late reply to the timed-out request is ignored',
  );
  assert.equal(q.receive({ id: 'd2', svg: '<svg/>', width: 2, height: 2 }), true);
  assert.deepEqual(await b, { svg: '<svg/>', width: 2, height: 2 });
});

test('a failed frame load and a stalled renderer reject their whole batch and allow a fresh frame', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const frames = [];
  const messages = [];
  const page = new EventTarget();
  class Frame extends EventTarget {
    contentWindow = { postMessage: (request) => messages.push({ frame: this, request }) };
    removed = false;
    setAttribute() {}
    remove() {
      this.removed = true;
    }
  }
  let scrolled = () => {};
  const globals = {
    window: globalThis.window,
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
  };
  Object.assign(globalThis, {
    window: page,
    document: {
      documentElement: { dataset: {} },
      createElement: () => new Frame(),
      body: { append: (frame) => frames.push(frame) },
      addEventListener: (type, listener) => {
        if (type === 'scroll') scrolled = listener;
      },
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  });
  t.after(() => Object.assign(globalThis, globals));
  const transient = (error) => error instanceof DiagramError && error.transient;
  const loading = renderDiagram('load failure');
  const alsoLoading = renderDiagram('another load failure');
  const loadingChecks = [assert.rejects(loading, transient), assert.rejects(alsoLoading, transient)];
  t.mock.timers.tick(10_000);
  await Promise.all(loadingChecks);
  assert.equal(frames[0].removed, true);
  assert.equal(messages.length, 0);

  const stalled = renderDiagram('stalled');
  const queued = renderDiagram('queued behind stall');
  const stallChecks = [assert.rejects(stalled, transient), assert.rejects(queued, transient)];
  frames[1].dispatchEvent(new Event('load'));
  await new Promise(setImmediate);
  assert.equal(messages.length, 1);
  // A render still waiting for scroll to stop has not joined the stalled queue.
  t.mock.timers.tick(9_900);
  scrolled();
  const waiting = renderDiagram('waiting across frame replacement');
  await new Promise(setImmediate);
  t.mock.timers.tick(100);
  await Promise.all(stallChecks);
  assert.equal(frames[1].removed, true);
  assert.equal(messages.length, 1, 'no request is posted to the discarded frame');

  const retry = renderDiagram('queued behind stall');
  t.mock.timers.tick(50);
  await new Promise(setImmediate);
  assert.equal(messages.length, 1, 'the waiting render must wait for the new frame to load');
  frames[2].dispatchEvent(new Event('load'));
  await new Promise(setImmediate);
  const { frame, request } = messages.at(-1);
  const reply = { id: request.id, svg: '<svg/>', width: 100, height: 50 };
  let settled = false;
  void retry.then(() => {
    settled = true;
  });
  for (const event of [
    { source: frames[1].contentWindow, origin: 'null', data: reply },
    { source: frame.contentWindow, origin: 'https://unrelated.example', data: reply },
    { source: frame.contentWindow, origin: 'null', data: { ...reply, id: 'unknown-request' } },
    { source: frame.contentWindow, origin: 'null', data: { id: request.id, svg: '<svg/>' } },
  ]) {
    page.dispatchEvent(Object.assign(new Event('message'), event));
    await new Promise(setImmediate);
    assert.equal(settled, false, 'only a valid reply from the current opaque-origin frame can settle the request');
  }
  page.dispatchEvent(Object.assign(new Event('message'), { source: frame.contentWindow, origin: 'null', data: reply }));
  assert.deepEqual(await retry, { svg: '<svg/>', width: 100, height: 50 });
  const pending = messages.at(-1);
  assert.equal(pending.frame, frames[2]);
  assert.equal(pending.request.source, 'waiting across frame replacement');
  page.dispatchEvent(
    Object.assign(new Event('message'), {
      source: frames[2].contentWindow,
      origin: 'null',
      data: { ...reply, id: pending.request.id },
    }),
  );
  await waiting;
  assert.equal(renderDiagram('queued behind stall'), retry, 'successful results stay cached');

  // Mermaid runs on the page's main thread: a diagram waits until scrolling has paused for 150 ms.
  const posted = messages.length;
  scrolled();
  globalThis.document.documentElement.dataset.theme = 'dark';
  void renderDiagram('rendered after the scroll pauses');
  delete globalThis.document.documentElement.dataset.theme;
  await new Promise(setImmediate);
  t.mock.timers.tick(149);
  await new Promise(setImmediate);
  assert.equal(messages.length, posted, 'no render while the page scrolls');
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(messages.length, posted + 1);
  assert.equal(messages.at(-1).request.source, 'rendered after the scroll pauses');
  assert.equal(messages.at(-1).request.theme.darkMode, 'true');

  // The cache keeps the most recently used diagrams only.
  assert.equal(renderDiagram('queued behind stall'), retry, 'a hit counts as a use');
  for (let i = 1; i < KEPT_DIAGRAMS; i++) void renderDiagram(`filler ${i}`);
  assert.equal(renderDiagram('queued behind stall'), retry, 'still among the last used');
  for (let i = 0; i < KEPT_DIAGRAMS; i++) void renderDiagram(`more filler ${i}`);
  assert.notEqual(renderDiagram('queued behind stall'), retry, 'the least recently used result is dropped');
});

test('a parse error names its reason, not only the line, in at most 200 characters', () => {
  // Mermaid's own message: a header, the source with a caret under it, then what it expected.
  const parse =
    "Parse error on line 1:\ngraph TD; A--> -->> ((\n---------------^\nExpecting 'AMP', 'COLON', 'PIPE', 'TESTSTR', 'DOWN', 'DEFAULT', 'NUM', 'COMMA', 'NODE_STRING', 'BRKT', 'MINUS', 'MULT', 'UNICODE_TEXT', got 'LINK'";
  assert.equal(
    errorReason(parse),
    "Parse error on line 1: Expecting 'AMP', 'COLON', 'PIPE', 'TESTSTR', 'DOWN', 'DEFAULT', 'NUM', 'COMMA', 'NODE_STRING', 'BRKT', 'MINUS', 'MULT', 'UNICODE_TEXT', got 'LINK'",
  );
  // A first line that says what is wrong stands alone.
  assert.equal(
    errorReason('Lexical error on line 1. Unrecognized text.\ngraph TD; A-x\n----^'),
    'Lexical error on line 1. Unrecognized text.',
  );
  assert.equal(errorReason('The diagram took too long to render'), 'The diagram took too long to render');
  // A long list of expected tokens is cut in the middle, so what came instead stays.
  const long = errorReason(
    `Parse error on line 2:\nx\n^\nExpecting ${Array.from({ length: 40 }, (_, i) => `'TOKEN_${i}'`).join(', ')}, got 'EOF'`,
  );
  assert.ok(long.length <= 200, long);
  assert.match(long, /^Parse error on line 2: Expecting 'TOKEN_0', .*….*, got 'EOF'$/);
});

test('slices, sections and branches take the chart series tones, and only a dark scheme says it is dark', () => {
  const tokens = {
    raised: '#ffffff',
    'badge-blue': '#0265c0',
    'badge-orange': '#a74c0e',
    'badge-teal': '#107469',
    'badge-pink': '#ad3479',
    'badge-lime': '#5d6005',
    'badge-cyan': '#0d6f88',
    'badge-green': '#21763e',
  };
  const root = { dataset: { theme: 'light' } };
  globalThis.document = { documentElement: root };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => tokens[name.replace('--color-', '')] ?? '' });
  try {
    const light = diagramTheme();
    // Mermaid would turn the primary's hue for these, and ours is white: every one came out the same grey.
    assert.deepEqual(
      [light.pie1, light.cScale0, light.git0, light.pie2, light.cScale1],
      ['#0265c0', '#0265c0', '#0265c0', '#a74c0e', '#a74c0e'],
    );
    // Past the seven tones they repeat; a git graph has eight branches' worth.
    assert.deepEqual(
      [light.pie8, light.cScale11, light.git7, light.git8],
      ['#0265c0', '#5d6005', '#0265c0', undefined],
    );
    assert.deepEqual(
      [light.cScaleLabel0, light.gitBranchLabel7, light.pieSectionTextColor],
      ['#ffffff', '#ffffff', '#ffffff'],
    );
    assert.equal(light.darkMode, undefined);
    root.dataset.theme = 'dark';
    assert.equal(diagramTheme().darkMode, 'true');
  } finally {
    delete globalThis.document;
    delete globalThis.getComputedStyle;
  }
});
