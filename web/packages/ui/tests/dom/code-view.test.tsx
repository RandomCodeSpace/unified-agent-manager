import { act, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { CodeView } from '../../src/components/CodeView';
import { CodeBlock, MdContext } from '../../src/components/common/codeBlock';
import * as highlighter from '../../src/lib/highlight';

vi.mock('../../src/lib/highlight', async (load) => {
  const real = await load<typeof import('../../src/lib/highlight')>();
  return { ...real, highlight: vi.fn(real.highlight) };
});

// That it goes to a cited line far from the start is in e2e/file-links.spec.ts: here nothing has a size.
test('a long file is there at once, and each part of it gets its colours a slice per frame', async () => {
  const lines = 1000;
  const text =
    Array.from({ length: lines }, (_, i) => `export const value${i + 1} = compute("line ${i + 1}");`).join('\n') + '\n';
  const { container } = render(<CodeView path="src/big.ts" text={text} line={3} />);
  const shown = () => [...container.querySelectorAll('.nd-listing-line')];
  await waitFor(() => expect(shown().length).toBeGreaterThan(100));
  expect(shown()[2].textContent).toContain('line 3');
  expect(shown()[2].getAttribute('aria-current')).toBe('location');
  // The highlighter loads, then the slices light up in turn until the last line has its colours.
  const slices = () => vi.mocked(highlighter.highlight).mock.calls.map(([, code]) => code.split('\n').length);
  await waitFor(() => expect(slices().reduce((sum, n) => sum + n, 0)).toBe(lines));
  expect(Math.max(...slices())).toBe(150);
  const last = shown().length;
  await waitFor(() =>
    expect(shown().at(-1)!.querySelector('[data-kind="string"]')?.textContent).toBe(`"line ${last}"`),
  );
});

test('opening the removed lines of a change makes it the change in view, and closing them does not', async () => {
  const user = userEvent.setup();
  const onFocus = vi.fn();
  const change = (line: number, removed: string[]) => ({ line, added: 1, removed });
  const view = render(
    <CodeView
      path="a.txt"
      text={'one\ntwo\nthree\nfour\n'}
      changes={[change(1, []), change(3, ['old three'])]}
      focus={0}
      onFocus={onFocus}
    />,
  );
  const old = view.getByRole('button', { name: /^1 line removed/ });
  await user.click(old);
  expect(onFocus.mock.calls).toEqual([[1]]);
  expect(view.container.textContent).toContain('old three');
  await user.click(old);
  expect(onFocus).toHaveBeenCalledTimes(1);
});

test('a streaming fence highlights its finished lines at most every 250ms, the open line plain, then all of it once', async () => {
  const highlight = vi.mocked(highlighter.highlight);
  const block = (code: string, streaming = true) => (
    <MdContext.Provider value={{ text: code, streaming }}>
      <CodeBlock language="js" code={code} />
    </MdContext.Provider>
  );
  const first = 'const a = "one";\n';
  const view = render(block(`${first}const b`));
  const pre = view.container.querySelector('pre')!;
  await waitFor(() => expect(pre.querySelector('[data-kind="string"]')).toBeTruthy());
  expect(highlight.mock.calls.at(-1)).toEqual(['js', first]);
  expect(pre.textContent).toBe(`${first}const b`);
  vi.useFakeTimers();
  try {
    highlight.mockClear();
    // Deltas inside the open line and a new finished line within 250ms: nothing is highlighted again.
    view.rerender(block(`${first}const b = "two`));
    view.rerender(block(`${first}const b = "two";\nconst c`));
    expect(highlight).not.toHaveBeenCalled();
    expect(pre.textContent).toBe(`${first}const b = "two";\nconst c`);
    act(() => vi.advanceTimersByTime(250));
    expect(highlight.mock.calls).toEqual([['js', `${first}const b = "two";\n`]]);
    // The reply ends: the whole block once.
    view.rerender(block(`${first}const b = "two";\nconst c = 3;`, false));
    expect(highlight.mock.calls.at(-1)).toEqual(['js', `${first}const b = "two";\nconst c = 3;`]);
  } finally {
    vi.useRealTimers();
  }
});

test('a streaming fence builds its highlighted nodes once per highlight, not once per delta', async () => {
  const highlight = vi.mocked(highlighter.highlight);
  const real = highlight.getMockImplementation()!;
  let reads = 0;
  highlight.mockImplementation((language, code) => {
    const tree = real(language, code);
    return {
      ...tree,
      get children() {
        reads++;
        return tree.children;
      },
    };
  });
  try {
    const block = (code: string) => (
      <MdContext.Provider value={{ text: code, streaming: true }}>
        <CodeBlock language="js" code={code} />
      </MdContext.Provider>
    );
    const first = 'const a = "one";\n';
    const view = render(block(`${first}const b`));
    const pre = view.container.querySelector('pre')!;
    await waitFor(() => expect(pre.querySelector('[data-kind="string"]')).toBeTruthy());
    const built = reads;
    // Deltas inside the open line re-render the block but leave its finished lines as they are.
    view.rerender(block(`${first}const b =`));
    view.rerender(block(`${first}const b = 2`));
    expect(pre.textContent).toBe(`${first}const b = 2`);
    expect(reads).toBe(built);
  } finally {
    highlight.mockImplementation(real);
  }
});
