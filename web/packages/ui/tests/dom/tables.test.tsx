import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { Markdown } from '../../src/components/common';
import { renderText as render } from './render';
import { ascending, choose, columnButton, descending, open, ready, resize, stubResize } from './table';

stubResize();

const source =
  '| File | Count | Status |\n| --- | ---: | --- |\n| [ten](https://example.test/ten) | 10 | Ready |\n| `two` | 2 | Ready |\n| zero | 0 | Pending |';
const names = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.firstElementChild?.textContent);
test.each([false, true])(
  'Markdown preserves native table semantics and keyboard scrolling (streaming: %s)',
  async (streaming) => {
    const user = userEvent.setup();
    const value = 'very-long-value'.repeat(20);
    render(
      <Markdown text={`| Name | Value |\n| --- | ---: |\n| original path | ${value} |\n`} streaming={streaming} />,
    );
    if (!streaming) await ready();
    const table = screen.getByRole('table', { name: 'Table: Name, Value' });
    const box = table.parentElement!;
    // A table that fits is no tab stop; a wider one scrolls sideways in its own box, which the keyboard reaches.
    expect(box.hasAttribute('tabindex')).toBe(false);
    vi.spyOn(box, 'scrollWidth', 'get').mockReturnValue(900);
    resize();
    expect(box.tabIndex).toBe(0);
    if (streaming) {
      await user.tab();
      expect(document.activeElement).toBe(box);
    }
    expect(table.tagName).toBe('TABLE');
    expect(table.getAttribute('role')).toBeNull();
    expect(table.style.display).not.toBe('block');
    expect(table.querySelectorAll(':scope > thead > tr')).toHaveLength(1);
    expect(table.querySelectorAll(':scope > tbody > tr')).toHaveLength(1);
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((header) => header.tagName)).toEqual(['TH', 'TH']);
    expect(headers.map((header) => header.textContent)).toEqual(['Name', 'Value']);
    // Streaming, the column's own alignment; whole, the table's.
    expect(streaming ? headers[1].style.textAlign : headers[1].dataset.align).toBe(streaming ? 'right' : 'end');
    const cells = [...table.querySelector('tbody tr')!.children];
    // The first cell of a sortable table names its row.
    expect(cells.map((cell) => cell.tagName)).toEqual([streaming ? 'TD' : 'TH', 'TD']);
    expect(cells.map((cell) => cell.textContent)).toEqual(['original path', value]);
  },
);

test('Markdown tables sort numbers, keep formatted cells and return to source order', async () => {
  const user = userEvent.setup();
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    render(<Markdown text={source} />);
    await ready();
    await choose(user, 'Count', ascending);
    expect(names()).toEqual(['zero', 'two', 'ten']);
    expect(screen.getByRole('columnheader', { name: /Count/ }).getAttribute('aria-sort')).toBe('ascending');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByText('two').tagName).toBe('CODE');
    expect(screen.getByRole('link', { name: 'ten' }).getAttribute('href')).toBe('https://example.test/ten');
    await choose(user, 'Count', descending);
    expect(names()).toEqual(['ten', 'two', 'zero']);
    await choose(user, 'Count', 'Original order');
    expect(names()).toEqual(['ten', 'two', 'zero']);
    expect(screen.getByRole('columnheader', { name: /Count/ }).getAttribute('aria-sort')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('column filters combine locally, show empty results and clear without changing the source', async () => {
  const user = userEvent.setup();
  render(<Markdown text={source} />);
  await ready();
  expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  // A column of a few repeated words is a list to tick.
  await open(user, 'Status');
  await user.click(screen.getByRole('menuitemcheckbox', { name: /^Ready/ }));
  await user.keyboard('{Escape}');
  expect(names()).toEqual(['ten', 'two']);
  expect(screen.getByText('2 of 3 rows', { selector: 'span' })).toBeTruthy();
  await open(user, 'File');
  await user.type(screen.getByRole('textbox', { name: 'Contains' }), 'two');
  expect(names()).toEqual(['two']);
  await user.type(screen.getByRole('textbox', { name: 'Contains' }), ' absent');
  expect(screen.getByText('No row matches.')).toBeTruthy();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(names()).toEqual(['ten', 'two', 'zero']);
});

test('a streaming table keeps its plain rows and gains controls only when complete', async () => {
  // A row shows when its line is complete.
  const view = render(<Markdown text={`${source}\n`} streaming />);
  expect(screen.getAllByRole('row')).toHaveLength(4);
  expect(screen.queryByRole('button', { name: columnButton('Count') })).toBeNull();
  view.rerender(<Markdown text={source} />);
  expect(await screen.findByRole('button', { name: columnButton('Count') })).toBeTruthy();
});

test('text identifiers keep their leading zeros and a table filter leaves its neighbor alone', async () => {
  const user = userEvent.setup();
  render(
    <Markdown text={'| ID |\n| --- |\n| 10 |\n| 002 |\n| 2 |\n\nAnother table:\n\n| Name |\n| --- |\n| unchanged |'} />,
  );
  await ready();
  const [first, second] = screen.getAllByRole('table');
  await choose(user, 'ID', ascending, within(first));
  // Text with leading zeros stays text, in natural order.
  expect(
    within(first)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.textContent),
  ).toEqual(['002', '2', '10']);
  await open(user, 'ID', within(first));
  await user.type(screen.getByRole('textbox', { name: 'Contains' }), '002');
  expect(
    within(first)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.textContent),
  ).toEqual(['002']);
  expect(within(second).getByRole('rowheader', { name: 'unchanged' })).toBeTruthy();
});

test('large completed tables bound their DOM rows while filtering and sorting all data', async () => {
  const user = userEvent.setup();
  const text =
    '| Entry | Count |\n| --- | --- |\n' +
    Array.from({ length: 1000 }, (_, i) => `| row-${i} | ${1000 - i} |`).join('\n');
  render(<Markdown text={text} />);
  await ready();
  expect(screen.getAllByRole('row')).toHaveLength(51);
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(names()[0]).toBe('row-50');
  await choose(user, 'Count', ascending);
  expect(names()[0]).toBe('row-999');
  await open(user, 'Entry');
  await user.type(screen.getByRole('textbox', { name: 'Contains' }), 'row-998');
  expect(names()).toEqual(['row-998']);
});

test('Next page and Previous page open the new page at its first row, not at the old scroll offset', async () => {
  const user = userEvent.setup();
  const rows = Array.from({ length: 150 }, (_, i) => `| row ${i + 1} | ${i} |`).join('\n');
  render(<Markdown text={`| Name | Count |\n| --- | ---: |\n${rows}`} />);
  await ready();
  const box = screen.getByRole('table', { name: 'Table: Name, Count' }).parentElement!;
  const pages = screen.getByRole('navigation', { name: 'Pages' });
  box.scrollTop = 2315;
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(pages.textContent).toBe('51–100 of 150');
  expect(box.scrollTop).toBe(0);
  box.scrollTop = 915;
  await user.click(screen.getByRole('button', { name: 'Previous page' }));
  expect(pages.textContent).toBe('1–50 of 150');
  expect(box.scrollTop).toBe(0);
});

test('formatted numbers sort by value; dates and IDs stay text in natural order', async () => {
  const user = userEvent.setup();
  render(
    <Markdown
      text={
        '| Model | Spend | Share | Day | Run |\n| --- | ---: | ---: | --- | --- |\n| a | 1,160.1 | 12% | 2026-10-02 | run-10 |\n| b | 111.2 | -3.5% | 2026-09-30 | run-9 |\n| c | 0 | 100% | 2026-10-01 | run-100 |\n| d | 63.9 | +0.5% | 2026-09-28 | run-1 |\n| e | 613.76 | 7% | 2026-09-29 | run-2 |\n| f | 1,293.0 | 0% | 2026-10-03 | run-20 |'
      }
    />,
  );
  await ready();
  const column = (index: number) =>
    within(screen.getByRole('table'))
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.children[index].textContent);
  await choose(user, 'Spend', ascending);
  expect(column(1)).toEqual(['0', '63.9', '111.2', '613.76', '1,160.1', '1,293.0']);
  await choose(user, 'Share', descending);
  expect(column(2)).toEqual(['100%', '12%', '7%', '+0.5%', '0%', '-3.5%']);
  await choose(user, 'Day', ascending);
  expect(column(3)).toEqual(['2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03']);
  await choose(user, 'Run', ascending);
  expect(column(4)).toEqual(['run-1', 'run-2', 'run-9', 'run-10', 'run-20', 'run-100']);
});

test('numbers sort by value where only some cells have a currency sign', async () => {
  const user = userEvent.setup();
  render(<Markdown text={'| Spend |\n| --- |\n| 1,160.1 |\n| 63.9 |\n| $613.76 |'} />);
  await ready();
  await choose(user, 'Spend', ascending);
  expect(names()).toEqual(['63.9', '$613.76', '1,160.1']);
});

test('a table is named by the heading above it, and its header controls are one tab stop', async () => {
  const user = userEvent.setup();
  render(
    <>
      <Markdown
        text={
          '**copilot**\n\n| Date | Tokens (M) |\n| --- | ---: |\n| Sep 14 | 0 |\n\n| Tool | Tokens |\n| --- | ---: |\n| codex | 1 |'
        }
      />
      <button>After</button>
    </>,
  );
  await ready();
  const named = screen.getByRole('table', { name: 'Table: copilot' });
  const next = screen.getByRole('table', { name: 'Table: Tool, Tokens' });
  const date = within(named).getByRole('button', { name: columnButton('Date') });
  const tokens = within(named).getByRole('button', { name: columnButton('Tokens (M)') });
  expect([date.tabIndex, tokens.tabIndex]).toEqual([0, -1]);
  date.focus();
  await user.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(tokens);
  expect([date.tabIndex, tokens.tabIndex]).toEqual([-1, 0]);
  await user.keyboard('{Home}');
  expect(document.activeElement).toBe(date);
  await user.tab();
  // The next stop is the other table's first control, not this table's second one.
  expect(document.activeElement).toBe(within(next).getByRole('button', { name: columnButton('Tool') }));
});

test("a column's sort control stays marked while its column holds a sort", async () => {
  const user = userEvent.setup();
  render(<Markdown text={source} />);
  await ready();
  // Nodaic shows an unmarked control only on the head's hover or focus and on a touch screen.
  const marked = (column: string) =>
    screen.getByRole('button', { name: columnButton(column) }).hasAttribute('data-active');
  expect(['File', 'Count', 'Status'].map(marked)).toEqual([false, false, false]);
  await choose(user, 'Count', ascending);
  await user.keyboard('{Escape}');
  expect(['File', 'Count', 'Status'].map(marked)).toEqual([false, true, false]);
});

test('an overflowing table pins a bar naming the rows below its visible bottom, which scrolls to the end and back', async () => {
  const user = userEvent.setup();
  // happy-dom has no layout: the box shows 300px of a 420px table whose rows are 30px apart, below a 30px header. Its
  // bar covers the last 28px.
  let scrollTop = 0;
  const geometry: Record<string, PropertyDescriptor> = {
    scrollHeight: {
      get() {
        return this.querySelector(':scope > table') ? 360 : 0;
      },
    },
    clientHeight: {
      get() {
        return this.querySelector(':scope > table') ? 300 : 0;
      },
    },
    scrollTop: {
      get() {
        return this.querySelector(':scope > table') ? scrollTop : 0;
      },
    },
  };
  const saved = Object.keys(geometry).map(
    (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const,
  );
  for (const [key, descriptor] of Object.entries(geometry))
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, ...descriptor });
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const index =
      this.tagName === 'TR' && this.parentElement?.tagName === 'TBODY'
        ? [...this.parentElement.children].indexOf(this)
        : -1;
    return { top: (index + 1) * 30 - scrollTop, bottom: index < 0 ? 328 : (index + 2) * 30 - scrollTop } as DOMRect;
  });
  const scrollTo = vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(() => {});
  try {
    const rows = Array.from({ length: 13 }, (_, index) => `| row ${index + 1} | ${index} |`).join('\n');
    const bars = () => screen.queryAllByRole('button', { name: /more rows?\b/ });
    const { unmount } = render(<Markdown text={`| Name | Count |\n| --- | ---: |\n${rows}`} />);
    await ready();
    const box = screen.getByRole('table', { name: 'Table: Name, Count' }).parentElement!;
    resize();
    // Rows 10 to 13 end below the visible part. A table of 12 rows or fewer is no scrolling box and has no bar.
    const bar = await screen.findByRole('button', { name: /^4 more rows · 13 total/ });
    await user.click(bar);
    expect(scrollTo).toHaveBeenCalledWith({ top: 360 });
    scrollTop = 60;
    box.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(bars()).toHaveLength(0));
    // At the end it keeps its place and the focus, and goes back.
    expect(screen.getByRole('button', { name: /Go to the first row$/ })).toBe(bar);
    expect(document.activeElement).toBe(bar);
    await user.click(bar);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0 });
    unmount();
    // A table that fits has no bar.
    scrollTop = 0;
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return this.querySelector(':scope > table') ? 300 : 0;
      },
    });
    const fits = render(<Markdown text={`| Name | Count |\n| --- | ---: |\n${rows}`} />);
    resize();
    expect(bars()).toHaveLength(0);
    fits.unmount();
    // Paged, the bar counts the rows on this page, not the table's total: rows 10 to 50 of the first page are below.
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return this.querySelector(':scope > table') ? 360 : 0;
      },
    });
    const many = Array.from({ length: 150 }, (_, index) => `| row ${index + 1} | ${index} |`).join('\n');
    render(<Markdown text={`| Name | Count |\n| --- | ---: |\n${many}`} />);
    resize();
    expect(await screen.findByRole('button', { name: /^41 more on this page/ })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Pages' }).textContent).toBe('1–50 of 150');
  } finally {
    vi.unstubAllGlobals();
    rect.mockRestore();
    scrollTo.mockRestore();
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
});

test('a table reads no layout while it mounts: the browser tells its size later', async () => {
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect');
  const width = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get');
  try {
    const rows = Array.from({ length: 30 }, (_, index) => `| row ${index + 1} | ${index} |`).join('\n');
    render(<Markdown text={`| Name | Count |\n| --- | ---: |\n${rows}`} />);
    await ready();
    expect(rect).not.toHaveBeenCalled();
    expect(width).not.toHaveBeenCalled();
    resize();
    expect(width).toHaveBeenCalled();
  } finally {
    rect.mockRestore();
    width.mockRestore();
  }
});

test('a column of sentences is marked to keep its width on a phone, and a short figure stays on its line', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => `| ${i} | the step that ran ${i} |`).join('\n');
  render(<Markdown text={`| Step | Note |\n| --- | --- |\n${rows}`} />);
  await ready();
  const table = screen.getByRole('table', { name: 'Table: Step, Note' });
  // Nodaic's marks: its styles give a long column 16 characters on a phone and keep a short figure whole.
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((th) => th.hasAttribute('data-nd-long')),
  ).toEqual([false, true]);
  const cells = [...table.querySelector('tbody tr')!.children];
  expect(cells.map((cell) => cell.hasAttribute('data-nd-line'))).toEqual([true, false]);
});

test('a column of figures left unaligned is right-aligned; text and an alignment the author chose stay', async () => {
  render(
    <Markdown
      text={
        '| Name | Tests | Time | Note | Count |\n| --- | --- | --- | --- | :--- |\n| a | 412 | 48 s | 12 files | 7 |\n| b | 1,880 | 3 s | | 9 |'
      }
    />,
  );
  await ready();
  const table = screen.getByRole('table');
  const aligned = (cell: Element) => (cell as HTMLElement).dataset.align ?? 'start';
  expect(within(table).getAllByRole('columnheader').map(aligned)).toEqual(['start', 'end', 'end', 'start', 'start']);
  expect([...table.querySelector('tbody tr')!.children].map(aligned)).toEqual([
    'start',
    'end',
    'end',
    'start',
    'start',
  ]);
});

test('rows group under each value of a column, fold, keep the sort inside a group and ungroup', async () => {
  const user = userEvent.setup();
  render(
    <Markdown
      text={
        '| Package | Area | Tests |\n| --- | --- | --- |\n| web | ui | 30 |\n| store | core | 5 |\n| chart | ui | 12 |\n| queue | core | 40 |\n| docs |  | 1 |'
      }
    />,
  );
  await ready();
  const table = screen.getByRole('table');
  const groups = () =>
    within(table)
      .queryAllByRole('button', { expanded: true })
      .filter((b) => b.closest('tbody'));
  const lines = () =>
    within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.firstElementChild?.textContent);
  // A column where every row differs has nothing to group.
  await open(user, 'Package');
  expect(screen.queryByRole('menuitem', { name: 'Group by this column' })).toBeNull();
  await user.keyboard('{Escape}');
  await choose(user, 'Area', 'Group by this column');
  // Groups come in the order their value first appears; a row without a value has a group of its own.
  expect(groups().map((head) => head.textContent)).toEqual(['ui2', 'core2', 'No value1']);
  expect(lines()).toEqual(['ui2', 'web', 'chart', 'core2', 'store', 'queue', 'No value1', 'docs']);
  expect(screen.getByRole('status').textContent).toBe('5 rows. Grouped by Area');
  expect(screen.getByRole('button', { name: columnButton('Area') }).hasAttribute('data-active')).toBe(true);
  // A sort orders the rows inside each group, and the groups by their first row.
  await choose(user, 'Tests', descending);
  expect(lines()).toEqual(['core2', 'queue', 'store', 'ui2', 'web', 'chart', 'No value1', 'docs']);
  // Folding a group hides its rows and keeps its head and count.
  const core = within(table).getByRole('button', { name: /^core/ });
  expect(core.getAttribute('aria-expanded')).toBe('true');
  await user.click(core);
  expect(core.getAttribute('aria-expanded')).toBe('false');
  expect(lines()).toEqual(['core2', 'ui2', 'web', 'chart', 'No value1', 'docs']);
  await choose(user, 'Area', 'Fold all');
  expect(lines()).toEqual(['core2', 'ui2', 'No value1']);
  await choose(user, 'Area', 'Unfold all');
  expect(lines()).toHaveLength(8);
  // A filter narrows the groups with the rows.
  await open(user, 'Package');
  await user.type(screen.getByRole('textbox', { name: 'Contains' }), 'o');
  await user.keyboard('{Escape}');
  expect(lines()).toEqual(['core1', 'store', 'No value1', 'docs']);
  expect(screen.getByRole('status').textContent).toBe('2 of 5 rows. Sorted by Tests, descending. Grouped by Area');
  await user.click(screen.getByRole('button', { name: 'Clear filters' }));
  await choose(user, 'Area', 'Ungroup');
  expect(groups()).toHaveLength(0);
  expect(lines()).toEqual(['queue', 'web', 'chart', 'store', 'docs']);
});

test('group headers can push the last rows of a full page onto a second page', async () => {
  const user = userEvent.setup();
  const rows = Array.from({ length: 100 }, (_, i) => `| item ${i} | ${i < 50 ? 'first' : 'second'} |`).join('\n');
  render(<Markdown text={`| Name | Group |\n| --- | --- |\n${rows}`} />);
  await ready();
  await choose(user, 'Group', 'Group by this column');
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(names()).toEqual(['second50', 'item 98', 'item 99']);
});

test('a long grouped table pages by line, and a group that runs on repeats its head', async () => {
  const user = userEvent.setup();
  const rows = Array.from({ length: 150 }, (_, i) => `| item ${i} | ${i < 120 ? 'first' : 'second'} |`).join('\n');
  render(<Markdown text={`| Name | Group |\n| --- | --- |\n${rows}`} />);
  await ready();
  await choose(user, 'Group', 'Group by this column');
  expect(screen.getByRole('navigation', { name: 'Pages' }).textContent).toBe('Page 1 of 4');
  expect(names().slice(0, 2)).toEqual(['first120', 'item 0']);
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  // The second page opens inside the first group, under its head again.
  expect(names().slice(0, 2)).toEqual(['first120', 'item 49']);
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(names()).toContain('second30');
});

test('a column of plain-text paths gets a break point after each separator, which copies as the path; other columns do not', async () => {
  const path = 'review-1201/inventory/reconciliation/report.md';
  render(
    <Markdown
      text={`| File | Note | Added |\n| --- | --- | --- |\n| ${path} | kept as is | +42 |\n| \`src/inventory.py\` | moved | 3 |`}
    />,
  );
  await ready();
  const table = screen.getByRole('table', { name: 'Table: File, Note, Added' });
  const cells = [...table.querySelector('tbody tr')!.children];
  expect(cells.map((td) => td.querySelectorAll('.nd-break, .path-break').length)).toEqual([3, 0, 0]);
  expect(cells[0].textContent).toBe(path);
  expect([...cells[0].querySelectorAll('.nd-break')].map((point) => point.previousSibling?.textContent)).toEqual([
    'review-1201/',
    'inventory/',
    'reconciliation/',
  ]);
  // A path in code keeps its own break points, once.
  const code = table.querySelector('tbody tr:last-child')!.firstElementChild;
  expect(code?.querySelectorAll('.path-break')).toHaveLength(0);
});
