import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultFocus, isBase, linkCount, neighbourMap } from '../src/components/mindmap/focus.ts';

const c = (id, first_seen, weight = 1, label = id) => ({ id, first_seen, weight, label });
const rel = (a, b) => ({ a, b, kind: 'related' });
const ten = (a, b) => ({ a, b, kind: 'tension' });

test('a related link runs from the concept seen first to the one seen later', () => {
  assert.equal(isBase(c('late', '2026-10-02'), c('early', '2026-09-01')), false);
  assert.equal(isBase(c('early', '2026-09-01'), c('late', '2026-10-02')), true);
});

test('seen on the same day, the heavier concept is the base; at the same weight, the smaller id', () => {
  assert.equal(isBase(c('a', '2026-09-01', 2), c('b', '2026-09-01', 5)), false);
  assert.equal(isBase(c('b', '2026-09-01', 5), c('a', '2026-09-01', 2)), true);
  assert.equal(isBase(c('a', '2026-09-01', 3), c('b', '2026-09-01', 3)), true);
  assert.equal(isBase(c('b', '2026-09-01', 3), c('a', '2026-09-01', 3)), false);
});

test('a focus builds on its older neighbours, leads to its newer ones, and tensions take no direction', () => {
  const concepts = [c('old', '2026-09-01'), c('mid', '2026-09-10'), c('new', '2026-09-20'), c('rival', '2026-08-01')];
  // The stored order of a link's ends does not matter.
  const near = neighbourMap(concepts, [rel('mid', 'old'), rel('mid', 'new'), ten('rival', 'mid')]);
  assert.deepEqual(near.get('mid'), { on: ['old'], to: ['new'], tension: ['rival'] });
  assert.deepEqual(near.get('old'), { on: [], to: ['mid'], tension: [] });
  assert.deepEqual(near.get('new'), { on: ['mid'], to: [], tension: [] });
  // Older than the focus, yet neither end of a tension builds on the other.
  assert.deepEqual(near.get('rival'), { on: [], to: [], tension: ['mid'] });
  assert.equal(linkCount(near.get('mid')), 3);
});

test('ties between the ends of a link resolve the same way from both sides', () => {
  const near = neighbourMap([c('a', '2026-09-01', 1), c('b', '2026-09-01', 4)], [rel('a', 'b')]);
  assert.deepEqual(near.get('a').on, ['b']);
  assert.deepEqual(near.get('b').to, ['a']);
});

test('a concept with no links has three empty groups', () => {
  const near = neighbourMap([c('alone', '2026-09-01'), c('other', '2026-09-02')], []);
  assert.deepEqual(near.get('alone'), { on: [], to: [], tension: [] });
  assert.equal(linkCount(near.get('alone')), 0);
  assert.equal(linkCount(undefined), 0);
});

test('links to a concept that is not shown, to itself, or given twice are left out', () => {
  const near = neighbourMap(
    [c('a', '2026-09-01'), c('b', '2026-09-02')],
    [rel('a', 'gone'), rel('a', 'a'), rel('a', 'b'), rel('b', 'a'), ten('a', 'b'), ten('b', 'a')],
  );
  assert.deepEqual(near.get('a'), { on: [], to: ['b'], tension: ['b'] });
  assert.deepEqual(near.get('b'), { on: ['a'], to: [], tension: ['a'] });
  assert.equal(near.has('gone'), false);
});

test('the opening focus is the heaviest concept, then the one with most links, then the first by label', () => {
  const concepts = [
    c('light', '2026-09-01', 2, 'Aardvark'),
    c('heavy-b', '2026-09-02', 5, 'Beta'),
    c('heavy-a', '2026-09-03', 5, 'Alpha'),
    c('hub', '2026-09-04', 5, 'Zeta'),
  ];
  assert.equal(defaultFocus(concepts, neighbourMap(concepts, [rel('hub', 'light')])).id, 'hub');
  assert.equal(defaultFocus(concepts, neighbourMap(concepts, [])).id, 'heavy-a');
  assert.equal(defaultFocus(concepts.slice(0, 1), new Map()).id, 'light');
  assert.equal(defaultFocus([], new Map()), undefined);
});
