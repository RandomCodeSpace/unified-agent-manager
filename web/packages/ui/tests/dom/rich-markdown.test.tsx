import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { Markdown } from '../../src/components/common';
import { renderText as render, withMouse } from './render';
import { ready } from './table';

/** The words of an element without the spaces around them. */
const words = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim();
/** The forms of the lists: `facts`, `steps`, `marks` (a sign for the state) or `words` (a word for it). */
const formsIn = (box: Element) =>
  [...box.querySelectorAll('[data-nd-form]')].map((el) => el.getAttribute('data-nd-form'));
/** The points of a list, each with the color of its state. */
const points = (list: Element | null) =>
  [...list!.querySelectorAll(':scope > li')].map((li) => [
    li.querySelector<HTMLElement>('[data-tone]')?.dataset.tone,
    words(li),
  ]);

test('a GitHub alert renders as a titled callout without its marker', () => {
  const { container } = render(<Markdown text={'> [!WARNING]\n> The cache is stale.'} />);
  const note = container.querySelector('blockquote')!;
  expect(note.dataset.tone).toBe('warning');
  expect(words(note)).toBe('Warning The cache is stale.');
});

test('a plain quote and an unknown alert kind stay quotes', () => {
  const { container } = render(<Markdown text={'> just a quote\n\n> [!DANGER] nope'} />);
  expect(container.querySelector('blockquote[data-tone]')).toBeNull();
  expect(container.querySelectorAll('blockquote')).toHaveLength(2);
  expect(container.textContent).toContain('[!DANGER] nope');
});

test('a list of bold labels is facts in two columns, also with short figures', () => {
  const { container } = render(
    <Markdown
      text={
        '- **Branch:** `main`\n- **Status**: green, see [CI](https://example.test)\n\nNext\n\n- **Size:** 742 KB\n- **Coverage:** 81%\n- **Time:** 1.2 s'
      }
    />,
  );
  expect(formsIn(container)).toEqual(['facts', 'facts']);
  expect([...container.querySelectorAll('li')].map(words)).toEqual([
    'Branch: main',
    'Status: green, see CI',
    'Size: 742 KB',
    'Coverage: 81%',
    'Time: 1.2 s',
  ]);
});

test('a list where one item lacks a bold label stays an ordinary list', () => {
  const { container } = render(<Markdown text={'- **Branch:** main\n- plain item'} />);
  expect(formsIn(container)).toEqual([]);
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
  const boxes = screen.getAllByRole('img', { name: /^(?:Done|Not done)$/ });
  expect(boxes.map((box) => box.dataset.state)).toEqual(['done', 'done', 'open']);
  expect(boxes.map((box) => box.getAttribute('aria-label'))).toEqual(['Done', 'Done', 'Not done']);
  expect([...container.querySelectorAll('li')].map(words)).toEqual(['[x] write', '[x] test', '[ ] ship']);
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('a callout has its color while its text still comes', () => {
  const text = '> [!NOTE]\n> soon';
  const { container, rerender } = render(<Markdown text={text} streaming />);
  expect(words(container.querySelector('blockquote[data-tone]'))).toBe('Note soon');
  rerender(<Markdown text={text} />);
  expect(words(container.querySelector('blockquote[data-tone]'))).toBe('Note soon');
});

test('a question or blocker is a callout like the others: its options stay a list, nothing to answer in place', () => {
  const { container } = render(
    <Markdown
      text={
        '> [!QUESTION]\n> Which database should the cache use?\n>\n> - Postgres\n> - SQLite\n\n> [!BLOCKER]\n> No token for the registry.'
      }
    />,
  );
  const [question, blocker] = container.querySelectorAll<HTMLElement>('blockquote');
  expect([words(question.querySelector('strong')), question.dataset.tone]).toEqual(['Question', 'info']);
  expect([words(blocker.querySelector('strong')), blocker.dataset.tone]).toEqual(['Blocker', 'attention']);
  expect([...question.querySelectorAll('li')].map(words)).toEqual(['Postgres', 'SQLite']);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

test('a list whose every item opens with ✅ ❌ ⚠️ is a status list in the order written, with a count line from five rows', () => {
  const { container } = render(<Markdown text={'- ✅ Go tests\n- ❌ Sonar gate\n- ⚠️ Not tried live\n- ✔ ESLint'} />);
  expect(formsIn(container)).toEqual(['marks']);
  expect(points(container.querySelector('ul'))).toEqual([
    ['success', '✅ Go tests'],
    ['danger', '❌ Sonar gate'],
    ['warning', '⚠️ Not tried live'],
    ['success', '✔ ESLint'],
  ]);
  // Four rows read at a glance: no count line over them.
  expect(screen.queryByRole('img', { name: /passed/ })).toBeNull();
  render(<Markdown text={'- ✅ Go tests\n- ❌ Sonar gate\n- ⚠️ Not tried live\n- ✔ ESLint\n- ✅ Vitest'} />);
  expect(screen.getByRole('img', { name: '1 failed, 1 warning, 3 passed' })).toBeTruthy();
  // One plain item keeps the list as written.
  const { container: plain } = render(<Markdown text={'- ✅ done\n- plain'} />);
  expect(formsIn(plain)).toEqual([]);
  expect(plain.textContent).toContain('✅ done');
});

test('a numbered list keeps its order: status marks and severity labels do not re-sort it', () => {
  const { container } = render(
    <Markdown text={'1. ✅ Backup\n2. ❌ Deploy\n\nNext:\n\n1. **Low:** typo\n2. **High:** token in the log'} />,
  );
  expect(formsIn(container)).not.toContain('marks');
  expect(formsIn(container)).not.toContain('words');
  const [status, severity] = [...container.querySelectorAll('ol')].map((ol) =>
    [...ol.querySelectorAll(':scope > li')].map((li) => li.textContent),
  );
  expect(status).toEqual(['✅ Backup', '❌ Deploy']);
  expect(severity).toEqual(['Low: typo', 'High: token in the log']);
});

test('a list of severity labels keeps the order written, with a count line from five rows, most severe first', () => {
  const text = '- **Medium:** retry has no cap\n- **High:** token in the log\n- **Low**: typo\n- **P1:** race on close';
  const { container } = render(<Markdown text={text} />);
  expect(formsIn(container)).toEqual(['words']);
  expect(points(container.querySelector('ul'))).toEqual([
    ['warning', 'Medium: retry has no cap'],
    ['danger', 'High: token in the log'],
    ['neutral', 'Low: typo'],
    ['danger', 'P1: race on close'],
  ]);
  expect(screen.queryByRole('img', { name: /high/ })).toBeNull();
  render(<Markdown text={`${text}\n- **Low:** spacing`} />);
  expect(screen.getByRole('img', { name: '2 high, 1 medium, 2 low' })).toBeTruthy();
});

test('a bold lead that opens with the level then " — " or ": " is a severity row; the rest of the bold stays bold', () => {
  const { container } = render(
    <Markdown
      text={
        '- **Medium — Negative sale amounts** (`inventory.py:25`): `sell` accepts a negative amount.\n- **Low: Duplicate SKU overwrites** (`inventory.py:17`): `add` replaces an item.\n- **High:** token in the log'
      }
    />,
  );
  expect(points(container.querySelector('ul'))).toEqual([
    ['warning', 'Medium — Negative sale amounts (inventory.py:25): sell accepts a negative amount.'],
    ['neutral', 'Low: Duplicate SKU overwrites (inventory.py:17): add replaces an item.'],
    ['danger', 'High: token in the log'],
  ]);
  expect([...container.querySelectorAll('strong:not(.nd-markdown-state)')].map(words)).toEqual([
    'Negative sale amounts',
    'Duplicate SKU overwrites',
  ]);
  // A level word that runs on into the words ("High availability", "Medium-sized") is not a level.
  const plain = render(<Markdown text={'- **High availability** for the API\n- **Medium-sized** files'} />).container;
  expect(formsIn(plain)).toEqual([]);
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

test('a list of file paths shows "(+a −d)" in the colors of added and removed lines', () => {
  const { container } = render(
    <Markdown
      text={'- `internal/web/turn_activity.go` (+4 −6)\n- `web/src/lib/todos.ts` (+18 -3): newest first\n- `DESIGN.md`'}
    />,
  );
  expect([...container.querySelectorAll('li')].map(words)).toEqual([
    'internal/web/turn_activity.go (+4 −6)',
    'web/src/lib/todos.ts (+18 -3): newest first',
    'DESIGN.md',
  ]);
  expect([...container.querySelectorAll('.nd-diff-plus')].map(words)).toEqual(['+4', '+18']);
  expect([...container.querySelectorAll('.nd-diff-minus')].map(words)).toEqual(['−6', '-3']);
});

test('a fact whose value reads "old → new" in figures of one unit shows the change; any other arrow stays as written', () => {
  const { container } = render(
    <Markdown
      text={
        '- **SDK:** v1.0.26 → v1.0.28\n- **Bundle:** 14.6 MB → 19.6 MB\n- **Cold load:** 1.9 s -> 1.4 s\n- **Owner:** the web team\n- **Data flow:** browser → server\n- **Fallback:** cache -> disk'
      }
    />,
  );
  const rows = [...container.querySelectorAll('li')];
  expect(rows.map((li) => [words(li.querySelector('del')), words(li)])).toEqual([
    [undefined, 'SDK: v1.0.26 → v1.0.28'],
    ['14.6 MB', 'Bundle: 14.6 MB → 19.6 MB'],
    ['1.9 s', 'Cold load: 1.9 s -> 1.4 s'],
    [undefined, 'Owner: the web team'],
    [undefined, 'Data flow: browser → server'],
    [undefined, 'Fallback: cache -> disk'],
  ]);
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

test('a value with several changes stays as written', () => {
  const { container } = render(
    <Markdown text={'- **React:** 18.2.0 → 19.0.0, bundle 142 KB → 118 KB\n- **Vite:** 5.2.0'} />,
  );
  expect(container.querySelector('del')).toBeNull();
  expect(words(container.querySelector('li'))).toBe('React: 18.2.0 → 19.0.0, bundle 142 KB → 118 KB');
});

test('a dated list reads as written: no timeline rail, and a date is not a fact label', () => {
  const { container } = render(
    <Markdown
      text={
        '- **2026-10-05 — `6b37ea6`:** Seeded the playground repository.\n- **2026-11-30 — `11d11bd`:** Added the probe test.\n\nToday:\n\n- 06:58 — #708 merged\n- **07:04** — dev on `c2934028`'
      }
    />,
  );
  expect(formsIn(container)).toEqual([]);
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

test('Pros and Cons lists stay as written, one after the other', () => {
  const { container } = render(
    <Markdown text={'Options:\n\n**Pros**\n- no new dependency\n- deterministic\n\n**Cons:**\n- needs exact titles'} />,
  );
  expect([...container.querySelectorAll('p > strong')].map((b) => b.textContent)).toEqual(['Pros', 'Cons:']);
  expect(container.querySelectorAll('ul')).toHaveLength(2);
});

test('a long text with four or more titles gets an index; a press brings the section into view', async () => {
  const scrolled: HTMLElement[] = [];
  const into = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
    scrolled.push(this);
  });
  const long = 'One sentence of the section that goes on. '.repeat(20);
  const section = (title: string) => `## ${title}\n\n${long}\n\n`;
  const text = `# Release\n\n${['Changes', 'Same', 'Verification', 'Same'].map(section).join('')}`;
  const { container, unmount } = render(<Markdown text={text} />);
  const links = within(screen.getByRole('navigation', { name: 'Sections' })).getAllByRole('link');
  expect(links.map((link) => link.getAttribute('aria-label'))).toEqual(['Changes', 'Same', 'Verification', 'Same']);
  await userEvent.click(links[3]);
  expect(scrolled).toEqual([[...container.querySelectorAll('h2')].at(-1)]);
  unmount();
  // Three sections, and a short text, are read without one.
  const none = render(<Markdown text={`# Release\n\n${['A', 'B', 'C'].map(section).join('')}`} />);
  expect(screen.queryByRole('navigation')).toBeNull();
  none.unmount();
  render(<Markdown text={'## A\n\n1\n\n## B\n\n2\n\n## C\n\n3\n\n## D\n\n4'} />);
  expect(screen.queryByRole('navigation')).toBeNull();
  into.mockRestore();
});

test('a numbered list of bold leads is steps; one that starts later, or has no leads, stays as written', () => {
  const list = '1. **Split the audit.** One per survey.\n2. **Check the contrast.** Against WCAG AA.';
  const forms = (text: string) => {
    const { container, unmount } = render(<Markdown text={text} />);
    expect([...container.querySelectorAll('ol > li')].map(words)).toHaveLength(2);
    const found = formsIn(container);
    unmount();
    return found;
  };
  expect(forms(list)).toEqual(['steps']);
  // With space between them, each item has a paragraph.
  expect(forms(list.replaceAll('\n', '\n\n'))).toEqual(['steps']);
  // The rows count from 1, so a list from 3 keeps its own numbers.
  expect(forms(list.replace('1.', '3.').replace('2.', '4.'))).toEqual([]);
  expect(forms(list.replace('**Check the contrast.**', 'Check the contrast.'))).toEqual([]);
});

test('choices keep the number the agent wrote, with nothing to press', () => {
  const { container } = render(
    <Markdown
      text={'**To unblock, pick one:**\n\n1. **Retry with luna** — cheaper\n2. **Split the file** — two PRs'}
    />,
  );
  expect(container.querySelector('ol')!.start).toBe(1);
  expect(container.querySelector('button, [role="radio"], progress')).toBeNull();
});

test('a line with counts of two kinds tones its failures in the sentence; one kind does not', () => {
  const failed = (text: string, props: Partial<Parameters<typeof Markdown>[0]> = {}) =>
    words(render(<Markdown text={text} {...props} />).container.querySelector('.nd-markdown-failed'));
  const { container } = render(<Markdown text={'Ran the suite: 979 passed, 3 skipped, 1 failed.\n\nAll 12 passed.'} />);
  expect(words(container.querySelector('p'))).toBe('Ran the suite: 979 passed, 3 skipped, 1 failed.');
  expect([...container.querySelectorAll('.nd-markdown-failed')].map(words)).toEqual(['1 failed']);
  // "0 failed" is not a failure.
  expect(failed('5 passed, 0 failed.')).toBeUndefined();
  expect(failed('Ran the suite:\n3 passed, 1 failed.', { breaks: true })).toBe('1 failed');
});

test("a GitLab item's number is never a test count", () => {
  const failed = (text: string) =>
    [...render(<Markdown text={text} />).container.querySelectorAll('.nd-markdown-failed')].map(words);
  // The regression: two pipeline IDs drew "2213456790 failed · 2213456789 passed".
  expect(failed('The pipeline #2213456789 passed on main, but #2213456790 failed on the branch.')).toEqual([]);
  expect(failed('MR !72 passed review; pipeline 2283401 failed and job 501 skipped.')).toEqual([]);
  // Counts beside an item still tally, the item's number left out.
  expect(failed('Pipeline #2213456790 failed: 3 passed, 1 failed.')).toEqual(['1 failed']);
});
