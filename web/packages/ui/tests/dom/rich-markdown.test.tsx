import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { Markdown } from '../../src/components/common';
import { withMouse } from './render';
import { ready } from './table';

test('a GitHub alert renders as a titled callout without its marker', () => {
  const { container } = render(<Markdown text={'> [!WARNING]\n> The cache is stale.'} />);
  const note = screen.getByRole('note');
  expect(note.dataset.callout).toBe('warning');
  expect(note.textContent?.replace(/\s+/g, ' ').trim()).toBe('Warning The cache is stale.');
  expect(container.querySelector('blockquote')).toBeNull();
});

test('a plain quote and an unknown alert kind stay quotes', () => {
  const { container } = render(<Markdown text={'> just a quote\n\n> [!DANGER] nope'} />);
  expect(screen.queryByRole('note')).toBeNull();
  expect(container.querySelectorAll('blockquote')).toHaveLength(2);
  expect(container.textContent).toContain('[!DANGER] nope');
});

test('a list of bold labels becomes a label/value grid; short figures with units stay a grid, no tiles', () => {
  const { container } = render(
    <Markdown
      text={
        '- **Branch:** `main`\n- **Status**: green, see [CI](https://example.test)\n\nNext\n\n- **Size:** 742 KB\n- **Coverage:** 81%\n- **Time:** 1.2 s'
      }
    />,
  );
  const [facts, tiles] = container.querySelectorAll('dl');
  expect([...facts.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Branch', 'Status']);
  expect([...facts.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['main', 'green, see CI']);
  expect([...tiles.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['742 KB', '81%', '1.2 s']);
  expect(container.querySelector('ul')).toBeNull();
});

test('settings and ids stay a label/value grid: a figure without a unit is not a measurement', () => {
  const { container } = render(
    <Markdown text={'- **Port:** 8080\n- **Workers:** 4\n- **Timeout:** 30 s\n- **PR:** 1144'} />,
  );
  const grid = container.querySelector('dl')!;
  expect([...grid.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['8080', '4', '30 s', '1144']);
});

test('a list where one item lacks a bold label stays an ordinary list', () => {
  const { container } = render(<Markdown text={'- **Branch:** main\n- plain item'} />);
  expect(container.querySelector('dl')).toBeNull();
  expect(container.querySelectorAll('li')).toHaveLength(2);
});

test('a numbered list keeps the numbers the agent wrote', () => {
  const { container } = render(<Markdown text={'4. **Build** the binary\n5. **Deploy** it'} />);
  const list = container.querySelector('ol')!;
  expect(list.start).toBe(4);
  expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Build the binary', 'Deploy it']);
});

test('a Markdown checklist preserves its marks without a second progress tracker', () => {
  const { container } = render(<Markdown text={'- [x] write\n- [x] test\n- [ ] ship'} />);
  expect([...container.querySelectorAll('li')].map((li) => li.dataset.state)).toEqual(['done', 'done', 'pending']);
  expect(container.querySelector('input')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('rich blocks wait for a streaming block to finish', () => {
  const text = '> [!NOTE]\n> soon';
  const { rerender } = render(<Markdown text={text} streaming />);
  expect(screen.queryByRole('note')).toBeNull();
  rerender(<Markdown text={text} />);
  expect(screen.getByRole('note').dataset.callout).toBe('note');
});

test('label paragraphs in a row become one facts grid, also after streaming split the text', () => {
  const text =
    'Intro.\n\n**Contents:** a playground.\n\n**Git**: on `main`.\n\n**Risks:** the CSV header changed.\n\nAfter.';
  for (const streamed of [false, true]) {
    const { container, rerender, unmount } = render(<Markdown text={text} streaming={streamed} />);
    if (streamed) rerender(<Markdown text={text} />);
    const grids = container.querySelectorAll('dl');
    expect(grids).toHaveLength(1);
    expect([...grids[0].querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Contents', 'Git', 'Risks']);
    expect(grids[0].querySelectorAll('dd')[1].textContent).toBe('on main.');
    expect([...container.querySelectorAll('[data-markdown] > p, [data-markdown] p')].map((p) => p.textContent)).toEqual(
      ['Intro.', 'After.'],
    );
    unmount();
  }
});

test('one label paragraph, or one without a value, stays a paragraph', () => {
  const { container } = render(<Markdown text={'**Note:** only one.\n\n**Already done:**\n\n- a'} />);
  expect(container.querySelector('dl')).toBeNull();
});

test('one paragraph of label lines becomes facts; short figures with units stay a grid', () => {
  const { container } = render(
    <Markdown text={'**Bundle:** 5 MB\n**Cold load:** 2 s\n**Coverage:** 62%\n\nThen **Branch:** main\nand more.'} />,
  );
  const grids = container.querySelectorAll('dl');
  expect(grids).toHaveLength(1);
  expect([...grids[0].querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['5 MB', '2 s', '62%']);
  expect(container.textContent).toContain('Then Branch: main');
});

test('a question or blocker is a callout like the others: its options stay a list, nothing to answer in place', () => {
  const { container } = render(
    <Markdown
      text={
        '> [!QUESTION]\n> Which database should the cache use?\n>\n> - Postgres\n> - SQLite\n\n> [!BLOCKER]\n> No token for the registry.'
      }
    />,
  );
  expect(screen.getAllByRole('note').map((n) => n.dataset.callout)).toEqual(['question', 'blocker']);
  expect([...container.querySelectorAll('[data-callout="question"] li')].map((li) => li.textContent)).toEqual([
    'Postgres',
    'SQLite',
  ]);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

test('a list whose every item opens with ✅ ❌ ⚠️ is a status list in the order written, each mark a glyph, a count line from five rows', () => {
  const { container } = render(<Markdown text={'- ✅ Go tests\n- ❌ Sonar gate\n- ⚠️ Not tried live\n- ✔ ESLint'} />);
  const list = container.querySelector('ul[data-rich="status"]')!;
  expect([...list.querySelectorAll('li')].map((li) => [li.dataset.status, li.textContent])).toEqual([
    ['ok', 'Go tests, passed'],
    ['fail', 'Sonar gate, failed'],
    ['warn', 'Not tried live, warning'],
    ['ok', 'ESLint, passed'],
  ]);
  // Four rows read at a glance: no count line over them.
  expect(container.querySelector('[data-counts]')).toBeNull();
  const five = render(
    <Markdown text={'- ✅ Go tests\n- ❌ Sonar gate\n- ⚠️ Not tried live\n- ✔ ESLint\n- ✅ Vitest'} />,
  );
  expect(five.container.querySelector('[data-counts]')?.textContent).toBe('1 failed · 1 warning · 3 passed');
  // One plain item keeps the list as written.
  const { container: plain } = render(<Markdown text={'- ✅ done\n- plain'} />);
  expect(plain.querySelector('[data-rich="status"]')).toBeNull();
  expect(plain.textContent).toContain('✅ done');
});

test('a numbered list keeps its order: status marks and severity labels do not re-sort it', () => {
  const { container } = render(
    <Markdown text={'1. ✅ Backup\n2. ❌ Deploy\n\nNext:\n\n1. **Low:** typo\n2. **High:** token in the log'} />,
  );
  expect(container.querySelector('[data-rich="status"], [data-rich="severity"]')).toBeNull();
  const [status, severity] = [...container.querySelectorAll('ol')].map((ol) =>
    [...ol.querySelectorAll(':scope > li')].map((li) => li.textContent),
  );
  expect(status).toEqual(['✅ Backup', '❌ Deploy']);
  expect(severity).toEqual(['Low: typo', 'High: token in the log']);
});

test('a list of severity labels keeps the order written, with a count line from five rows, most severe first; the label leaves the text', () => {
  const { container } = render(
    <Markdown
      text={'- **Medium:** retry has no cap\n- **High:** token in the log\n- **Low**: typo\n- **P1:** race on close'}
    />,
  );
  const rows = [...container.querySelectorAll('ul[data-rich="severity"] > li')];
  expect(
    rows.map((li) => [
      li.dataset.severity,
      li.querySelector('.nd-list-mark')?.textContent,
      li.lastElementChild?.textContent,
    ]),
  ).toEqual([
    ['medium', 'Medium:', 'retry has no cap'],
    ['high', 'High:', 'token in the log'],
    ['low', 'Low:', 'typo'],
    ['high', 'P1:', 'race on close'],
  ]);
  expect(container.querySelector('[data-counts]')).toBeNull();
  expect(container.querySelector('dl')).toBeNull();
  const five = render(
    <Markdown
      text={
        '- **Medium:** retry has no cap\n- **High:** token in the log\n- **Low**: typo\n- **P1:** race on close\n- **Low:** spacing'
      }
    />,
  );
  expect(five.container.querySelector('[data-counts]')?.textContent).toBe('2 high · 1 medium · 2 low');
});

test('a bold lead that opens with the level then " — " or ": " is a severity row; the rest of the bold stays bold', () => {
  const { container } = render(
    <Markdown
      text={
        '- **Medium — Negative sale amounts** (`inventory.py:25`): `sell` accepts a negative amount.\n- **Low: Duplicate SKU overwrites** (`inventory.py:17`): `add` replaces an item.\n- **High:** token in the log'
      }
    />,
  );
  const rows = [...container.querySelectorAll('ul[data-rich="severity"] > li')];
  expect(
    rows.map((li) => [
      li.dataset.severity,
      li.querySelector('.nd-list-mark')?.textContent,
      li.lastElementChild?.querySelector('strong')?.textContent ?? '',
      li.lastElementChild?.textContent,
    ]),
  ).toEqual([
    [
      'medium',
      'Medium:',
      'Negative sale amounts',
      'Negative sale amounts (inventory.py:25): sell accepts a negative amount.',
    ],
    ['low', 'Low:', 'Duplicate SKU overwrites', 'Duplicate SKU overwrites (inventory.py:17): add replaces an item.'],
    ['high', 'High:', '', 'token in the log'],
  ]);
  // A level word that runs on into the words ("High availability", "Medium-sized") is not a level.
  const plain = render(<Markdown text={'- **High availability** for the API\n- **Medium-sized** files'} />).container;
  expect(plain.querySelector('[data-rich="severity"]')).toBeNull();
});

test('a table column headed Severity, Status or Result is toned by level or outcome; other columns and words stay plain', () => {
  const { container } = render(
    <Markdown
      text={
        '| Severity | Risk | Status |\n| --- | --- | --- |\n| High | `restock` accepts a negative amount | ✅ Fixed |\n| Medium | `add` overwrites a SKU | Failed |\n| Low | money uses float | open |\n\n| Area | Result |\n| --- | --- |\n| Go | Passed |\n| Web | High |'
      }
    />,
  );
  const tones = [...container.querySelectorAll('td span.font-semibold')].map((span) => [
    span.textContent,
    span.className,
  ]);
  expect(tones).toEqual([
    ['High', 'font-semibold text-error'],
    ['✅ Fixed', 'font-semibold text-success'],
    ['Medium', 'font-semibold text-warning'],
    ['Failed', 'font-semibold text-error'],
    ['Low', 'font-semibold text-muted'],
    ['Passed', 'font-semibold text-success'],
  ]);
});

test('a list of file paths is file rows; "(+a −d)" becomes counts and the words after the path a muted note', () => {
  const { container } = render(
    <Markdown
      text={
        '- `internal/web/turn_activity.go` (+4 −6)\n- `web/src/lib/todos.ts` (+18 -3): newest first\n- `DESIGN.md`\n- `server.go` — 1,764 lines\n- `tests/test_inventory.py` (+120 −0)\n- `cmd/server.go` (+3 −58) handler removed'
      }
    />,
  );
  const rows = [...container.querySelectorAll('ul[data-rich="files"] > li')];
  expect(rows).toHaveLength(6);
  // A zero side is not drawn.
  expect(rows.map((li) => li.querySelector('.nd-diff-count')?.textContent ?? '')).toEqual([
    '4 added, 6 removed+4−6',
    '18 added, 3 removed+18−3',
    '',
    '',
    '120 added+120',
    '3 added, 58 removed+3−58',
  ]);
  expect(rows.map((li) => li.querySelector('[data-note]')?.textContent ?? '')).toEqual([
    '',
    'newest first',
    '',
    '1,764 lines',
    '',
    'handler removed',
  ]);
  expect(rows[0].textContent).not.toContain('(+4');
  // The bar shows the share of each side; only a row with counts has one.
  expect(rows.map((li) => li.querySelectorAll('.nd-share-meter').length)).toEqual([1, 1, 0, 0, 1, 1]);
  const { container: other } = render(<Markdown text={'- `npm ci` first\n- `src/a.ts`'} />);
  expect(other.querySelector('[data-rich="files"]')).toBeNull();
});

test('a list of method or host names in code stays a bullet list, not file rows', () => {
  const { container } = render(
    <Markdown
      text={
        '- `Inventory.add` overwrites the count\n- `Inventory.remove` never checks\n\nHosts:\n\n- `api.example.com` returns 502\n- `cdn.example.com` is fine'
      }
    />,
  );
  expect(container.querySelector('[data-rich="files"]')).toBeNull();
  expect(container.querySelectorAll('ul > li')).toHaveLength(4);
});

test('a fact whose value reads "old → new" in figures of one unit shows the change and its signed delta; any other arrow stays as written', () => {
  const { container } = render(
    <Markdown
      text={
        '- **SDK:** v1.0.26 → v1.0.28\n- **Bundle:** 14.6 MB → 19.6 MB\n- **Cold load:** 1.9 s -> 1.4 s\n- **Owner:** the web team\n- **Data flow:** browser → server\n- **Fallback:** cache -> disk'
      }
    />,
  );
  const dds = [...container.querySelectorAll('dd')];
  expect(
    dds.map((dd) => [
      dd.querySelector('del')?.textContent ?? '',
      dd.querySelector('strong')?.textContent ?? '',
      dd.querySelector('[data-delta]')?.textContent ?? '',
    ]),
  ).toEqual([
    ['', '', ''],
    ['14.6 MB', '19.6 MB', '+5.0 MB'],
    ['1.9 s', '1.4 s', '−0.5 s'],
    ['', '', ''],
    ['', '', ''],
    ['', '', ''],
  ]);
  expect(dds.map((dd) => dd.textContent)).toEqual(
    expect.arrayContaining(['v1.0.26 → v1.0.28', 'the web team', 'browser → server', 'cache -> disk']),
  );
});

test('a shell fence written as a session is one block of commands with their output, each copying alone', async () => {
  const user = withMouse(userEvent.setup());
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(<Markdown text={'```sh\n$ make build\n$ go test ./internal/web/\nok  internal/web  65.9s\n```'} />);
  const [build, tests, ...more] = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(more).toEqual([]);
  expect([...build.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual(['make build']);
  expect([...tests.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual([
    'go test ./internal/web/',
    'ok  internal/web  65.9s',
  ]);
  await user.click(within(tests).getByRole('button', { name: /^Copy/ }));
  expect(writeText).toHaveBeenLastCalledWith('go test ./internal/web/');
  await user.click(within(build).getByRole('button', { name: /^Copy/ }));
  expect(writeText).toHaveBeenLastCalledWith('make build');
  const { container: plain } = render(<Markdown text={'```sh\nmake build\n```'} />);
  expect(plain.querySelector('pre')!.textContent).toBe('make build');
});

test('a table column of pass/fail words or marks shows toned labels: each word with a capital letter, and a bare mark gets its word', async () => {
  const { container } = render(
    <Markdown text={'| Suite | Result | Mark |\n|---|---|---|\n| web | pass | ✅ |\n| go | fail | ❌ |'} />,
  );
  await ready();
  const cells = [...container.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.children].slice(1).map((td) => [td.querySelector('svg, .nd-icon') ? 'glyph' : '', td.textContent]),
  );
  expect(cells).toEqual([
    [
      ['glyph', 'Pass'],
      ['glyph', 'Passed'],
    ],
    [
      ['glyph', 'Fail'],
      ['glyph', 'Failed'],
    ],
  ]);
});

test('a value with several changes stays as written; figures with a Unicode minus stay a grid', () => {
  const { container } = render(
    <Markdown
      text={
        '- **React:** 18.2.0 → 19.0.0, bundle 142 KB → 118 KB\n- **Vite:** 5.2.0 → 6.0.1\n\nStats:\n\n- **Coverage:** 74%\n- **Build time:** 38 s\n- **Bundle delta:** −45 KB'
      }
    />,
  );
  const [changes] = container.querySelectorAll('dl');
  const dds = [...changes.querySelectorAll('dd')];
  expect(dds[0].querySelector('del')).toBeNull();
  expect(dds[0].textContent).toBe('18.2.0 → 19.0.0, bundle 142 KB → 118 KB');
  expect(dds[1].querySelector('del')).toBeNull();
});

test('a dated list reads as written: no timeline rail, and a date is not a fact label', () => {
  const { container } = render(
    <Markdown
      text={
        '- **2026-10-05 — `6b37ea6`:** Seeded the playground repository.\n- **2026-11-30 — `11d11bd`:** Added the probe test.\n\nToday:\n\n- 06:58 — #708 merged\n- **07:04** — dev on `c2934028`'
      }
    />,
  );
  expect(container.querySelector('dl, time')).toBeNull();
  expect([...container.querySelectorAll('li > strong')].map((b) => b.textContent)).toEqual([
    '2026-10-05 — 6b37ea6:',
    '2026-11-30 — 11d11bd:',
    '07:04',
  ]);
  expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    '2026-10-05 — 6b37ea6: Seeded the playground repository.',
    '2026-11-30 — 11d11bd: Added the probe test.',
    '06:58 — #708 merged',
    '07:04 — dev on c2934028',
  ]);
});

test('pasted command output keeps its lines; prose keeps Markdown, a single newline is a space', () => {
  const { container } = render(
    <Markdown
      text={
        '6e04270c4 feat(displaytext): add truncation\n51d512198 test(web): find first threads (#1144)\n0fb4a8163 feat(web): add project icons (#1143)'
      }
    />,
  );
  expect(container.querySelectorAll('p')).toHaveLength(1);
  expect(container.querySelectorAll('p > br')).toHaveLength(2);
  const { container: counts } = render(
    <Markdown text={'1764 internal/web/server.go\n1701 internal/web/messages_test.go'} />,
  );
  expect(counts.querySelectorAll('p > br')).toHaveLength(1);
  const { container: prose } = render(<Markdown text={'This sentence wraps\nonto the next line.'} />);
  expect(prose.querySelector('br')).toBeNull();
});

test('Pros and Cons lists stay as written, one after the other', () => {
  const { container } = render(
    <Markdown text={'Options:\n\n**Pros**\n- no new dependency\n- deterministic\n\n**Cons:**\n- needs exact titles'} />,
  );
  expect([...container.querySelectorAll('p > strong')].map((b) => b.textContent)).toEqual(['Pros', 'Cons:']);
  expect(container.querySelectorAll('ul')).toHaveLength(2);
});

test('a reply that opens with **Result:** sets its gist apart; the same label later, or as one of several label lines, does not', () => {
  const text = '**Result:** v0.21.12 is out and on dev.\n\nDetails follow.\n\n**Summary:** not the opening.';
  for (const streamed of [false, true]) {
    const { container, rerender, unmount } = render(<Markdown text={text} streaming={streamed} />);
    if (streamed) rerender(<Markdown text={text} />);
    const leads = container.querySelectorAll('[data-lead]');
    expect(leads).toHaveLength(1);
    expect([...leads[0].querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Result',
      'v0.21.12 is out and on dev.',
    ]);
    unmount();
  }
  const { container } = render(<Markdown text={'**Result:** green\n**Tests:** 742'} />);
  expect(container.querySelector('[data-lead]')).toBeNull();
  expect(container.querySelector('dl')).not.toBeNull();
});

test('a # title with three or more ## sections gets a section index; a click brings the section into view', async () => {
  // A reply taller than the window: a section starts out of view, so the index earns its place.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-markdown]') ? 2000 : 0;
  });
  const scrolled: string[] = [];
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
    scrolled.push(this.textContent ?? '');
  });
  const text =
    '**Result:** shipped.\n\n# Release `v0.21.12`\n\n## Changes\n\nA.\n\n```md\n## Not a section\n```\n\n## Verification\n\nB.\n\n## Open items\n\nC.';
  for (const streamed of [false, true]) {
    const { rerender, unmount } = render(<Markdown text={text} streaming={streamed} />);
    if (streamed) rerender(<Markdown text={text} />);
    const index = screen.getByRole('list', { name: 'Sections' });
    expect(index.closest('[data-outline]')?.querySelector('h1')?.textContent).toBe('Release v0.21.12');
    const buttons = within(index).getAllByRole('button');
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['01Changes', '02Verification', '03Open items']);
    await userEvent.click(buttons[1]);
    expect(scrolled.at(-1)).toBe('Verification');
    unmount();
  }
  // A heading is found by its number, whatever its words show as: a file's chip has the name alone, and a formula has no
  // text of its own. What the index does not count is not counted here either.
  const other =
    'Dashes\n---\n\n> ## Quoted\n\n## In `src/app.go`\n\nA.\n\n- ## Listed\n\n## Same\n\nB.\n\n## Same\n\nC.';
  const { container, unmount } = render(<Markdown text={other} />);
  expect(container.querySelectorAll('h2')).toHaveLength(6);
  for (const code of container.querySelectorAll('h2 code')) code.textContent = 'app.go';
  const sections = within(screen.getByRole('list', { name: 'Sections' })).getAllByRole('button');
  expect(sections.map((b) => b.textContent?.trim())).toEqual(['01In src/app.go', '02Same', '03Same']);
  await userEvent.click(sections[0]);
  expect(scrolled.at(-1)).toBe('In app.go');
  const last = [...container.querySelectorAll('h2')].at(-1)!;
  await userEvent.click(sections[2]);
  expect(last.hasAttribute('data-nd-flash')).toBe(true);
  unmount();
  for (const other of [
    '# Title\n\n## One\n\n## Two',
    '## One\n\n## Two',
    '## Intro\n\n# Title\n\n## One\n\n## Two\n\n## Three',
  ]) {
    const { container } = render(<Markdown text={other} />);
    expect(container.querySelector('[data-outline]')).toBeNull();
  }
  vi.restoreAllMocks();
});

test('three or more ## sections without a # title get the index at the reply top; a repeated name finds its own heading', async () => {
  // A reply taller than the window: a section starts out of view, so the index earns its place.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-markdown]') ? 2000 : 0;
  });
  const scrolled: HTMLElement[] = [];
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
    scrolled.push(this);
  });
  const { container } = render(<Markdown text={'Intro.\n\n## Checks\n\nA.\n\n## Notes\n\nB.\n\n## Checks\n\nC.'} />);
  const index = screen.getByRole('list', { name: 'Sections' });
  expect(container.querySelector('[data-markdown]')?.firstElementChild).toBe(index.closest('[data-outline]'));
  expect(container.querySelector('h1')).toBeNull();
  const buttons = within(index).getAllByRole('button');
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(['01Checks', '02Notes', '03Checks']);
  const headings = [...container.querySelectorAll('h2')];
  await userEvent.click(buttons[2]);
  expect(scrolled.at(-1)).toBe(headings[2]);
  await userEvent.click(buttons[0]);
  expect(scrolled.at(-1)).toBe(headings[0]);
  vi.restoreAllMocks();
});

test('a reply that fits its pane gets no index and its title stays a plain heading; an index click flashes the heading', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  let height = 300;
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-markdown]') ? height : 0;
  });
  const text = '# Diff\n\n## What changed\n\nA.\n\n## Why it matters\n\nB.\n\n## Next step\n\nC.';
  const short = render(<Markdown text={text} />);
  expect(screen.queryByRole('list', { name: 'Sections' })).toBeNull();
  expect(short.container.querySelector('[data-outline]')).toBeNull();
  expect(short.container.querySelector('h1')?.textContent).toBe('Diff');
  short.unmount();
  height = 2000;
  const { container } = render(<Markdown text={text} />);
  await userEvent.click(
    within(screen.getByRole('list', { name: 'Sections' })).getByRole('button', { name: /Why it matters/ }),
  );
  expect([...container.querySelectorAll('h2[data-nd-flash]')].map((h) => h.textContent)).toEqual(['Why it matters']);
  vi.restoreAllMocks();
});

test('a bold line alone over a list is a head only when it says what was or was not verified, without its colon', () => {
  const { container } = render(
    <Markdown
      text={
        '**Verified**\n- Go tests\n\n**Not verified:**\n- Windows\n\n**Next steps**\n- Release\n\n**Unverified:** ran nothing\n\n**Pros**\n- a\n\n**Cons**\n- b'
      }
    />,
  );
  expect(
    [...container.querySelectorAll('p[data-head]')].map((p) => [p.textContent, (p as HTMLElement).dataset.head ?? '']),
  ).toEqual([
    ['Verified', 'ok'],
    ['Not verified', 'warn'],
  ]);
  expect(container.querySelector('p[data-head] svg')).not.toBeNull();
  // Any other bold line stays as the author wrote it, colon and all.
  const plain = render(<Markdown text={'**Notes:**\n- one\n\n**Run the code:**\n- two'} />).container;
  expect(plain.querySelector('p[data-head]')).toBeNull();
  expect([...plain.querySelectorAll('p > strong')].map((b) => b.textContent)).toEqual(['Notes:', 'Run the code:']);
  expect(container.textContent).toContain('Unverified: ran nothing');
});

test('**Label** — value items are facts; a hyphen is not a separator', () => {
  const { container } = render(
    <Markdown
      text={
        '- **`add`** — Reject duplicate SKUs\n- **`remove`** – Keep the audit row\n\nThen\n\n- **a** - one\n- **b** - two'
      }
    />,
  );
  const grid = container.querySelector('dl')!;
  expect([...grid.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['add', 'remove']);
  expect([...grid.querySelectorAll('dd')].map((d) => d.textContent)).toEqual([
    'Reject duplicate SKUs',
    'Keep the audit row',
  ]);
  expect(container.querySelectorAll('dl')).toHaveLength(1);
});

test('paragraphs numbered **1.** **2.** in bold are steps, also after streaming split the text; a gap leaves them as written', () => {
  const text =
    '**1. `Inventory.value` — lines 34–36**\nSums floats.\n\n**2. `remove()` — line 52**\nDrops the audit row.\n\nAfter.';
  for (const streamed of [false, true]) {
    const { container, rerender, unmount } = render(<Markdown text={text} streaming={streamed} />);
    if (streamed) rerender(<Markdown text={text} />);
    const items = [...container.querySelectorAll('ol > li')] as HTMLElement[];
    expect(items.map((li) => li.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Inventory.value — lines 34–36 Sums floats.',
      'remove() — line 52 Drops the audit row.',
    ]);
    expect(container.querySelector('[data-markdown] > p:last-child')?.textContent).toBe('After.');
    unmount();
  }
  const { container } = render(<Markdown text={'**1. One**\n\n**3. Three**'} />);
  expect(container.querySelector('ol')).toBeNull();
});

test('a complete numbered list of bold leads is steps; one that starts later, or has no leads, or still arrives, stays as written', () => {
  const list = '1. **Split the audit.** One per survey.\n2. **Check the contrast.** Against WCAG AA.';
  const steps = (text: string, props: Partial<Parameters<typeof Markdown>[0]> = {}) => {
    const { container, unmount } = render(<Markdown text={text} {...props} />);
    const found = [...container.querySelectorAll('ol[data-rich="steps"] > li')].map((li) => li.textContent);
    expect(container.querySelectorAll('ol > li')).toHaveLength(2);
    unmount();
    return found;
  };
  const words = ['Split the audit. One per survey.', 'Check the contrast. Against WCAG AA.'];
  expect(steps(list)).toEqual(words);
  // With space between them, each item has a paragraph.
  expect(steps(list.replaceAll('\n', '\n\n')).map((text) => text?.trim())).toEqual(words);
  expect(steps(list, { streaming: true })).toEqual([]);
  expect(steps(list, { rich: false })).toEqual([]);
  // The rows count from 01, so a list from 3 keeps its own numbers.
  expect(steps(list.replace('1.', '3.').replace('2.', '4.'))).toEqual([]);
  expect(steps(list.replace('**Check the contrast.**', 'Check the contrast.'))).toEqual([]);
});

test('choices keep the number the agent wrote, and a letter becomes the mark of its item', () => {
  const { container } = render(
    <Markdown
      text={'**To unblock, pick one:**\n\n1. **Retry with luna** — cheaper\n2. **Split the file** — two PRs'}
    />,
  );
  expect(container.querySelector('ol')!.start).toBe(1);
  expect(container.querySelector('button, [role="radio"], progress')).toBeNull();
  const { container: lettered } = render(<Markdown text={'- **A · Ledger:** quiet\n- **B · Cards:** loud'} />);
  expect(lettered.querySelector('dl')).toBeNull();
  const list = lettered.querySelector('ol[data-rich="letters"]')!;
  expect(list.className).toContain('upper-alpha');
  expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Ledger: quiet', 'Cards: loud']);
});

test('a line with counts of two kinds tones its failures in the sentence, with no count line; one kind does not', () => {
  const { container } = render(<Markdown text={'Ran the suite: 979 passed, 3 skipped, 1 failed.\n\nAll 12 passed.'} />);
  expect(container.querySelector('[data-counts]')).toBeNull();
  const [ran, all] = [...container.querySelectorAll('p')];
  expect(ran.textContent).toBe('Ran the suite: 979 passed, 3 skipped, 1 failed.');
  expect(ran.dataset.tally).toBe('1 failed,3 skipped,979 passed');
  expect([...ran.querySelectorAll('.text-error')].map((s) => [s.textContent, s.className])).toEqual([
    ['1 failed', 'font-semibold text-error'],
  ]);
  expect(all.querySelector('.text-error')).toBeNull();
  // "0 failed" is not a failure.
  expect(render(<Markdown text={'5 passed, 0 failed.'} />).container.querySelector('.text-error')).toBeNull();
  // Hard breaks alone do not turn it off; only `tally={false}` (a user message, a GitLab comment) does.
  const broken = render(<Markdown text={'Ran the suite:\n3 passed, 1 failed.'} breaks />).container;
  expect(broken.querySelector('.text-error')?.textContent).toBe('1 failed');
  expect(
    render(<Markdown text={'3 passed, 1 failed.'} breaks tally={false} />).container.querySelector('.text-error'),
  ).toBeNull();
});

test("a GitLab item's number is never a test count", () => {
  const counts = (text: string) =>
    render(<Markdown text={text} />)
      .container.querySelector<HTMLElement>('p[data-tally]')
      ?.dataset.tally?.replaceAll(',', ' · ');
  // The regression: two pipeline IDs drew "2213456790 failed · 2213456789 passed".
  expect(counts('The pipeline #2213456789 passed on main, but #2213456790 failed on the branch.')).toBeUndefined();
  expect(counts('MR !72 passed review; pipeline 2283401 failed and job 501 skipped.')).toBeUndefined();
  // Counts beside an item still tally, the item's number left out.
  expect(counts('Pipeline #2213456790 failed: 3 passed, 1 failed.')).toBe('1 failed · 3 passed');
  expect(counts('1,204 passed, 2 skipped.')).toBe('2 skipped · 1204 passed');
});

test('the mouse over inline code highlights every other identical inline code span in the message, never the one under it', async () => {
  const set = vi.fn(),
    del = vi.fn();
  vi.stubGlobal('CSS', { highlights: { set, delete: del } });
  vi.stubGlobal(
    'Highlight',
    class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    },
  );
  const { container } = render(<Markdown text={'Merged as `a20a1947`.\n\nDev runs `a20a1947`, not `e444bfe3`.'} />);
  const [first, second] = [...container.querySelectorAll('code')];
  await userEvent.hover(first);
  // Plain code under the pointer does not react as a link would; only its twin elsewhere is marked.
  expect(set).toHaveBeenCalledWith('nd-same', expect.objectContaining({ ranges: [expect.any(Range)] }));
  expect(set.mock.lastCall![1].ranges[0].startContainer).toBe(second);
  await userEvent.unhover(first);
  expect(del).toHaveBeenCalledWith('nd-same');
  vi.unstubAllGlobals();
});
