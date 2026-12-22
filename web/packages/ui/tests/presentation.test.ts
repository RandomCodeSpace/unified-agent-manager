import assert from 'node:assert/strict';
import test from 'node:test';
import { choosePresentation, explicitFormat, possibleViews, questionIntent } from '../src/lib/presentation.ts';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), label: String(i), row: true }));
const data = (
  caps: { measured?: boolean; timed?: boolean; graph?: boolean; view?: 'inline' | 'timeline' | 'flow' | 'table' },
  n = 4,
) => ({
  rows: rows(n),
  measured: false,
  timed: false,
  graph: false,
  ...caps,
});
const all = data({ measured: true, timed: true, graph: true });

test('possible views come from the data alone', () => {
  assert.deepEqual(possibleViews(all), ['inline', 'timeline', 'flow']);
  assert.deepEqual(possibleViews(data({ measured: true })), ['inline']);
  assert.deepEqual(possibleViews(data({ graph: true })), ['flow']);
  assert.deepEqual(possibleViews(data({ measured: true, timed: true, graph: true }, 1)), [], 'one row is prose');
});

test('defaults: timing and routes → Timeline and Flow; timing → Timeline; durations → Inline; routes → Flow', () => {
  assert.deepEqual(choosePresentation(all), { primary: 'timeline', alternatives: ['flow'], graph: false });
  assert.deepEqual(choosePresentation(data({ measured: true, timed: true })), {
    primary: 'timeline',
    alternatives: ['inline'],
    graph: false,
  });
  assert.deepEqual(choosePresentation(data({ measured: true })), { primary: 'inline', alternatives: [], graph: false });
  assert.deepEqual(choosePresentation(data({ graph: true })), { primary: 'flow', alternatives: [], graph: false });
  assert.equal(choosePresentation(data({})).primary, 'prose');
});

test('an explicit format in the question wins when the data supports it', () => {
  assert.equal(choosePresentation(all, { question: 'Show the run as a timeline' }).primary, 'timeline');
  assert.deepEqual(choosePresentation(all, { question: 'Can you draw the flow?' }), {
    primary: 'flow',
    alternatives: ['timeline'],
    graph: false,
  });
  const table = choosePresentation(all, { question: 'Give me a table of the stages' });
  assert.equal(table.primary, 'inline');
  assert.equal(table.graph, false, 'a table, without the small graph');
  // Not possible: never invented; the data decides.
  assert.equal(choosePresentation(data({ measured: true }), { question: 'show it as a timeline' }).primary, 'inline');
});

test('a refused format is not taken as a request', () => {
  assert.equal(explicitFormat('Do not show a timeline, use a table'), 'table');
  assert.equal(explicitFormat("Don't draw a diagram. Show a table instead."), 'table');
  assert.equal(explicitFormat('Show a table instead of a timeline'), 'table');
  assert.equal(explicitFormat('Show the timeline, not a table'), 'timeline');
  assert.equal(explicitFormat('Why is the table empty?'), undefined, 'a mention is not a request');
  assert.equal(explicitFormat('Which workflow failed?'), undefined, '"workflow" is not "flow"');
});

test('a sentence or a number is prose', () => {
  for (const question of ['In one sentence, why did it fail?', 'Just the number please', 'tl;dr?'])
    assert.equal(choosePresentation(all, { question }).primary, 'prose', question);
});

test("the agent's uam_view.view counts after the question's own format", () => {
  assert.equal(choosePresentation({ ...all, view: 'flow' }).primary, 'flow');
  assert.equal(choosePresentation({ ...all, view: 'flow' }, { question: 'as a timeline please' }).primary, 'timeline');
  assert.equal(choosePresentation({ ...all, view: 'table' }).graph, false);
});

test('an old inline hint keeps timed pipelines on Timeline and Flow unless the owner asks for a chart or table', () => {
  const legacy = { ...all, view: 'inline' as const };
  assert.deepEqual(choosePresentation(legacy), { primary: 'timeline', alternatives: ['flow'], graph: false });
  assert.equal(choosePresentation(legacy, { question: 'What blocks Publish?' }).primary, 'flow');
  assert.equal(choosePresentation(legacy, { question: 'Show a bar chart' }).primary, 'inline');
  assert.equal(choosePresentation(legacy, { question: 'Give me a table' }).primary, 'inline');
});

test('timing or dependency words choose among possible views', () => {
  assert.deepEqual(questionIntent('Where did the time go?'), { timing: true, depends: false });
  assert.equal(choosePresentation(all, { question: 'Where did the time go?' }).primary, 'timeline');
  assert.equal(choosePresentation(all, { question: 'What does Publish depend on?' }).primary, 'flow');
  assert.equal(
    choosePresentation(all, { question: 'When does it publish, and what blocks it?' }).primary,
    'timeline',
    'both: open the timeline with its branch summary',
  );
  assert.equal(choosePresentation(data({ measured: true }), { question: 'when?' }).primary, 'inline');
});
