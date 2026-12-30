// What UAM itself does for a chart (src/lib/chart.ts); Nodaic draws it (dom/charts.test.tsx, dom/echarts.test.tsx).
import assert from 'node:assert/strict';
import test from 'node:test';
import { chartCsv, formatCell } from '../src/lib/chart.ts';
import { callProduct } from '../src/lib/transcript.ts';
import { isChartCall } from '../src/lib/transcript/tools.ts';

test('a completed uam_chart call stands in the answer as a chart card; a refused one folds', () => {
  const call = {
    id: 'call-1',
    kind: 'tool',
    time: '2026-10-01T10:00:00Z',
    tool: { name: 'uam_chart', status: 'completed' },
  };
  assert.equal(isChartCall(call), true);
  assert.equal(callProduct(call), 'chart');
  for (const status of ['running', 'failed'])
    assert.equal(callProduct({ ...call, tool: { ...call.tool, status } }), null);
});

test('CSV quotes what needs it and keeps each stored number', () => {
  assert.equal(
    chartCsv({ x: 'day', labels: ['a,b', 'c'], series: [{ name: 'n "1"', values: [1, 2.5] }] }),
    'day,"n ""1"""\n"a,b",1\nc,2.5\n',
  );
});

test('a table cell keeps the saved precision: a tiny reading never reads as zero', () => {
  const exact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 17 });
  assert.equal(formatCell(0.000123), exact.format(0.000123));
  assert.equal(formatCell(41280), exact.format(41280));
  assert.equal(formatCell(1.23e-9), '1.23e-9');
  assert.equal(formatCell(1e21), '1e+21');
  assert.equal(formatCell(0), exact.format(0));
});
