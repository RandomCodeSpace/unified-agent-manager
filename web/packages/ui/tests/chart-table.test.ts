import assert from 'node:assert/strict';
import test from 'node:test';
// The rows that a chart card's "Table" shows come from Nodaic (src/components/Chart.tsx).
import { chartTable } from '@nodaic/graph/charts';

const table = (chart) => {
  const found = chartTable(chart);
  return (
    found && { columns: found.columns.map(({ header }) => header), rows: found.rows.map(({ cells }) => [...cells]) }
  );
};
const heatmap = (option) => ({ option });
test('heatmap tuples resolve category indexes and keep zero and missing values', () => {
  const chart = heatmap({
    xAxis: { name: 'Day', type: 'category', data: ['Mon', 'Tue'] },
    yAxis: { name: 'Hour', type: 'category', data: [{ value: '09:00' }] },
    series: [{ type: 'heatmap', name: 'Count', data: [[0, 0, 0], { value: [1, 0, null] }] }],
  });
  const before = JSON.stringify(chart);
  assert.deepEqual(table(chart), {
    columns: ['Day', 'Hour', 'Count'],
    rows: [
      ['Mon', '09:00', 0],
      ['Tue', '09:00', null],
    ],
  });
  assert.equal(JSON.stringify(chart), before);
});
test('explicit dataset tables reuse named columns and rows', () => {
  const dataset = {
    sourceHeader: true,
    source: [
      ['Day', 'Hour', 'Count'],
      ['Mon', '09:00', 3],
      ['Tue', '09:00', 0],
    ],
  };
  assert.deepEqual(
    table(heatmap({ dataset, series: [{ type: 'heatmap', encode: { x: 'Day', y: 'Hour', value: 'Count' } }] })),
    { columns: ['Day', 'Hour', 'Count'], rows: dataset.source.slice(1) },
  );
  const objects = {
    dimensions: [{ name: 'Day' }, 'Count'],
    source: [
      { Day: 'Mon', Count: 1 },
      { Day: 'Tue', Count: 0 },
    ],
  };
  assert.deepEqual(table(heatmap({ dataset: objects, series: [{ type: 'bar' }] })), {
    columns: ['Day', 'Count'],
    rows: [
      ['Mon', 1],
      ['Tue', 0],
    ],
  });
});
test('data rows without a header are not consumed as column labels', () => {
  const dataset = { sourceHeader: false, dimensions: ['Day', 'Hour', 'Count'], source: [['Mon', '09:00', 3]] };
  assert.deepEqual(table(heatmap({ dataset, series: [{ type: 'heatmap' }] })), {
    columns: dataset.dimensions,
    rows: dataset.source,
  });
});
test('a specification without clear rows keeps its JSON view, and no table invents a label or a value', () => {
  for (const options of [
    { series: [{ type: 'heatmap', coordinateSystem: 'geo', data: [[1, 2, 3]] }] },
    { dataset: { source: [[1, 2]] }, series: [{ type: 'bar', data: [9] }] },
  ])
    assert.equal(chartTable(heatmap(options)), null);
  // These had the JSON view before Nodaic. Each table has only what the specification holds.
  assert.deepEqual(table(heatmap({ series: [{ type: 'graph', data: [{ name: 'a' }], links: [] }] })), {
    columns: ['Name'],
    rows: [['a']],
  });
  assert.deepEqual(
    table(
      heatmap({
        series: [
          { type: 'heatmap', data: [[1, 2, 3]] },
          { type: 'heatmap', data: [[4, 5, 6]] },
        ],
      }),
    ),
    {
      columns: ['Series', 'X', 'Y', 'Value'],
      rows: [
        ['Series 1', 1, 2, 3],
        ['Series 2', 4, 5, 6],
      ],
    },
  );
  // A nested value shows as its own words.
  assert.deepEqual(
    table(
      heatmap({
        dataset: {
          sourceHeader: true,
          source: [
            ['Name', 'Value'],
            ['a', { nested: 1 }],
          ],
        },
        series: [{ type: 'bar' }],
      }),
    ),
    { columns: ['Name', 'Value'], rows: [['a', 'nested: 1']] },
  );
  // A place that no category has stays a number.
  assert.deepEqual(
    table(
      heatmap({
        xAxis: { type: 'category', data: ['Mon'] },
        yAxis: { type: 'category', data: ['09:00'] },
        series: [{ type: 'heatmap', data: [[7, 0, 1]] }],
      }),
    ),
    { columns: ['X', 'Y', 'Value'], rows: [[7, '09:00', 1]] },
  );
});
test('line and bar tables use the existing stored labels and series', () => {
  assert.deepEqual(
    table({
      kind: 'bar',
      title: 'Count per day',
      xTitle: 'Day',
      yTitle: '',
      categories: ['Mon'],
      series: [{ name: 'Count', values: [0] }],
    }),
    { columns: ['Day', 'Count'], rows: [['Mon', 0]] },
  );
});

test('calendar heatmaps expose dates without parsing or changing their timezone', () => {
  assert.deepEqual(
    table(
      heatmap({
        series: [
          {
            type: 'heatmap',
            coordinateSystem: 'calendar',
            name: 'Commits',
            data: [['2026-10-04', 0], { value: ['2026-10-05', 7] }],
          },
        ],
      }),
    ),
    {
      columns: ['Date', 'Commits'],
      rows: [
        ['2026-10-04', 0],
        ['2026-10-05', 7],
      ],
    },
  );
});
