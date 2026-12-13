import { act, render, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { CodeView } from '../../src/components/CodeView';
import { Highlighted, MdContext } from '../../src/components/common/codeBlock';
import * as highlighter from '../../src/lib/highlight';

vi.mock('../../src/lib/highlight', async (load) => {
  const real = await load<typeof import('../../src/lib/highlight')>();
  return { ...real, highlight: vi.fn(real.highlight) };
});

test('a long file previews whole and plain at once, then highlights a slice per frame down to its last line', async () => {
  const lines = 1000;
  const text =
    Array.from({ length: lines }, (_, i) => `export const value${i + 1} = compute("line ${i + 1}");`).join('\n') + '\n';
  const { container } = render(<CodeView path="src/big.ts" text={text} />);
  const pre = container.querySelector('pre')!;
  // Every line is on screen from the first render, highlighted or not.
  expect(pre.textContent).toContain('line 1');
  expect(pre.textContent).toContain(`line ${lines}`);
  expect(container.querySelectorAll('ol li').length).toBe(lines);
  // The highlighter loads, then the slices light up in turn until the last line has its tokens.
  await waitFor(() =>
    expect([...pre.querySelectorAll('.hljs-string')].some((s) => s.textContent?.includes(`line ${lines}`))).toBe(true),
  );
  expect(pre.textContent).toBe(text.slice(0, -1));
});

test('a streaming fence highlights its finished lines at most every 250ms, the open line plain, then all of it once', async () => {
  const highlight = vi.mocked(highlighter.highlight);
  const block = (code: string, streaming = true) => (
    <MdContext.Provider value={{ text: code, streaming }}>
      <pre>
        <Highlighted language="js" code={code} />
      </pre>
    </MdContext.Provider>
  );
  const first = 'const a = "one";\n';
  const view = render(block(`${first}const b`));
  const pre = view.container.querySelector('pre')!;
  await waitFor(() => expect(pre.querySelector('.hljs-string')).toBeTruthy());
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
        <pre>
          <Highlighted language="js" code={code} />
        </pre>
      </MdContext.Provider>
    );
    const first = 'const a = "one";\n';
    const view = render(block(`${first}const b`));
    const pre = view.container.querySelector('pre')!;
    await waitFor(() => expect(pre.querySelector('.hljs-string')).toBeTruthy());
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
