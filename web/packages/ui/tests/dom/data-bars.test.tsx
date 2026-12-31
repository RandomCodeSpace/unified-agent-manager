import { render, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Markdown } from '../../src/components/common';
import * as visual from '../../src/lib/table-visual';
import { columnButton, ready, resize, stubResize } from './table';

stubResize();

vi.mock('../../src/lib/table-visual', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/lib/table-visual')>();
  return { ...original, barColumns: vi.fn(original.barColumns) };
});

const source =
  '| package | year | requests |\n|---|---:|---:|\n| router | 2024 | 48,210 |\n| auth | 2025 | 31,904 |\n| search | 2025 | 0 |\n| health | 2026 | 864 |';
/** Each body row's cells as [text, width of the bar's filled part or null]. A bar is a track and its filled part. */
const cells = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      [...row.children].map((cell) => [
        cell.textContent,
        cell.querySelector('rect:last-of-type')?.getAttribute('width') ?? null,
      ]),
    );

test('a numeric column draws one bar for each nonzero number; a year column and a zero do not', async () => {
  const view = render(<Markdown text={source} />);
  await ready();
  expect(cells(view.getByRole('table'))).toEqual([
    [
      ['router', null],
      ['2024', null],
      ['48,210', '100%'],
    ],
    [
      ['auth', null],
      ['2025', null],
      ['31,904', '66.2%'],
    ],
    [
      ['search', null],
      ['2025', null],
      ['0', '0%'],
    ],
    [
      ['health', null],
      ['2026', null],
      ['864', '1.8%'],
    ],
  ]);
  // The bar is decoration: the right-aligned column's bar grows from the left, and the number is read as text.
  const rect = view.getByRole('table').querySelector('rect:last-of-type')!;
  const svg = rect.closest('svg')!;
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  expect(rect.getAttribute('x')).toBe('0%');
  // The exact value remains in the same cell as its decorative mark.
  expect(svg.previousSibling?.textContent).toBe('48,210');
  expect(view.getByRole('cell', { name: '48,210' })).toBeTruthy();
});

test("a detector that throws leaves today's plain table", async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(visual.barColumns).mockImplementation(() => {
    throw new Error('bad detector');
  });
  try {
    const view = render(<Markdown text={source} />);
    await ready();
    const table = view.getByRole('table');
    expect(visual.barColumns).toHaveBeenCalled();
    expect(table.querySelector('rect')).toBeNull();
    expect(cells(table).map((row) => row.map(([text]) => text))).toEqual([
      ['router', '2024', '48,210'],
      ['auth', '2025', '31,904'],
      ['search', '2025', '0'],
      ['health', '2026', '864'],
    ]);
    expect(view.getByRole('button', { name: columnButton('requests') })).toBeTruthy();
  } finally {
    vi.mocked(visual.barColumns).mockReset();
    quiet.mockRestore();
  }
});

test('a two-run comparison draws bars beside durations and matches pipeline status marks', async () => {
  const text = '| Run | Result | Total (seconds) |\n|---:|---|---:|\n|184|PASSED|113|\n|185|FAILED|101|';
  const view = render(<Markdown text={text} />);
  await ready();
  expect(cells(view.getByRole('table'))).toEqual([
    [
      ['184', null],
      ['PASSED', null],
      ['113', '100%'],
    ],
    [
      ['185', null],
      ['FAILED', null],
      ['101', '89.4%'],
    ],
  ]);
  // Each word has an icon in its tone.
  expect(view.getByRole('cell', { name: 'PASSED' }).querySelector('[data-tone="success"] > .nd-icon')).toBeTruthy();
  expect(view.getByRole('cell', { name: 'FAILED' }).querySelector('[data-tone="danger"] > .nd-icon')).toBeTruthy();
});

test('a short comparison keeps the scroll place and the focus through settlement', async () => {
  const text =
    '| Stage | Time | Share |\n|---|---|---|\n| Install | 8 s | 7% |\n| Build | 29 s | 26% |\n| Test | 64 s | 57% |\n| Publish | 12 s | 11% |';
  const view = render(<Markdown text={text} streaming />);
  const box = () => view.getByRole('table').parentElement!;
  const streamed = box();
  vi.spyOn(streamed, 'scrollWidth', 'get').mockReturnValue(900);
  resize();
  streamed.focus();
  expect(document.activeElement).toBe(streamed);
  streamed.scrollLeft = 30;
  view.rerender(<Markdown text={text} />);
  await ready();
  expect(document.activeElement).toBe(box());
  expect(box().scrollLeft).toBe(30);
  const table = view.getByRole('table');
  expect(table.querySelectorAll('[data-bar] rect:last-of-type')).toHaveLength(4);
  // A short table has one comparison to read: only the first measure has bars.
  expect(table.querySelectorAll('svg[aria-hidden="true"] > rect:last-of-type')).toHaveLength(4);
  expect(cells(table).map((row) => row[1][1])).toEqual(['12.5%', '45.3%', '100%', '18.8%']);
});

test('zero, missing and skipped stay distinct, and a linked status stays a link', async () => {
  const text =
    '| Time | Result |\n|---|---|\n| 0 s | [Passed](https://example.test) |\n| — | Skipped |\n| 40 ms | Passed |\n| 1 s | Failed |\n| 2 s | Passed |';
  const view = render(<Markdown text={text} />);
  await ready();
  expect(view.getByRole('link', { name: 'Passed' })).toBeTruthy();
  expect(view.getByText('Skipped')).toBeTruthy();
  expect(cells(view.getByRole('table')).map((row) => row[0])).toEqual([
    ['0 s', '0%'],
    ['—', null],
    ['40 ms', '2%'],
    ['1 s', '50%'],
    ['2 s', '100%'],
  ]);
});
