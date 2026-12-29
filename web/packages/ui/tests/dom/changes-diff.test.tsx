import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { FileDiff, SessionSummary } from '../../src/api';
import { FileView } from '../../src/components/changes/fileView';
import { useReview } from '../../src/components/changes/useReview';

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LINES = 1000;
/** A change of every tenth line, in one hunk: 1,000 lines on each side, 1,100 in the diff. */
const long: FileDiff = {
  path: 'f.txt',
  additions: 100,
  deletions: 100,
  patch: `--- a/f.txt\n+++ b/f.txt\n@@ -1,${LINES} +1,${LINES} @@\n${Array.from({ length: LINES }, (_, i) =>
    i % 10 === 5 ? `-old line ${i + 1}\n+new line ${i + 1}` : ` line ${i + 1}`,
  ).join('\n')}\n`,
};

/** Stands in for the browser's view: the test says which slices of the diff come near it and which leave. */
function watchedView() {
  let notify: IntersectionObserverCallback = () => {};
  const watched = new Set<Element>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        notify = callback;
      }
      observe = (el: Element) => watched.add(el);
      disconnect = () => watched.clear();
    },
  );
  const slices = () => [...document.querySelectorAll('.diff .slice')];
  const move = (near: boolean, ...at: number[]) =>
    act(() =>
      notify(
        at.map((i) => {
          expect(watched).toContain(slices()[i]);
          return {
            target: slices()[i],
            isIntersecting: near,
            boundingClientRect: { top: 0, bottom: 900, height: 900 },
          } as unknown as IntersectionObserverEntry;
        }),
        {} as IntersectionObserver,
      ),
    );
  const rows = (i: number) => slices()[i].querySelectorAll('tr').length;
  return { slices, rows, move, watched };
}

test('what is written of a comment does not move to another line that is asked for', () => {
  function Reviewed({ line }: Readonly<{ line: number }>) {
    const { drafts } = useReview({ id: 'asked' } as SessionSummary);
    return <FileView path="f.txt" file={long} error={null} drafts={drafts} onComment={() => {}} draftLine={line} />;
  }
  const view = (line: number) => <Reviewed line={line} />;
  const page = render(view(1));
  fireEvent.change(screen.getByRole('textbox', { name: 'Comment on line 1' }), { target: { value: 'For line 1' } });
  page.rerender(view(2));
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 2' });
  expect(box.value).toBe('');
  expect(document.activeElement).toBe(box);
  // Nor is it lost: that line keeps its box.
  const first = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 1' });
  expect(first.value).toBe('For line 1');
});

/** The scroll box Changes puts a diff in. */
const inScroller = (view: React.ReactNode) => <div data-diff-scroller="">{view}</div>;

test('a long diff draws the rows near the view, and holds the rest as text', () => {
  const view = watchedView();
  render(<FileView path="f.txt" file={long} error={null} />);
  const diff = document.querySelector('.diff')!;
  expect(view.slices()).toHaveLength(22);
  expect(view.slices().filter((_, i) => view.rows(i))).toHaveLength(1);
  expect(diff.querySelectorAll('*').length).toBeLessThan(1000);
  expect(diff.textContent).toContain('\n-old line 996\n+new line 996\n line 997');

  // Drawn when it comes near: its line numbers go on from the lines before it, and its changed words are marked.
  view.move(true, 1, 21);
  expect(view.rows(1)).toBe(50);
  const last = view.slices()[21];
  expect([...last.querySelectorAll('tr:last-child td')].map((td) => td.textContent?.trim())).toEqual([
    '1000',
    '1000',
    'line 1000',
  ]);
  expect([...last.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(
    Array.from({ length: 5 }, () => ['old', 'new']).flat(),
  );

  // Let go once it is far, at the height its rows had.
  view.move(false, 21);
  expect(view.rows(21)).toBe(0);
  expect((last as HTMLElement).style.minHeight).toBe('900px');
  expect(view.rows(1)).toBe(50);
  view.move(true, 21);
  expect((last as HTMLElement).style.minHeight).toBe('');
});

test('the slices ahead of the rows are painted before they come into view, and the far ones not', () => {
  const view = watchedView();
  render(<FileView path="f.txt" file={long} error={null} />);
  const painted = () =>
    view
      .slices()
      .map((s, i) => (s.classList.contains('painted') ? i : -1))
      .filter((i) => i >= 0);
  expect(painted()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  view.move(true, 12);
  view.move(false, 0);
  expect(painted()).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
});

test('where nothing watches the scroll, a long diff draws every row', () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  render(<FileView path="f.txt" file={long} error={null} />);
  expect(document.querySelectorAll('.diff tr')).toHaveLength(1101);
  expect(document.querySelector('.diff pre')).toBeNull();
});

test('a selection stays where it is when rows take the place of its text, and holds its slice', () => {
  const view = watchedView();
  render(inScroller(<FileView path="f.txt" file={long} error={null} />));
  const selection = document.getSelection()!;
  const text = view.slices()[21].querySelector('pre')!.firstChild!;
  const at = text.textContent!.indexOf('new line 996');
  selection.setBaseAndExtent(text, at, text, at + 'new line 996'.length);
  // Rows elsewhere leave it alone.
  view.move(true, 1);
  expect([selection.anchorNode, selection.anchorOffset]).toEqual([text, at]);
  view.move(true, 21);
  expect(view.rows(21)).toBe(50);
  expect(selection.toString()).toBe('new line 996');
  expect(selection.anchorNode?.parentElement?.closest('tr')?.className).toBe('add');
  view.move(false, 1, 21);
  expect([view.rows(1), view.rows(21)]).toEqual([0, 50]);
  // From a line that is drawn to one that is not.
  const drawn = view.slices()[0].querySelector('tr:nth-child(3) .code-cell')!.lastChild!;
  const far = view.slices()[2].querySelector('pre')!;
  selection.setBaseAndExtent(drawn, 1, far, 0);
  view.move(true, 2);
  expect([selection.anchorNode, selection.anchorOffset]).toEqual([drawn, 1]);
  expect(view.slices()[2].querySelector('tr')!.contains(selection.focusNode)).toBe(true);
  selection.removeAllRanges();
  view.move(false, 21);
  expect(view.rows(21)).toBe(0);
});

/** The diff in a page without focus, its slices 9 and on in the scroll box's view. */
function withoutFocus() {
  const view = watchedView();
  render(inScroller(<FileView path="f.txt" file={long} error={null} />));
  const scroller = document.querySelector('[data-diff-scroller]')!;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 700 } as DOMRect);
  const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  return { ...view, scroller, focused };
}

test("text the browser's search bar jumped to keeps its mark until the page has the focus again", () => {
  const { scroller, focused, ...view } = withoutFocus();
  fireEvent.scroll(scroller);
  view.move(true, 9);
  expect(view.rows(9)).toBe(0);
  focused.mockReturnValue(true);
  view.watched.clear();
  fireEvent.focus(window);
  view.move(true, 9);
  expect(view.rows(9)).toBe(50);
});

test.each([
  ['the wheel', fireEvent.wheel],
  ['the scrollbar', fireEvent.pointerDown],
  ['a finger', fireEvent.touchStart],
])('a page without focus that is scrolled with %s draws its rows', (_, act) => {
  vi.useFakeTimers({ toFake: ['performance'] });
  onTestFinished(() => void vi.useRealTimers());
  const { scroller, ...view } = withoutFocus();
  act(scroller);
  fireEvent.scroll(scroller);
  view.move(true, 9);
  expect(view.rows(9)).toBe(50);
  // The scroll that goes on from there is the same one, also seconds later.
  for (let i = 0; i < 5; i++) {
    vi.advanceTimersByTime(800);
    fireEvent.scroll(scroller);
  }
  view.move(true, 10);
  expect(view.rows(10)).toBe(50);
  // One that nobody began is a jump. Its text gives way as soon as someone scrolls.
  vi.advanceTimersByTime(3000);
  fireEvent.scroll(scroller);
  view.move(true, 12);
  expect(view.rows(12)).toBe(0);
  view.watched.clear();
  act(scroller);
  view.move(true, 12);
  expect(view.rows(12)).toBe(50);
});

test('a diff that opens or grows in a page without focus draws the rows in view', () => {
  const view = withoutFocus();
  view.move(true, 1);
  expect(view.rows(1)).toBe(50);
});

test('the height a slice keeps goes with the width it was measured at and with its diff', () => {
  let resize: ResizeObserverCallback = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe = () => {};
      disconnect = () => {};
    },
  );
  const wide = (width: number) =>
    act(() => resize([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver));
  const view = watchedView();
  const diff = (file: FileDiff) => inScroller(<FileView path="f.txt" file={file} error={null} />);
  const page = render(diff(long));
  const heights = () => view.slices().map((s) => (s as HTMLElement).style.minHeight);
  const kept = () => heights().filter(Boolean);
  wide(400);
  view.move(true, 5, 21);
  // Only a slice that had rows keeps a height; one that never had is as high as its text.
  view.move(false, 5, 7);
  expect(kept()).toEqual(['900px']);
  wide(400);
  expect(kept()).toHaveLength(1);
  wide(1200);
  expect(kept()).toEqual([]);

  // A new diff: its slices are measured anew, and the places of those it no longer has are forgotten.
  view.move(true, 5);
  view.move(false, 5);
  expect(kept()).toHaveLength(1);
  page.rerender(
    diff({
      ...long,
      patch: `${long.patch!.split('\n').slice(0, 303).join('\n')}\n`.replace(/@@.*@@/, '@@ -1,273 +1,273 @@'),
    }),
  );
  expect(view.slices()).toHaveLength(6);
  expect(kept()).toEqual([]);
  view.move(true, 1);
  page.rerender(diff(long));
  expect(view.slices()).toHaveLength(22);
  expect(view.rows(21)).toBe(0);
});

/** A long diff in a scroll box of 600px; each slice is where `at` says, by its place, as it is asked. */
function placed(at: (slice: number) => { top: number; bottom: number }) {
  const view = watchedView();
  render(inScroller(<FileView path="f.txt" file={long} error={null} />));
  const scroller = document.querySelector<HTMLElement>('[data-diff-scroller]')!;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 600 } as DOMRect);
  vi.spyOn(scroller, 'clientHeight', 'get').mockReturnValue(600);
  view.slices().forEach((slice, i) => {
    vi.spyOn(slice, 'getBoundingClientRect').mockImplementation(() => at(i) as DOMRect);
  });
  return { ...view, scroller };
}

test('a jump to the end stays there as the slices get their heights, until the person acts', () => {
  const { scroller, move } = placed(() => ({ top: 0, bottom: 0 }));
  const height = vi.spyOn(scroller, 'scrollHeight', 'get').mockReturnValue(3000);
  scroller.scrollTop = 2400;
  fireEvent.scroll(scroller);
  height.mockReturnValue(5000);
  move(true, 21);
  expect(scroller.scrollTop).toBe(5000);
  // The scroll that this makes is not the person's, and the end is still the end.
  height.mockReturnValue(5600);
  fireEvent.scroll(scroller);
  move(true, 20);
  expect(scroller.scrollTop).toBe(5600);
  fireEvent.pointerDown(scroller);
  height.mockReturnValue(9000);
  move(true, 19);
  expect(scroller.scrollTop).toBe(5600);
});

test.each([
  ['where a slice ends in view', { 8: [-900, 200], 9: [200, 1300] }, 8],
  ['where the slice that fills the view starts', { 8: [-1500, -100], 9: [-100, 900] }, 9],
])('elsewhere what is in view stays %s, whatever height the slices above it get', (_, places, held) => {
  let grown = 0;
  const { scroller, move, rows } = placed((i) => {
    const [top, bottom] = (places as Record<number, number[]>)[i] ?? (i < 8 ? [-2000, -1000] : [2000, 3000]);
    return { top: top + grown, bottom: bottom + grown };
  });
  vi.spyOn(scroller, 'scrollHeight', 'get').mockReturnValue(20_000);
  scroller.scrollTop = 4000;
  fireEvent.scroll(scroller);
  // The slices grow as the rows are drawn.
  const cell = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((name: string) => {
    if (name === 'table') grown = 640;
    return cell(name);
  });
  move(true, held);
  expect(rows(held)).toBe(50);
  expect(scroller.scrollTop).toBe(4640);
});

test('a posted comment is in the text of a slice that is not drawn, and selected there stays selected', () => {
  const view = watchedView();
  const body = 'Say why.\nThen keep it.';
  const comments = [
    { id: 'c1', path: 'f.txt', side: 'old' as const, line: 996, code: 'old line 996', body },
    { id: 'c2', path: 'f.txt', side: 'new' as const, line: 1000, code: 'line 1000', body: 'The end.' },
    { id: 'c3', path: 'f.txt', side: 'new' as const, line: 5000, code: '', body: 'Of an older diff.' },
  ];
  render(inScroller(<FileView path="f.txt" file={long} error={null} comments={comments} />));
  const last = view.slices()[21];
  expect(last.textContent).toContain('-old line 996\nSay why. Then keep it.\n+new line 996\n');
  expect(last.textContent).toMatch(/ line 1000\nThe end\.$/);
  const text = last.querySelector('pre')!.firstChild!;
  const at = text.textContent!.indexOf('keep it');
  const selection = document.getSelection()!;
  selection.setBaseAndExtent(text, at, text, at + 'keep it'.length);
  view.move(true, 21);
  expect(selection.toString()).toBe('keep it');
  expect(selection.anchorNode?.parentElement?.closest('tr')?.className).toBe('note');
  // A line after the comment is still found in its own row.
  selection.removeAllRanges();
  view.move(false, 21);
  const again = last.querySelector('pre')!.firstChild!;
  const line = again.textContent!.indexOf('line 999');
  selection.setBaseAndExtent(again, line, again, line + 8);
  view.move(true, 21);
  expect(selection.toString()).toBe('line 999');
});

test('a comment being written keeps its box while its line is far from the view', () => {
  const view = watchedView();
  const saved = vi.fn();
  function Reviewed() {
    const { drafts } = useReview({ id: 't' } as SessionSummary);
    return <FileView path="f.txt" file={long} error={null} drafts={drafts} onComment={saved} />;
  }
  render(<Reviewed />);
  view.move(true, 21);
  fireEvent.click(screen.getByRole('button', { name: 'Comment on removed line 996' }));
  const box = screen.getByRole('textbox', { name: 'Comment on removed line 996' });
  fireEvent.change(box, { target: { value: 'Keep this line.' } });
  act(() => box.blur());
  view.move(false, 21);
  expect(box.isConnected).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  expect(saved).toHaveBeenCalledWith({
    id: expect.any(String),
    path: 'f.txt',
    side: 'old',
    line: 996,
    code: 'old line 996',
    body: 'Keep this line.',
  });
  expect(view.rows(21)).toBe(0);
});

test('a renamed file names the path it came from', () => {
  const edited: FileDiff = {
    path: 'docs/new.md',
    old_path: 'docs/old.md',
    additions: 1,
    deletions: 0,
    patch:
      'diff --git a/docs/old.md b/docs/new.md\nsimilarity index 80%\nrename from docs/old.md\nrename to docs/new.md\n--- a/docs/old.md\n+++ b/docs/new.md\n@@ -1 +1,2 @@\n a\n+b\n',
  };
  const { unmount } = render(<FileView path="docs/new.md" file={edited} error={null} />);
  expect(document.querySelector('.diff .head')?.textContent).toContain('docs/old.md → docs/new.md');
  unmount();
  const pure: FileDiff = {
    path: 'docs/new.md',
    old_path: 'docs/old.md',
    additions: 0,
    deletions: 0,
    patch:
      'diff --git a/docs/old.md b/docs/new.md\nsimilarity index 100%\nrename from docs/old.md\nrename to docs/new.md\n',
  };
  render(<FileView path="docs/new.md" file={pure} error={null} />);
  expect(screen.getByText(/Renamed from docs\/old\.md/)).toBeTruthy();
});
