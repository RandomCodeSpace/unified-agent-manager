// Nodaic loads the code of each chart type with its first drawing, so every type the service accepts
// (internal/web/charts/options.go) must draw in the card.
import { drawingOf, shapesOf } from './drawing';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { EChartsOption } from 'echarts';
import { getInstanceByDom } from 'echarts/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { api, type Chart } from '../../src/api';
import { ChartCard } from '../../src/components/Chart';

const category = { xAxis: { type: 'category' as const, data: ['a', 'b'] }, yAxis: { type: 'value' as const } };
const cartesian = { xAxis: { type: 'value' as const }, yAxis: { type: 'value' as const } };
const hierarchy = [
  {
    name: 'root',
    value: 5,
    children: [
      { name: 'first', value: 2 },
      { name: 'second', value: 3 },
    ],
  },
];
const examples: Record<string, EChartsOption> = {
  line: { ...category, series: [{ type: 'line', data: [2, 3] }] },
  bar: { ...category, series: [{ type: 'bar', data: [2, 3] }] },
  pie: {
    series: [
      {
        type: 'pie',
        data: [
          { name: 'a', value: 2 },
          { name: 'b', value: 3 },
        ],
      },
    ],
  },
  scatter: {
    ...cartesian,
    series: [
      {
        type: 'scatter',
        data: [
          [1, 2],
          [2, 3],
        ],
      },
    ],
  },
  effectScatter: {
    ...cartesian,
    series: [
      {
        type: 'effectScatter',
        data: [
          [1, 2],
          [2, 3],
        ],
      },
    ],
  },
  radar: {
    radar: {
      indicator: [
        { name: 'a', max: 5 },
        { name: 'b', max: 5 },
        { name: 'c', max: 5 },
      ],
    },
    series: [{ type: 'radar', data: [{ value: [2, 3, 4] }] }],
  },
  tree: { series: [{ type: 'tree', data: hierarchy }] },
  treemap: { series: [{ type: 'treemap', data: hierarchy }] },
  sunburst: { series: [{ type: 'sunburst', data: hierarchy }] },
  boxplot: { ...category, series: [{ type: 'boxplot', data: [[1, 2, 3, 4, 5]] }] },
  candlestick: { ...category, series: [{ type: 'candlestick', data: [[2, 3, 1, 4]] }] },
  heatmap: {
    xAxis: { type: 'category', data: ['a', 'b'] },
    yAxis: { type: 'category', data: ['c', 'd'] },
    visualMap: { min: 0, max: 5 },
    series: [
      {
        type: 'heatmap',
        data: [
          [0, 0, 3],
          [1, 1, 5],
        ],
      },
    ],
  },
  parallel: {
    parallel: {},
    parallelAxis: [{ dim: 0 }, { dim: 1 }],
    series: [
      {
        type: 'parallel',
        data: [
          [1, 2],
          [2, 3],
        ],
      },
    ],
  },
  lines: {
    ...cartesian,
    series: [
      {
        type: 'lines',
        coordinateSystem: 'cartesian2d',
        data: [
          {
            coords: [
              [1, 2],
              [3, 4],
            ],
          },
        ],
      },
    ],
  },
  graph: {
    series: [
      {
        type: 'graph',
        layout: 'circular',
        data: [{ name: 'a' }, { name: 'b' }],
        links: [{ source: 'a', target: 'b' }],
      },
    ],
  },
  sankey: {
    series: [{ type: 'sankey', data: [{ name: 'a' }, { name: 'b' }], links: [{ source: 'a', target: 'b', value: 2 }] }],
  },
  funnel: {
    series: [
      {
        type: 'funnel',
        data: [
          { name: 'a', value: 10 },
          { name: 'b', value: 5 },
        ],
      },
    ],
  },
  gauge: { series: [{ type: 'gauge', data: [{ value: 50 }] }] },
  pictorialBar: { ...category, series: [{ type: 'pictorialBar', symbol: 'rect', data: [2, 3] }] },
  themeRiver: {
    singleAxis: { type: 'time' },
    series: [
      {
        type: 'themeRiver',
        data: [
          ['2026-01-01', 10, 'a'],
          ['2026-01-02', 20, 'a'],
          ['2026-01-01', 5, 'b'],
          ['2026-01-02', 10, 'b'],
        ],
      },
    ],
  },
  chord: {
    series: [{ type: 'chord', data: [{ name: 'a' }, { name: 'b' }], links: [{ source: 'a', target: 'b', value: 2 }] }],
  },
};

test('the examples cover every series type the service accepts', () => {
  const source = readFileSync(join(import.meta.dirname, '../../../../../internal/web/charts/options.go'), 'utf8');
  const accepted = /var chartOptionSeries = \[\]string\{([^}]*)\}/.exec(source)?.[1] ?? '';
  expect(Object.keys(examples).sort()).toEqual([...accepted.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort());
});

test.each(Object.entries(examples))('%s draws actual series geometry deterministically', async (kind, options) => {
  const chart: Chart = {
    title: kind,
    kind: 'echarts',
    x: '',
    y: [],
    labels: [],
    series: [],
    at: '2026-10-03T12:00:00Z',
    options: options as Chart['options'],
  };
  const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
  /** The card's drawing and its library instance, once it has shapes. */
  const draw = async () => {
    render(<ChartCard sessionId="chart-task" callId={kind} />);
    const image = await screen.findByRole('img');
    await waitFor(() => expect(shapesOf(image).length).toBeGreaterThan(0));
    expect(screen.queryByText(/could not be drawn|did not load|No data/)).toBeNull();
    return { image, drawing: getInstanceByDom(drawingOf(image)!.querySelector('div')!)! };
  };
  try {
    const { image, drawing } = await draw();
    const first = shapesOf(image);
    drawing.setOption({ ...drawing.getOption(), series: [] }, { notMerge: true });
    drawing.getZr().flush();
    expect(shapesOf(image)).not.toEqual(first);
    cleanup();
    expect(shapesOf((await draw()).image)).toEqual(first);
  } finally {
    read.mockRestore();
  }
});
