import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  amount,
  clock,
  connectedLists,
  durationOf,
  edgeId,
  readConnected,
  routeLines,
  share,
  toFlowGraph,
} from '../src/lib/connected.ts';
import { defaultSelection, recall, remember, resolveSelection, sourceKey, forgetAll } from '../src/lib/selection.ts';

// A stage list and its updates, as uam_surface messages: the passed run, then Test fails and
// Publish is skipped, then the agent reorders the rows and renames Build.
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./dom/fixtures/connected/pipeline-${name}.json`, import.meta.url), 'utf8'))
    .messages[0];
const passed = fixture('passed').createSurface;
const components = passed.components;
const passedModel = passed.dataModel;
const failedModel = fixture('failed').updateDataModel.value;
const reorderedModel = { ...failedModel, stages: fixture('reordered').updateDataModel.value };

const read = (model: unknown, parts = components) => readConnected(parts, model);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const withStages = (stages: unknown[], view: Record<string, unknown> = passedModel.uam_view) => ({
  ...passedModel,
  stages,
  uam_view: view,
});

test('the passed run: four rows, a route-only Stop, the given 113 s total and explicit routes', () => {
  const data = read(passedModel)!;
  assert.ok(data);
  assert.equal(data.listId, 'stage_list');
  assert.deepEqual(
    data.rows.map((r) => [r.id, r.status, durationOf(r)]),
    [
      ['install', 'passed', 8],
      ['build', 'passed', 29],
      ['test', 'passed', 64],
      ['publish', 'passed', 12],
    ],
  );
  assert.equal(data.records.length, 5);
  assert.equal(data.records.at(-1)!.row, false, 'Stop has no status and no timing: a node, not a row');
  assert.equal(data.total, 113);
  assert.equal(data.origin, 0);
  assert.ok(data.measured && data.timed && data.graph);
  assert.deepEqual(
    data.edges.map((e) => [e.from, e.to, e.label ?? null, e.route ?? null]),
    [
      ['install', 'build', null, 'taken'],
      ['build', 'test', null, 'taken'],
      ['test', 'publish', 'Pass', 'taken'],
      ['test', 'stop', 'Fail', 'inactive'],
    ],
  );
  assert.equal(share(64, data.total), '56.6%');
});

test('the failed run: 101 s, Publish skipped (never 0), the Fail route failed', () => {
  const data = read(failedModel)!;
  assert.equal(data.total, 101);
  const publish = data.rows.find((r) => r.id === 'publish')!;
  assert.equal(publish.status, 'skipped');
  assert.equal(durationOf(publish), undefined);
  assert.ok(data.timed, 'a skipped row may be untimed');
  assert.equal(share(64, data.total), '63.4%');
  assert.deepEqual(
    routeLines(data).map((l) => [l.text, l.route ?? null]),
    [
      ['Install → Build: Taken', 'taken'],
      ['Build → Test: Taken', 'taken'],
      ['Test → Publish, when Pass: Not taken', 'inactive'],
      ['Test → Stop, when Fail: Failed', 'failed'],
    ],
  );
});

test('a reorder keeps ids; the label change shows; nothing is matched by label', () => {
  const data = read(reorderedModel)!;
  assert.deepEqual(
    data.rows.map((r) => r.id),
    ['build', 'install', 'test', 'publish'],
  );
  assert.equal(data.rows[0].label, 'Compile');
  assert.equal(data.edges[0].from, 'install');
});

test('route state is only what the record says: a missing route is unknown, never read from the target', () => {
  const stages = clone(passedModel.stages);
  stages[3].needs = [{ id: 'test', label: 'Pass' }];
  stages[4].needs = ['test'];
  const data = read(withStages(stages))!;
  const [, , pass, fail] = data.edges;
  assert.equal(pass.route, undefined, 'Publish passed, but its route has no state of its own');
  assert.equal(fail.route, undefined);
  assert.deepEqual(toFlowGraph(data).edgeStates, {
    [edgeId('install', 'build')]: 'taken',
    [edgeId('build', 'test')]: 'taken',
  });
});

test('a join (two dependencies) keeps both edges, each with its own state', () => {
  const stages = clone(passedModel.stages);
  stages[3].needs = [{ id: 'test', route: 'taken' }, { id: 'build' }];
  const data = read(withStages(stages))!;
  const into = data.edges.filter((e) => e.to === 'publish');
  assert.deepEqual(
    into.map((e) => [e.from, e.route ?? null]),
    [
      ['test', 'taken'],
      ['build', null],
    ],
  );
});

test('no total is made up: without a given total and without full timing there is none, and no sum', () => {
  const stages = clone(passedModel.stages).map((s: Record<string, unknown>) => ({ ...s, start: undefined }));
  const data = read(withStages(stages, { list: 'stage_list' }))!;
  assert.equal(data.timed, false);
  assert.equal(data.total, undefined, 'durations are never summed into a run total');
  assert.ok(data.measured);
  // Overlapping (parallel) rows: the span, not the sum.
  const parallel = clone(passedModel.stages);
  parallel[1].start = 0;
  parallel[1].duration = 29;
  const both = read(withStages(parallel, { list: 'stage_list' }))!;
  assert.equal(both.total, 113, 'earliest start to latest end');
});

test('a pending or cancelled stage without timing does not make a partial span the run total', () => {
  for (const status of ['pending', 'canceled']) {
    const stages = [...passedModel.stages, { id: 'extra', label: 'Extra', status }];
    const data = read(withStages(stages, { list: 'stage_list' }))!;
    assert.equal(data.total, undefined);
    assert.equal(data.timed, false);
  }
});

test('prototype names stay ordinary record IDs and unknown status words', () => {
  const data = read(
    withStages([
      { id: '__proto__', label: 'Prepare', status: 'passed', duration: 2 },
      { id: 'constructor', label: 'Watch', status: 'constructor', needs: ['__proto__'] },
    ]),
  )!;
  assert.equal(data.records[1].status, undefined);
  assert.equal(data.records[1].statusText, 'constructor');
  assert.equal(toFlowGraph(data).nodeStates['__proto__'], 'passed');
});

test('offsets are normalised to the earliest start', () => {
  const stages = clone(passedModel.stages).map((s: Record<string, number>) =>
    s.start === undefined ? s : { ...s, start: s.start + 1_734_790_000 },
  );
  const data = read(withStages(stages, { list: 'stage_list' }))!;
  assert.equal(data.origin, 1_734_790_000);
  assert.equal(data.total, 113);
});

test('a given total shorter than its rows does not hold together', () => {
  assert.equal(read(withStages(passedModel.stages, { list: 'stage_list', total: 100 })), null);
  assert.equal(read(withStages(passedModel.stages, { list: 'stage_list', total: 50 })), null);
  // Longer is fine (queue time before the first row).
  assert.equal(read(withStages(passedModel.stages, { list: 'stage_list', total: 120 }))!.total, 120);
});

test('invalid data keeps the authored list', () => {
  const bad = (mutate: (stages: Record<string, unknown>[]) => void) => {
    const stages = clone(passedModel.stages);
    mutate(stages);
    return read(withStages(stages));
  };
  assert.equal(
    bad((s) => (s[1].id = 'install')),
    null,
    'duplicate id',
  );
  assert.equal(
    bad((s) => (s[1].id = '')),
    null,
    'empty id',
  );
  assert.equal(
    bad((s) => (s[1].label = 7)),
    null,
    'label not text',
  );
  assert.equal(
    bad((s) => (s[1].duration = '29 s')),
    null,
    'a number written as text',
  );
  assert.equal(
    bad((s) => (s[1].duration = -1)),
    null,
    'negative',
  );
  assert.equal(
    bad((s) => (s[1].end = 30)),
    null,
    'end − start ≠ duration',
  );
  assert.equal(
    bad((s) => (s[1].needs = ['nowhere'])),
    null,
    'unknown dependency',
  );
  assert.equal(
    bad((s) => (s[1].needs = ['build'])),
    null,
    'self dependency',
  );
  assert.equal(
    bad((s) => (s[0].needs = ['test'])),
    null,
    'cycle',
  );
  assert.equal(
    bad((s) => (s[2].needs = ['build', 'build'])),
    null,
    'duplicate edge',
  );
  assert.equal(
    bad((s) => (s[2].needs = [{ id: 'build', route: 'maybe' }])),
    null,
    'unknown route',
  );
  assert.equal(
    bad((s) => s.splice(1)),
    null,
    'one record is prose',
  );
  assert.equal(read({ ...passedModel, uam_view: { list: 'nope' } }), null, 'no such List');
  assert.equal(read({ ...passedModel, uam_view: { list: 'stage_list', unit: 'h' } }), null, 'unknown unit');
  assert.equal(read({ stages: passedModel.stages }), null, 'no opt-in');
});

test('only a read-only template bound to the record fields is replaced', () => {
  const parts = (change: (c: Record<string, unknown>[]) => void) => {
    const c = clone(components);
    change(c);
    return read(passedModel, c);
  };
  assert.ok(parts(() => {}));
  assert.deepEqual(
    parts((c) => c.push({ id: 'go', component: 'Button', child: 'label', action: { event: { name: 'run' } } })),
    read(passedModel),
    'a control elsewhere is fine',
  );
  assert.equal(
    parts((c) => (c.find((x) => x.id === 'row')!.children = ['label', 'state', 'time', 'go'])),
    null,
    'a missing child keeps the authored list',
  );
  assert.equal(
    parts((c) => {
      c.find((x) => x.id === 'row')!.children = ['label', 'state', 'time', 'go'];
      c.push({ id: 'go', component: 'Button', child: 'label', action: { event: { name: 'run' } } });
    }),
    null,
    'a control in the template keeps the authored list',
  );
  assert.equal(
    parts((c) => (c.find((x) => x.id === 'time')!.text = { '@path': 'owner' })),
    null,
    'a binding to a field the views do not show keeps the authored list',
  );
  assert.equal(
    parts((c) => (c.find((x) => x.id === 'time')!.text = { '@path': '/run/total_s' })),
    null,
    'an absolute binding keeps the authored list',
  );
  assert.ok(
    parts((c) => {
      c.find((x) => x.id === 'row')!.children = ['label', 'state', 'time', 'tone'];
      c.push({ id: 'tone', component: 'Status', label: { '@path': 'status' }, tone: { '@path': 'tone' } });
    }),
    "a Status's tone may read a presentational field",
  );
  assert.equal(
    parts((c) => (c.find((x) => x.id === 'time')!.text = 'Estimate only')),
    null,
    'a literal note stays visible in the authored rows',
  );
});

test('a field mapping reads other names, and the template binds those names', () => {
  const stages = passedModel.stages.map((s: Record<string, unknown>) => {
    const { label, duration, ...rest } = s;
    return { ...rest, name: label, seconds: duration };
  });
  const c = clone(components);
  c.find((x: { id: string }) => x.id === 'label')!.text = { '@path': 'name' };
  c.find((x: { id: string }) => x.id === 'time')!.text = { '@path': 'seconds' };
  const data = readConnected(c, {
    ...passedModel,
    stages,
    uam_view: { list: 'stage_list', total: 113, fields: { label: 'name', duration: 'seconds' } },
  })!;
  assert.equal(data.rows[2].label, 'Test');
  assert.equal(durationOf(data.rows[2]), 64);
  assert.equal(connectedLists(c, { ...passedModel, stages }).size, 0, 'unmapped names do not hold');
});

test('values are shown exactly as given', () => {
  assert.equal(amount(8, 's'), '8 s');
  assert.equal(amount(8.25, 's'), '8.25 s');
  assert.equal(amount(0.1 + 0.2, 's'), '0.30000000000000004 s');
  assert.equal(amount(350, 'ms'), '350 ms');
  assert.equal(clock(101, 's'), '1:41');
  assert.equal(clock(3725, 's'), '1:02:05');
  assert.equal(clock(8.5, 's'), '8.5 s');
  assert.equal(clock(350, 'ms'), '350 ms');
  assert.equal(share(0, 113), '0.0%');
  assert.equal(share(undefined, 113), null);
  assert.equal(share(5, undefined), null);
});

test('edge ids cannot collide, whatever the record ids hold', () => {
  assert.notEqual(edgeId('a>b', 'c'), edgeId('a', 'b>c'));
  assert.notEqual(edgeId('a->b', 'c'), edgeId('a', 'b->c'));
});

test('the graph adapter keeps ids and explicit states only; a route-only node is not selectable', () => {
  const { graph, nodeStates, edgeStates } = toFlowGraph(read(failedModel)!);
  assert.deepEqual(
    graph.nodes.map((n) => [n.id, n.kind, n.selectable]),
    [
      ['install', 'step', true],
      ['build', 'step', true],
      ['test', 'step', true],
      ['publish', 'step', true],
      ['stop', 'step', false],
    ],
  );
  assert.deepEqual(nodeStates, { install: 'passed', build: 'passed', test: 'failed', publish: 'skipped' });
  assert.equal(nodeStates.stop, undefined, 'Stop is not assumed to have passed or failed');
  assert.equal(edgeStates[edgeId('test', 'stop')], 'failed');
  assert.ok(graph.edges.every((e) => !e.dashed && !e.thick));
});

test('selection: the default, a pick, a pick that leaves the data clears', () => {
  const passedRows = read(passedModel)!.rows;
  const failedRows = read(failedModel)!.rows;
  assert.equal(defaultSelection(passedRows), 'test', 'the longest');
  assert.equal(defaultSelection(failedRows), 'test', 'the first Failed');
  assert.equal(resolveSelection(undefined, failedRows), 'test');
  assert.equal(resolveSelection('build', failedRows), 'build');
  assert.equal(resolveSelection('gone', failedRows), null);
  assert.equal(resolveSelection(null, failedRows), null);
});

test('the remembered state is per source and bounded', () => {
  forgetAll();
  const a = sourceKey('s1', 'call', 'list');
  assert.notEqual(a, sourceKey('s2', 'call', 'list'), 'a surface id or call id is not enough across Threads');
  assert.notEqual(sourceKey('a"', 'b', 'c'), sourceKey('a', '"b', 'c'));
  remember(a, { picked: 'build', view: 'flow' });
  assert.deepEqual(recall(a), { picked: 'build', view: 'flow' });
  for (let i = 0; i < 70; i++) remember(sourceKey('s', String(i), 'l'), { view: 'inline' });
  assert.deepEqual(recall(a), {}, 'the oldest is forgotten past 64');
  forgetAll();
});
