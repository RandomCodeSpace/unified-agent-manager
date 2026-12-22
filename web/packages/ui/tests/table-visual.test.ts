import assert from 'node:assert/strict';
import test from 'node:test';
import { barColumns, cellStatus, magnitude, numeric, rowsBelow, statusColumns } from '../src/lib/table-visual.ts';

// A table as MarkdownTable builds it: column names and each row's cell text.
const table = (names, ...rows) => [names.map((name) => ({ name })), rows.map((values) => ({ values }))];
const bars = (names, ...rows) => barColumns(...table(names, ...rows));

test('numeric reads numbers as tables print them and leaves IDs, dates and units as text', () => {
  assert.equal(numeric('1,160.1'), 1160.1);
  assert.equal(numeric('$613.76'), 613.76);
  assert.equal(numeric('-3.5%'), -3.5);
  assert.equal(numeric('+0.5%'), 0.5);
  assert.equal(numeric(42), 42);
  for (const text of ['002', '2026-10-02', '12 ms', 'run-10', '', null]) assert.equal(numeric(text), null);
});

test('quantity columns get their largest value; label and zero columns get none', () => {
  assert.deepEqual(
    bars(
      ['package', 'requests', 'p95 ms', 'errors', 'retries'],
      ['router', '48,210', '182', '37', '0'],
      ['auth', '31,904', '41', '3', '0'],
      ['health', '864', '2', '0', '0'],
      ['search', '12,004', '96', '1', '0'],
    ),
    [null, 48210, 182, null, null],
  );
  // Empty cells are skipped, not counted as zero or as doubt.
  assert.deepEqual(bars(['a'], ['500'], [''], ['700'], ['200'], ['300']), [700]);
});

test('ID, port, pid, line, year, version and # headers stay plain', () => {
  const rows = [['4127'], ['4213'], ['4388'], ['4402']];
  for (const name of [
    'id',
    'ID',
    'user_id',
    'Ticket IDs',
    'port',
    'PID',
    'line',
    'year',
    'Version',
    '#',
    '# of runs',
  ]) {
    assert.deepEqual(bars([name], ...rows), [null], name);
  }
  // A word that merely contains those letters is a quantity.
  assert.deepEqual(bars(['valid'], ...rows), [4402]);
});

test('years, leading zeros, negatives, mixed units, 1..n row numbers and small counts stay plain', () => {
  assert.deepEqual(bars(['opened'], ['2024'], ['2025'], ['1999'], ['2001']), [null]);
  // One value outside 1900–2100 means these are not all years.
  assert.deepEqual(bars(['opened'], ['2024'], ['2025'], ['12,480'], ['2026']), [12480]);
  assert.deepEqual(bars(['code'], ['007'], ['120'], ['300'], ['450']), [null]);
  assert.deepEqual(bars(['delta'], ['400'], ['-300'], ['900'], ['100']), [null]);
  assert.deepEqual(bars(['share'], ['12%'], ['7'], ['30%'], ['5%']), [null]);
  assert.deepEqual(bars(['spend'], ['$12'], ['7'], ['$30'], ['$5']), [null]);
  assert.deepEqual(bars(['spend'], ['$12'], ['€7'], ['$30'], ['$5']), [null]);
  assert.deepEqual(bars(['share'], ['12%'], ['7%'], ['30%'], ['5%']), [30]);
  assert.deepEqual(bars(['spend'], ['$12'], ['$7'], ['$1,030'], ['$5']), [1030]);
  assert.deepEqual(bars(['n'], ['1'], ['2'], ['3'], ['4']), [null]);
  // Whole numbers of one or two digits are counts read as text; a third digit makes them a quantity.
  assert.deepEqual(bars(['rows'], ['3'], ['4'], ['3'], ['5']), [null]);
  assert.deepEqual(bars(['failed'], ['0'], ['1'], ['0'], ['12']), [null]);
  assert.deepEqual(bars(['rows'], ['3'], ['4'], ['3'], ['150']), [150]);
  assert.deepEqual(bars(['score'], ['3.5'], ['4'], ['3'], ['5']), [5]);
});

test('figures with one unit family get bars scaled within it; mixed families and unknown units stay plain', () => {
  assert.deepEqual(bars(['latency'], ['12 ms'], ['9 ms'], ['30 ms'], ['4 ms']), [0.03]);
  assert.deepEqual(bars(['p90'], ['41 s'], ['812 ms'], ['2.3 s'], ['1 s']), [41]);
  assert.deepEqual(bars(['tokens'], ['6.15B'], ['1.69B'], ['58.0M'], ['2.0M']), [6.15e9]);
  assert.deepEqual(bars(['size'], ['1.5 MB'], ['512 KB'], ['2 GB'], ['1 KB']), [2 * 1024 ** 3]);
  assert.deepEqual(bars(['mixed'], ['41 s'], ['2 GB'], ['3 ms'], ['1 s']), [null]);
  assert.deepEqual(bars(['dist'], ['3 km'], ['5 km'], ['9 km'], ['1 km']), [null]);
  assert.deepEqual(bars(['part'], ['12 ms'], ['9'], ['30 ms'], ['1 ms']), [null]);
  assert.equal(magnitude('812 ms'), 0.812);
  assert.equal(magnitude('1,024'), 1024);
  assert.equal(magnitude('v24'), null);
});

test('two measurements can be compared without mistaking a run number for a measure', () => {
  assert.deepEqual(bars(['Run', 'Total (seconds)'], ['184', '113'], ['185', '101']), [null, 113]);
  assert.deepEqual(bars(['Run'], ['184'], ['185'], ['186'], ['187']), [null]);
  assert.deepEqual(bars(['Time'], ['800 ms'], ['1 s']), [1]);
  assert.deepEqual(bars(['Latency'], ['3'], ['8']), [8]);
  assert.deepEqual(bars(['Cost', 'Share'], ['$7', '2%'], ['$9', '7%']), [9, 7]);
  assert.deepEqual(bars(['Time'], ['800 ms'], ['1 GB']), [null]);
  assert.deepEqual(bars(['Time'], ['8 s'], ['—']), [null]);
});

test('fewer than 4 unlabelled numbers, more than 500 rows or more than 12 columns get no bars', () => {
  assert.deepEqual(bars(['count'], ['500'], ['700'], ['900']), [null]);
  assert.deepEqual(bars(['count'], ['500'], [''], ['700'], ['900']), [null]);
  const many = Array.from({ length: 600 }, (_, i) => [String(((i * 7) % 600) + 3)]);
  assert.equal(bars(['count'], ...many), null);
  const capped = many.slice(0, 500);
  assert.deepEqual(bars(['count'], ...capped), [Math.max(...capped.map(([v]) => Number(v)))]);
  const wide = Array.from({ length: 13 }, (_, i) => `c${i}`);
  assert.equal(
    bars(
      wide,
      wide.map(() => '5'),
      wide.map(() => '6'),
      wide.map(() => '8'),
    ),
    null,
  );
});

test('status columns: every non-empty cell, two or more, is a status word or mark', () => {
  assert.deepEqual(
    statusColumns(
      ...table(['Suite', 'Result', 'Note'], ['web', 'pass', 'ok'], ['go', 'Failed', 'slow'], ['lint', '', '']),
    ),
    [false, true, false],
  );
  assert.deepEqual(statusColumns(...table(['Check'], ['✅'], ['❌'], ['⚠️'])), [true]);
  assert.deepEqual(statusColumns(...table(['Breaking?'], ['yes'], ['no'])), [false]);
  assert.deepEqual(statusColumns(...table(['Result'], ['pass'])), [false]);
  assert.deepEqual(['pass', ' FAILED ', '✓', '⚠️', 'skipped', 'maybe'].map(cellStatus), [
    'ok',
    'fail',
    'ok',
    'warn',
    'skip',
    null,
  ]);
});

test('rowsBelow counts rows starting at or past the visible bottom, and none at the end or without overflow', () => {
  const tops = [0, 30, 60, 90, 120];
  assert.equal(rowsBelow({ scrollTop: 0, scrollHeight: 150, clientHeight: 90 }, 90, tops), 2);
  assert.equal(rowsBelow({ scrollTop: 0, scrollHeight: 150, clientHeight: 89 }, 89, tops), 2);
  // Scrolled to within a pixel of the end, or not overflowing at all.
  assert.equal(
    rowsBelow(
      { scrollTop: 59.5, scrollHeight: 150, clientHeight: 90 },
      90,
      tops.map((top) => top - 59.5),
    ),
    0,
  );
  assert.equal(rowsBelow({ scrollTop: 0, scrollHeight: 90, clientHeight: 90 }, 90, tops), 0);
});

test('compact dates, label headers and overflowing quantities remain unmarked', () => {
  for (const name of ['orderId', 'ZIP code', 'SKU', 'Event date', 'Timestamp']) {
    assert.deepEqual(bars([name], [1234], [1236], [1237], [1238]), [null]);
  }
  assert.deepEqual(bars(['Opened'], [20261201], [20261215], [20261217], [20261221]), [null]);
  assert.deepEqual(bars(['Time'], ['2 s'], ['5 s'], ['1 s'], ['9'.repeat(400) + ' h']), [null]);
  assert.equal(cellStatus('constructor'), null);
});

test('known series can compare small values without turning category codes or negative numbers into bars', () => {
  const columns = [
    { name: 'Stage', category: true },
    { name: 'Duration', measure: true },
    { name: 'Delta', measure: true },
  ];
  const rows = [
    [824, 8, 2],
    [856, 29, 1],
    [812, 64, -3],
    [830, null, 2],
  ].map((values) => ({ values }));
  assert.deepEqual(barColumns(columns, rows), [null, 64, null]);
});
